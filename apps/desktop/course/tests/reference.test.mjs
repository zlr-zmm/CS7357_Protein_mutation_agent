import assert from 'node:assert/strict';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { createFiles, createMatvenusCli, ToolIssue } from '../tools/index.mjs';

const sequence = { value: 'ACDEFGHIK', length: 9 };
function fixture(record = { sequence }) {
  const requests = [];
  const files = createFiles();
  const read = async (url) => {
    const u = new URL(url);
    requests.push(u);
    if (record instanceof Error) throw record;
    return JSON.stringify({ primaryAccession: u.pathname.split('/').pop().split('.')[0], ...record });
  };
  return { requests, read, files };
}

test('其他登录号、追问和候选序号均按当前单一目标查库，普通查库不读序列', async () => {
  const ctx = fixture();
  const web = (text, state) => ask({ text, choice: 'web', state }, undefined, ctx);
  const entry = await web('介绍 q9y261');
  assert.equal(entry.referenceSequence, undefined);
  assert(!ctx.requests[0].searchParams.get('fields').split(',').includes('sequence'));
  const next = await web('它的完整序列是什么？', entry.state);
  assert.equal(next.referenceSequence, sequence.value);
  assert.equal(next.partial, false);
  assert.equal(next.notice, undefined);
  const other = await web('请显示 P69905 的氨基酸序列', next.state);
  assert.equal(other.state.research.id, 'P69905');
  const selected = await web('第二个的序列是什么？', {
    research: { candidates: ['P69905', 'A0A024RBG1'] },
  });
  assert.equal(selected.state.research.id, 'A0A024RBG1');
  assert.deepEqual(
    ctx.requests.map((u) => u.pathname.split('/').pop()),
    ['Q9Y261.json', 'Q9Y261.json', 'P69905.json', 'A0A024RBG1.json'],
  );
});

test('只问长度或介绍时不取整条序列', async () => {
  const ctx = fixture();
  for (const text of ['P69905 的序列长度是多少', '介绍 P69905']) {
    const result = await ask({ text, choice: 'web' }, undefined, ctx);
    assert.match(result.answer, /9 aa/);
    assert.equal(result.referenceSequence, undefined);
  }
  assert.equal(ctx.requests.length, 2);
  assert(ctx.requests.every((url) => !url.searchParams.get('fields').split(',').includes('sequence')));
});

test('联网模式请求序列+ESMFold2 预测时通过 CLI 直接完成查库与提交', async () => {
  const ctx = fixture();
  const submittedId = '12345678-1234-4123-8123-123456789abc';
  const cli = createMatvenusCli({
    locate: async () => '/fixture',
    run: async (_exe, args) => {
      const cmd = args.slice(0, 2).join(' ');
      if (cmd === '--version') return { name: 'matvenus', version: '1.0.1' };
      if (cmd === 'config show') return { api_url: 'https://open.matvenus.com' };
      if (cmd === 'tools show') return { contract: { tool_id: args[2] }, execution_mode: 'production' };
      if (cmd === 'jobs validate') return { validation_status: 'VALID' };
      if (cmd === 'jobs submit') return { id: submittedId, status: 'QUEUED' };
      throw new Error('unexpected: ' + cmd);
    },
  });
  const result = await ask(
    { text: '蛋白质P04040的序列是什么，使用ESMFold2预测一下', choice: 'web' },
    undefined,
    { ...ctx, cli },
  );
  assert.equal(result.mode, '联网工具');
  assert.equal(result.jobId, submittedId);
  assert.equal(result.referenceSequence, sequence.value);
  assert.equal(ctx.requests.length, 1);
  assert.ok(ctx.requests[0].searchParams.get('fields').split(',').includes('sequence'));
  assert.equal(result.trace[0].tool, 'matvenus_submit_esmfold');
});

test('离线、附件、禁止联网、歧义和异构体不向公开库发序列请求', async () => {
  const ctx = fixture();
  const file = await ctx.files.put('notes.txt', Buffer.from('仅在本地'));
  const state = { research: { id: 'P69905' } };
  for (const input of [
    { text: 'P04040 的序列是什么' },
    { text: 'P04040 的序列是什么', choice: 'web', attachment: file.key },
    { text: '不要联网，P04040 的序列是什么', choice: 'web' },
    { text: 'P69905 和 P04040 的序列是什么', choice: 'web' },
    { text: 'P04040-2 的序列是什么', choice: 'web' },
    { text: '它的序列是什么', choice: 'web', state: { research: { candidates: ['P04040', 'P69905'] } } },
  ]) {
    const result = await ask({ state, ...input }, undefined, ctx);
    assert.deepEqual(result.trace, [], input.text);
    assert.equal(result.referenceSequence, undefined);
    assert.equal(ctx.requests.length, 0, input.text);
  }
});

test('无效编号、条目不符、序列缺损或请求失败时保留错误，不展示伪结果', async () => {
  for (const record of [
    new ToolIssue('rest.uniprot.org 返回 HTTP 404'),
    { primaryAccession: 'P69905', sequence },
    { sequence: { length: 10 } },
    { sequence: { length: 2, value: 'A?' } },
    { sequence: { length: 10, value: sequence.value } },
  ]) {
    const ctx = fixture(record);
    const result = await ask({ text: '请显示 P00000 的序列', choice: 'web' }, undefined, ctx);
    assert.equal(ctx.requests.length, 1);
    assert.equal(result.trace.length, 1);
    assert.match(result.trace[0].output.error, /HTTP 404|不一致|完整/);
    assert.equal(result.answer, result.trace[0].output.error);
    assert.equal(result.referenceSequence, undefined);
    assert.equal(result.partial, true);
  }
});
