import { readFileSync } from 'node:fs';

import { matchingRows } from './analysis.mjs';
import sample from './data/example.json' with { type: 'json' };

const courseCounts = sample.counts;
const groupIds = courseCounts.map((_, i) => i);
const header = [sample.id, sample.value, sample.group].join(',');

export function withVirtualSites(table) {
  const index = table.columns.indexOf(sample.id);
  if (index < 0 || table.columns.includes('site_' + sample.positions[0])) return table;
  return {
    columns: table.columns.concat(sample.positions.map((n) => 'site_' + n)),
    rows: table.rows.map((r) => r.concat([...r[index]])),
  };
}

function describe(values) {
  const count = values.length;
  if (!count) return { count, mean: null, median: null, zeroCount: 0 };
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(count / 2);
  const median = count % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const sum = sorted.reduce((total, value) => total + value, 0);
  return { count, mean: sum / count, median, zeroCount: sorted.filter((v) => v === 0).length };
}

// Keep the axis identical across filters. Only the final interval includes its right endpoint.
function distribution(values, width) {
  const bins = Array.from({ length: 18 }, (_, i) => ({
    lo: i * width,
    hi: (i + 1) * width,
    count: 0,
  }));
  for (const value of values) bins[Math.min(17, Math.floor(value / width))].count++;
  return bins;
}

export function parseCourseTable(text) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/);
  if (lines[0] !== header) throw new Error(`课程表需要以下列及顺序：${header}`);
  if (lines.length === 1) throw new Error('课程表没有记录');
  const seen = new Set();
  const rows = [];
  const byGroup = groupIds.map(() => []);
  let maximum = 0;
  let zeroCount = 0;

  for (let i = 1; i < lines.length; i++) {
    const prefix = `课程表第 ${i + 1} 行`;
    const fields = lines[i].split(',').map((field) => field.trim());
    if (fields.length !== 3 || fields.includes('')) throw new Error(`${prefix}字段缺失或列数错误`);
    const [id, raw, group] = fields;
    if (id.length !== sample.reference.length || !/^[ACDEFGHIKLMNPQRSTVWY]+$/.test(id))
      throw new Error(`${prefix}的 variant 无效`);
    if (seen.has(id)) throw new Error(`${prefix}的 variant 重复`);
    const n = [...id].filter((char, index) => char !== sample.reference[index]).length;
    if (String(n) !== group) throw new Error(`${prefix}的 n_mutations 与标识不一致`);
    const value = Number(raw);
    if (!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(value)) {
      throw new Error(`${prefix}的 fitness 无效`);
    }
    if (n === 0 && value !== 1) throw new Error(`${prefix}的参考值应为 1`);
    seen.add(id);
    rows.push(fields);
    byGroup[n].push(value);
    maximum = Math.max(maximum, value);
    if (value === 0) zeroCount++;
  }

  const counts = byGroup.map((values) => values.length);
  const audit = {
    rowCount: lines.length - 1,
    uniqueCount: seen.size,
    duplicateCount: lines.length - 1 - seen.size,
    missingCount: 0,
    zeroCount,
    counts,
    matchesCourse: counts.every((count, n) => count === courseCounts[n]),
  };
  const width = Math.max(1, Math.ceil(maximum / 9)) / 2;

  function summarize(groups = groupIds, filters = []) {
    if (
      !Array.isArray(groups) ||
      !groups.length ||
      !Array.from(groups).every((n) => groupIds.includes(n))
    ) {
      throw new RangeError('请选择至少一个有效的示例分组。');
    }
    // Structure cards share the active table filters and the full course bin edges.
    let valuesByGroup = byGroup;
    if (filters.length) {
      const table = withVirtualSites({ columns: header.split(','), rows });
      valuesByGroup = groupIds.map(() => []);
      for (const [, value, group] of matchingRows(table, filters)) {
        valuesByGroup[Number(group)].push(Number(value));
      }
    }
    const chosen = groupIds.filter((n) => groups.includes(n));
    const values = chosen.flatMap((n) => valuesByGroup[n]);
    const result = {
      ...describe(values),
      groups: chosen.map((n) => ({ n, ...describe(valuesByGroup[n]) })),
      histogram: distribution(values, width),
    };
    if (chosen.length > 1 && chosen.length < groupIds.length) {
      result.byGroupBins = chosen.map((n) => ({
        n,
        counts: distribution(valuesByGroup[n], width).map((bin) => bin.count),
      }));
    }
    return result;
  }
  return { audit, summarize };
}

export function loadData() {
  const table = parseCourseTable(
    readFileSync(new URL('./data/' + sample.file, import.meta.url), 'utf8'),
  );
  if (!table.audit.matchesCourse) throw new Error('分组记录数与课程发布包不一致，请检查课程表');
  return table;
}
