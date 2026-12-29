// Run after build:course. All turns use the same HTTP routes as the desktop client.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import manifest from '../package.json' with { type: 'json' };
import { startServer } from '../server.mjs';

const counts = [1, 27, 396, 2566, 5743];
const grouping = '按类别分组统计读数，画柱状图，简要说明缺失和零值。';
const box = '排除零值后，保持原分组，改成箱线图。';
const preview = '只看类别为乙，保持当前范围不变，画读数直方图。';
const report = '按当前范围生成报告';

function request(origin, path, options = {}) {
  return fetch(origin + path, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: { origin, ...options.headers },
  });
}

function output(turn, tool) {
  const call = turn.trace.find((entry) => entry.tool === tool);
  assert.ok(call, `${turn.text} 未调用 ${tool}`);
  return call.output;
}

async function gb1(ask) {
  const both = await ask('比较单点和双点');
  assert.equal(both.summary.count, 423);
  assert.deepEqual(
    both.summary.groups.map((g) => g.count),
    [27, 396],
  );
  const trimmed = (await ask('只看双点且排除零值')).table;
  assert.deepEqual([trimmed.matched, trimmed.zeroCount], [393, 0]);
  const restored = (await ask('恢复零值')).table;
  assert.deepEqual([restored.matched, restored.zeroCount], [396, 3]);

  const top = await ask('双点突变中适应度最高的 Top 10 变体是哪些？');
  const { rows, totalMatched } = output(top, 'query_rows');
  assert.deepEqual(
    [totalMatched, rows.length, rows[0].variant, Number(rows[0].fitness)],
    [396, 10, 'VWGF', 5.3907325057],
  );
  assert.ok(
    rows.every(
      (r, i) =>
        Number(r.n_mutations) === 2 &&
        (i === 0 || Number(r.fitness) <= Number(rows[i - 1].fitness)),
    ),
  );
  const heat = await ask('按第 39 位和第 40 位画适应度热图');
  const { view, groupBy, x, column, plot } = heat.table;
  assert.deepEqual([view, groupBy, x, column], ['heatmap', 'site_39', 'site_40', 'fitness']);
  assert.equal(plot.cells.length, 192);
  assert.equal(
    plot.cells.reduce((sum, cell) => sum + cell.count, 0),
    396,
  );

  const lookup = await ask('查询课程原表是否收录 VDGV、IDHV、ADGV');
  const found = output(lookup, 'lookup_rows');
  assert.deepEqual(found.rows, [
    ['VDGV', '1.0', '0'],
    ['IDHV', '0.0', '2'],
  ]);
  assert.deepEqual(found.missing, ['ADGV']);
  assert.deepEqual(lookup.state, heat.state);
  assert.match(output(await ask(report), 'table_report').markdown, /原表 8733 行，当前范围 396 行/);

  const partial = await ask('在参考结构上只高亮第 39 和 54 位');
  assert.deepEqual(output(partial, 'show_reference').sites, [39, 54]);
  const all = await ask('高亮全部课程位点');
  const sites = output(all, 'show_reference');
  assert.deepEqual([sites.source, sites.chain, sites.sites], ['1PGA', 'A', [39, 40, 41, 54]]);
  assert.deepEqual(all.state.analysis, heat.state.analysis);
  const invalid = await ask('标记 39、55 位并生成报告', 400);
  assert.match(invalid.error, /39、40、41、54/);
  assert.equal((await ask('改成表格')).table.matched, 396);
}

async function distribution(ask, upload) {
  const first = await ask('比较单点和双点突变的适应度分布');
  assert.deepEqual(
    first.summary.byGroupBins.map((g) => g.counts.reduce((a, b) => a + b)),
    [27, 396],
  );
  const selected = await ask('只看双点突变且排除零值，画箱线图');
  assert.deepEqual([selected.table.view, selected.table.matched], ['box', 393]);
  const peek = await ask('只看三点组，保持原范围不变');
  assert.equal(peek.preview, true);
  assert.equal(peek.table.matched, 2490);
  assert.deepEqual(peek.state, selected.state);
  const restored = (await ask('恢复零值，换成表格')).table;
  assert.deepEqual([restored.matched, restored.zeroCount, restored.view], [396, 3, 'table']);
  const site = (await ask('按第 40 位不同残基分组统计，显示箱线图')).table;
  assert.deepEqual([site.groupBy, site.groups.length, site.matched], ['site_40', 20, 396]);
  const lookup = output(await ask('课程表是否收录 VDGV 和 ADGV？'), 'lookup_rows');
  assert.equal(lookup.matched, 1);
  assert.deepEqual(lookup.missing, ['ADGV']);

  // Changing the data source must clear the previous scope even for the same CSV.
  await upload('../data/gb1_course.csv');
  const groups = (await ask('按 n_mutations 分组统计 fitness')).table.groups;
  assert.deepEqual(
    groups.map((g) => g.count),
    counts,
  );
  assert.equal((await ask('只看双点突变')).table.matched, 396);
}

async function demo(ask, upload) {
  await upload('fixtures/demo.csv');
  const bar = (await ask('按类别分组统计读数，画柱状图')).table;
  assert.deepEqual([bar.matched, bar.count, bar.zeroCount, bar.missingCount], [6, 5, 1, 1]);
  assert.deepEqual(
    bar.groups.map((g) => [g.label, g.count, g.mean]),
    [
      ['甲', 3, 1],
      ['乙', 2, 3],
    ],
  );
  const selected = await ask('排除零值后，保持原分组，改成箱线图');
  assert.deepEqual(
    [selected.table.view, selected.table.matched, selected.table.min],
    ['box', 4, -2],
  );
  const peek = await ask('只看类别为乙，保持当前范围不变，画读数直方图');
  assert.deepEqual([peek.preview, peek.table.view, peek.table.matched], [true, 'histogram', 2]);
  assert.deepEqual(peek.state, selected.state);
  assert.match(output(await ask(report), 'table_report').markdown, /原表 6 行，当前范围 4 行/);
  const lookup = await ask('查询编号 R01、R99');
  const result = output(lookup, 'lookup_rows');
  assert.deepEqual(result.rows, [['R01', '甲', '1', '0', 'B1']]);
  assert.deepEqual(result.missing, ['R99']);
  assert.deepEqual(lookup.state, selected.state);

  const empty = await ask('只保留读数大于99并生成报告');
  assert.match(empty.answer, /没有符合|无匹配|没有匹配/);
  assert.equal(empty.table, undefined);
  assert.ok(!empty.trace.some((call) => call.output.markdown));
  assert.deepEqual(empty.state, selected.state);
  assert.equal((await ask('改成表格')).table.matched, 4);
  assert.equal((await ask('取消筛选')).table.matched, 6);
  const missing = output(await ask('哪些行有缺失值？'), 'query_rows');
  assert.deepEqual(
    missing.rows.map((row) => row.编号),
    ['R04'],
  );
}

async function beginReadings(ask, upload) {
  await upload('fixtures/readings.csv');
  const bar = (await ask(grouping)).table;
  assert.deepEqual(
    [bar.view, bar.matched, bar.count, bar.missingCount, bar.zeroCount],
    ['bar', 36, 35, 1, 1],
  );
  assert.deepEqual(
    bar.groups.map((g) => g.count),
    [12, 12, 11],
  );
  const selected = await ask(box);
  assert.deepEqual(
    [selected.table.view, selected.table.matched, selected.table.zeroCount],
    ['box', 34, 0],
  );
  return selected;
}

async function readings(ask, upload) {
  const selected = await beginReadings(ask, upload);
  const peek = await ask(preview);
  assert.deepEqual([peek.preview, peek.table.matched, peek.table.view], [true, 12, 'histogram']);
  assert.deepEqual(peek.state, selected.state);
  const markdown = output(await ask(report), 'table_report').markdown;
  assert.match(markdown, /原表 36 行，当前范围 34 行/);
  for (const label of ['甲', '乙', '丙']) assert.ok(markdown.includes(`| ${label} |`));
}

async function charts(ask, upload) {
  await beginReadings(ask, upload);
  for (const [text, view] of [
    ['换成直方图，分成 8 个区间', 'histogram'],
    ['横轴为时间，纵轴为读数，按类别画散点图', 'scatter'],
    ['按类别画时间和读数的折线图', 'line'],
    ['按类别和批次画读数均值热图', 'heatmap'],
  ]) {
    const table = (await ask(text)).table;
    assert.deepEqual([table.view, table.matched, table.groupBy], [view, 34, '类别']);
    const { bins, points, cells } = table.plot;
    if (view === 'histogram') assert.equal(bins.length, 8);
    else if (view === 'heatmap')
      assert.equal(
        cells.reduce((sum, c) => sum + c.count, 0),
        34,
      );
    else assert.equal(points.length, 34);
  }
}

// The server emits one JSON line per event. Keep the final reply and verify its
// tool records against the progress events observed on the desktop's SSE route.
async function streamReply(response) {
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const frames = (await response.text()).trim().split(/\r?\n\r?\n/);
  const events = frames.map((frame) => {
    const [name, data] = frame.split(/\r?\n/);
    return { name: name.slice('event: '.length), data: JSON.parse(data.slice('data: '.length)) };
  });
  const last = events.at(-1);
  assert.equal(last.name, 'done', last.data.error);
  const starts = events.filter((event) => event.name === 'tool_start');
  const ends = events.filter((event) => event.name === 'tool_end');
  assert.deepEqual(
    starts.map((event) => event.data.name),
    last.data.trace.map((call) => call.tool),
  );
  assert.deepEqual(
    ends.map((event) => event.data.id),
    starts.map((event) => event.data.id),
  );
  assert.ok(ends.every((event) => event.data.ok));
  return last.data;
}

async function runScenario(origin, directory, scenario) {
  const endpoint = scenario === readings ? '/api/ask/stream' : '/api/ask';

  const turns = [];
  const handles = new Map();
  let state;
  let attachment;
  async function upload(path) {
    const filename = basename(path);
    const bytes = await readFile(new URL(path, import.meta.url));
    const response = await request(origin, '/api/files', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(filename),
      },
      body: bytes,
    });
    const data = await response.json();
    assert.equal(response.status, 200, data.error);
    assert.equal(data.filename, filename);
    assert.ok(data.key);
    attachment = data.key;
    handles.set(data.key, filename);
    if (filename !== 'gb1_course.csv') await writeFile(join(directory, filename), bytes);
  }
  async function ask(text, status = 200) {
    const response = await request(origin, endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ choice: 'offline', useModel: false, text, state, attachment }),
    });
    const data =
      endpoint === '/api/ask/stream' ? await streamReply(response) : await response.json();
    assert.equal(response.status, status, `${text} · ${data.error ?? '返回状态异常'}`);
    const turn = {
      text,
      status: response.status,
      ...(attachment && { filename: handles.get(attachment) }),
      ...data,
    };
    turns.push(turn);
    if (response.ok) {
      assert.equal(data.mode, '本地规则', text);
      assert.ok(data.answer.trim() && data.trace.length, text);
      state = data.state;
      attachment = undefined;
    }
    console.log(
      `[${scenario.name} ${turns.length}] ${text} → ${data.answer?.split('\n')[0] ?? data.error}`,
    );
    return turn;
  }

  await mkdir(directory);
  await scenario(ask, upload);
  const calls = turns.flatMap((turn) => turn.trace ?? []);
  const failures = calls.filter((call) => call.output.error);
  assert.deepEqual(
    failures.map((call) => call.tool),
    scenario === demo ? ['analyze_table'] : [],
  );
  // Replace only session-specific attachment IDs. The CSVs are included for re-upload.
  const json = JSON.stringify(turns, (_, value) => handles.get(value) ?? value, 2);
  await writeFile(join(directory, 'checks.json'), json + '\n');
  const markdown = calls.find((call) => call.output.markdown)?.output.markdown;
  if (markdown) await writeFile(join(directory, 'report.md'), markdown);
  return {
    endpoint,
    turns: turns.length,
    toolCalls: calls.length,
    httpErrors: turns.filter((turn) => turn.status >= 400).length,
    toolErrors: failures.length,
  };
}

async function main(destination) {
  const directory = destination
    ? resolve(destination)
    : await mkdtemp(join(tmpdir(), 'protein-code-demo-'));
  if (destination) await mkdir(directory); // Refuse to mix runs or replace existing evidence.
  const { origin, close } = await startServer({ cli: null, providerStore: { get: () => null } });
  try {
    const workspace = await (await request(origin, '/api/workspace')).json();
    assert.equal(workspace.provider.configured, false);
    assert.deepEqual(workspace.audit.counts, counts);
    assert.deepEqual([workspace.audit.uniqueCount, workspace.audit.zeroCount], [8733, 574]);
    const pdb = await (await request(origin, '/structure/1PGA.pdb')).text();
    const residues = pdb
      .split(/\r?\n/)
      .filter(
        (line) =>
          line.startsWith('ATOM  ') && line.slice(12, 16).trim() === 'CA' && line[21] === 'A',
      )
      .map((line) => [Number(line.slice(22, 26)), line.slice(17, 20)]);
    assert.equal(residues.length, 56);
    assert.deepEqual(
      residues.filter(([site]) => [39, 40, 41, 54].includes(site)),
      [
        [39, 'VAL'],
        [40, 'ASP'],
        [41, 'GLY'],
        [54, 'VAL'],
      ],
    );

    const scenarios = {};
    for (const scenario of [gb1, distribution, demo, readings, charts]) {
      scenarios[scenario.name] = await runScenario(
        origin,
        join(directory, scenario.name),
        scenario,
      );
    }
    for (const filename of ['gb1_course.csv', 'README.md', 'FLIP_LICENSE.txt']) {
      await copyFile(
        new URL('../data/' + filename, import.meta.url),
        join(directory, 'gb1', filename),
      );
    }
    const summary = {
      version: manifest.version,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      mode: 'offline',
      audit: workspace.audit,
      scenarios,
    };
    await writeFile(join(directory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log('全部断言通过（含预期错误处理）。记录目录', directory);
  } finally {
    close();
  }
}

await main(process.argv[2]);
