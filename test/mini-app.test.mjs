import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { configureMiniApp, verifyMiniApp } from '../mini-app.mjs';
import { runTelegram } from '../telegram.mjs';

const url = 'https://muse.example.com';
const telegram = { token: '123456:fake_test_token', owner: '1234' };
const now = 1780000000;

function sign(id, time = now, token = telegram.token) {
  const data = new URLSearchParams({ query_id: 'query', user: JSON.stringify({ id, first_name: 'Rina É' }), auth_date: time });
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const pairs = [...data.entries()].sort(([a], [b]) => a.localeCompare(b));
  data.set('hash', createHmac('sha256', key).update(pairs.map(pair => pair.join('=')).join('\n')).digest('hex'));
  return data.toString();
}

test('Mini App accepts only fresh data signed by this bot for the owner', () => {
  assert.equal(configureMiniApp({}, telegram, 8734), null);
  assert.throws(() => configureMiniApp({ TELEGRAM_MINI_APP_URL: url }, null, 8734), /ID pemilik/);
  assert.throws(() => configureMiniApp({ TELEGRAM_MINI_APP_URL: 'http://muse.example.com' }, telegram, 8734), /HTTPS/);
  const config = configureMiniApp({ TELEGRAM_MINI_APP_URL: url }, telegram, 8734);
  assert.equal(verifyMiniApp(sign(1234), config, now), 200);
  assert.equal(verifyMiniApp(sign(1235), config, now), 403);
  assert.equal(verifyMiniApp(sign(1234, now - 3601), config, now), 401);
  assert.equal(verifyMiniApp(sign(1234, now + 31), config, now), 401);
  assert.equal(verifyMiniApp(sign(1234, now, '123456:wrong_bot'), config, now), 401);
  assert.equal(verifyMiniApp(sign(1235).replace('1235', '1234'), config, now), 401);
  assert.equal(verifyMiniApp(sign(1234) + '&user=duplicate', config, now), 401);
  assert.equal(verifyMiniApp(undefined, config, now), 401);
});

test('bot sets the Mini App menu for the owner only and sends the owner an open button', async () => {
  const controller = new AbortController();
  const calls = [];
  const call = async (method, payload) => {
    calls.push([method, payload]);
    if (method !== 'getUpdates') return true;
    if (payload.offset === 0) {
      return [1235, 1234].map((id, index) => ({ update_id: index + 10, message: {
        from: { id }, chat: { id, type: 'private' }, text: '/start',
      } }));
    }
    controller.abort();
    return [];
  };
  await runTelegram(telegram, { pendingResults: () => [] }, { signal: controller.signal, miniAppUrl: url, call });
  const buttons = calls.filter(([method]) => method === 'setChatMenuButton');
  assert.ok(buttons.length > 0);
  assert.ok(buttons.every(([, value]) => value.chat_id === 1234 && value.menu_button.web_app.url === url));
  const replies = calls.filter(([method]) => method === 'sendMessage');
  assert.equal(replies.length, 1);
  assert.equal(replies[0][1].chat_id, '1234');
  assert.equal(replies[0][1].reply_markup.inline_keyboard[0][0].web_app.url, url);
});
