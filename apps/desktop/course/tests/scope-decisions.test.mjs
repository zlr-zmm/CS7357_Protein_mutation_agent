import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { ask } from '../agent.mjs';
import { createFiles } from '../tools/index.mjs';

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://model.example.test',
  name: 'scope-fixture',
  apiKey: 'test-only',
};

// Replace only model transport. Use the normal request parser, tool loop and state updates.
function scriptedModel(t, actions, answer = '操作结束。') {
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), model.baseUrl + '/v1/messages');
    const action = actions[step++];
    return Response.json({
      id: 'message-' + step,
      type: 'message',
      role: 'assistant',
      stop_reason: action ? 'tool_use' : 'end_turn',
      content: action
        ? [{ type: 'tool_use', id: 'tool-' + step, name: action[0], input: action[1] }]
        : [{ type: 'text', text: answer }],
    });
  });
}

async function selectedReadings() {
  const files = createFiles();
  const bytes = await readFile(new URL('./fixtures/demo.csv', import.meta.url));
  const { key } = await files.put('demo.csv', bytes);
  const first = await ask(
    { text: '按类别统计读数，只看读数大于0', attachment: key, choice: 'offline' },
    undefined,
    { files },
  );
  assert.equal(first.table.matched, 3);
  return { state: first.state, files };
}

const report = ['table_report', {}];
const empty = ['analyze_table', { column: '读数', filters: [{ column: '读数', op: 'gt', value: 99 }] }];

for (const [scenario, actions] of [
  ['筛选为空后仍请求报告', [empty, report]],
  ['筛选为空后直接宣称成功', [empty]],
  ['跳过筛选直接请求报告', [report]],
]) {
  test('模型' + scenario + '，不能用之前的三行冒充新结果', async (t) => {
    const { state, files } = await selectedReadings();
    scriptedModel(t, actions, '已生成报告。');
    const result = await ask({ text: '只保留读数大于99并生成报告', state, useModel: true }, model, { files });
    assert.equal(result.mode, model.name);
    assert.ok(result.trace.some((call) => call.output.error));
    assert.ok(!result.trace.some((call) => call.output.markdown));
    assert.doesNotMatch(result.answer, /已生成报告/);
    assert.match(result.answer, /筛选|条件|匹配|无记录|未生成/);
    assert.deepEqual(result.state, state);
  });
}

test('模型纠正失败的分析后可以对本轮成功筛选的记录出报告', async (t) => {
  const { state, files } = await selectedReadings();
  scriptedModel(t, [
    ['analyze_table', { column: '不存在的列' }],
    ['analyze_table', { column: '读数', filters: [{ column: '读数', op: 'gt', value: 3 }] }],
    report,
  ]);
  const result = await ask({ text: '只保留读数大于3并生成报告', state, useModel: true }, model, { files });
  assert.equal(result.trace[0].status, 'error');
  assert.equal(result.scope.activeRows, 2);
  assert.equal(result.table.mean, 4.5);
  assert.match(result.trace.at(-1).output.markdown, /当前范围 2 行/);
});

for (const useModel of [false, true]) {
  test((useModel ? '模型' : '离线') + '恢复零值并生成报告时，仍限于双点组', async (t) => {
    const first = await ask({ text: '只看双点且排除零值', choice: 'offline' });
    assert.equal(first.table.matched, 393);
    if (useModel) scriptedModel(t, [['analyze_table', {}], report]);
    const result = await ask(
      { text: '恢复零值并生成报告', state: first.state, useModel },
      useModel ? model : undefined,
    );
    assert.equal(result.scope.activeRows, 396);
    assert.equal(result.table.zeroCount, 3);
    assert.match(result.trace.at(-1).output.markdown, /当前范围 396 行/);
  });
}

for (const input of [{}, { sortBy: 'fitness', order: 'desc', limit: 3 }]) {
  test('模型排名参数缺省时沿用请求的双点范围和前三名 ' + JSON.stringify(input), async (t) => {
    scriptedModel(t, [['query_rows', input]]);
    const result = await ask({ text: '双点突变里适应度最高的前3个是哪些？', useModel: true }, model);
    assert.equal(result.rowsResult.totalMatched, 396);
    assert.equal(result.rowsResult.rows.length, 3);
    assert.equal(result.rowsResult.rows[0].variant, 'VWGF');
    assert.equal(result.scope.activeRows, 396);
  });
}

for (const currentOnly of [true, false]) {
  test('模型缺失行查询按' + (currentOnly ? '指定的当前范围' : '默认的原表') + '检查，不改变筛选', async (t) => {
    const { state, files } = await selectedReadings();
    scriptedModel(t, [['query_rows', { missingOnly: true }]]);
    const text = (currentOnly ? '当前范围' : '') + '哪些行有缺失值？';
    const result = await ask({ text, state, useModel: true }, model, { files });
    assert.deepEqual(result.rowsResult.rows.map((row) => row.编号), currentOnly ? [] : ['R04']);
    assert.equal(result.scope.activeRows, 3);
    assert.deepEqual(result.state, state);
  });
}

test('只问另一组的样本量不会把下次报告切换到那一组', async () => {
  const first = await ask({ text: '只看双点', choice: 'offline' });
  const count = await ask({ text: '单点突变有多少条？', state: first.state });
  assert.equal(count.summary.count, 27);
  assert.equal(count.displaySummary, false);
  assert.deepEqual(count.state, first.state);
  const result = await ask({ text: '按当前范围生成报告', state: count.state });
  assert.match(result.trace.at(-1).output.markdown, /共 396 条/);
});

test('临时预览和报告出现在同一条指令时，导出仍以原选区为准', async () => {
  const first = await ask({ text: '只看双点且排除零值' });
  const result = await ask({ text: '临时预览三点突变并生成报告', state: first.state });
  assert.equal(result.preview, true);
  assert.equal(result.table.matched, 2490);
  assert.match(result.trace.at(-1).output.markdown, /当前范围 393 行/);
  assert.deepEqual(result.state, first.state);
});

test('明确只导出排名明细时不生成整个筛选范围的报告', async () => {
  const first = await ask({ text: '双点突变中适应度最高的 Top 10 变体是哪些？' });
  for (const text of ['请仅导出这前10行的报告', '给这 10 条出报告']) {
    const result = await ask({ text, state: first.state });
    assert.ok(!result.trace.some((call) => call.output.markdown));
    assert.match(result.answer, /明细/);
    assert.deepEqual(result.state, first.state);
  }
});

test('离线同时处理概念解释和相应的统计或绘图请求', async () => {
  const heat = await ask({ text: '按第39位和第40位画热图，并解释什么是上位效应' });
  assert.equal(heat.table.view, 'heatmap');
  assert.match(heat.answer, /上位效应/);
  const comparison = await ask({ text: '解释一下适应度，并比较单点和双点的均值' });
  assert.deepEqual(comparison.summary.groups.map(g => g.count), [27, 396]);
  assert.match(comparison.answer, /相对富集/);
});

test('在线统计跳过工具时走本地计算，保留普通问答', async (t) => {
  scriptedModel(t, [], '模型回答');
  const greeting = await ask({ text: '你好', useModel: true }, model);
  assert.equal(greeting.answer, '模型回答');
  const stats = await ask({ text: '比较单点和双点突变的均值', useModel: true }, model);
  assert.equal(stats.mode, '本地规则');
  assert.equal(stats.summary.count, 423);
  assert.doesNotMatch(stats.answer, /模型回答/);
});

test('只查当前范围的零值数，模型另传等于零条件也不缩小范围', async (t) => {
  const first = await ask({ text: '只看双点突变，画箱线图' });
  scriptedModel(t, [['analyze_table', { filters: [{ column: 'fitness', op: 'eq', value: 0 }] }]]);
  const result = await ask({ text: '当前范围有几个零值？', state: first.state, useModel: true }, model);
  assert.equal(result.table.matched, 396);
  assert.equal(result.table.zeroCount, 3);
  assert.deepEqual(result.state, first.state);
});

test('恢复零值时即使模型漏发有效的分组条件，也不扩大到全表', async (t) => {
  const first = await ask({ text: '只看双点且排除零值' });
  scriptedModel(t, [['analyze_table', { filters: [] }], report]);
  const result = await ask({ text: '恢复零值并生成报告', state: first.state, useModel: true }, model);
  assert.equal(result.table.matched, 396);
  assert.match(result.trace.at(-1).output.markdown, /当前范围 396 行/);
});

test('模型用空条件重试没有匹配行的筛选，不能得到全表报告', async (t) => {
  const { state, files } = await selectedReadings();
  scriptedModel(t, [empty, ['analyze_table', { filters: [] }], report], '已生成报告。');
  const result = await ask({ text: '只保留读数大于99并生成报告', state, useModel: true }, model, { files });
  assert.deepEqual(result.state, state);
  assert.ok(!result.trace.some((entry) => entry.output.markdown));
  assert.doesNotMatch(result.answer, /已生成报告/);
});

test('模型仅完成分析时不能宣称报告也已生成', async (t) => {
  const { state, files } = await selectedReadings();
  scriptedModel(t, [['analyze_table', {}]], '已生成报告。');
  const result = await ask({ text: '只保留读数大于3并生成报告', state, useModel: true }, model, { files });
  assert.equal(result.table.matched, 2);
  assert.doesNotMatch(result.answer, /已生成报告/);
  assert.match(result.answer, /未生成报告/);
});

test('明确要求按类别值筛选并生成报告，不能沿用旧范围', async () => {
  const { state, files } = await selectedReadings();
  const result = await ask({ text: '筛选类别为甲并生成报告', state }, undefined, { files });
  assert.equal(result.table.matched, 1);
  assert.match(result.trace.at(-1).output.markdown, /当前范围 1 行/);
});

test('显式否定生成报告时，口头统计仍能完成', async () => {
  const result = await ask({ text: '只看双点，报告均值，不用生成报告', choice: 'offline' });
  assert.equal(result.summary.count, 396);
  assert.ok(!result.trace.some((entry) => entry.output.markdown));
});
