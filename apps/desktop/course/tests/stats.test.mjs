import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadData, parseCourseTable } from '../stats.mjs';

const table = loadData();
const header = 'variant,fitness,n_mutations\n';
const closeTo = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);

test('课程快照与发布说明中的行数、分组和参考值一致', () => {
  assert.deepEqual(table.audit, {
    rowCount: 8733,
    uniqueCount: 8733,
    duplicateCount: 0,
    missingCount: 0,
    zeroCount: 574,
    counts: [1, 27, 396, 2566, 5743],
    matchesCourse: true,
  });
  assert.deepEqual(table.summarize([0]).groups, [
    { n: 0, count: 1, mean: 1, median: 1, zeroCount: 0 },
  ]);
});

// Independent reference values from Python csv, statistics.fmean and statistics.median.
test('全表统计及各分组均与独立核对值一致', () => {
  const result = table.summarize();
  assert.equal(result.count, 8733);
  closeTo(result.mean, 1.1155379152311058);
  closeTo(result.median, 0.784853487248);
  assert.equal(result.zeroCount, 574);
  assert.deepEqual(
    result.histogram.map((bin) => bin.count),
    [2911, 2178, 1197, 756, 533, 372, 283, 192, 143, 68, 56, 17, 13, 7, 3, 2, 1, 1],
  );
  const means = [1, 1.647318354172926, 1.3090544557766608, 1.2670816440611987, 1.0320038229151982];
  const medians = [1, 1.41393590647, 0.9975986121175, 0.9931474380975001, 0.657719744883];
  assert.deepEqual(
    result.groups.map((row) => row.n),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    result.groups.map((row) => row.count),
    table.audit.counts,
  );
  assert.deepEqual(
    result.groups.map((row) => row.zeroCount),
    [0, 0, 3, 76, 495],
  );
  for (const group of result.groups) {
    closeTo(group.mean, means[group.n]);
    closeTo(group.median, medians[group.n]);
  }
});

test('合并筛选按记录汇总，不会重复计算或平均各组均值', () => {
  const result = table.summarize([2, 1, 2]);
  assert.deepEqual(
    result.groups.map((g) => g.n),
    [1, 2],
  );
  assert.equal(result.count, 423);
  closeTo(result.mean, 1.330645768440252);
  closeTo(result.median, 1.04531782802);
  assert.equal(result.zeroCount, 3);
  assert.equal(
    result.histogram.reduce((sum, bin) => sum + bin.count, 0),
    423,
  );
  assert.deepEqual(result.histogram.at(-1), { lo: 8.5, hi: 9, count: 0 });
});

test('比较 2 至 4 组时提供各组同轴分箱，逐箱相加等于合并分布', () => {
  assert.ok(!('byGroupBins' in table.summarize()));
  assert.ok(!('byGroupBins' in table.summarize([1, 1])));
  for (const ids of [[2, 1, 2], [0, 3, 4], [4, 3, 2, 1]]) {
    const { byGroupBins, histogram, groups } = table.summarize(ids);
    assert.deepEqual(
      byGroupBins,
      groups.map(({ n }) => ({
        n,
        counts: table.summarize([n]).histogram.map((bin) => bin.count),
      })),
    );
    assert.equal(histogram.length, 18);
    histogram.forEach((bin, i) => {
      assert.equal(byGroupBins.reduce((sum, row) => sum + row.counts[i], 0), bin.count);
    });
  }
});

test('格式兼容 BOM 和 CRLF，未观察到的组与真实零值分开处理', () => {
  const sample = parseCourseTable('\uFEFF' + header + 'VDGV,1,0\r\nADGV,0,1\r\n');
  assert.equal(sample.audit.matchesCourse, false);
  assert.equal(sample.summarize([1]).mean, 0);
  assert.equal(sample.summarize([1]).zeroCount, 1);
  assert.deepEqual(sample.summarize([2]).groups, [
    { n: 2, count: 0, mean: null, median: null, zeroCount: 0 },
  ]);
  assert.equal(sample.summarize([2]).mean, null);
});

test('直方图左闭右开，末箱包含右端点', () => {
  const { histogram } = parseCourseTable(header + 'VDGV,1,0\nADGV,0.5,1\nIDGV,9,1').summarize();
  assert.equal(histogram[0].count, 0);
  assert.equal(histogram[1].count, 1);
  assert.equal(histogram[2].count, 1);
  assert.equal(histogram.at(-1).count, 1);
});

test('错误行会阻止统计并报告行号，不会把缺失值填成零', () => {
  for (const row of [
    'ADGV,,1',
    'ADGV, ,1',
    'ADGV,1',
    ',1,1',
    'ADGV,1,1,1',
    'ADGV,1,2',
    'ADGV,NaN,1',
    'ADGV,1e500,1',
    'ADGV,0x10,1',
    'ADGV,-1,1',
    'BAD!,1,1',
    'VDGV,2,0',
  ]) {
    assert.throws(() => parseCourseTable(header + row), /第 2 行/);
  }
  assert.throws(() => parseCourseTable(header + 'VDGV,1,0\nVDGV,1,0'), /第 3 行.*重复/);
  assert.throws(() => parseCourseTable('variant,fitness\nVDGV,1'), /列及顺序/);
  assert.throws(() => parseCourseTable(header), /没有记录/);
});

test('筛选参数只接受非空整数分组数组', () => {
  for (const invalid of [[], 1, null, {}, ['1'], [1.5], [-1], [1, 5], [NaN], Array(1)]) {
    assert.throws(() => table.summarize(invalid), RangeError);
  }
});
