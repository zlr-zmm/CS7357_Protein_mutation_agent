import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { startServer } from '../server.mjs';
import { createFiles, analyze } from '../tools/files.mjs';
import { checkedUrl, fetchPage, publicAddress, ToolIssue } from '../tools/web.mjs';

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  name: 'claude-fast',
  apiKey: 'only-a-fixture',
};
const tool = (name, input = {}) => ({ type: 'tool_use', name, input, id: name });
const message = (text = 'OK') => ({ type: 'text', text });
function proxy(t, steps) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const step = steps.shift();
    const status = typeof step === 'number' ? step : 200;
    const body =
      status === 200
        ? {
            id: 'test',
            type: 'message',
            role: 'assistant',
            content: [step],
            stop_reason: step?.type === 'tool_use' ? 'tool_use' : 'end_turn',
          }
        : { error: { message: 'upstream' } };
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  return requests;
}
const cif = `data_fixture
loop_
_atom_site.group_PDB
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.pdbx_PDB_model_num
ATOM A 9 1 2 3 1
ATOM B 60 4 5 6 1
ATOM B 61 7 8 9 1
HETATM B 3000 0 0 0 1
ATOM A 54 1 1 1 2
#`;
function fixture() {
  const reads = [];
  async function read(url) {
    reads.push(url);
    if (url.includes('/uniprotkb/search?'))
      return JSON.stringify({
        results: [{ primaryAccession: 'P04040' }, { primaryAccession: 'P69905' }],
      });
    if (url.includes('/uniprotkb/P04040.json'))
      return JSON.stringify({
        primaryAccession: 'P04040',
        sequence: { length: 527 },
        uniProtKBCrossReferences: ['1DGG', '1DGF'].map((id, i) => ({
          database: 'PDB',
          id,
          properties: [{ key: 'Resolution', value: i ? '1.50 A' : '2.0 A' }],
        })),
      });
    if (url.endsWith('/entry/1DGF'))
      return JSON.stringify({ rcsb_id: '1DGF', struct: { title: 'example' } });
    if (url.endsWith('/prediction/P04040'))
      return JSON.stringify([
        {
          uniprotAccession: 'P04040',
          cifUrl: 'https://alphafold.ebi.ac.uk/files/AF-P04040-F1-model_v6.cif',
        },
      ]);
    if (url.endsWith('.cif')) return cif;
    throw new ToolIssue('未找到记录');
  }
  return { files: createFiles(), read, reads };
}

test('Flash 协议暴露通用工具，追问沿用 UniProt，坐标仅通过本地句柄交给 Mol*', async (t) => {
  const calls = proxy(t, [
    tool('lookup_protein', { query: 'P04040' }),
    message('Catalase'),
    tool('open_structure'),
    message('1DGF'),
    tool('open_structure', { chain: 'B', sites: [60] }),
    message(),
  ]);
  const ctx = fixture();
  const a = await ask({ text: '介绍一下 P04040', useModel: true }, model, ctx);
  const b = await ask({ text: '你去下载啊', useModel: true, state: a.state }, model, ctx);
  const c = await ask({ text: '高亮 B 链 60 位', useModel: true, state: b.state }, model, ctx);
  assert.equal(calls.length, 6);
  const names = calls[0].tools.map((t) => t.name);
  for (const name of [
    'lookup_protein',
    'open_structure',
    'web_search',
    'search_papers',
    'fetch_url',
  ])
    assert(names.includes(name));
  assert(!names.includes('show_reference'));
  assert.match(calls[2].system[0].text, /P04040/);
  assert.equal(a.summary, undefined);
  assert.equal(b.structure.id, '1DGF');
  assert.equal(b.structure.indexedPositions, 3);
  assert.equal(c.structure.path, b.structure.path);
  assert.equal(c.structure.chain, 'B');
  assert.deepEqual(c.structure.sites, [60]);
  assert.equal(ctx.reads.filter((url) => url.endsWith('.cif')).length, 1);
  assert(!JSON.stringify(calls).includes('_atom_site'));
  assert(!JSON.stringify(calls).includes(c.state.research.selected));
});
test('模型没调用工具或代理 502 时，明确的查询和下载仍能完成', async (t) => {
  proxy(t, [message('没有联网工具'), 502]);
  const ctx = fixture();
  const first = await ask({ useModel: true, text: 'P04040 是什么蛋白？' }, model, ctx);
  assert.match(first.answer, /527 aa/);
  const second = await ask({ useModel: true, state: first.state, text: '你去下载啊' }, model, ctx);
  assert.equal(second.structure.id, '1DGF');
  assert.match(second.notice, /暂不可用/);
});
test('切换链、改变标记、缺失坐标与预测模型来源', async () => {
  const ctx = fixture();
  const web = (text, state) => ask({ text, state, choice: 'web' }, undefined, ctx);
  const a = await web('显示 P04040 B 链，高亮 60 位');
  assert.deepEqual(a.structure.sites, [60]);
  const b = await web('再加上 61', a.state);
  assert.deepEqual(b.structure.sites, [60, 61]);
  const c = await web('清除高亮', b.state);
  assert.equal(c.structure.chain, 'B');
  assert.deepEqual(c.structure.sites, []);
  for (const text of ['显示 Z 链', '标记 B 链 3000 位', '标记 A 链 54 位']) {
    const invalid = await web(text, b.state);
    assert.match(invalid.answer, /找不到该链|缺少/);
    assert(!invalid.structure);
    assert.deepEqual(invalid.state, b.state);
  }
  const prediction = await web('换成 AlphaFold 预测模型', a.state);
  assert.equal(prediction.structure.predicted, true);
  assert.equal(prediction.structure.source, 'AlphaFold DB');
  assert.notEqual(prediction.structure.path, a.structure.path);
  assert.deepEqual(prediction.structure.sites, []);
  const wrong = await web('打开 2XYZ', prediction.state);
  assert.equal(wrong.structure, undefined);
  assert.match(wrong.answer, /未找到/);
});
test('按名称搜索后可指定第一个结果，有歧义时不会随意选中', async () => {
  const ctx = fixture();
  const web = (text, state) => ask({ text, state, choice: 'web' }, undefined, ctx);
  const names = await web('查询蛋白 human catalase');
  const unresolved = await web('下载它', names.state);
  assert.match(unresolved.answer, /多个蛋白质/);
  assert.equal(ctx.reads.length, 1);
  const chosen = await web('下载第一个', names.state);
  assert.equal(chosen.structure.accession, 'P04040');
});
test('用户指定离线时不访问任何数据库，不将其他编号路由到 1PGA', async () => {
  const ctx = fixture();
  const r = await ask({ text: '请下载 P04040 的结构' }, undefined, ctx);
  assert.equal(r.trace.length, 0);
  assert.equal(ctx.reads.length, 0);
  const file = await ctx.files.put('test.cif', Buffer.from(cif));
  const local = await ask({ text: '显示 B 链，标记 61', attachment: file.key }, undefined, ctx);
  assert.equal(local.structure.source, '本地文件');
  assert.deepEqual(local.structure.sites, [61]);
  assert.equal(ctx.reads.length, 0);
});
test('问到本地文件时模型没有网络工具和本地路径，离线表格保留零值与缺失统计', async (t) => {
  const ctx = fixture();
  const file = await ctx.files.put(
    'sample.csv',
    Buffer.from(
      '组,读数,说明\r\n"A,B",0,"a""b"\r\n"A,B",4,"c\nd"\r\n乙,NA,空\r\n乙,-3,对照\r\n乙,x,未知',
    ),
  );
  const stats = analyze(file, { column: '读数', groupBy: '组' });
  assert.deepEqual(
    stats.groups.map((s) => [s.label, s.mean, s.missingCount, s.nonNumeric]),
    [
      ['A,B', 2, 0, 0],
      ['乙', -3, 1, 1],
    ],
  );
  const calls = proxy(t, [tool('analyze_table', { column: '读数', groupBy: '组' }), message()]);
  const result = await ask(
    { text: '按组计算读数', useModel: true, attachment: file.key },
    model,
    ctx,
  );
  assert.deepEqual(result.table, stats);
  assert.deepEqual(
    calls[0].tools.map((x) => x.name),
    ['analyze_table', 'audit_table', 'lookup_rows', 'query_rows', 'table_report'],
  );
  assert(!JSON.stringify(calls).includes(file.key));
  assert(!JSON.stringify(calls).includes('对照'));
  assert.equal(ctx.reads.length, 0);
  await assert.rejects(ctx.files.put('../x.csv', Buffer.from('a\n1')), ToolIssue);
  await assert.rejects(ctx.files.put('x.csv', Buffer.from('a,a\n1,2')), ToolIssue);
  await assert.rejects(ctx.files.put('x.cif', Buffer.from('<html>no</html>')), ToolIssue);
});
test('网页仅接受公开 HTTPS 和来源明确的地址，过滤网页脚本', async () => {
  for (const url of [
    'http://example.org',
    'https://localhost',
    'https://127.0.0.1/a',
    'https://a.test',
    'file:///tmp/x',
    'https://a:b@www.example.org',
    'https://www.example.org?token=private',
    'https://[::1]/',
  ]) {
    assert.throws(() => checkedUrl(url), ToolIssue);
  }
  for (const address of ['127.0.0.1', '192.168.1.2', '10.0.0.1', '169.254.169.254', '198.18.0.10'])
    assert.equal(publicAddress('example.org', { address, family: 4 }), false);
  assert.equal(publicAddress('example.org', { address: '::1', family: 6 }), false);
  const url = 'https://example.org/';
  const read = async () => '<main>Hello<script>bad</script> world</main>';
  await assert.rejects(fetchPage(read, url, new Set()), ToolIssue);
  assert.equal((await fetchPage(read, url, new Set([url]))).text, 'Hello world');
});
test('同源上传、问答与文件下载逐字节一致，拒绝跨源、伪造句柄和文档下载', async (t) => {
  const server = await startServer({ resolveModel: () => null });
  t.after(server.close);
  const { origin } = server;
  const upload = (name, body, from = origin) =>
    fetch(origin + '/api/files', {
      method: 'POST',
      headers: {
        origin: from,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(name),
      },
      body,
    });
  const pdb = await readFile(new URL('../public/structure/1PGA.pdb', import.meta.url));
  assert.equal((await upload('bad.pdb', pdb, 'https://example.org')).status, 403);
  const file = await (await upload('示例.pdb', pdb)).json();
  const resp = await fetch(origin + '/api/ask', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ attachment: file.key, text: '显示 A 链 20 号残基' }),
  });
  const result = await resp.json();
  assert.deepEqual(result.structure.sites, [20]);
  const saved = await fetch(origin + result.structure.path);
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), pdb);
  const doc = await (await upload('note.md', 'hello')).json();
  assert.equal((await fetch(origin + '/api/files/' + doc.key)).status, 404);
  assert.equal((await fetch(origin + '/api/files/' + '0'.repeat(36))).status, 400);
});
