import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const rayProgram = readFileSync(new URL('./ray/word_count.py', import.meta.url)).toString('base64');

export const engines = {
  relay: { name: 'Muse OpenCode', detail: 'Pool akun Muse' },
  bridge: { name: 'Muse Bridge', detail: 'Antrean VPS melalui 9Router' },
  ray: { name: 'Ray', detail: 'Hitung kata dengan tugas terdistribusi' },
};

class ServiceError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function serviceUrl(input) {
  if (!input) return null;
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('URL layanan harus HTTP(S), tanpa kredensial, kueri, atau fragmen.');
  }
  return url.toString().replace(/\/+$/, '');
}

const demoAccounts = [
  { id: 'riset', name: 'Muse Riset', jobdesk: 'Riset topik, verifikasi fakta, dan rangkum sumber.' },
  { id: 'naskah', name: 'Muse Naskah', jobdesk: 'Tulis hook, susun alur, dan poles naskah.' },
  { id: 'visual', name: 'Muse Visual', jobdesk: 'Buat konsep thumbnail, storyboard, dan arahan visual.' },
];

function configureAccounts(env, demo) {
  let entries = demo ? demoAccounts : [];
  if (env.MUSE_ACCOUNTS_JSON?.trim()) {
    try {
      entries = JSON.parse(env.MUSE_ACCOUNTS_JSON);
    } catch {
      throw new Error('MUSE_ACCOUNTS_JSON bukan JSON yang valid.');
    }
  }
  if (!Array.isArray(entries) || entries.length > 30) {
    throw new Error('MUSE_ACCOUNTS_JSON harus berupa daftar maksimal 30 akun.');
  }

  const accounts = {};
  for (const item of entries) {
    if (typeof item?.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(item.id)) {
      throw new Error('Setiap akun Muse memerlukan id unik yang berisi huruf kecil, angka, atau tanda hubung.');
    }
    const id = 'muse-' + item.id;
    if (Object.hasOwn(accounts, id)) throw new Error('ID akun Muse duplikat: ' + id);
    const name = typeof item.name === 'string' && item.name.trim();
    const jobdesk = typeof item.jobdesk === 'string' && item.jobdesk.trim();
    if (!name || name.length > 60 || !jobdesk || jobdesk.length > 300) {
      throw new Error('Isi nama (maks. 60) dan jobdesk (maks. 300) akun ' + id + '.');
    }
    if (item.tokenEnv != null && (typeof item.tokenEnv !== 'string' || !/^MUSE_ACCOUNT_[A-Z0-9_]+_TOKEN$/.test(item.tokenEnv))) {
      throw new Error('Nama variabel token akun ' + id + ' harus memakai pola MUSE_ACCOUNT_…_TOKEN.');
    }
    if (item.tokenEnv && !env[item.tokenEnv] && !demo) throw new Error('Token untuk akun ' + id + ' belum dikonfigurasi.');
    const url = serviceUrl(item.url);
    if (!demo && !url) throw new Error('Isi URL relay khusus untuk akun ' + id + '.');
    accounts[id] = {
      name, detail: jobdesk, kind: 'account', url,
      token: item.tokenEnv ? env[item.tokenEnv] : undefined,
      model: item.model || 'muse-chat', limit: 1,
    };
  }
  return accounts;
}

export function configure(env) {
  const demo = /^(1|true)$/i.test(env.DEMO ?? 'true');
  const relayParallel = Number(env.MUSE_RELAY_PARALLEL || 2);
  if (!Number.isInteger(relayParallel) || relayParallel < 1 || relayParallel > 8) {
    throw new Error('MUSE_RELAY_PARALLEL harus antara 1 dan 8.');
  }
  const accounts = configureAccounts(env, demo);
  return {
    demo,
    catalog: { ...engines, ...Object.fromEntries(Object.entries(accounts).map(([id, { name, detail, kind }]) => [id, { name, detail, kind }])) },
    ...accounts,
    relay: {
      url: serviceUrl(env.MUSE_RELAY_URL || 'http://127.0.0.1:20233/v1'),
      model: env.MUSE_RELAY_MODEL || 'muse-chat', limit: relayParallel,
    },
    bridge: {
      url: serviceUrl(env.BRIDGE_URL), model: env.BRIDGE_MODEL || 'muse',
      token: env.BRIDGE_TOKEN, limit: 1,
    },
    ray: { url: serviceUrl(env.RAY_URL), token: env.RAY_TOKEN, limit: 2 },
  };
}

async function request(service, path, body, timeout = 10000) {
  const headers = { Accept: 'application/json' };
  if (service.token) headers.Authorization = 'Bearer ' + service.token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(service.url + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers, body: JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new ServiceError('Koneksi layanan gagal atau melewati batas waktu.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ServiceError('Layanan mengembalikan HTTP ' + response.status + '.', response.status);
  }
  try {
    return await response.json();
  } catch {
    throw new ServiceError('Respons layanan bukan JSON yang valid.');
  }
}

export async function health(config) {
  return Promise.all(Object.entries(config.catalog).map(async ([id, engine]) => {
    const service = config[id];
    const view = { id, ...engine, kind: engine.kind ?? 'service', limit: service.limit };
    if (config.demo) return { ...view, status: 'demo', available: true };
    if (!service.url) return { ...view, status: 'unset', available: false };

    try {
      const path = id === 'ray' ? '/api/version' : '/models';
      const result = await request(service, path, undefined, 2500);
      if (id === 'ray') {
        if (!result?.ray_version) throw new Error();
      } else if (!Array.isArray(result?.data)) {
        throw new Error();
      } else if (!result.data.some(model => model?.id === service.model)) {
        return { ...view, status: 'model-missing', available: true };
      }
      return { ...view, status: 'reachable', available: true };
    } catch {
      return { ...view, status: 'offline', available: true };
    }
  }));
}

async function chat(service, prompt) {
  const response = await request(service, '/chat/completions', {
    model: service.model, stream: false,
    messages: [{ role: 'user', content: prompt }],
  }, 300000);
  const message = response?.choices?.[0]?.message;
  if (typeof message?.content !== 'string' || !message.content.trim()) {
    throw new Error(message?.tool_calls?.length
      ? 'Muse meminta tool call. Panel ini hanya menampilkan jawaban teks.'
      : 'Layanan mengembalikan jawaban kosong.');
  }
  return message.content;
}

async function rayJob(service, task, resume) {
  const id = 'muse-control-' + task.id;
  const path = '/api/jobs/' + id;
  if (!resume) {
    try {
      await request(service, '/api/jobs/', {
        submission_id: id,
        entrypoint: 'python -c "exec(__import__(\'base64\').b64decode(\'' + rayProgram + '\'))"',
        runtime_env: { env_vars: {
          MUSE_CONTROL_INPUT: Buffer.from(task.prompt, 'utf8').toString('base64'),
        } },
      });
    } catch (error) {
      if (error.status && error.status < 500 && error.status !== 409) throw error;
      // A lost response can still mean Ray accepted this ID. Check it before failing.
      await delay(1000);
      await request(service, path);
    }
  }

  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    const info = await request(service, path);
    if (['FAILED', 'STOPPED'].includes(info.status)) {
      throw new Error('Ray ' + info.status + ': ' + (info.message ?? 'Periksa log di Ray Dashboard.'));
    }
    if (info.status === 'SUCCEEDED') {
      const log = await request(service, path + '/logs');
      const marker = log.logs?.split(/\r?\n/).findLast(line => line.startsWith('MUSE_CONTROL_RESULT '));
      if (!marker) throw new Error('Ray selesai, tetapi hasil hitung tidak ditemukan di log.');
      const result = JSON.parse(marker.slice('MUSE_CONTROL_RESULT '.length));
      return result.words + ' kata · ' + result.tasks + ' tugas Ray · ' + result.nodes + ' node digunakan';
    }
    if (!['PENDING', 'RUNNING'].includes(info.status)) throw new Error('Status Ray tidak dikenali.');
    await delay(1500);
  }
  throw new Error('Waktu pemantauan habis. Periksa pekerjaan ' + id + ' di Ray Dashboard.');
}

export async function execute(config, task, resume = false) {
  const service = config[task.engine];
  if (!Object.hasOwn(config.catalog, task.engine)) throw new Error('Tujuan tugas sudah tidak dikonfigurasi.');
  if (config.demo) {
    await delay({ relay: 700, bridge: 1100, ray: 1500 }[task.engine] ?? 900);
    return task.engine === 'ray'
      ? 'Simulasi Ray: ' + task.prompt.trim().split(/\s+/u).length + ' kata.'
      : 'Simulasi ' + config.catalog[task.engine].name + '\n\n' + task.prompt;
  }
  if (!service.url) throw new Error('Layanan belum dikonfigurasi.');
  if (task.engine === 'ray') return rayJob(service, task, resume);
  const prompt = service.kind === 'account'
    ? 'Jobdesk: ' + service.detail + '\n\nInstruksi tugas:\n' + task.prompt
    : task.prompt;
  return chat(service, prompt);
}
