import assert from 'node:assert/strict';
import test from 'node:test';
import { ask, initial, InvalidRequest } from '../agent.mjs';

const start = { groups: [1, 3], sites: [40], view: 'table' };

test('常见课程问题与离线工具参数一致', async () => {
  for (const [text, tool, args] of [
    ['只看0点和1点和2点组', 'summarize_data', { groups: [0, 1, 2], view: 'table' }],
    ['高亮 39、40、54 位', 'show_reference', { sites: [39, 40, 54], resetCamera: false }],
    ['高亮全部课程位点', 'show_reference', { sites: initial.sites, resetCamera: false }],
    ['按当前范围生成报告', 'make_report', {}],
    ['比较单点和双点突变的均值与中位数', 'summarize_data', { groups: [1, 2], view: 'comparison' }],
    ['在参考结构上只高亮第 39 和 54 位', 'show_reference', { sites: [39, 54], resetCamera: false }],
    ['检查数据质量，零值代表缺失吗？', 'audit_data', {}],
  ]) {
    const { trace } = await ask({ text, state: start });
    assert.deepEqual(
      trace.map((t) => [t.tool, t.args]),
      [[tool, args]],
      text,
    );
  }
});

test('只问数字时直接回答，要求比较分布时分开统计并显示图形', async () => {
  const counts = await ask({ text: '单点和双点突变一共有多少条记录？' });
  assert.equal(counts.displaySummary, false);
  assert.equal(counts.summary.count, 423);
  const comparison = await ask({ text: '比较单点和双点突变的适应度分布' });
  assert.equal(comparison.displaySummary, true);
  assert.equal(comparison.state.view, 'histogram');
  assert.deepEqual(comparison.summary.byGroupBins.map(g => g.counts.reduce((a, b) => a + b)), [27, 396]);
});

test('本地对话沿用上轮分组和视图，切换统计范围不影响高亮', async () => {
  let state = start;
  for (const [text, groups, view] of [
    ['比较单点和双点突变', [1, 2], 'comparison'],
    ['只看双点突变的分布', [2], 'histogram'],
    ['再加上三点组', [2, 3], 'histogram'],
    ['显示表格', [2, 3], 'table'],
    ['去掉双点组', [3], 'table'],
    ['恢复全部分组', initial.groups, 'table'],
  ]) {
    const response = await ask({ text, state });
    assert.equal(response.mode, '本地规则');
    assert.deepEqual(response.state, { groups, view, sites: start.sites }, text);
    assert.deepEqual(
      response.trace.map((t) => t.tool),
      ['summarize_data'],
    );
    state = response.state;
  }
});

test('本地对话可追加、移除和清空高亮，重置视角不修改标记', async () => {
  let state = start;
  for (const [text, sites, resetCamera] of [
    ['在结构上高亮 39 和 54 位', [39, 54], false],
    ['再加上 40', [39, 40, 54], false],
    ['取消第 39 号残基的标记', [40, 54], false],
    ['重置视角', [40, 54], true],
    ['清除高亮', [], false],
    ['复位视角', [], true],
    ['显示全部位点', initial.sites, false],
    ['换成 V39 和 G41', [39, 41], false],
  ]) {
    const response = await ask({ text, state });
    assert.deepEqual(response.state, { ...start, sites }, text);
    assert.equal(response.resetCamera, resetCamera, text);
    assert.deepEqual(
      response.trace.map((t) => t.tool),
      ['show_reference'],
    );
    state = response.state;
  }
});

test('全表核验与分组统计独立，报告使用同一条指令最终选区', async () => {
  const response = await ask({
    text: '核对全表数据质量，只看双点组的分布，同时高亮 39、54 位并生成报告',
    state: start,
  });
  assert.deepEqual(response.state, { groups: [2], sites: [39, 54], view: 'histogram' });
  assert.deepEqual(
    response.trace.map((t) => t.tool),
    ['audit_data', 'summarize_data', 'show_reference', 'make_report'],
  );
  assert.match(response.trace.at(-1).output.markdown, /统计范围为2 点组。/);
  assert.match(response.trace.at(-1).output.markdown, /标记位置为 39、54/);
  const audit = await ask({ text: '核对全表数据质量', state: start });
  assert.deepEqual(
    audit.trace.map((t) => t.tool),
    ['audit_data'],
  );
  assert.deepEqual(audit.state, start);
  const report = await ask({ text: '生成报告', state: start });
  assert.deepEqual(
    report.trace.map((t) => t.tool),
    ['make_report'],
  );
  assert.deepEqual(report.state, start);
});

test('分别处理同一指令的范围和操作词，不把恢复分组当作镜头复位', async () => {
  for (const [text, groups, sites] of [
    ['高亮39和54位，取消单点组', [3], [39, 54]],
    ['恢复全部分组，清除高亮', initial.groups, []],
    ['只看突变数为2的记录，标记 39 至 41 位，再去掉40', [2], [39, 41]],
    ['显示 1 到 3 组的表格，结构只标记第５４号', [1, 2, 3], [54]],
    ['对比野生型、单点和两点突变，清除高亮后标记第 39 位', [0, 1, 2], [39]],
    ['对比组 1 和组 4，高亮全部四个位点', [1, 4], initial.sites],
    ['显示全部五组，同时标记第 39 位到第 41 位', initial.groups, [39, 40, 41]],
  ]) {
    const response = await ask({ text, state: start });
    assert.deepEqual(response.state.groups, groups, text);
    assert.deepEqual(response.state.sites, sites, text);
    assert.equal(response.resetCamera, false, text);
  }
});

test('越界范围和空选区直接报错，保留原选择，不执行后续操作', async () => {
  for (const [text, message] of [
    ['只看 2、5 组，同时高亮39位', /0 到 4/],
    ['切换到第六组', /0 到 4/],
    ['只看突变数为五', /0 到 4/],
    ['只看突变数为 1.5 的记录', /整数/],
    ['去掉单点组和三点组', /至少保留一个分组/],
    ['取消所有分组', /至少保留一个分组/],
    ['标记 39、55 位并生成报告', /39、40、41、54/],
    ['高亮39到54位', /39、40、41、54/],
    ['高亮第 39 位到第 54 位', /39、40、41、54/],
    ['显示第 20 号残基', /39、40、41、54/],
  ]) {
    const state = structuredClone(start);
    await assert.rejects(
      ask({ text, state }),
      (e) => e instanceof InvalidRequest && message.test(e.message),
      text,
    );
    assert.deepEqual(state, start);
  }
});
