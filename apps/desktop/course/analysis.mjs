function check(ok, message) {
  if (!ok) throw new Error(message);
}

const missing = (s) => /^(?:na|n\/a|nan|null)?$/i.test(String(s).trim());
const decimal = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
export function numeric(s) {
  if (typeof s === 'string') s = s.trim();
  const n = decimal.test(s) ? Number(s) : NaN;
  return Number.isFinite(n) ? n : null;
}

function safeText(s) {
  check(
    !/\b(?:mvk_|sk-|Bearer\s+)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY/i.test(s),
    '返回内容可能包含密钥，请先移除敏感数据。',
  );
  return s;
}

function validate(table) {
  const { columns, rows } = table ?? {};
  check(
    Array.isArray(columns) &&
      columns.length > 0 &&
      columns.length <= 128 &&
      new Set(columns).size === columns.length,
    '需要 1 至 128 个不重复的列名。',
  );
  for (const name of columns) {
    check(typeof name === 'string' && name.length <= 100 && name.trim(), '列名为空或过长。');
    safeText(name);
  }
  check(
    Array.isArray(rows) &&
      rows.length &&
      rows.length <= 100000 &&
      rows.length * columns.length <= 500000,
    '表格为空或超过 10 万行、50 万个单元格的限制。',
  );
  let size = 0;
  for (const row of rows) {
    check(Array.isArray(row) && row.length === columns.length, '记录列数与表头不一致。');
    for (const value of row) {
      check(typeof value === 'string', '表格单元格应为文本。');
      size += value.length;
    }
    check(size <= 4 * 1024 ** 2, '表格超过 4 MiB。');
  }
  return table;
}

function indexOf(columns, name) {
  const i = columns.indexOf(name);
  check(i >= 0, '找不到该列，请先核对表头。');
  return i;
}

function literal(value) {
  check(
    typeof value === 'string' && value.length <= 128 && value.trim(),
    '请提供 1 至 128 字的文本值。',
  );
  return safeText(value);
}

const comparisons = {
  eq: (x, y) => x === y,
  ne: (x, y) => x !== y,
  gt: (x, y) => x > y,
  gte: (x, y) => x >= y,
  lt: (x, y) => x < y,
  lte: (x, y) => x <= y,
};

function compileFilter(columns, filter) {
  const { column, op, value } = filter ?? {};
  const i = indexOf(columns, column);
  if (op === 'missing' || op === 'present') {
    return { spec: { column, op }, test: (row) => missing(row[i]) === (op === 'missing') };
  }
  if (op === 'in') {
    check(
      Array.isArray(value) && value.length > 0 && value.length <= 50,
      'in 需提供 1 至 50 个文本值。',
    );
    const choices = new Set(Array.from(value, literal));
    return {
      spec: { column, op, value: [...choices] },
      test: (row) => !missing(row[i]) && choices.has(row[i]),
    };
  }
  check(typeof op === 'string' && Object.hasOwn(comparisons, op), '不支持该筛选操作。');
  const compare = comparisons[op];
  const target = Number.isFinite(value) ? value : numeric(literal(value));
  const spec = { column, op, value };
  if (target === null) {
    check(op === 'eq' || op === 'ne', '大小比较需要有限数值。');
    return { spec, test: (row) => !missing(row[i]) && compare(row[i], value) };
  }
  return {
    spec,
    test(row) {
      const n = numeric(row[i]);
      return n !== null && compare(n, target);
    },
  };
}

function interpolate(a, b, fraction) {
  const distance = b - a;
  if (Number.isFinite(distance)) return a + distance * fraction;
  // Opposite extreme endpoints can overflow even though their midpoint is finite.
  const midpoint = a / 2 + b / 2;
  return fraction < 0.5
    ? a + (midpoint - a) * (2 * fraction)
    : midpoint + (b - midpoint) * (2 * fraction - 1);
}

// Linear interpolation at (n - 1)p, including for one observation.
function quantile(sorted, p) {
  const position = (sorted.length - 1) * p;
  return interpolate(sorted[Math.floor(position)], sorted[Math.ceil(position)], position % 1);
}

function mean(values, min, max) {
  // Compensate for cancellation and scale only if summing finite inputs could overflow.
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  const scale = magnitude >= Number.MAX_VALUE / values.length ? magnitude : 1;
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const v = value / scale;
    const next = sum + v;
    correction += Math.abs(v) <= Math.abs(sum) ? sum - next + v : v - next + sum;
    sum = next;
  }
  return ((sum + correction) / values.length) * scale;
}

function describe(rows, i) {
  const values = [];
  let missingCount = 0;
  let zeroCount = 0;
  for (const row of rows) {
    const n = numeric(row[i]);
    if (missing(row[i])) missingCount++;
    else if (n !== null) {
      values.push(n);
      if (n === 0) zeroCount++;
    }
  }
  const count = values.length;
  const stats = { count, missingCount, nonNumeric: rows.length - count - missingCount, zeroCount };
  if (count) {
    values.sort((a, b) => a - b);
    const min = values[0];
    const max = values.at(-1);
    Object.assign(stats, {
      min,
      max,
      mean: mean(values, min, max),
      q1: quantile(values, 0.25),
      median: quantile(values, 0.5),
      q3: quantile(values, 0.75),
    });
  }
  return { stats, values };
}

function groupRows(rows, i, limit = 50) {
  const groups = new Map();
  for (const row of rows) {
    const label = missing(row[i]) ? null : row[i];
    if (!groups.has(label)) {
      check(groups.size < limit, '分组超过 ' + limit + ' 组，请先筛选或换用类别较少的列。');
      check(!label || label.length <= 96, '分组名最多 96 字。');
      if (label) safeText(label);
      groups.set(label, []);
    }
    groups.get(label).push(row);
  }
  return groups;
}

function missingLabel(groups) {
  let label = '（缺失）';
  while (groups.has(label)) label += '*';
  return label;
}

// The public summary retains null for missing keys. Text reports and charts
// need the same unambiguous label even if the data already contain "（缺失）".
export function groupDisplayLabel(groups, label) {
  return label ?? missingLabel(new Set(groups.map((group) => group.label)));
}

// Interpolate the endpoints in decimal units before rounding each edge to a
// Number. An epsilon on the observations would also move genuine near misses.
function histogramEdge(min, max, bins) {
  function parts(value) {
    const [mantissa, exponent] = value.toExponential().split('e');
    const fraction = mantissa.split('.')[1] ?? '';
    return {
      units: BigInt(mantissa.replace('.', '')),
      exponent: Number(exponent) - fraction.length,
    };
  }
  const lo = parts(min);
  const hi = parts(max);
  // At most 60 bins. The extra decimal places retain at least 18 significant
  // digits even when the weighted sum is just one unit before division.
  const exponent = Math.min(lo.exponent, hi.exponent) - 20;
  const a = lo.units * 10n ** BigInt(lo.exponent - exponent);
  const b = hi.units * 10n ** BigInt(hi.exponent - exponent);
  return (k) => {
    const units = (a * BigInt(bins - k) + b * BigInt(k)) / BigInt(bins);
    return Number(units + 'e' + exponent);
  };
}

function histogram(groups, { min, max }, bins) {
  // All groups share the same left-closed intervals. Only the last includes its right edge.
  const edges = [min];
  const edgeAt = histogramEdge(min, max, bins);
  for (let k = 1; k < bins; k++) {
    const edge = edgeAt(k);
    if (edge > edges.at(-1) && edge < max) edges.push(edge);
  }
  edges.push(max);
  const ranges = edges.slice(1).map((hi, i) => ({ lo: edges[i], hi }));
  const series = groups.map(({ label, values }) => {
    const counts = ranges.map(() => 0);
    let k = 0;
    for (const n of values) {
      while (k + 1 < ranges.length && n >= ranges[k].hi) k++;
      counts[k]++;
    }
    return { label, values: counts };
  });
  return { bins: ranges, series };
}

function pointPlot(groups, xi, yi, grouped, line) {
  const series = groups.map(({ label, rows }) => {
    const pairs = [];
    for (const row of rows) {
      const x = numeric(row[xi]);
      const y = numeric(row[yi]);
      if (x !== null && y !== null) pairs.push(grouped ? { x, y, label } : { x, y });
    }
    if (line) pairs.sort((a, b) => a.x - b.x);
    return pairs;
  });
  const totalPoints = series.reduce((n, pairs) => n + pairs.length, 0);
  check(totalPoints, '两列没有可配对的有限数值。');
  // Keep endpoints and small groups, distributing the remaining display budget proportionally.
  const reserved = series.reduce((n, pairs) => n + Math.min(2, pairs.length), 0);
  const points = series.flatMap((pairs) => {
    if (totalPoints <= 1000 || pairs.length <= 2) return pairs;
    const size =
      2 + Math.floor(((1000 - reserved) * (pairs.length - 2)) / (totalPoints - reserved));
    return Array.from(
      { length: size },
      (_, i) => pairs[Math.round((i * (pairs.length - 1)) / (size - 1))],
    );
  });
  return { series: [], points, totalPoints };
}

function heatmap(groups, rows, xi, yi) {
  // Derive the axis from observed categories, including groups without a
  // finite reading. Cells remain sparse so no missing mean becomes a zero.
  const categories = groupRows(rows, xi, 30);
  const empty = missingLabel(categories);
  const xLabels = Array.from(categories.keys(), (label) => label ?? empty);
  const cells = [];
  for (const group of groups) {
    for (const [label, subset] of groupRows(group.rows, xi, 30)) {
      const { stats } = describe(subset, yi);
      if (stats.count)
        cells.push({ x: label ?? empty, y: group.label, value: stats.mean, count: stats.count });
    }
  }
  return { series: [], xLabels, cells };
}

function selectRows({ columns, rows }, filters) {
  check(Array.isArray(filters) && filters.length <= 8, '最多可同时设置 8 条筛选条件。');
  const compiled = Array.from(filters, (f) => compileFilter(columns, f));
  const selected = compiled.length
    ? rows.filter((row) => compiled.every((f) => f.test(row)))
    : rows;
  return { selected, filters: compiled.map((f) => f.spec) };
}

export function matchingRows(table, filters) {
  return selectRows(validate(table), filters).selected;
}

export function analyzeTable(table, query = {}) {
  const { columns, rows } = validate(table);
  check(query && typeof query === 'object' && !Array.isArray(query), '分析参数格式无效。');
  const { view = 'table', column, groupBy, x, filters = [], bins = 12 } = query;
  check(
    ['table', 'bar', 'histogram', 'scatter', 'line', 'box', 'heatmap'].includes(view),
    '不支持该图表类型。',
  );
  check(Number.isInteger(bins) && bins >= 1 && bins <= 60, '分箱数应为 1 至 60 的整数。');
  const { selected, filters: applied } = selectRows(table, filters);
  if (!selected.length) {
    throw Object.assign(new Error('没有符合筛选条件的记录。'), { code: 'EMPTY_SELECTION' });
  }
  const result = {
    rowCount: rows.length,
    columns,
    matched: selected.length,
    view,
    filters: applied,
  };
  if (column === undefined) {
    check(
      view === 'table' && groupBy === undefined && x === undefined,
      '分组和绘图需要指定数值列。',
    );
    result.summary = columns.map((name, i) => ({ name, ...describe(selected, i).stats }));
    return result;
  }

  const yi = indexOf(columns, column);
  const grouped = groupBy !== undefined;
  check(view !== 'heatmap' || grouped, '热图需要指定行分组列。');
  const needsX = ['scatter', 'line', 'heatmap'].includes(view);
  check(!needsX || x !== undefined, '请指定横轴列。');
  const xi = x === undefined ? undefined : indexOf(columns, x);
  if (x !== undefined) result.x = x;
  const { stats, values } = describe(selected, yi);
  check(stats.count, '该列在当前范围内没有可统计的有限数值。');
  Object.assign(result, { column, ...stats });
  let groups = [{ label: column, rows: selected, values }];
  if (grouped) {
    const byLabel = groupRows(selected, indexOf(columns, groupBy), view === 'heatmap' ? 30 : 50);
    const empty = missingLabel(byLabel);
    result.groupBy = groupBy;
    result.groups = [];
    groups = Array.from(byLabel, ([label, rows]) => {
      const { stats, values } = describe(rows, yi);
      result.groups.push({ label, ...stats });
      return { label: label ?? empty, rows, values };
    });
  }
  if (view === 'histogram') result.plot = histogram(groups, stats, bins);
  if (view === 'line' || view === 'scatter')
    result.plot = pointPlot(groups, xi, yi, grouped, view === 'line');
  if (view === 'heatmap') result.plot = heatmap(groups, selected, xi, yi);
  return result;
}

// Duplicate counts are occurrences beyond the first. Missing keys are counted separately.
export function auditTable(table, idColumn) {
  const { columns, rows } = validate(table);
  const index = idColumn === undefined ? undefined : indexOf(columns, idColumn);
  const records = new Set();
  const keys = new Set();
  let missingCount = 0;
  let missingKeys = 0;
  for (const row of rows) {
    records.add(JSON.stringify(row));
    if (row.some(missing)) missingCount++;
    if (index !== undefined) {
      if (missing(row[index])) missingKeys++;
      else keys.add(row[index]);
    }
  }
  const result = {
    columns,
    rowCount: rows.length,
    duplicateCount: rows.length - records.size,
    missingCount,
  };
  if (index !== undefined) {
    Object.assign(result, {
      idColumn,
      missingKeys,
      uniqueKeys: keys.size,
      duplicateKeys: rows.length - missingKeys - keys.size,
    });
  }
  return result;
}

export function lookupRows(table, idColumn, ids) {
  const { columns, rows } = validate(table);
  const index = indexOf(columns, idColumn);
  check(
    Array.isArray(ids) && ids.length > 0 && ids.length <= 20,
    '请提供 1 至 20 个要查询的编号。',
  );
  const wanted = new Set(Array.from(ids, literal));
  const found = new Set();
  const matches = [];
  let matched = 0;
  let size = 0;
  for (const row of rows) {
    const key = row[index];
    if (missing(key) || !wanted.has(key)) continue;
    found.add(key);
    matched++;
    if (matches.length >= 50) continue;
    for (const value of row) {
      size += value.length;
      check(size <= 32768, '查询结果过长，请减少编号数量或缩短文本列。');
      safeText(value);
    }
    matches.push(row);
  }
  return {
    columns,
    idColumn,
    matched,
    rows: matches,
    truncated: matched > matches.length,
    missing: [...wanted].filter((key) => !found.has(key)),
  };
}

// Deterministic top-K / bottom-K / filtered / missing-row inspection.
export function queryRows(table, query = {}) {
  const { columns, rows } = validate(table);
  check(query && typeof query === 'object' && !Array.isArray(query), '查询参数格式无效。');
  const {
    filters = [],
    sortBy,
    order = 'desc',
    limit = 15,
    missingOnly = false,
    missingColumn,
  } = query;
  check(['asc', 'desc'].includes(order), '排序方向只能为 asc 或 desc。');
  check(Number.isInteger(limit) && limit >= 1 && limit <= 50, '返回行数应为 1 至 50 的整数。');
  const selection = selectRows(table, filters);
  let selected = selection.selected;

  if (missingOnly) {
    if (missingColumn !== undefined) {
      const mi = indexOf(columns, missingColumn);
      const hasNumeric = rows.some((r) => numeric(r[mi]) !== null);
      selected = selected.filter((row) =>
        missing(row[mi]) || (hasNumeric && numeric(row[mi]) === null),
      );
    } else {
      const numericCols = columns.map((_, ci) =>
        rows.slice(0, 200).some((r) => numeric(r[ci]) !== null) &&
        rows.slice(0, 200).filter((r) => !missing(r[ci]) && numeric(r[ci]) === null).length <
          rows.slice(0, 200).filter((r) => numeric(r[ci]) !== null).length,
      );
      selected = selected.filter((row) =>
        row.some((cell, ci) => missing(cell) || (numericCols[ci] && numeric(cell) === null)),
      );
    }
  }

  let sortIndex;
  if (sortBy !== undefined) {
    sortIndex = indexOf(columns, sortBy);
    const hasNumeric = rows.some((r) => numeric(r[sortIndex]) !== null);
    if (hasNumeric && !missingOnly)
      selected = selected.filter((r) => numeric(r[sortIndex]) !== null);
    const dir = order === 'asc' ? 1 : -1;
    selected = selected.toSorted((a, b) => {
      const ca = a[sortIndex];
      const cb = b[sortIndex];
      if (hasNumeric) {
        const na = numeric(ca);
        const nb = numeric(cb);
        if (na === null && nb === null) return 0;
        if (na === null) return 1;
        if (nb === null) return -1;
        if (na !== nb) return (na - nb) * dir;
        return a[0].localeCompare(b[0], 'en');
      }
      const ma = missing(ca);
      const mb = missing(cb);
      if (ma && mb) return 0;
      if (ma) return 1;
      if (mb) return -1;
      return ca.localeCompare(cb, 'en') * dir;
    });
  }

  const totalMatched = selected.length;
  const out = [];
  let size = 0;
  for (const row of selected.slice(0, limit)) {
    const obj = {};
    for (let i = 0; i < columns.length; i++) {
      const val = row[i];
      size += val.length + columns[i].length;
      if (size > 65536) break;
      safeText(val);
      obj[columns[i]] = val;
    }
    if (size > 65536) break;
    out.push(obj);
  }
  return {
    columns,
    rowCount: rows.length,
    totalMatched,
    filters: selection.filters,
    ...(sortBy !== undefined ? { sortBy, order } : {}),
    missingOnly: Boolean(missingOnly),
    ...(missingColumn !== undefined ? { missingColumn } : {}),
    highlightColumn: sortBy ?? missingColumn,
    rows: out,
    truncated: totalMatched > out.length,
  };
}
