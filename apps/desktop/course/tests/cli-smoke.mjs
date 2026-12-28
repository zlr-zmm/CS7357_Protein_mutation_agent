// Manual check against the installed CLI and public catalog. No login or task requests.
import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const target = process.argv[2];
const login = '检查 MatVenus CLI 登录状态';
const catalog = 'MatVenus CLI 有哪些工具？';
const labels = { ready: 'CLI 已登录', login_required: 'CLI 未登录' };
const scratch = await mkdtempDisposable(join(tmpdir(), 'protein-cli-'));
const home = homedir();
let app;

function noSecrets(value) {
  const text = JSON.stringify(value);
  const secret =
    /\b(?:mvk_|sk-|Bearer\s+)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY|[\w.+-]+@[\w.-]+\.\w+|"(?:api_?key|access_?token|refresh_?token|authorization|password|email|username|cookie)"\s*:/i;
  assert(!secret.test(text) && !text.includes(home), '响应中可能含有凭据、账号或本地路径。');
}

try {
  app = await _electron.launch({
    executablePath: target ? resolve(target) : electron,
    cwd: root,
    args: [...(target ? [] : [root]), '--user-data-dir=' + join(scratch.path, 'data')],
    env: {
      HOME: home,
      LANG: 'zh_CN.UTF-8',
      TMPDIR: scratch.path,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    },
    chromiumSandbox: true,
    artifactsDir: scratch.path,
    timeout: 25000,
  });
  const page = await app.firstWindow({ timeout: 18000 });
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.setBackgroundThrottling(false);
      window.on('show', () => window.hide());
      window.hide();
    }
  });
  page.setDefaultTimeout(15000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const origin = new URL(page.url()).origin;
  // Guard the outbound request before it reaches the server, even if the default model changes.
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() === 'GET') return route.continue();
    if (req.method() !== 'POST') return route.abort();
    if (
      (['/api/platform/cli', '/api/history/list'].includes(url.pathname) && req.postData() === '{}') ||
      (url.pathname === '/api/matvenus/cli' && req.postData() === '{"force":true}')
    )
      return route.continue();
    if (url.pathname === '/api/ask') {
      const body = req.postDataJSON();
      if (body.useModel === false && body.choice === 'web' && [login, catalog].includes(body.text))
        return route.continue();
    }
    return route.abort();
  });

  async function post(paths, trigger) {
    const allowed = Array.isArray(paths) ? paths : [paths];
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => allowed.some((p) => r.url() === origin + p) && r.request().method() === 'POST',
        { timeout: 90000 },
      ),
      trigger(),
    ]);
    assert.equal(response.status(), 200, allowed.join('|') + ' 请求失败。');
    const data = await response.json();
    noSecrets(data);
    return data;
  }

  const settings = page.locator('#settings');
  await settings.click();
  const panel = page.locator('dialog details.connection');
  assert.equal(await panel.locator('input').count(), 0, 'MatVenus 面板不应包含 API Key 输入框。');
  const refresh = panel.getByRole('button', { name: '刷新', exact: true });
  let checks = 0;
  page.on('request', request => {
    if (request.url() === origin + '/api/platform/cli' || request.url() === origin + '/api/matvenus/cli') checks++;
  });
  async function switchTo(name) {
    await page.locator('dialog').getByRole('button', { name, exact: true }).click();
    await page.locator('dialog').waitFor({ state: 'hidden' });
    await settings.click();
    await panel.waitFor();
  }
  await switchTo('离线工具');
  await panel.locator('summary').click();
  const manual = panel.getByRole('button', { name: '联网检查', exact: true });
  await manual.waitFor();
  assert.match(await panel.innerText(), /尚未检查 CLI 登录状态/);
  assert.equal(checks, 0, '离线展开不应联网');
  const first = await post('/api/platform/cli', () => manual.click());
  assert(Object.hasOwn(labels, first.status));
  await refresh.waitFor();
  assert.equal(checks, 1);
  await switchTo('联网工具');
  assert.match(await panel.locator('summary').innerText(), /联网检查 CLI/);
  let previous;
  for (const button of [panel.locator('summary'), refresh]) {
    const { status, version } = await post(['/api/platform/cli', '/api/matvenus/cli'], () => button.click());
    assert(Object.hasOwn(labels, status), '设置页没有识别本地 CLI 登录状态。');
    assert(
      typeof version === 'string' && /^v?\d{1,4}(?:\.\d{1,4}){1,3}$/.test(version),
      'CLI 版本无效。',
    );
    await panel.locator('.cli-status span').filter({ hasText: labels[status] }).waitFor();
    const rendered = await panel.locator('.cli-status').innerText();
    noSecrets(rendered);
    assert(rendered.includes(version), '设置页未显示 CLI 版本。');
    if (previous) assert.equal(version, previous.version);
    previous = { status, version };
  }
  console.log('设置页及刷新通过', previous.status, previous.version);
  assert.equal(checks, 3);

  await page.locator('dialog #close').click();
  await page.locator('dialog').waitFor({ state: 'hidden' });
  assert.equal((await settings.innerText()).trim(), '联网工具');
  async function ask(text, tool) {
    const input = page.locator('textarea');
    const articles = page.locator('#messages article');
    const index = await articles.count();
    await input.fill(text);
    const data = await post('/api/ask', () => input.press('Enter'));
    assert(data.mode === '联网工具' && !data.usage, '本轮未使用纯联网工具。');
    assert(data.trace?.length === 1 && data.trace[0].tool === tool, '未调用预期工具 ' + tool);
    const output = data.trace[0].output;
    assert(output && !output.error, tool + ' 返回错误。');
    const answer = await articles.nth(index).locator('.answer').filter({ hasText: /\S/ }).innerText();
    noSecrets(answer);
    assert(answer.trim(), '没有显示工具回复。');
    return output;
  }
  const auth = await ask(login, 'matvenus_auth');
  assert(auth.via === 'cli' && Object.hasOwn(labels, auth.status), '未通过 CLI 检查登录状态。');
  assert.equal(auth.status, previous.status, '聊天和设置页的登录状态不一致。');
  const tools = await ask(catalog, 'matvenus_tools');
  assert(['cli', 'public_api'].includes(tools.via), '目录来源无效。');
  if (auth.status === 'login_required') {
    assert.equal(tools.via, 'public_api');
    assert.equal(tools.fallback, true);
    assert.match(await page.locator('#messages article .answer').last().innerText(), /公开 API，未验证账号/);
  }
  assert(Number.isInteger(tools.total) && tools.total > 0, '公开工具目录为空。');
  assert.equal((await page.pageErrors()).length, 0, '界面出现脚本错误。');
  console.log('联网工具通过', auth.status, tools.via, tools.total);
} finally {
  await app?.close();
  await scratch.remove();
}
