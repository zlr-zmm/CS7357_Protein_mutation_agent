import assert from 'node:assert/strict';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { createFiles } from '../tools/index.mjs';

const csv = {
  name: '测量.csv',
  data: [
    '编号,类别,数值',
    'A01,甲,-2', 'A02,甲,0', 'A03,甲,4', 'A04,甲,NA',
    'B01,乙,1', 'B02,乙,3', 'B03,乙,', 'B04,乙,无',
  ].join('\r\n'),
};
const tsv = {
  name: 'sample.tsv',
  data: [
    'id\tteam\tvalue',
    '001\tA\t-5.5', '002\tA\t-1', '003\tB\t0', '004\tB\t8', '005\tB\tnull',
  ].join('\n'),
};

// Only the first message attaching a file carries its handle. Later requests
// receive the previous reply's JSON state, as they would through the desktop.
function conversation() {
  const files = createFiles();
  let state;
  return async (text, file) => {
    const attachment = file && (await files.put(file.name, Buffer.from(file.data))).key;
    const result = await ask({ text, state, attachment, choice: 'offline', useModel: false }, undefined, { files });
    assert.equal(result.mode, '本地规则', text);
    assert.ok(result.answer.trim(), text);
    state = JSON.parse(JSON.stringify(result.state));
    return result;
  };
}

function output(result, tool) {
  const call = result.trace.find(entry => entry.tool === tool);
  assert.ok(call, '未调用 ' + tool + '，实际回答为 ' + result.answer);
  return call.output;
}

test('中文 CSV 分组区分零、缺失和非数值。连续筛选和换图保留同一组记录', async () => {
  const send = conversation();
  const { table } = await send('按类别分组，统计数值均值', csv);
  assert.equal(table.groupBy, '类别');
  assert.equal(table.column, '数值');
  assert.deepEqual([table.matched, table.count, table.zeroCount, table.missingCount, table.nonNumeric], [8, 5, 1, 2, 1]);
  assert.deepEqual([table.min, table.mean, table.median, table.max], [-2, 1.2, 1, 4]);
  assert.deepEqual(table.groups.map(group => [group.label, group.count, group.zeroCount, group.median]),
    [['甲', 3, 1, 0], ['乙', 2, 0, 2]]);

  const lower = await send('只看大于等于0的记录');
  assert.deepEqual([lower.table.matched, lower.table.zeroCount, lower.table.mean], [4, 1, 2]);
  const histogram = await send('改成直方图，分成 4 个区间');
  assert.equal(histogram.table.view, 'histogram');
  assert.equal(histogram.table.plot.bins.length, 4);
  assert.deepEqual(histogram.table.plot.series.map(series => [series.label, series.values]),
    [['甲', [1, 0, 0, 1]], ['乙', [0, 1, 0, 1]]]);
  const upper = await send('再限制数值不高于3');
  assert.deepEqual([upper.table.matched, upper.table.min, upper.table.max], [3, 0, 3]);
  const box = await send('改成箱线图');
  assert.equal(box.table.view, 'box');
  assert.deepEqual(box.table.groups, upper.table.groups);
  const reset = await send('取消筛选');
  assert.equal(reset.table.matched, 8);
  assert.deepEqual(reset.table.filters, []);
});

test('临时查看不改变导出范围。报告和下一轮沿用之前的条件', async () => {
  const send = conversation();
  const selected = await send('按类别统计数值，只看数值大于等于0', csv);
  assert.equal(selected.table.matched, 4);
  const peek = await send('只看类别为乙，保持当前范围不变');
  assert.equal(peek.table.matched, 2);
  assert.equal(peek.preview, true);
  assert.equal(peek.activeTable, undefined);
  assert.deepEqual(peek.state, selected.state);

  const report = output(await send('按当前范围生成报告'), 'table_report').markdown;
  assert.match(report, /测量\.csv/);
  assert.match(report, /原表 8 行，当前范围 4 行/);
  assert.match(report, /数值 ≥ 0/);
  assert.doesNotMatch(report, /类别 = 乙/);
  assert.match(report, /\| 甲 \| 2 \|/);
  assert.match(report, /\| 乙 \| 2 \|/);
  const narrowed = await send('只看类别为甲的记录');
  assert.deepEqual([narrowed.table?.matched, narrowed.table?.min, narrowed.table?.max], [2, 0, 4]);
});

test('筛选无匹配时明确报空，不拿旧图表或全表报告冒充结果，后续仍可恢复', async () => {
  const send = conversation();
  const previous = await send('按类别统计数值，只看数值大于0', csv);
  assert.equal(previous.table.matched, 3);
  const empty = await send('只保留数值大于99并生成报告');
  assert.match(empty.answer, /没有符合|无匹配|没有匹配/);
  assert.doesNotMatch(empty.answer, /已.*生成报告|均值|中位数/);
  assert.equal(empty.activeTable, undefined);
  assert.equal(empty.table, undefined);
  assert.ok(!empty.trace.some(entry => entry.output.markdown));
  assert.deepEqual(empty.state, previous.state);
  assert.equal((await send('改成柱状图')).table.matched, 3);
  assert.equal((await send('取消筛选')).table.matched, 8);
});

test('英文 TSV 接受负数和区间边界，报告跟随筛选，排除和恢复零值保留其他条件', async () => {
  const send = conversation();
  const all = await send('按 team 分组，统计 value', tsv);
  assert.deepEqual([all.table.matched, all.table.count, all.table.min, all.table.median], [5, 4, -5.5, -0.5]);
  const sliced = await send('只保留 value 大于等于 -1 且小于 8 的记录并生成报告');
  assert.deepEqual([sliced.table.matched, sliced.table.min, sliced.table.max], [2, -1, 0]);
  assert.match(output(sliced, 'table_report').markdown, /原表 5 行，当前范围 2 行/);
  const nonzero = await send('排除零值');
  assert.deepEqual([nonzero.table.count, nonzero.table.mean], [1, -1]);
  const restored = await send('恢复零值');
  assert.deepEqual(restored.table.groups, sliced.table.groups);
  const replacement = await send('将筛选条件改成 value 小于 -1');
  assert.deepEqual([replacement.table.matched, replacement.table.mean], [1, -5.5]);
});

test('查看明确 ID 逐字保留前导零，按原表查找，未收录和有效零值分开显示', async () => {
  const send = conversation();
  const previous = await send('按 team 统计 value，只看 value 大于0', tsv);
  const query = await send('查看 ID 001、003、999');
  const result = output(query, 'lookup_rows');
  assert.deepEqual(result.rows, [['001', 'A', '-5.5'], ['003', 'B', '0']]);
  assert.deepEqual(result.missing, ['999']);
  assert.match(query.answer, /未收录.*999/);
  assert.deepEqual(query.state, previous.state);
  const none = output(await send('查询 ID 1、3'), 'lookup_rows');
  assert.equal(none.matched, 0);
  assert.deepEqual(none.missing, ['1', '3']);
  assert.equal((await send('改成表格')).table.matched, 1);
});

test('核查全表缺失与重复不改变已选范围', async () => {
  const send = conversation();
  const previous = await send('只看数值大于0', { ...csv, data: csv.data + '\nA02,甲,0\nB01,乙,-1' });
  const checked = await send('核查表格缺失情况和重复项');
  const audit = output(checked, 'audit_table');
  assert.deepEqual([audit.rowCount, audit.missingCount, audit.duplicateCount, audit.duplicateKeys], [10, 2, 1, 2]);
  assert.deepEqual(checked.state, previous.state);
  assert.equal((await send('改成表格')).table.matched, 3);
});

test('替换附件后不继承之前的列名、条件、图表或报告来源', async () => {
  const send = conversation();
  const old = await send('按类别画数值直方图，数值大于0', csv);
  assert.equal(old.table.matched, 3);
  const replacement = await send('按 team 统计 value', tsv);
  assert.deepEqual(replacement.table.columns, ['id', 'team', 'value']);
  assert.deepEqual(replacement.table.filters, []);
  assert.equal(replacement.table.view, 'table');
  assert.equal(replacement.table.matched, 5);
  const report = output(await send('生成报告'), 'table_report').markdown;
  assert.match(report, /sample\.tsv/);
  assert.doesNotMatch(report, /测量\.csv|类别|原表 8 行/);
});

test('课程原表只核对样本数和记录有无，查原表不会覆盖双点筛选', async () => {
  const send = conversation();
  const both = await send('比较单点和双点');
  assert.equal(both.summary.count, 423);
  assert.deepEqual(both.summary.groups.map(group => group.count), [27, 396]);
  const filtered = await send('只看双点且排除零值');
  assert.deepEqual([filtered.table.matched, filtered.table.zeroCount], [393, 0]);
  const restored = await send('恢复零值');
  assert.deepEqual([restored.table.matched, restored.table.zeroCount], [396, 3]);
  assert.equal(output(await send('查询课程原表是否收录 VDGV'), 'lookup_rows').matched, 1);
  assert.equal(output(await send('查询 ID NOT-LISTED'), 'lookup_rows').matched, 0);
  assert.equal((await send('改成表格')).table.matched, 396);
});

test('分组中存在缺失或非数值时，回复和报告明确给出记录数和有效数', async () => {
  const send = conversation();
  const res = await send('按类别画数值柱状图，解释缺失和零值', csv);
  for (const answer of [res.answer, output(await send('生成报告'), 'table_report').markdown]) {
    assert.match(answer, /\| 记录数 \| 有效数值 \| 缺失 \| 非数值 \| 零值 \|/);
    assert.match(answer, /\| 甲 \| 4 \| 3 \| 1 \| 0 \| 1 \|/);
    assert.match(answer, /\| 乙 \| 4 \| 2 \| 1 \| 1 \| 0 \|/);
  }
});

test('折线与散点互换沿用当前分组，明确取消时再解除', async () => {
  const send = conversation();
  await send('按类别画读数柱状图', { name: 's.csv', data: '类别,小时,读数\n甲,1,3\n乙,2,8\n甲,3,5' });
  for (const text of ['保持原分组，用小时为横轴，读数为纵轴，换成折线图', '改画散点图']) {
    const t = (await send(text)).table;
    assert.deepEqual([t.groupBy, t.x, t.column], ['类别', '小时', '读数']);
    assert.deepEqual(t.plot.points.map(p => p.label), ['甲', '甲', '乙']);
  }
  assert.equal((await send('取消分组，改为散点图')).table.groupBy, undefined);
});

test('筛选编号时精确匹配前导零，附件无需遵循课程示例格式', async () => {
  const send = conversation();
  const data = 'id,group,value\n1,a,7\n001,b,3\n2,c,5';
  await send('按 group 分组统计 value', { name: 'generic.csv', data });
  assert.equal((await send('只看编号为001')).table.mean, 3);
  assert.equal((await send('只看 id=1')).table.mean, 7);
  assert.equal((await send('取消筛选')).table.matched, 3);
});

test('独立筛选可以切换到空选区，且后续报告不能采用上个选区',async()=>{
  const send=conversation();
  await send('按类别统计数值，只看数值大于0',csv);
  const empty=await send('只保留数值大于99');
  assert.equal(empty.scope.activeRows,0);
  assert.match(empty.answer,/0 行/);
  const report=await send('按当前范围生成报告');
  assert.ok(!report.trace.some(c=>c.output.markdown));
  assert.equal(report.scope.activeRows,0);
  assert.equal((await send('取消筛选')).scope.activeRows,8);
});
