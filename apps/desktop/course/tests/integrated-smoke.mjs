// Default tests use a fresh local profile. --live exercises a configured self-hosted/BYOK API via PROTEIN_API_* env vars.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const live = process.argv.includes('--live');
const target = process.argv.slice(2).find((s) => !s.startsWith('--'));
const scratch = await mkdtemp(join(tmpdir(), 'protein-ui-'));
const dir = process.env.EVIDENCE_DIR ? resolve(process.env.EVIDENCE_DIR) : join(scratch, 'checks');
await mkdir(dir, { recursive: true });
const profile = join(scratch, 'data');
const synth =
  '编号,类别,时间,读数,批次\n' +
  Array.from({ length: 36 }, (_, i) =>
    [
      'R' + String(i + 1).padStart(2, '0'),
      ['甲', '乙', '丙'][i % 3],
      Math.floor(i / 3) + 1,
      i === 0
        ? '0'
        : i === 11
        ? 'NA'
        : (((i % 3) + 1) * 2 + Math.sin(i * 0.6) + Math.floor(i / 3) * 0.4).toFixed(2),
      'B' + ((Math.floor(i / 3) % 4) + 1),
    ].join(','),
  ).join('\n');
const values = synth
  .trim()
  .split('\n')
  .slice(1)
  .map((l) => l.split(','));
const checks = [];
let app, p;
console.log(dir);
async function start() {
  app = await _electron.launch({
    executablePath: target ? resolve(target) : electron,
    cwd: root,
    args: [...(target ? [] : [root]), '--user-data-dir=' + profile],
    env: {
      HOME: live ? process.env.HOME : scratch,
      ...(live
        ? {
            PROTEIN_API_KEY: process.env.PROTEIN_API_KEY ?? '',
            PROTEIN_API_BASE_URL: process.env.PROTEIN_API_BASE_URL ?? '',
            PROTEIN_API_MODEL: process.env.PROTEIN_API_MODEL ?? '',
            PROTEIN_API_PROTOCOL: process.env.PROTEIN_API_PROTOCOL ?? 'openai',
          }
        : { CFFIXED_USER_HOME: scratch }),
      LANG: 'zh_CN.UTF-8',
      TMPDIR: scratch,
      PATH: process.env.PATH,
    },
    chromiumSandbox: true,
    acceptDownloads: true,
    artifactsDir: scratch,
    timeout: 25000,
  });
  p = await app.firstWindow({ timeout: 18000 });
  p.setDefaultTimeout(13000);
  await p.locator('textarea').waitFor();
  const modeText = (await p.locator('#settings').innerText()).trim();
  if (live) assert.ok(modeText && modeText !== '离线工具' && modeText !== '联网工具');
  else assert.equal(modeText, '离线工具');
}
async function shot(id, element) {
  if (element) await element.evaluate((n) => n.scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(260);
  await p.screenshot({ path: join(dir, id + '.png'), scale: 'css' });
}
async function ask(text) {
  const inBox = p.locator('textarea');
  await inBox.fill(text);
  const [r] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/api/ask') || r.url().endsWith('/api/ask/stream'), { timeout: 120000 }),
    inBox.press('Enter'),
  ]);
  const contentType = r.headers()['content-type'] || '';
  let data;
  if (contentType.includes('text/event-stream')) {
    const raw = await r.text();
    const frames = raw.split(/\r?\n\r?\n/);
    for (const frame of frames) {
      if (frame.includes('event: done')) {
        const line = frame.split(/\r?\n/).find((l) => l.startsWith('data:'));
        if (line) data = JSON.parse(line.slice(5).trim());
      } else if (frame.includes('event: error') && !data) {
        const line = frame.split(/\r?\n/).find((l) => l.startsWith('data:'));
        if (line) data = JSON.parse(line.slice(5).trim());
      }
    }
  } else {
    data = await r.json();
  }
  const a = p.locator('#messages article').last();
  await a.locator('.answer,.error').first().waitFor();
  console.log(
    text,
    r.status(),
    data.mode,
    data.trace?.map((x) => x.tool).join(','),
    data.table?.matched ?? data.summary?.count,
    data.table?.view || '',
    data.notice ?? '',
  );
  assert(r.ok(), data.error);
  checks.push({
    text,
    mode: data.mode,
    usage: data.usage,
    notice: data.notice,
    answer: data.answer,
    trace: data.trace,
    state: data.state,
    preview: data.preview,
  });
  await writeFile(
    join(dir, 'checks.json'),
    JSON.stringify(
      checks,
      (key, value) => (['file', 'path', 'selected'].includes(key) ? undefined : value),
      2,
    ),
  );
  if (live && !text.includes('开放平台')) assert.ok(data.mode && !['本地规则', '联网工具'].includes(data.mode));
  return { data, a };
}
async function download(loc, name) {
  const [dl] = await Promise.all([p.waitForEvent('download'), loc.click()]);
  await dl.saveAs(join(dir, name));
  return readFile(join(dir, name));
}
async function menu() {
  await p.locator('#export').click();
}
async function attach(item) {
  const [res] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/api/files')),
    p.locator('input[type=file]').setInputFiles(item),
  ]);
  assert.equal(res.status(), 200);
  await p.locator('.attachment').waitFor();
}
try {
  await start();
  if (!live) {
    const first = await ask('比较单点和双点突变的适应度分布');
    assert.equal(first.data.summary.count, 423);
    await download(first.a.getByRole('button', { name: 'SVG', exact: true }), 'case.svg');
    await download(first.a.getByRole('button', { name: 'PNG', exact: true }), 'case.png');
    const only = await ask('只看双点突变且排除零值，画箱线图');
    assert.equal(only.data.table.matched, 393);
    assert.equal(only.data.table.zeroCount, 0);
    await shot('case-filter', only.a.locator('.file-table'));
    const peek = await ask('只看三点组，保持原范围不变');
    assert.equal(peek.data.preview, true);
    assert.deepEqual(peek.data.state, only.data.state);
    const restored = await ask('恢复零值，换成表格');
    assert.equal(restored.data.table.matched, 396);
    const bySite = await ask('按第 40 位不同残基分组统计，显示箱线图');
    assert.equal(bySite.data.table.groups.length, 20);
    assert.equal(
      bySite.data.table.groups.reduce((n, g) => n + g.count, 0),
      396,
    );
    const lookup = await ask('课程表是否收录 VDGV 和 ADGV？');
    assert.equal(lookup.data.trace[0].output.matched, 1);
    assert.deepEqual(lookup.data.trace[0].output.missing, ['ADGV']);
    await p.locator('#new').click();
    await attach(join(root, 'data', 'gb1_course.csv'));
    const group = await ask('按 n_mutations 分组统计 fitness');
    assert.deepEqual(
      group.data.table.groups.map((g) => g.count),
      [1, 27, 396, 2566, 5743],
    );
    assert.equal((await ask('只看双点突变')).data.table.matched, 396);
    await p.locator('#new').click();
  }
  await writeFile(join(dir, 'readings.csv'), synth);
  await attach(join(dir, 'readings.csv'));
  const initial = await ask('按类别分组统计读数，画柱状图，简要说明缺失和零值。');
  assert.deepEqual(
    initial.data.table.groups.map((g) => g.count),
    [12, 12, 11],
  );
  await initial.a.locator('svg.figure-svg').waitFor();
  await shot('bar', initial.a.locator('.file-table'));
  assert.match(initial.data.answer, /\| 丙 \| 12 \| 11 \| 1 \| 0 \| 0 \|/);
  const firstGraph = initial.a.locator('.file-table');
  const firstCsv = await download(firstGraph.getByRole('button', { name: 'CSV', exact: true }), 'bar-export.csv');
  assert.match(firstCsv.toString(), /"丙",12,11,/);
  await firstGraph.getByRole('button', { name: '统计表' }).click();
  const third = firstGraph.locator('tbody tr').filter({ hasText: '丙' });
  assert.deepEqual((await third.locator('td,th').allTextContents()).slice(0, 3), ['丙', '12', '11']);
  await shot('counts', firstGraph);
  const next = await ask('排除零值后，保持原分组，改成箱线图。');
  assert.equal(next.data.table.matched, 34);
  assert.equal(next.data.table.view, 'box');
  await shot('box', next.a.locator('.file-table'));
  if (live) {
    const preview = await ask('只看类别为乙，保持当前范围不变，画读数直方图。');
    assert.equal(preview.data.table.matched, 12);
    assert.deepEqual(preview.data.state, next.data.state);
    await shot('preview', preview.a.locator('.file-table'));
    const rpt = await ask('按当前范围生成报告');
    assert.match(rpt.data.trace.at(-1).output.markdown, /当前范围 34 行/);
    await menu();
    await download(p.locator('#save-json'), 'session.json');
    await p.locator('#new').click();
    await p.locator('#settings').click();
    await p.getByRole('button', { name: '联网工具' }).click();
    const info = await ask('开放平台有哪些工具？');
    assert(info.data.trace[0].output.total > 0);
    console.log('public catalog', info.data.trace[0].output.total);
  } else {
    for (const [q, v] of [
      ['换成直方图，分成 8 个区间', 'histogram'],
      ['横轴为时间，纵轴为读数，按类别画散点图', 'scatter'],
      ['按类别画时间和读数的折线图', 'line'],
      ['按类别和批次画读数均值热图', 'heatmap'],
    ]) {
      const { data, a } = await ask(q);
      assert.equal(data.table.view, v);
      assert.equal(data.table.matched, 34);
      const graph = a.locator('.file-table');
      await graph.locator('.figure-svg').waitFor();
      await shot(v, graph);
      // Choose an actual interactive element, including the transparent target above bars.
      const hit = graph.locator(v === 'histogram' ? 'svg g.mark rect[fill="transparent"]'
        : v === 'heatmap' ? 'svg g.mark' : 'svg circle[data-tip]').first();
      const label = await hit.evaluate(n => n.closest('[data-tip]')?.getAttribute('data-tip'));
      assert.ok(label);
      const tooltip = graph.getByRole('tooltip');
      await hit.hover();
      await tooltip.waitFor({ timeout: 2500 });
      assert.equal(await tooltip.textContent(), label);
      for (const format of ['svg', 'png', 'csv']) {
        const content = await download(
          graph.getByRole('button', { name: format.toUpperCase(), exact: true }),
          v + '-export.' + format,
        );
        if (format === 'png') assert.equal(content.subarray(1, 4).toString(), 'PNG');
        if (format === 'svg') assert.match(content.toString(), /<svg/);
        if (format === 'csv') assert.match(content.toString(), /中位数/);
      }
      await graph.getByRole('button', { name: '统计表' }).click();
      assert.equal(await graph.locator('tbody tr').count(), 3);
    }
    await menu();
    await p.getByText('生成 Markdown 报告', { exact: true }).click();
    const a = p.locator('#messages article').last();
    if (!(await a.locator('.report-preview').evaluate(el => el.open))) {
      await a.locator('.report-preview summary').click();
    }
    const md = await download(a.getByRole('button', { name: '保存 Markdown 报告' }), 'report.md');
    assert.match(md.toString(), /当前范围 34 行/);
    await menu();
    await p.locator('#save-local').click();
    await p.locator('#save-local').filter({ hasText: '已保存' }).waitFor();
    await p.locator('#close').click();
    await menu();
    const session = JSON.parse(await download(p.locator('#save-json'), 'session.json'));
    assert.equal(session.dataset, 'readings.csv');
    assert(!JSON.stringify(session).includes('localFile'));
    assert.equal((await p.pageErrors()).length, 0);
    await app.close();
    await start();
    await p.getByRole('button', { name: '展开侧栏' }).click();
    await p.locator('.sessions').last().locator('button').first().click();
    await p.locator('.prompt-block .notice').waitFor();
    assert.equal(await p.locator('.file-table').count(), 6);
    await shot('restored', p.locator('.file-table').last());
  }
  assert.equal((await p.pageErrors()).length, 0);
  console.log('verified', checks.length, 'turns');
} catch (e) {
  if (p && !p.isClosed()) await shot('failure').catch(() => {});
  throw e;
} finally {
  await app?.close();
}
