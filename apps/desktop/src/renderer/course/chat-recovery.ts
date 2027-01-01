import type { Attachment, Chat } from './types';

// A valid CSV has no coordinate download (404). Missing cache keys are ToolIssue (400).
// Probe only during recovery, without reading the file into the renderer.
export async function expiredFiles(files: Attachment[], request = fetch) {
  const expired: string[] = [];
  for (const file of files) {
    const response = await request('/api/files/' + encodeURIComponent(file.key), {
      cache: 'no-store',
    });
    await response.body?.cancel();
    if (response.status === 400) expired.push(file.filename);
    else if (!response.ok && response.status !== 404)
      throw new Error('暂时无法核对附件，请稍后重试。');
  }
  return expired;
}

// Replace expired slots in order. The first table defines the default analysis scope.
export function attachmentOrder(existing: Attachment[], incoming: string[], expired: string[]) {
  const names = existing.map((f) => f.filename);
  if (
    new Set(incoming).size !== incoming.length ||
    incoming.some((n) => names.includes(n) && !expired.includes(n))
  )
    throw new Error('最多添加 8 张表，请使用不同文件名。');
  const missing = expired.filter((n) => !incoming.includes(n));
  if (missing.length)
    throw new Error('请一并重新添加已失效的附件或先移除它们。' + missing.join('、'));
  const order = [...names, ...incoming.filter((n) => !names.includes(n))];
  if (order.length > 8) throw new Error('最多添加 8 张表，请使用不同文件名。');
  return order;
}

export function restoreWorkspace(loaded: Chat, savedId: string, draft = ''): Chat {
  const chat = { ...loaded, savedId, draft, dirty: false };
  if (loaded.requiresAttachment) {
    chat.table = undefined;
    chat.summary = undefined;
    chat.scope = undefined;
  }
  return chat;
}

export function reconcileLearning(
  chat: Chat,
  rules: { id: string; version: number; automatic?: boolean }[],
) {
  for (const turn of chat.turns) {
    const entry = turn.learned;
    if (
      entry &&
      !rules.some((r) => r.automatic && r.id === entry.id && r.version === entry.version)
    )
      delete turn.learned;
  }
}
