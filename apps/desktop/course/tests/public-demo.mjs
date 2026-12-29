// Explicitly opt in with "node tests/public-demo.mjs". Only fixed public queries leave the app.
import assert from 'node:assert/strict';

import manifest from '../package.json' with { type: 'json' };
import { startServer } from '../server.mjs';

const { origin, close } = await startServer({ cli: null, providerStore: { get: () => null } });
const startedAt = new Date().toISOString();
const checks = [];

// Continue after an upstream outage so that independent demonstrations are still checked.
async function check(text, tool, verify, previous) {
  const row = { text, tool, ok: false };
  checks.push(row);
  if (previous === null) {
    row.skipped = '上一轮失败，未取得上下文。';
    return null;
  }
  const start = performance.now();
  try {
    const response = await fetch(origin + '/api/ask', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ choice: 'web', useModel: false, text, state: previous?.state }),
      signal: AbortSignal.timeout(75_000),
    });
    const data = await response.json();
    assert.ok(response.status === 200, data.error || 'HTTP ' + response.status);
    assert.equal(data.mode, '联网工具', '运行模式不符。');
    assert.deepEqual(data.trace.map((call) => call.tool), [tool], '工具调用不符。');
    const call = data.trace[0];
    assert.ok(call.status === 'ok', call.output.error || '工具执行未成功。');
    row.skill = call.skill;
    row.result = await verify(call.output, data);
    row.ok = true;
    return data;
  } catch (error) {
    // Never serialize raw sequences, coordinate files, page text or local paths.
    row.error = error instanceof assert.AssertionError ? error.message.split('\n')[0] : error.name;
    return null;
  } finally {
    row.elapsedMs = Math.round(performance.now() - start);
  }
}

async function coordinates(info, { structure }) {
  assert.ok(/^\/api\/files\/[a-f0-9-]{36}$/.test(structure?.path), '坐标句柄无效。');
  const file = await fetch(origin + structure.path, { signal: AbortSignal.timeout(10_000) });
  assert.equal(file.status, 200, '本地坐标读取失败。');
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.ok(/^\s*data_/i.test(bytes.toString('utf8', 0, 80)), '坐标不是 mmCIF。');
  assert.ok(info.indexedPositions > 0 && info.chainCount > 0, '找不到有效的链与残基。');
  return { id: info.id, source: info.source, chains: info.chainCount, bytes: bytes.length };
}

function searchResults({ provider, results }) {
  assert.ok(results.some((r) => r.title && r.url?.startsWith('https://')), '未返回可追溯的结果。');
  return { provider, count: results.length };
}

try {
  const entry = await check('介绍一下 P04040', 'lookup_protein', (o) => {
    assert.ok(o.accession === 'P04040' && o.length === 527 && o.entries.length, 'UniProt 条目不符。');
    return { accession: o.accession, length: o.length, firstPdb: o.entries[0].id };
  });
  const sequence = await check('P04040 的序列是什么', 'lookup_protein', (o, data) => {
    assert.ok(o.accession === 'P04040' && o.hasSequence, '参考序列缺失。');
    assert.ok(data.referenceSequence?.length === 527 && o.length === 527, '参考序列长度不符。');
    return { accession: o.accession, length: o.length };
  }, entry ?? undefined);
  const experimental = await check('下载结构', 'open_structure', (o, data) => {
    assert.ok(o.accession === 'P04040' && o.source === 'RCSB PDB', '实验结构来源不符。');
    if (entry) assert.equal(o.id, entry.trace[0].output.entries[0].id, '结构选择与 UniProt 排序不符。');
    return coordinates(o, data);
  }, sequence ?? entry);
  const marked = await check('只看 B 链，高亮 60 位', 'open_structure', (o, data) => {
    assert.equal(data.structure.path, experimental.structure.path, '未沿用上一轮的坐标。');
    assert.deepEqual([o.chain, o.sites], ['B', [60]], '选中链或位点不符。');
    return { id: o.id, chain: o.chain, sites: o.sites };
  }, experimental);
  await check('换成 AlphaFold 预测模型', 'open_structure', (o, data) => {
    assert.ok(o.predicted && o.source === 'AlphaFold DB' && o.accession === 'P04040', '模型来源不符。');
    return coordinates(o, data);
  }, marked ?? experimental ?? sequence ?? entry);
  await check('打开 1DGF', 'open_structure', (o, data) => {
    assert.ok(o.id === '1DGF' && o.source === 'RCSB PDB', 'PDB 编号或来源不符。');
    return coordinates(o, data);
  });
  await check('查询蛋白 human catalase', 'lookup_protein', (o) => {
    assert.ok(o.source === 'UniProt' && o.results.some((r) => r.accession), '未返回 UniProt 登录号。');
    return { source: o.source, count: o.results.length };
  });
  await check('查文献 human catalase', 'search_papers', (o) => {
    assert.equal(o.provider, 'Europe PMC', '文献来源不符。');
    return searchResults(o);
  });
  await check('搜索 catalase', 'web_search', (o) => {
    assert.ok(o.results.some((r) => /catalase/i.test(r.title)), '未命中 catalase。');
    return searchResults(o);
  });
  await check('读取 https://www.rcsb.org/structure/1DGF', 'fetch_url', (o) => {
    assert.equal(o.url, 'https://www.rcsb.org/structure/1DGF', '网页来源不符。');
    assert.ok(/catalase/i.test(o.text), '网页正文未命中 catalase。');
    return { length: o.text.length, truncated: o.truncated };
  });
  await check('开放平台有哪些工具？', 'matvenus_tools', (o) => {
    assert.ok(o.via === 'public_api' && o.total > 0 && o.matched === o.total, '匿名目录不完整。');
    assert.equal(new Set(o.tools.map((t) => t.id)).size, o.total, '目录条目重复或缺失。');
    return { via: o.via, total: o.total };
  });
  await check('开放平台上 Foldseek 怎么计费？', 'matvenus_tools', (o) => {
    const tool = o.tools.find((item) => /foldseek/i.test(item.id));
    assert.ok(o.via === 'public_api' && tool?.price?.currency === 'CNY', '未取得公开计费信息。');
    return { via: o.via, id: tool.id, billingMode: tool.price.billing_mode };
  });
} finally {
  close();
}

const passed = checks.filter((row) => row.ok).length;
console.log(JSON.stringify({ version: manifest.version, startedAt, passed, checks }, null, 2));
if (passed !== checks.length) process.exitCode = 1;
