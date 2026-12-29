import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ask, catalog } from '../agent.mjs';
import { readSkill } from '../dist/engine.mjs';
import { createFiles } from '../tools/index.mjs';

const model = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  name: 'skill-fixture',
  apiKey: 'test-only',
};

// Exercise the real request builder and tool loop with scripted model choices.
async function runWithTool(t, options, name, input, files) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), model.baseUrl + '/v1/messages');
    requests.push(JSON.parse(init.body));
    const call = requests.length === 1;
    return Response.json({
      id: 'fixture',
      type: 'message',
      role: 'assistant',
      stop_reason: call ? 'tool_use' : 'end_turn',
      content: [
        call
          ? { type: 'tool_use', id: 'call', name, input }
          : { type: 'text', text: '请核对本地结果。' },
      ],
    });
  });
  const result = await ask({ ...options, useModel: true }, model, { files });
  assert.equal(result.mode, model.name);
  assert.equal(requests.length, 2);
  const response = requests[1].messages.at(-1).content[0];
  assert.equal(response.type, 'tool_result');
  const payload =
    typeof response.content === 'string' ? response.content : response.content[0].text;
  return { request: requests[0], received: JSON.parse(payload), result };
}

function verifyInstructions(request) {
  const text = request.system.map((item) => item.text).join('\n');
  const offered = new Map(request.tools.map((tool) => [tool.name, tool]));
  assert.ok(!offered.has('chart_table'));
  for (const { name, tool, description } of catalog) {
    const path = fileURLToPath(new URL('../skills/' + name + '/SKILL.md', import.meta.url));
    const skill = readSkill(path);
    const enabled = offered.has(tool === 'chart_table' ? 'analyze_table' : tool);
    assert.equal(text.includes(skill.content), enabled, name);
    if (offered.has(tool)) assert.ok(offered.get(tool).description.includes(description), name);
  }
}

test('each bundled skill has exactly one catalog entry, including the chart guide', () => {
  const dirs = readdirSync(new URL('../skills/', import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.deepEqual(catalog.map((s) => s.name).sort(), dirs.sort());
  assert.equal(new Set(catalog.map((s) => s.tool)).size, dirs.length);
});

test('table lookup keeps cell values local and sends only the match summary', async (t) => {
  const files = createFiles();
  const { key } = await files.put(
    'data.csv',
    Buffer.from('编号,读数,备注\nR01,0,本地备注\nR02,1,另一个'),
  );
  const { request, received, result } = await runWithTool(
    t,
    { text: '查询编号 R01、R99', attachment: key },
    'lookup_rows',
    { idColumn: '编号', ids: ['R01', 'R99'] },
    files,
  );
  verifyInstructions(request);
  assert.deepEqual(request.tools.map((tool) => tool.name).sort(), [
    'analyze_table',
    'audit_table',
    'lookup_rows',
    'query_rows',
    'table_report',
  ]);
  assert.deepEqual(received, { matched: 1, missing: ['R99'], displayedLocally: true });
  assert.equal(result.trace[0].skill, 'table-lookup');
  assert.deepEqual(result.trace[0].output.rows, [['R01', '0', '本地备注']]);
});

test('a text attachment only enables document reading and reports partial excerpts', async (t) => {
  const files = createFiles();
  const { key } = await files.put('notes.md', Buffer.from('甲'.repeat(4000) + '乙'));
  const { request, received, result } = await runWithTool(
    t,
    { text: '文档开头写了什么？', attachment: key },
    'read_file',
    { offset: 0 },
    files,
  );
  verifyInstructions(request);
  assert.deepEqual(request.tools.map((tool) => tool.name), ['read_file']);
  assert.equal(result.trace[0].skill, 'file-reader');
  assert.equal(received.truncated, true);
  assert.equal(received.text.length, 4000);
});

test('GB1 summary includes the selected groups and keeps the chart guide available', async (t) => {
  const { request, received, result } = await runWithTool(
    t,
    { text: '比较单点和双点突变的适应度分布' },
    'summarize_data',
    { groups: [1, 2], view: 'histogram' },
  );
  verifyInstructions(request);
  assert.ok(request.tools.some((tool) => tool.name === 'analyze_table'));
  assert.equal(result.trace[0].skill, 'gb1-summary');
  assert.equal(received.count, 423);
  assert.deepEqual(
    received.groups.map(({ n, count }) => [n, count]),
    [
      [1, 27],
      [2, 396],
    ],
  );
});

test('GB1 ranking distinguishes the population, local rows and model excerpt', async (t) => {
  const { request, received, result } = await runWithTool(
    t,
    { text: '双点突变适应度排名前 25 的变体是哪些？' },
    'query_rows',
    {
      filters: [{ column: 'n_mutations', op: 'in', value: ['2'] }],
      sortBy: 'fitness',
      order: 'desc',
      limit: 25,
    },
  );
  verifyInstructions(request);
  assert.equal(result.trace[0].skill, 'table-query');
  assert.equal(received.totalMatched, 396);
  assert.equal(result.rowsResult.rows.length, 25);
  assert.equal(received.rows.length, 20);
  assert.deepEqual(received.rows, result.trace[0].output.rows.slice(0, 20));
});
