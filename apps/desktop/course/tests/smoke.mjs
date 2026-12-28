import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const executable = process.argv[2];
const dir = join(root, '.tmp');
await mkdir(dir, { recursive: true });
const output = await mkdtemp(join(dir, executable ? 'smoke-package-' : 'smoke-source-'));
const home = await mkdtemp(join(output, 'profile-'));
console.log('测试输出', output);
let app, page;
try {
  app = await _electron.launch({
    executablePath: executable ? resolve(executable) : electron,
    cwd: root,
    args: [...(executable ? [] : [root]), '--user-data-dir=' + join(home, 'data'),
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'zh_CN.UTF-8' },
    chromiumSandbox: true, acceptDownloads: true, artifactsDir: home, timeout: 25_000,
  });
  page = await app.firstWindow({ timeout: 15_000 });
  page.setDefaultTimeout(12_000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const origin = new URL(page.url()).origin;
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const offline = url.pathname !== '/api/ask' || req.postDataJSON()?.useModel === false;
    return url.origin === origin && offline ? route.continue() : route.abort();
  });
  assert.ok(await app.evaluate(({ app }, folder) => app.getPath('userData').startsWith(folder + '/'), home));
  const shot = name => page.screenshot({ path: join(output, name + '.png'), scale: 'css' });
  const input = page.locator('textarea');
  const articles = page.locator('#messages article');
  async function ask(text) {
    const index = await articles.count();
    await input.fill(text);
    await input.press('Enter');
    const article = articles.nth(index);
    await article.locator('.answer').waitFor();
    assert.equal(await article.locator('.question').textContent(), text);
    return article;
  }

  await input.waitFor();
  assert.equal((await page.locator('#settings').innerText()).trim(), '离线工具');
  assert.equal(await page.locator('.navigation:visible, .result-host, .course-results, #messages').count(), 0);
  await input.fill('');
  await shot('home');

  const comparison = await ask('比较单点和双点突变');
  assert.match(await comparison.locator('.answer').innerText(), /423 条/);
  assert.equal(await comparison.locator('.graph .bar').count(), 4);
  assert.ok(await comparison.locator('.grid span').evaluateAll(ticks =>
    ticks.every(tick => tick.clientHeight <= parseFloat(getComputedStyle(tick).lineHeight) + 1)));
  await shot('comparison');
  const distribution = await ask('比较单点和双点突变的适应度分布');
  assert.equal(await distribution.locator('.bin .bar').count(), 36);
  assert.match(await distribution.locator('.legend').innerText(), /27.*396/s);
  assert.match(await distribution.locator('.grid').innerText(), /%/);
  await shot('distribution');
  const table = await ask('只看双点突变的表格');
  assert.deepEqual(await table.locator('.graph td').allTextContents(), ['2', '396', '1.309', '0.998', '3']);
  const structure = await ask('在参考结构上高亮 39 和 54 位');
  await structure.locator('.mol[data-ready=true] canvas').first().waitFor({ timeout: 25_000 });
  await page.waitForFunction(() => molstar.Viewer.instances[0].plugin.canvas3d.didDraw.value > 0);
  const residues = await page.evaluate(() => {
    const { StructureElement, StructureProperties: p } = molstar.lib.structure;
    const sites = new Set();
    for (const { selection } of molstar.Viewer.instances[0].plugin.managers.structure.selection.entries.values()) {
      StructureElement.Loci.forEachLocation(selection, l => sites.add(p.chain.auth_asym_id(l) + p.residue.auth_seq_id(l)));
    }
    return [...sites].sort();
  });
  assert.deepEqual(residues, ['A39', 'A54']);
  await shot('structure');

  await page.locator('#export').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save-json').click()]);
  const path = join(output, 'session.json');
  await download.saveAs(path);
  const log = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(log.state, { groups: [2], sites: [39, 54], view: 'table' });
  assert.deepEqual(log.turns.map(t => t.trace[0].tool),
    ['summarize_data', 'summarize_data', 'summarize_data', 'show_reference']);
  const report = await ask('按当前范围生成报告');
  if (!(await report.locator('.report-preview').evaluate(el => el.open))) {
    await report.locator('.report-preview summary').click();
  }
  await report.locator('.report-preview table').waitFor();
  assert.match(await report.locator('.report-preview h1').innerText(), /GB1/);
  assert.match(await report.locator('.report-preview tbody').innerText(), /396/);
  const [savedReport] = await Promise.all([
    page.waitForEvent('download'), report.getByRole('button', {name: '保存 Markdown 报告'}).click(),
  ]);
  await savedReport.saveAs(join(output, 'report.md'));
  assert.match(await readFile(join(output, 'report.md'), 'utf8'), /^# GB1 .*\n[\s\S]*\| 2 \| 396 \|/);
  await page.locator('#new').click();
  await page.locator('.conversation.home').waitFor();
  assert.equal(await articles.count(), 0);
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.evaluate(() => molstar.Viewer.instances.length), 0);
  assert.deepEqual(await page.pageErrors(), []);
  console.log('普通聊天、对比图、表格、Mol* 选区、导出 JSON 和新对话通过。');
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(home, { recursive: true, force: true });
}
