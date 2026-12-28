import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdtempDisposable, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createHistory, HistoryIssue } from '../history.mjs';

async function fixture(t) {
  const sandbox = await mkdtempDisposable(join(tmpdir(), 'course-chats-'));
  t.after(() => sandbox.remove());
  const directory = join(sandbox.path, 'SavedChats');
  return { directory, store: createHistory(directory) };
}

const chat = {
  name: '月度统计',
  turns: [{ text: '计算月均值', answer: '统计已完成。', time: '2026-01-01T09:00:00.000Z' }],
  state: { groups: [1, 2], view: 'table', sites: [], analysis: { column: '读数' } },
  summary: { count: 4, mean: 1.5 },
};

test('只在主动保存后创建文件，每次生成独立的私有快照，列表只读出标题、编号和时间', async (t) => {
  const { directory, store } = await fixture(t);
  assert.deepEqual(await store.list(), []);
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
  const first = await store.save(chat);
  const second = await store.save({ ...chat, name: '补充统计', summary: { count: 5 } });
  assert.notEqual(first.id, second.id);
  assert.deepEqual(Object.keys(first).sort(), ['id', 'name', 'time']);
  assert.equal(new Date(first.time).toISOString(), first.time);
  assert.equal((await lstat(directory)).mode & 0o777, 0o700);
  assert.equal((await lstat(join(directory, first.id + '.json'))).mode & 0o777, 0o600);
  const reopened = createHistory(directory);
  const entries = await reopened.list();
  assert.equal(entries.length, 2);
  assert(entries[0].time >= entries[1].time);
  assert.deepEqual(
    entries.find((entry) => entry.id === first.id),
    first,
  );
  assert.deepEqual(await reopened.load(first.id), { ...chat, requiresAttachment: false });
  assert.equal((await reopened.load(second.id)).summary.count, 5);
});

test('清除本地附件、原文、路径、临时句柄和失效筛选，保留汇总图表和问答，不修改活动对话', async (t) => {
  const { directory, store } = await fixture(t);
  const file = randomUUID();
  const table = {
    column: '读数',
    matched: 2,
    view: 'histogram',
    columns: ['读数'],
    filters: [],
    plot: { bins: [{ lo: 0, hi: 2 }], series: [{ label: '读数', values: [2] }] },
  };
  const state = { ...chat.state, research: { file, selected: file } };
  const input = {
    ...chat,
    state,
    table,
    attachment: { key: file, filename: '临时文件.csv', bytes: '原始字节' },
    turns: [
      {
        ...chat.turns[0],
        localFile: file,
        before: state,
        state,
        table,
        structure: { path: '/api/files/' + file },
        trace: [
          { tool: 'analyze_table', args: { file, path: '/Users/demo/local.csv' }, output: table },
        ],
      },
      {
        text: '查询编号',
        answer: '私有行原文',
        trace: [{ tool: 'lookup_rows', output: { rows: [['私有行原文']] } }],
      },
      {
        text: '读取文档',
        answer: '文档摘录',
        trace: [{ tool: 'read_file', output: { text: '文档摘录' } }],
      },
    ],
  };
  const before = structuredClone(input);
  const record = await store.save(input);
  assert.deepEqual(input, before);
  const raw = await readFile(join(directory, record.id + '.json'), 'utf8');
  for (const text of [
    file,
    '原始字节',
    '私有行原文',
    '文档摘录',
    '临时文件.csv',
    '/Users/',
    '/api/files/',
    '"structure"',
    '"localFile"',
    '"selected"',
    '"path"',
    '"attachment"',
  ]) {
    assert(!raw.includes(text));
  }
  const restored = await store.load(record.id);
  assert.equal(restored.requiresAttachment, true);
  assert(restored.turns.every((turn) => turn.offline));
  assert.deepEqual(restored.table, table);
  assert.deepEqual(restored.turns[0].table, table);
  assert.equal(restored.turns[0].answer, chat.turns[0].answer);
  assert(!restored.state.analysis);
  assert(!restored.state.research);
  const again = await store.save(restored);
  assert.deepEqual(await store.load(again.id), restored);
});

test('公开结构的临时坐标和缓存标识不会跨重启，正常问答与可重新查询的公开编号会保留', async (t) => {
  const { store } = await fixture(t);
  const selected = randomUUID();
  const record = await store.save({
    ...chat,
    state: { ...chat.state, research: { id: '2XYZ', selected } },
    turns: [
      {
        text: '显示结构',
        answer: '已载入 2XYZ',
        structure: { id: '2XYZ', path: '/api/files/' + selected },
      },
    ],
  });
  const restored = await store.load(record.id);
  assert.deepEqual(restored.state.research, { id: '2XYZ' });
  assert.equal(restored.requiresAttachment, false);
  assert.deepEqual(restored.turns, [{ text: '显示结构', answer: '已载入 2XYZ' }]);
});

test('拒绝含凭据、本地路径、无效或超限的快照，不生成目录或写盘', async (t) => {
  const { directory, store } = await fixture(t);
  for (const invalid of [
    null,
    { ...chat, turns: [] },
    { ...chat, turns: [null] },
    { ...chat, state: [] },
    { ...chat, name: 'Bearer examplecredential' },
    { ...chat, api_key: 'fixture-only' },
    {
      ...chat,
      turns: [
        {
          text: '查看',
          answer: '内容',
          trace: [{ tool: 'read_file', output: { text: 'sk-exampleonly' } }],
        },
      ],
    },
    { ...chat, turns: [{ text: '读取 /Users/demo/file.csv' }] },
    { ...chat, turns: [{ text: '内容', answer: '汉'.repeat(3 * 1024 ** 2) }] },
  ])
    await assert.rejects(store.save(invalid), HistoryIssue);
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
});

test('拒绝路径穿越、外部链接、无关文件及损坏记录，仍能列出有效对话', async (t) => {
  const { directory, store } = await fixture(t);
  const first = await store.save(chat);
  const invalid = randomUUID();
  const link = randomUUID();
  const unrelated = randomUUID();
  await writeFile(join(directory, invalid + '.json'), '{', { mode: 0o600 });
  await writeFile(
    join(directory, unrelated + '.json'),
    JSON.stringify({ ...chat, id: unrelated, time: first.time }),
    { mode: 0o600 },
  );
  await symlink(join(directory, first.id + '.json'), join(directory, link + '.json'));
  for (const id of [
    invalid,
    link,
    unrelated,
    '../' + first.id,
    '/tmp/' + first.id,
    first.id + '.json',
    randomUUID(),
    null,
    [first.id],
  ]) {
    await assert.rejects(store.load(id), HistoryIssue);
  }
  assert.deepEqual(await store.list(), [first]);
  const alias = join(directory, '..', 'LinkedChats');
  await symlink(directory, alias);
  await assert.rejects(createHistory(alias).load(first.id), HistoryIssue);
  await assert.rejects(createHistory(alias).save(chat), HistoryIssue);
});
