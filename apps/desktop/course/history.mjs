import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';

import {
  windows,
  privateDirectory,
  privateWrite,
  checkLocalFile,
} from './runtime/private-storage.mjs';

export class HistoryIssue extends Error {}

const maxWorkspace = 192 * 1024 ** 2;
const compress = promisify(gzip);
const expand = promisify(gunzip);
const limit = 8 * 1024 ** 2;
const kind = 'protein-code.chat/1';
const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const credential =
  /\b(?:mvk_|sk-|Bearer\s+)[\w-]{8,}|-----BEGIN [\w ]{0,60}PRIVATE KEY|\b(?:api[_-]?key|access[_-]?token|password|secret)\s*[=:]\s*\S+/i;
const sensitiveKey =
  /^(?:authorization|apiKey|accessToken|refreshToken|token|password|secret|privateKey|cookie)$/i;
const omit =
  /^(?:localFile|file|fileName|filePath|fileId|fileKey|fileContent|fileText|selected|path|attachment|attachments|attachmentKey|key|bytes|raw|rawText|content|excerpt|structure|rows|constructor|prototype)$/i;
const localPath =
  /file:\/\/|\/api\/files\/|(?:^|[^\w.-])(?:~\/|\/(?:Users|home|Volumes|private|tmp|var|mnt|share)\/|[a-z]:[\\/])/i;
const localPathGlobal =
  /(?:file:\/\/[^\s"'`<>]+|\/api\/files\/[a-f0-9-]+|(?:~\/|\/(?:Users|home|Volumes|private|tmp|var|mnt|share)\/|[a-zA-Z]:[\\/])[^\s"'`<>，。；！？）)]*)/gi;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireValid(condition, message = '对话记录格式无效。') {
  if (!condition) throw new HistoryIssue(message);
}

function checkedStringify(value, filter) {
  try {
    const text = JSON.stringify(value, filter);
    requireValid(Buffer.byteLength(text) <= limit, '对话记录不能超过 8 MiB。');
    return text;
  } catch (error) {
    if (error instanceof HistoryIssue) throw error;
    throw new HistoryIssue('对话记录格式无效。');
  }
}

export function screenCredentials(key, value) {
  requireValid(
    !(sensitiveKey.test(key.replace(/[_-]/g, '')) && value) &&
      !(typeof value === 'string' && credential.test(value)),
    '对话中可能含有凭据，请移除后再保存。'
  );
  return value;
}

function makeFieldCleaner(sanitizePaths, keepPublicRows = false) {
  return function cleanField(key, value) {
    screenCredentials(key, value);
    if (key === 'artifacts' || key === 'notebook') return undefined;
    if (key === '__proto__') return undefined;
    if (key === 'rows' && keepPublicRows && Array.isArray(value) && value.every((r) => object(r))) {
      return value;
    }
    if (omit.test(key.replace(/[_-]/g, ''))) return undefined;
    if (typeof value === 'string' && localPath.test(value)) {
      if (sanitizePaths) return value.replace(localPathGlobal, '[local-path]');
      throw new HistoryIssue('请先移除本地文件路径或临时附件链接。');
    }
    return value;
  };
}

// A workflow can both look up individual rows and generate a summary. Keep an
// audit trail for the latter without persisting row values or tool arguments.
export function reportTrace(trace) {
  const markdown = (entry) =>
    ['table_report', 'make_report'].includes(entry.tool) &&
    entry.status !== 'error' &&
    typeof entry.output?.markdown === 'string'
      ? entry.output.markdown
      : undefined;
  if (!trace.some((entry) => markdown(entry))) return [];
  return trace.map((entry) => {
    const report = markdown(entry);
    return {
      tool: entry.tool,
      title: report ? '生成统计报告' : entry.tool,
      status: entry.status === 'error' ? 'error' : 'ok',
      args: {},
      ...(report ? { output: { markdown: report } } : { summary: '未保存调用明细' }),
    };
  });
}

function cleanSnapshot(input, { sanitizePaths = false } = {}) {
  requireValid(object(input) && object(input.state) && typeof (input.name ?? input.title) === 'string');
  const name = (input.name ?? input.title).trim();
  requireValid(name.length && name.length <= 1000, '请提供 1 至 1000 字的对话标题。');
  requireValid(
    Array.isArray(input.turns) && (input.turns.length || input.hasWorkspace === true),
    '没有可保存的对话。'
  );
  const { summary, table } = input;
  const requiresAttachment = Boolean(
    input.requiresAttachment ||
      input.attachment ||
      input.state.research?.file ||
      input.turns.some(
        (turn) =>
          turn?.localFile ||
          turn?.attachment ||
          turn?.state?.research?.file ||
          turn?.before?.research?.file ||
          (Array.isArray(turn?.trace) && turn.trace.some((entry) => entry?.tool === 'read_file'))
      )
  );
  const turns = input.turns.map((turn) => {
    requireValid(
      object(turn) &&
        typeof turn.text === 'string' &&
        (turn.answer === undefined || typeof turn.answer === 'string') &&
        (turn.trace === undefined || Array.isArray(turn.trace))
    );
    const trace = turn.trace ?? [];
    requireValid(trace.every((entry) => object(entry) && typeof entry.tool === 'string'));
    if (
      requiresAttachment &&
      trace.some(
        (entry) => entry.tool === 'read_file' || entry.tool === 'lookup_rows' || entry.tool === 'run_python'
      )
    ) {
      const safe = reportTrace(trace);
      return {
        ...turn,
        offline: true,
        answer: safe.length
          ? '已保留统计报告，附件查询明细未写入对话记录。'
          : '本轮包含附件原文，未保存原始内容。请重新添加附件后查询。',
        rowsResult: undefined,
        trace: safe,
      };
    }
    return requiresAttachment ? { ...turn, offline: true } : turn;
  });
  const state = { ...input.state };
  if (requiresAttachment) {
    delete state.analysis;
    if (state.research?.file) delete state.research;
  }
  const cleanField = makeFieldCleaner(sanitizePaths, !requiresAttachment);
  return JSON.parse(checkedStringify({ name, turns, state, summary, table, requiresAttachment }, cleanField));
}

function metadata({ id, name, time }) {
  return { id, name, time };
}

function richMetadata(entry) {
  const turns = Array.isArray(entry.turns) ? entry.turns : [];
  const lastTurn = turns.at(-1);
  const dataset =
    entry.dataset ||
    turns.findLast((t) => typeof t?.sourceName === 'string' && t.sourceName)?.sourceName ||
    (turns.some((t) =>
      t?.trace?.some((c) =>
        ['summarize_data', 'audit_data', 'show_reference', 'make_report'].includes(c.tool)
      )
    )
      ? 'GB1 内置'
      : undefined);
  const model = lastTurn?.mode || turns.findLast((t) => t?.mode)?.mode;
  return {
    id: entry.id,
    name: entry.name,
    title: entry.name,
    time: entry.time,
    updatedAt: entry.time,
    messageCount: turns.length,
    ...(entry.hasWorkspace ? { hasWorkspace: true } : {}),
    ...(dataset ? { dataset } : {}),
    ...(model ? { model } : {}),
  };
}

export function createHistory(directory) {
  requireValid(typeof directory === 'string' && directory.trim(), '未配置本地对话目录。');
  const root = resolve(directory);
  const filename = (id) => join(root, id + '.json');

  const dataPath = (id, token) => {
    requireValid(validId.test(id) && validId.test(token));
    return join(root, id + '.' + token + '.workspace');
  };
  async function openPrivate(path, maxBytes) {
    if (windows) requireValid((await lstat(path)).isFile());
    const handle = await open(
      path,
      windows ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      requireValid(info.isFile() && info.nlink === 1 && info.size <= maxBytes);
      if (windows) checkLocalFile(path, info);
      else
        requireValid(
          (info.mode & 0o077) === 0 && (!process.getuid || info.uid === process.getuid()),
        );
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  async function readData(id, token) {
    const handle = await openPrivate(dataPath(id, token), maxWorkspace);
    try {
      const bytes = await expand(await handle.readFile(), { maxOutputLength: maxWorkspace });
      return JSON.parse(bytes.toString('utf8'), screenCredentials);
    } finally {
      await handle.close();
    }
  }

  async function ready(create) {
    if (create) privateDirectory(root);
    requireValid((await lstat(root)).isDirectory(), '本地对话目录不可用。');
  }

  async function read(id) {
    const handle = await openPrivate(filename(id), limit);
    try {
      const entry = JSON.parse(await handle.readFile('utf8'));
      requireValid(
        entry.kind === kind && entry.id === id && new Date(entry.time).toISOString() === entry.time
      );
      const snapshot = cleanSnapshot(entry);
      return { metadata: metadata(entry), rich: richMetadata(entry), snapshot, entry };
    } finally {
      await handle.close();
    }
  }

  async function atomicWrite(id, text, { overwrite = false } = {}) {
    await ready(true);
    if (!overwrite) {
      await privateWrite(filename(id), text);
      return;
    }
    const tmp = join(root, `.${id}.${randomUUID()}.tmp`);
    await privateWrite(tmp, text);
    await rename(tmp, filename(id));
  }

  return {
    async save(snapshot) {
      checkedStringify(snapshot, screenCredentials);
      const id = randomUUID();
      const time = new Date().toISOString();
      const entry = { kind, id, time, ...cleanSnapshot(snapshot) };
      const text = checkedStringify(entry);
      try {
        await atomicWrite(id, text, { overwrite: false });
        return metadata(entry);
      } catch {
        throw new HistoryIssue('无法保存本地对话，请检查存储空间和目录权限。');
      }
    },
    async saveOrUpdate(snapshot, { sanitizePaths = true, archive } = {}) {
      requireValid(object(snapshot));
      checkedStringify(snapshot, screenCredentials);
      const requestedId = typeof snapshot.id === 'string' && snapshot.id.trim() ? snapshot.id.trim() : null;
      let existing = false,
        oldToken;
      if (requestedId) {
        requireValid(validId.test(requestedId), '对话编号无效。');
        try {
          await ready(false);
          oldToken = (await read(requestedId)).entry.tokenId;
          existing = true;
        } catch {
          existing = false;
        }
      }
      const id = existing ? requestedId : randomUUID();
      const time = new Date().toISOString();
      const cleaned = cleanSnapshot({ ...snapshot, hasWorkspace: Boolean(archive) }, { sanitizePaths });
      const entry = { kind, id, time, ...cleaned };
      if (archive) {
        entry.hasWorkspace = true;
        entry.tokenId = randomUUID();
      }
      const text = checkedStringify(entry);
      try {
        if (archive) {
          await ready(true);
          const bytes = Buffer.from(JSON.stringify(archive, screenCredentials));
          requireValid(bytes.length <= maxWorkspace, '工作区超过 192 MiB，请拆分会话。');
          await privateWrite(dataPath(id, entry.tokenId), await compress(bytes));
        }
        await atomicWrite(id, text, { overwrite: existing });
        if (oldToken) await unlink(dataPath(id, oldToken)).catch(() => {});
        return richMetadata(entry);
      } catch (err) {
        if (entry.tokenId) await unlink(dataPath(id, entry.tokenId)).catch(() => {});
        if (err instanceof HistoryIssue) throw err;
        throw new HistoryIssue('无法保存本地对话，请检查存储空间和目录权限。');
      }
    },
    async list() {
      try {
        await ready(false);
        const items = [];
        for (const file of await readdir(root, { withFileTypes: true })) {
          if (!file.isFile() || !file.name.endsWith('.json')) continue;
          const id = file.name.slice(0, -5);
          if (!validId.test(id)) continue;
          try {
            items.push((await read(id)).metadata);
          } catch {
            // Ignore unrelated or incomplete snapshots without hiding intact conversations.
          }
        }
        return items.sort((a, b) => b.time.localeCompare(a.time));
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw new HistoryIssue('无法读取本地对话目录。');
      }
    },
    async listRich() {
      try {
        await ready(false);
        const items = [];
        for (const file of await readdir(root, { withFileTypes: true })) {
          if (!file.isFile() || !file.name.endsWith('.json')) continue;
          const id = file.name.slice(0, -5);
          if (!validId.test(id)) continue;
          try {
            items.push((await read(id)).rich);
          } catch {
            // Ignore unrelated or incomplete snapshots.
          }
        }
        return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw new HistoryIssue('无法读取本地对话目录。');
      }
    },
    async load(id, restore) {
      requireValid(typeof id === 'string' && validId.test(id), '对话编号无效。');
      try {
        await ready(false);
        const { entry, snapshot } = await read(id);
        if (restore && entry.hasWorkspace) return await restore(snapshot, await readData(id, entry.tokenId));
        return snapshot;
      } catch {
        throw new HistoryIssue('无法打开本地对话，记录可能已移动或损坏。');
      }
    },
    async rename(id, rawTitle) {
      requireValid(typeof id === 'string' && validId.test(id), '对话编号无效。');
      requireValid(
        typeof rawTitle === 'string' && rawTitle.trim().length > 0 && rawTitle.trim().length <= 1000,
        '请提供 1 至 1000 字的对话标题。'
      );
      const title = rawTitle.trim();
      screenCredentials('name', title);
      requireValid(!localPath.test(title), '标题中请勿包含本地文件路径。');
      await ready(false);
      const { entry } = await read(id);
      const updated = { ...entry, name: title, time: new Date().toISOString() };
      const text = checkedStringify(updated);
      try {
        await atomicWrite(id, text, { overwrite: true });
        return richMetadata(updated);
      } catch {
        throw new HistoryIssue('无法重命名本地对话。');
      }
    },
    async remove(id) {
      requireValid(typeof id === 'string' && validId.test(id), '对话编号无效。');
      await ready(false);
      const target = filename(id);
      let info;
      try {
        info = await lstat(target);
      } catch {
        throw new HistoryIssue('未找到该本地对话。');
      }
      requireValid(info.isFile() && !info.isSymbolicLink(), '无法删除非普通文件记录。');
      const { entry } = await read(id);
      if (entry.tokenId) await unlink(dataPath(id, entry.tokenId));
      await unlink(target);
      return { ok: true, id };
    },
  };
}
