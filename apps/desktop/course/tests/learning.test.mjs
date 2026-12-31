import assert from 'node:assert/strict';
import { mkdtempDisposable, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ask, catalog } from '../agent.mjs';
import { createLearning } from '../learning.mjs';
import { startLocalServer } from '../server.mjs';

const example = { skill: 'chart-analysis', command: '换成箱线图', trigger: '看箱须图', rule: '绘制箱线图。' };
const demo = { text: '只看双点且排除零值', choice: 'offline' };
const model = { protocol: 'openai', name: 'test', apiKey: 'test-only', baseUrl: 'https://fixture.invalid/v1' };

test('模型只提炼建议，确认后按技能和短语注入，开关与重置生效', async t => {
  const learning = createLearning(null, catalog);
  const calls = [];
  const rule = '采用专属的展示格式。';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), model.baseUrl + '/chat/completions');
    calls.push(JSON.parse(options.body));
    return Response.json({ id: 'x', model: model.name, choices: [
      { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: calls.length === 1 ? rule : '完成' } },
    ] });
  });
  const proposed = await ask({ useModel: true, skillAction: {
    op: 'reflect', skill: example.skill, question: '我想看图', feedback: '切换格式',
    history: 'private', answer: 'private', attachment: 'private',
  } }, model, { learning });
  assert.equal(proposed.rule, rule);
  assert.equal(calls[0].tools?.length ?? 0, 0);
  assert.doesNotMatch(JSON.stringify(calls[0]), /private/);
  assert.equal(learning.status().count, 0);
  await learning.manage({ op: 'save', skill: example.skill, trigger: '短格式', rule });
  const { state } = await ask(demo);
  const send = async (text, prev = state, history = []) => {
    const result = await ask({ text, state: prev, history, useModel: true }, model, { learning });
    const prompt = calls.at(-1).messages.find(m => ['system','developer'].includes(m.role));
    assert.equal(JSON.stringify(prompt).includes(rule), !!result.appliedSkills);
    return result.appliedSkills;
  };
  const history = [
    { role: 'user', text: '先前的请求' }, { role: 'assistant', text: '先前的答复' },
    { role: 'user', text: demo.text }, { role: 'assistant', text: '离线统计结果', offlineTable: true },
  ];
  assert.equal((await send('使用短格式', state, history))[0].skill, example.skill);
  assert.match(JSON.stringify(calls.at(-1)), /先前的答复/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /离线统计结果/);
  assert.equal(await send('不要用短格式'), undefined);
  assert.equal(await send('短格式，这次明确换成柱状图'), undefined);
  assert.equal(await send('换一种格式'), undefined);
  assert.equal(await send('你好，使用短格式', { groups: [0,1,2,3,4], sites: [], view: 'histogram' }), undefined);
  assert.equal(learning.status().uses, 1);
  await learning.manage({ op: 'enable', enabled: false });
  assert.equal(await send('使用短格式', state, history), undefined);
  assert.match(JSON.stringify(calls.at(-1)), /离线统计结果/);
  await assert.rejects(learning.manage({ op: 'reset' }));
  assert.equal((await learning.manage({ op: 'reset', confirm: true })).count, 0);
});

test('本机 API 经验重启后仍有效，更新版本、删除与统计可验证', async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'course-learn-'));
  t.after(() => dir.remove());
  let server = await startLocalServer({ configDir: dir.path, cli: null });
  t.after(() => server.close());
  const post = async input => {
    const response = await fetch(server.origin + '/api/ask', {
      method: 'POST', headers: { origin: server.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ choice: 'offline', ...input }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, body.error);
    return body;
  };
  const manage = skillAction => post({ skillAction });
  const { rules: [item] } = await manage({ op: 'save', ...example });
  assert.equal(item.version, 1);
  server.close();
  server = await startLocalServer({ configDir: dir.path, cli: null });
  const { state } = await post(demo);
  const matched = await post({ text: '请帮我看箱须图吧', state });
  assert.equal(matched.table.view, 'box');
  assert.equal(matched.scope.activeRows, 393);
  assert.equal(matched.appliedSkills[0].id, item.id);
  assert.equal((await post({ text: '不要看箱须图', state })).appliedSkills, undefined);
  assert.equal((await post({ text: '看箱须图吗？', state })).appliedSkills, undefined);
  const edited = await manage({ op: 'save', ...item, rule: '按筛选范围作图。' });
  assert.equal(edited.rules[0].version, 2);
  assert.equal(edited.rules[0].uses, 1);
  const file = join(dir.path, 'skill-memory.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(file, 'utf8'), /只看双点/);
  assert.equal((await manage({ op: 'delete', id: item.id })).count, 0);
  assert.equal((await post({ text: '看箱须图', state })).appliedSkills, undefined);
});

test('限制经验来源与操作范围，损坏文件不覆盖', async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'course-learn-'));
  t.after(() => dir.remove());
  const learning = createLearning(dir.path, catalog);
  const save = patch => learning.manage({ op: 'save', ...example, ...patch });
  for (const invalid of [{ skill: 'other' }, { command: '联网搜索' }, { trigger: '' },
    { trigger: '别看这个图' }, { rule: 'api_key=secret' }, { skill: 'table-audit' }]) {
    await assert.rejects(save(invalid));
  }
  await save({});
  await assert.rejects(save({ trigger: '请看箱须图' }));
  const file = join(dir.path, 'skill-memory.json');
  await writeFile(file, 'corrupt');
  const restored = createLearning(dir.path, catalog);
  assert.equal(restored.status().enabled, false);
  await assert.rejects(restored.manage({ op: 'save', ...example }));
  assert.equal(await readFile(file, 'utf8'), 'corrupt');
});
