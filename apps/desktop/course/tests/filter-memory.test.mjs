import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inferCorrection, recallCorrection } from '../../src/renderer/course/filter-memory.ts';
import { ask } from '../agent.mjs';

const offline = (text, state, scopeAction) => ask({ text, state, scopeAction, choice: 'offline' });
const phrase = '把刚才剔除的零值加回来，其他筛选条件不变';
const start = await offline('只看双点且排除零值');
const first = { text: phrase, before: start.state, offline: true, ...await offline(phrase, start.state) };
const fixed = {
  text: '恢复零值', before: first.state, offline: true, ...await offline('恢复零值', first.state),
};
const memory = inferCorrection(first, fixed);

test('仅从有效的表格纠正学习，其他筛选范围、附件与预览不复用', () => {
  assert.equal(memory?.label, 'fitness ≠ 0');
  assert.equal(recallCorrection(undefined, start.state, phrase), undefined);
  assert.equal(recallCorrection(memory, fixed.state, phrase), undefined);
  assert.equal(inferCorrection(first, first), undefined);
  for (const patch of [{ preview: true }, { localFile: 'file' }, { offline: false }, { error: '失败' }]) {
    assert.equal(inferCorrection({ ...first, ...patch }, fixed), undefined);
    assert.equal(inferCorrection(first, { ...fixed, ...patch }), undefined);
  }
});

test('相似请求采用纠正后按新范围生成报告，否定和查询不会触发建议', async () => {
  const csv = readFileSync(new URL('../data/gb1_course.csv', import.meta.url), 'utf8');
  const pairs = csv.trim().split(/\r?\n/).map(line => line.split(',')).filter(row => row[2] === '2');
  for (const text of [
    '把刚才剔除的零值加回来',
    '请把刚才剔除的0加回来，其他筛选条件不变',
    '把刚才去掉的零值加回来，其余条件不变',
    '把之前剔除的零值加回来，其他条件保持不变',
  ]) {
    const suggestion = recallCorrection(memory, start.state, text);
    assert.ok(suggestion, text);
    const action = { type: 'removeFilter', index: suggestion.index };
    const result = await offline(text, structuredClone(start.state), action);
    const report = await offline('按当前范围生成报告', result.state);
    assert.ok(report.trace.at(-1).output.markdown.includes(`当前范围 ${pairs.length} 行`), text);
  }
  for (const text of [
    '先别把刚才剔除的零值加回来，其他筛选条件不变',
    '不要把刚才剔除的零值加回来',
    '刚才剔除的零值有几条？其他筛选条件不变',
    '仍然排除零值，其他筛选条件不变',
    '继续保持当前范围，换成箱线图',
  ]) {
    assert.equal(recallCorrection(memory, start.state, text), undefined, text);
  }
});
