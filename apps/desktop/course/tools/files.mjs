import { randomUUID } from 'node:crypto';
import { requireValue, ToolIssue } from './web.mjs';
import { indexCoordinates } from './proteins.mjs';

export const fileLimit = 24 * 1024 * 1024;
const tableLimit = 4 * 1024 * 1024;

function decodeTextBytes(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le', { fatal: true }).decode(bytes), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be', { fatal: true }).decode(bytes), encoding: 'utf-16be' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    try {
      return { text: new TextDecoder('gb18030', { fatal: true }).decode(bytes), encoding: 'gb18030' };
    } catch {
      throw new ToolIssue('文件无法按 UTF-8、UTF-16 或 GB18030/GBK 解码，请确认不是二进制文件。');
    }
  }
}

export function parseFastaSummary(text) {
  const records = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('>')) {
      if (current) records.push(current);
      const header = line.slice(1).trim();
      const id = header.split(/\s+/)[0] || `seq_${records.length + 1}`;
      current = { id, header: header.slice(0, 160), length: 0 };
    } else if (current) {
      current.length += line.replace(/\s+/g, '').length;
    }
  }
  if (current) records.push(current);
  if (!records.length) return null;
  return {
    count: records.length,
    totalLength: records.reduce((sum, r) => sum + r.length, 0),
    entries: records.slice(0, 20),
    truncated: records.length > 20,
  };
}

export function createFiles() {
  const files = new Map();
  let used = 0;
  return {
    get(key) {
      const item = files.get(key);
      if (!item) throw new ToolIssue('该附件已失效，请重新选择或下载。');
      files.delete(key);
      files.set(key, item);
      return item;
    },
    async put(filename, bytes, meta) {
      requireValue(
        typeof filename === 'string' &&
          /^[^/\\\u0000-\u001f]{1,180}\.(pdb|cif|mmcif|csv|tsv|md|txt|json|fasta|fa)$/i.test(filename),
        '请选择 PDB、mmCIF、CSV、TSV、FASTA、Markdown、JSON 或纯文本文件。',
      );
      requireValue(bytes.length && bytes.length <= fileLimit, '附件为空或大于 24 MiB。');
      const format = filename
        .split('.')
        .pop()
        .toLowerCase()
        .replace('mmcif', 'cif')
        .replace(/^fa$/, 'fasta');
      const structure = ['cif', 'pdb'].includes(format);
      requireValue(structure || bytes.length <= tableLimit, '表格和文档上限为 4 MiB。');
      const { text, encoding } = decodeTextBytes(bytes);
      requireValue(!text.includes('\0'), '暂不支持二进制文件。');
      const item = {
        key: randomUUID(),
        filename,
        format,
        encoding,
        bytes,
        meta: meta ?? { id: filename, source: '本地文件' },
      };
      if (structure) item.chains = await indexCoordinates(text, format);
      else if (format === 'csv' || format === 'tsv')
        item.table = parseTable(text, format === 'tsv' ? '\t' : ',');
      else {
        item.text = text;
        if (format === 'fasta') item.fasta = parseFastaSummary(text);
      }
      while (files.size >= 24 || used + bytes.length > 80 * 1024 ** 2) {
        const oldest = files.keys().next().value;
        used -= files.get(oldest).bytes.length;
        files.delete(oldest);
      }
      files.set(item.key, item);
      used += bytes.length;
      return item;
    },
  };
}

export function parseTable(text, delimiter) {
  const cleaned = text.replace(/^\uFEFF/, '');
  // Skip metadata, but a leading field such as #ID is a valid column name.
  const hasDelimiter = cleaned.includes(delimiter);
  let start = 0;
  for (const [line] of cleaned.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const content = line.trimStart();
    const comment =
      content.startsWith('#') &&
      (/^#(?:[ #]|[^\s,=]+=)/.test(content) || (hasDelimiter && !content.includes(delimiter)));
    if (content && !comment) break;
    start += line.length;
  }
  const source = cleaned.slice(start);
  const rows = [];
  let columns,
    row = [],
    value = '',
    quoted = false,
    closed = false;
  for (let i = 0; i <= source.length; i++) {
    const c = source[i] ?? '\n';
    if (quoted) {
      if (c !== '"') value += c;
      else if (source[i + 1] === '"') {
        value += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === '"' && !value && !closed) {
      quoted = true;
    } else if (c === delimiter || c === '\n' || c === '\r') {
      // Spaces inside quotes are data, including for exact text joins.
      const explicitField = closed;
      row.push(explicitField ? value : value.trim());
      value = '';
      closed = false;
      requireValue(row.length <= 128, '表格最多支持 128 列。');
      if (c === delimiter) continue;
      if (c === '\r' && source[i + 1] === '\n') i++;
      if (row.length > 1 || row[0] !== '' || explicitField) {
        if (!columns) {
          columns = row;
          requireValue(
            columns.every((x) => x.trim() && x.length <= 100) &&
              new Set(columns).size === columns.length,
            '表头需非空、不重复，每个列名最多 100 字。',
          );
        } else {
          requireValue(
            row.length === columns.length,
            '第 ' + (rows.length + 2) + ' 行列数与表头不一致。',
          );
          rows.push(row);
          requireValue(
            rows.length <= 100000 && rows.length * columns.length <= 500000,
            '表格超过 10 万行或 50 万个单元格。',
          );
        }
      }
      row = [];
    } else {
      requireValue(c !== '"' && (!closed || /\s/.test(c)), 'CSV 引号格式不完整。');
      if (!closed) value += c;
    }
  }
  requireValue(!quoted && rows.length, '表格缺少数据或引号未闭合。');
  return { columns, rows };
}

import { analyzeTable } from '../analysis.mjs';
export function analyze(item, query) {
  requireValue(item?.table, '请先附加 CSV 或 TSV 表格。');
  try { return analyzeTable(item.table, query); }
  catch (e) { throw new ToolIssue(e.message); }
}
export function documentExcerpt(item, offset = 0) {
  requireValue(
    item?.text && offset < item.text.length,
    '请附加文本、Markdown 或 JSON 文件并检查起始位置。',
  );
  const text = item.text.slice(offset, offset + 4000);
  requireValue(
    !/(?:mvk_|sk-|Bearer\s+)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY/i.test(text),
    '文档中可能有密钥，已停止读取。',
  );
  return { text, offset, truncated: item.text.length > offset + text.length };
}
