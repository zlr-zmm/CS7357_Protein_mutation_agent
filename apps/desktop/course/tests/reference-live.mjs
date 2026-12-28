import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { readPublic } from '../tools/web.mjs';

const root = resolve(import.meta.dirname, '..');
const app = process.argv[2] ? resolve(process.argv[2], 'Contents/Resources/app') : root;
const { startServer } = await import(pathToFileURL(join(app, 'server.mjs')));

let submits = 0;
const testId = '12345678-1234-4123-8123-123456789abc';
const server = await startServer({
  cli: {
    status: async () => ({ status: 'ready', version: '1.0.1' }),
    submitEsmfold: async ({ accession, sequence }) => {
      assert.equal(accession, 'P04040');
      assert.equal(sequence.length, 527);
      submits++;
      return {
        id: testId,
        status: 'QUEUED',
        accession,
        length: sequence.length,
        tool: 'esmfold2_protein_folding',
        via: 'cli',
      };
    },
    job: async (id) => ({ id, status: 'RUNNING', result_available: false }),
  },
});

const request = async (path, init) => {
  assert.equal(new URL(path, server.origin).origin, server.origin);
  const res = await fetch(new URL(path, server.origin), {
    ...init,
    headers: { ...init?.headers, Origin: server.origin },
  });
  assert.equal(res.status, 200, '本机服务未成功处理 ' + path);
  return res;
};

const waitUntil = async (fn) => {
  const end = Date.now() + 30000;
  while (!fn()) {
    if (Date.now() > end) throw Error('界面没有按时响应。');
    await new Promise((r) => setTimeout(r, 25));
  }
};

let w;
try {
  const html = await (await request('/')).text();
  w = new JSDOM(html, { url: server.origin, pretendToBeVisual: true, runScripts: 'outside-only' }).window;
  const q = (sel) => w.document.querySelector(sel);
  const requests = [];
  const replies = [];
  let copied;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  w.structuredClone = structuredClone;
  w.AbortController = AbortController;
  w.AbortSignal = AbortSignal;
  w.HTMLElement.prototype.scrollTo = () => {};
  w.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { copied = t; } } });
  w.fetch = async (path, init) => {
    const response = await request(path, init);
    if (path.startsWith('/api/ask')) {
      requests.push(JSON.parse(init.body));
      if (path === '/api/ask') replies.push(await response.clone().json());
      if (path === '/api/ask/stream') {
        const data = await response.clone().text();
        const done = data.match(/event: done\r?\ndata: (.*)/);
        assert.ok(done, '流式请求未返回完成消息');
        replies.push(JSON.parse(done[1]));
      }
    }
    return response;
  };
  w.eval(await (await request(q('script[type="module"]').getAttribute('src'))).text());
  await waitUntil(() => q('textarea'));

  async function send(text, label) {
    q('#settings').click();
    await waitUntil(() => q('#modal button.option'));
    const option = [...w.document.querySelectorAll('#modal button.option')].find((b) =>
      b.textContent.includes(label),
    );
    assert.ok(option && !option.disabled, '当前不可选择 ' + label);
    option.click();
    const input = q('textarea');
    input.value = text;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await waitUntil(() => q('#send') && !q('#send').disabled);
    const count = replies.length;
    q('#send').click();
    await waitUntil(() => replies.length > count && q('#send') && q('#messages article:last-child .answer'));
    return replies.at(-1);
  }

  const first = await send('蛋白质P04040的序列是什么，使用ESMFold2预测一下', '联网工具');
  assert.equal(first.mode, '联网工具');
  assert.equal(submits, 1);
  assert.equal(first.jobId, testId);
  assert.equal(first.referenceSequence?.length, 527, first.answer);
  const fasta = await readPublic('https://rest.uniprot.org/uniprotkb/P04040.fasta');
  const [header, ...lines] = fasta.trim().split(/\r?\n/);
  assert.ok(header.includes('|P04040|') && lines.join('') === first.referenceSequence, '与 UniProt FASTA 不一致');
  assert.ok(q('.answer').textContent.includes(testId));
  assert.ok(q('.reference-sequence pre').textContent === first.referenceSequence);
  q('.job-receipt button').click();
  await waitUntil(() => q('.job-receipt').textContent.includes('RUNNING'));
  assert.equal(submits, 1);
  console.log('真实 UniProt 查询与 ESMFold2 提交、状态查询均通过。');

  const other = await send('显示 P69905 的序列', '联网工具');
  assert.equal(other.state.research.id, 'P69905');
  assert.equal(other.referenceSequence?.length, 142, other.answer);
  const next = await send('它的完整序列是什么？', '联网工具');
  assert.equal(next.state.research.id, 'P69905');
  assert.equal(next.referenceSequence, other.referenceSequence);
  const offline = await send('蛋白质P04040的序列是什么，使用ESMFold2预测一下', '离线工具');
  assert.equal(offline.trace.length, 0);
  assert.match(offline.answer, /离线模式.*联网/);
  assert.equal(submits, 1);
  console.log('追问序列与离线模式检查均通过。');
} finally {
  w?.close();
  server.close();
}
