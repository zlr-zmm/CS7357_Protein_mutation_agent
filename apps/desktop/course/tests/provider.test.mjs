import assert from 'node:assert/strict';
import { mkdtempDisposable, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ask } from '../agent.mjs';
import {
  createProviderStore,
  isProviderModel,
  maskApiKey,
  normalizeBaseUrl,
  testProviderConnection,
} from '../provider.mjs';
import { startServer } from '../server.mjs';

function parseSse(text) {
  const events = [];
  for (const frame of text.split(/\r?\n\r?\n/)) {
    if (!frame.trim()) continue;
    let event = 'message';
    const data = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) events.push({ event, data: JSON.parse(data.join('\n')) });
  }
  return events;
}

test.beforeEach((t) => {
  const keys = [
    'PROTEIN_API_KEY',
    'PROTEIN_API_BASE_URL',
    'PROTEIN_API_MODEL',
    'PROTEIN_API_PROTOCOL',
    'PROTEIN_API_LABEL',
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
});

test('maskApiKey 与 normalizeBaseUrl 正确脱敏与规范化路径', () => {
  assert.equal(maskApiKey(''), '');
  assert.equal(maskApiKey('1234'), '****');
  assert.equal(maskApiKey('123456'), '****56');
  assert.equal(maskApiKey('sk-1234567890abcd'), 'sk-***abcd');
  assert.equal(normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions/', 'openai'), 'https://api.deepseek.com/v1');
  assert.equal(normalizeBaseUrl('https://api.anthropic.com/v1/messages', 'anthropic'), 'https://api.anthropic.com');
  assert.equal(normalizeBaseUrl('https://api.anthropic.com/v1/', 'anthropic'), 'https://api.anthropic.com');
});

test('providerStore 持久化 0600 权限、免重输密钥更新、脱敏预览、环境变量回退与清除', async (t) => {
  const sandbox = await mkdtempDisposable(join(tmpdir(), 'course-provider-'));
  t.after(() => sandbox.remove());

  const store = createProviderStore(sandbox.path);
  assert.deepEqual(store.publicInfo(), { configured: false, hasApiKey: false, source: 'none' });

  const secret = 'sk-super-secret-value-9876';
  const saved = store.save({
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: secret,
    label: 'DeepSeek',
  });
  assert.equal(saved.configured, true);
  assert.equal(saved.protocol, 'openai');
  assert.equal(saved.model, 'deepseek-chat');
  assert.equal(saved.label, 'DeepSeek');
  assert.equal(saved.hasApiKey, true);
  assert.equal(saved.apiKeyPreview, 'sk-***9876');
  assert.equal(saved.source, 'file');
  assert.ok(!JSON.stringify(saved).includes(secret));

  const runtimeModel = store.get();
  assert.equal(runtimeModel.apiKey, secret);
  assert.ok(!JSON.stringify(runtimeModel).includes(secret));

  // Verify strict 0600 file permissions on provider-config.json
  const info = await stat(join(sandbox.path, 'provider-config.json'));
  assert.equal(info.mode & 0o777, 0o600);

  // Fresh store reads persisted file from disk
  const reloaded = createProviderStore(sandbox.path);
  assert.equal(reloaded.get().apiKey, secret);
  assert.equal(reloaded.publicInfo().apiKeyPreview, 'sk-***9876');

  // Update model & protocol WITHOUT re-entering apiKey
  const updated = reloaded.save({
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    label: 'Claude',
  });
  assert.equal(updated.protocol, 'anthropic');
  assert.equal(updated.model, 'claude-sonnet-4-5');
  assert.equal(updated.apiKeyPreview, 'sk-***9876');
  assert.equal(reloaded.get().apiKey, secret);

  // Clear deletes file and logs out
  const cleared = reloaded.clear();
  assert.equal(cleared.configured, false);
  assert.equal(reloaded.get(), null);
  await assert.rejects(stat(join(sandbox.path, 'provider-config.json')));

  // Environment variable fallback when no file exists
  process.env.PROTEIN_API_KEY = 'sk-env-fallback-4321';
  process.env.PROTEIN_API_BASE_URL = 'https://api.moonshot.cn/v1';
  process.env.PROTEIN_API_MODEL = 'kimi-k2-0905-preview';
  process.env.PROTEIN_API_PROTOCOL = 'openai';
  const fromEnv = createProviderStore(sandbox.path);
  assert.equal(fromEnv.publicInfo().configured, true);
  assert.equal(fromEnv.publicInfo().source, 'env');
  assert.equal(fromEnv.publicInfo().apiKeyPreview, 'sk-***4321');
  assert.equal(fromEnv.get().apiKey, 'sk-env-fallback-4321');
});

test('isProviderModel 拒绝无效协议、空白/含凭据 URL 或缺失密钥', () => {
  const base = {
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    name: 'gpt-4.1-mini',
    apiKey: 'sk-valid-key-1234',
  };
  assert.equal(isProviderModel(base), true);
  for (const bad of [
    { protocol: 'gemini' },
    { baseUrl: 'ftp://example.com' },
    { baseUrl: 'https://user:pass@api.openai.com/v1' },
    { baseUrl: 'not-a-url' },
    { name: '' },
    { apiKey: '' },
    { apiKey: 'bad\r\nheader' },
  ]) {
    assert.equal(isProviderModel({ ...base, ...bad }), false);
  }
});

test('testProviderConnection 支持 OpenAI 与 Anthropic 探测及错误映射，且不回显密钥', async () => {
  const secret = 'sk-probe-secret-5555';
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (url === 'https://api.deepseek.com/v1/chat/completions') {
      return Response.json({ id: 'ok' }, { status: 200 });
    }
    if (url === 'https://api.anthropic.com/v1/messages') {
      return Response.json({ id: 'ok' }, { status: 200 });
    }
    if (url.includes('401')) {
      return new Response(secret, { status: 401 });
    }
    if (url.includes('reasoning')) {
      if (JSON.parse(init.body).max_tokens) {
        return new Response('Unsupported parameter: max_tokens, use max_completion_tokens', { status: 400 });
      }
      return Response.json({ id: 'ok' }, { status: 200 });
    }
    throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' });
  };

  const r1 = await testProviderConnection(
    { protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', name: 'deepseek-chat', apiKey: secret },
    { fetchImpl: mockFetch },
  );
  assert.equal(r1.ok, true);
  assert.equal(typeof r1.latencyMs, 'number');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + secret);

  const r2 = await testProviderConnection(
    { protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', name: 'claude-sonnet-4-5', apiKey: secret },
    { fetchImpl: mockFetch },
  );
  assert.equal(r2.ok, true);
  assert.equal(calls[1].init.headers['x-api-key'], secret);
  assert.equal(calls[1].init.headers['anthropic-version'], '2023-06-01');

  // max_completion_tokens retry for OpenAI reasoning models
  const r3 = await testProviderConnection(
    { protocol: 'openai', baseUrl: 'https://reasoning.example/v1', name: 'o3-mini', apiKey: secret },
    { fetchImpl: mockFetch },
  );
  assert.equal(r3.ok, true);

  // 401 never echoes apiKey
  const r4 = await testProviderConnection(
    { protocol: 'openai', baseUrl: 'https://401.example/v1', name: 'gpt-4.1-mini', apiKey: secret },
    { fetchImpl: mockFetch },
  );
  assert.equal(r4.ok, false);
  assert.match(r4.error, /401/);
  assert.match(r4.hint, /API Key 无效/);
  assert.ok(!JSON.stringify(r4).includes(secret));

  // Connection refused
  const r5 = await testProviderConnection(
    { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', name: 'qwen2.5', apiKey: 'ollama' },
    { fetchImpl: mockFetch },
  );
  assert.equal(r5.ok, false);
  assert.match(r5.hint, /Base URL/);
});

test('HTTP 路由：/api/workspace、/api/provider、/api/provider/test、OpenAI+Anthropic 流式问答，且 /api/platform/connection 已移除返回 404', async (t) => {
  const realFetch = globalThis.fetch;
  const sandbox = await mkdtempDisposable(join(tmpdir(), 'course-srv-prov-'));
  t.after(() => sandbox.remove());

  let openaiStep = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    if (href.startsWith('http://127.0.0.1:')) return realFetch(url, init);
    const body = JSON.parse(init.body);
    if (href === 'https://api.deepseek.com/v1/chat/completions') {
      if (body.max_tokens === 1) return Response.json({ id: 'probe-ok' });
      openaiStep++;
      if (openaiStep === 1) {
        const sse = [
          `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '先核对 GB1 总行数。' } }] })}`,
          `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tc1', type: 'function', function: { name: 'audit_data', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}`,
          'data: [DONE]',
        ].join('\n\n') + '\n\n';
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      const sse = [
        `data: ${JSON.stringify({ id: 'c2', choices: [{ index: 0, delta: { role: 'assistant', content: 'GB1 课程表共 8,733 行。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 } })}`,
        'data: [DONE]',
      ].join('\n\n') + '\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (href === 'https://api.anthropic.com/v1/messages') {
      if (body.max_tokens === 1) return Response.json({ id: 'probe-ok' });
      const sse = [
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'a1', model: body.model, usage: { input_tokens: 20 } } })}`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anthropic 流式响应正常。' } })}`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } })}`,
      ].join('\n\n') + '\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    throw new Error('Unexpected fetch: ' + href);
  });

  const server = await startServer({ configDir: sandbox.path, cli: null });
  t.after(() => server.close());
  const post = (path, body) =>
    realFetch(server.origin + path, {
      method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  // Removed /api/platform/connection returns 404
  const removed = await post('/api/platform/connection', { key: 'mvk_1234567890' });
  assert.equal(removed.status, 404);

  // Initial unconfigured workspace
  const ws0 = await (await realFetch(server.origin + '/api/workspace')).json();
  assert.equal(ws0.provider.configured, false);
  assert.equal(ws0.credentialSource, 'cli');
  assert.deepEqual(ws0.models.map((m) => m.id), ['llm', 'web', 'offline']);
  assert.equal(ws0.models[0].available, false);

  // Calling /api/ask with useModel: true when unconfigured returns clean 400
  const unconf = await post('/api/ask', { text: '你好', useModel: true, choice: 'llm' });
  assert.equal(unconf.status, 400);
  assert.match((await unconf.json()).error, /填写模型 API/);

  // Save OpenAI-compatible config
  const secret = 'sk-deepseek-secret-7788';
  const saved = await (
    await post('/api/provider', {
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: secret,
      label: 'DeepSeek',
    })
  ).json();
  assert.equal(saved.provider.configured, true);
  assert.equal(saved.provider.apiKeyPreview, 'sk-***7788');
  assert.equal(saved.models[0].available, true);
  assert.equal(saved.models[0].label, 'DeepSeek');
  assert.ok(!JSON.stringify(saved).includes(secret));

  // Test connection without re-sending apiKey
  const tested = await (await post('/api/provider/test', {})).json();
  assert.equal(tested.ok, true);
  assert.ok(!JSON.stringify(tested).includes(secret));

  // Stream OpenAI turn with reasoning_content + audit_data tool call
  const streamRes = await post('/api/ask/stream', {
    text: '核对 GB1 课程表有多少行',
    useModel: true,
    choice: 'llm',
  });
  const events = parseSse(await streamRes.text());
  assert.ok(events.some((e) => e.event === 'thinking_delta'));
  assert.ok(events.some((e) => e.event === 'tool_start'));
  assert.ok(events.some((e) => e.event === 'tool_end'));
  const done = events.find((e) => e.event === 'done').data;
  assert.equal(done.mode, 'DeepSeek');
  assert.equal(done.trace[0].tool, 'audit_data');
  assert.match(done.answer, /8,733/);
  assert.match(done.thinking, /先核对 GB1/);

  // Update to Anthropic WITHOUT re-entering apiKey
  const switched = await (
    await post('/api/provider', {
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
      label: 'Claude',
    })
  ).json();
  assert.equal(switched.provider.protocol, 'anthropic');
  assert.equal(switched.provider.apiKeyPreview, 'sk-***7788');

  // Stream Anthropic turn
  const anthRes = await post('/api/ask/stream', {
    text: '你好',
    useModel: true,
    choice: 'llm',
  });
  const anthDone = parseSse(await anthRes.text()).find((e) => e.event === 'done').data;
  assert.equal(anthDone.answer, 'Anthropic 流式响应正常。');
  assert.equal(anthDone.mode, 'Claude');

  // Clear config
  const cleared = await (await post('/api/provider', { clear: true })).json();
  assert.equal(cleared.provider.configured, false);
  assert.equal(cleared.models[0].available, false);
});

test('ask() 支持直接传入 OpenAI 协议模型', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://api.example.test/v1/chat/completions');
    return Response.json({
      id: 'chatcmpl-1',
      choices: [{ index: 0, message: { role: 'assistant', content: '直接 OpenAI 回答。' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  const model = {
    protocol: 'openai',
    baseUrl: 'https://api.example.test/v1',
    name: 'gpt-4.1-mini',
    apiKey: 'sk-direct-1234',
  };
  const res = await ask({ text: '你好', useModel: true }, model);
  assert.equal(res.answer, '直接 OpenAI 回答。');
  assert.equal(res.usage.total, 15);
});
