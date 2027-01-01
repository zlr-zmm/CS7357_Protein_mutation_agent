import { queryRows } from '../analysis.mjs';
import { HistoryIssue, screenCredentials } from '../history.mjs';
import { analysisSource, buildRowsCard, isCourseTable } from '../tables.mjs';

function requireItem(item) {
  if (!item) throw new HistoryIssue('工作区数据已失效，未覆盖本地副本。请从历史记录重新打开。');
  return item;
}

// Persist only local data and computed outputs. Never replay code during restore.
export function archiveChat(input, files, ws) {
  const keys = input.workspaceKeys;
  if (!Array.isArray(keys) || keys.length > 8 || new Set(keys).size !== keys.length)
    throw new HistoryIssue('附件列表无效。');
  const sources = keys.map((key) => {
    const file = files.get(key);
    if (!file.table) throw new HistoryIssue('仅支持保存 CSV 和 TSV 数据表。');
    screenCredentials('source', new TextDecoder(file.encoding).decode(file.bytes));
    return { filename: file.filename, data: file.bytes.toString('base64') };
  });
  const notebook = input.state.notebook ? requireItem(ws?.get(input.state.notebook)) : undefined;
  if (notebook && notebook.scopeKey !== (keys.join(':') || 'sample'))
    throw new HistoryIssue('数据表与分析范围不匹配。');
  const sourceKey = keys.join(':') || undefined;
  const turns = input.turns.map((turn) => ({
    // Never undo the history redaction for a mixed lookup/report turn.
    answer:
      turn.trace?.some((c) => c.tool === 'run_python') &&
      !turn.trace.some((c) => c.tool === 'read_file' || c.tool === 'lookup_rows')
        ? turn.answer
        : undefined,
    trace: turn.trace?.some((c) => c.tool === 'read_file' || c.tool === 'lookup_rows')
      ? []
      : turn.trace?.filter((c) => c.tool === 'run_python'),
    local: !!keys.length && turn.localFile === keys[0],
    joint: keys.length > 1 && turn.localFile === sourceKey,
    detached: !!turn.localFile && turn.localFile !== sourceKey && turn.localFile !== keys[0],
    // Rebuild from the archived input. Do not put a second copy of detail rows
    // into the chat log, and never restore raw lookup/file-read results.
    detail:
      turn.rowsResult &&
      keys.length <= 1 &&
      turn.localFile === sourceKey &&
      !turn.trace?.some((c) => ['read_file', 'lookup_rows', 'run_python'].includes(c.tool))
        ? turn.trace?.findLast((c) => c.tool === 'query_rows' && c.status === 'ok')?.args
        : undefined,
    table: turn.table,
    results: turn.artifacts?.map((meta) => {
      const item = requireItem(ws?.get(meta.id));
      return { meta, mime: item.mime, data: requireItem(item.bytes).toString('base64') };
    }),
  }));
  return { sources, notebook, turns, scope: input.scope, table: input.table, analysis: input.state.analysis };
}

export async function restoreChat(chat, archive, files, ws) {
  const attachments = [];
  for (const source of archive.sources) {
    const { key, filename, format, bytes, table } = await files.put(
      source.filename,
      Buffer.from(source.data, 'base64')
    );
    attachments.push({
      key,
      filename,
      format,
      size: bytes.length,
      ...(table ? { rowCount: table.rows.length } : {}),
    });
  }
  const attachment = attachments[0];
  if (archive.notebook) {
    const scopeKey = attachments.map((a) => a.key).join(':') || 'sample';
    chat.state.notebook = requireItem(ws).save({ ...archive.notebook, scopeKey });
  }
  if (archive.analysis) {
    chat.state.analysis = archive.analysis;
    if (attachment) chat.state.research = { file: attachment.key };
  }
  for (const [i, t] of chat.turns.entries()) {
    const saved = archive.turns[i];
    if (saved.joint) t.localFile = attachments.map((a) => a.key).join(':');
    else if (saved.local) t.localFile = attachment?.key;
    else if (saved.detached) t.localFile = 'detached';
    if (!t.trace?.some((c) => c.tool === 'lookup_rows' || c.tool === 'read_file')) {
      if (saved.answer !== undefined) t.answer = saved.answer;
      if (saved.trace?.length) t.trace = saved.trace;
    }
    if (saved.table) t.table = saved.table;
    if (
      saved.detail &&
      t.trace?.some((c) => c.tool === 'query_rows') &&
      !t.trace.some((c) => ['read_file', 'lookup_rows', 'run_python'].includes(c.tool))
    ) {
      try {
        const file = attachment ? files.get(attachment.key) : undefined;
        const sample = isCourseTable(file);
        const result = queryRows(analysisSource(file, sample), saved.detail);
        t.rowsResult = buildRowsCard(result, sample);
      } catch {
        t.rowsResult = undefined;
        t.answer = '无法从已保存的表格恢复明细，请重新查询。';
      }
    }
    if (saved.results?.length)
      t.artifacts = saved.results.map(({ meta, mime, data }) => ({
        ...meta,
        id: requireItem(ws).save({ mime, bytes: Buffer.from(data, 'base64') }),
      }));
  }
  return {
    ...chat,
    attachments,
    attachment,
    scope: archive.scope,
    table: archive.table,
    requiresAttachment: false,
  };
}
