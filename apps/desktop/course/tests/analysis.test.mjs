import assert from 'node:assert/strict';
import test from 'node:test';

import { analyzeTable, auditTable, lookupRows } from '../analysis.mjs';

const table = {
  columns: ['编号', '店', '月份', '读数', '备注'],
  rows: [
    ['01', '甲', '2', '-2', '私有备注'],
    ['1', '甲', '1', '0.0', '普通'],
    ['2', '甲', '3', '1', '普通'],
    ['3', '甲', '3', '3', '普通'],
    ['4', '乙', '4', '0', '普通'],
    ['5', '乙', 'x', '+2e0', '普通'],
    ['6', '乙', '4', 'N/A', '普通'],
    ['7', '乙', '5', '异常', '普通'],
    ['8', '', '6', 'null', '普通'],
  ],
};
const metric = { column: '读数', groupBy: '店' };
const filter = (op, value, column = '读数') => ({ column, op, value });

test('全列概览按原表头顺序返回，分组统计将零、缺失和非数值分别计数', () => {
  const overview = analyzeTable(table);
  assert.deepEqual(
    overview.summary.map((s) => s.name),
    table.columns,
  );
  assert.equal(overview.rowCount, 9);
  assert.equal(overview.matched, 9);
  assert.equal(overview.view, 'table');
  assert.deepEqual(overview.filters, []);
  assert.equal(overview.summary[3].count, 6);
  assert.equal(overview.summary[3].missingCount, 2);
  assert.equal(overview.summary[3].nonNumeric, 1);
  assert.equal(overview.summary[3].zeroCount, 2);
  assert.equal(overview.summary[3].mean, 4 / 6);
  for (const view of ['bar', 'box']) {
    const result = analyzeTable(table, { ...metric, view });
    assert.deepEqual(result.groups[0], {
      label: '甲',
      count: 4,
      zeroCount: 1,
      missingCount: 0,
      nonNumeric: 0,
      min: -2,
      max: 3,
      mean: 0.5,
      q1: -0.5,
      median: 0.5,
      q3: 1.5,
    });
    assert.deepEqual(result.groups[2], {
      label: null,
      count: 0,
      zeroCount: 0,
      missingCount: 1,
      nonNumeric: 0,
    });
    assert(!JSON.stringify(result).includes('私有备注'));
  }
});

test('比较按数值处理且排除缺失与非数值，in 按原文本精确匹配，多个条件取交集', () => {
  const matched = (...filters) => analyzeTable(table, { filters }).matched;
  assert.equal(matched(filter('eq', '0')), 2);
  assert.equal(matched(filter('eq', 0)), 2);
  assert.equal(matched(filter('ne', 0)), 4);
  assert.equal(matched(filter('lt', 0)), 1);
  assert.equal(matched(filter('lte', 0)), 3);
  assert.equal(matched(filter('gt', 0)), 3);
  assert.equal(matched(filter('gte', '2e0')), 2);
  assert.equal(matched(filter('missing')), 2);
  assert.equal(matched(filter('present')), 7);
  assert.equal(matched(filter('eq', '甲', '店')), 4);
  assert.equal(matched(filter('ne', '甲', '店')), 4);
  assert.equal(matched(filter('in', ['01'], '编号')), 1);
  const filters = [filter('in', ['甲', '乙'], '店'), filter('gte', 0), filter('lt', 2)];
  const result = analyzeTable(table, { ...metric, filters });
  assert.equal(result.rowCount, 9);
  assert.equal(result.matched, 3);
  assert.equal(result.mean, 1 / 3);
  assert.deepEqual(result.filters, filters);
  assert.deepEqual(
    result.groups.map((s) => s.count),
    [2, 1],
  );
});

test('各组直方图共用区间，边界值进入右箱，末箱包含最大值；常数只有一个箱', () => {
  const { plot, groups } = analyzeTable(table, { ...metric, view: 'histogram', bins: 5 });
  assert.deepEqual(
    plot.bins,
    [-2, -1, 0, 1, 2].map((lo) => ({ lo, hi: lo + 1 })),
  );
  assert.deepEqual(plot.series, [
    { label: '甲', values: [1, 0, 1, 1, 1] },
    { label: '乙', values: [0, 0, 1, 0, 1] },
    { label: '（缺失）', values: [0, 0, 0, 0, 0] },
  ]);
  plot.series.forEach(({ values }, i) =>
    assert.equal(
      values.reduce((a, b) => a + b),
      groups[i].count,
    ),
  );
  const constant = analyzeTable(table, {
    column: '读数',
    view: 'histogram',
    filters: [filter('eq', 0)],
  });
  assert.deepEqual(constant.plot, {
    bins: [{ lo: 0, hi: 0 }],
    series: [{ label: '读数', values: [2] }],
  });
});

test('散点和分组折线仅使用有效配对，折线按横轴排序，原表不变', () => {
  const before = structuredClone(table);
  const scatter = analyzeTable(table, { column: '读数', x: '月份', view: 'scatter' });
  assert.equal(scatter.count, 6);
  assert.equal(scatter.plot.totalPoints, 5);
  assert.deepEqual(scatter.plot.points[0], { x: 2, y: -2 });
  const line = analyzeTable(table, { ...metric, x: '月份', view: 'line' });
  assert.deepEqual(line.plot.points, [
    { x: 1, y: 0, label: '甲' },
    { x: 2, y: -2, label: '甲' },
    { x: 3, y: 1, label: '甲' },
    { x: 3, y: 3, label: '甲' },
    { x: 4, y: 0, label: '乙' },
  ]);
  assert.deepEqual(table, before);
});

test('热图每格按有效数值计数和取均值，保留零值，未观测格不会补零', () => {
  const { plot } = analyzeTable(table, { ...metric, x: '月份', view: 'heatmap' });
  assert.deepEqual(plot.cells, [
    { x: '2', y: '甲', value: -2, count: 1 },
    { x: '1', y: '甲', value: 0, count: 1 },
    { x: '3', y: '甲', value: 2, count: 2 },
    { x: '4', y: '乙', value: 0, count: 1 },
    { x: 'x', y: '乙', value: 2, count: 1 },
  ]);
});

test('核验区分整行重复、重复编号和缺失行，同一行有多个缺失只计一次', () => {
  const data = {
    columns: ['id', 'name'],
    rows: [
      ['01', 'A'],
      ['1', 'A'],
      ['1', 'A'],
      ['1', 'B'],
      ['NaN', ''],
      ['NA', 'n/a'],
    ],
  };
  assert.deepEqual(auditTable(data, 'id'), {
    columns: data.columns,
    rowCount: 6,
    duplicateCount: 1,
    missingCount: 2,
    idColumn: 'id',
    missingKeys: 2,
    uniqueKeys: 2,
    duplicateKeys: 2,
  });
  assert(!Object.hasOwn(auditTable(data), 'duplicateKeys'));
  const result = lookupRows(data, 'id', ['1', '2', '2']);
  assert.deepEqual(result.rows, data.rows.slice(1, 4));
  assert.deepEqual(result.missing, ['2']);
  assert.equal(result.matched, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(lookupRows(data, 'id', ['3']).rows, []);
});

test('大表按组确定性抽样，保留端点与小组，查找截断仍以全部记录判断命中', () => {
  const data = {
    columns: ['g', 'x', 'y'],
    rows: Array.from({ length: 100000 }, (_, i) => [i === 99999 ? 'B' : 'A', String(i), '0']),
  };
  const query = { column: 'y', groupBy: 'g', x: 'x', view: 'scatter' };
  const { plot, count } = analyzeTable(data, query);
  assert.equal(count, 100000);
  assert.equal(plot.totalPoints, 100000);
  assert.equal(plot.points.length, 1000);
  assert.equal(plot.points[0].x, 0);
  assert.equal(plot.points.at(-2).x, 99998);
  assert.equal(plot.points.at(-1).label, 'B');
  const result = lookupRows(data, 'g', ['A', 'B', 'C']);
  assert.equal(result.matched, 100000);
  assert.equal(result.rows.length, 50);
  assert(result.truncated);
  assert.deepEqual(result.missing, ['C']);
});

test('有限极值的均值、分位数和箱边界保持有限，拒绝非十进制或非有限输入', () => {
  const data = {
    columns: ['x'],
    rows: [['-1.7e308'], ['1.7e308'], ['0x12'], ['1e309'], ['Infinity']],
  };
  const result = analyzeTable(data, { column: 'x', view: 'histogram', bins: 2 });
  assert.equal(result.mean, 0);
  assert.equal(result.median, 0);
  assert.equal(result.nonNumeric, 3);
  assert.equal(result.plot.bins[0].hi, 0);
  assert.equal(result.q3, 8.5e307);
  const extremes = { columns: ['x'], rows: [['1.7e308'], ['1.7e308'], ['1.7e308']] };
  assert.equal(analyzeTable(extremes, { column: 'x' }).mean, 1.7e308);
});

test('错误列名、空集、无效筛选、越界参数及敏感输出均明确拒绝', () => {
  for (const query of [
    null,
    [],
    { column: '不存在' },
    { column: '店' },
    { view: 'bar' },
    { ...metric, view: 'scatter' },
    { ...metric, view: 'line', x: '备注' },
    { ...metric, view: 'order' },
    { column: '读数', x: '店', view: 'heatmap' },
    { filters: [filter('gt', '无效')] },
    { filters: [filter('gt', 50)] },
    { filters: [filter('in', [])] },
    { filters: [filter('constructor', 0)] },
    { filters: [filter('eq', Infinity)] },
    { filters: Array(9).fill(filter('present')) },
    { bins: 61 },
    { bins: 0 },
    { bins: 1.5 },
  ])
    assert.throws(() => analyzeTable(table, query), /[一-龥]/);
  const many = {
    columns: ['id', 'n'],
    rows: Array.from({ length: 51 }, (_, i) => [String(i), '0']),
  };
  assert.throws(() => analyzeTable(many, { column: 'n', groupBy: 'id' }), /50/);
  assert.throws(() => lookupRows(many, 'id', Array(21).fill('1')), /20/);
  assert.throws(() => auditTable({ columns: ['id'], rows: [['0', '1']] }), /列数/);
  const privateData = {
    columns: ['id', 'n', 'note'],
    rows: [['x', '0', 'Bearer exampleplaceholder']],
  };
  assert.equal(analyzeTable(privateData, { column: 'n' }).count, 1);
  assert.throws(() => lookupRows(privateData, 'id', ['x']), /密钥/);
  assert.throws(() => analyzeTable(privateData, { column: 'n', groupBy: 'note' }), /密钥/);
});
