import { setTimeout as wait } from 'node:timers/promises';
import { engines } from './integrations.mjs';

const labels = Object.fromEntries(Object.entries(engines).map(([id, engine]) => [engine.name, id]));
const shortcuts = { relay: 'relay', bridge: 'bridge', ray: 'ray' };
const states = {
  queued: 'Menunggu', running: 'Berjalan', tracking: 'Melanjutkan',
  done: 'Selesai', failed: 'Gagal', interrupted: 'Terputus',
};
const keyboard = { keyboard: [Object.keys(labels), ['/status', '/batal']], resize_keyboard: true };

function botToken(env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Isi TELEGRAM_BOT_TOKEN dengan token dari BotFather.');
  }
  return token;
}

export function configureTelegram(env) {
  if (!env.TELEGRAM_BOT_TOKEN?.trim() && !env.TELEGRAM_OWNER_ID?.trim()) return null;
  const token = botToken(env);
  const owner = env.TELEGRAM_OWNER_ID?.trim() ?? '';
  if (!/^[1-9]\d{0,15}$/.test(owner) || !Number.isSafeInteger(Number(owner))) {
    throw new Error('Isi TELEGRAM_OWNER_ID dengan ID numerik akun Telegram kamu.');
  }
  return { token, owner, botId: token.split(':')[0] };
}

function createClient(token) {
  return async function call(method, input, signal) {
    const form = input instanceof FormData;
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', redirect: 'error',
      headers: form ? undefined : { 'Content-Type': 'application/json' },
      body: form ? input : JSON.stringify(input),
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    });
    const payload = await response.json();
    if (!response.ok || payload.ok !== true) {
      const error = new Error('Telegram API HTTP ' + response.status);
      error.httpStatus = response.status;
      error.retryAfter = Number(payload.parameters?.retry_after) || 0;
      throw error;
    }
    return payload.result;
  };
}

function privateSender(message) {
  const id = message?.from?.id;
  return message?.chat?.type === 'private' && !message.from?.is_bot &&
    Number.isSafeInteger(id) && id > 0 && id === message.chat.id ? String(id) : null;
}

export async function showTelegramOwner(env) {
  try {
    const call = createClient(botToken(env));
    const updates = await call('getUpdates', { timeout: 0, allowed_updates: ['message'] }, new AbortController().signal);
    const people = new Map();
    for (const { message } of updates) {
      const id = privateSender(message);
      if (id) people.set(id, message.from.username || message.from.first_name || '');
    }
    if (!people.size) console.log('Kirim /start ke chat pribadi bot, lalu jalankan ulang perintah ini.');
    for (const [id, name] of people) console.log('TELEGRAM_OWNER_ID=' + id + '  akun=' + JSON.stringify(name));
  } catch (error) {
    console.error(error.httpStatus
      ? 'Telegram menolak permintaan (HTTP ' + error.httpStatus + ').'
      : 'Periksa pengaturan token dan koneksi PC ke Telegram.');
    process.exitCode = 1;
  }
}

export async function runTelegram(config, jobs, { signal, miniAppUrl, call = createClient(config.token) }) {
  let offset = 0;
  let target;
  let delay = 1000;
  let nextMenuAttempt = miniAppUrl ? 0 : Infinity;
  const appButton = { text: 'Buka Panel', web_app: { url: miniAppUrl } };

  const send = (text, replyMarkup) => call('sendMessage', {
    chat_id: config.owner, text, reply_markup: replyMarkup,
    link_preview_options: { is_disabled: true },
  }, signal);
  const title = task => '#' + task.id.slice(0, 8) + ' · ' + engines[task.engine].name + ' · ' + states[task.state];

  async function result(task) {
    const text = task.result ?? 'Hasil belum tersedia.';
    const heading = title(task);
    if (heading.length + text.length + 2 <= 4000) {
      await send(heading + '\n\n' + text);
      return;
    }
    const form = new FormData();
    form.set('chat_id', config.owner);
    form.set('caption', heading);
    form.set('document', new Blob([text], { type: 'text/plain; charset=utf-8' }), 'hasil-' + task.id.slice(0, 8) + '.txt');
    await call('sendDocument', form, signal);
  }

  async function handle({ message, update_id: updateId }) {
    if (privateSender(message) !== config.owner || typeof message.text !== 'string') return;
    const text = message.text.trim();
    const command = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
    const action = command?.[1]?.toLowerCase();
    const argument = command?.[2]?.trim();
    if (action === 'start' && miniAppUrl) {
      nextMenuAttempt = 0;
      await send('Buka dashboard untuk mengirim tugas dan melihat hasil. Gunakan /tugas untuk pilihan lewat chat.', {
        inline_keyboard: [[appButton]],
      });
      return;
    }
    if (['start', 'tugas', 'help'].includes(action)) {
      await send('Pilih layanan, lalu kirim instruksi atau teks.\n\n/relay instruksi\n/bridge instruksi\n/ray teks\n/status untuk melihat tugas terakhir\n/hasil ID untuk membuka hasil\n/batal untuk membatalkan pilihan layanan.', keyboard);
      return;
    }
    if (action === 'batal') {
      target = undefined;
      await send('Pilihan layanan dibatalkan. Tugas yang sudah masuk antrean tetap berjalan.', keyboard);
      return;
    }
    if (action === 'status') {
      const list = jobs.recent(config);
      await send(list.length ? list.map(title).join('\n') : 'Belum ada tugas dari Telegram.', keyboard);
      return;
    }
    if (action === 'hasil') {
      const task = argument ? jobs.find(config, argument) : jobs.recent(config)[0];
      if (task) await result(task);
      else await send('Tugas tidak ditemukan. Cek ID dengan /status.');
      return;
    }
    if (Object.hasOwn(labels, text)) {
      target = labels[text];
      await send('Kirim tugas untuk ' + engines[target].name + '.', { remove_keyboard: true });
      return;
    }

    const engine = action ? (Object.hasOwn(shortcuts, action) ? shortcuts[action] : undefined) : target;
    const prompt = action ? argument : text;
    if (!engine || !prompt) {
      await send('Pilih layanan lewat /tugas atau kirim perintah seperti /relay Buat tiga ide video.', keyboard);
      return;
    }
    let id;
    try {
      id = jobs.enqueue(config, updateId, engine, prompt);
    } catch (error) {
      if (error.name !== 'InputError') throw error;
      await send(error.message, keyboard);
      return;
    }
    await send('#' + id.slice(0, 8) + ' masuk antrean ' + engines[engine].name + '.', keyboard);
    target = undefined;
  }

  while (!signal.aborted) {
    try {
      if (Date.now() >= nextMenuAttempt) {
        nextMenuAttempt = Date.now() + 60000;
        try {
          await call('setChatMenuButton', { chat_id: Number(config.owner), menu_button: { type: 'web_app', ...appButton } }, signal);
          nextMenuAttempt = Infinity;
        } catch {
          if (signal.aborted) return;
          console.error('Telegram: tombol Mini App belum terpasang. Mencoba lagi.');
        }
      }
      for (const task of jobs.pendingResults(config)) {
        await result(task);
        jobs.delivered(task.id);
      }
      const updates = await call('getUpdates', { offset, timeout: 5, allowed_updates: ['message'] }, signal);
      for (const update of updates) {
        await handle(update);
        offset = update.update_id + 1;
      }
      delay = 1000;
    } catch (error) {
      if (signal.aborted) return;
      // Never log fetch errors or response bodies, since they may contain the bot token.
      const status = error.httpStatus;
      console.error('Telegram: ' + (status ? 'HTTP ' + status : 'koneksi atau pemrosesan gagal') + '. Mencoba lagi.');
      await wait(Math.max(delay, error.retryAfter * 1000 || 0), undefined, { signal }).catch(() => {});
      delay = Math.min(delay * 2, 30000);
    }
  }
}
