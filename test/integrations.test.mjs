import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { configure, execute, health } from '../integrations.mjs';

async function fixture(t, responder) {
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const part of req) body += part;
      const value = responder(req, body ? JSON.parse(body) : null);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    } catch (error) {
      res.writeHead(500);
      res.end(error.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('relay and 9Router send a single user prompt and receive text', async t => {
  const recorded = [];
  const url = await fixture(t, (req, body) => {
    if (req.url.endsWith('/models')) return { data: [{ id: 'muse' }, { id: 'muse-chat' }] };
    recorded.push({ path: req.url, token: req.headers.authorization, ...body });
    return { choices: [{ message: { content: 'Jawaban' } }] };
  });
  const config = configure({
    DEMO: 'false', MUSE_RELAY_URL: url + '/v1',
    BRIDGE_URL: url + '/v1', BRIDGE_TOKEN: 'private-key',
  });
  const status = await health(config);
  assert.deepEqual(status.map(item => item.status), ['reachable', 'reachable', 'unset']);
  for (const engine of ['relay', 'bridge']) {
    assert.equal(await execute(config, { engine, prompt: 'Halo' }), 'Jawaban');
  }
  assert.deepEqual(recorded.map(item => [item.path, item.model, item.token]), [
    ['/v1/chat/completions', 'muse-chat', undefined],
    ['/v1/chat/completions', 'muse', 'Bearer private-key'],
  ]);
  assert.ok(recorded.every(item => item.stream === false &&
    item.messages[0].role === 'user' && item.messages[0].content === 'Halo'));
});

test('Ray submits and resumes the same job ID, with input passed as data', async t => {
  const prompt = 'kata "dua" \n✓';
  let submitted = 0;
  const url = await fixture(t, (req, body) => {
    if (req.method === 'POST') {
      assert.equal(req.url, '/api/jobs/');
      assert.equal(body.submission_id, 'muse-control-task1');
      assert.ok(!body.entrypoint.includes(prompt));
      assert.equal(Buffer.from(body.runtime_env.env_vars.MUSE_CONTROL_INPUT, 'base64').toString('utf8'), prompt);
      submitted++;
      return { submission_id: body.submission_id };
    }
    if (req.url.endsWith('/logs')) {
      return { logs: 'INFO\nMUSE_CONTROL_RESULT {"words":3,"tasks":3,"nodes":2}\n' };
    }
    return { status: 'SUCCEEDED' };
  });
  const config = configure({ DEMO: 'false', RAY_URL: url });
  const task = { id: 'task1', engine: 'ray', prompt };
  assert.equal(await execute(config, task), '3 kata · 3 tugas Ray · 2 node digunakan');
  assert.equal(await execute(config, task, true), '3 kata · 3 tugas Ray · 2 node digunakan');
  assert.equal(submitted, 1);
});

test('an unconfigured service fails without making a request', async () => {
  const config = configure({ DEMO: 'false' });
  await assert.rejects(execute(config, { engine: 'bridge', prompt: 'Test' }), /belum dikonfigurasi/);
});

test('named Muse accounts use their own endpoints, credentials, and job descriptions', async t => {
  const captured = [];
  const route = label => (req, body) => {
    captured.push({ label, authorization: req.headers.authorization, body });
    return { choices: [{ message: { content: label } }] };
  };
  const riset = await fixture(t, route('riset'));
  const naskah = await fixture(t, route('naskah'));
  const config = configure({
    DEMO: 'false',
    MUSE_ACCOUNT_RISET_TOKEN: 'test-only',
    MUSE_ACCOUNTS_JSON: JSON.stringify([
      { id: 'riset', name: 'Muse Riset', jobdesk: 'Verifikasi sumber.', url: riset + '/v1', tokenEnv: 'MUSE_ACCOUNT_RISET_TOKEN' },
      { id: 'naskah', name: 'Muse Naskah', jobdesk: 'Susun naskah.', url: naskah + '/v1' },
    ]),
  });
  const result = await Promise.all([
    execute(config, { engine: 'muse-riset', prompt: 'Tugas satu' }),
    execute(config, { engine: 'muse-naskah', prompt: 'Tugas dua' }),
  ]);
  assert.deepEqual(result, ['riset', 'naskah']);
  assert.equal(config['muse-riset'].limit, 1);
  assert.equal(config.catalog['muse-riset'].token, undefined);
  const first = captured.find(call => call.label === 'riset');
  const second = captured.find(call => call.label === 'naskah');
  assert.equal(first.authorization, 'Bearer test-only');
  assert.equal(second.authorization, undefined);
  assert.match(first.body.messages[0].content, /Verifikasi sumber\.\s+Instruksi tugas:\s+Tugas satu/);
  assert.match(second.body.messages[0].content, /Susun naskah\.\s+Instruksi tugas:\s+Tugas dua/);
});
