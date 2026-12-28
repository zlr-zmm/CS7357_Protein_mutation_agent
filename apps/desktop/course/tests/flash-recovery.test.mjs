import assert from 'node:assert/strict';
import test from 'node:test';
import { startServer } from '../server.mjs';

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  name: 'claude-fast',
  apiKey: 'private-test-token',
};
const item = {
  contract: { tool_id: 'demo_viewer', display_name: 'Demo Viewer' },
  display: { name_zh: '演示查看器' },
  execution_mode: 'production',
  compute_type: 'CPU',
  price: { currency: 'CNY', billing_mode: 'per_job', initial_hold_amount: '1.00', price_per_job: '0.50' },
};
const tool = (id, input, name = 'matvenus_tools') => ({ type: 'tool_use', id, name, input });
const catalogItems = Array.from({ length: 13 }, (_, i) => ({
  ...item,
  contract: { tool_id: 'viewer_' + String(i).padStart(2, '0'), display_name: 'Viewer ' + i },
  display: { name_zh: '查看器 ' + i },
}));

async function chat(t, batches, statusCode = 200) {
  const realFetch = globalThis.fetch;
  let reads = 0;
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    if (href.startsWith('http://127.0.0.1:')) return realFetch(url, init);
    if (href === 'https://open.matvenus.com/v1/tools?limit=100&offset=0') {
      reads++;
      assert.deepEqual(init.headers, { Accept: 'application/json' });
      return Response.json([item, ...catalogItems]);
    }
    assert.equal(href, model.baseUrl + '/v1/messages');
    assert.equal(JSON.parse(init.body).model, model.name);
    const content = batches[step++];
    const data =
      statusCode === 200
        ? {
            type: 'message',
            role: 'assistant',
            id: 'reply-' + step,
            content,
            stop_reason: content.some((part) => part.type === 'tool_use') ? 'tool_use' : 'end_turn',
            usage: { input_tokens: 10, output_tokens: 2 },
          }
        : { error: { message: 'private-upstream-detail' } };
    return new Response(JSON.stringify(data), {
      status: statusCode,
      headers: { 'content-type': 'application/json' },
    });
  });

  const server = await startServer({ resolveModel: (choice) => (choice === 'llm' ? model : null), cli: null });
  t.after(() => server.close());
  const response = await realFetch(server.origin + '/api/ask', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ choice: 'llm', useModel: true, text: '查资料' }),
  });
  const body = await response.json();
  assert.doesNotMatch(JSON.stringify(body), /private-/);
  assert.equal(step, batches.length);
  return { status: response.status, body, reads };
}

for (const parallel of [true, false]) {
  test('模型' + (parallel ? '同批' : '逐轮') + '执行 13 个不同查询后能完整返回模型回复和工具记录', async (t) => {
    const queries = catalogItems.map(({ contract }, i) => tool('call-' + i, { query: contract.tool_id }));
    const batches = parallel ? [queries] : queries.map((call) => [call]);
    const answer = '全部 13 项查询均已完成。';
    const { status, body, reads } = await chat(t, [...batches, [{ type: 'text', text: answer }]]);
    assert.equal(status, 200);
    assert.equal(reads, 1);
    assert.equal(body.answer, answer);
    assert.equal(body.usage.total, 12 * (batches.length + 1));
    assert.equal(body.trace.length, queries.length);
    assert.deepEqual(
      body.trace.map((entry) => entry.args.query).sort(),
      queries.map((call) => call.input.query).sort(),
    );
    for (const entry of body.trace) {
      assert.equal(entry.tool, 'matvenus_tools');
      assert.equal(entry.output.matched, 1);
      assert.equal(entry.output.tools[0].id, entry.args.query);
    }
  });
}

test('模型后续请求未开放的工具时保留已完成的结果，未执行的调用不写入记录', async (t) => {
  const first = tool('first', { query: 'demo' });
  const blocked = tool('blocked', { query: 'private-input' }, 'unavailable_tool');
  const { status, body, reads } = await chat(t, [[first], [blocked]]);
  assert.equal(status, 200);
  assert.equal(reads, 1);
  assert.match(body.notice, /未开放|允许列表|不可用|未注册|不支持/);
  assert.match(body.answer, /演示查看器/);
  assert.deepEqual(body.usage, { input: 20, output: 4, total: 24 });
  assert.equal(body.trace.length, 1);
  assert.equal(body.trace[0].tool, first.name);
  assert.deepEqual(body.trace[0].args, first.input);
  assert.equal(body.trace[0].output.tools[0].id, 'demo_viewer');
});

test('并行的重复查询只读取一次，不会中断同批或下一步的新查询', async (t) => {
  const query = (id, term) => tool(id, { query: term });
  const { status, body } = await chat(t, [
    [query('a', 'demo'), query('b', 'demo')],
    [query('c', 'demo'), query('d', 'viewer_01')],
    [query('e', 'viewer_02')],
    [{ type: 'text', text: '查询完成。' }],
  ]);
  assert.equal(status, 200);
  assert.equal(body.notice, undefined);
  assert.equal(body.answer, '查询完成。');
  assert.deepEqual(
    body.trace.map((c) => c.args.query),
    ['demo', 'viewer_01', 'viewer_02'],
  );
});

test('整批重复已有查询时返回真实结果、原因及模型报告的用量', async (t) => {
  const { status, body } = await chat(t, [
    [tool('one', { query: 'demo' })],
    [tool('repeat', { query: 'demo' })],
  ]);
  assert.equal(status, 200);
  assert.match(body.notice, /重复/);
  assert.equal(body.trace.length, 1);
  assert.match(body.answer, /演示查看器/);
  assert.equal(body.usage.total, 24);
});

for (const [label, call, hint] of [
  [
    '工具未开放',
    tool('blocked', { query: 'private-input' }, 'unavailable_tool'),
    /未开放|允许列表|不可用|未注册|不支持/,
  ],
  ['参数不合规', tool('invalid', { query: 42, other: 'private-input' }), /参数/],
]) {
  test('模型首次调用' + label + '时明确提示原因，不执行工具或泄露输入', async (t) => {
    const { status, body, reads } = await chat(t, [[call]]);
    assert.ok(status >= 400 && status < 500, '应返回 4xx，实际为 ' + status);
    assert.equal(reads, 0);
    assert.match(body.error, hint);
  });
}

test('上游 API 429 限流错误返回清晰提示，不暴露上游响应内容', async (t) => {
  const { status, body, reads } = await chat(t, [[]], 429);
  assert.equal(status, 502);
  assert.equal(reads, 0);
  assert.match(body.error, /模型 API.*429.*稍后重试/);
});
