import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { startServer } from '../server.mjs';
import { createMatvenusCli, requestedReferenceJob, ToolIssue, wantsEsmfoldSubmit } from '../tools/index.mjs';

const text = '蛋白质P04040的序列是什么，使用ESMFold2预测一下';
const jobId = randomUUID();
const providerModel = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  name: 'claude-fast',
  apiKey: 'fixture-only',
};

function fixture({ validation = 'VALID', taxonId = 83333, reviewed = false, pdbCount = 0, fail, stop } = {}) {
  const calls = [];
  const read = async (url) => {
    const acc = new URL(url).pathname.split('/').pop().split('.')[0];
    return JSON.stringify({
      primaryAccession: acc,
      entryType: reviewed ? 'UniProtKB reviewed (Swiss-Prot)' : 'UniProtKB unreviewed (TrEMBL)',
      organism: { taxonId },
      sequence: { length: 24, value: 'ACDEFGHIKLMNPQRSTVWYACDE' },
      uniProtKBCrossReferences: pdbCount ? [{ database: 'PDB', id: '1ABC' }] : [],
    });
  };
  const cli = createMatvenusCli({
    locate: async () => '/fixture',
    run: async (_exe, args, _pinned, input) => {
      const command = args.slice(0, 2).join(' ');
      calls.push({ command, args, input });
      if (command === '--version') return { name: 'matvenus', version: '1.0.1' };
      if (command === 'config show') return { api_url: 'https://open.matvenus.com' };
      if (command === 'tools show') return { contract: { tool_id: args[2] }, execution_mode: 'production' };
      if (command === 'jobs validate') {
        stop?.abort();
        return { validation_status: validation };
      }
      if (command === 'jobs submit') {
        if (fail) throw new ToolIssue('private-value');
        return { id: jobId, status: 'QUEUED', secret: 'private-value' };
      }
      throw new Error('unplanned command: ' + command);
    },
  });
  return { cli, read, calls, signal: stop?.signal };
}

test('自然中英文 ESMFold2 提交表达均能识别，否定和纯说明/计费问题不会误提交', () => {
  for (const query of [
    text,
    '用 MatVenus 的 ESMFold2 预测 P04040 的三维结构',
    '提交 P04040 的 ESMFold2 任务',
    '使用 ESMFold2 预测 P69905',
    'fold P04040 with ESMFold2',
    'submit ESMFold2 for P04040',
  ]) {
    assert.equal(wantsEsmfoldSubmit(query), true, query);
    assert.ok(['P04040', 'P69905'].includes(requestedReferenceJob(query)), query);
  }
  // Follow-up using prior state.research.id
  assert.equal(requestedReferenceJob('用 ESMFold2 预测一下', 'P04040'), 'P04040');

  // Negation & pure info/pricing queries must NOT trigger submission
  for (const query of [
    '不要' + text,
    '不用提交 ESMFold2 预测 P04040',
    'ESMFold2 多少钱？',
    '介绍一下 ESMFold2 的原理',
    '已有 ESMFold2 预测结果怎么看',
    text + '吗？',
  ]) {
    assert.equal(wantsEsmfoldSubmit(query), false, query);
  }
});

test('不限制物种/审校/PDB，直接模式支持非人类、无 PDB 条目与原始序列提交，同 requestId 幂等复用回执', async () => {
  // Non-human (E. coli 83333), unreviewed, 0 PDB cross-references — must succeed!
  const ctx = fixture({ taxonId: 83333, reviewed: false, pdbCount: 0 });
  const reqId = randomUUID();
  const input = { text: '用 MatVenus 的 ESMFold2 预测 P04040 的三维结构', choice: 'web', requestId: reqId };
  const [a, b] = await Promise.all([ask(input, null, ctx), ask(input, null, ctx)]);
  const repeat = await ask(input, null, ctx);
  for (const reply of [a, b, repeat]) {
    assert.equal(reply.jobId, jobId);
    assert.equal(reply.jobStatus, 'QUEUED');
    assert.equal(reply.referenceSequence, 'ACDEFGHIKLMNPQRSTVWYACDE');
    assert.ok(reply.answer.includes(jobId));
    assert.deepEqual(reply.trace.map((t) => t.tool), ['matvenus_submit_esmfold']);
    assert.doesNotMatch(JSON.stringify(reply.trace), /private-value/);
  }
  const submits = ctx.calls.filter((x) => x.command === 'jobs submit');
  assert.equal(submits.length, 1);
  assert.equal(submits[0].args.at(-1), reqId);

  // Follow-up submission referencing state.research.id
  const follow = await ask(
    { text: '用 ESMFold2 预测一下', choice: 'web', state: { research: { id: 'P69905' } } },
    null,
    ctx,
  );
  assert.equal(follow.jobId, jobId);
  assert.equal(follow.state.research.id, 'P69905');

  // Direct raw amino acid sequence submission
  const rawSeq = 'MQYKLILNGKTLKGETTTEAVDAATAEKVFKQYANDNGVDGEWTYDDATKTFTVTE';
  const rawRes = await ask({ text: '用 ESMFold2 预测序列 ' + rawSeq, choice: 'web' }, null, ctx);
  assert.equal(rawRes.jobId, jobId);
  assert.equal(rawRes.trace[0].output.length, rawSeq.length);
});

test('在线 LLM 可直接调用 matvenus_submit_esmfold 工具并返回 jobId 与 referenceSequence', async (t) => {
  const ctx = fixture({ taxonId: 10090, reviewed: true, pdbCount: 0 });
  let step = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    step++;
    const body = JSON.parse(init.body);
    if (step === 1) {
      assert.ok(body.tools.some((tool) => tool.name === 'matvenus_submit_esmfold'));
      return Response.json({
        id: 'llm-1',
        type: 'message',
        role: 'assistant',
        model: providerModel.name,
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'sub1', name: 'matvenus_submit_esmfold', input: { accession: 'P04040' } }],
      });
    }
    return Response.json({
      id: 'llm-2',
      type: 'message',
      role: 'assistant',
      model: providerModel.name,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: `已为您提交 P04040 的 ESMFold2 任务，编号 ${jobId}，状态 QUEUED。` }],
    });
  });

  const reply = await ask(
    { text: '帮我用 ESMFold2 预测一下 P04040 的结构', useModel: true, choice: 'llm' },
    providerModel,
    ctx,
  );
  assert.equal(reply.jobId, jobId);
  assert.equal(reply.jobStatus, 'QUEUED');
  assert.equal(reply.referenceSequence, 'ACDEFGHIKLMNPQRSTVWYACDE');
  assert.equal(reply.trace[0].tool, 'matvenus_submit_esmfold');
  assert.ok(reply.answer.includes(jobId));
});

test('POST /api/platform/submit-esmfold 支持直接按序列一键提交任务', async (t) => {
  const send = globalThis.fetch;
  const ctx = fixture();
  const server = await startServer({ resolveModel: () => null, cli: ctx.cli });
  t.after(() => server.close());

  const res = await send(server.origin + '/api/platform/submit-esmfold', {
    method: 'POST',
    headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accession: 'P04040',
      sequence: 'ACDEFGHIKLMNPQRSTVWYACDE',
      label: 'P04040',
      requestId: randomUUID(),
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.jobId, jobId);
  assert.equal(data.status, 'QUEUED');
  assert.equal(data.accession, 'P04040');
  assert.equal(data.length, 24);
  assert.equal(data.trace[0].tool, 'matvenus_submit_esmfold');
  assert.ok(data.answer.includes(jobId));
});

test('离线、显式否定、校验失败或中止不会提交；丢失回执清晰提示且不重复提交', async () => {
  for (const [config, input] of [
    [{}, { choice: 'offline', text }],
    [{}, { choice: 'web', text: '不要提交，' + text }],
    [{ validation: 'INVALID' }, { choice: 'web', text }],
  ]) {
    const ctx = fixture(config);
    const reply = await ask(input, null, ctx);
    assert.equal(reply.jobId, undefined);
    assert.ok(!ctx.calls.some((c) => c.command === 'jobs submit'));
  }

  const abortedCtx = fixture({ stop: new AbortController() });
  await assert.rejects(ask({ choice: 'web', text }, null, abortedCtx), /已停止/);
  assert.ok(!abortedCtx.calls.some((c) => c.command === 'jobs submit'));

  const failing = fixture({ fail: true });
  const reqId = randomUUID();
  for (let i = 0; i < 2; i++) {
    const reply = await ask({ text, choice: 'web', requestId: reqId }, null, failing);
    assert.equal(reply.jobId, undefined);
    assert.equal(reply.partial, true);
    assert.match(reply.notice, /未确认提交结果/);
    assert.doesNotMatch(JSON.stringify(reply), /private-value/);
  }
  assert.equal(failing.calls.filter((c) => c.command === 'jobs submit').length, 1);
});
