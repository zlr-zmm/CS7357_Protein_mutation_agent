import type { Artifact, State, Turn } from './types';

const internalFields = new Set([
  'path',
  'localFile',
  'file',
  'selected',
  'liveSteps',
  'liveStatus',
  'streaming',
]);

export function sessionJson(session: {
  dataset?: string;
  structure?: string;
  state?: State;
  turns: Turn[];
}) {
  // Only cells of declared result columns are business data. The same names in
  // research state, attachment metadata or tool arguments are local references.
  const columnsByRow = new WeakMap<object, Set<string>>();
  function markRows(result?: Record<string, unknown>) {
    if (!Array.isArray(result?.columns) || !Array.isArray(result.rows)) return;
    const columns = new Set<string>(result.columns);
    for (const row of result.rows) {
      if (row && typeof row === 'object' && !Array.isArray(row)) columnsByRow.set(row, columns);
    }
  }
  for (const turn of session.turns) {
    markRows(turn.rowsResult);
    for (const call of turn.trace ?? []) {
      if (call.tool === 'query_rows' || call.tool === 'lookup_rows') markRows(call.output);
    }
  }
  return JSON.stringify(
    session,
    function (this: object, key, value) {
      if (!internalFields.has(key)) return value;
      if (
        (key === 'file' || key === 'selected') &&
        columnsByRow.get(this)?.has(key) &&
        (value === null || typeof value !== 'object')
      )
        return value;
      return undefined;
    },
    2,
  );
}

export function reportsForTurn(turn: Turn) {
  const reports = (turn.trace ?? []).flatMap((call, index) => {
    const markdown = call.output?.markdown;
    return (call.tool === 'make_report' || call.tool === 'table_report') &&
      call.status !== 'error' &&
      typeof markdown === 'string' &&
      markdown.trim()
      ? [{ step: index + 1, markdown }]
      : [];
  });
  return reports.map((report, i) => ({
    ...report,
    suffix: reports.length > 1 ? ' ' + (i + 1) + ' / ' + reports.length : '',
    filename:
      reports.length > 1 ? 'Protein-code-report-' + (i + 1) + '.md' : 'Protein-code-report.md',
  }));
}

export function artifactCount(item: Artifact) {
  const shown = item.rows?.length;
  if (item.type === 'chart') return (shown ?? item.count ?? 0) + ' 个点';
  if (item.count == null) return '';
  const clipped = item.type === 'table' && shown != null && shown < item.count;
  return item.count + ' 行' + (clipped ? ' · 预览前 ' + shown + ' 行' : '');
}

export function axisLabels(min: number, max: number) {
  const low = min.toPrecision(4),
    high = max.toPrecision(4);
  return min !== max && low === high ? { low: String(min), high: String(max) } : { low, high };
}
