import { WebContentsView, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { asset, origin } from './assets.mjs';

function createPage() {
  const partition = session.fromPartition('python-' + randomUUID(), { cache: false });
  partition.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  partition.setPermissionCheckHandler(() => false);
  partition.webRequest.onBeforeRequest((req, cb) => cb({ cancel: !req.url.startsWith(origin + '/') }));
  partition.protocol.handle('https', (req) => asset(req.url));
  const view = new WebContentsView({
    webPreferences: {
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
      devTools: false,
    },
  });
  const wc = view.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event) => event.preventDefault());
  const ready = wc.loadURL(origin + '/');
  ready.catch(() => {});
  return {
    ready,
    view,
    close() {
      if (!wc.isDestroyed()) wc.close();
      partition.protocol.unhandle('https');
      partition.clearStorageData().catch(() => {});
    },
  };
}

export function createRuntime() {
  let idle, timer;
  const prewarm = () => {
    if (!idle) idle = createPage();
    clearTimeout(timer);
    timer = setTimeout(() => {
      idle?.close();
      idle = undefined;
    }, 60000);
  };
  const run = async (job, signal) => {
    signal?.throwIfAborted();
    const page = idle ?? createPage();
    idle = undefined;
    clearTimeout(timer);
    let timeout, abort;
    try {
      const json = await Promise.race([
        page.ready.then(() =>
          page.view.webContents.executeJavaScript('window.calculate(' + JSON.stringify(job) + ')')
        ),
        new Promise((_, reject) => {
          abort = () => reject(Error('已停止计算'));
          signal?.addEventListener('abort', abort, { once: true });
          timeout = setTimeout(() => reject(Error('Python 执行超时，请缩小数据或分块计算')), 30000);
        }),
      ]);
      return JSON.parse(json);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      page.close();
      // Preheat a clean page while the model reasons about this step.
      if (!signal?.aborted && !idle) prewarm();
    }
  };
  return { run, prewarm };
}
