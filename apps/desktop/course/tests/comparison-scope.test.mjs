import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ask } from '../agent.mjs';
import { createFiles } from '../tools/index.mjs';

const offline = (text, state) => ask({ text, state, choice: 'offline' });
const bytes = readFileSync(new URL('../data/gb1_course.csv', import.meta.url));
const pairs = bytes.toString('utf8').trim().split(/\r?\n/).slice(1)
  .map(row => row.split(',')).filter(row => row[2] === '2').map(row => Number(row[1]));

test('双点零值：输入法与空格不影响条件、直方图和报告', async () => {
  const expected = pairs.filter(v => v === 0).length;
  assert.equal(expected, 3);
  let first;
  for (const expr of ['等于0', ' = 0', '＝0', '＝０', ' == 0.0', '等于零', '为0', '等于 0e0']) {
    const r = await offline('只看双点，适应度' + expr);
    assert.equal(r.scope.activeRows, expected, expr);
    assert.equal(r.table?.zeroCount, expected, expr);
    assert.equal(r.table.mean, 0);
    assert.equal(r.table.median, 0);
    assert.deepEqual(r.table.filters.at(-1), { column: 'fitness', op: 'eq', value: 0 });
    first ??= r;
    assert.deepEqual(r.table, first.table);
    assert.deepEqual(r.state, first.state);
    const report = await offline('按当前范围生成报告', r.state);
    assert.match(report.trace.at(-1).output.markdown, /当前范围 3 行/);
  }
});

test('中英文与全角比较符按最长操作符匹配，结果与原表一致', async () => {
  for (const [aliases, compare] of [
    [['不等于', '!=', '！＝', '≠'], v => v !== 1],
    [['大于等于', '不低于', '>=', '＞＝', '≥'], v => v >= 1],
    [['小于等于', '不高于', '<=', '＜＝', '≤'], v => v <= 1],
    [['大于', '高于', '超过', '>'], v => v > 1],
    [['小于', '低于', '<'], v => v < 1],
  ]) {
    for (const op of aliases) {
      const r = await offline('只看双点，适应度' + op + '1');
      assert.equal(r.table?.matched, pairs.filter(compare).length, op);
    }
  }
});

test('同一对话切换零值条件，保留上界和所属分组', async () => {
  let state;
  for (const [text, count] of [
    ['只看双点且适应度小于1', 198], ['排除零值', 195], ['适应度等于0', 3],
    ['适应度！＝０', 195], ['恢复零值', 198],
  ]) {
    const result = await offline(text, state);
    assert.equal(result.table?.matched, count, text);
    state = result.state;
    assert.deepEqual(state.groups, [2]);
    assert.ok(state.analysis.filters.some(f => f.column === 'fitness' && f.op === 'lt' && f.value === 1));
  }
});

test('连续追问只返回计数，内置表和上传表都不切换报告范围', async () => {
  for (const upload of [false, true]) {
    const files = createFiles();
    const attachment = upload ? (await files.put('course.csv', bytes)).key : undefined;
    const send = (text, state) => ask({ text, state, attachment, choice: 'offline' }, null, { files });
    const first = await send('只看双点且排除零值');
    for (const [text, n] of [['单点突变有多少条？',27], ['单点且适应度＝0的有多少条？',0]]) {
      const count = await send(text, first.state);
      assert.equal(count.answer, '共 ' + n + ' 条记录。');
      assert.equal(count.preview, true);
      assert.equal(count.activeTable, undefined);
      assert.equal(count.table, undefined);
      assert.deepEqual(count.state, first.state);
      const report = await send('按当前范围生成报告', count.state);
      assert.match(report.trace.at(-1).output.markdown, /当前范围 393 行/);
    }
    const restored = await send('恢复零值', first.state);
    assert.equal(restored.table.matched, 396);
    assert.equal((await send('只看单点', restored.state)).table.matched, 27);
  }
});

test('模型漏传数值筛选或改用图表展示时，保留明示条件和已选范围', async t => {
  const model = { protocol: 'anthropic', baseUrl: 'https://model.example.test', name: 'fixture', apiKey: 'test-only' };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const use = ++calls % 2 === 1;
    return Response.json({ id: 'm' + calls, type: 'message', role: 'assistant',
      stop_reason: use ? 'tool_use' : 'end_turn',
      content: use ? [{ type: 'tool_use', id: 't', name: 'analyze_table', input: { filters: [] } }]
        : [{ type: 'text', text: '统计完成。' }] });
  });
  const first = await ask({ text: '只看双点，适应度等于0', useModel: true }, model);
  assert.equal(first.table.matched, 3);
  const next = await ask({ text: '三点突变有多少条？', state: first.state, useModel: true }, model);
  assert.equal(next.preview, true);
  assert.deepEqual(next.state, first.state);
  assert.equal(next.answer, '共 76 条记录。');
});
