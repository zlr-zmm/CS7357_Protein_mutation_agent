import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { createHistory } from '../history.mjs';
import { startServer } from '../server.mjs';
import { createFiles } from '../tools/index.mjs';

const providerModel = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  name: 'claude-pro',
  apiKey: 'phase2-test-key',
};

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

test('POST /api/ask/stream 真实流式输出 thinking_delta / tool_start / tool_end / text_delta / done', async (t) => {
  const realFetch = globalThis.fetch;
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    if (href.startsWith('http://127.0.0.1:')) return realFetch(url, init);
    assert.equal(href, providerModel.baseUrl + '/v1/messages');
    const body = JSON.parse(init.body);
    assert.equal(body.stream, true);
    step++;
    if (step === 1) {
      const sse =
        [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', model: providerModel.name, usage: { input_tokens: 100 } } })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先查询双点突变 Top 3。' } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'query_rows', input: {} } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ filters: [{ column: 'n_mutations', op: 'in', value: ['2'] }], sortBy: 'fitness', order: 'desc', limit: 3 }) } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}`,
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } })}`,
        ].join('\n\n') + '\n\n';
      return new Response(sse, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    }
    const sse =
      [
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm2', model: providerModel.name, usage: { input_tokens: 150 } } })}`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '双点突变中适应度最高的是 ' } })}`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '前三位变体。' } })}`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 30 } })}`,
      ].join('\n\n') + '\n\n';
    return new Response(sse, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  const server = await startServer({
    resolveModel: () => providerModel,
    cli: null,
  });
  t.after(() => server.close());

  const res = await realFetch(server.origin + '/api/ask/stream', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: '哪些双点突变适应度最高？',
      useModel: true,
      choice: 'llm',
      requestId: 'req-stream-1',
    }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const events = parseSse(await res.text());
  const types = events.map((e) => e.event);
  assert.ok(types.includes('meta'));
  assert.ok(types.includes('thinking_delta'));
  assert.ok(types.includes('tool_start'));
  assert.ok(types.includes('tool_end'));
  assert.ok(types.includes('text_delta'));
  assert.ok(types.includes('done'));
  const done = events.find((e) => e.event === 'done').data;
  assert.equal(done.answer, '双点突变中适应度最高的是 前三位变体。');
  assert.match(done.thinking, /先查询双点突变 Top 3/);
  assert.equal(done.rowsResult.rows.length, 3);
  assert.equal(done.rowsResult.totalMatched, 396);
  assert.equal(done.trace[0].tool, 'query_rows');
  assert.equal(done.trace[0].status, 'ok');
  assert.equal(typeof done.elapsedMs, 'number');
});

test('POST /api/abort 立即中止在途请求，且执行期间不阻塞历史/工作区查询', async (t) => {
  const realFetch = globalThis.fetch;
  const sandbox = await mkdtempDisposable(join(tmpdir(), 'course-abort-'));
  t.after(() => sandbox.remove());
  const history = createHistory(join(sandbox.path, 'SavedChats'));
  let startedResolve;
  const started = new Promise((r) => {
    startedResolve = r;
  });

  t.mock.method(globalThis, 'fetch', (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    if (href.startsWith('http://127.0.0.1:')) return realFetch(url, init);
    startedResolve();
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    });
  });

  const server = await startServer({
    resolveModel: () => providerModel,
    history,
    cli: null,
  });
  t.after(() => server.close());

  const streamPromise = realFetch(server.origin + '/api/ask/stream', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '长时间推理测试', useModel: true, choice: 'llm', requestId: 'abort-me' }),
  });
  await started;

  const histRes = await realFetch(server.origin + '/api/history');
  assert.equal(histRes.status, 200);
  const wsRes = await realFetch(server.origin + '/api/workspace');
  assert.equal(wsRes.status, 200);

  const abortRes = await realFetch(server.origin + '/api/abort', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'abort-me' }),
  });
  assert.deepEqual(await abortRes.json(), { aborted: true });

  const streamRes = await streamPromise;
  const events = parseSse(await streamRes.text());
  const errEvt = events.find((e) => e.event === 'error')?.data;
  assert.equal(errEvt?.aborted, true);
});

test('GB1 Top-K 排名、位点筛选、二维上位热图、中文列名散点图及单值 X 自动释放', async () => {
  const top = await ask({ text: '双点突变中适应度最高的 Top 10 变体是哪些？' });
  assert.equal(top.trace[0].tool, 'query_rows');
  assert.equal(top.rowsResult.rows.length, 10);
  assert.equal(top.rowsResult.totalMatched, 396);
  const fits = top.rowsResult.rows.map((r) => Number(r.fitness));
  assert.ok(fits[0] >= fits[1] && fits[0] > 5);

  const siteFilter = await ask({ text: '只看第 39 位是 A 的突变' });
  assert.equal(siteFilter.trace[0].tool, 'analyze_table');
  assert.ok(siteFilter.table.matched > 0 && siteFilter.table.matched < 8733);
  assert.deepEqual(siteFilter.table.filters, [{ column: 'site_39', op: 'eq', value: 'A' }]);

  const heat = await ask({ text: '按第 39 位和第 40 位画适应度热图' });
  assert.equal(heat.table.view, 'heatmap');
  assert.equal(heat.table.groupBy, 'site_39');
  assert.equal(heat.table.x, 'site_40');
  assert.equal(heat.table.column, 'fitness');
  assert.ok(heat.table.plot.cells.length > 20);

  const filtered = await ask({ text: '只看双点突变且排除零值，画箱线图' });
  assert.equal(filtered.table.matched, 393);
  const scatter = await ask({ text: '画个散点图看看突变数和适应度关系', state: filtered.state });
  assert.equal(scatter.table.view, 'scatter');
  assert.equal(scatter.table.x, 'n_mutations');
  assert.equal(scatter.table.column, 'fitness');
  assert.ok(scatter.table.matched > 1000);
  assert.match(scatter.notice, /已自动解除横轴 n_mutations/);

  const resetRes = await ask({
    text: '',
    state: filtered.state,
    scopeAction: { type: 'reset' },
  });
  assert.equal(resetRes.table.matched, 8733);
  assert.deepEqual(resetRes.scope.filters, []);
  const removeOne = await ask({
    text: '',
    state: filtered.state,
    scopeAction: { type: 'removeFilter', index: 1 },
  });
  assert.equal(removeOne.table.matched, 396);
  assert.equal(removeOne.scope.filters.length, 1);
});

test('离线自然问答：能力介绍、GB1 字段概览、epistasis 概念解释、缺失行全表检出', async () => {
  const hi = await ask({ text: '你好，你能做什么？' });
  assert.match(hi.answer, /CSV/);
  assert.match(hi.answer, /TSV/);
  assert.doesNotMatch(hi.answer, /GB1(?![0-9])|8,733|1PGA/i);
  assert.equal(hi.trace.length, 0);

  const cols = await ask({ text: 'GB1 数据集有多少行？有哪些列？' });
  assert.match(cols.answer, /8,733/);
  assert.match(cols.answer, /variant.*fitness.*n_mutations/);

  const filtered = await ask({ text: '只看双点突变且排除零值' });
  const epi = await ask({ text: '什么是 epistasis？', state: filtered.state });
  assert.match(epi.answer, /上位效应/);
  assert.equal(epi.trace.length, 0);

  const files = createFiles();
  const csv = '编号,类别,读数\nR01,甲,0\nR02,乙,3.5\nR03,丙,NA\n';
  const { key } = await files.put('readings.csv', Buffer.from(csv));
  const f1 = await ask({ text: '按类别统计读数，排除零值', attachment: key }, undefined, { files });
  assert.equal(f1.table.matched, 1);
  const miss = await ask({ text: '哪些行有缺失值？', state: f1.state, attachment: key }, undefined, { files });
  assert.equal(miss.trace[0].tool, 'query_rows');
  assert.equal(miss.rowsResult.totalMatched, 1);
  assert.equal(miss.rowsResult.rows[0]['编号'], 'R03');
});

test('在线模式多工具协作且保留模型正文（报告与表格解释均不被丢弃）', async (t) => {
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    step++;
    const body = JSON.parse(init.body);
    if (step === 1) {
      const names = body.tools.map((x) => x.name);
      assert.ok(names.includes('audit_table'));
      assert.ok(names.includes('analyze_table'));
      assert.ok(names.includes('query_rows'));
      assert.ok(names.includes('table_report'));
      return Response.json({
        id: 's1',
        type: 'message',
        role: 'assistant',
        model: providerModel.name,
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'c1', name: 'audit_table', input: {} },
          { type: 'tool_use', id: 'c2', name: 'table_report', input: {} },
        ],
      });
    }
    return Response.json({
      id: 's2',
      type: 'message',
      role: 'assistant',
      model: providerModel.name,
      stop_reason: 'end_turn',
      content: [
        { type: 'text', text: '全表核验无重复，且已为您生成当前范围的详细分析报告，建议关注甲乙两组差异。' },
      ],
    });
  });

  const files = createFiles();
  const { key } = await files.put('demo.csv', Buffer.from('类别,读数\n甲,1\n乙,5\n'));
  const res = await ask(
    { text: '先核查数据质量再按当前范围生成报告', useModel: true, attachment: key },
    providerModel,
    { files },
  );
  assert.equal(res.trace.length, 2);
  assert.match(res.answer, /建议关注甲乙两组差异/);
});

test('GB18030/GBK、UTF-16 LE、# 注释行 TSV 与 FASTA 上传均能正常解析', async () => {
  const files = createFiles();
  const gbkBytes = Buffer.from([
    0xc0, 0xe0, 0xb1, 0xf0, 0x2c, 0xb6, 0xc1, 0xca, 0xfd, 0x0a,
    0xbc, 0xd7, 0x2c, 0x31, 0x0a,
    0xd2, 0xd2, 0x2c, 0x32, 0x0a,
  ]);
  const gbk = await files.put('excel-gbk.csv', gbkBytes);
  assert.equal(gbk.encoding, 'gb18030');
  assert.deepEqual(gbk.table.columns, ['类别', '读数']);
  assert.equal(gbk.table.rows.length, 2);

  const utf16Content = 'id,val\nA,10\nB,20\n';
  const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Content, 'utf16le')]);
  const u16 = await files.put('utf16.csv', utf16Bytes);
  assert.equal(u16.encoding, 'utf-16le');
  assert.equal(u16.table.rows.length, 2);

  const tsv = await files.put(
    'bio.tsv',
    Buffer.from('# exported from lab\n# date=2026\nid\tscore\nV1\t1.5\nV2\t2.5\n'),
  );
  assert.deepEqual(tsv.table.columns, ['id', 'score']);
  assert.equal(tsv.table.rows.length, 2);

  const fa = await files.put(
    'gb1.fasta',
    Buffer.from('>1PGA_A GB1 domain\nMQYKLILNGKTLKGETTTEAVDAATAEKVFKQYANDNGVDGEWTYDDATKTFTVTE\n'),
  );
  assert.equal(fa.format, 'fasta');
  assert.equal(fa.fasta.count, 1);
  assert.equal(fa.fasta.entries[0].length, 56);
  const faReply = await ask({ text: '看看这个文件', attachment: fa.key }, undefined, { files });
  assert.match(faReply.answer, /1PGA_A.*56 aa/);
});

test('History RESTful CRUD、原地更新、路径脱敏、CLI 缓存与 favicon', async (t) => {
  const realFetch = globalThis.fetch;
  const sandbox = await mkdtempDisposable(join(tmpdir(), 'course-crud-'));
  t.after(() => sandbox.remove());
  const history = createHistory(join(sandbox.path, 'SavedChats'));
  let cliCalls = 0;
  const cli = {
    async status() {
      cliCalls++;
      return { status: 'ready', version: '1.0.2' };
    },
  };
  const server = await startServer({
    configDir: join(sandbox.path, 'cfg'),
    history,
    cli,
    testProvider: async () => ({ ok: true, latencyMs: 12 }),
  });
  t.after(() => server.close());

  const fav = await realFetch(server.origin + '/favicon.ico');
  assert.equal(fav.status, 200);

  const ws = await (await realFetch(server.origin + '/api/workspace')).json();
  assert.equal(ws.provider.configured, false);
  assert.deepEqual(ws.models.map((m) => m.id), ['llm', 'web', 'offline']);

  const secretKey = 'byok-super-secret-value';
  const setProv = await (
    await realFetch(server.origin + '/api/provider', {
      method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: 'openai',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: secretKey,
        model: 'deepseek-chat',
        label: 'DeepSeek 官方',
      }),
    })
  ).json();
  assert.equal(setProv.provider.configured, true);
  assert.equal(setProv.provider.model, 'deepseek-chat');
  assert.ok(!JSON.stringify(setProv).includes(secretKey));

  const check = await (
    await realFetch(server.origin + '/api/models/check', {
      method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).json();
  assert.equal(check.ok, true);

  const postCli = (path, body) =>
    realFetch(server.origin + path, {
      method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  assert.equal((await postCli('/api/matvenus/cli', {})).status, 200);
  assert.equal((await postCli('/api/matvenus/cli', {})).status, 200);
  assert.equal(cliCalls, 1);
  assert.equal((await postCli('/api/matvenus/cli', { force: true })).status, 200);
  assert.equal(cliCalls, 2);

  const created = await (
    await realFetch(server.origin + '/api/history', {
      method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'GB1 探索',
        state: { groups: [1, 2], sites: [39, 40], view: 'histogram' },
        turns: [{ text: '查看 /tmp/demo.csv 路径示例', answer: '已处理。', mode: '本地规则' }],
      }),
    })
  ).json();
  assert.ok(created.id);
  assert.equal(created.title, 'GB1 探索');
  assert.equal(created.messageCount, 1);

  const updated = await (
    await realFetch(server.origin + '/api/history', {
      method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: created.id,
        name: 'GB1 探索',
        state: { groups: [1, 2], sites: [39, 40], view: 'histogram' },
        turns: [
          { text: '第一轮', answer: '答复 1' },
          { text: '第二轮', answer: '答复 2' },
        ],
      }),
    })
  ).json();
  assert.equal(updated.id, created.id);
  assert.equal(updated.messageCount, 2);

  const renamed = await (
    await realFetch(server.origin + '/api/history/' + created.id, {
      method: 'PATCH',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'GB1 双点分析' }),
    })
  ).json();
  assert.equal(renamed.title, 'GB1 双点分析');

  const list = await (await realFetch(server.origin + '/api/history')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'GB1 双点分析');
  const opened = await (await realFetch(server.origin + '/api/history/' + created.id)).json();
  assert.equal(opened.turns.length, 2);

  const deleted = await (
    await realFetch(server.origin + '/api/history/' + created.id, {
      method: 'DELETE',
      headers: { Origin: server.origin },
    })
  ).json();
  assert.deepEqual(deleted, { ok: true, id: created.id });
  assert.deepEqual(await (await realFetch(server.origin + '/api/history')).json(), []);
});

test('BUG-5 回归：多步 query_rows + show_reference 同时保留两步正文、rowsResult 与结构状态且不误标临时预览', async (t) => {
  const off = await ask({ text: '找出双点突变中适应度最高的 Top 10 变体' });
  assert.equal(off.trace[0].tool, 'query_rows');
  assert.equal(off.rowsResult.rows.length, 10);
  assert.equal(off.rowsResult.totalMatched, 396);
  assert.equal(off.preview, false);
  assert.ok(off.scope && off.scope.activeRows === 396);
  assert.doesNotMatch(off.answer, /\|\s*variant\s*\|/);

  const realFetch = globalThis.fetch;
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = typeof url === 'string' ? url : url.url;
    if (href.startsWith('http://127.0.0.1:')) return realFetch(url, init);
    step++;
    let sse;
    if (step === 1) {
      sse =
        [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'ms1', model: providerModel.name, usage: { input_tokens: 100 } } })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'q1', name: 'query_rows', input: {} } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ filters: [{ column: 'n_mutations', op: 'in', value: ['2'] }], sortBy: 'fitness', order: 'desc', limit: 10 }) } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } })}`,
        ].join('\n\n') + '\n\n';
    } else if (step === 2) {
      sse =
        [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'ms2', model: providerModel.name, usage: { input_tokens: 200 } } })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '双点突变中适应度最高的是 VWGF（5.39），第 40 位芳香族替换带来显著正上位效应。' } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 's1', name: 'show_reference', input: {} } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ sites: [39, 40, 41, 54], resetCamera: false }) } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}`,
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 60 } })}`,
        ].join('\n\n') + '\n\n';
    } else {
      sse =
        [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'ms3', model: providerModel.name, usage: { input_tokens: 250 } } })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '已在参考结构 PDB 1PGA A 链标记 39、40、41、54 位。' } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 30 } })}`,
        ].join('\n\n') + '\n\n';
    }
    return new Response(sse, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  const server = await startServer({
    resolveModel: () => providerModel,
    cli: null,
  });
  t.after(() => server.close());

  const res = await realFetch(server.origin + '/api/ask/stream', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '帮我看看哪些双点突变适应度最高，为什么？', useModel: true, choice: 'llm' }),
  });
  const events = parseSse(await res.text());
  const streamedText = events
    .filter((e) => e.event === 'text_delta')
    .map((e) => e.data.delta)
    .join('');
  const done = events.find((e) => e.event === 'done')?.data;
  assert.ok(done);
  assert.equal(done.rowsResult.rows.length, 10);
  assert.equal(done.rowsResult.totalMatched, 396);
  assert.equal(done.preview, false);
  assert.deepEqual(
    done.trace.map((c) => c.tool),
    ['query_rows', 'show_reference'],
  );
  assert.match(done.answer, /VWGF（5\.39）/);
  assert.match(done.answer, /PDB 1PGA A 链/);
  assert.match(streamedText, /VWGF（5\.39）/);
  assert.match(streamedText, /PDB 1PGA A 链/);
  assert.ok(done.summary);
  assert.ok(done.scope);
});
