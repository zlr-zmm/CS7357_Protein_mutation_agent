// Exercise the real offline refusal, then render a synthetic, explicitly interrupted response.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, mkdtempDisposable } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const executable = process.argv[2];
await mkdir(join(root, '.tmp'), { recursive: true });
const dir = await mkdtemp(join(root, '.tmp/process-'));
const profile = await mkdtempDisposable(join(dir, 'profile-'));
console.log('测试截图目录', dir);

const firstQuestion = '蛋白质P00000的序列是什么，使用ESMFold2预测一下';
const secondQuestion = '演示超时后如何查看处理过程';
const interrupted = {
  mode: 'DeepSeek Flash',
  notice: '本轮运行超时，已停止。',
  answer: '本轮没有形成完整结论。',
  partial: true,
  trace: Array.from({ length: 52 }, (_, i) => ({
    title: '搜索网页',
    tool: 'web_search',
    args: { query: '示例 ' + (i + 1) },
    output: {
      results: [{ title: '演示', snippet: '仅供查看的长文。'.repeat(35) + 'x'.repeat(350) }],
    },
  })),
  usage: { input: 151000, output: 793, total: 151793 },
};

let app, page;
const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), scale: 'css' });
try {
  app = await _electron.launch({
    executablePath: executable ? resolve(executable) : electron,
    cwd: root,
    args: [
      ...(executable ? [] : [root]),
      '--user-data-dir=' + join(profile.path, 'data'),
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
    env: {
      HOME: profile.path,
      CFFIXED_USER_HOME: profile.path,
      TMPDIR: profile.path,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      LANG: 'zh_CN.UTF-8',
    },
    chromiumSandbox: true,
    artifactsDir: profile.path,
    timeout: 25000,
  });
  page = await app.firstWindow({ timeout: 15000 });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    win.on('show', () => win.hide());
    win.hide();
  });
  page.setDefaultTimeout(12000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const origin = new URL(page.url()).origin;
  let requests = 0;
  let blocked = 0;
  await page.route('**/*', (route) => {
    const request = route.request();
    const { origin: site, pathname } = new URL(request.url());
    if (site === origin) {
      if (request.method() === 'GET' || pathname === '/api/history/list') return route.continue();
      if (request.method() === 'POST' && pathname === '/api/ask') {
        const { text, state, useModel, choice } = request.postDataJSON();
        if (useModel === false && choice !== 'web') {
          if (requests === 0 && text === firstQuestion) {
            requests++;
            return route.continue();
          }
          if (requests === 1 && text === secondQuestion) {
            requests++;
            return route.fulfill({ json: { ...interrupted, state } });
          }
        }
      }
    }
    blocked++;
    return route.abort();
  });
  const input = page.locator('textarea');
  const messages = page.locator('#messages article');
  await input.waitFor();
  assert.equal((await page.locator('#settings').innerText()).trim(), '离线工具');
  async function ask(text) {
    const row = messages.nth(await messages.count());
    await input.fill(text);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/ask'),
      input.press('Enter'),
    ]);
    assert.equal(response.status(), 200);
    await row.locator('.answer').filter({ hasText: /\S/ }).waitFor();
    return { row, data: await response.json() };
  }

  const first = await ask(firstQuestion);
  assert.deepEqual(first.data.trace, []);
  assert(!first.data.usage);
  assert(first.data.answer.length <= 240, '离线提示过长。');
  assert.match(
    await first.row.locator('.answer').innerText(),
    /(?:未|没有|无法|不能|不会|不支持)[^。\n]{0,16}提交/,
  );
  assert.equal(await first.row.locator('details.trace').count(), 0);

  const { row } = await ask(secondQuestion);
  assert.equal((await row.locator('.answer').innerText()).trim(), interrupted.answer);
  await row.getByText(interrupted.notice, { exact: true }).waitFor();
  const trace = row.locator('details.trace');
  const summary = trace.locator(':scope > summary');
  const steps = trace.locator('details.trace-step');
  await summary.waitFor();
  assert.match(await summary.innerText(), /处理过程/);
  assert.match(await summary.innerText(), /\b52\b/);
  assert(
    await row.evaluate((article) => {
      const trace = article.querySelector('details.trace');
      const answer = article.querySelector('.answer');
      return Boolean(trace.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
    '处理过程应出现在回答正文前。',
  );
  assert.equal(await trace.evaluate((node) => node.open), false);
  assert.equal(await trace.locator('pre:visible').count(), 0);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await shot('collapsed');

  await summary.click();
  await steps.nth(51).waitFor({ state: 'attached' });
  assert.equal(await steps.count(), 52);
  assert.equal(await trace.locator('details.trace-step[open]').count(), 0);
  assert(await trace.locator('pre').evaluateAll((nodes) => nodes.every((n) => !n.textContent)));
  await shot('steps');
  const firstStep = steps.first();
  const stepSummary = firstStep.locator(':scope > summary');
  await stepSummary.click();
  await firstStep.locator('pre').filter({ hasText: '仅供查看的长文' }).first().waitFor();
  assert.match(await firstStep.innerText(), /示例 1/);
  await summary.scrollIntoViewIfNeeded();
  await shot('expanded');

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 680));
  await page.waitForFunction(() => innerWidth <= 720);
  assert(
    await page
      .locator('html, body, #messages, #messages article, .trace, .trace-list, .trace-step, .trace pre, .answer')
      .evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
    '窄窗口出现横向溢出。',
  );
  await shot('narrow');
  await stepSummary.click();
  assert.equal(await firstStep.evaluate((node) => node.open), false);
  await summary.click();
  assert.equal(await trace.evaluate((node) => node.open), false);
  assert.equal(await trace.locator('pre:visible').count(), 0);

  // Keep this assertion independent of the user's clipboard and foreground application.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.__copied = text;
        },
      },
    });
  });
  await row.getByRole('button', { name: '复制回复', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__copied), interrupted.answer);
  assert.equal(requests, 2);
  assert.equal(blocked, 0, '检测到预期之外的请求。');
  assert.deepEqual(await page.pageErrors(), []);
  console.log('离线提示、模拟超时、52 步处理过程、复制正文和窄窗口检查通过。');
} catch (error) {
  if (page && !page.isClosed()) await shot('failure').catch(() => {});
  throw error;
} finally {
  await app?.close();
  await profile.remove();
}
