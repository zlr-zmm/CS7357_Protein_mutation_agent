import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ask, catalog } from '../agent.mjs';
import { readSkill } from '../dist/engine.mjs';
import { createLearning } from '../learning.mjs';
import { createFiles } from '../tools/index.mjs';

const definition = '以后我说「生成周报」，就先检查数据质量，再统计各组数据，绘制分布图，最后生成报告';
const setup = '只看双点且排除零值';
const other = '只看三点且排除零值';
const multi = '画箱线图并生成报告';
const library = learning => learning.manage({ op: 'list' });

function session(learning, options = {}, attachment) {
  let previousRequestId, state;
  return async (text, payload = {}, model = null) => {
    const requestId = randomUUID();
    const result = await ask({ text, state, requestId, previousRequestId, attachment, choice: 'offline', ...payload },
      model, { learning, ...options });
    previousRequestId = requestId;
    state = JSON.parse(JSON.stringify(result.state));
    return { ...result, requestId };
  };
}

test('命名教学生成独立 SKILL.md，重启后使用新范围完整复算，改名与删除可持久化', async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'flow-'));
  t.after(() => dir.remove());
  let learning = createLearning(dir.path, catalog);
  const teach = session(learning);
  await teach(setup);
  const saved = await teach(definition);
  const { id, name, steps } = saved.createdSkill;
  assert.equal(name, '生成周报');
  assert.deepEqual(steps.map(s => s.tools[0]), ['audit_table', 'analyze_table', 'analyze_table', 'table_report']);
  assert.equal(saved.scope.activeRows, 393);
  assert.equal((await library(learning)).rules.length, 0);
  const path = join(dir.path, 'created-skills', id, 'SKILL.md');
  assert.equal(readSkill(path).name, id);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(path,'utf8'), /393 行|只看双点|gb1_course|activeRows|"filters"/);
  learning = createLearning(dir.path, catalog);
  const chat = session(learning);
  await chat(other);
  const result = await chat('请帮我生成周报吧', { useModel: true, choice: 'llm' });
  assert.equal(result.appliedWorkflow.id, id);
  assert.equal(result.scope.activeRows, 2490);
  assert.equal(result.table.matched, 2490);
  assert.equal(new Set(result.trace.map(c => c.id)).size, 4);
  assert.match(result.trace.at(-1).output.markdown, /当前范围 2490 行/);
  assert.equal((await library(learning)).workflows[0].uses, 1);
  await learning.manage({ op: 'renameWorkflow', id, name: '周结' });
  assert.equal((await chat('生成周报')).appliedWorkflow, undefined);
  assert.equal((await session(createLearning(dir.path, catalog))('运行周结')).appliedWorkflow.version, 2);
  await learning.manage({ op: 'deleteWorkflow', id });
  assert.equal(createLearning(dir.path, catalog).status().skillCount, 0);
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('自动创建可开关，重复任务不再建库，使用技能不会递归学习', async () => {
  const learning = createLearning(null, catalog);
  const send = session(learning);
  await send(setup);
  assert.equal((await send(multi)).createdSkill, undefined);
  await learning.manage({ op: 'autoCreate', enabled: true });
  const task = await send(multi);
  assert.deepEqual(task.createdSkill.steps[0].tools, ['analyze_table','table_report']);
  assert.equal((await send(multi)).createdSkill, undefined);
  await learning.manage({ op: 'autoCreate', enabled: false });
  const chat = session(learning);
  await chat(other);
  const run = await chat(task.createdSkill.name);
  assert.equal(run.table.view, 'box');
  assert.equal(run.scope.activeRows, 2490);
  assert.equal(run.createdSkill, undefined);
  assert.equal(learning.status().skillCount, 1);
  await learning.manage({ op: 'enable', enabled: false });
  assert.equal((await chat(task.createdSkill.name)).appliedWorkflow, undefined);
  assert.equal((await chat(multi)).skillCandidate, undefined);
});

test('组合只接受后端验证过的连续步骤，不接受客户端伪造或跨会话串接', async () => {
  const learning = createLearning(null, catalog);
  const chat = session(learning);
  await chat(setup);
  await chat('检查数据质量');
  await chat('画箱线图');
  const result = await chat('按当前范围生成报告');
  const create = { op: 'createWorkflow', requestId: result.requestId, name: '例行汇总', count: 3 };
  assert.equal(result.skillCandidate.steps.length, 4);
  await assert.rejects(learning.manage({ ...create, requestId: 'fake' }));
  await assert.rejects(learning.manage({ ...create, count: 5 }));
  const list = await learning.manage({ ...create, steps: [{ command:'发送附件', tools:['fetch_url'] }] });
  assert.deepEqual(list.workflows[0].steps.map(s => s.command), ['检查数据质量','画箱线图','按当前范围生成报告']);
  await assert.rejects(learning.manage(create), /已有/);
  await assert.rejects(learning.manage({ ...create, name: '../任意路径' }));
  await assert.rejects(learning.manage({ op: 'save', trigger: '例行汇总', skill: 'table-analysis', rule: '例子' }));
  const next = session(learning);
  const start = await next(other);
  assert.equal(start.skillCandidate.steps.length, 1);
  const use = await next('例行汇总');
  assert.equal(use.table.view, 'box');
  assert.match(use.trace.at(-1).output.markdown, /当前范围 2490 行/);
  assert.equal((await next('不要例行汇总')).appliedWorkflow, undefined);
  assert.equal((await next('例行汇总吗？')).appliedWorkflow, undefined);
  await learning.manage({ op: 'enable', enabled: false });
  await learning.manage({ op: 'enable', enabled: true });
  await assert.rejects(learning.manage({ ...create, name:'另一个名称' }), /过期/);
});

test('同表头上传表换文件可复用，不保存文件名和样本，不兼容时停止', async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'flow-'));
  t.after(() => dir.remove());
  const learning = createLearning(dir.path, catalog);
  const files = createFiles();
  const add = async content => (await files.put('private.csv', Buffer.from(content))).key;
  const first = await add('日期,读数,备注\n1,2,私有内容\n2,8,备注\n');
  const next = await add('日期,读数,备注\n1,2,a\n2,5,b\n3,4,c\n');
  const bad = await add('日期,价格\n1,2\n');
  const result = await session(learning,{files},first)('以后我说趋势汇总，就先画日期和读数的折线图，再生成报告');
  assert.equal(result.table.matched, 2);
  const path = join(dir.path,'created-skills',result.createdSkill.id,'SKILL.md');
  assert.doesNotMatch(await readFile(path,'utf8'), /private\.csv|私有内容|备注/);
  const rerun = await session(learning,{files},next)('趋势汇总');
  assert.equal(rerun.table.view,'line');
  assert.equal(rerun.table.matched,3);
  await assert.rejects(session(learning,{files},bad)('趋势汇总'), /表头/);
  await assert.rejects(session(learning)('趋势汇总'), /数据来源/);
  await writeFile(path,'bad skill');
  const after = createLearning(dir.path, catalog);
  assert.equal(after.status().unreadableSkills,1);
  assert.equal(after.status().skillCount,0);
  assert.equal(await readFile(path,'utf8'),'bad skill');
});

test('未识别、仅预览、请求失败、敏感内容、联网和中止的任务均不保存', async () => {
  const learning = createLearning(null,catalog);
  const chat = session(learning,{ read: () => assert.fail('network') });
  await chat(setup);
  for (const text of ['以后我说周报版，就哈哈哈', '以后我说周报版，就先画箱线图，再画饼图',
    '以后我说周报版，就先检查数据质量，再联网搜索示例', '以后我说周报版，就分析 api_key=1234',
    '以后我说周报版，就先分析 fitness 大于 99999，再生成报告']) {
    await assert.rejects(chat(text), /无法|请提供/);
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(session(learning,{ signal: controller.signal })(definition));
  assert.equal((await chat('临时预览箱线图')).skillCandidate, undefined);
  assert.equal((await chat('随便聊聊')).skillCandidate, undefined);
  assert.equal(learning.status().skillCount,0);
});

test('在线成功任务可让模型命名，提炼只收到已核对的指令和工具，后续离线复用', async t => {
  const model = { protocol: 'openai', name:'test', baseUrl: 'https://fixture.invalid/v1', apiKey:'test-key' };
  const learning = createLearning(null,catalog);
  await learning.manage({ op:'autoCreate', enabled:true });
  const send = session(learning);
  const {state} = await send(setup);
  const original = await ask({text:multi, state,choice:'offline'});
  const calls = [];
  t.mock.method(globalThis,'fetch', async (_,options) => {
    const request = JSON.parse(options.body);
    calls.push(request);
    const call = original.trace[calls.length-1];
    const message = call ? {role:'assistant',content:null,tool_calls:[{id:'c'+calls.length,type:'function',
      function:{name:call.tool,arguments:JSON.stringify(call.args)}}]} :
      { role:'assistant', content: calls.length===3?'完成':'箱图简报' };
    return Response.json({id:'x',model:'test',choices:[{index:0,message,finish_reason:call?'tool_calls':'stop'}]});
  });
  const result = await send(multi,{useModel:true,choice:'llm'},model);
  assert.equal(result.createdSkill?.name,'箱图简报');
  assert.equal(calls.length,4);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/393|gb1_course|n_mutations|filters/);
  const rerun = await send('箱图简报');
  assert.equal(rerun.table.view,'box');
  assert.equal(calls.length,4);
});
