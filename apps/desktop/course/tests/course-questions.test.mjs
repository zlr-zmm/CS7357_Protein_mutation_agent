import assert from 'node:assert/strict';
import test from 'node:test';
import { ask } from '../agent.mjs';

test('首次提问即可使用帮助中的热图和四位点原表查询', async () => {
  const heat = await ask({ text: '按第 39 位和第 40 位画热图' });
  assert.equal(heat.table.view, 'heatmap');
  assert.equal(heat.table.matched, 8733);
  assert.equal(heat.table.groupBy, 'site_39');
  assert.equal(heat.table.x, 'site_40');
  const lookup = await ask({ text: '查询 VDGV、IDHV、ADGV' });
  assert.deepEqual(lookup.trace[0].output.missing, ['ADGV']);
  assert.deepEqual(lookup.trace[0].output.rows, [['VDGV', '1.0', '0'], ['IDHV', '0.0', '2']]);
});

test('解释适应度与上位效应时保留筛选，不推断零值成因或显著性', async () => {
  const { state } = await ask({ text: '只看双点且排除零值' });
  const fitness = await ask({ text: 'fitness 是什么意思？', state });
  assert.match(fitness.answer, /无量纲相对富集/);
  assert.doesNotMatch(fitness.answer, /未在筛选后文库检出/);
  const epi = await ask({ text: '上位效应是什么？', state });
  assert.match(epi.answer, /效应方向/);
  assert.doesNotMatch(epi.answer, /存在显著/);
  assert.deepEqual(epi.state, state);
  assert.deepEqual(fitness.state, state);
});
