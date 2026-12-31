import { HistoryIssue, screenCredentials } from '../history.mjs';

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
  const turns = input.turns.map((turn) => ({
    answer: turn.trace?.some((c) => c.tool === 'run_python') ? turn.answer : undefined,
    trace: turn.trace?.filter((c) => c.tool === 'run_python'),
    local: !!keys.length && turn.localFile === keys[0],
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
    const { key, filename, format, bytes } = await files.put(
      source.filename,
      Buffer.from(source.data, 'base64')
    );
    attachments.push({ key, filename, format, size: bytes.length });
  }
  const attachment = attachments[0];
  if (archive.notebook) {
    const scopeKey = attachments.map((a) => a.key).join(':') || 'sample';
    chat.state.notebook = requireItem(ws).save({ ...archive.notebook, scopeKey });
  }
  if (archive.analysis) chat.state.analysis = archive.analysis;
  for (const [i, t] of chat.turns.entries()) {
    const saved = archive.turns[i];
    if (saved.local) t.localFile = attachment?.key;
    if (saved.answer !== undefined) t.answer = saved.answer;
    if (saved.trace?.length) t.trace = saved.trace;
    if (saved.table) t.table = saved.table;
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
