import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ask, catalog } from '../agent.mjs';
import { createLearning } from '../learning.mjs';
import { createFiles } from '../tools/index.mjs';

function chat(learning, files, attachment) {
  let state, previousRequestId;
  return async text => {
    const requestId = randomUUID();
    const reply = await ask({ choice: 'offline', state, text, attachment, requestId, previousRequestId },
      null, { learning, files });
    state = reply.state;
    previousRequestId = requestId;
    return reply;
  };
}

test('使用原解析器学习任意可复现的操作，复用时重新计算', async () => {
  for (const [phrase, intent, skill] of [
    ['看晨报', '按适应度从高到低列出前5行', 'table-query'],
    ['做例行体检', '检查数据质量', 'table-audit'],
    ['选高分组', 'fitness 大于 1', 'table-analysis'],
    ['看密度面板', '按第39位和第40位画热力图', 'chart-analysis'],
  ]) {
    const learning = createLearning(null, catalog);
    const teach = chat(learning);
    await teach('只看双点且排除零值');
    await teach(phrase);
    const result = await teach('不对，' + intent);
    assert.equal(result.learned?.skill, skill, phrase);
    assert.equal(result.learned.command, intent);
    const use = chat(learning);
    const start = await use('只看三点且排除零值');
    const expected = await ask({ text: intent, choice: 'offline', state: start.state });
    const reused = await use('请帮我' + phrase);
    assert.equal(reused.appliedSkills?.[0].id, result.learned.id);
    assert.deepEqual(reused.trace.map(c => c.args), expected.trace.map(c => c.args));
    assert.equal(reused.scope.activeRows, expected.scope.activeRows);
    assert.notEqual(reused.scope.activeRows, result.scope.activeRows);
    if (skill === 'table-query') assert.equal(reused.rowsResult.rows.length, 5);
  }
});

test('对上传表采用相同机制，跨文件复算且不保存单元格内容', async () => {
  for (const [phrase, view, name] of [['画趋势页', 'line', '折线图'], ['画对照页', 'scatter', '散点图']]) {
    const learning = createLearning(null, catalog);
    const files = createFiles();
    const put = async n => (await files.put('weather.csv', Buffer.from('小时,读数,备注\n1,5,私有备注\n2,6,B\n' +
      (n === 2 ? '' : '3,8,C\n')))).key;
    const teach = chat(learning, files, await put(2));
    await teach('分析读数');
    await teach(phrase);
    const corrected = await teach('不对，画小时和读数的' + name);
    assert.equal(corrected.table.view, view);
    assert.ok(corrected.learned);
    const use = chat(learning, files, await put(3));
    await use('分析读数');
    const rerun = await use(phrase);
    assert.equal(rerun.appliedSkills[0].skill, 'chart-analysis');
    assert.equal(rerun.table.view, view);
    assert.equal(rerun.scope.activeRows, 3);
    assert.doesNotMatch(JSON.stringify(await learning.manage({ op: 'list' })), /私有备注|weather\.csv/);
    const unrelated = chat(learning);
    await unrelated('只看双点且排除零值');
    assert.equal((await unrelated(phrase)).appliedSkills, undefined);
  }
});

test('新注册的技能无需专用分支，比较多步轨迹，模型输出永远不作为本地命令', async t => {
  const extra = { name: 'format-invoice', tool: 'format_invoice', title: '发票格式' };
  const learning = createLearning(null, [...catalog, extra]);
  const model = { protocol: 'openai', name: 'test', apiKey: 'test-only', baseUrl: 'https://fixture.invalid/v1' };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({ id: 'x', model: 'test', choices: [{
      index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '用户说「财务版」时，按季度汇总费用。' },
    }], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } });
  });
  const input = { requestId: 'a', useModel: true, text: '财务版' };
  const state = { groups: [1], sites: [], view: 'table' };
  const trace = [{ tool: 'read_file', status: 'ok', args: { offset: 0 }, output: { data: 'private-output' } }];
  await learning.observe(input, { state, trace }, model);
  const result = { state, trace: [...trace, { tool: extra.tool, status: 'ok',
    args: { period: 'private-arg' }, output: { data: 'private-output' } }] };
  const learned = await learning.observe({ requestId: 'b', previousRequestId: 'a',
    text: '不对，按季度汇总费用', useModel: true, state }, result, model);
  assert.equal(learned.skill, extra.name);
  assert.equal(learned.command, '');
  assert.equal(learned.distilled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tools?.length ?? 0, 0);
  assert.match(JSON.stringify(calls[0]), /format_invoice/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /private-output|private-arg/);
  assert.equal(learning.match('使用财务版输出', new Set([extra.name])).length, 1);
  assert.equal(learning.match('使用财务版输出', new Set(['file-reader'])).length, 0);
  assert.equal(await learning.replay({ text: '财务版', choice: 'offline', state }), undefined);
});

test('失败的纠正、已中断的请求和跨文件的对话不产生经验', async () => {
  const learning = createLearning(null, catalog);
  const state = {};
  const reply = (status, key) => ({ state, trace: [{ tool: 'read_file', args: { offset: key }, status }] });
  for (const [next, res, options] of [
    [{}, reply('error', 1), {}],
    [{ attachment: 'two' }, reply('ok', 1), {}],
    [{}, reply('ok', 1), { signal: AbortSignal.abort() }],
    [{}, { ...reply('ok', 1), partial: true }, {}],
  ]) {
    await learning.observe({ requestId: 'a', attachment: 'one', text: '读短版' }, reply('ok', 0));
    const learned = await learning.observe({ previousRequestId: 'a', attachment: 'one',
      text: '不对，跳过开头', state, ...next }, res, null, options);
    assert.equal(learned, undefined);
  }
  assert.equal(learning.status().count, 0);
});
