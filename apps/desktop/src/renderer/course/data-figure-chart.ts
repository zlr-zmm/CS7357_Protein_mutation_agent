import { numberText, statRows, type FigureTable } from './data-figure';

export const viewNames = {
  bar: '分组比较', box: '箱线图', histogram: '直方图', line: '折线图',
  scatter: '散点图', heatmap: '均值热图', table: '统计表',
};
const palette = ['#3366ee', '#12958c', '#9561cf', '#e58d34', '#dc607c', '#3889be', '#758d3b'];
const color = (i: number) => palette[i] ?? 'hsl(' + Math.round((i * 137.5) % 360) + ',58%,48%)';

function textWidth(text: string) {
  return text.replace(/[^\x20-\x7e]/g, 'xx').length * 7;
}

function fraction(v: number, lo: number, hi: number) {
  if (lo === hi) return 0.5;
  return Number.isFinite(hi - lo) ? (v - lo) / (hi - lo)
    : (v / 2 - lo / 2) / (hi / 2 - lo / 2);
}

// Keep neighbouring tick labels distinct when a column spans a narrow range.
function tickText(values: number[]) {
  const unique = new Set(values).size;
  let digits = 6;
  while (digits < 17 && new Set(values.map((v) => numberText(v, digits))).size < unique) digits++;
  return (n: number) => numberText(n, digits);
}

export function shorten(text: string, space: number) {
  if (textWidth(text) <= space) return text;
  let label = '';
  for (const char of text) {
    space -= textWidth(char);
    if (space < 14) break;
    label += char;
  }
  return label + '…';
}

function axis(values: number[], mode: 'count' | 'bar' | 'range', steps = 5) {
  const zero = mode !== 'range' || !values.length;
  let lo = Math.min(...values, zero ? 0 : Infinity);
  let hi = Math.max(...values, zero ? 0 : -Infinity);
  if (lo === hi) {
    const delta = Math.abs(lo) * 0.1 || 1;
    if (!zero && Number.isFinite(lo - delta)) lo -= delta;
    if (Number.isFinite(hi + delta)) hi += delta;
  }
  const raw = (hi - lo) / steps;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const nice = ([1, 2, 2.5, 5, 10].find((m) => m * unit >= raw) ?? 10) * unit;
  const step = mode === 'count' ? Math.max(1, Math.ceil(nice)) : nice;
  const a = Math.floor(lo / step);
  const b = Math.ceil(hi / step);
  let ticks = Number.isFinite(b - a)
    ? Array.from({ length: b - a + 1 }, (_, i) => (a + i) * step)
    : [];
  if (ticks.length > 1 && ticks.every(Number.isFinite) && a * step <= lo && b * step >= hi) {
    lo = ticks[0]!;
    hi = ticks[ticks.length - 1]!;
  } else {
    ticks = lo < 0 && hi > 0 ? [lo, 0, hi] : [lo, hi];
  }
  return {
    ticks,
    text: tickText(ticks),
    fraction: (v: number) => fraction(v, lo, hi),
  };
}

type Tick = { at: number; label: string };
type Rect = { x: number; y: number; width: number; height: number; fill: string; tip: string };
type Box = { x: number; width: number; low: number; high: number; q1: number; q3: number; median: number; tip: string };
type Point = { x: number; y: number; tip: string };
type Trace = { fill: string; points: Point[]; line: string };

export function chartLayout(table: FigureTable, available: number) {
  const { view, column = '', groupBy, plot } = table;
  const rows = statRows(table);
  const bins = plot?.bins ?? [];
  const series = plot?.series ?? [];
  const points = plot?.points ?? [];
  const cells = plot?.cells ?? [];
  const traces = new Map<string, typeof points>();
  for (const point of points) {
    const label = point.label ?? column;
    const items = traces.get(label);
    if (items) items.push(point);
    else traces.set(label, [point]);
  }
  const heat = view === 'heatmap';
  const histogram = view === 'histogram';
  const box = view === 'box';
  const xy = view === 'scatter' || view === 'line';
  const xNames = heat
    ? (plot?.xLabels ?? [...new Set(cells.map((c) => c.x))])
    : rows.map((r) => r.label);
  const yNames = heat ? rows.map((r) => r.label) : [];
  const values = heat ? cells.map((c) => c.value)
    : xy ? points.map((p) => p.y)
    : histogram ? series.flatMap((s) => s.values)
    : rows.flatMap(({ stats: s }) => box ? [s.min, s.max] : [s.mean, s.median])
        .filter((n): n is number => n != null && Number.isFinite(n));
  const scale = axis(values, histogram ? 'count' : box || xy ? 'range' : 'bar');
  const yLabels = heat ? yNames : scale.ticks.map(scale.text);
  const axisWidth = Math.min(heat ? 116 : 196, Math.max(40, ...yLabels.map(textWidth)) + 12);
  const xAxis = axis(points.map((p) => p.x), 'range', Math.max(2, Math.floor((available - axisWidth - 42) / 85)));
  const edges = bins.flatMap((bin) => [bin.lo, bin.hi]);
  const xValues = histogram ? edges : xAxis.ticks;
  const formatX = histogram ? tickText(edges) : xAxis.text;
  const labelWidth = Math.max(72, ...xValues.map((v) => textWidth(formatX(v)))) + 8;
  const inset = histogram || xy ? Math.ceil(labelWidth / 2) : 10;
  const left = Math.max(axisWidth, inset);
  const minSlot = Math.max(heat ? 64 : 48, Math.min(108, Math.max(...xNames.map(textWidth)) + 16));
  const minWidth = xy ? 230 : histogram ? bins.length * Math.max(14, 4 * series.length + 4)
    : minSlot * xNames.length;
  const width = Math.max(available, left + inset + minWidth, heat ? 286 : 0);
  const inner = width - left - inset;
  const right = left + inner;
  const height = heat ? Math.max(56, yNames.length * 34) : Math.min(246, Math.max(182, available * 0.33));
  const xTitle = histogram ? column : xy || heat ? table.x : groupBy;
  const yTitle = histogram ? '记录数' : heat ? groupBy : column;
  const labels = xy ? [...traces.keys()] : histogram ? series.map((s) => s.label)
    : box || heat ? [] : ['均值', '中位数'];
  const legend = [];
  let top = 18;
  let cursor = 4;
  for (const [i, label] of labels.entries()) {
    const text = shorten(label, Math.min(178, width - 44));
    const span = textWidth(text) + 36;
    if (cursor + span > width) {
      top += 21;
      cursor = 4;
    }
    legend.push({ text, label, x: cursor, y: top, fill: color(i) });
    cursor += span;
  }
  if (legend.length || heat) top += 24;
  top += 24;
  const bottom = top + height;
  const sy = (v: number) => bottom - scale.fraction(v) * height;
  const yTicks = heat ? yNames.map((label, i) => ({ label, at: top + (i + 0.5) * height / yNames.length }))
    : scale.ticks.map((v) => ({ at: sy(v), label: scale.text(v) }));
  const xTicks: Tick[] = [];
  const bars: Rect[] = [];
  const boxes: Box[] = [];
  const lines: Trace[] = [];
  const tiles = [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const bar = (x: number, width: number, value: number, fill: string, tip: string) => {
    bars.push({ x, width, y: Math.min(sy(value), sy(0)), height: Math.abs(sy(value) - sy(0)), fill, tip });
  };
  if (xy) {
    const sx = (v: number) => left + inner * xAxis.fraction(v);
    const stride = Math.ceil((xAxis.ticks.length - 1) * labelWidth / inner);
    for (const [i, v] of xAxis.ticks.entries()) {
      if (i % stride === 0) xTicks.push({ at: sx(v), label: formatX(v) });
    }
    for (const [label, data] of traces) {
      const coords = data.map((p) => ({
        x: sx(p.x), y: sy(p.y),
        tip: [groupBy && label, xTitle + ' ' + formatX(p.x), column + ' ' + scale.text(p.y)].filter(Boolean).join(' · '),
      }));
      lines.push({ fill: color(lines.length), points: coords, line: coords.map((p) => p.x + ',' + p.y).join(' ') });
    }
  } else if (histogram) {
    const slot = inner / bins.length;
    const w = Math.min(100, slot * 0.92 / series.length);
    const stride = Math.ceil(labelWidth / slot);
    for (const [i, bin] of bins.entries()) {
      const last = i === bins.length - 1;
      const range = '[' + formatX(bin.lo) + ', ' + formatX(bin.hi) + (last ? ']' : ')');
      for (const [j, s] of series.entries()) {
        const count = s.values[i]!;
        const x = left + slot * (i + 0.5) + (j - series.length / 2) * w;
        bar(x, w - 1, count, color(j), s.label + ' · ' + range + ' · ' + numberText(count) + ' 条');
      }
      if (bin.lo === bin.hi) {
        xTicks.push({ at: left + slot / 2, label: formatX(bin.lo) });
      } else {
        if (i % stride === 0 && (i === 0 || bins.length - i >= stride))
          xTicks.push({ at: left + slot * i, label: formatX(bin.lo) });
        if (last) xTicks.push({ at: right, label: formatX(bin.hi) });
      }
    }
  } else {
    const slot = inner / xNames.length;
    for (const [i, label] of xNames.entries()) xTicks.push({ at: left + (i + 0.5) * slot, label });
    if (heat) {
      for (const c of cells) {
        const ratio = fraction(c.value, min, max);
        const x = xTicks[xNames.indexOf(c.x)]!.at;
        const y = yTicks[yNames.indexOf(c.y)]!.at;
        const text = numberText(c.value, 4);
        const tip = c.y + ' · ' + c.x + ' · 均值 ' + numberText(c.value) + ' · ' + c.count + ' 条';
        tiles.push({ x, y, width: slot - 2, height: height / yNames.length - 2, ratio, text, tip });
      }
    } else {
      for (const [i, { label, stats: s }] of rows.entries()) {
        if (!s.count || s.median == null || s.mean == null) continue;
        const x = xTicks[i]!.at;
        const tip = label + ' · ' + numberText(s.count) + ' 条 · 中位数 ' + numberText(s.median);
        if (box) {
          if (s.min == null || s.max == null || s.q1 == null || s.q3 == null) continue;
          boxes.push({ x, width: Math.min(55, slot * 0.56), high: sy(s.max), low: sy(s.min),
            q1: sy(s.q1), q3: sy(s.q3), median: sy(s.median),
            tip: tip + '\nQ1 ' + numberText(s.q1) + ' · Q3 ' + numberText(s.q3)
              + '\n范围 ' + numberText(s.min) + ' 至 ' + numberText(s.max) });
        } else {
          const w = Math.min(40, slot * 0.34);
          bar(x - w - 1.5, w, s.mean, color(0), tip + ' · 均值 ' + numberText(s.mean));
          bar(x + 1.5, w, s.median, color(1), tip + ' · 均值 ' + numberText(s.mean));
        }
      }
    }
  }
  return {
    width, height: bottom + (xTitle ? 55 : 33), left, top, right, bottom,
    xTitle, yTitle, xTicks, yTicks, legend, bars, boxes, lines, tiles, min, max,
    labelWidth: histogram || xy ? labelWidth : inner / xNames.length - 6,
  };
}
