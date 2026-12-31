import assert from 'node:assert/strict';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { createFiles } from '../tools/index.mjs';
import { workspace } from '../runtime/analysis.mjs';
import { asset } from '../runtime/assets.mjs';
const model = {
  protocol: 'anthropic',
  baseUrl: 'https://model.example.test',
  name: 'analysis-fixture',
  apiKey: 'fixture-only',
};
function scripted(t, calls) {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), model.baseUrl + '/v1/messages');
    const req = JSON.parse(init.body);
    assert.ok(req.tools.some((x) => x.name === 'run_python'));
    assert.ok(!req.tools.some((x) => ['analyze_table', 'summarize_data'].includes(x.name)));
    const input = calls.shift();
    return Response.json({
      id: 'm' + calls.length,
      type: 'message',
      role: 'assistant',
      stop_reason: input ? 'tool_use' : 'end_turn',
      content: input
        ? [{ type: 'tool_use', id: 'c' + calls.length, name: 'run_python', input }]
        : [{ type: 'text', text: '已回答' }],
    });
  });
}
test('online notebook executes model code, retries a failed selection and preserves scope across previews', async (t) => {
  const files = createFiles();
  const { key } = await files.put('unknown.csv', Buffer.from('X,Y\n01,20\n02,40'));
  const selected = { columns: ['X', 'Y'], rows: [['02', 40]] };
  const calls = [];
  const ws = workspace({
    async run(job) {
      calls.push(job);
      return {
        stdout: '1',
        selected: job.code.startsWith('select') ? selected : null,
        tables: [{ title: 'chosen', table: selected }],
        files: [],
      };
    },
  });
  scripted(t, [
    { code: 'print(1)', scope: 'replace' },
    { code: 'select(raw.iloc[1:])', scope: 'replace' },
    null,
    { code: 'print(len(raw))', scope: 'preview' },
    null,
    null,
  ]);
  const send = (text, state) =>
    ask({ text, state, attachment: key, useModel: true }, model, { files, workspace: ws });
  const a = await send('留下后一行');
  assert.deepEqual(
    a.trace.map((c) => c.status),
    ['error', 'ok']
  );
  assert.equal(a.scope.activeRows, 1);
  assert.match(ws.get(a.artifacts[0].id).bytes.toString(), /02/);
  const b = await send('顺便看看原表多少行', a.state);
  assert.deepEqual(calls.at(-1).active, selected);
  assert.equal(b.scope.activeRows, 1);
  const c = await send('适应度等于0', b.state);
  assert.equal(c.trace.length, 0);
  assert.equal(c.state.notebook, b.state.notebook);
  const reset = await ask({ state: b.state, scopeAction: { type: 'reset' } }, undefined, {
    files,
    workspace: ws,
  });
  assert.equal(reset.scope.activeRows, 2);
  assert.ok(!reset.state.notebook);
});
test('execution origin serves only bundled files', async () => {
  assert.equal((await asset('https://compute.invalid/worker.js')).status, 200);
  for (const url of [
    'https://other.invalid/',
    'https://compute.invalid/%2Fetc%2Fpasswd',
    'file:///tmp/example',
    'https://compute.invalid/data/a',
  ]) {
    assert.equal((await asset(url)).status, 403);
  }
});

test('a computed final answer closes the turn without another model call', async (t) => {
  const ws = workspace({
    async run() {
      return { answer: 'computed 7', stdout: '', selected: null, tables: [], files: [] };
    },
  });
  scripted(t, [{ code: 'finish(7)', scope: 'preview' }]);
  const r = await ask({ text: '给出计算结果', useModel: true }, model, { workspace: ws });
  assert.equal(r.answer, 'computed 7');
  assert.equal(r.calls, 1);
});

test('没有产物的核查由模型读回输出后逐项回答', async (t) => {
  const ws = workspace({
    async run() {
      return { answer: null, stdout: 'missing=1; zero=1; first=001', tables: [], files: [] };
    },
  });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    const first = ++requests === 1;
    if (!first) assert.match(JSON.stringify(body.messages.at(-1)), /missing=1; zero=1; first=001/);
    return Response.json({
      id: 'audit' + requests,
      type: 'message',
      role: 'assistant',
      stop_reason: first ? 'tool_use' : 'end_turn',
      content: first
        ? [
            {
              type: 'tool_use',
              id: 'audit',
              name: 'run_python',
              input: {
                scope: 'preview',
                code: "print('missing=1; zero=1; first=001'); finish('核查完毕。')",
              },
            },
          ]
        : [{ type: 'text', text: '缺失和零值各 1 条，保留编号 001。' }],
    });
  });
  const r = await ask({ useModel: true, text: '核查缺失和零值，编号保留前导零吗？' }, model, {
    workspace: ws,
  });
  assert.equal(requests, 2);
  assert.match(r.answer, /001/);
});

test('最终解读不可用时保留本轮实际标准输出', async (t) => {
  const ws = workspace({
    async run() {
      return { stdout: '合计 41', tables: [], files: [] };
    },
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (calls++) return Response.json({ error: { message: 'unavailable' } }, { status: 503 });
    return Response.json({
      id: 'a',
      type: 'message',
      role: 'assistant',
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 'sum',
          name: 'run_python',
          input: { scope: 'preview', code: "print('合计 41')" },
        },
      ],
    });
  });
  const r = await ask({ useModel: true, text: '核对合计' }, model, { workspace: ws, retries: 1 });
  assert.equal(r.partial, true);
  assert.match(r.answer, /合计 41/);
});

test('同轮重写文件只返回最新版本，结果表不向模型自动附加原始行', async (t) => {
  let n = 0;
  const ws = workspace({
    async run() {
      return {
        stdout: 'mean=0.73',
        tables: n ? [] : [{ title: 'rows', table: { columns: ['id'], rows: [['private-row']] } }],
        files: [{ name: 'result.csv', data: Buffer.from(String(++n)).toString('base64') }],
      };
    },
  });
  scripted(t, [{ scope: 'preview', code: 'export1()' }, { scope: 'preview', code: 'export2()' }, null]);
  const r = await ask({ useModel: true, text: '导出并校验' }, model, { workspace: ws });
  assert.equal(r.artifacts.length, 2);
  assert.equal(ws.get(r.artifacts[1].id).bytes.toString(), '2');
  assert.ok(!JSON.stringify(r.trace[0].output).includes('private-row'));
  assert.equal(r.trace[0].output.stdout, 'mean=0.73');
});
