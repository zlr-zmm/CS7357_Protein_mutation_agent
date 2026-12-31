import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ask, catalog } from '../agent.mjs';
import { createLearning } from '../learning.mjs';

const base = '只看双点且排除零值';
const make = (dir = null) => createLearning(dir, catalog);
function chat(learning) {
  let state, previousRequestId;
  return async (text, overrides = {}) => {
    const requestId = randomUUID();
    const input = { text, state, choice: 'offline', requestId, previousRequestId, ...overrides };
    const result = await ask(input, null, { learning });
    state = result.state;
    previousRequestId = requestId;
    return result;
  };
}

test('自然对话学到六种操作，切换分组后按新数据执行', async () => {
  const samples = [
    [base, '画周会图', '我说的周会图是箱线图', '请帮我画一张周会图', 'box'],
    ['只看双点，画箱线图', '做晨会图', '不对，我说的是直方图', '画晨会图', 'histogram'],
    [base, '画复盘图', '不对，改成柱状图', '复盘图', 'bar'],
    [base, '把零算回去', '恢复零值', '请把零算回去', 'restore'],
    ['只看双点，画直方图', '把零踢掉', '不对，排除零值', '请把零踢掉', 'exclude'],
    [base, '整理成文档', '不对，按当前范围生成报告', '整理成文档吧', 'report'],
  ];
  const learning = make();
  for (const [setup, original, feedback, retry, goal] of samples) {
    const send = chat(learning);
    await send(setup);
    assert.equal((await send(original)).learned, undefined);
    const fixed = await send(feedback);
    assert.ok(fixed.learned, feedback);
    const other = chat(learning);
    const initial = await other(setup.replace('双点', '三点'));
    const result = await other(retry);
    assert.equal(result.appliedSkills?.[0].id, fixed.learned.id);
    assert.equal(result.learned, undefined);
    assert.equal(result.state.analysis.filters[0].value[0], '3');
    if (goal === 'report') assert.ok(result.trace[0].output.markdown.includes('当前范围 ' + initial.scope.activeRows + ' 行'));
    else if (goal === 'restore') assert.ok(result.scope.activeRows > initial.scope.activeRows);
    else if (goal === 'exclude') assert.ok(result.scope.activeRows < initial.scope.activeRows);
    else assert.equal(result.table.view, goal);
  }
  assert.equal(learning.status().count, 6);
  assert.equal(learning.status().uses, 6);
});

test('普通追问、临时偏好、疑问、错误的分组和无关对话均不保存', async () => {
  const learning = make();
  for (const [first, second, overrides] of [
    ['画周会图', '换成箱线图'], ['画周会图', '不对，这次换成箱线图'],
    ['画周会图', '不对，应该是箱线图吗？'], ['画周会图', '不对，月报图是箱线图'],
    ['画周会图', '不对，换成箱线图，只看三点'], ['画周会图', '不对，恢复零值'],
    ['把零算回去', '不要恢复零值'], ['画周会图', '不对，换成箱线图', { previousRequestId: 'other' }],
    ['画周会图', '不对，换成直方图'], ['不要画周会图', '不对，换成箱线图'],
    ['画周会图', '不对，换成箱线图', { choice: 'web' }], ['整理成文档', '生成报告'],
  ]) {
    const send = chat(learning);
    await send(base);
    await send(first);
    assert.equal((await send(second, overrides)).learned, undefined, first + ' → ' + second);
  }
  assert.equal(learning.status().count, 0);
});

test('自动学习可单独关闭，撤销不影响手动修改，旧库重启兼容', async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'auto-skill-'));
  t.after(() => dir.remove());
  const file = join(dir.path, 'skill-memory.json');
  await writeFile(file, JSON.stringify({ version: 1, enabled: true, rules: [] }));
  let learning = make(dir.path);
  assert.equal(learning.status().automatic, true);
  const teach = async () => {
    const send = chat(learning);
    await send(base);
    await send('画周会图');
    return send('不对，我要的是箱线图');
  };
  const first = (await teach()).learned;
  assert.ok(first);
  const saved = await readFile(file, 'utf8');
  assert.doesNotMatch(saved, /只看双点|我要的是|393 行|activeRows/);
  await learning.manage({ op: 'automatic', enabled: false });
  learning = make(dir.path);
  assert.equal(learning.status().automatic, false);
  const send = chat(learning);
  await send(base);
  // An exact verified alias needs no model even in model mode.
  assert.equal((await send('请画周会图', { choice: 'llm', useModel: true })).table.view, 'box');
  await learning.manage({ op: 'undo', ...first });
  assert.equal((await teach()).learned, undefined);
  await learning.manage({ op: 'automatic', enabled: true });
  await learning.manage({ op: 'enable', enabled: false });
  assert.equal((await teach()).learned, undefined);
  await learning.manage({ op: 'enable', enabled: true });
  const item = (await teach()).learned;
  await learning.manage({ op: 'save', ...item, rule: '手动修改' });
  await assert.rejects(learning.manage({ op: 'undo', ...item }));
  const { rules } = await learning.manage({ op: 'list' });
  assert.equal(rules.length, 1);
  assert.equal(rules[0].rule, '手动修改');
});
