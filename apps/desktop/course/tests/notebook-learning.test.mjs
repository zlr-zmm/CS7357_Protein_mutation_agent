import assert from 'node:assert/strict';
import test from 'node:test';
import { ask, catalog } from '../agent.mjs';
import { createLearning } from '../learning.mjs';
import { workspace } from '../runtime/analysis.mjs';
import { createFiles } from '../tools/index.mjs';

const model = { protocol: 'anthropic', name: 'fixture', apiKey: 'fixture', baseUrl: 'https://model.invalid' };

function setup(t) {
  const prompts = [], jobs = [];
  const services = {
    files: createFiles(),
    learning: createLearning(null, catalog),
    workspace: workspace({ async run(job) {
      jobs.push(job);
      return { stdout: '2', answer: '2 行', tables: [], files: [] };
    }}),
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const req = JSON.parse(init.body);
    prompts.push(JSON.stringify(req.system));
    assert.ok(req.tools.some(tool => tool.name === 'run_python'));
    return Response.json({ id: 'fixture', type: 'message', role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'c', name: 'run_python',
        input: { scope: 'preview', code: 'print(len(df))' } }] });
  });
  return { services, jobs, prompts };
}

test('在线命名工作流只提供步骤，仍在当前 Python 工作区运行', async t => {
  const { services, jobs, prompts } = setup(t);
  const { key } = await services.files.put('daily.csv',Buffer.from('日期,读数\n1,2\n2,4'));
  await ask({ choice:'offline', attachment:key, text:'以后我说趋势汇总，就先画日期和读数的折线图，再生成报告' }, null, services);
  const online = { attachment:key, text:'趋势汇总', useModel:true, choice:'flash' };
  const result = await ask(online,model,services);
  assert.match(prompts[0],/画日期和读数的折线图/);
  assert.equal(result.trace[0].tool,'run_python');
  assert.equal(jobs.length,1);
  const second = await services.files.put('more.csv',Buffer.from('日期,类别\n1,A'));
  await assert.rejects(ask({...online,attachments:[key,second.key]},model,services),/表头/);
  assert.equal(prompts.length,1);
});

test('在线多表加载用户偏好且保留选区、命名表及全部数据源', async t => {
  const { services, jobs, prompts } = setup(t);
  const a = await services.files.put('a.csv',Buffer.from('id,x\n001,4\n002,7'));
  const b = await services.files.put('b.tsv',Buffer.from('id\ty\n001\t5'));
  const frame = {columns:['id','x','y'],rows:[['001',4,5]]};
  const notebook = services.workspace.save({scopeKey:a.key+':'+b.key,active:frame,frames:{joined:frame}});
  await services.learning.manage({op:'save',skill:'python-analysis',trigger:'日报',rule:'给出有效行数'});
  const input = { text:'日报', choice:'flash', useModel:true, state:{notebook}, attachment:a.key,attachments:[a.key,b.key] };
  const result = await ask(input,model,services);
  assert.match(prompts[0],/给出有效行数/);
  assert.deepEqual(jobs[0].frames.joined,frame);
  assert.deepEqual(jobs[0].active,frame);
  assert.equal(jobs[0].extra[0][0],'b.tsv');
  assert.equal(result.scope.activeRows,1);
  await services.learning.manage({op:'enable', enabled:false});
  await ask(input,model,services);
  assert.doesNotMatch(prompts[1],/给出有效行数/);
});

test('附件自动纠正不跨不同表头或从单表迁移到多表', async () => {
  const files=createFiles(), learning=createLearning(null,catalog);
  const a=await files.put('a.csv', Buffer.from('小时,读数,备注\n1,5,A\n2,6,B'));
  const b=await files.put('b.csv', Buffer.from('小时,价格\n1,5\n2,6'));
  let state, previousRequestId;
  for(const text of ['分析读数','画趋势页','不对，画小时和读数的折线图']){
    const result=await ask({text,state,choice:'offline',attachment:a.key,requestId:text,previousRequestId},null,{files,learning});
    state=result.state;
    previousRequestId=text;
  }
  const match=(key,attachments)=>learning.match('画趋势页',new Set(['chart-analysis']),{attachment:key,attachments},files);
  assert.equal(match(a.key).length,1);
  assert.equal(match(b.key).length,0);
  assert.equal(match(a.key,[a.key,b.key]).length,0);
});
