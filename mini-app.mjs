import { createHmac, timingSafeEqual } from 'node:crypto';

const maxAgeSeconds = 3600;

export function configureMiniApp(env, telegram, localPort) {
  const address = env.TELEGRAM_MINI_APP_URL?.trim();
  if (!address) return null;
  if (!telegram) throw new Error('Mini App membutuhkan token bot dan ID pemilik Telegram.');

  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error('TELEGRAM_MINI_APP_URL harus berupa URL HTTPS.');
  }
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('TELEGRAM_MINI_APP_URL harus berupa alamat HTTPS di root domain, tanpa kueri atau fragmen.');
  }

  const port = Number(env.MINI_APP_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === localPort) {
    throw new Error('MINI_APP_PORT harus port 1024–65535 yang berbeda dari PORT.');
  }
  return {
    url: url.href,
    origin: url.origin,
    owner: telegram.owner,
    signingKey: createHmac('sha256', 'WebAppData').update(telegram.token).digest(),
    port,
  };
}

export function verifyMiniApp(initData, config, now = Math.floor(Date.now() / 1000)) {
  if (typeof initData !== 'string' || !initData || initData.length > 12000) return 401;

  const fields = new Map();
  for (const [key, value] of new URLSearchParams(initData)) {
    if (!/^[a-z_]+$/.test(key) || fields.has(key)) return 401;
    fields.set(key, value);
  }

  const hash = fields.get('hash');
  if (!hash || !/^[\da-f]{64}$/i.test(hash)) return 401;
  fields.delete('hash');
  const checkString = [...fields.keys()].sort().map(key => key + '=' + fields.get(key)).join('\n');
  const expected = createHmac('sha256', config.signingKey).update(checkString).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return 401;

  const timestamp = fields.get('auth_date') ?? '';
  const issued = Number(timestamp);
  if (!/^\d{1,12}$/.test(timestamp) || issued > now + 30 || now - issued > maxAgeSeconds) return 401;

  try {
    const user = JSON.parse(fields.get('user'));
    if (!Number.isSafeInteger(user?.id) || user.id <= 0 || user.is_bot === true) return 401;
    return String(user.id) === config.owner ? 200 : 403;
  } catch {
    return 401;
  }
}
