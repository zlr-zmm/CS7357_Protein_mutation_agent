import assert from 'node:assert/strict';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { startServer } from '../server.mjs';
import { createFiles, createMatvenusCli, researchTurn, skillList } from '../tools/index.mjs';
import { matvenusTurn } from '../tools/matvenus.mjs';

const origin = 'https://open.matvenus.com';
const id = 'abcdef01-1234-4000-8000-123456789abc';
const item = {
  contract: { tool_id: 'demo_viewer', display_name: 'Demo Viewer', input_schema: 'private-data' },
  display: { name_zh: '演示查看器' },
  execution_mode: 'production', compute_type: 'CPU',
  price: { currency: 'CNY', billing_mode: 'per_job', initial_hold_amount: '1.00', price_per_job: '0.50' },
};
const login = '检查 MatVenus CLI 登录状态';
const web = (text, cli) => ask({ text, choice: 'web' }, undefined, { cli });

function fixture({ site = origin, version = '1.0.1', respond } = {}) {
  const calls = [];
  const cli = createMatvenusCli({
    locate: async () => '/private-bin',
    run: async (path, args, pinned = true) => {
      assert.equal(path, '/private-bin');
      calls.push(args);
      const command = args.join(' ');
      if (command === '--version') return { name: 'matvenus', version };
      if (command === 'config show') {
        assert.equal(pinned, false);
        return { api_url: site, storage: 'private-folder' };
      }
      assert.equal(pinned, true);
      if (respond) return respond(args);
      assert.equal(command, 'auth status');
      return { credential_source: 'private-vault', account: { auth_kind: 'key', status: 'ACTIVE', id: 'private-id' } };
    },
  });
  return { cli, calls };
}

test.beforeEach(t => {
  const prior = process.env.MATVENUS_API_KEY;
  delete process.env.MATVENUS_API_KEY;
  t.after(() => {
    if (prior === undefined) delete process.env.MATVENUS_API_KEY;
    else process.env.MATVENUS_API_KEY = prior;
  });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//);
    return realFetch(url, init);
  });
});

test('检查本机安装只调用版本命令，检查身份时不输出路径、凭据来源或账号', async () => {
  for (const text of ['MatVenus CLI 版本', 'MatVenus CLI 已安装吗？', 'matvenus --version']) {
    const { cli, calls } = fixture();
    const result = await web(text, cli);
    assert.deepEqual(calls, [['--version']]);
    assert.deepEqual(result.trace[0].output, { via: 'cli', version: '1.0.1', status: 'installed' });
    assert.match(result.answer, /未验证登录/);
  }
  for (const text of [login, '验证 MatVenus 连接', 'matvenus --json auth status']) {
    const { cli, calls } = fixture();
    const result = await web(text, cli);
    assert.deepEqual(calls, [['--version'], ['config', 'show'], ['auth', 'status']]);
    assert.deepEqual(result.trace[0].output,
      { via: 'cli', source: origin, version: '1.0.1', status: 'ready', authenticated: true });
    assert.doesNotMatch(JSON.stringify(result), /private-/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('缺失、不兼容和站点错误时不读取身份，不转发底层异常', async () => {
  const missing = createMatvenusCli({ locate: async () => undefined });
  assert.deepEqual(await missing.status(), { status: 'unavailable' });
  for (const version of ['0.9.0', '1.0.0', '1.0.1 private-value', null]) {
    const { cli, calls } = fixture({ version });
    assert.deepEqual(await cli.status(), { status: 'unavailable' });
    assert.deepEqual(calls, [['--version']]);
  }
  const { cli, calls } = fixture({ site: 'https://example.invalid' });
  assert.deepEqual(await cli.status(), { status: 'wrong_site', version: '1.0.1' });
  await assert.rejects(cli.job(id), /站点/);
  assert.ok(calls.every(([op]) => ['--version', 'config'].includes(op)));
  for (const loginRequired of [true, false]) {
    const broken = fixture({ respond() { throw Object.assign(Error('private-fault'), { loginRequired }); } });
    const result = await web(login, broken.cli);
    assert.equal(result.trace[0].output.status, loginRequired ? 'login_required' : 'error');
    assert.equal(result.trace[0].output.authenticated, false);
    assert.doesNotMatch(JSON.stringify(result), /private-/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('CLI 目录按游标读取，工具筛选在本机完成，保留精确价格并剔除原始契约', async () => {
  const { cli, calls } = fixture({ respond(args) {
    const offset = Number(args.at(-1));
    return offset === 0
      ? { items: [{ ...item, contract: { tool_id: 'other' }, display: { name_zh: '其他' } }],
          limit: 100, offset, next_offset: 1 }
      : { items: [item], limit: 100, offset, next_offset: null };
  } });
  const reply = await web('MatVenus CLI tools show demo_viewer', cli);
  assert.deepEqual(calls.slice(2), ['0', '1'].map(offset => ['tools', 'list', '--limit', '100', '--offset', offset]));
  const result = reply.trace[0].output;
  assert.equal(result.total, 2);
  assert.equal(result.matched, 1);
  assert.equal(result.via, 'cli');
  assert.deepEqual(result.tools[0].price, item.price);
  assert.match(reply.answer, /0\.50 元\/次.*预冻结 1\.00 元/);
  assert.doesNotMatch(JSON.stringify(reply), /private-/);
  for (const text of ['MatVenus CLI 有哪些工具？', 'matvenus --json tools list']) {
    const all = await web(text, cli);
    assert.equal(all.trace[0].output.matched, 2);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('错误分页不产生不完整目录，公开 API 回退不附身份，界面明确来源', async () => {
  const { cli } = fixture({ respond: () => ({ items: [item], offset: 0, limit: 100, next_offset: 0 }) });
  await assert.rejects(cli.catalog(x => x), /格式异常/);
  fetch.mock.mockImplementation(async () => Response.json([item]));
  const answer = await web('MatVenus CLI 上 Demo 怎么计费？', cli);
  assert.equal(answer.trace[0].output.via, 'public_api');
  assert.equal(answer.trace[0].output.fallback, true);
  assert.match(answer.answer, /公开 API，未验证账号/);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, origin + '/v1/tools?limit=100&offset=0');
  assert.deepEqual(init.headers, { Accept: 'application/json' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('单个已有任务只传 UUID，过滤名称、编号和文件，不可通过参数注入其他操作', async () => {
  const { cli, calls } = fixture({ respond: () => ({
    id, status: 'RUNNING', result_available: false, name: 'private-name', files: ['private-file'],
  }) });
  for (const value of ['--version', id + ' --config test', id + '\n', [id], '', null])
    await assert.rejects(cli.job(value), /任务编号/);
  assert.equal(calls.length, 0);
  for (const text of ['查看 MatVenus 任务进度 ' + id.toUpperCase(), 'matvenus jobs show ' + id]) {
    const result = await web(text, cli);
    assert.deepEqual(calls.at(-1), ['jobs', 'show', id]);
    assert.deepEqual(result.trace[0].output, { source: origin, via: 'cli', status: 'RUNNING', result_available: false });
    assert.doesNotMatch(JSON.stringify(result), /private-|abcdef01/);
  }
  const other = fixture({ respond: () => ({ id: 'wrong', status: 'RUNNING', result_available: false }) });
  assert.match((await web('matvenus jobs show ' + id, other.cli)).answer, /数据格式/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('认证与任务查询完全依赖本机 CLI，未安装时提示安装命令，错误不泄露私密信息', async () => {
  const { cli } = fixture();
  assert.equal((await web('验证 MatVenus 连接', cli)).trace[0].output.via, 'cli');
  assert.equal((await web(login, cli)).trace[0].output.via, 'cli');
  const missingReply = await web('验证 MatVenus 连接', null);
  assert.equal(missingReply.trace[0].output.status, 'unavailable');
  assert.match(missingReply.answer, /@matwings\/matvenus-cli.*matvenus login/);
  const broken = fixture({ respond() { throw Error('private-error'); } });
  const result = await web('查 MatVenus CLI 任务状态 ' + id, broken.cli);
  assert.ok(result.trace[0].output.error);
  assert.doesNotMatch(JSON.stringify(result), /private-|mvk_/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('否定、说明、离线、本地附件或不确定的任务编号不自动触发 CLI 查询', async () => {
  const { cli, calls } = fixture();
  const files = createFiles();
  const { key } = await files.put('notes.txt', Buffer.from('data'));
  const skills = Object.fromEntries(Object.keys(skillList).map(name => [name, { description: name }]));
  for (const options of [
    { online: false }, { attachment: key }, { text: '不要用 MatVenus CLI 查工具目录' },
    { text: '如何检查 MatVenus CLI 登录状态' },
    { text: 'matvenus jobs show ' + id + ' ' + id }, { text: 'MatVenus CLI 任务状态' },
  ]) {
    const turn = researchTurn({ files, cli, skills, trace: [], online: true, text: login, ...options });
    assert.equal(turn.publicPlan(), null);
    if (options.online === false || options.attachment) {
      assert.ok(!turn.tools.some(t => t.name.startsWith('matvenus_')));
    }
  }
  fetch.mock.mockImplementation(async () => Response.json([]));
  await matvenusTurn('介绍其他 CLI 的用法', cli).matvenus_tools({});
  assert.equal(calls.length, 0);
});

test('桌面连接检查只接受同源空对象，不能传入命令行或返回账户信息', async t => {
  const { cli, calls } = fixture();
  const server = await startServer({ cli });
  t.after(() => server.close());
  const post = (body, site = server.origin) => fetch(server.origin + '/api/platform/cli', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: site }, body: JSON.stringify(body),
  });
  assert.equal((await post({}, 'https://example.invalid')).status, 403);
  for (const body of [[], { args: ['--version'] }, { site: 'elsewhere' }]) assert.equal((await post(body)).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await post({})).json(), { version: '1.0.1', status: 'ready' });
  assert.equal(calls.length, 3);
});
