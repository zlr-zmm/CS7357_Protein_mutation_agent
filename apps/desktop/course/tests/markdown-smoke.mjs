import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const executable = process.argv[2];
await mkdir(join(root, '.tmp'), { recursive: true });
const dir = await mkdtemp(join(root, '.tmp/markdown-'));
const home = await mkdtemp(join(dir, 'profile-'));
console.log('测试输出', dir);
const markdown = [
  '## 统计摘要',
  '',
  '**两组数据**，字段为 `value`，样本量 $n=12$。',
  '',
  '- 核对记录',
  '- 查看均值',
  '',
  '> 示例数值仅用于排版测试。',
  '',
  '| 组别 | 数量 |',
  '| --- | ---: |',
  '| 甲组 | 12 |',
  '',
  '```python',
  'print(12)',
  '```',
  '',
  '$$',
  '\\bar{x}=\\frac{1}{n}\\sum_{i=1}^n x_i',
  '$$',
  '',
  '[来源](https://example.org/) [不安全](javascript:alert(1))',
  '',
  '<script>window.__markdownProbe = 1</script>',
  '',
  '<img src="data:," onerror="window.__markdownProbe = 2">',
  '',
  '![外部图片](https://example.invalid/mock.png)',
].join('\n');
const wide = [
  '| ' + Array.from({ length: 16 }, (_, i) => '数据列' + i).join(' | ') + ' |',
  '| --- '.repeat(16) + '|',
  '| 1234567890 '.repeat(16) + '|',
  '',
  '```text',
  '0123456789'.repeat(45),
  '```',
].join('\n');

let app, page;
try {
  app = await _electron.launch({
    executablePath: executable ? resolve(executable) : electron,
    cwd: root,
    args: [
      ...(executable ? [] : [root]),
      '--user-data-dir=' + join(home, 'data'),
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
    env: {
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: home,
      PATH: process.env.PATH,
      LANG: 'zh_CN.UTF-8',
    },
    chromiumSandbox: true,
    artifactsDir: home,
    timeout: 25_000,
  });
  page = await app.firstWindow({ timeout: 15_000 });
  page.setDefaultTimeout(10_000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const origin = new URL(page.url()).origin;
  const external = [];
  const replies = [markdown, wide];
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (url.pathname !== '/api/ask') return route.continue();
    const { state, useModel } = req.postDataJSON();
    if (useModel !== false || !replies.length) return route.abort();
    return route.fulfill({
      json: { answer: replies.shift(), state, trace: [], mode: '本地排版测试' },
    });
  });
  const input = page.locator('textarea');
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), scale: 'css' });
  async function ask(text) {
    const answers = page.locator('#messages article .answer');
    const next = answers.nth(await answers.count());
    await input.fill(text);
    await input.press('Enter');
    await next.locator('table').first().waitFor();
    await next.locator('pre code').first().waitFor();
    return next;
  }

  await input.waitFor();
  assert.equal(await page.title(), 'Protein code');
  assert.equal((await page.locator('#settings').innerText()).trim(), '离线工具');
  const body = await ask('显示 Markdown 示例');
  await body.locator('.katex-display .katex').waitFor();
  await body.locator('p span.math .katex').waitFor();
  assert.equal(await body.locator('p span.math annotation').textContent(), 'n=12');
  await body.locator('pre code span').first().waitFor();
  const colors = await body
    .locator('pre code span')
    .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).color));
  assert.ok(new Set(colors).size > 1, 'Python 代码未着色');
  for (const [selector, text] of [
    ['h2', '统计摘要'],
    ['strong', '两组数据'],
    ['ul > li', '查看均值'],
    ['blockquote', '排版测试'],
    ['td', '甲组'],
    ['p code', 'value'],
    ['pre code', 'print(12)'],
  ]) {
    await body.locator(selector).filter({ hasText: text }).first().waitFor();
  }
  assert.equal(await body.locator('script, [onerror], [onload], img[src^="http"]').count(), 0);
  assert.equal(await body.locator('a[href="https://example.org/"]').count(), 1);
  assert.equal(await body.locator('a[href^="javascript:"]').count(), 0);
  assert.equal(await page.evaluate(() => window.__markdownProbe), undefined);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await shot('markdown');
  // Capture copy actions inside the isolated test without touching the OS clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.__copied = text;
        },
      },
    });
  });
  await body.getByRole('button', { name: '复制代码' }).click();
  assert.equal((await page.evaluate(() => window.__copied)).trim(), 'print(12)');
  await page.getByRole('button', { name: '复制回复' }).click();
  assert.equal(await page.evaluate(() => window.__copied), markdown);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 680));
  await page.waitForFunction(() => innerWidth <= 720);
  const second = await ask('显示宽表和长代码');
  assert.equal(await second.locator('th').count(), 16);
  await shot('narrow');
  assert.ok(
    await page
      .locator('html, body, #messages, #messages article, .answer')
      .evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
    '窄窗口出现横向溢出',
  );
  assert.deepEqual(external, []);
  assert.deepEqual(await page.pageErrors(), []);
  console.log('Markdown、公式、代码、外部资源隔离和窄窗口检查通过。');
} catch (error) {
  if (page && !page.isClosed())
    await page.screenshot({ path: join(dir, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(home, { recursive: true, force: true });
}
