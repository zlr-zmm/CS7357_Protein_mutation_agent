import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { ask, InvalidRequest } from '../agent.mjs';
import { createFiles } from '../tools/index.mjs';

const readings = Buffer.from(
  [
    '编号,类别,时间,读数,批次',
    'R01,甲,1,0,B1',
    'R02,乙,1,2,B1',
    'R03,甲,2,-2,B2',
    'R04,乙,2,NA,B2',
    'R05,甲,3,5,B1',
    'R06,乙,3,4,B1',
  ].join('\n'),
);

function conversation() {
  const files = createFiles();
  let state;
  return async (text, bytes, scopeAction) => {
    const attachment = bytes && (await files.put('input.csv', bytes)).key;
    const reply = await ask({ text, state, attachment, scopeAction, choice: 'offline' }, undefined, {
      files,
    });
    state = JSON.parse(JSON.stringify(reply.state));
    return reply;
  };
}

const ranking = '双点突变中适应度最高的 Top 10 变体是哪些？';
const heatmap = '按第 39 位和第 40 位画适应度热图';

test('内置课程案例逐轮核对排名、位点组合均值及同范围报告', async () => {
  const send = conversation();
  const initial = await send('比较单点和双点');
  assert.deepEqual(initial.summary.groups.map((g) => g.count), [27, 396]);
  const filtered = await send('只看双点且排除零值');
  assert.equal(filtered.table.matched, 393);
  const restored = await send('恢复零值');
  assert.deepEqual([restored.table.matched, restored.table.zeroCount], [396, 3]);
  const top = await send(ranking);
  assert.deepEqual(top.state, restored.state);
  assert.equal(top.rowsResult.rows.length, 10);
  assert.equal(top.rowsResult.rows[0].variant, 'VWGF');
  assert.equal(top.rowsResult.rows[0].fitness, '5.3907325057');
  const heat = await send(heatmap);
  const cells = heat.table.plot.cells;
  assert.equal(cells.length, 192);
  assert.equal(cells.reduce((n, cell) => n + cell.count, 0), 396);
  const weighted = cells.reduce((n, cell) => n + cell.count * cell.value, 0);
  assert.ok(Math.abs(weighted / 396 - restored.table.mean) < 1e-12);
  assert.match(heat.answer, /各组合的均值/);
  await assert.rejects(send('按第 39 位和第 40 位画适应度中位数热图'), InvalidRequest);
  const report = await send('按当前范围生成报告');
  assert.equal(report.scope.activeRows, 396);
  assert.match(report.trace.at(-1).output.markdown, /当前范围 396 行/);
  assert.deepEqual(report.state, heat.state);
});

test('首次查询的匹配范围用于后续分析，临时预览和空结果不改变范围', async () => {
  const send = conversation();
  const preview = await send(ranking + '保持当前范围不变');
  assert.equal(preview.preview, true);
  assert.equal(preview.state.analysis, undefined);
  const empty = await send('双点突变中适应度大于99的 Top 3');
  assert.equal(empty.rowsResult.totalMatched, 0);
  assert.deepEqual(empty.state, preview.state);
  const ranked = await send(ranking);
  assert.equal(ranked.scope.activeRows, 396);
  const report = await send('按当前范围生成报告');
  assert.match(report.trace.at(-1).output.markdown, /当前范围 396 行/);
  const filtered = await send('排除零值');
  const high = await send('只看当前范围中适应度大于4的Top 3');
  assert.equal(high.rowsResult.totalMatched, 13);
  const low = await send('全表最低 5 个记录');
  assert.equal(low.rowsResult.totalMatched, 8733);
  const structure = await send('在参考结构上只高亮第 39 和 54 位');
  assert.deepEqual(structure.state.sites, [39, 54]);
  assert.equal(structure.summary.count, filtered.table.count);
  assert.equal(structure.summary.zeroCount, 0);
  assert.ok(Math.abs(structure.summary.mean - filtered.table.mean) < 1e-12);
  assert.equal(structure.summary.histogram.reduce((n, bin) => n + bin.count, 0), 393);
  const audit = await send('检查数据质量，零值代表缺失吗？');
  assert.equal(audit.trace[0].output.rowCount, 8733);
  assert.equal(audit.table.matched, 393);
  assert.match(audit.answer, /零值是有效实测记录/);
  for (const step of [high, low, structure, audit]) {
    assert.equal(step.scope.activeRows, 393);
    assert.deepEqual(step.state.analysis, filtered.state.analysis);
    assert.deepEqual(step.scope.filters, filtered.scope.filters);
  }
});

test('按位点筛选后查看结构，直方图和分组分箱只统计符合条件的行', async () => {
  const send = conversation();
  await send('比较单点和双点');
  const selected = await send('只看第 39 位是 A 的突变');
  const structure = await send('高亮全部课程位点');
  assert.equal(selected.table.matched, 4);
  assert.equal(structure.summary.count, 4);
  assert.equal(structure.scope.activeRows, 4);
  assert.deepEqual(structure.summary.groups.map((g) => g.count), [0, 4]);
  const bins = structure.summary.byGroupBins;
  assert.equal(bins.length, 2);
  for (const [i, bin] of structure.summary.histogram.entries()) {
    assert.equal(bins[0].counts[i] + bins[1].counts[i], bin.count);
  }
  assert.equal(structure.summary.histogram.at(-1).hi, 9);
});

test('通用表格的排序只使用有效读数，预览、查表与缺失明细不改动当前范围', async () => {
  const send = conversation();
  const initial = await send('按类别分组统计读数，画柱状图', readings);
  assert.deepEqual(initial.table.groups.map((g) => g.mean), [1, 3]);
  const rank = await send('只看类别为乙的记录中读数最高的前 3 名');
  assert.deepEqual(rank.rowsResult.rows.map((r) => r.编号), ['R06', 'R02']);
  assert.equal(rank.scope.activeRows, 6);
  const selected = await send('排除零值后，保持原分组，改成箱线图');
  assert.deepEqual([selected.table.matched, selected.table.min], [4, -2]);
  const peek = await send('只看类别为乙，保持当前范围不变，画读数直方图');
  assert.equal(peek.table.matched, 2);
  assert.deepEqual(peek.state, selected.state);
  const lookup = await send('查询 R01、R99');
  assert.deepEqual(lookup.trace[0].output.missing, ['R99']);
  assert.equal(lookup.trace[0].output.rows[0][3], '0');
  const current = await send('当前范围哪些行有缺失值？');
  assert.equal(current.rowsResult.totalMatched, 0);
  const all = await send('哪些行有缺失值？');
  assert.deepEqual(all.rowsResult.rows.map((r) => r.编号), ['R04']);
  const report = await send('按当前范围生成报告');
  for (const step of [current, all, report, lookup]) {
    assert.equal(step.scope.activeRows, 4);
    assert.deepEqual(step.state, selected.state);
  }
  assert.match(report.trace.at(-1).output.markdown, /原表 6 行，当前范围 4 行/);
  assert.equal((await send('恢复0')).table.matched, 6);
  const narrowed = await send('读数大于1并生成报告');
  assert.match(narrowed.trace.at(-1).output.markdown, /当前范围 3 行/);
});

test('同名附件切换时只为完整课程 CSV 派生位点，移除筛选可重新计算位点图', async () => {
  const send = conversation();
  await send('按类别统计读数，排除零值', readings);
  const course = readFileSync(new URL('../data/gb1_course.csv', import.meta.url));
  const compared = await send('比较单点和双点', course);
  assert.deepEqual(compared.table.groups.map((g) => g.count), [27, 396]);
  const lookup = await send('查询 IDHV、ADGV');
  assert.deepEqual(lookup.trace[0].output.missing, ['ADGV']);
  assert.equal(lookup.trace[0].output.rows[0][0], 'IDHV');
  const mapped = await send(heatmap);
  assert.equal(mapped.table.matched, 423);
  const reset = await send('', undefined, { type: 'reset' });
  assert.equal(reset.table.matched, 8733);
  assert.equal(reset.table.plot.cells.length, 400);
  const replacement = await send('按类别统计读数', readings);
  assert.equal(replacement.table.matched, 6);
  assert.deepEqual(replacement.scope.filters, []);
  await assert.rejects(send(heatmap), /编号映射/);
});
