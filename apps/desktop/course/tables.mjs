import { readFileSync } from 'node:fs';

import {
  analyzeTable,
  auditTable,
  groupDisplayLabel,
  lookupRows,
  matchingRows,
  numeric as numericValue,
  queryRows,
} from './analysis.mjs';
import { sample, ALL, fail, wantsReport } from './example.mjs';
import { withVirtualSites } from './stats.mjs';
import { parseTable } from './tools/index.mjs';

export const tableSkills = {
  analyze_table: ['table-analysis', '分析表格'],
  audit_table: ['table-audit', '核验表格'],
  lookup_rows: ['table-lookup', '核对已有记录'],
  query_rows: ['table-query', '排序与明细查询'],
  chart_table: ['chart-analysis', '绘制图表', { binding: { parent: 'analyze_table', parameter: 'view' }, explicit: explicitView }],
  table_report: ['table-report', '生成统计报告'],
};
const views = {
  histogram: /直方|分布|histogram/i,
  bar: /柱形|柱状|条形|bar chart/i,
  line: /折线|趋势图|line chart/i,
  scatter: /散点|scatter/i,
  box: /箱线|箱形|盒须|boxplot/i,
  heatmap: /热[力度]?图|heatmap/i,
  table: /表格|数据表|列表|显示为表|换成表|汇总表/,
};
export function explicitView(text) {
  // A generic request for a distribution does not specify a chart type.
  return Object.values(views).some(pattern => pattern.test(text.replaceAll('分布', '')));
}
const siteRequest =
  /(?:第?\s*\d+\s*位|位点\s*\d+|site[_ ]?\d+).*(?:分组|不同|按|分布|统计|均值|中位|比较|表格|热图|为|是|等于|[=:])|按.*(?:位点|残基|第\s*\d+\s*位)/i;
const lookupIntent =
  /(?:查找|查一下|查询|有无|逐行|查表|收录|有没有|是否有|是否存在|核对|比较|对比|原表|记录|查一下|查阅|查出)/;
const unsupportedChart = /饼[状形]?图|环[形状]图|雷达图|小提琴图|三维散点|桑基图|pie\s*chart/i;
const rankingIntent =
  /(?:最高|最大(?!值)|最好|最优|[前后]\s*(?:\d+|[一二两三四五六七八九十]+\s*[行条名个])|top\s*\d*|排名|排序|排行|最低|最小(?!值)|最差|倒数|bottom\s*\d*|高于野生型|大于野生型|最强的|表现最好|表现最差|从低到高|从小到大|从高到低|从大到小|升序|降序)/i;
const missingRowsIntent =
  /(?:哪些|哪几|列出|找出|显示|查看).{0,12}(?:行|记录|样本|条目)?.{0,8}(?:缺失|为空|非空|NA\b|空值|非数值)|(?:缺失|空值|非数值)(?:的)?(?:行|记录|数据|样本)(?:是哪些|有哪些|列表)/i;
const exampleId = new RegExp('\\b[ACDEFGHIKLMNPQRSTVWY]{' + sample.positions.length + '}\\b', 'g');
export const countOnly = (text) =>
  /(?:多少|几)\s*(?:条|行|个)(?:记录|数据|样本|变体|突变体)?[？?。！!\s]*$/.test(text) &&
  !/比较|对比|分别|各有|均值|中位|分布|画|图表|表格|只看|仅看|筛选|只保留|再加|排除|去掉|恢复|切换|换成|生成|导出|缺失|非数值|零值|列出|按.*分组/.test(text);
export const preserveScope = (text) =>
  countOnly(text) ||
  /(?:临时|只|仅|仅作|仅做)预览/.test(text) ||
  /(?:不(?:用|要|必)?|无需|别)(?:去|实际|再)?(?:修改|变更|改动?|改变|切换|更新|调整)(?:当前|原有|现有|原来)?(?:的)?(?:选择|条件|筛选|范围|视图)|保持.*(?:范围|条件).*不变/.test(
    text,
  );
const reset =
  /(?:恢复|重置|取消|清除|清空)(?:全部|所有|当前|之前的)?(?:过滤|筛选|条件|限制)|恢复全表|重新开始|(?:统计|分析|汇总|改用|改看|使用|从)全表|全表(?:统计|分析|汇总)/;
const zeroFilter =
  /(?:排除|去掉|不含|过滤掉?|移除|剔除|保留|包含|只看|只要|去除|忽略|恢复|不要)(?:所有|全部|有效|的|数值为|值为|等于|为)*(?:0值?|零值?)(?![点组重])|非零/;
const chartIntent = /图表|可视化|绘图|画图|画一|画个|画出|作图|绘制/;
const conceptualOnly =
  /(?:什么是|啥是|解释一下|原理|含义|定义|概念|what\s+is|explain\s+what)/i;

// Fold only comparison syntax, never the original chat, file contents or identifiers.
function comparisonText(text) {
  return text
    .replace(/[＝＜＞！]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(
      /在\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*(?:到|至|~|～)\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*之间/g,
      (m, lo, hi) => '>=' + lo + '且<=' + hi,
    )
    .replace(/(适应度|fitness)\s*(?:为|是)(?=\s*[-+０-９0-9.零])/gi, '$1=')
    .replace(/(等于|是|为|[=≠])\s*零(?:值)?(?=$|[\s,，。？?]|的|并|且)/g, (_, op) => op + '0')
    .replace(
      /([=<>≥≤≠]|是|为|于|超过|前|后|最高|最低)\s*([＋－０-９．0-9.+-]+)/g,
      (_, op, n) => op + n.normalize('NFKC'),
    );
}

export function targetsCourseTable(text) {
  return siteRequest.test(comparisonText(text)) || (lookupIntent.test(text) && Boolean(text.match(exampleId)));
}

export function needsTable(text, state) {
  text = comparisonText(text);
  if (
    conceptualOnly.test(text) &&
    !/(?:画|图|统计|筛选|只看|排除|最高|最低|排名|top|有哪些列|多少行|表头|报告|核[查对验]|查表)/i.test(text)
  ) {
    return false;
  }
  return (
    (state.analysis && !/(?:高亮|结构|标记|镜头|视角)/.test(text)) ||
    targetsCourseTable(text) ||
    unsupportedChart.test(text) ||
    rankingIntent.test(text) ||
    missingRowsIntent.test(text) ||
    // “突变数为2” belongs to the built-in group and structure router.
    // Plain 是/为 comparisons are resolved only inside an actual table.
    Array.from(text.matchAll(operator)).some((m) => !/^(是|为)$/.test(m[1])) ||
    /箱[线形]|折线|散点|热[力度]?图|[><=≤≥≠]|大于|小于|非零|表头|有哪些列|多少行.*列|n_mutations|按突变数|按.*分组|分位数|画.*图|恢复全表|全表概览/i.test(
      text,
    ) ||
    (zeroFilter.test(text) && !/^(?:.*[，,])?保留零值[。.]?$/.test(text))
  );
}

let cached;
let expandedExample;
export function exampleFile() {
  if (!cached) {
    const bytes = readFileSync(new URL('./data/' + sample.file, import.meta.url));
    cached = { filename: sample.file, table: parseTable(bytes.toString('utf8'), ','), bytes };
  }
  return cached;
}

export function isCourseTable(file) {
  if (!file) return true;
  if (!file.table?.columns.includes(sample.id) || !file.bytes) return false;
  try {
    return file.bytes.equals(exampleFile().bytes);
  } catch {
    // A generic upload must still work if the optional course file is absent.
    return false;
  }
}

export { withVirtualSites };

// Only share the built-in, immutable snapshot. Lookups always use the original columns.
export function analysisSource(file, isSample) {
  if (!file) return (expandedExample ??= withVirtualSites(exampleFile().table));
  return isSample ? withVirtualSites(file.table) : file.table;
}

const safe = (v) =>
  String(v ?? '—')
    .replace(/[\\|\x60*_[\]<>~]/g, '\\$&')
    .replace(/[\r\n]+/g, ' ');
const fmt = (n) => (n == null ? '—' : Number(n.toPrecision(6)).toString());
const recordCount = (s) => s.count + s.missingCount + s.nonNumeric;

function groupCounts(table) {
  return [
    '| ' + safe(table.groupBy) + ' | 记录数 | 有效数值 | 缺失 | 非数值 | 零值 | 均值 | 中位数 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...table.groups.map(
      (s) =>
        '| ' +
        [
          safe(groupDisplayLabel(table.groups, s.label)),
          recordCount(s),
          s.count,
          s.missingCount,
          s.nonNumeric,
          s.zeroCount,
          fmt(s.mean),
          fmt(s.median),
        ].join(' | ') +
        ' |',
    ),
  ].join('\n');
}

export const opNames = {
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  eq: '=',
  ne: '≠',
  in: '属于',
  missing: '缺失',
  present: '非缺失',
};

export function formatFilterLabel(f) {
  const val = Array.isArray(f.value) ? f.value.join(', ') : f.value;
  return [f.column, opNames[f.op] ?? f.op, val].filter((x) => x != null && x !== '').join(' ');
}

function scopeText(table) {
  return table.filters.map(formatFilterLabel).join('，') || '全部记录';
}

export function buildScope({ table, activeTable, summary, rowsResult, state, file, isSample, preview = false }) {
  let effective = activeTable ?? table;
  // Detail hits can differ from the active population used by exports.
  if (!effective && (state?.analysis || rowsResult)) {
    const source = (file ?? exampleFile()).table;
    const selectedGroups = !file && state?.groups?.length < ALL.length;
    const query = state?.analysis ?? {
      filters: selectedGroups
        ? [{ column: sample.group, op: 'in', value: state.groups.map(String) }]
        : [],
    };
    const filters = query.filters ?? [];
    const needsSites = isSample && filters.some((f) => f.column.startsWith('site_'));
    effective = {
      ...query,
      rowCount: source.rows.length,
      matched: summary?.count ?? (filters.length
        ? matchingRows(needsSites ? analysisSource(file, isSample) : source, filters).length
        : source.rows.length),
    };
  }
  if (effective) {
    return {
      dataset: file ? file.filename : `${sample.name} 内置 (${sample.file})`,
      totalRows: effective.rowCount,
      activeRows: effective.matched,
      isPreview: Boolean(preview),
      filters: (effective.filters ?? []).map((f) => ({
        label: formatFilterLabel(f),
        column: f.column,
        op: f.op,
        value: f.value,
      })),
      ...(effective.groupBy ? { groupBy: effective.groupBy } : {}),
      ...(effective.column ? { valueCol: effective.column } : {}),
      ...(isSample && Array.isArray(state?.sites) ? { sites: state.sites } : {}),
    };
  }
  if (summary) {
    const groups = Array.isArray(state?.groups) ? state.groups : ALL;
    const isAll = groups.length === ALL.length;
    return {
      dataset: `${sample.name} 内置 (${sample.file})`,
      totalRows: sample.counts.reduce((a, b) => a + b, 0),
      activeRows: summary.count,
      isPreview: Boolean(preview),
      filters: isAll
        ? []
        : [
            {
              label: `${sample.group} 属于 ${groups.join(', ')}`,
              column: sample.group,
              op: 'in',
              value: groups.map(String),
            },
          ],
      groupBy: sample.group,
      valueCol: sample.value,
      sites: Array.isArray(state?.sites) ? state.sites : sample.positions,
    };
  }
  return undefined;
}

export function appendTableReport(trace, skills, table, filename, isSample, pythonInputRows) {
  const markdown = report(table, filename, isSample ? sample.source : null, pythonInputRows);
  trace.push({
    id: `table_report-${trace.length + 1}`,
    name: 'table_report',
    tool: 'table_report',
    skill: skills.table_report.name,
    title: skills.table_report.title,
    status: 'ok',
    durationMs: 0,
    summary: '已生成 Markdown 统计报告',
    args: {},
    output: { markdown },
  });
}

function report(table, filename, source, pythonInputRows) {
  const series = table.groups ?? table.summary ?? [table];
  return [
    '# 表格分析报告',
    '',
    '数据文件 **' +
      safe(filename) +
      '**。' +
      (source ? '来源为 ' + source + '。' : '数据来自本地上传。'),
    '',
    Array.isArray(pythonInputRows)
      ? '以上各表按顺序分别有 ' +
        pythonInputRows.join('、') +
        ' 行，当前范围 ' +
        table.matched +
        ' 行。本报告仅统计已保存的 Python 选区，未重新合并原表。'
      : pythonInputRows !== undefined
        ? '原表 ' +
          pythonInputRows +
          ' 行，当前范围 ' +
          table.matched +
          ' 行。本报告仅统计当前 Python 选区，列和值可能已经过转换。'
        : '原表 ' +
          table.rowCount +
          ' 行，当前范围 ' +
          table.matched +
          ' 行。筛选条件为 ' +
          safe(scopeText(table)) +
          '。',
    '',
    '统计列为 ' +
      safe(table.column || '各列') +
      '，分组为 ' +
      safe(table.groupBy || '不分组') +
      '。' +
      (table.x ? '横轴为 ' + safe(table.x) + '。' : ''),
    '',
    '| 分组或列 | 记录数 | 有效数值 | 缺失 | 非数值 | 零值 | 均值 | 中位数 | Q1 | Q3 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...series.map(
      (s) =>
        '| ' +
        [
          safe(table.groups ? groupDisplayLabel(table.groups, s.label) : (s.name ?? table.column)),
          recordCount(s),
          s.count,
          s.missingCount,
          s.nonNumeric,
          s.zeroCount,
          fmt(s.mean),
          fmt(s.median),
          fmt(s.q1),
          fmt(s.q3),
        ].join(' | ') +
        ' |',
    ),
    '',
    '按筛选后的有限数值计算，缺失及非数值不参与均值与分位数计算。四分位数采用线性插值。有效零值仅在指定条件时排除。各组差异不能单独证明因果关系。',
    ...(source ? ['', '本案例的 fitness 是已发表的无量纲相对富集指标。未收录的记录保持未知。'] : []),
    ...(table.view === 'heatmap'
      ? ['', '热图的每个格子展示对应两列类别的均值。空格表示无可统计数据。']
      : []),
    '',
  ].join('\n');
}

export function buildRowsCard(result, isSample) {
  const displayCols =
    isSample && result.columns.includes(sample.id)
      ? result.columns.filter((c) => !c.startsWith('site_') || result.filters?.some((f) => f.column === c))
      : result.columns;
  const cols = displayCols.length ? displayCols : result.columns;
  const rows = result.rows.map((row) =>
    Object.fromEntries(cols.map((c) => [c, row[c]])),
  );
  let title;
  if (result.missingOnly) {
    title = `缺失 / 非数值明细（共 ${result.totalMatched} 行）`;
  } else if (result.sortBy) {
    title = `${result.sortBy} ${result.order === 'asc' ? '最低' : '最高'} Top ${rows.length}`;
  } else {
    title = `筛选记录明细（展示 ${rows.length} / ${result.totalMatched} 行）`;
  }
  const filterDesc = result.filters?.length ? result.filters.map(formatFilterLabel).join(' · ') : '全表范围';
  return {
    title,
    subtitle: `${filterDesc} · 共命中 ${result.totalMatched.toLocaleString('en-US')} / ${result.rowCount.toLocaleString('en-US')} 行`,
    columns: cols,
    rows,
    totalMatched: result.totalMatched,
    truncated: result.truncated,
    ...(result.highlightColumn ? { highlightColumn: result.highlightColumn } : {}),
  };
}

function lookupAnswer(result, prose = '') {
  const lines = [prose || '在原表中匹配到 ' + result.matched + ' 行。'];
  if (result.truncated) lines.push('仅展示前 50 行。');
  const explained = result.missing.every(id => prose.includes(id)) && /未收录|缺项|未找到|未命中/.test(prose);
  if (result.missing.length && !explained)
    lines.push('未收录的标识为 ' + result.missing.map(safe).join('、') + '，不能记作零值。');
  if (result.rows.length) {
    lines.push([
      '| ' + result.columns.map(safe).join(' | ') + ' |',
      '|' + result.columns.map(() => '---').join('|') + '|',
      ...result.rows.map((row) => '| ' + row.map(safe).join(' | ') + ' |'),
    ].join('\n'));
  }
  return lines.join('\n\n');
}

function asResult(o, isSample = false) {
  if (o.error) return o.error;
  if (o.markdown) return '已按当前范围生成报告，展开预览后即可保存。';
  if (o.totalMatched !== undefined && Array.isArray(o.rows)) {
    if (!o.totalMatched) {
      return o.missingOnly ? '当前检查范围内没有缺失或非数值记录。' : '没有符合条件的记录。';
    }
    const card = buildRowsCard(o, isSample);
    const idCol = card.columns[0];
    if (o.missingOnly) {
      const ids = card.rows.slice(0, 6).map((r) => '`' + safe(r[idCol]) + '`').join('、');
      return `${card.title}（${card.subtitle}），涉及记录包括 ${ids}${card.rows.length > 6 ? ' 等' : ''}。可在下方明细表中检索或导出 CSV。`;
    }
    const topHint =
      o.sortBy && o.rows[0]
        ? `排名第 1 为 \`${safe(o.rows[0][idCol])}\`（${safe(o.sortBy)} = **${safe(o.rows[0][o.sortBy])}**）`
        : '';
    const topThree =
      o.sortBy && o.rows.length > 1
        ? `，前几名依次为 ${o.rows
            .slice(0, 3)
            .map((r) => `\`${safe(r[idCol])}\` (${safe(r[o.sortBy])})`)
            .join('、')}`
        : '';
    const rankingText = topHint ? topHint + topThree + '。' : '';
    return `${card.title}（${card.subtitle}）。${rankingText}可在下方交互明细表中排序、筛选或导出 CSV。`;
  }
  if (o.rows) return lookupAnswer(o);
  if (o.duplicateCount !== undefined)
    return (
      '全表 ' +
      o.rowCount +
      ' 行，完全重复 ' +
      o.duplicateCount +
      ' 行，含缺失值 ' +
      o.missingCount +
      ' 行。' +
      (o.idColumn
        ? '按 ' +
          safe(o.idColumn) +
          ' 核对，重复键 ' +
          o.duplicateKeys +
          ' 个，空键 ' +
          o.missingKeys +
          ' 个。'
        : '') +
      (isSample ? '零值是有效实测记录，不计作缺失。' : '') +
      '核查不改变当前筛选。'
    );
  if (o.countOnly) return '共 ' + o.matched + ' 条记录。';
  if (!o.column) {
    const rawCols = isSample ? o.columns.filter((c) => !c.startsWith('site_')) : o.columns;
    const virtualCols = isSample ? o.columns.filter((c) => c.startsWith('site_')) : [];
    return (
      '当前范围包含 **' +
      o.matched.toLocaleString('en-US') +
      '** 行，共 ' +
      rawCols.length +
      ' 个原始列：' +
      rawCols.map((c) => '`' + c + '`').join('、') +
      (virtualCols.length
        ? '（另提供按位点拆分的派生列：' + virtualCols.map((c) => '`' + c + '`').join('、') + '）'
        : '') +
      '。表内零值和缺失项分别计数。'
    );
  }
  return (
    '当前结果共 **' +
    o.matched +
    '** 行。' +
    safe(o.column) +
    ' 有 ' +
    o.count +
    ' 个有效数值，其中零值 ' +
    o.zeroCount +
    ' 个，非零 ' +
    (o.count - o.zeroCount) +
    ' 个。另有 ' +
    o.missingCount +
    ' 个缺失项，' +
    o.nonNumeric +
    ' 个非数值项。均值 **' +
    fmt(o.mean) +
    '**，中位数 **' +
    fmt(o.median) +
    '**。' +
    (o.groupBy ? '按 ' + safe(o.groupBy) + ' 分为 ' + o.groups.length + ' 组。' : '') +
    (o.view === 'heatmap'
      ? '热图显示各组合的均值，共 ' + o.plot.cells.length + ' 个有值单元格。空白表示没有可统计的数值。' +
        (isSample ? '分组均值不能单独证明上位效应。' : '')
      : '')
  );
}

function summarizeTableTool(name, output) {
  if (output?.error) return output.error;
  if (name === 'audit_table') {
    return `全表 ${output.rowCount} 行 · 重复 ${output.duplicateCount} · 缺失 ${output.missingCount}`;
  }
  if (name === 'lookup_rows') {
    return `命中 ${output.matched} 行${output.missing?.length ? ' · 未收录 ' + output.missing.length + ' 项' : ''}`;
  }
  if (name === 'query_rows') {
    if (output.missingOnly) return `检出 ${output.totalMatched} 行含缺失/非数值`;
    return `返回 ${output.rows?.length ?? 0} / ${output.totalMatched} 行${output.sortBy ? '（按 ' + output.sortBy + ' ' + (output.order === 'asc' ? '升序' : '降序') + '）' : ''}`;
  }
  if (name === 'table_report') return '已生成 Markdown 统计报告';
  if (output?.matched !== undefined) {
    const viewName = { bar: '柱状图', box: '箱线图', histogram: '直方图', scatter: '散点图', line: '折线图', heatmap: '热图', table: '统计表' }[output.view] ?? output.view;
    return `命中 ${output.matched} / ${output.rowCount} 行${output.mean != null ? ' · 均值 ' + fmt(output.mean) : ''}${viewName ? ' · ' + viewName : ''}`;
  }
  return '已完成';
}

const textField = { type: 'string', minLength: 1, maxLength: 100 };
const filtersSchema = {
  type: 'array',
  maxItems: 8,
  items: {
    type: 'object',
    properties: {
      column: textField,
      op: { type: 'string', enum: Object.keys(opNames) },
      value: {
        anyOf: [
          { type: 'number' },
          { type: 'string', maxLength: 128 },
          { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 128 } },
        ],
      },
    },
    required: ['column', 'op'],
    additionalProperties: false,
  },
};
const schema = {
  column: textField,
  groupBy: textField,
  x: textField,
  view: { type: 'string', enum: Object.keys(views) },
  bins: { type: 'integer', minimum: 1, maximum: 60 },
  filters: filtersSchema,
};
const queryRowsSchema = {
  filters: filtersSchema,
  sortBy: textField,
  order: { type: 'string', enum: ['desc', 'asc'] },
  limit: { type: 'integer', minimum: 1, maximum: 50 },
  missingOnly: { type: 'boolean' },
  missingColumn: textField,
  resetScope: { type: 'boolean' },
};

const numericOps = {
  '>': 'gt',
  '>=': 'gte',
  '≥': 'gte',
  '<': 'lt',
  '<=': 'lte',
  '≤': 'lte',
  '=': 'eq',
  '==': 'eq',
  '!=': 'ne',
  '≠': 'ne',
  等于: 'eq',
  是: 'eq',
  为: 'eq',
  不等于: 'ne',
  大于: 'gt',
  高于: 'gt',
  超过: 'gt',
  大于等于: 'gte',
  不低于: 'gte',
  小于等于: 'lte',
  不高于: 'lte',
  不超过: 'lte',
  不少于: 'gte',
  小于: 'lt',
  低于: 'lt',
};
const operator = new RegExp(
  '(' + Object.keys(numericOps).sort((a, b) => b.length - a.length).join('|') +
  String.raw`)\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)`, 'gi',
);

function unique(values) {
  return [...new Set(values)];
}

function rankSize(text) {
  const raw = text.match(
    /(?:前|top|后|bottom|倒数|最高|最低)\s*的?\s*(\d+|[一二两三四五六七八九十]+)/i,
  )?.[1];
  if (!raw) return 10;
  const digit = (s) => '零一二三四五六七八九'.indexOf(s.replace('两', '二'));
  const [tens, units] = raw.split('十');
  const n = /^\d+$/.test(raw)
    ? Number(raw)
    : units === undefined
      ? digit(tens)
      : (tens ? digit(tens) : 1) * 10 + digit(units);
  if (n < 1 || n > 50) fail('请选择 1 至 50 条明细。原范围不变。');
  return n;
}

// Resolve both exact column names and Chinese/English domain aliases in order of mention.
export function resolveMentionedColumns(text, columns) {
  const hits = [];
  const findCol = (re) => columns.find((c) => re.test(c));
  const mutation = findCol(/^(?:n_mutations|mutation_count|突变数|突变数量)$/i);
  const fitness = findCol(/^(?:fitness|适应度)$/i);
  const variant = findCol(/^(?:variant|variants|变体|突变体)$/i);

  const record = (col, pos) => {
    if (!col || pos < 0) return;
    hits.push({ col, pos });
  };
  for (const c of columns) {
    const pos = text.indexOf(c);
    if (pos >= 0) record(c, pos);
  }
  if (mutation) {
    const m = text.match(/突变数量|突变位数|突变数|差异数|n_mutations/i);
    if (m) record(mutation, m.index);
  }
  if (fitness) {
    const m = text.match(/适应度|fitness/i);
    if (m) record(fitness, m.index);
  }
  if (variant) {
    const m = text.match(/变体|突变体|序列标识|variant/i);
    if (m) record(variant, m.index);
  }
  for (const m of text.matchAll(/(?:第\s*(\d+)\s*位|位点\s*(\d+)|site[_ ]?(\d+))/gi)) {
    const col = 'site_' + (m[1] || m[2] || m[3]);
    if (columns.includes(col)) record(col, m.index);
  }

  hits.sort((a, b) => a.pos - b.pos || b.col.length - a.col.length);
  // Keep a shorter column only if it is also mentioned outside a longer one.
  return unique(
    hits
      .filter(
        (h) =>
          !hits.some(
            (other) =>
              other !== h &&
              other.col.length > h.col.length &&
              text.startsWith(other.col, other.pos) &&
              h.pos >= other.pos &&
              h.pos < other.pos + other.col.length &&
              text.indexOf(h.col, other.pos + other.col.length) === -1,
          ),
      )
      .map((h) => h.col),
  );
}

function mutationGroups(text, previous) {
  const values = unique(
    Array.from(
      text
        .replace(/单双点/g, '单点和双点')
        .matchAll(/(\d+|[单双两零一二三四五六七八九十])\s*(?:点(?:突变)?|重突变)/g),
      (m) =>
        ({ 单: '1', 双: '2', 两: '2' }[m[1]] ??
        (isNaN(+m[1]) ? String('零一二三四五六七八九十'.indexOf(m[1])) : m[1])),
    ),
  );
  if (!values.length) return;
  if (/(?:去掉|排除|移除|取消|不看|去除)(?:第)?[\d单双两零一二三四五六七八九十]+(?:点|重)/.test(text)) {
    if (!previous) return { op: 'ne', value: values[0] };
    const kept = previous.filter((x) => !values.includes(x));
    if (!kept.length) fail('至少保留一个分组。已保留之前的分析范围。');
    return { op: 'in', value: kept };
  }
  return {
    op: 'in',
    value: /加入|加上|再加|补上|追加|再看/.test(text)
      ? unique([...(previous ?? []), ...values])
      : values,
  };
}

function parse(text, table, old, isSample) {
  if (unsupportedChart.test(text))
    fail('暂不支持这种图形。可指定柱状图、箱线图、直方图、折线图、散点图或热图。原范围不变。');
  const { columns, rows } = table;
  const previous = reset.test(text) ? { ...old, filters: [] } : old;
  const find = (exp) => columns.find((c) => exp.test(c));
  const mutation = find(/^(?:n_mutations|mutation_count|突变数|突变数量)$/i);
  const fitness = find(/^(?:fitness|适应度)$/i);
  const primary = find(/^(?:variant|id|标识|编号|样本编号|sample_id)$/i);
  const mentioned = resolveMentionedColumns(text, columns);
  // The first valid reading may occur late in a replacement table.
  const numberColumns = new Map();
  const numeric = (c) => {
    if (!numberColumns.has(c)) {
      const index = columns.indexOf(c);
      numberColumns.set(c, index >= 0 && rows.some((row) => numericValue(row[index]) !== null));
    }
    return numberColumns.get(c);
  };

  const by = columns.find(
    (c) =>
      text.includes('按' + c) ||
      text.includes('按 ' + c) ||
      text.includes('以' + c + '分组') ||
      text.includes(c + '分组'),
  );
  const siteMatches = unique(
    Array.from(text.matchAll(/(?:第\s*(\d+)\s*位|位点\s*(\d+)|site[_ ]?(\d+))/gi), (m) => 'site_' + (m[1] || m[2] || m[3])),
  );
  const missingSite = siteMatches.find((s) => !columns.includes(s));
  if (missingSite)
    fail('表中没有该位点的独立列或已核实的编号映射。请提供带列名的表格。原选择未改变。');

  const view = ['heatmap', 'scatter', 'box', 'line', 'bar', 'histogram', 'table'].find((k) =>
    views[k].test(text),
  );
  const audit = /检查|核[查对验]|审计|质量|重复|缺失情况|audit/i.test(text);
  const reportFlag = wantsReport(text);
  let ids = isSample && lookupIntent.test(text) ? text.match(exampleId) : null;
  const idList = text.match(
    /(?:查找|查询|查看|核对|查一下|查出|逐行查询|查表)[：:\s]*(?:ID(?![a-z])|编号|标识|variant)\s*(?:为|是|=|:|：)?\s*([a-z0-9_.-]+(?:\s*[,、，和与]\s*[a-z0-9_.-]+)*)/i,
  );
  if (idList) ids = idList[1].split(/\s*[,、，和与]\s*/);
  if (!ids && primary && !rankingIntent.test(text)) {
    const bareIds = text.match(
      /^(?:查询|查找|查看|核对)[：:\s]*([a-z0-9_.-]+(?:\s*[,、，和与]\s*[a-z0-9_.-]+)*)[？?。]?$/i,
    );
    if (bareIds) ids = bareIds[1].split(/\s*[,、，和与]\s*/);
  }
  const idColumn =
    mentioned.find((c) => /^(?:id|编号|标识|variant|样本编号|sample_id)$/i.test(c)) ||
    primary ||
    columns[0];
  if (ids?.length) return { name: 'lookup_rows', args: { idColumn, ids: unique(ids) } };

  // Missing rows inspection: default to full table unless user explicitly scopes to current filter.
  if (missingRowsIntent.test(text) && (!view || view === 'table')) {
    const useCurrent = /当前(?:筛选|范围)|在当前/.test(text);
    const present = /不为空|非空|不缺失/.test(text);
    const missingCol =
      mentioned.find((c) => {
        const pos = text.lastIndexOf(c);
        return (
          pos >= 0 &&
          /^\s*(?:列|的|值|数据|有|为|是)*\s*(?:不?缺失|不?为空|非空|NA\b|空值|非数值)/i.test(
            text.slice(pos + c.length),
          )
        );
      }) ??
      mentioned.find(numeric) ??
      mentioned[0];
    const filters = useCurrent ? [...(previous.filters ?? [])] : [];
    if (present || reportFlag) {
      if (!missingCol || /非数值/.test(text))
        fail('请明确指定一列为空或不为空，再查询或生成报告。');
      filters.push({ column: missingCol, op: present ? 'present' : 'missing' });
      if (reportFlag)
        return {
          name: 'analyze_table',
          args: {
            filters,
            view: 'table',
            ...(present && numeric(missingCol) && { column: missingCol }),
          },
          report: true,
        };
      return { name: 'query_rows', args: { filters, limit: 25 } };
    }
    return {
      name: 'query_rows',
      args: {
        filters,
        missingOnly: true,
        ...(missingCol ? { missingColumn: missingCol } : {}),
        limit: 25,
      },
    };
  }

  const ranking = rankingIntent.test(text) && !view && !reportFlag && !audit;
  if (ranking && /分组|各组|每组|组均值/.test(text) && !/不分组|取消分组/.test(text))
    fail('暂不支持对分组结果排序。请先查看分组统计，或单独指定明细排序列。原范围不变。');
  if (audit && (!view || view === 'table') && !reportFlag && !/只看|排除|仅看/.test(text))
    return { name: 'audit_table', args: primary ? { idColumn } : {} };
  const onlyReport =
    reportFlag &&
    (!view || view === 'table') &&
    text.search(operator) === -1 &&
    !mentioned.length &&
    !zeroFilter.test(text) &&
    !reset.test(text) &&
    !siteMatches.length &&
    !by &&
    !mentioned.some((c) => text.includes(c + '为') || text.includes(c + '是')) &&
    !/只看|排除|重新筛选|筛选条件改|改成|只保留|再加|仅看|单点|双点|[一二三四\d]点|取消分组|不分组/.test(
      text,
    );
  if (onlyReport) return { name: 'table_report', args: {} };

  const query = {
    ...previous,
    filters: /筛选条件(?:改为|改成|换成|换为)|重新筛选|全表筛选|从全部/.test(text) ||
      (ranking && /全表|不限/.test(text))
      ? []
      : [...(previous.filters ?? [])],
  };
  if (/表头|列名|有哪些列|各列概览|多少行.*列|列.*多少行/.test(text))
    return { name: 'analyze_table', args: { filters: query.filters, view: 'table' }, overview: true };

  const pair = ['heatmap', 'line', 'scatter'].includes(view);
  // Site filter check (distinguish "只看第 39 位是 A" from "按第 39 位分组")
  const siteFilters = [];
  for (const m of text.matchAll(
    /(?:第\s*(\d+)\s*位|位点\s*(\d+)|site[_ ]?(\d+))\s*(?:为|是|等于|==?)\s*["“']?([A-Za-z])(?=["”'，。,\s的]|$)/gi,
  )) {
    const col = 'site_' + (m[1] || m[2] || m[3]);
    if (columns.includes(col)) siteFilters.push({ column: col, op: 'eq', value: m[4].toUpperCase() });
  }
  const siteFilterCols = new Set(siteFilters.map((f) => f.column));
  const groupingSite = siteMatches.find((s) => !siteFilterCols.has(s));

  const category =
    (view === 'heatmap' && siteMatches.length >= 2 ? siteMatches[0] : groupingSite) ||
    ((!pair || view === 'heatmap' || /分组/.test(text)) && by) ||
    (/按突变数|按突变数量/.test(text) ? mutation : undefined);
  if (category) query.groupBy = category;
  if (/不分组|取消分组|合并所有组|合并统计/.test(text)) delete query.groupBy;
  const used = mentioned.filter((c) => c !== category && !siteFilterCols.has(c));
  const isCondition = (c) => {
    const pos = text.lastIndexOf(c);
    if (pos < 0) return false;
    const after = text.slice(pos + c.length).trimStart();
    return after.search(operator) === 0 || /^(?:为|是|等于|=|分组)/.test(after);
  };
  const keyword = /适应度|fitness/i.test(text) ? fitness : undefined;

  if (pair) {
    delete query.x;
    const xExplicit = columns.find(
      (c) =>
        text.includes(c + '为横轴') ||
        text.includes('横轴为' + c) ||
        text.includes('横轴是' + c) ||
        text.includes('横轴用' + c),
    );
    if (view === 'heatmap') {
      if (/(?:中位数|最大值|最小值|总和|计数|频数|median)\s*的?热[力度]?图/i.test(text))
        fail('当前热图只支持按组合计算均值。原范围不变。');
      if (siteMatches.length >= 2) {
        query.groupBy = siteMatches[0];
        query.x = siteMatches[1];
        query.column =
          used.find((c) => c !== query.groupBy && c !== query.x && numeric(c)) ??
          fitness ??
          previous.column;
      } else {
        query.groupBy = category ?? mentioned[0] ?? query.groupBy;
        query.x = xExplicit ?? mentioned.find((c) => c !== query.groupBy) ?? previous.x;
        query.column =
          mentioned.find((c) => c !== query.groupBy && c !== query.x) ??
          fitness ??
          previous.column;
      }
    } else {
      // Scatter / line: prefer explicit x, else first mentioned col (even if it's n_mutations), else previous.x
      const pairCandidates = mentioned.filter((c) => c !== category && !siteFilterCols.has(c));
      query.x = xExplicit ?? pairCandidates[0] ?? previous.x;
      query.column =
        pairCandidates.find((c) => c !== query.x && numeric(c)) ??
        pairCandidates.find((c) => c !== query.x) ??
        (query.x !== fitness ? fitness : undefined) ??
        previous.column;
    }
  } else {
    if (view) delete query.x;
    const measured = used.filter((c) => !isCondition(c));
    const requested =
      measured.find((c) => numeric(c) && c !== mutation) ??
      keyword ??
      measured.find((c) => numeric(c)) ??
      (!previous.column ? used.find((c) => numeric(c)) : undefined);
    if (requested) query.column = requested;
  }
  if (
    !query.column &&
    (query.groupBy ||
      view ||
      zeroFilter.test(text) ||
      siteFilters.length ||
      /统计|突变|分组|均值|中位数|适应度|画图|单点|双点|[>=<]/.test(text))
  ) {
    const nums = columns.filter((c) => c !== query.groupBy && numeric(c));
    query.column = fitness ?? (nums.length === 1 ? nums[0] : undefined);
  }
  if (
    query.column &&
    mutation &&
    !query.groupBy &&
    !pair &&
    /(?:单|双|两|[一二三四五六七八九\d])点/.test(text)
  )
    query.groupBy = mutation;
  query.view =
    view || (chartIntent.test(text) ? (query.groupBy ? 'bar' : 'histogram') : query.view || 'table');
  const bins = text.match(/(\d+)\s*(?:个)?(?:箱|区间|bins?)/i);
  if (query.view === 'histogram' && bins) query.bins = Number(bins[1]);

  // Apply mutation group filters
  let explicitlyFilteredMutation = false;
  if (mutation) {
    const last = query.filters.find((f) => f.column === mutation && f.op === 'in');
    const chosen = mutationGroups(text, last?.value);
    if (chosen && isSample && chosen.op === 'in' && chosen.value.some((v) => !ALL.includes(Number(v))))
      fail('当前示例没有该分组。已保留原范围。');
    if (chosen || /恢复全部分组|所有分组|全部分组/.test(text)) {
      explicitlyFilteredMutation = Boolean(chosen);
      query.filters = query.filters.filter((f) => f.column !== mutation);
      if (chosen) query.filters.push({ column: mutation, ...chosen });
    }
  } else if (/(单|双|[三四五])点突变/.test(text)) fail('当前附件没有突变数列，请先核对表头。');

  // Apply site residue filters
  for (const sf of siteFilters) {
    query.filters = query.filters.filter((f) => f.column !== sf.column || f.op !== 'eq');
    query.filters.push(sf);
  }

  // Apply zero filters
  if (query.column && zeroFilter.test(text)) {
    query.filters = query.filters.filter(
      (f) => f.column !== query.column || !['eq', 'ne'].includes(f.op) || Number(f.value) !== 0,
    );
    if (
      !/(?:包含|保留|恢复|包括|不要排除|不要去掉|不排除|不要过滤)(?:所有|有效)?(?:零|0)值?/.test(text) ||
      /只保留/.test(text)
    ) {
      const op = /(?:只看|只要|只保留)(?:零|0)/.test(text) ? 'eq' : 'ne';
      query.filters.push({ column: query.column, op, value: 0 });
    }
  }

  // Exact text identifier filters
  const exactId =
    primary &&
    text.match(
      /(?:只看|筛选|限定|仅看|只保留|仅保留)\s*(?:id|编号|标识|样本编号|sample_id|variant)\s*(?:为|等于|是|==?)\s*["“']?([a-z0-9_.-]+)(?=["”'，。,\s]|的|$)/i,
    );
  if (exactId) {
    query.filters = query.filters.filter((f) => f.column !== idColumn);
    query.filters.push({ column: idColumn, op: 'in', value: [exactId[1]] });
  }

  // Numeric comparison filters (also recognizing Chinese aliases before the operator)
  let previousComparison;
  for (const match of text.matchAll(operator)) {
    if (exactId && match.index >= exactId.index && match.index < exactId.index + exactId[0].length)
      continue;
    const before = text.slice(0, match.index).trimEnd();
    const namedColumn =
      mentioned.filter((c) => before.endsWith(c)).sort((a, b) => b.length - a.length)[0] ??
      (/(?:突变数|突变数量|差异数)$/.test(before) ? mutation : undefined) ??
      (/(?:适应度|fitness)$/i.test(before) ? fitness : undefined);
    if (/^(是|为)$/.test(match[1]) && (!namedColumn || namedColumn === primary)) continue;
    const column =
      namedColumn ??
      (/(?:且|并且|并)$/.test(before) ? previousComparison : undefined) ??
      query.column;
    if (!column) fail('请指定比较条件使用的列名。');
    previousComparison = column;
    const exclude =
      namedColumn && /(?:排除|去掉|去除|剔除|不看)\s*$/.test(before.slice(0, -column.length));
    const op = exclude && numericOps[match[1]] === 'eq' ? 'ne' : numericOps[match[1]];
    const value = Number(match[2]);
    // Changing "= 0" to "!= 0" (or back) replaces the prior zero selection.
    query.filters = query.filters.filter((f) => f.column !== column || (f.op !== op &&
      !(value === 0 && Number(f.value) === 0 && ['eq', 'ne'].includes(op) && ['eq', 'ne'].includes(f.op))));
    query.filters.push({ column, op, value });
  }

  for (const column of columns) {
    if (exactId && column === idColumn) continue;
    if (siteFilterCols.has(column)) continue;
    const pos = text.lastIndexOf(column);
    if (pos < 0) continue;
    const val = text
      .slice(pos + column.length)
      .match(
        /^\s*(?:为|等于|=|是)\s*["“']?([\p{L}_][\p{L}\d_.-]*?)(?:的(?:记录|行|数据|样本)|(?:并|再|然后)(?:生成|导出|写)|["”'，。,\s]|$)/u,
      )?.[1];
    if (val && !/^(横轴|纵轴|分组|数值|类别|行|列|零|零值)$/.test(val)) {
      const exclude = /(?:排除|去掉|去除|剔除|不看)\s*$/.test(text.slice(0, pos));
      const op = exclude ? 'ne' : 'eq';
      query.filters = query.filters.filter(
        (f) =>
          f.column !== column || (f.op !== op && !(f.value === val && ['eq', 'ne'].includes(f.op))),
      );
      query.filters.push({ column, op, value: val });
    }
  }

  // Rank only after applying the same filters used by charts and reports.
  if (ranking) {
    if (/高于野生型|大于野生型/.test(text) && fitness)
      query.filters.push({ column: fitness, op: 'gt', value: 1 });
    // A filter column need not be the requested ranking column. Do not
    // silently substitute another metric if the named column has no numbers.
    const candidates = mentioned.filter(
      (c) => c !== primary && c !== mutation && !siteFilterCols.has(c),
    );
    const explicit = mentioned.find((c) => {
      const pos = text.lastIndexOf(c);
      return (
        pos >= 0 &&
        !isCondition(c) &&
        (/按\s*$/.test(text.slice(0, pos)) ||
          /^\s*(?:升序|降序|从高到低|从低到高|从小到大|从大到小|排名|排序)/.test(
            text.slice(pos + c.length),
          ))
      );
    });
    const named = explicit ?? candidates.find((c) => !isCondition(c));
    const sortBy =
      named ??
      candidates.find(numeric) ??
      fitness ??
      previous.column ??
      columns.find((c) => numeric(c) && c !== primary);
    if (!sortBy) fail('请指定要排序的数值列。原范围不变。');
    if (!numeric(sortBy) && sortBy !== primary)
      fail('“' + sortBy + '”列没有可排序的数值。请核对数据或指定其他数值列。原范围不变。');
    const limit = rankSize(text);
    const order =
      /(?:最低|最小|最差|倒数|后\s*[\d一二两三四五六七八九十]+|bottom|升序|从低到高|从小到大|asc)/i.test(
        text,
      )
        ? 'asc'
        : 'desc';
    return { name: 'query_rows', args: { filters: query.filters, sortBy, order, limit } };
  }

  const autoReleasedX = releasePinnedX(
    query,
    text,
    (query.x === mutation && explicitlyFilteredMutation) ||
      query.filters.some((f) => f.column === query.x && !previous.filters?.includes(f)),
  );

  if (!query.column && !query.groupBy && query.view === 'table') delete query.column;
  if (!query.column && zeroFilter.test(text)) fail('请指定要排除或保留零值的数值列。原范围不变。');
  return { name: 'analyze_table', args: query, report: reportFlag, view, autoReleasedX };
}

function answerHasExactCounts(answer, table) {
  if (!answer || !table?.groups?.length) return false;
  const lines = answer.split('\n');
  const headerIdx = lines.findIndex(
    (l) => l.includes('|') && l.includes(table.groupBy) && l.includes('记录数') && (l.includes('有效数值') || l.includes('有效读数')),
  );
  if (headerIdx < 0) return false;
  // Verify each group's exact rowCount, count, missingCount, nonNumeric, zeroCount appear on its row.
  const tableLines = lines.slice(headerIdx + 2);
  for (const g of table.groups) {
    const label = groupDisplayLabel(table.groups, g.label);
    const rowLine = tableLines.find((l) => l.includes('|') && l.split('|').some((cell) => cell.trim().replace(/[*`]/g, '') === label));
    if (!rowLine) return false;
    const nums = rowLine
      .split('|')
      .map((s) => s.trim().replace(/[*`]/g, ''))
      .filter((s) => /^\d+$/.test(s))
      .map(Number);
    const expected = [recordCount(g), g.count, g.missingCount, g.nonNumeric, g.zeroCount];
    // Ensure expected sequence occurs consecutively
    let matched = false;
    for (let i = 0; i <= nums.length - expected.length; i++) {
      if (expected.every((v, k) => nums[i + k] === v)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
}

// A previous single-value X selection would collapse a new scatter or line chart.
function releasePinnedX(query, text, explicit) {
  if (explicit || /保持|仅看|只看/.test(text) || !['scatter', 'line'].includes(query.view) ||
      !query.x || !Array.isArray(query.filters)) return null;
  const pinned = query.filters.findIndex(f =>
    f.column === query.x && (f.op === 'eq' || (f.op === 'in' && Array.isArray(f.value) && f.value.length === 1)),
  );
  if (pinned < 0) return null;
  query.filters = query.filters.filter((_, i) => i !== pinned);
  if (query.groupBy === query.x) delete query.groupBy;
  return query.x;
}

function detailQuery(input, request, query) {
  const suggested = request.name === 'query_rows' ? request.args : {};
  const { sortBy, order = 'desc', limit = 15, missingOnly, missingColumn } = { ...suggested, ...input };
  const filters = input.resetScope
    ? []
    : input.filters ?? suggested.filters ?? (missingOnly ? [] : query.filters ?? []);
  return {
    filters,
    ...(sortBy ? { sortBy } : {}),
    order,
    limit,
    ...(missingOnly ? { missingOnly } : {}),
    ...(missingColumn ? { missingColumn } : {}),
  };
}

export function makeTableTurn({ file, text, state, skills, trace, mode, useModel = false }) {
  text = comparisonText(text);
  const source = file ?? exampleFile();
  const isSample = isCourseTable(file);
  const table = analysisSource(file, isSample);
  if (/(?:mvk_|sk-|Bearer\s+)[\w-]{8,}/i.test(table.columns.join(' ') + ' ' + source.filename))
    fail('请先移除表头或文件名中的密钥。');
  const base = file
    ? {}
    : {
        column: sample.value,
        groupBy: sample.group,
        view: state.view === 'comparison' ? 'bar' : state.view,
        filters:
          state.groups.length === ALL.length
            ? []
            : [{ column: sample.group, op: 'in', value: state.groups.map(String) }],
      };
  const old = state.analysis ?? base;
  if (!Array.isArray(old.filters ?? []) || old.filters?.some((f) => !f || typeof f.column !== 'string'))
    fail('上轮筛选格式无效，请重新开始。');

  let request;
  let parseHint;
  if (useModel) {
    try {
      request = parse(text, table, old, isSample);
    } catch (e) {
      parseHint = e.message;
      request = { name: 'analyze_table', args: old, advisoryOnly: true };
    }
  } else {
    request = parse(text, table, old, isSample);
  }

  const peek = preserveScope(text);
  const counting = request.name === 'analyze_table' && countOnly(text);
  const hasComparison = text.search(operator) !== -1;
  const output = {};
  let query = old;
  let changed = false;
  let problem;
  let reportProblem;
  let autoReleasedX = request.autoReleasedX || null;

  const definitions = {
    analyze_table: schema,
    audit_table: { idColumn: textField },
    lookup_rows: {
      idColumn: textField,
      ids: { type: 'array', items: { type: 'string', maxLength: 128 }, maxItems: 20 },
    },
    query_rows: queryRowsSchema,
    table_report: {},
  };

  const names = useModel ? Object.keys(definitions) : [request.name];
  const plan = [{ name: request.name, args: request.args }];

  const context = {
    dataset: isSample ? `${sample.name} 内置课程表 (${sample.file})` : source.filename,
    columns: table.columns,
    rowCount: table.rows.length,
    previous: old,
    ...(request.advisoryOnly ? { parseNote: parseHint } : { suggested: request }),
    preview: peek,
  };

  let primaryAnalyzeRecord;
  const describeOnly =
    /缺失|零值|非数值/.test(text) && !zeroFilter.test(text) && !reset.test(text) &&
    !/排除|仅限|去掉|只看|只要|保留|过滤|剔除|重新筛选/.test(text);

  const tools = names.map((name) => ({
    name,
    title: skills[name].title,
    description: skills[name].description,
    summarize: (_args, out) => summarizeTableTool(name, out),
    oncePerTurn: ['audit_table', 'lookup_rows', 'query_rows'].includes(name),
    parameters: {
      type: 'object',
      properties: definitions[name],
      required: [],
      additionalProperties: false,
    },
    async execute(input) {
      const start = performance.now();
      let result, reportRows;
      let args = input ?? {};
      if (useModel && name === 'analyze_table' && primaryAnalyzeRecord && describeOnly) {
        primaryAnalyzeRecord.skippedRepeats = (primaryAnalyzeRecord.skippedRepeats ?? 0) + 1;
        return {
          alreadyCompleted: true,
          message: '本轮主统计已完成（含 zeroCount 和 missingCount），请直接依据首次结果回答，无需重复筛选。',
        };
      }
      try {
        if (name === 'audit_table') {
          if (!useModel) args = request.args;
          else if (!args.idColumn && request.name === 'audit_table' && request.args.idColumn) {
            args = { ...args, idColumn: request.args.idColumn };
          }
          result = auditTable(table, args.idColumn);
          if (!output.table) output.table = analyzeTable(table, query);
        } else if (name === 'lookup_rows') {
          if (request.name === 'lookup_rows') args = request.args;
          else {
            const idCol =
              args.idColumn ||
              request.args?.idColumn ||
              table.columns.find((c) => /^(?:variant|id|编号|标识|样本编号|sample_id)$/i.test(c)) ||
              table.columns[0];
            const ids = Array.isArray(args.ids) && args.ids.length ? args.ids : request.args?.ids ?? [];
            args = { idColumn: idCol, ids };
          }
          result = lookupRows(source.table, args.idColumn, args.ids);
        } else if (name === 'query_rows') {
          args = useModel ? detailQuery(args, request, query) : request.args;
          result = queryRows(table, args);
          output.rowsResult = buildRowsCard(result, isSample);
          // A first filtered GB1 ranking establishes the matching population,
          // never the limited Top-K subset. Keep existing analyses untouched.
          if (
            !file && !peek && !state.analysis && !base.filters.length && !output.table &&
            result.sortBy && !result.missingOnly && result.totalMatched && result.filters.length
          ) {
            query = { ...base, filters: result.filters };
            changed = true;
          }
        } else if (name === 'table_report') {
          if (problem || (request.report && !primaryAnalyzeRecord))
            throw Error('本轮筛选尚未成功，未生成报告。请先完成分析。');
          const current = analyzeTable(table, query);
          reportRows = current.matched;
          result = { markdown: report(current, source.filename, isSample ? sample.source : null) };
          reportProblem = undefined;
        } else {
          if (!useModel) {
            args = request.args;
          } else {
            const parsed = request.name === 'analyze_table' && !request.advisoryOnly ? request.args : {};
            args = { ...parsed, ...input };
            // Never turn a count question or an empty retry into a different population.
            if (!Object.hasOwn(args, 'filters') || describeOnly || counting ||
                (hasComparison && parsed.filters?.length) ||
                ((request.report || zeroFilter.test(text)) && args.filters?.length === 0)) {
              args.filters = parsed.filters ?? query.filters ?? [];
            }
            const explicitX = parsed.x === args.x && parsed.filters?.some(f => f.column === args.x);
            autoReleasedX = releasePinnedX(args, text, explicitX) ?? autoReleasedX;
          }
          if (!args.column && (args.groupBy || (args.view && args.view !== 'table')))
            throw Error('请明确要统计的数值列。可用列为 ' + table.columns.join('、') + '。');
          // A count is defined even when no row matches or the prior chart cannot be drawn.
          result = counting
            ? { countOnly: true, matched: matchingRows(table, args.filters ?? []).length,
                rowCount: table.rows.length, filters: args.filters ?? [] }
            : analyzeTable(table, args);
          problem = undefined;
          output.table = result;
          if (!peek) {
            query = args;
            changed = true;
          }
        }
      } catch (error) {
        if (error.code === 'EMPTY_SELECTION' && name === 'analyze_table' &&
            !useModel && !peek && !request.report && args.filters?.length) {
          // A valid empty selection has a scope but no chart or descriptive statistics.
          result = { matched: 0, rowCount: table.rows.length, filters: args.filters, countOnly: true };
          query = args;
          changed = true;
        } else {
          if (name === 'table_report') reportProblem = error.message;
          else if (!useModel || name === 'analyze_table') problem = error.message;
          result = { error: error.message + ' 未改变原分析范围。' };
        }
      }
      const durationMs = Math.max(0, Math.round(performance.now() - start));
      const entry = {
        id: `${name}-${trace.length + 1}`,
        name,
        tool: name,
        skill: skills[name].name,
        title: skills[name].title,
        status: result?.error ? 'error' : 'ok',
        durationMs,
        summary: summarizeTableTool(name, result),
        args,
        output: result,
      };
      trace.push(entry);
      if (name === 'analyze_table' && !result?.error && !primaryAnalyzeRecord) {
        primaryAnalyzeRecord = entry;
      }
      if (!useModel && !problem && request.report && name === 'analyze_table') {
        const current = peek ? analyzeTable(table, query) : result;
        appendTableReport(trace, skills, current, source.filename, isSample);
      }
      if (result.rows && name === 'lookup_rows')
        return { matched: result.matched, missing: result.missing, displayedLocally: true };
      if (result.markdown) return { generated: true, query, matched: reportRows };
      if (name === 'query_rows' && !result.error) {
        return {
          totalMatched: result.totalMatched,
          rowCount: result.rowCount,
          sortBy: result.sortBy,
          order: result.order,
          missingOnly: result.missingOnly,
          rows: result.rows.slice(0, 20),
          truncated: result.truncated || result.rows.length > 20,
        };
      }
      if (name === 'analyze_table' && !result.error) {
        const { plot, groups, ...compact } = result;
        const chart = plot && {
          type: result.view,
          totalPoints: plot.totalPoints,
          bins: plot.bins?.length,
          cells: plot.cells?.length,
        };
        return {
          ...compact,
          groups: groups?.map((s) => ({ ...s, rowCount: recordCount(s), validCount: s.count })),
          chart,
          selectionChanged: changed,
        };
      }
      return result;
    },
  }));

  function stateAfter() {
    if (!changed || problem) return state;
    const next = { ...state, analysis: query };
    if (!file) {
      const filter = query.filters?.find((f) => f.column === sample.group);
      next.groups = filter?.op === 'in' ? ALL.filter((n) => filter.value.includes(String(n))) : ALL;
    }
    return next;
  }

  function finalizeAnswer(llmAnswer) {
    if (problem) return problem + ' 已保留原分析范围。';
    const lastCall = trace.at(-1);
    const t = output.table;
    if (changed && !t && lastCall?.output?.countOnly && lastCall.output.matched === 0)
      return '没有符合筛选条件的记录。当前选区为 0 行，可修改条件或重置筛选。';
    if (t?.countOnly) return asResult(t, isSample);
    const needsCounts =
      t?.column &&
      (primaryAnalyzeRecord?.skippedRepeats ||
        t.missingCount ||
        t.nonNumeric ||
        /记录数|多少行|缺失|非数值|有效数/.test(text));

    // Offline mode: deterministic structured text
    if (!useModel) {
      if (request.name === 'lookup_rows' || request.name === 'table_report' || request.name === 'query_rows') {
        return asResult(lastCall?.output ?? { error: '未返回结果。' }, isSample);
      }
      if (request.name === 'analyze_table' && needsCounts) {
        const details = t.groups?.length && t.groups.length <= 12 ? '\n\n' + groupCounts(t) : '';
        return asResult(t, isSample) + details + (request.report ? '\n\n已按确认的范围生成报告。' : '');
      }
      return trace.map((c) => asResult(c.output, isSample)).join('\n\n');
    }

    if ((request.report || request.name === 'table_report') && !trace.some(call => call.output.markdown)) {
      const stats = primaryAnalyzeRecord ? asResult(primaryAnalyzeRecord.output, isSample) + '\n\n' : '';
      return stats + '本轮未生成报告。';
    }
    const prose = (llmAnswer || '').trim();
    const lookupCall = trace.findLast((c) => c.tool === 'lookup_rows' && !c.output?.error);
    if (lookupCall) return lookupAnswer(lookupCall.output, prose);
    if (needsCounts && t.groups?.length && t.groups.length <= 12) {
      if (!prose) return asResult(t, isSample) + '\n\n' + groupCounts(t);
      if (answerHasExactCounts(prose, t)) return prose;
      return `${prose}\n\n#### 核验统计表（本地精确计数）\n\n${groupCounts(t)}`;
    }
    if (prose) return prose;
    return trace.map((c) => asResult(c.output, isSample)).join('\n\n');
  }

  function notice() {
    if (problem) return;
    const notices = [];
    if (peek) notices.push('本轮仅查看计算结果，之前的筛选和导出范围保持不变。');
    if (autoReleasedX) notices.push('已自动解除横轴 ' + autoReleasedX + ' 的单值筛选以展示完整关系。');
    return notices.join(' ') || undefined;
  }

  return {
    tools,
    plan,
    context,
    output,
    isSample,
    // A normal conversation may show default statistics for an unknown phrase.
    // That default alone is insufficient evidence for a reusable instruction.
    recognized: () =>
      request.name !== 'analyze_table' ||
      Boolean(
        request.view ||
        request.overview ||
        request.report ||
        hasComparison ||
        zeroFilter.test(text) ||
        reset.test(text) ||
        mutationGroups(text)?.value?.length ||
        resolveMentionedColumns(text, table.columns).length ||
        /统计|分组|均值|中位数|分布/.test(text),
      ),
    stateAfter,
    hasComparison,
    finalizeAnswer,
    response: () => trace.map((c) => asResult(c.output, isSample)).join('\n\n'),
    finish: () => ({
      ...(problem || counting ? {} : output),
      ...(changed && !problem ? { activeTable: output.table } : {}),
      preview: Boolean(peek),
      sourceName: source.filename,
      notice: notice(),
      error: problem ? problem + ' 已保留原分析范围。' : reportProblem,
    }),
  };
}
