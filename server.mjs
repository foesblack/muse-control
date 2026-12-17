import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { loadEnvFile } from 'node:process';
import { configure, engines, execute, health } from './integrations.mjs';

try {
  loadEnvFile(new URL('./.env', import.meta.url));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const port = Number(process.env.PORT ?? 8734);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('PORT harus antara 1024 dan 65535.');
}

const config = configure(process.env);
const lan = configureLan(process.env);
const data = new URL('./data/', import.meta.url);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/panel.js', ['panel.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
].map(([path, [name, type]]) => [
  path, { bytes: readFileSync(new URL('./public/' + name, import.meta.url)), type },
]));
const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
let db;
const running = new Map();
const resultLimit = 120000;

class InputError extends Error {}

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
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; base-uri 'none'",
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
  const targets = value?.engines;
  const prompt = typeof value?.prompt === 'string' ? value.prompt.trim() : '';
  if (!prompt || prompt.length > 12000) throw new InputError('Masukkan 1–12.000 karakter.');
  if (!Array.isArray(targets) || !targets.length || targets.length > 3 ||
      targets.some(id => typeof id !== 'string' || !Object.hasOwn(engines, id)) ||
      new Set(targets).size !== targets.length) {
    throw new InputError('Pilih minimal satu layanan yang berbeda.');
  }
  if (!config.demo && targets.some(id => !config[id].url)) {
    throw new InputError('Ada layanan yang belum dikonfigurasi.');
  }
  return { targets, prompt };
}

function enqueue({ targets, prompt }) {
  if (db.prepare("SELECT COUNT(*) AS total FROM tasks WHERE state IN ('queued', 'running')").get().total >= 60) {
    throw new InputError('Antrean penuh. Tunggu beberapa pekerjaan selesai.');
  }
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT INTO tasks (id, engine, prompt, state, created, updated) VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const id of targets) insert.run(randomUUID(), id, prompt, 'queued', now, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  schedule();
}

function update(id, state, value = null) {
  db.prepare('UPDATE tasks SET state = ?, result = ?, updated = ? WHERE id = ?')
    .run(state, value?.slice(0, resultLimit) ?? null, new Date().toISOString(), id);
}

function schedule() {
  for (const id of Object.keys(engines)) {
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
      if (req.headers['content-type'] !== 'application/json' || req.headers.origin !== 'http://' + host) {
        return send(res, 415, { error: 'Kirim tugas dari panel lokal.' });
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
    );`);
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
  if (lan) {
    const lanServer = createServer(handleRequest);
    lanServer.on('error', error => console.error('Akses Wi-Fi gagal: ' + error.message));
    lanServer.listen(port, lan.address, () => {
      console.log('Safari iPhone · http://' + lan.address + ':' + port + ' · pengguna muse');
    });
  }
});
