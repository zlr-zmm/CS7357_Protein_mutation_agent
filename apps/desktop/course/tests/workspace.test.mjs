import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempDisposable, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHistory } from '../history.mjs';
import { createFiles } from '../tools/index.mjs';
import { archiveChat, restoreChat } from '../runtime/archive.mjs';
import { workspace } from '../runtime/analysis.mjs';
import { ask } from '../agent.mjs';

test('工作区跨进程重建输入、空选区、中间表、图表和文件，副本互不影响', async (t) => {
  const dir = await mkdtempDisposable(join(tmpdir(), 'work-'));
  t.after(() => dir.remove());
  const h = createHistory(dir.path),
    files = createFiles(),
    ws = workspace({});
  const a = await files.put('a.csv', Buffer.from('id,val\n001,4\n002,8'));
  const b = await files.put('b.tsv', Buffer.from('id\tgroup\n002\tT'));
  const keys = [a.key, b.key],
    active = { columns: ['id'], rows: [] };
  const joined = { columns: ['id', 'val', 'group'], rows: [['002', 8, 'T']] };
  const notebook = ws.save({ scopeKey: keys.join(':'), active, frames: { joined }, previous: joined });
  const artifacts = ['image/png', 'text/csv', 'application/pdf'].map((mime) => ({
    id: ws.save({ mime, bytes: Buffer.from(mime) }),
  }));
  const input = {
    name: 'test',
    workspaceKeys: keys,
    state: { notebook },
    requiresAttachment: true,
    turns: [{ text: '合并', answer: '002', localFile: a.key, trace: [{ tool: 'run_python' }], artifacts }],
  };
  const persist = () => h.saveOrUpdate(input, { archive: archiveChat(input, files, ws) });
  input.id = (await persist()).id;
  await persist();
  assert.equal((await readdir(dir.path)).length, 2);
  for (const name of await readdir(dir.path))
    assert.equal((await stat(join(dir.path, name))).mode & 0o777, 0o600);
  await h.rename(input.id, 'renamed');
  const reopened = createHistory(dir.path);
  assert.equal((await reopened.listRich())[0].hasWorkspace, true);
  const files2 = createFiles(),
    ws2 = workspace({});
  const open = () => reopened.load(input.id, (chat, data) => restoreChat(chat, data, files2, ws2));
  const x = await open(),
    y = await open();
  assert.equal(x.name, 'renamed');
  assert.equal(x.turns[0].answer, '002');
  assert.equal(x.turns[0].localFile, x.attachment.key);
  assert.notEqual(x.attachment.key, a.key);
  assert.deepEqual(
    x.attachments.map((f) => files2.get(f.key).table.rows),
    [a.table.rows, b.table.rows]
  );
  const snap = ws2.get(x.state.notebook);
  assert.deepEqual(snap.active, active);
  assert.deepEqual(snap.previous, joined);
  assert.equal(snap.scopeKey, x.attachments.map((f) => f.key).join(':'));
  snap.frames.joined.rows.length = 0;
  assert.deepEqual(ws2.get(y.state.notebook).frames.joined, joined);
  for (const item of x.turns[0].artifacts)
    assert.equal(ws2.get(item.id).bytes.toString(), ws2.get(item.id).mime);
  await reopened.remove(input.id);
  assert.deepEqual(await readdir(dir.path), []);
});
test('多表不能静默退化为单表或覆盖同名输入', async () => {
  const files = createFiles();
  const a = await files.put('a.csv', Buffer.from('id,x\n01,3'));
  const b = await files.put('b.csv', a.bytes);
  const c = await files.put('a.csv', a.bytes);
  const send = (f) =>
    ask({ text: '合并', attachment: a.key, attachments: [a.key, f.key] }, undefined, { files });
  await assert.rejects(send(b), /在线模型/);
  await assert.rejects(send(c), /文件名不同/);
});
