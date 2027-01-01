import type { ScopeAction, State, Turn } from './types';

function analyzed(turn: Turn | undefined): turn is Turn {
  if (!turn?.offline || turn.localFile || turn.preview || turn.error || turn.partial || turn.aborted) {
    return false;
  }
  const call = turn.trace?.[0];
  return turn.trace?.length === 1 && call?.skill === 'table-analysis' && call.status === 'ok';
}

// Learn one action from the change in filters, never from a cached answer or row count.
export function inferCorrection(previous?: Turn, current?: Turn) {
  if (!analyzed(previous) || !analyzed(current) || previous.text.length > 120) return;
  const filters = previous.state?.analysis?.filters;
  const remaining = current.state?.analysis?.filters;
  if (!filters || !remaining || filters.length !== remaining.length + 1) return;
  const scope = JSON.stringify(filters);
  if (scope !== JSON.stringify(previous.before?.analysis?.filters)) return;
  if (scope !== JSON.stringify(current.before?.analysis?.filters)) return;
  const after = JSON.stringify(remaining);
  const index = filters.findIndex((_, i) => JSON.stringify(filters.toSpliced(i, 1)) === after);
  const label = previous.scope?.filters[index]?.label;
  if (label) return { text: previous.text, scope, index, label };
}

function bigrams(text: string) {
  const s = text.replace(/[\s\p{P}]/gu, '').replaceAll('0', '零');
  return new Set(Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
}

export function recallCorrection(
  memory: ReturnType<typeof inferCorrection>,
  state: State,
  text: string,
) {
  if (!memory || state.research?.file || memory.scope !== JSON.stringify(state.analysis?.filters))
    return;
  if (
    !text.trim() ||
    text.length > 120 ||
    /别|不要|不应|暂不|不想|不用|不需要|不必|无需|不再|不许|不恢复|不把|禁止|多少|几条|[？?]/.test(
      text.replace(/\s+/g, ''),
    )
  )
    return;
  const a = bigrams(memory.text);
  const b = bigrams(text);
  const common = [...a].filter((pair) => b.has(pair)).length;
  if (common && (2 * common) / (a.size + b.size) >= 0.6) return memory;
}

export function correctionAction(index: number, text: string): ScopeAction {
  const prompt = text.replace(/\s+/g, '');
  const report =
    /(?:生成|导出|保存|输出|下载|写|整理).{0,12}(?:报告|摘要|小结|report)/i.test(prompt) &&
    !/(?:不需要|不用|无需|不必|不要|别|不)(?:再)?(?:生成|导出|保存|输出|下载|写|整理)/.test(prompt);
  return { type: 'removeFilter', index, ...(report ? { report } : {}) };
}

// A filter's old index may now point at a different condition, even on the same table.
export function replayScopeAction(turn: Turn, state: State): ScopeAction | undefined {
  const action = turn.scopeAction;
  if (!action || action.type === 'reset') return action;
  const original = turn.before?.analysis?.filters?.[action.index];
  if (!original) return;
  const index = state.analysis?.filters?.findIndex(
    (f) =>
      f.column === original.column &&
      f.op === original.op &&
      JSON.stringify(f.value) === JSON.stringify(original.value),
  );
  if (index != null && index >= 0) return { ...action, index };
}
