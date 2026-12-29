import assert from 'node:assert/strict';
import test from 'node:test';
import { researchTurn, skillList } from '../tools/index.mjs';
import { matvenusTurn } from '../tools/matvenus.mjs';

const toolName = 'matvenus_submit_esmfold';
const skills = Object.fromEntries(Object.keys(skillList).map((name) => [name, { description: name }]));
const jobId = '12345678-1234-4000-8000-123456789abc';
const sequence = 'X'.repeat(24);

function fixture(text, overrides = {}) {
  const trace = [];
  const reads = [];
  const jobs = [];
  const turn = researchTurn({
    text,
    skills,
    trace,
    online: true,
    read: async (url) => {
      const id = new URL(url).pathname.split('/').pop().split('.')[0];
      reads.push(id);
      return JSON.stringify({ primaryAccession: id, sequence: { length: 24, value: sequence } });
    },
    cli: {
      async submitEsmfold(input) {
        jobs.push(input);
        return { id: jobId, status: 'QUEUED' };
      },
    },
    ...overrides,
  });
  return { turn, trace, reads, jobs, submit: turn.tools.find((tool) => tool.name === toolName) };
}

test('普通问答、咨询、撤销与目标歧义均不向模型注册提交工具', () => {
  for (const text of [
    '你好',
    '如何用 ESMFold2 预测 P04040 的结构',
    '昨天我用 ESMFold2 预测 P04040 失败了',
    '为什么用 ESMFold2 预测 P04040 会失败',
    '用 ESMFold2 预测 P04040 的费用是多少',
    '查询 ESMFold2 预测 P04040 的任务状态',
    'How to submit ESMFold2 for P04040',
    '翻译这句话“用 ESMFold2 预测 P04040”',
    '离线用 ESMFold2 预测 P04040',
    '取消 ESMFold2 预测 P04040',
    '模拟提交 P04040 的 ESMFold2 任务',
    '用 ESMFold2 预测 P04040 和 P69905',
    '用 ESMFold2 预测 P04040-2',
    '用 ESMFold2 预测 1PGA',
    '用 ESMFold2 预测 UNKNOWN',
    '用 ESMFold2 预测 P04040 和 ' + sequence,
    '用 ESMFold2 预测 ' + sequence + ' 和 ' + sequence,
  ]) {
    const { turn, submit } = fixture(text, { state: { id: 'P69905' } });
    assert.equal(submit, undefined, text);
    assert.equal(turn.context.canSubmitEsmfold, false, text);
    assert.ok(!turn.publicPlan()?.some((step) => step.name === toolName), text);
  }
  const { turn, submit } = fixture('用 ESMFold2 预测一下', {
    state: { id: 'P04040', candidates: ['P04040', 'P69905'] },
  });
  assert.equal(submit, undefined);
  assert.match(turn.reference.hint, /未提交/);
});

test('模型不能替换用户目标或借查库改变追问所指条目', async () => {
  const { turn, submit, reads, jobs } = fixture('用 ESMFold2 预测一下', { state: { id: 'P04040' } });
  await turn.tools.find((tool) => tool.name === 'lookup_protein').execute({ query: 'P69905' });
  for (const args of [{ accession: 'P69905' }, { accession: 'P04040', sequence }, { sequence }]) {
    assert.match((await submit.execute(args)).error, /不一致/);
  }
  assert.deepEqual(reads, ['P69905']);
  assert.deepEqual(jobs, []);
  const results = await Promise.all([submit.execute({}), submit.execute({})]);
  assert.equal(results.filter((item) => item.id === jobId).length, 1);
  assert.equal(results.filter((item) => /避免重复/.test(item.error)).length, 1);
  assert.deepEqual(reads, ['P69905', 'P04040']);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].accession, 'P04040');
});

test('用户提供的序列不能由模型替换、拼接或附加登录号', async () => {
  const { submit, reads, jobs, trace } = fixture('用 ESMFold2 预测序列 ' + sequence);
  for (const args of [{ sequence: sequence + 'X' }, { accession: 'P04040', sequence }, {}]) {
    assert.match((await submit.execute(args)).error, /不一致/);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(jobs, []);
  assert.ok(!JSON.stringify(trace).includes(sequence));
});

test('任务查询只能使用当轮指定的 UUID，不能由模型另选', async () => {
  const calls = [];
  const tools = matvenusTurn('查询 MatVenus 任务状态 ' + jobId, {
    async job(id) {
      calls.push(id);
      return { id, status: 'RUNNING', result_available: false };
    },
  });
  await assert.rejects(
    tools.matvenus_job_status({ jobId: 'abcdef01-1234-4000-8000-123456789abc' }),
    /不一致/,
  );
  assert.deepEqual(calls, []);
  assert.equal((await tools.matvenus_job_status({ jobId: jobId.toUpperCase() })).status, 'RUNNING');
  assert.deepEqual(calls, [jobId]);
});
