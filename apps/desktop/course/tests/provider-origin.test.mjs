import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startLocalServer } from '../server.mjs';

test('desktop and web entry points never send a saved key to a different origin', async (t) => {
  const sandbox = await mkdtempDisposable(join(tmpdir(), 'course-origin-'));
  t.after(() => sandbox.remove());
  const probes = [];
  const server = await startLocalServer({
    configDir: sandbox.path,
    cli: null,
    testProvider: async (model) => {
      if (!model) return { ok: false };
      probes.push([model.baseUrl, model.apiKey]);
      return { ok: true };
    },
  });
  t.after(() => server.close());
  const post = (path, input) => fetch(server.origin + '/api/provider' + path, {
    method: 'POST',
    headers: { origin: server.origin, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const baseUrl = 'https://one.example/v1';
  const config = { protocol: 'openai', baseUrl, model: 'fixture', apiKey: 'fixture-one' };
  assert.equal((await post('', config)).status, 200);
  for (const url of ['https://two.example', 'http://one.example', 'https://one.example:8080']) {
    for (const path of ['', '/test']) {
      const rejected = await post(path, { baseUrl: url, apiKey: '' });
      assert.equal(rejected.status, 400);
      assert.match((await rejected.json()).error, /重新填写/);
    }
  }
  for (const suffix of ['?key=private', '#private']) {
    assert.equal((await post('', { baseUrl: baseUrl + suffix })).status, 400);
    assert.equal((await (await post('/test', { baseUrl: baseUrl + suffix })).json()).ok, false);
  }
  assert.deepEqual(probes, []);
  assert.equal((await post('', { model: 'changed' })).status, 200);
  await post('/test', {});
  const second = { ...config, baseUrl: 'https://two.example/v1', apiKey: 'fixture-two' };
  await post('/test', second);
  await post('/test', {});
  assert.deepEqual(probes, [
    [baseUrl, config.apiKey], [second.baseUrl, second.apiKey], [baseUrl, config.apiKey],
  ]);
});
