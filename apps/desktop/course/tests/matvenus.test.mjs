import assert from 'node:assert/strict';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { createFiles, researchTurn, skillList } from '../tools/index.mjs';
import { matvenusTurn } from '../tools/matvenus.mjs';

const origin = 'https://open.matvenus.com';
const job = '12345678-1234-4000-8000-123456789abc';
const item = {
  contract: { tool_id: 'demo_viewer', display_name: 'Demo Viewer', input_schema: { hidden: 'omitted' } },
  display: { name_zh: '演示查看器', description_zh: 'omitted' },
  execution_mode: 'production',
  compute_type: 'CPU',
  price: { currency: 'CNY', billing_mode: 'per_job', initial_hold_amount: '0.50', price_per_job: '0.50' },
};
const check = { choice: 'web', text: '检查 MatVenus 开放平台连接' };
const mockCli = {
  status: async () => ({ status: 'ready', version: '1.0.1' }),
  version: async () => ({ status: 'installed', version: '1.0.1' }),
  job: async (id) => ({
    id,
    name: 'private-title',
    input_files: ['private-file'],
    status: 'SUCCEEDED',
    result_available: true,
  }),
};

test.beforeEach((t) => {
  t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected network request');
  });
});

test('公开目录本地筛选中英名称与 ID，同轮翻页只读一次，不附带凭据', async () => {
  const first = Array.from({ length: 100 }, (_, n) => ({
    ...item,
    contract: { tool_id: 'a' + n, display_name: 'Other' },
    display: null,
  }));
  const calls = [];
  fetch.mock.mockImplementation(async (url, init) => {
    calls.push({ url, init });
    return Response.json(calls.length === 1 ? first : [item]);
  });
  const tools = matvenusTurn('查开放平台工具');
  for (const query of ['演示', 'demo viewer', 'demo_viewer']) {
    const response = await tools.matvenus_tools({ query });
    assert.equal(response.total, 101);
    assert.equal(response.matched, 1);
    assert.deepEqual(response.tools[0].price, item.price);
    assert.ok(!JSON.stringify(response).includes('omitted'));
  }
  assert.deepEqual(
    calls.map((x) => x.url),
    [0, 100].map((n) => origin + '/v1/tools?limit=100&offset=' + n),
  );
  for (const { init } of calls) {
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    assert.deepEqual(init.headers, { Accept: 'application/json' });
  }
});

test('联网工具可直接查询实时价格，按时计费和预冻结金额分列显示', async () => {
  const price = {
    currency: 'CNY',
    billing_mode: 'time',
    initial_hold_amount: '1.00',
    resource_prices: { cpu: { quantity: 2, hourly_price: '1.2500', weight: '0.80' }, gpu: null },
  };
  fetch.mock.mockImplementation(async () => Response.json([{ ...item, price }]));
  const reply = await ask({ text: '开放平台上 Demo 怎么计费？', choice: 'web' });
  assert.equal(reply.mode, '联网工具');
  assert.equal(reply.trace[0].tool, 'matvenus_tools');
  assert.match(reply.answer, /1\.2500 元\/小时 × 2（权重 0\.80）/);
  assert.match(reply.answer, /预冻结 1\.00 元/);
});

test('通过 CLI 读取指定任务状态，不向模型返回账户、文件或任务内容', async () => {
  const text = '查开放平台任务状态 ' + job;
  const reply = await ask({ text, choice: 'web' }, undefined, { cli: mockCli });
  assert.deepEqual(reply.trace[0].output, {
    source: origin,
    via: 'cli',
    status: 'SUCCEEDED',
    result_available: true,
  });
  assert.doesNotMatch(JSON.stringify(reply), /private-|mvk_/);
  for (const input of [text + ' ' + job, '不要' + text, '开放平台任务状态', '查询任务状态 ' + job]) {
    assert.equal(matvenusTurn(input, mockCli).matvenus_job_status, undefined);
  }
});

test('公开目录异常、超时与未安装 CLI 提示均不泄露私密信息', async () => {
  const noCli = await ask(check, undefined, { cli: null });
  assert.match(noCli.answer, /@matwings\/matvenus-cli.*matvenus login/);
  assert.equal(fetch.mock.callCount(), 0);

  for (const status of [302, 429, 503]) {
    fetch.mock.mockImplementation(async () =>
      new Response('private-upstream', { status, headers: { Location: 'https://example.invalid/' } }),
    );
    const result = await ask({ choice: 'web', text: '开放平台有哪些工具？' });
    assert.match(result.answer, new RegExp('HTTP ' + status));
    assert.doesNotMatch(JSON.stringify(result), /private-upstream|example\.invalid/);
  }
  fetch.mock.mockImplementation(async () => {
    throw new DOMException('private-timeout', 'TimeoutError');
  });
  assert.match((await ask({ choice: 'web', text: '开放平台有哪些工具？' })).answer, /查询超时/);
  fetch.mock.mockImplementation(async () => new Response('not-json'));
  assert.match((await ask({ choice: 'web', text: '开放平台有哪些工具？' })).answer, /数据格式/);
});

test('离线和本地附件场景不注册开放平台工具，参数和错误记录不泄露凭据', async () => {
  const files = createFiles();
  const { key } = await files.put('notes.txt', Buffer.from('local'));
  const trace = [];
  const skills = Object.fromEntries(Object.keys(skillList).map((name) => [name, { description: name }]));
  const turn = (options) => researchTurn({ files, skills, trace, text: check.text, cli: mockCli, ...options });
  for (const options of [
    { online: false },
    { online: true, attachment: key },
    { online: true, state: { selected: key } },
  ]) {
    const r = turn(options);
    assert.equal(r.publicPlan(), null);
    assert.ok(!r.tools.some((x) => x.name.startsWith('matvenus_')));
  }
  const catalog = turn({ online: true }).tools.find((x) => x.name === 'matvenus_tools');
  assert.ok((await catalog.execute({ query: 'mvk_secret-12345678' })).error);
  assert.doesNotMatch(JSON.stringify(trace), /mvk_/);
  assert.equal(fetch.mock.callCount(), 0);
});

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  apiKey: 'model-only',
  name: 'claude-test',
};

function mockModelAndCatalog(t, name, input, answer, catalogResp = [item]) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    if (href.startsWith(origin)) {
      return Response.json(catalogResp);
    }
    requests.push({ url: href, init, body: JSON.parse(init.body) });
    const block =
      requests.length === 1
        ? { type: 'tool_use', id: 'call', name, input }
        : { type: 'text', text: answer };
    const response = {
      id: 'fixture',
      type: 'message',
      role: 'assistant',
      content: [block],
      stop_reason: requests.length === 1 ? 'tool_use' : 'end_turn',
    };
    return Response.json(response);
  });
  return requests;
}

test('模型可以检索目录并读回工具名称和价格，不接收原始表单或参数契约', async (t) => {
  const requests = mockModelAndCatalog(t, 'matvenus_tools', { query: '演示' }, '查看器按次计费。');
  const reply = await ask({ text: '开放平台工具 演示', useModel: true }, model, { cli: mockCli });
  assert.equal(reply.mode, model.name);
  assert.equal(reply.trace[0].tool, 'matvenus_tools');
  assert.equal(reply.answer, '查看器按次计费。');
  const result = JSON.stringify(requests[1].body.messages.at(-1));
  assert.match(result, /演示查看器/);
  assert.match(result, /price_per_job/);
  assert.doesNotMatch(result, /omitted|input_schema|mvk_/);
});

test('模型不能通过非法额外参数改写请求地址', async (t) => {
  const requests = mockModelAndCatalog(
    t,
    'matvenus_job_status',
    { id: 'fedcba98-1234-4000-8000-123456789abc', url: 'https://example.invalid' },
    'unexpected',
  );
  await assert.rejects(
    ask({ text: '查开放平台任务状态 ' + job, useModel: true }, model, { cli: mockCli }),
    /工具执行失败/,
  );
  const toolNames = requests[0].body.tools.map((x) => x.name);
  assert.ok(toolNames.includes('matvenus_job_status') && toolNames.includes('matvenus_tools'));
});

test('在线模型经 Kimi 调用真实工具执行器检查 CLI 登录状态，只收到已筛选结果', async (t) => {
  const requests = mockModelAndCatalog(t, 'matvenus_auth', {}, '已确认 CLI 登录正常。');
  const reply = await ask({ text: check.text, useModel: true }, model, { cli: mockCli });
  assert.equal(reply.mode, model.name);
  assert.equal(reply.answer, '已确认 CLI 登录正常。');
  assert.equal(requests.length, 2);
  const advertised = requests[0].body.tools;
  const toolNames = advertised.map((x) => x.name);
  assert.ok(toolNames.includes('matvenus_auth') && toolNames.includes('matvenus_tools'));
  assert.ok(advertised.every((x) => x.input_schema.additionalProperties === false));
  const block = requests[1].body.messages.at(-1).content[0];
  assert.equal(block.tool_use_id, 'call');
  assert.match(JSON.stringify(block.content), /authenticated/);
  assert.doesNotMatch(JSON.stringify({ requests, reply }), /private-|mvk_/);
});
