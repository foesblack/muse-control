import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { loadEnvFile } from 'node:process';
import { configure, execute, health } from './integrations.mjs';
import { configureTelegram, runTelegram, showTelegramOwner } from './telegram.mjs';
import { configureMiniApp, verifyMiniApp } from './mini-app.mjs';

try {
  loadEnvFile(new URL('./.env', import.meta.url));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

if (process.argv[2] === '--telegram-owner') {
  await showTelegramOwner(process.env);
  process.exit();
}

const port = Number(process.env.PORT ?? 8734);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('PORT harus antara 1024 dan 65535.');
}

const config = configure(process.env);
const lan = configureLan(process.env);
const telegram = configureTelegram(process.env);
const miniApp = configureMiniApp(process.env, telegram, port);
const data = new URL('./data/', import.meta.url);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/panel.js', ['panel.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
].map(([path, [name, type]]) => [
  path, { bytes: readFileSync(new URL('./public/' + name, import.meta.url)), type },
]));
const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
const miniPage = assets.get('/').bytes.toString('utf8')
  .replace('<html lang="id">', '<html lang="id" data-mini-app>')
  .replace('<!-- Telegram SDK -->', '<script src="https://telegram.org/js/telegram-web-app.js"></script>');
let db;
const running = new Map();
const resultLimit = 120000;

class InputError extends Error {
  name = 'InputError';
}

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function configureLan(env) {
  const address = env.LAN_HOST?.trim();
  if (!address) return null;
  if (!isIPv4(address) || !/^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(address)) {
    throw new Error('LAN_HOST harus berupa alamat IPv4 privat PC pada jaringan Wi-Fi.');
  }

  const localInterface = Object.values(networkInterfaces()).flat().find(info =>
    info?.family === 'IPv4' && !info.internal && info.address === address && info.cidr);
  if (!localInterface) throw new Error('LAN_HOST tidak ditemukan di PC ini. Cek alamat IPv4 Wi-Fi dengan ipconfig.');

  const password = env.LAN_PASSWORD ?? '';
  if (!/^[!-~]{12,128}$/.test(password)) {
    throw new Error('LAN_PASSWORD harus berisi 12–128 karakter ASCII tanpa spasi.');
  }

  // BlockList is used as a subnet membership check. Always use the socket peer.
  const subnet = new BlockList();
  subnet.addSubnet(address, Number(localInterface.cidr.split('/')[1]));
  const credential = Buffer.from('muse:' + password).toString('base64');
  return { address, subnet, credentialDigest: digest(credential) };
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': res.getHeader('Content-Security-Policy') ??
      "default-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; base-uri 'none'",
  });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readTask(req) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 150000) throw new InputError('Ukuran permintaan terlalu besar.');
  }
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    throw new InputError('Isi permintaan harus JSON.');
  }
  return validateTask(value);
}

function validateTask(value) {
  const targets = value?.engines;
  const prompt = typeof value?.prompt === 'string' ? value.prompt.trim() : '';
  if (!prompt || prompt.length > 12000) throw new InputError('Masukkan 1–12.000 karakter.');
  if (!Array.isArray(targets) || !targets.length || targets.length > 3 ||
      targets.some(id => typeof id !== 'string' || !Object.hasOwn(config.catalog, id)) ||
      new Set(targets).size !== targets.length) {
    throw new InputError('Pilih minimal satu layanan yang berbeda.');
  }
  if (!config.demo && targets.some(id => !config[id].url)) {
    throw new InputError('Ada layanan yang belum dikonfigurasi.');
  }
  return { targets, prompt };
}

function enqueue({ targets, prompt }, receipt) {
  if (receipt) {
    const previous = db.prepare('SELECT task_id FROM telegram_tasks WHERE bot_id = ? AND update_id = ?')
      .get(receipt.botId, receipt.updateId);
    if (previous) return previous.task_id;
  }
  if (db.prepare("SELECT COUNT(*) AS total FROM tasks WHERE state IN ('queued', 'running', 'tracking')").get().total + targets.length > 60) {
    throw new InputError('Antrean penuh. Tunggu beberapa pekerjaan selesai.');
  }
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT INTO tasks (id, engine, prompt, state, created, updated) VALUES (?, ?, ?, ?, ?, ?)');
  const ids = targets.map(() => randomUUID());
  db.exec('BEGIN');
  try {
    for (const [index, engine] of targets.entries()) insert.run(ids[index], engine, prompt, 'queued', now, now);
    if (receipt) {
      db.prepare('INSERT INTO telegram_tasks (task_id, bot_id, owner_id, update_id) VALUES (?, ?, ?, ?)')
        .run(ids[0], receipt.botId, receipt.owner, receipt.updateId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  schedule();
  return ids[0];
}

const telegramScope = `SELECT tasks.* FROM telegram_tasks
  JOIN tasks ON tasks.id = telegram_tasks.task_id
  WHERE bot_id = ? AND owner_id = ?`;

const telegramJobs = {
  enqueue(bot, updateId, engine, prompt) {
    return enqueue(validateTask({ engines: [engine], prompt }), {
      botId: bot.botId, owner: bot.owner, updateId,
    });
  },
  recent(bot) {
    return db.prepare(telegramScope + ' ORDER BY tasks.rowid DESC LIMIT 8').all(bot.botId, bot.owner);
  },
  find(bot, prefix) {
    const id = prefix.replace(/^#/, '').toLowerCase();
    if (!/^[\da-f-]{8,36}$/.test(id)) return null;
    const matches = db.prepare(telegramScope + ' AND tasks.id LIKE ? LIMIT 2').all(bot.botId, bot.owner, id + '%');
    return matches.length === 1 ? matches[0] : null;
  },
  pendingResults(bot) {
    return db.prepare(telegramScope + ` AND delivered = 0 AND state IN ('done', 'failed', 'interrupted')
      ORDER BY tasks.rowid LIMIT 5`).all(bot.botId, bot.owner);
  },
  delivered(id) {
    db.prepare('UPDATE telegram_tasks SET delivered = 1 WHERE task_id = ?').run(id);
  },
};

function update(id, state, value = null) {
  db.prepare('UPDATE tasks SET state = ?, result = ?, updated = ? WHERE id = ?')
    .run(state, value?.slice(0, resultLimit) ?? null, new Date().toISOString(), id);
}

function schedule() {
  for (const id of Object.keys(config.catalog)) {
    const free = config[id].limit - (running.get(id) ?? 0);
    if (free < 1) continue;

    const tasks = db.prepare("SELECT * FROM tasks WHERE engine = ? AND state IN ('queued', 'tracking') ORDER BY rowid LIMIT ?").all(id, free);
    for (const task of tasks) {
      update(task.id, 'running');
      running.set(id, (running.get(id) ?? 0) + 1);
      execute(config, task, task.state === 'tracking')
        .then(result => update(task.id, 'done', result))
        .catch(error => update(task.id, 'failed', error.message))
        .finally(() => {
          running.set(id, running.get(id) - 1);
          schedule();
        });
    }
  }
}

async function handleRequest(req, res) {
  const host = req.headers.host;
  const onLan = lan && req.socket.localAddress === lan.address;
  const knownHost = onLan
    ? host === lan.address + ':' + port && lan.subnet.check(req.socket.remoteAddress)
    : hosts.has(host);
  if (!knownHost || (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      req.headers['sec-fetch-site'] === 'cross-site') {
    return send(res, 403, { error: 'Panel ini hanya menerima akses lokal.' });
  }

  if (onLan) {
    const credentials = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!credentials || !timingSafeEqual(digest(credentials), lan.credentialDigest)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Muse Control", charset="UTF-8"');
      return send(res, 401, { error: 'Masuk dengan nama pengguna muse dan kata sandi LAN.' });
    }
  }

  return handlePanel(req, res, 'http://' + host);
}

async function handleMiniApp(req, res) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://telegram.org; frame-ancestors https://web.telegram.org; form-action 'self'; object-src 'none'; base-uri 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  const path = req.url?.split('?')[0];
  if (req.method === 'GET' && path === '/healthz') return send(res, 200, { ok: true });
  if (req.method === 'GET' && path === '/') return send(res, 200, miniPage, 'text/html');
  if (req.method === 'GET' && assets.has(path)) {
    const { bytes, type } = assets.get(path);
    return send(res, 200, bytes, type);
  }
  if (!path?.startsWith('/api/')) return send(res, 404, { error: 'Halaman tidak ditemukan.' });

  if (req.headers.origin && req.headers.origin !== miniApp.origin) {
    return send(res, 403, { error: 'Permintaan berasal dari alamat yang berbeda.' });
  }
  const initData = /^tma (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  const access = verifyMiniApp(initData, miniApp);
  if (access !== 200) {
    return send(res, access, { error: access === 403
      ? 'Panel ini hanya dapat digunakan oleh akun pemilik bot.'
      : 'Sesi Telegram tidak valid atau sudah berakhir. Tutup panel dan buka lagi lewat bot.' });
  }
  return handlePanel(req, res, miniApp.origin);
}

async function handlePanel(req, res, origin) {
  const path = req.url?.split('?')[0];
  try {
    if (req.method === 'GET') {
      const asset = assets.get(path);
      if (asset) return send(res, 200, asset.bytes, asset.type);
      if (path === '/api/services') {
        return send(res, 200, { demo: config.demo, services: await health(config) });
      }
      if (path === '/api/tasks') {
        const summary = db.prepare('SELECT state, COUNT(*) AS total FROM tasks GROUP BY state').all();
        const tasks = db.prepare(`SELECT id, engine, state, created, updated,
            SUBSTR(prompt, 1, 140) AS preview
          FROM tasks ORDER BY CASE WHEN state IN ('queued', 'running', 'tracking') THEN 0 ELSE 1 END,
          rowid DESC LIMIT 50`).all();
        return send(res, 200, { summary, tasks });
      }
      const match = /^\/api\/tasks\/([\da-f-]{36})$/.exec(path);
      if (match) {
        const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(match[1]);
        if (task) return send(res, 200, task);
      }
    }

    if (req.method === 'POST' && path === '/api/tasks') {
      if (req.headers['content-type'] !== 'application/json' || req.headers.origin !== origin) {
        return send(res, 415, { error: 'Kirim tugas dari halaman panel.' });
      }
      enqueue(await readTask(req));
      return send(res, 202, { ok: true });
    }
    return send(res, 404, { error: 'Halaman tidak ditemukan.' });
  } catch (error) {
    if (error instanceof InputError) return send(res, 400, { error: error.message });
    console.error(error);
    return send(res, 500, { error: 'Panel mengalami kesalahan.' });
  }
}

const server = createServer(handleRequest);
server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? 'Port panel sudah digunakan.' : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  mkdirSync(data, { recursive: true });
  db = new DatabaseSync(new URL((config.demo ? 'demo' : 'live') + '-' + port + '.sqlite', data));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, engine TEXT NOT NULL, prompt TEXT NOT NULL,
      state TEXT NOT NULL, result TEXT, created TEXT NOT NULL, updated TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_tasks (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id), bot_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      update_id INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, UNIQUE (bot_id, update_id)
    );`);
  const jobsWithUnknownEngine = db.prepare("SELECT id, engine FROM tasks WHERE state IN ('queued', 'running', 'tracking')").all();
  for (const task of jobsWithUnknownEngine) {
    if (!Object.hasOwn(config.catalog, task.engine)) {
      update(task.id, 'failed', 'Akun atau layanan untuk tugas ini sudah tidak dikonfigurasi.');
    }
  }
  const interrupted = db.prepare("SELECT id, engine FROM tasks WHERE state = 'running'").all();
  for (const task of interrupted) {
    if (task.engine === 'ray' && !config.demo) {
      update(task.id, 'tracking');
    } else {
      update(task.id, 'interrupted', 'Panel sempat berhenti. Periksa layanan sebelum mengirim ulang.');
    }
  }
  console.log('Muse Control · http://127.0.0.1:' + port + (config.demo ? ' (demo)' : ''));
  schedule();
  const startTelegram = () => {
    if (!telegram) return;
    console.log('Bot Telegram aktif untuk satu akun pemilik.');
    void runTelegram(telegram, telegramJobs, { signal: new AbortController().signal, miniAppUrl: miniApp?.url });
  };
  if (miniApp) {
    const miniServer = createServer(handleMiniApp);
    miniServer.on('error', error => {
      console.error('Mini App gagal: ' + error.message);
      server.close();
      process.exitCode = 1;
    });
    miniServer.listen(miniApp.port, '0.0.0.0', () => {
      console.log('Telegram Mini App · ' + miniApp.url);
      startTelegram();
    });
  } else {
    startTelegram();
  }
  if (lan) {
    const lanServer = createServer(handleRequest);
    lanServer.on('error', error => console.error('Akses Wi-Fi gagal: ' + error.message));
    lanServer.listen(port, lan.address, () => {
      console.log('Safari iPhone · http://' + lan.address + ':' + port + ' · pengguna muse');
    });
  }
});
