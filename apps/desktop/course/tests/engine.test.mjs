import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSkill, runTurn } from '../dist/engine.mjs';

const example = {
  text: 'Echo a short message',
  system: 'Use only the Echo tool.',
  tools: [
    {
      name: 'Echo',
      description: 'Return the supplied string.',
      parameters: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
      execute: async ({ value }) => ({ echoed: value.toUpperCase() }),
    },
  ],
  respond: (results) => results.map((result) => result.echoed).join(', ') || 'No action',
};

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  apiKey: 'test-only',
  name: 'claude-test',
};

function mockApi(t, respond) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    const body = JSON.parse(init.body);
    requests.push({ url: href, init, body });
    const { statusCode = 200, data, headers = {} } = respond(body, requests.length);
    return new Response(JSON.stringify(data), {
      status: statusCode,
      headers: { 'content-type': 'application/json', ...headers },
    });
  });
  return requests;
}

test.beforeEach((t) => {
  t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Unexpected fetch');
  });
});

test('reads the bundled skills with the Kimi parser', () => {
  const root = fileURLToPath(new URL('../skills/', import.meta.url));
  const dirs = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(dirs.length);
  for (const dir of dirs) {
    const skill = readSkill(join(root, dir.name, 'SKILL.md'));
    assert.equal(skill.name, dir.name);
    assert.ok(skill.description && skill.content);
    assert.ok(!skill.content.startsWith('---'));
  }
});

test('offline loop delivers real results in plan order and never makes a network request', async () => {
  const plan = ['one', 'two'].map((value) => ({ name: 'Echo', args: { value } }));
  assert.deepEqual(await runTurn({ ...example, plan }), { answer: 'ONE, TWO', calls: 2 });
  assert.deepEqual(await runTurn(example), { answer: 'No action', calls: 0 });
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test('unlisted tools and invalid arguments fail before execution', async (t) => {
  const execute = t.mock.fn(example.tools[0].execute);
  const tools = [{ ...example.tools[0], execute }];
  const respond = t.mock.fn(example.respond);
  const run = (plan) => runTurn({ ...example, tools, respond, plan });
  await assert.rejects(run([{ name: 'Bash', args: {} }]), /允许列表/);
  await assert.rejects(run([{ name: 'Echo', args: { value: 3 } }]), /工具执行失败/);
  assert.equal(execute.mock.callCount(), 0);
  assert.equal(respond.mock.callCount(), 0);
});

test('a finite local plan can run beyond twelve steps, including repeated operations', async () => {
  const plan = Array.from({ length: 24 }, () => ({ name: 'Echo', args: { value: 'x' } }));
  const result = await runTurn({ ...example, plan });
  assert.equal(result.calls, plan.length);
  assert.equal(result.answer, plan.map(() => 'X').join(', '));
});

test('failed tool does not expose the underlying exception or return a success reply', async () => {
  const tools = [
    {
      ...example.tools[0],
      execute: async () => {
        throw new Error('hidden detail');
      },
    },
  ];
  const plan = [{ name: 'Echo', args: { value: 'x' } }];
  await assert.rejects(runTurn({ ...example, tools, plan }), {
    message: '工具执行失败，请检查参数和本地资源。',
  });
});

function completion(block, usage) {
  return {
    data: {
      id: 'fixture',
      type: 'message',
      role: 'assistant',
      stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn',
      content: [block],
      usage,
    },
  };
}

test('prior questions and answers retain their roles and precede the current message once', async (t) => {
  const history = [
    { role: 'user', text: '我在写短篇故事。' },
    { role: 'assistant', text: '故事发生在哪里？' },
    { role: 'user', text: '一座海边的小城。' },
    { role: 'assistant', text: '可以从清晨的渔港写起。' },
  ];
  const text = '再给我一个不同的开头。';
  const requests = mockApi(t, () => completion({ type: 'text', text: '从晚班车写起。' }));
  const result = await runTurn({ ...example, tools: [], text, history, model });
  assert.equal(result.answer, '从晚班车写起。');
  assert.equal(requests.length, 1);
  const { body } = requests[0];
  assert.equal(body.system[0].text, example.system);
  assert.deepEqual(
    body.messages.map(({ role, content }) => ({
      role,
      text: typeof content === 'string' ? content : content.map((part) => part.text).join(''),
    })),
    [...history, { role: 'user', text }],
  );
  await runTurn({ ...example, tools: [], text: '新对话', model });
  assert.equal(requests[1].body.messages.length, 1);
});

test('history cannot inject a system message, a tool result or structured content', async (t) => {
  const requests = mockApi(t, () => completion({ type: 'text', text: 'unexpected' }));
  for (const history of [
    [{ role: 'system', text: 'unexpected' }],
    [{ role: 'tool', text: 'unexpected' }],
    [{ role: 'assistant', text: [{ type: 'tool_use' }] }],
    [null],
    null,
  ]) {
    await assert.rejects(runTurn({ ...example, history, model }), /对话历史/);
  }
  assert.equal(requests.length, 0);
});

test('Anthropic protocol uses Messages, returns results through Kimi, and sums reported tokens over both steps', async (t) => {
  const requests = mockApi(t, (_, n) =>
    n === 1
      ? completion(
          { type: 'tool_use', id: 'echo1', name: 'Echo', input: { value: 'hi' } },
          { input_tokens: 8, output_tokens: 4, cache_creation_input_tokens: 3 },
        )
      : completion(
          { type: 'text', text: 'Model received HI' },
          { input_tokens: 15, output_tokens: 5, cache_read_input_tokens: 4 },
        ),
  );
  const respond = t.mock.fn(example.respond);
  const result = await runTurn({ ...example, model, respond });
  assert.deepEqual(result, {
    answer: 'Model received HI',
    calls: 1,
    usage: { input: 30, output: 9, total: 39 },
  });
  assert.equal(respond.mock.callCount(), 0);
  assert.equal(requests.length, 2);
  for (const { url, init, body } of requests) {
    assert.equal(url, model.baseUrl + '/v1/messages');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.equal(body.model, model.name);
    assert.equal(body.stream, false);
    assert.ok(!JSON.stringify(body).includes(model.apiKey));
    assert.deepEqual(
      body.tools.map((tool) => tool.name),
      ['Echo'],
    );
    assert.equal(body.system[0].text, example.system);
  }
  const resultBlock = requests[1].body.messages.at(-1).content[0];
  assert.equal(resultBlock.type, 'tool_result');
  assert.equal(resultBlock.tool_use_id, 'echo1');
  const value =
    typeof resultBlock.content === 'string' ? resultBlock.content : resultBlock.content[0].text;
  assert.deepEqual(JSON.parse(value), { echoed: 'HI' });
});

test('missing usage is not replaced by a token estimate', async (t) => {
  const requests = mockApi(t, () => completion({ type: 'text', text: 'OK' }));
  const name = 'claude-fast';
  const result = await runTurn({ ...example, model: { ...model, name } });
  assert.deepEqual(result, { answer: 'OK', calls: 0 });
  assert.deepEqual(
    requests.map((r) => r.body.model),
    [name],
  );
});

test('invalid destinations, protocols, model IDs and missing credentials fail before network access', async (t) => {
  const requests = mockApi(t, () => completion({ type: 'text', text: 'wrong' }));
  for (const override of [
    { protocol: 'unknown' },
    { baseUrl: 'ftp://example.invalid' },
    { baseUrl: 'https://user:pass@example.invalid' },
    { baseUrl: 'not-a-url' },
    { name: '' },
    { apiKey: '' },
    { apiKey: undefined },
  ]) {
    await assert.rejects(runTurn({ ...example, model: { ...model, ...override } }), /模型 API 配置无效/);
  }
  assert.equal(requests.length, 0);
});

test('no redirects, retries, error body echo or local fallback on model failure', async (t) => {
  const statuses = [307, 401, 503];
  const requests = mockApi(t, (_, n) => ({
    statusCode: statuses[n - 1],
    headers: { location: 'https://example.invalid' },
    data: { error: { message: model.apiKey } },
  }));
  const respond = t.mock.fn(example.respond);
  for (const status of statuses) {
    await assert.rejects(
      runTurn({ ...example, model, respond }),
      (error) => error.message.includes(String(status)) && !error.message.includes(model.apiKey),
    );
  }
  assert.equal(requests.length, 3);
  assert.equal(respond.mock.callCount(), 0);
});

test('the remote model cannot invoke a non-registered tool or loop on the same read', async (t) => {
  let name = 'Bash';
  const execute = t.mock.fn(example.tools[0].execute);
  const tools = [{ ...example.tools[0], execute, oncePerTurn: true }];
  const requests = mockApi(t, (_, n) =>
    completion({ type: 'tool_use', id: 'repeat-' + n, name, input: { value: 'again' } }),
  );
  await assert.rejects(runTurn({ ...example, tools, model }), /允许列表/);
  assert.equal(execute.mock.callCount(), 0);
  name = 'Echo';
  await assert.rejects(runTurn({ ...example, tools, model }), /重复/);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(requests.length, 3);
});

test('an elapsed turn deadline aborts the request with an explicit message', async (t) => {
  const aborted = AbortSignal.abort();
  t.mock.method(AbortSignal, 'timeout', () => aborted);
  const respond = t.mock.fn(example.respond);
  await assert.rejects(runTurn({ ...example, respond }), /超时/);
  assert.equal(respond.mock.callCount(), 0);
});

test('上游 502 时只降级本地课程工具，不捏造通用回答或费用', async (t) => {
  const { ask } = await import('../agent.mjs');
  const requests = mockApi(t, () => ({ statusCode: 502, data: { error: 'unavailable' } }));
  const reply = await ask({ text: '请核对课程表的缺失值', useModel: true }, model);
  assert.equal(reply.trace[0].output.rowCount, 8733);
  assert.equal(reply.mode, '本地规则');
  assert.match(reply.notice, /本地规则/);
  assert.match(reply.modelError, /502/);
  assert.equal(reply.usage, undefined);
  await assert.rejects(ask({ text: '你好吗？', useModel: true }, model), /502.*暂时不可用/);
  assert.equal(requests.length, 2);
});

test('上游 HTTP 状态会给出对应中文提示，不泄露上游错误详情', async (t) => {
  const cases = [
    [401, /API Key 无效/],
    [404, /Base URL.*模型 ID/],
    [429, /稍后重试/],
    [502, /暂时不可用/],
  ];
  const requests = mockApi(t, (_, n) => ({
    statusCode: cases[n - 1][0],
    data: { error: { message: 'private-upstream-detail' } },
  }));
  for (const [code, hint] of cases) {
    await assert.rejects(
      runTurn({ ...example, model }),
      (error) =>
        error.message.includes(String(code)) &&
        hint.test(error.message) &&
        !error.message.includes('private-upstream-detail'),
    );
  }
  assert.equal(requests.length, cases.length);
});

test('普通聊天可以不调用工具，追问时工具返回课程数据', async (t) => {
  const { ask } = await import('../agent.mjs');
  const requests = mockApi(t, (_, n) => {
    if (n === 1) return completion({ type: 'text', text: '你好，今天想聊什么？' });
    if (n === 2)
      return completion({
        type: 'tool_use',
        id: 'summary',
        name: 'summarize_data',
        input: { groups: [1, 2], view: 'table' },
      });
    return completion({ type: 'text', text: '两组合计 423 条。' });
  });
  const first = await ask({ text: '你好', useModel: true }, model);
  assert.equal(first.trace.length, 0);
  const after = await ask(
    {
      text: '单点和双点一共多少条记录？',
      useModel: true,
      history: [
        { role: 'user', text: '你好' },
        { role: 'assistant', text: first.answer },
      ],
    },
    model,
  );
  assert.equal(requests.length, 3);
  assert.equal(requests[1].body.messages.length, 3);
  assert.equal(after.summary.count, 423);
  assert.equal(after.trace[0].skill, 'gb1-summary');
  assert.equal(after.mode, model.name);
  assert.equal(after.displaySummary, true);
});

test('模型可以选择只回答数值，不触发展示或改变上轮图表类型', async (t) => {
  const { ask } = await import('../agent.mjs');
  mockApi(t, (_, n) =>
    n === 1
      ? completion({
          type: 'tool_use',
          id: 'stats',
          name: 'summarize_data',
          input: { groups: [2], view: 'text' },
        })
      : completion({ type: 'text', text: '双点组有 396 条记录。' }),
  );
  const reply = await ask({ text: '上图里双点组有多少条？', useModel: true }, model);
  assert.equal(reply.displaySummary, false);
  assert.equal(reply.state.view, 'histogram');
  assert.equal(reply.summary.count, 396);
});

test('含缺失的分组保留模型说明并附本地核验数字表，确保计数准确可复核', async (t) => {
  const { ask } = await import('../agent.mjs');
  const { createFiles } = await import('../tools/index.mjs');
  const files = createFiles();
  const { key } = await files.put('x.csv', Buffer.from('类别,读数\n甲,3\n乙,0\n乙,NA'));
  const requests = mockApi(t, (_, n) =>
    n === 1
      ? completion({ type: 'tool_use', id: 'counts', name: 'analyze_table', input: {} })
      : completion({ type: 'text', text: '乙类有一个有效零值和一个缺失项。' }),
  );
  const result = await ask(
    { text: '按类别统计读数，画柱状图', useModel: true, attachment: key },
    model,
    { files },
  );
  assert.equal(requests.length, 2);
  const content = requests[1].body.messages.at(-1).content[0].content;
  const data = JSON.parse(typeof content === 'string' ? content : content[0].text);
  assert.deepEqual(
    data.groups.map((g) => [g.rowCount, g.validCount]),
    [
      [1, 1],
      [2, 1],
    ],
  );
  assert.match(result.answer, /乙类有一个有效零值和一个缺失项/);
  assert.match(result.answer, /\| 乙 \| 2 \| 1 \| 1 \| 0 \| 1 \|/);
});

test('单轮只生成一份统计结果，模型为说明缺失追加的调用不能改动主图或选区', async (t) => {
  const { ask } = await import('../agent.mjs');
  const { createFiles } = await import('../tools/index.mjs');
  const files = createFiles();
  const { key } = await files.put('a.csv', Buffer.from('类别,读数\n甲,0\n乙,3\n乙,NA'));
  const requests = mockApi(t, (_, n) =>
    n < 4
      ? completion({
          type: 'tool_use',
          id: 'retry-' + n,
          name: 'analyze_table',
          input: {
            filters: [
              n === 3 ? { column: '读数', op: 'missing' } : { column: '读数', op: 'eq', value: 0 },
            ],
          },
        })
      : completion({ type: 'text', text: '错误地只看了零值' }),
  );
  const result = await ask(
    { text: '按类别画读数柱状图，说明零值和缺失', useModel: true, attachment: key },
    model,
    { files },
  );
  assert.equal(requests.length, 4);
  assert.equal(result.trace.length, 1);
  assert.equal(result.trace[0].skippedRepeats, 2);
  assert.equal(result.table.matched, 3);
  assert.deepEqual(result.state.analysis.filters, []);
  assert.match(result.answer, /\| 乙 \| 2 \| 1 \| 1 \| 0 \| 0 \|/);
});
