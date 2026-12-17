import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureTelegram, runTelegram } from '../telegram.mjs';

test('Telegram requires a numeric owner and excludes all other accounts and chats', async () => {
  const token = '987654:fake_token';
  assert.equal(configureTelegram({}), null);
  assert.throws(() => configureTelegram({ TELEGRAM_BOT_TOKEN: token }), /TELEGRAM_OWNER_ID/);
  const config = configureTelegram({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_OWNER_ID: '1234' });
  const controller = new AbortController();
  const queued = [];
  const replies = [];
  const delivered = [];
  const id = 'abcd1234-aaaa-bbbb-cccc-123456789012';
  const result = { id, engine: 'bridge', state: 'done', result: 'Hasil tes' };

  function update(updateId, text, from = 1234, chat = from, type = 'private') {
    return { update_id: updateId, message: { from: { id: from }, chat: { id: chat, type }, text } };
  }

  const batch = [
    update(1, '/relay dari akun lain', 999),
    update(2, '/ray dari grup', 1234, -42, 'group'),
    update(3, '/tugas'),
    update(4, 'Muse Bridge'),
    update(5, 'Prompt dari pemilik'),
  ];
  const jobs = {
    enqueue(bot, updateId, engine, prompt) {
      assert.equal(bot.owner, '1234');
      queued.push([updateId, engine, prompt]);
      return id;
    },
    pendingResults: () => queued.length && !delivered.length ? [result] : [],
    delivered: taskId => delivered.push(taskId),
  };
  const call = async (method, payload) => {
    if (method === 'getUpdates') {
      if (!payload.offset) return batch;
      controller.abort();
      return [];
    }
    assert.equal(method, 'sendMessage');
    assert.equal(payload.chat_id, '1234');
    replies.push(payload.text);
  };

  await runTelegram(config, jobs, { call, signal: controller.signal });
  assert.deepEqual(queued, [[5, 'bridge', 'Prompt dari pemilik']]);
  assert.deepEqual(delivered, [id]);
  assert.equal(replies.length, 4);
  assert.match(replies.at(-1), /Hasil tes/);
});
