import assert from 'node:assert/strict';
import test from 'node:test';
import { startServer } from '../server.mjs';
import { matvenusReply, matvenusTurn } from '../tools/matvenus.mjs';
import { ToolIssue } from '../tools/web.mjs';

const origin = 'https://open.matvenus.com';
const job = '12345678-1234-4000-8000-123456789abc';

test.beforeEach((t) => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (typeof url === 'string' && url.startsWith('http://127.0.0.1:')) return realFetch(url, init);
    throw Error('Unexpected network request: ' + url);
  });
});

test('应用内不再支持开放平台 API Key，/api/platform/connection 已移除且环境变量密钥不会被使用', async (t) => {
  const prior = process.env.MATVENUS_API_KEY;
  process.env.MATVENUS_API_KEY = 'mvk_ignored-env-key';
  t.after(() => {
    if (prior === undefined) delete process.env.MATVENUS_API_KEY;
    else process.env.MATVENUS_API_KEY = prior;
  });

  const server = await startServer({ cli: null });
  t.after(() => server.close());
  const connRes = await fetch(server.origin + '/api/platform/connection', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: 'mvk_test-only' }),
  });
  assert.equal(connRes.status, 404);

  // Without CLI, matvenus_auth reports unavailable with install hint (never falls back to MATVENUS_API_KEY)
  const auth = await matvenusTurn('验证 MatVenus 连接', null).matvenus_auth();
  assert.deepEqual(auth, { source: origin, via: 'cli', status: 'unavailable', authenticated: false });
  assert.match(matvenusReply('matvenus_auth', auth), /@matwings\/matvenus-cli.*matvenus login/);

  // Without CLI, matvenus_job_status fails with CLI install hint
  const jobTools = matvenusTurn('查询 MatVenus 任务状态 ' + job, null);
  await assert.rejects(jobTools.matvenus_job_status(), /matvenus-cli.*matvenus login/);
});

test('通过 CLI 查询任务状态时，编号不符、状态未知或可用性缺失均被拒绝且不泄露字段', async () => {
  const id = 'abcdef01-1234-4000-8000-123456789abc';
  for (const invalid of [
    { id: job, status: 'RUNNING', result_available: false },
    { id, status: 'UNKNOWN', result_available: false },
    { id, status: 'SUCCEEDED' },
    { id, status: 'QUEUED', result_available: 'false' },
  ]) {
    const cli = {
      status: async () => ({ status: 'ready', version: '1.0.1' }),
      job: async () => ({ ...invalid, name: 'sensitive', email: 'private@example.invalid' }),
    };
    const tools = matvenusTurn('查询开放平台任务状态 ' + id.toUpperCase(), cli);
    await assert.rejects(tools.matvenus_job_status(), (error) => {
      assert.ok(error instanceof ToolIssue);
      assert.match(error.message, /数据格式/);
      assert.doesNotMatch(error.message, /sensitive|private@/);
      return true;
    });
  }

  const validCli = {
    status: async () => ({ status: 'ready', version: '1.0.1' }),
    job: async (targetId) => ({
      id: targetId,
      status: 'RUNNING',
      result_available: false,
      name: 'sensitive-title',
    }),
  };
  const okTools = matvenusTurn('查询开放平台任务状态 ' + id.toUpperCase(), validCli);
  assert.deepEqual(await okTools.matvenus_job_status(), {
    source: origin,
    via: 'cli',
    status: 'RUNNING',
    result_available: false,
  });
});

test('公开工具目录查询保持匿名，不发送 Authorization 头', async () => {
  const calls = [];
  fetch.mock.mockImplementation(async (url, init) => {
    calls.push({ url, init });
    return Response.json([]);
  });
  const tools = matvenusTurn('查开放平台工具', null);
  const res = await tools.matvenus_tools({});
  assert.equal(res.via, 'public_api');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, undefined);
});
