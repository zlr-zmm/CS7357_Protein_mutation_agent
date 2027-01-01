type Stats = {
  count: number;
  missingCount: number;
  nonNumeric: number;
  mean?: number;
  median?: number;
  min?: number;
  max?: number;
  q1?: number;
  q3?: number;
  zeroCount?: number;
};

export type FigureTable = Partial<Stats> & {
  rowCount: number;
  columns: string[];
  matched: number;
  view: 'table' | 'bar' | 'histogram' | 'scatter' | 'line' | 'box' | 'heatmap';
  column?: string;
  groupBy?: string;
  x?: string;
  filters: { column: string; op: string; value?: string | number | string[] }[];
  summary?: (Stats & { name: string })[];
  groups?: (Stats & { label: string | null })[];
  plot?: {
    series: { label: string; values: number[] }[];
    bins?: { lo: number; hi: number }[];
    xLabels?: string[];
    points?: { x: number; y: number; label?: string }[];
    cells?: { x: string; y: string; value: number; count: number }[];
    totalPoints?: number;
  };
};

export const metrics = {
  records: '记录数',
  count: '有效数值',
  mean: '均值',
  median: '中位数',
  zeroCount: '零值数',
  missingCount: '缺失',
  nonNumeric: '非数值',
  min: '最小值',
  q1: 'Q1',
  q3: 'Q3',
  max: '最大值',
};
export const fields = Object.keys(metrics) as (keyof typeof metrics)[];

export function statRows(table: FigureTable) {
  function row(label: string, stats: Partial<Stats>) {
    const { count, missingCount, nonNumeric } = stats;
    const records =
      count == null || missingCount == null || nonNumeric == null
        ? undefined
        : count + missingCount + nonNumeric;
    return { label, stats: { ...stats, records } };
  }
  if (table.summary) return table.summary.map((stats) => row(stats.name, stats));
  if (table.groups) {
    let empty = '（缺失）';
    while (table.groups.some((s) => s.label === empty)) empty += '*';
    return table.groups.map((stats) => row(stats.label ?? empty, stats));
  }
  return [row(table.column ?? '全部', table)];
}

export function figureCsv(table: FigureTable) {
  function quote(s: string) {
    const safe = /^\s*[=+@-]/.test(s) && !Number.isFinite(Number(s)) ? "'" + s : s;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const lines = [[quote(table.groupBy || '列名'), ...Object.values(metrics)].join(',')];
  for (const { label, stats } of statRows(table)) {
    lines.push([quote(label), ...fields.map((key) => stats[key])].join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const ops: Record<string, string> = {
  eq: '=',
  ne: '≠',
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  in: '属于',
  missing: '缺失',
  present: '非缺失',
};

export function filterText({ column, op, value }: FigureTable['filters'][number]) {
  const label = Array.isArray(value) ? value.join('、') : value;
  return [column, ops[op] ?? op, label].filter((v) => v != null).join(' ');
}

export function numberText(v?: number, digits = 6) {
  if (v == null || !Number.isFinite(v)) return '—';
  return v.toLocaleString('zh-CN', {
    maximumSignificantDigits: digits,
    notation: Math.abs(v) >= 1e7 || (v !== 0 && Math.abs(v) < 1e-4) ? 'scientific' : 'standard',
  });
}

export function download(name: string, blob: Blob) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export async function saveFigure(
  svg: SVGSVGElement,
  name: string,
  format: 'svg' | 'png',
  captions: string[],
) {
  const figure = svg.cloneNode(true) as SVGSVGElement;
  const { width, height } = svg.viewBox.baseVal;
  const pad = 18;
  const head = 16 + 21 * captions.length;
  const w = Math.ceil(width + 2 * pad);
  const h = Math.ceil(height + head + 10);
  figure.setAttribute('viewBox', [-pad, -head, w, h].join(' '));
  figure.setAttribute('width', String(w));
  figure.setAttribute('height', String(h));
  figure.setAttribute('fill', '#5c6880');
  const background = figure.querySelector('rect');
  if (background) {
    background.setAttribute('x', String(-pad));
    background.setAttribute('y', String(-head));
    background.setAttribute('fill', '#ffffff');
  }
  for (const line of figure.querySelectorAll('line[data-grid]')) {
    const isZero = line.getAttribute('data-grid') === 'zero';
    line.setAttribute('stroke', isZero ? '#b6c2d6' : '#e6ebf3');
  }
  captions.forEach((caption, index) => {
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('y', String(-head + 24 + 21 * index));
    if (!index) {
      text.setAttribute('font-size', '15');
      text.setAttribute('font-weight', '600');
      text.setAttribute('fill', '#202432');
    } else {
      text.setAttribute('fill', '#5c6880');
    }
    text.textContent = caption;
    figure.append(text);
  });
  const source = new XMLSerializer().serializeToString(figure);
  const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
  if (format === 'svg') return download(name + '.svg', blob);
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    const scale = Math.min(3, 8192 / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法生成画布。');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('无法生成 PNG。');
    download(name + '.png', png);
  } finally {
    URL.revokeObjectURL(image.src);
  }
}
