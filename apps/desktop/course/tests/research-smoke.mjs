// Explicit opt-in integration check. Uses public databases directly, no credentials or inference.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const executable = process.argv[2];
await mkdir(join(root, '.tmp'), { recursive: true });
const output = await mkdtemp(join(root, '.tmp/research-'));
const home = await mkdtemp(join(output, 'profile-'));
console.log('测试输出', output);
let app, page;
const shot = (name) => page.screenshot({ path: join(output, name + '.png'), scale: 'css' });
try {
  app = await _electron.launch({
    executablePath: executable ? resolve(executable) : electron,
    cwd: root,
    args: [...(executable ? [] : [root]), '--user-data-dir=' + join(home, 'data')],
    env: {
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: home,
      PATH: process.env.PATH,
      LANG: 'zh_CN.UTF-8',
    },
    chromiumSandbox: true,
    acceptDownloads: true,
    artifactsDir: home,
    timeout: 25000,
  });
  page = await app.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(15000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const origin = new URL(page.url()).origin;
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    return url.origin === origin &&
      (url.pathname !== '/api/ask' || req.postDataJSON()?.useModel === false)
      ? route.continue()
      : route.abort();
  });
  const input = page.locator('textarea');
  const articles = page.locator('#messages article');
  const upload = page.locator('input[type=file]');
  async function ask(text) {
    const index = await articles.count();
    await input.fill(text);
    const response = page.waitForResponse((r) => r.url() === origin + '/api/ask', {
      timeout: 90000,
    });
    await input.press('Enter');
    const json = await (await response).json();
    const row = articles.nth(index);
    assert(!json.error, json.error);
    assert(!json.trace.some((entry) => entry.output.error), json.answer);
    await row.locator('.answer').waitFor();
    console.log(
      text,
      json.trace.map((t) => t.tool),
      json.structure?.id || '',
    );
    return { row, json };
  }
  async function ready(row) {
    await row.locator('.mol[data-ready=true] canvas').first().waitFor({ timeout: 25000 });
    await row.locator('.stage').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const canvas = molstar.Viewer.instances.at(-1)?.plugin.canvas3d;
      return (
        canvas?.reprCount.value > 0 &&
        canvas.boundingSphereVisible.radius > 0 &&
        canvas.didDraw.value > 0
      );
    });
    // Early WebGL frames can have only the white background and the axes.
    const deadline = Date.now() + 6000;
    do {
      const screenshot = await row.locator('.stage').screenshot({ scale: 'css' });
      const pixels = await app.evaluate(({ nativeImage }, encoded) => {
        const bytes = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64')).toBitmap();
        let colored = 0;
        for (let i = 0; i < bytes.length; i += 4) {
          if (Math.max(...bytes.subarray(i, i + 3)) - Math.min(...bytes.subarray(i, i + 3)) > 32)
            colored++;
        }
        return colored;
      }, screenshot.toString('base64'));
      if (pixels > 1500) return;
    } while (Date.now() < deadline);
    assert.fail('画布未显示结构。');
  }
  const sites = () =>
    page.evaluate(() => {
      const { StructureElement, StructureProperties: p } = molstar.lib.structure;
      const values = new Set();
      for (const { selection } of molstar.Viewer.instances
        .at(-1)
        .plugin.managers.structure.selection.entries.values()) {
        StructureElement.Loci.forEachLocation(selection, (l) =>
          values.add(p.chain.auth_asym_id(l) + p.residue.auth_seq_id(l)),
        );
      }
      return [...values].sort();
    });
  await input.waitFor();
  await page.locator('#settings').click();
  await page.getByRole('button', { name: '联网工具', exact: true }).click();
  const first = await ask('介绍一下 P04040');
  assert.equal(first.json.trace[0].output.accession, 'P04040');
  assert.equal(first.json.trace[0].output.length, 527);
  const second = await ask('你去下载啊');
  assert.equal(second.json.structure.accession, 'P04040');
  assert.equal(second.json.structure.source, 'RCSB PDB');
  assert(second.json.structure.chains.includes('B'));
  await ready(second.row);
  await shot('experimental');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    second.row.locator('.structure-file a[download]').click(),
  ]);
  const path = join(output, 'coordinates.cif');
  await download.saveAs(path);
  const bytes = await readFile(path);
  assert.match(
    bytes.toString('utf8', 0, 80).toUpperCase(),
    new RegExp('DATA_' + second.json.structure.id),
  );
  assert.equal(
    bytes.length,
    await page.evaluate(
      async (url) => (await (await fetch(url)).arrayBuffer()).byteLength,
      second.json.structure.path,
    ),
  );
  console.log('保存成功', download.suggestedFilename(), bytes.length, 'bytes');
  const third = await ask('只看 B 链，高亮第 60 位');
  await ready(third.row);
  assert.deepEqual(await sites(), ['B60']);
  assert.equal(third.json.structure.path, second.json.structure.path);
  await shot('chain-b');
  const prediction = await ask('换成 AlphaFold 预测模型');
  assert.equal(prediction.json.structure.predicted, true);
  assert.equal(prediction.json.structure.accession, 'P04040');
  await ready(prediction.row);
  await shot('predicted');
  await page.locator('#new').click();
  await upload.setInputFiles(path);
  await page.locator('.attachment').waitFor();
  const local = await ask('显示 A 链并标记 60 位');
  await ready(local.row);
  assert.deepEqual(await sites(), ['A60']);
  assert.equal(local.json.structure.source, '本地文件');
  await upload.setInputFiles({
    name: '测试记录.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('类别,数值\n甲,0\n甲,6\n乙,-2\n乙,NA\n'),
  });
  await page.locator('.attachment').getByText('测试记录.csv').waitFor();
  const table = await ask('按类别统计数值');
  assert.deepEqual(
    table.json.table.groups.map((r) => r.mean),
    [3, -2],
  );
  assert.equal(await table.row.locator('.file-table tbody tr').count(), 2);
  await shot('groups');
  await page.getByRole('button', { name: '移除附件' }).click();
  const literature = await ask('查文献 human catalase');
  assert(literature.json.trace[0].output.results.length > 0);
  const web = await ask('搜索 catalase');
  assert(web.json.trace[0].output.results.some((r) => /catalase/i.test(r.title)));
  const pageData = await ask('读取 https://en.wikipedia.org/wiki/Catalase');
  assert.match(pageData.json.trace[0].output.text, /catalase/i);
  await page.locator('#new').click();
  await page.locator('.conversation.home').waitFor();
  assert.deepEqual(await page.pageErrors(), []);
  console.log('在线查库、追问下载、链与位点、预测结构、附件、分组、文献和网页均通过。');
} catch (error) {
  if (page && !page.isClosed()) {
    console.log(
      await page
        .locator('.stage p,.error,.alert')
        .allTextContents()
        .catch(() => []),
    );
    await shot('failure').catch(() => {});
  }
  throw error;
} finally {
  await app?.close();
  await rm(home, { recursive: true, force: true });
}
