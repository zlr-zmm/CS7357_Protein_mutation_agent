import assert from 'node:assert/strict';
import test from 'node:test';
import { ask, displaySnapshot } from '../agent.mjs';

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  name: 'claude-fast',
  apiKey: 'fixture-only',
};
const article = 'https://example.org/articles/sample';
const snippet = '检索片段占位符'.repeat(35);
const fullText = '长文占位符'.repeat(900);

async function read(url) {
  if (url === article) return '<html><body><article>' + fullText + '</article></body></html>';
  const u = new URL(url);
  if (u.hostname === 'en.wikipedia.org') return JSON.stringify({ query: { search: [] } });
  assert.equal(u.hostname, 'www.bing.com');
  const title = u.searchParams.get('q');
  return (
    '<rss><channel><item><title>' +
    title +
    '</title><link>' +
    article +
    '</link><description>' +
    snippet +
    '</description></item></channel></rss>'
  );
}

async function simulate(t, replies, text = '检索公开资料并概括') {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => (ms === 90_000 ? deadline.signal : timeout(ms)));
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    assert.equal(href, model.baseUrl + '/v1/messages');
    assert.equal(JSON.parse(init.body).model, model.name);
    const reply = replies[step++];
    if (reply === 'timeout') {
      deadline.abort();
      throw deadline.signal.reason;
    }
    const statusCode = typeof reply === 'number' ? reply : 200;
    const data =
      statusCode === 200
        ? {
            type: 'message',
            id: 'test-' + step,
            role: 'assistant',
            content: reply,
            stop_reason: reply.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn',
            usage: { input_tokens: 11, output_tokens: 6 },
          }
        : { error: { message: 'hidden-upstream-error' } };
    return new Response(JSON.stringify(data), {
      status: statusCode,
      headers: { 'content-type': 'application/json' },
    });
  });
  const result = await ask({ text, useModel: true }, model, { read });
  assert.equal(step, replies.length);
  assert.doesNotMatch(JSON.stringify(result), /hidden-/);
  return result;
}

for (const failure of ['服务不可用', '工具未开放', '超时']) {
  test('模型查询 52 次后' + failure + '，保留每条工具记录，回复不拼接网页和搜索片段', async (t) => {
    const searches = Array.from({ length: 51 }, (_, i) => ({
      type: 'tool_use',
      id: 'search-' + i,
      name: 'web_search',
      input: { query: 'example ' + i },
    }));
    const fetchPage = { type: 'tool_use', id: 'page', name: 'fetch_url', input: { url: article } };
    const denied = {
      type: 'tool_use',
      id: 'denied',
      name: 'unavailable_tool',
      input: { query: 'hidden-argument' },
    };
    const last = failure === '超时' ? 'timeout' : failure === '服务不可用' ? 503 : [denied];
    const result = await simulate(t, [searches, [fetchPage], last]);
    assert.equal(result.partial, true);
    assert.equal(result.trace.length, 52);
    const records = result.trace.filter((entry) => entry.tool === 'web_search');
    assert.deepEqual(
      records.map((entry) => entry.args.query).sort(),
      searches.map((call) => call.input.query).sort(),
    );
    for (const { output } of records) assert.equal(output.results[0].snippet, snippet);
    assert.equal(result.trace.at(-1).tool, 'fetch_url');
    assert.equal(result.trace.at(-1).output.text, fullText);
    assert.ok(result.answer.trim() && result.answer.length < 450, '回复长度为 ' + result.answer.length);
    assert.doesNotMatch(result.answer + result.notice, /检索片段占位符|长文占位符/);
    if (failure === '超时') {
      assert.match(result.notice, /超时/);
      assert.equal(result.usage.total, 34);
    } else if (failure === '服务不可用') {
      assert.match(result.notice, /503|服务暂/);
      assert.doesNotMatch(result.notice, /允许列表|未开放/);
    } else {
      assert.match(result.notice, /未开放|允许列表|未注册|不支持/);
      assert.doesNotMatch(result.notice, /503/);
      assert.deepEqual(result.usage, { input: 33, output: 18, total: 51 });
    }
  });
}

test('模型返回 thinking 和 text 两类内容时默认仅保留普通回答', async (t) => {
  const result = await simulate(t, [
    [
      { type: 'thinking', thinking: 'hidden-placeholder', signature: 'hidden-signature' },
      { type: 'text', text: '这是显示给用户的答复。' },
    ],
  ]);
  assert.equal(result.answer, '这是显示给用户的答复。');
  assert.equal(result.hasThinking, true);
  assert.deepEqual(result.trace, []);
});

test('模型文本中的思考前缀不会进入正文，Markdown 中的代码保留', async (t) => {
  const code = '示例代码 ' + String.fromCharCode(96) + '<think>' + String.fromCharCode(96);
  const result = await simulate(t, [
    [{ type: 'text', text: '<think>hidden-prefix</think>\n<thinking>hidden-again</thinking>\n' + code }],
  ]);
  assert.equal(result.hasThinking, true);
  assert.equal(result.answer, code);
});

test('旧版超时快照恢复后正文简短，原始记录仍可展开', () => {
  const snapshot = displaySnapshot({
    turns: [
      {
        answer: fullText,
        notice: '本轮运行超时，已停止。以下是本轮已返回的工具结果。',
        trace: [{ tool: 'fetch_url', output: { url: article, text: fullText } }],
      },
    ],
  });
  const turn = snapshot.turns[0];
  assert.equal(turn.partial, true);
  assert.equal(turn.notice, '本轮运行超时，已停止。');
  assert.equal(turn.trace[0].output.text, fullText);
  assert.doesNotMatch(turn.answer, /长文占位符/);
});

test('离线模式下请求 ESMFold2 预测给出联网提示，不调用外网', async () => {
  const result = await ask({ text: '使用 ESMFold2 预测一下 P04040', choice: 'offline', useModel: false });
  assert.deepEqual(result.trace, []);
  assert.equal(result.mode, '本地规则');
  assert.match(result.answer, /离线模式.*联网/);
  assert.equal(result.usage, undefined);
});

for (const text of [
  '解释一下蛋白折叠原理',
  '请查看已有的预测结构',
  '请打开 P00000 的 AlphaFold 预测结构',
]) {
  test('在线模型正常处理知识与已有结构请求 ' + text, async (t) => {
    const result = await simulate(t, [[{ type: 'text', text: '收到。' }]], text);
    assert.notEqual(result.mode, '本地规则');
  });
}
