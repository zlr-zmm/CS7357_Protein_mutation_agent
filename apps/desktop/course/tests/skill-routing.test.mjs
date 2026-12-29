import assert from 'node:assert/strict';
import test from 'node:test';

import { ask } from '../agent.mjs';
import { createFiles } from '../tools/index.mjs';

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://model.example.test',
  name: 'routing-fixture',
  apiKey: 'test-only',
};

async function runTool(t, options, name, input, context = {}) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), model.baseUrl + '/v1/messages');
    requests.push(JSON.parse(init.body));
    const call = requests.length === 1;
    return Response.json({
      id: 'message-' + requests.length,
      type: 'message',
      role: 'assistant',
      stop_reason: call ? 'tool_use' : 'end_turn',
      content: call
        ? [{ type: 'tool_use', id: 'call', name, input }]
        : [{ type: 'text', text: '查询完成。' }],
    });
  });
  const result = await ask({ ...options, useModel: true }, model, context);
  assert.equal(result.mode, model.name);
  assert.equal(requests.length, 2);
  assert.equal(result.trace[0].status, 'ok', result.trace[0].output.error);
  const reply = requests[1].messages.at(-1).content[0];
  assert.equal(reply.type, 'tool_result');
  const payload = typeof reply.content === 'string' ? reply.content : reply.content[0].text;
  return {
    result,
    tools: requests[0].tools.map((tool) => tool.name),
    system: requests[0].system.map((item) => item.text).join('\n'),
    received: JSON.parse(payload),
  };
}

async function readings(rows = ['R01,0', 'R02,4', 'R03,6']) {
  const files = createFiles();
  const csv = ['编号,读数', ...rows].join('\n');
  const { key } = await files.put('readings.csv', Buffer.from(csv));
  return { files, attachment: key };
}

test('单纯 GB1 分组比较只提供相关统计和展示能力', async (t) => {
  const { tools, received } = await runTool(
    t,
    { text: '比较单点和双点突变的适应度分布' },
    'summarize_data',
    { groups: [1, 2], view: 'histogram' },
  );
  assert.equal(received.count, 423);
  assert.ok(tools.includes('summarize_data'));
  assert.ok(tools.includes('analyze_table'));
  const unrelated = [
    'lookup_protein', 'open_structure', 'web_search', 'search_papers', 'fetch_url',
    'lookup_rows', 'query_rows',
  ];
  assert.deepEqual(tools.filter((n) => n.startsWith('matvenus_') || unrelated.includes(n)), []);
});

test('附件分析不携带内置数据集的来源、参考变体或结构编号', async (t) => {
  const { files, attachment } = await readings();
  const { system, received } = await runTool(
    t,
    { text: '统计读数均值', attachment },
    'analyze_table',
    { column: '读数' },
    { files },
  );
  assert.equal(received.matched, 3);
  assert.doesNotMatch(system, /gb1_course\.csv|VDGV|1PGA/i);
});

test('公开蛋白查询保留检索工具，不携带 GB1 案例说明', async (t) => {
  const read = async (url) => {
    assert.equal(new URL(url).pathname, '/uniprotkb/P04040.json');
    return JSON.stringify({ primaryAccession: 'P04040', sequence: { length: 527 } });
  };
  const { tools, system, received } = await runTool(
    t,
    { text: '介绍一下 P04040' },
    'lookup_protein',
    { query: 'P04040' },
    { read },
  );
  assert.ok(tools.includes('lookup_protein'));
  assert.equal(received.accession, 'P04040');
  assert.doesNotMatch(system, /gb1_course\.csv|VDGV|1PGA/i);
});

test('查询紧凑编号时补回模型漏掉的编号，保留前导零', async (t) => {
  const { files, attachment } = await readings();
  const { result, received } = await runTool(
    t,
    { text: '查询R01、R99', attachment },
    'lookup_rows',
    { idColumn: '编号', ids: ['R01'] },
    { files },
  );
  assert.deepEqual(result.trace[0].output.rows, [['R01', '0']]);
  assert.deepEqual(received, { matched: 1, missing: ['R99'], displayedLocally: true });
});

test('口头报告 GB1 样本量和均值时不生成文档', async () => {
  const result = await ask({ text: '请报告双点突变的样本量和均值', choice: 'offline' });
  assert.equal(result.summary.count, 396);
  assert.ok(Number.isFinite(result.summary.mean));
  assert.ok(!result.trace.some((call) => call.output.markdown));
});

test('口头报告附件样本量和均值时不生成文档', async () => {
  const { files, attachment } = await readings();
  const result = await ask(
    { text: '请报告读数的样本量和均值', attachment, choice: 'offline' },
    undefined,
    { files },
  );
  assert.equal(result.table.count, 3);
  assert.equal(result.table.mean, 10 / 3);
  assert.ok(!result.trace.some((call) => call.output.markdown));
});

test('命中全部 25 行时仅模型端的 20 行摘录标为截断', async (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => 'R' + i + ',' + i);
  const { files, attachment } = await readings(rows);
  const { result, received } = await runTool(
    t,
    { text: '按读数排名前25', attachment },
    'query_rows',
    { sortBy: '读数', order: 'desc', limit: 25 },
    { files },
  );
  const local = result.trace[0].output;
  assert.equal(local.rows.length, 25);
  assert.equal(local.truncated, false);
  assert.equal(received.totalMatched, 25);
  assert.deepEqual(received.rows, local.rows.slice(0, 20));
  assert.equal(received.truncated, true);
});

test('报告回执中的 matched 与实际报告范围一致', async (t) => {
  const { files, attachment } = await readings();
  const { state } = await ask(
    { text: '只看读数大于0', attachment, choice: 'offline' },
    undefined,
    { files },
  );
  const { result, received } = await runTool(
    t,
    { text: '按当前范围生成报告', state },
    'table_report',
    {},
    { files },
  );
  assert.match(result.trace[0].output.markdown, /当前范围 2 行/);
  assert.equal(received.generated, true);
  assert.deepEqual(received.query.filters, state.analysis.filters);
  assert.equal(received.matched, 2);
});
