const { app, BrowserWindow, Menu, session, dialog, shell, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { installPermissionHandler } = require('./dist/permissions.cjs');
const { productName } = require('./package.json');

app.setName(productName);
let win, server;
let quitting = false;

if (!app.commandLine.hasSwitch('user-data-dir'))
  app.setPath('userData', path.join(app.getPath('appData'), productName));

const TRUSTED_DOMAINS = new Set([
  'uniprot.org',
  'www.uniprot.org',
  'rest.uniprot.org',
  'rcsb.org',
  'www.rcsb.org',
  'doi.org',
  'europepmc.org',
  'www.ebi.ac.uk',
  'alphafold.ebi.ac.uk',
  'pubmed.ncbi.nlm.nih.gov',
  'open.matvenus.com',
  'elifesciences.org',
  'github.com',
  'en.wikipedia.org',
  'zh.wikipedia.org',
]);

function isTrustedScientificHost(hostname) {
  const h = hostname.toLowerCase();
  if (TRUSTED_DOMAINS.has(h)) return true;
  for (const domain of ['uniprot.org', 'rcsb.org', 'ebi.ac.uk', 'ncbi.nlm.nih.gov', 'europepmc.org', 'matvenus.com']) {
    if (h === domain || h.endsWith('.' + domain)) return true;
  }
  return false;
}

function windowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowBounds() {
  const defaults = { width: 1140, height: 810 };
  try {
    const raw = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
    const width = Math.max(720, Math.min(2400, Number(raw.width) || defaults.width));
    const height = Math.max(550, Math.min(1600, Number(raw.height) || defaults.height));
    const bounds = { width, height };
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const display = screen.getDisplayMatching({ x: raw.x, y: raw.y, width, height });
      const area = display.workArea;
      bounds.x = Math.max(area.x, Math.min(area.x + area.width - 200, raw.x));
      bounds.y = Math.max(area.y, Math.min(area.y + area.height - 150, raw.y));
    }
    return { bounds, maximized: Boolean(raw.maximized) };
  } catch {
    return { bounds: defaults, maximized: false };
  }
}

function saveWindowBounds(targetWin) {
  if (!targetWin || targetWin.isDestroyed()) return;
  try {
    const maximized = targetWin.isMaximized();
    const bounds = maximized ? targetWin.getNormalBounds() : targetWin.getBounds();
    fs.writeFileSync(
      windowStatePath(),
      JSON.stringify({ ...bounds, maximized }, null, 2),
      { mode: 0o600 },
    );
  } catch {
    // Non-fatal persistence error
  }
}

function createWindow() {
  const { bounds, maximized } = loadWindowBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 720,
    minHeight: 550,
    title: productName,
    backgroundColor: '#ffffff',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 19, y: 19 },
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // Expose a clean desktop marker in UA so CSS can apply macOS traffic-light clearance only in Electron
  win.webContents.setUserAgent(win.webContents.getUserAgent() + ' ProteinCodeDesktop');

  let saveTimer;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowBounds(win), 300);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('close', () => saveWindowBounds(win));
  win.on('closed', () => {
    clearTimeout(saveTimer);
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const link = URL.parse(url);
    if (
      link &&
      ['https:', 'http:'].includes(link.protocol) &&
      !link.username &&
      !link.password
    ) {
      if (isTrustedScientificHost(link.hostname)) {
        void shell.openExternal(link.href).catch(() => dialog.showErrorBox(productName, '无法打开该链接。'));
      } else {
        void dialog
          .showMessageBox(win, {
            type: 'question',
            message: `在浏览器中打开 ${link.host}？`,
            detail: link.href,
            buttons: ['取消', '打开链接'],
            defaultId: 0,
            cancelId: 0,
          })
          .then(({ response }) => {
            if (response === 1) return shell.openExternal(link.href);
          })
          .catch(() => dialog.showErrorBox(productName, '无法打开该链接。'));
      }
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.once('ready-to-show', () => {
    if (maximized) win.maximize();
    win.show();
  });
  void win.loadURL(server.origin);
  return win;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!win) {
      if (server) createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('activate', () => {
    if (!win && server) createWindow();
    else if (win) win.show();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || quitting) app.quit();
  });
  app.on('will-quit', () => server?.close());
  app
    .whenReady()
    .then(async () => {
      const { startLocalServer } = await import('./server.mjs');
      const { createHistory } = await import('./history.mjs');
      const { localFlash } = await import('./runtime/qoder.mjs');
      const { createRuntime } = await import('./runtime/electron.mjs');
      server = await startLocalServer({
        runtime: createRuntime(),
        flash: localFlash(app.getPath('home')),
        history: createHistory(path.join(app.getPath('userData'), 'SavedChats')),
        configDir: app.getPath('userData'),
      });
      installPermissionHandler(session.defaultSession);
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          ...(process.platform === 'darwin' ? [{ role: 'appMenu', label: productName }] : []),
          {
            label: '文件',
            submenu: [
              {
                label: '新建对话',
                accelerator: 'CmdOrCtrl+N',
                click: () => win?.webContents.executeJavaScript("document.getElementById('new')?.click()").catch(() => {}),
              },
              { type: 'separator' },
              { role: 'close' },
            ],
          },
          { role: 'editMenu' },
          {
            label: '视图',
            submenu: [
              { role: 'reload' },
              { role: 'forceReload' },
              { role: 'toggleDevTools' },
              { type: 'separator' },
              { role: 'resetZoom' },
              { role: 'zoomIn' },
              { role: 'zoomOut' },
              { type: 'separator' },
              { role: 'togglefullscreen' },
            ],
          },
          { role: 'windowMenu' },
        ]),
      );
      createWindow();
    })
    .catch((err) => {
      const detail = err instanceof Error && err.message ? `\n\n错误详情：${err.message}` : '';
      console.error(productName, 'startup failed:', err);
      dialog.showErrorBox(productName, '无法启动本地工作区，请检查应用资源和语言模型配置。' + detail);
      app.quit();
    });
}
