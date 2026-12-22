'use strict';
const { app, BrowserWindow, Menu, dialog, shell, session, ipcMain, nativeTheme } = require('electron');
nativeTheme.themeSource = 'dark';   // the app is dark everywhere: native dropdown lists, date pickers, scrollbars and dialogs follow it
const path = require('path');
const fs = require('fs');

// ---- where data lives: the same %APPDATA%\PDFViewer folder the PowerShell version used --------------------------------
const DATA_DIR = path.join(app.getPath('appData'), 'PDFViewer');
const CHROMIUM_DIR = 'electron';                                   // Chromium's own profile, inside DATA_DIR
app.setPath('userData', path.join(DATA_DIR, CHROMIUM_DIR));
app.setAppUserModelId('com.moonreader.app');

// lighter Chromium: no translate / media router / background networking (this app never uses them)
app.commandLine.appendSwitch('disable-features', 'Translate,TranslateUI,MediaRouter,OptimizationHints,AutofillServerCommunication,CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-networking');
// speed over memory: GPU rasterization + canvas acceleration, never throttle rendering, generous JS heap, smooth scrolling on
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-smooth-scrolling');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');   // UI click sounds
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=8192');

const { createStore } = require('./src/store');
const { createLogger } = require('./src/logger');
const { createDict } = require('./src/dict');
const { createServer } = require('./src/server');
const { createTabs } = require('./src/tabs');
const { createUpdater } = require('./src/updater');

const store = createStore(DATA_DIR);
let dbgEnabled = true;
try { const s = JSON.parse(fs.readFileSync(store.paths.settings, 'utf8').replace(/^﻿/, '')); dbgEnabled = s.dbgLog !== false; } catch {}
const logger = createLogger({ logDir: store.paths.logs, enabled: dbgEnabled });
const { log } = logger;
const version = app.getVersion();
const dict = createDict({ cacheFile: store.paths.defcache, log, dbg: logger.dbg });

let server = null, tabs = null, updater = null;

process.on('uncaughtException', (e) => { try { log(`Unhandled error: ${e && e.stack || e}`, 'ERROR'); logger.flush(); } catch {} });
process.on('unhandledRejection', (e) => { try { log(`Unhandled error (promise): ${e && e.stack || e}`, 'ERROR'); } catch {} });

// ---- command line / second launches ----------------------------------------------------------------------------------
function fileFromArgv(argv, cwd) {
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-')) continue;
    const p = path.resolve(cwd || process.cwd(), a.replace(/^"|"$/g, ''));
    try { if (/\.pdf$/i.test(p) && fs.statSync(p).isFile()) return fs.realpathSync.native ? fs.realpathSync.native(p) : p; } catch {}
  }
  return null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); }
else {
  app.on('second-instance', (_e, argv, cwd) => {
    const file = fileFromArgv(argv, cwd);
    if (tabs) tabs.open(file);
  });
  app.whenReady().then(start).catch((e) => { log(`Startup failed: ${e && e.stack || e}`, 'ERROR'); logger.flush(); dialog.showErrorBox('Moon Reader', `Moon Reader could not start:\n${e && e.message}`); app.quit(); });
}

async function start() {
  logger.cleanup();
  log('Moon Reader starting.');
  logger.dbgRaw(`===== Moon Reader debug log · started ${new Date().toISOString()} · pid ${process.pid} · Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · ${process.platform} ${process.arch} =====`);
  Menu.setApplicationMenu(null);

  // the page is local and needs no browser permissions (camera, notifications, ...)
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  server = createServer({
    store, logger, dict, version,
    wwwRoot: path.join(__dirname, 'www'),
    hooks: {
      routeOpen: (s, file, wait) => (tabs ? tabs.route(s, file, wait) : false),   // true, false, or 'hold' (a Library view waits for the new tab)
      keepOnClear: [CHROMIUM_DIR],
      portFile: path.join(DATA_DIR, 'port.txt'),
      desktopDir: () => app.getPath('desktop'),
      openPath: (p) => shell.openPath(p),
      showItem: (p) => shell.showItemInFolder(p),
      pickFile: async (s) => {
        const win = tabs && (tabs.windowFor(s) || tabs.window());
        const r = await dialog.showOpenDialog(win || undefined, { properties: ['openFile'], filters: [{ name: 'PDF files', extensions: ['pdf'] }] });
        return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
      },
    },
  });
  await server.listen();
  // the dictionary connection is only a convenience for later lookups: open it once the window is up, not while Moon Reader is starting
  setTimeout(() => { dict.warm('cambridge'); setInterval(() => dict.warm('cambridge'), 50000).unref(); }, 8000).unref();

  tabs = createTabs({
    server, store, dataDir: DATA_DIR, wirePage, prewarm: true,
    windowOptions: {
      width: 1150, height: 820, minWidth: 480, minHeight: 360, show: false, backgroundColor: '#0b0b0d', title: 'Moon Reader', frame: false,
      ...(app.isPackaged ? {} : { icon: path.join(__dirname, 'build', 'icon.ico') }),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, webSecurity: true, backgroundThrottling: false,
        v8CacheOptions: 'bypassHeatCheck' },   // keep the compiled copy of the page script and pdf.js after the first run (not only after a few)
    },
  });
  await tabs.start(fileFromArgv(process.argv, process.cwd()));
  maybeOpenDefaultAppsSettings();
  startUpdater();
}

// Installed copies only. Waits a few seconds so it never slows down opening a PDF.
function startUpdater() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const { autoUpdater } = require('electron-updater');
  updater = createUpdater({ autoUpdater, dialog, BrowserWindow, log });
  setTimeout(() => updater.check(), 5000).unref();
}

// First run only: open Windows' "Default apps" page for Moon Reader next to the in-app guide. Windows insists that the
// person confirms the .pdf choice themselves, so this can only point at the right page.
function maybeOpenDefaultAppsSettings() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const marker = path.join(DATA_DIR, 'guide-settings-opened');
  if (store.guideDismissed() || fs.existsSync(marker)) return;
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(marker, '1'); } catch {}
  setTimeout(() => { shell.openExternal('ms-settings:defaultapps?registeredAppUser=MoonReader').catch(() => shell.openExternal('ms-settings:defaultapps').catch(() => {})); }, 3000);
}

// Window controls for the frameless window — called from the page's own min/max/close buttons.
const winOf = (e) => tabs?.windowOf(e.sender) || tabs?.window();   // the window the button belongs to (there can be several)
ipcMain.handle('win:minimize', (e) => winOf(e)?.minimize());
ipcMain.handle('win:toggle-max', (e) => {
  const w = winOf(e);
  if (w) w.isMaximized() ? w.unmaximize() : w.maximize();
});
ipcMain.handle('win:close', (e) => winOf(e)?.close());
ipcMain.handle('win:is-focused', (e) => winOf(e)?.isFocused() || false);
ipcMain.handle('win:is-maximized', (e) => winOf(e)?.isMaximized() || false);

// settings shared by every tab page
function wirePage(wc, win) {
  wc.setVisualZoomLevelLimits(1, 1);                          // the page implements its own pinch / Ctrl+wheel zoom
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith(`http://127.0.0.1:${server.port}/`)) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); } });
  wc.on('render-process-gone', (_e, d) => log(`Renderer process gone: ${d.reason} (exit ${d.exitCode})`, 'ERROR'));
  wc.on('before-input-event', (_e, input) => { if (input.type === 'keyDown' && input.key === 'F12') wc.toggleDevTools(); });
}

app.on('window-all-closed', () => { if (!updater?.install()) app.quit(); });
app.on('before-quit', () => { try { log('Moon Reader closing.'); logger.flush(); } catch {} });
app.on('will-quit', () => { try { server && server.close(); } catch {} });
