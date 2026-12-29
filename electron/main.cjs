const { app, BrowserWindow, utilityProcess, dialog, Menu, shell, session, ipcMain, screen, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const { createRestartPolicy } = require('./supervisor.cjs');
const { buildTray } = require('./tray.cjs');
const { checkForUpdates } = require('./update-check.cjs');
const { buildContextMenuTemplate } = require('./context-menu.cjs');

const SERVER = path.join(__dirname, '..', 'src', 'gui.js');
const PORT = Number(process.env.PORT) || 9870;
// Loopback literal (not `localhost`): the server binds 127.0.0.1 only, so this
// avoids depending on how `localhost` resolves to ::1 vs 127.0.0.1.
const APP_URL = `http://127.0.0.1:${PORT}`;
const HANDSHAKE_URL = `${APP_URL}/api/handshake`;

let win = null;
let serverProc = null;
let windowCreated = false;
// A tray「重启服务」is waiting for the old child to exit: the replacement is
// forked from that exit event so both never race for PORT.
let restartRequested = false;
// Held at module scope on purpose: an unreferenced Tray can be garbage
// collected, which silently removes the icon from the system tray.
let tray = null;
let restartTimer = null;
let updateTimer = null;
// Bounded renderer-crash recovery; see the render-process-gone handler.
let rendererDeaths = 0;
const policy = createRestartPolicy();
app.isQuitting = false;

// Per-boot secret shared with the server child. It proves that whoever answered
// on PORT is really our child: a port collision with some unrelated process
// then fails the handshake instead of loading that process's page into our
// window (which would carry our preload).
const HANDSHAKE_TOKEN = crypto.randomBytes(32).toString('hex');

// The child's stdio is piped to a log file so the startup-failure dialog can
// point the user at something real — a packaged Windows app has no terminal,
// so without this a crash before the window exists is undiagnosable.
let logStream = null;
function logFilePath() {
  try {
    const dir = app.getPath('logs');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'md-publisher.log');
  } catch {
    return null;
  }
}
function initLog() {
  const p = logFilePath();
  if (!p) return null;
  try {
    logStream = fs.createWriteStream(p, { flags: 'a' });
    logStream.write(`\n===== md-publisher started ${new Date().toISOString()} =====\n`);
    return p;
  } catch {
    return null;
  }
}
function writeLog(chunk) {
  try { if (logStream) logStream.write(chunk); } catch { /* logging must never throw */ }
}

let closeBrowserPending = false;
function postCloseBrowser() {
  if (closeBrowserPending) return;
  closeBrowserPending = true;
  let finished = false;
  const finish = (error) => {
    if (finished) return;
    finished = true;
    closeBrowserPending = false;
    if (error && !app.isQuitting) dialog.showErrorBox('无法关闭浏览器', error);
  };
  const req = http.request(`${APP_URL}/api/close-browser`, { method: 'POST', headers: { 'x-mdpub-token': HANDSHAKE_TOKEN } }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', chunk => { if (body.length < 8192) body += chunk.slice(0, 8192 - body.length); });
    res.on('error', () => finish('服务响应中断，请核对浏览器后重试。'));
    res.on('end', () => {
      let result;
      try { result = JSON.parse(body); } catch { /* invalid server response */ }
      if (res.statusCode === 200 && result?.success === true) return finish();
      finish(typeof result?.error === 'string' && result.error.trim()
        ? result.error
        : '服务未确认浏览器已关闭，请检查服务和浏览器后重试。');
    });
  });
  // The server may still be connecting or verifying a restored profile.
  req.setTimeout(120000, () => req.destroy(new Error('close timeout')));
  req.on('error', () => finish('未收到服务确认，请检查服务和浏览器后重试。'));
  req.end();
}

function clearRestartTimer() {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
}

function clearUpdateTimer() {
  if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
}

function quitApp() {
  app.isQuitting = true;
  // Never let a pending supervised respawn fire after we decided to quit — it
  // would fork a child that outlives the app and keeps holding the port.
  clearRestartTimer();
  clearUpdateTimer();
  let called = false;
  const done = () => { if (called) return; called = true; try { app.quit(); } catch {} };
  if (serverProc) {
    const force = setTimeout(done, 4000);
    serverProc.once('exit', () => { clearTimeout(force); done(); });
    try { serverProc.postMessage({ type: 'shutdown' }); } catch { done(); }
  } else {
    done();
  }
}

function reloadWindow() {
  if (!win) return;
  win.reload();
}

function restartServer() {
  clearRestartTimer();
  if (restartRequested) return; // a restart is already waiting for that exit
  if (!serverProc) {
    policy.reset();
    startServer();
    return;
  }
  // Kill the current child and fork the replacement from its `exit` event.
  // Forking immediately would race the dying process for PORT and earn an
  // EADDRINUSE crash loop; leaving `serverProc` in place until then also keeps
  // the exit handler from treating this deliberate kill as a crash.
  restartRequested = true;
  let killed = false;
  try { killed = serverProc.kill(); } catch { /* already gone */ }
  if (!killed) {
    // No exit event is coming (already dead): don't wait for one.
    serverProc = null;
    restartRequested = false;
    policy.reset();
    startServer();
  }
}

function openLogFile() {
  const p = logFilePath();
  if (!p || !fs.existsSync(p)) {
    dialog.showMessageBox({ type: 'info', message: '暂无日志文件', detail: `未找到日志：${p || '(日志目录不可用)'}` });
    return;
  }
  shell.openPath(p);
}

// The manual check (tray menu, settings page). It always reports an outcome,
// including "could not reach the feed", so a silent click is never mistaken
// for "already up to date".
function manualUpdateCheck() {
  return checkForUpdates({ getWindow: () => win, manual: true });
}

/**
 * The opt-in flag, read from the settings the server owns.
 *
 * The settings file is the server's business — it is the only writer, and it
 * is a separate process. Reading it over the loopback API rather than
 * parsing the file here keeps one reader of settings.json instead of two.
 */
function readSetting(name) {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/api/settings`, { timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body)[name]);
        } catch {
          resolve(undefined);
        }
      });
    });
    req.on('error', () => resolve(undefined));
    req.on('timeout', () => { req.destroy(); resolve(undefined); });
  });
}

// Bring the existing main window back from the tray / a second launch / the
// dock. Restoring first matters: `show()` on a minimized window does not bring
// it back on Windows, so a tray click on a minimized app looked like a no-op.
function showMainWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  if (windowCreated) {
    if (win) { showMainWindow(); win.reload(); }
    return;
  }
  windowCreated = true;
  // Hide the native menu bar (no File/Edit/View… chrome). On Windows/Linux this
  // removes it entirely (Alt won't reveal it); on macOS the minimal app menu
  // remains as required by the OS.
  Menu.setApplicationMenu(null);
  // First-run bounds, clamped to the display's work area. On a 1080p laptop at
  // 150–175% scaling the work area is shorter than the 920-DIP design height,
  // and a window created taller than the work area starts with its bottom edge
  // under the taskbar / off-screen before the user can resize it. The minimum
  // sizes are deliberately below the common scaled work area (e.g. 1280×672 at
  // 1920×1080 @150%) so the window can always be resized to fit.
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1200, Math.max(360, workArea.width - 24));
  const height = Math.min(920, Math.max(320, workArea.height - 24));
  win = new BrowserWindow({
    width,
    height,
    minWidth: 900,
    minHeight: 540,
    title: 'md-publisher',
    // The page paints warm paper, not white: create the window hidden and show
    // it once the first frame is ready, so startup never flashes a blank white
    // window while the SPA loads.
    show: false,
    backgroundColor: '#f6f1e7',
    // Electron 44+ window-state persistence. With a unique `name`, bounds and
    // display mode are saved on quit and restored next launch. Without it the
    // window snaps back to the sizes above on every launch, throwing away the
    // user's resize — those values then only apply on first run.
    name: 'md-publisher-main',
    windowStatePersistence: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Pin it explicitly rather than relying on the Electron major's default,
      // so the renderer stays sandboxed across upgrades.
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => { if (win && !win.isDestroyed()) win.show(); });
  win.loadURL(APP_URL);
  // Electron renders no context menu of its own. Without this, right-clicking a
  // path input offers no 复制/粘贴 at all — a basic desktop expectation.
  win.webContents.on('context-menu', (_event, params) => {
    const template = buildContextMenuTemplate(params);
    if (!template.length) return;
    Menu.buildFromTemplate(template).popup({ window: win });
  });
  // The SPA links out with target="_blank". Without a handler each click
  // spawned a NEW native window that inherited the app's preload — an
  // unexpected chrome window with app privileges. Deny in-app navigation to
  // anything that isn't our own server, and hand real external links to the
  // system browser instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\/127\.0\.0\.1(:\d+)?\//.test(url) || /^https?:\/\/localhost(:\d+)?\//.test(url)) {
      return { action: 'deny' };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== APP_URL && !url.startsWith(APP_URL)) event.preventDefault();
  });
  // The server child is independent of the renderer, so a crashed renderer is
  // recoverable with a reload. Without this the tray app keeps running with a
  // permanently blank window and no hint that anything went wrong. Bounded
  // like the server supervisor — a renderer that dies on every load would
  // otherwise spin forever.
  win.webContents.on('render-process-gone', (_event, details) => {
    writeLog(`renderer gone: reason=${details.reason} exitCode=${details.exitCode}\n`);
    if (details.reason === 'clean-exit' || app.isQuitting) { rendererDeaths = 0; return; }
    if (++rendererDeaths > 3) {
      rendererDeaths = 0;
      dialog.showErrorBox('md-publisher', `界面反复崩溃（${details.reason}），已停止自动重载。可从托盘菜单重试，详情见日志。\n\n日志：${logFilePath() || '不可用'}`);
      return;
    }
    if (win && !win.isDestroyed()) { showMainWindow(); win.reload(); }
  });
  win.webContents.on('did-finish-load', () => { rendererDeaths = 0; });
  win.on('close', (e) => {
    if (!app.isQuitting) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { win = null; });
}

/**
 * Probe the server with the handshake token until it answers or the deadline
 * passes. Deliberately NOT a plain GET /: an unrelated process bound to PORT
 * would answer that, and we would then load its page with our preload attached.
 */
function waitForServer(deadline, cb) {
  const req = http.get(HANDSHAKE_URL, { headers: { 'x-mdpub-token': HANDSHAKE_TOKEN }, timeout: 3000 }, (res) => {
    res.resume();
    const ok = res.statusCode === 200;
    req.destroy();
    cb(ok);
  });
  req.on('error', () => {
    if (Date.now() >= deadline) return cb(false);
    setTimeout(() => waitForServer(deadline, cb), 300);
  });
  req.on('timeout', () => {
    req.destroy();
    if (Date.now() >= deadline) return cb(false);
    setTimeout(() => waitForServer(deadline, cb), 300);
  });
}

function startServer() {
  if (app.isQuitting) return;
  const startedAt = Date.now();
  // Bind the child to a local so the handlers below can tell whether they still
  // own the current server: an old child's late 'exit' must not clobber the
  // replacement's handle or be counted as a crash.
  const proc = utilityProcess.fork(SERVER, [], {
    env: {
      ...process.env,
      NO_OPEN: '1',
      PORT: String(PORT),
      HOST: '127.0.0.1',
      MDPUB_DATA_DIR: app.getPath('userData'),
      MDPUB_TOKEN: HANDSHAKE_TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc = proc;
  proc.stdout?.on('data', writeLog);
  proc.stderr?.on('data', writeLog);
  proc.on('message', (msg) => {
    if (serverProc !== proc || !msg) return;
    // Only trust our own child: it echoes the token we generated.
    if (msg.type === 'listening') {
      if (msg.token && msg.token !== HANDSHAKE_TOKEN) return;
      createWindow();
    } else if (msg.type === 'request-quit') {
      quitApp();
    }
  });
  proc.on('exit', (code) => {
    if (serverProc !== proc) return;
    serverProc = null;
    if (app.isQuitting) return;
    if (restartRequested) {
      // Deliberate restarts replace the child immediately instead of feeding
      // the crash-loop policy (which would fork a duplicate after the backoff).
      restartRequested = false;
      policy.reset();
      startServer();
      return;
    }
    const { restart, delayMs } = policy.recordExit(Date.now() - startedAt);
    if (restart) {
      clearRestartTimer();
      restartTimer = setTimeout(startServer, delayMs);
    } else {
      writeLog(`server exited permanently (code ${code})\n`);
      dialog.showErrorBox('md-publisher', `服务进程反复退出（code ${code}），已停止重启。请检查端口 ${PORT} 是否被占用。\n\n日志：${logFilePath() || '不可用'}`);
    }
  });
}

function start() {
  initLog();
  // The UI is a local SPA that only talks to 127.0.0.1 over HTTP; it never asks
  // for camera, microphone, geolocation or notifications. Denying by default
  // means a compromised renderer gets nothing. The file/folder pickers use the
  // File System Access API, which is driven by a user gesture and does not go
  // through the permissions API, so they keep working.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  startServer();
  // Fallback: if no 'listening' arrives within 20s, probe over HTTP (with the
  // handshake token) before creating the window.
  waitForServer(Date.now() + 20000, (ok) => {
    // Only fall back when the 'listening' message never produced a window —
    // otherwise this would needlessly reload a perfectly good one.
    if (ok && !windowCreated) createWindow();
    else if (!ok && !windowCreated) {
      dialog.showErrorBox('md-publisher', `服务启动超时，请查看日志文件：\n${logFilePath() || '（日志目录不可用）'}`);
    }
  });
  // The background check. **Opt-in, off by default**: the user turns it on in
  // Settings, and until then the app makes no request at all. It runs once
  // per start, well after startup: the window must never wait on the
  // network, and a failure here is never worth surfacing. Skipped in dev so
  // running from source does not nag about the published release.
  if (app.isPackaged) {
    updateTimer = setTimeout(async () => {
      updateTimer = null;
      const enabled = await readSetting('checkUpdates');
      if (!enabled) return;
      await checkForUpdates({ getWindow: () => win, manual: false });
    }, 15000);
  }
  tray = buildTray({
    onShow: showMainWindow,
    onReload: reloadWindow,
    onRestartServer: restartServer,
    onCloseBrowser: postCloseBrowser,
    onOpenLog: openLogFile,
    onCheckUpdate: manualUpdateCheck,
    onQuit: quitApp,
  });
  // The settings page's "check for updates" button. The page is a web page:
  // it cannot run the updater and it cannot show a native dialog, so the
  // main process does the work. The preload exposes exactly this one call.
  ipcMain.handle('update:check', async () => await manualUpdateCheck());
  // Keep the native window chrome (title bar, system menus) on the same theme
  // the page is showing. Without this, choosing 深色 inside the app while
  // Windows is in light mode leaves a light title bar wrapped around a dark
  // page. `system` is passed through untouched so OS theme changes stay live.
  ipcMain.on('theme:set', (_event, source) => {
    if (source === 'system' || source === 'light' || source === 'dark') {
      nativeTheme.themeSource = source;
    }
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  // Windows uses this id for taskbar grouping and toast identity. Left unset the
  // app is grouped as plain Electron and its notifications carry no identity.
  app.setAppUserModelId('com.seldom.mdpublisher');
  app.whenReady().then(start);
  // Stay alive in the tray when the window is closed (all platforms).
  app.on('window-all-closed', () => { /* no-op: tray keeps the app running */ });
  app.on('activate', () => showMainWindow());
  app.on('before-quit', () => {
    app.isQuitting = true;
    clearRestartTimer();
    clearUpdateTimer();
    // Drop the tray icon explicitly instead of waiting for process teardown.
    try { tray?.destroy(); } catch { /* already gone */ }
    tray = null;
  });
}
