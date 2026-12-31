// Development web server uses the same isolated page in a disposable browser.
import { chromium } from 'playwright-core';
import { asset, origin } from './assets.mjs';
export async function run(job, signal) {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const stop = () => browser.close().catch(() => {});
  const timer = setTimeout(stop, 30000);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    signal?.throwIfAborted();
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.route('**/*', async (route) => {
      const response = await asset(route.request().url());
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.goto(origin);
    return JSON.parse(await page.evaluate((p) => window.calculate(p), job));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    await stop();
  }
}
