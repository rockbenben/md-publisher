// @ts-check
import { chromium } from 'playwright';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import chalk from 'chalk';
import { TIMEOUTS } from './config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Chrome profile dir — must be writable: userData in the packaged app
// (via MDPUB_DATA_DIR), repo root in dev/CLI.
const USER_DATA_DIR = process.env.MDPUB_DATA_DIR
  ? resolve(process.env.MDPUB_DATA_DIR, 'user-data')
  : resolve(__dirname, '../user-data');
// Same writable base as gui.js — used to read the GUI's "browser path" setting.
const SETTINGS_FILE = resolve(process.env.MDPUB_DATA_DIR || resolve(__dirname, '..'), 'settings.json');

/** Browser path configured in the GUI (settings.json), or '' if unset/unreadable. */
function configuredChromePath() {
  try {
    const s = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8'));
    return typeof s?.chromePath === 'string' ? s.chromePath.trim() : '';
  } catch { return ''; }
}

// CDP endpoint for the long-lived Chrome. The browser runs as an INDEPENDENT
// (detached) process — not a child of this Node process — so closing the
// terminal / restarting the server reconnects to the same Chrome (and its
// logged-in tabs) instead of killing it. Override the port with CDP_PORT.
// Default avoids 9222 (the conventional port — frequently taken by other dev
// tools) and the GUI's HTTP port to keep collisions unlikely.
const CDP_PORT = Number(process.env.CDP_PORT) || 9322;
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

/** @type {import('playwright').Browser | null} */
let browser = null;   // Playwright Browser from connectOverCDP
/** @type {import('playwright').BrowserContext | null} */
let context = null;   // The persistent default context (carries the profile)
/** @type {import('node:child_process').ChildProcess | null} */
let chromeProc = null; // The detached Chrome we spawned (null if we reconnected)
/** @type {Promise<import('playwright').BrowserContext> | null} */
let connecting = null; // mutex: prevents concurrent connect/launch races
/** @type {Promise<void> | null} */
let closing = null; // wait for an explicit close before opening a new context

/**
 * Locate a Chromium-based browser to launch with a debugging port. The app
 * drives the browser purely by path over CDP, so any Chromium-family browser
 * works (Chrome, Edge, Brave, Vivaldi, Chromium, …). On Windows, Edge is
 * preinstalled, so a machine without Chrome still resolves here.
 * Order: GUI "browser path" setting (settings.json) → CHROME_PATH env →
 * common install paths (Chrome → Edge → mainstream → 国内主流) → Playwright's
 * bundled Chromium (last resort, only if browsers were installed).
 */
function detectChromePath() {
  // Explicit overrides first: the in-app setting, then the env var.
  const configured = configuredChromePath();
  if (configured && existsSync(configured)) return configured;
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [];
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env['LOCALAPPDATA'];
    candidates.push(
      `${pf}\\Google\\Chrome\\Application\\chrome.exe`,
      `${pfx86}\\Google\\Chrome\\Application\\chrome.exe`,
      local && `${local}\\Google\\Chrome\\Application\\chrome.exe`,
      `${pfx86}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
      local && `${local}\\Chromium\\Application\\chrome.exe`,
      `${pf}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`,
      local && `${local}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`,
      local && `${local}\\Vivaldi\\Application\\vivaldi.exe`,
      // 国内主流 Chromium 浏览器（CDP 支持因版本而异；不行时用 GUI「浏览器路径」指定）
      local && `${local}\\360ChromeX\\Chrome\\Application\\360ChromeX.exe`,
      local && `${local}\\360Chrome\\Chrome\\Application\\360chrome.exe`,
      `${pfx86}\\Tencent\\QQBrowser\\QQBrowser.exe`,
      `${pfx86}\\SogouExplorer\\SogouExplorer.exe`,
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
      '/usr/bin/brave-browser', '/usr/bin/vivaldi-stable',
    );
  }
  for (const c of candidates) { if (c && existsSync(c)) return c; }
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch { /* bundled chromium not installed */ }
  return null;
}

/**
 * Spawn Chrome as a DETACHED process listening on the CDP port, using our
 * dedicated profile dir (NOT the user's everyday Chrome profile). `detached`
 * + `unref()` means it outlives this Node process — the whole point of the
 * decoupling: a closed terminal or crashed server no longer kills the browser.
 * @param {string} chromePath
 */
function launchChrome(chromePath) {
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${USER_DATA_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1280,900',
    '--lang=zh-CN',
  ];
  const child = spawn(chromePath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

/**
 * @param {import('./publish.js').BrowserConnectionError['stage']} stage
 * @param {string} message
 * @param {unknown} [cause]
 * @returns {import('./publish.js').BrowserConnectionError}
 */
export function connectionError(stage, message, cause) {
  return Object.assign(new Error(message, { cause }), /** @type {const} */ ({ code: 'BROWSER_CONNECTION', stage }));
}

// Probe only slow connections. Never log URLs, titles or page contents.
/** @param {AbortSignal} signal */
async function reportSlowAttach(signal) {
  const start = Date.now();
  try {
    const res = await fetch(CDP_URL + '/json/list', {
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    });
    if (!res.ok) throw new Error();
    /** @type {{type: string}[]} */
    const targets = await res.json();
    const pages = targets.filter(t => t.type === 'page').length;
    if (!signal.aborted) console.log(chalk.yellow(
      `   调试端口响应耗时 ${Date.now() - start} ms，已有 ${pages} 个页面。正在等待浏览器连接及页面初始化，可取消本次任务。`));
  } catch {
    if (!signal.aborted) console.log(chalk.yellow('   浏览器调试端口未及时返回页面列表，请检查浏览器是否响应。'));
  }
}

// The startup deadline limits retries while the port refuses connections.
// Once Chrome responds, give page restoration the same budget as a reconnect.
async function connectCDP() {
  let startupDeadline = 0;
  const probe = new AbortController();
  const timer = setTimeout(() => reportSlowAttach(probe.signal), 5000);
  try {
    for (;;) {
      try {
        return await chromium.connectOverCDP(CDP_URL, { timeout: 60000 });
      } catch (err) {
        if (!(err instanceof Error)) throw connectionError('endpoint', '浏览器连接失败', err);
        if (err.name === 'TimeoutError' || /Timeout .*exceeded/.test(err.message)) {
          throw connectionError('attach', '浏览器连接或标签页初始化超时。请保留未保存稿件，待浏览器恢复响应后重试。', err);
        }
        const refused = ('code' in err && err.code === 'ECONNREFUSED') || /\bECONNREFUSED\b/.test(err.message);
        if (!refused) throw connectionError('endpoint', `无法连接到已有浏览器的调试端口 ${CDP_PORT}，请检查浏览器后重试`, err);
        if (!startupDeadline) {
          const path = detectChromePath();
          if (!path) throw connectionError('launch', '未找到 Chrome 或 Edge，请安装浏览器或设置浏览器路径', err);
          console.log(chalk.gray('   正在启动浏览器...'));
          chromeProc = launchChrome(path);
          await once(chromeProc, 'spawn');
          startupDeadline = Date.now() + TIMEOUTS.browserConnect;
        } else if (Date.now() >= startupDeadline) {
          throw connectionError('launch', `浏览器启动后调试端口 ${CDP_PORT} 仍不可用，请检查配置目录和端口占用`, err);
        }
        await delay(TIMEOUTS.browserConnectInterval);
      }
    }
  } finally {
    clearTimeout(timer);
    probe.abort();
  }
}

// CDP ports are not identities: CLI and packaged desktop can share a port.
/** @param {string} actualProfile @param {string} expectedRoot */
export function profileMatches(actualProfile, expectedRoot) {
  try {
    /** @param {string} p */
    const canonical = (p) => {
      const value = realpathSync(p);
      return process.platform === 'win32' ? value.toLowerCase() : value;
    };
    return canonical(dirname(actualProfile)) === canonical(expectedRoot);
  } catch { return false; }
}

/** @param {import('playwright').Browser} connectedBrowser */
async function verifyProfile(connectedBrowser) {
  const ctx = connectedBrowser.contexts()[0];
  if (!ctx) throw new Error('浏览器上下文不可用');
  const page = await newBlankPage(ctx);
  try {
    await page.goto('chrome://version/', { waitUntil: 'domcontentloaded', timeout: 10000 });
    const profile = await page.locator('#profile_path').textContent({ timeout: 5000 });
    if (!profile || !profileMatches(profile.trim(), USER_DATA_DIR)) {
      throw connectionError('profile', '浏览器调试端口属于其他配置目录，请关闭该自动化浏览器或更换 CDP_PORT 后重试');
    }
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Get the persistent browser context, connecting over CDP to a long-lived
 * Chrome (login state persisted in user-data/).
 * - First tries to connect to an ALREADY-RUNNING Chrome (so a restarted server
 *   reattaches instead of relaunching).
 * - If none is running, spawns a detached Chrome and connects to it.
 * - Mutex prevents concurrent connect/launch from racing.
 */
export async function getContext() {
  if (closing) await closing;
  // Fast path: connected and healthy
  if (context && browser?.isConnected()) return context;

  // Mutex: if another call is already connecting, wait for it
  if (connecting) return connecting;

  const started = Date.now();
  connecting = (async () => {
    console.log(chalk.gray('   正在连接浏览器，已有页面初始化最多等待 60 秒…'));
    browser = await connectCDP();
    console.log(chalk.gray(`   浏览器连接耗时 ${Date.now() - started} ms，正在核对配置目录`));
    // Verify before granting permissions or using an existing account session.
    try {
      await verifyProfile(browser);
    } catch (err) {
      await browser.close().catch(() => {});
      if (err instanceof Error && 'code' in err && err.code === 'BROWSER_CONNECTION') throw err;
      throw connectionError('profile', '无法核对浏览器配置目录，请检查浏览器后重试', err);
    }

    // Reset state when this browser disconnects, so the next call reconnects
    // (or relaunches). Guard against a stale handler nulling a newer browser.
    const b = browser;
    b.on('disconnected', () => {
      if (browser === b) { browser = null; context = null; }
    });

    // The persistent default context carries the user-data profile + logins.
    context = browser.contexts()[0];
    if (!context) throw new Error('浏览器上下文不可用');

    return context;
  })().catch(err => {
    browser = null;
    context = null;
    if (err.code === 'BROWSER_CONNECTION') throw err;
    throw connectionError('launch', err.message, err);
  });
  try {
    return await connecting;
  } finally {
    connecting = null;
  }
}

// A late newPage belongs to this call. Only release it while still blank.
/** @param {import('playwright').BrowserContext} ctx @param {AbortSignal} [signal] */
export async function newBlankPage(ctx, signal) {
  signal?.throwIfAborted();
  let timer;
  const pending = ctx.newPage();
  try {
    /** @type {Promise<never>} */
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), 15000);
    });
    const page = await withAbort(Promise.race([pending, timeout]), signal);
    signal?.throwIfAborted();
    return page;
  } catch (err) {
    pending.then(page => {
      if (page.url() === 'about:blank') return page.close();
    }).catch(() => {});
    signal?.throwIfAborted();
    throw connectionError('new-page', '浏览器未能创建标签页，请检查浏览器后重试', err);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fully QUIT the Chrome process (for the "关闭浏览器" button).
 * Over CDP, browser.close() only disconnects; to actually terminate Chrome we
 * issue the CDP `Browser.close` command (works even if WE didn't spawn it, e.g.
 * after a server restart reconnected to a pre-existing Chrome).
 */
export async function closeContext() {
  if (closing) return closing;
  closing = closeExistingContext();
  try {
    await closing;
  } finally {
    closing = null;
  }
}

/** Attach only to a listening browser. A restarted server has no in-memory
 * handle to its detached Chrome; getContext() is not appropriate here because
 * it spawns a new browser on ECONNREFUSED. Verify the profile before closing. */
async function existingBrowserForClose() {
  let connected;
  try {
    connected = await chromium.connectOverCDP(CDP_URL, { timeout: 10000 });
  } catch (err) {
    if (err instanceof Error && (('code' in err && err.code === 'ECONNREFUSED')
      || /\bECONNREFUSED\b/.test(err.message))) return null;
    throw connectionError('endpoint', '无法连接到自动化浏览器，请检查浏览器后重试', err);
  }
  try {
    await verifyProfile(connected);
    return connected;
  } catch (err) {
    await connected.close().catch(() => {});
    if (err instanceof Error && 'code' in err && err.code === 'BROWSER_CONNECTION') throw err;
    throw connectionError('profile', '无法核对浏览器配置目录，请检查浏览器后重试', err);
  }
}

async function closeExistingContext() {
  // A connect in flight may still be opening Chrome. Finish that operation
  // first; then check the endpoint even if a previous connection was lost.
  if (connecting) {
    try { await connecting; } catch { /* recheck the existing endpoint */ }
  }
  const b = browser ?? await existingBrowserForClose();
  browser = null;
  context = null;
  let closeError;
  if (b) {
    try {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      await Promise.race([
        b.newBrowserCDPSession().then((s) => s.send('Browser.close')),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('close timeout')), 5000); }),
      ]).finally(() => clearTimeout(timer));
    } catch (err) {
      // Disconnecting is not proof that Chrome exited. Keep the error for the
      // caller; otherwise the GUI reports "closed" while the browser lives.
      closeError = err;
      try { await b.close(); } catch { /* already gone */ }
    }
  }
  // Backstop: if we spawned it and it's still alive, kill the process
  if (chromeProc && !chromeProc.killed) { try { chromeProc.kill(); } catch {} }
  chromeProc = null;
  if (closeError) {
    throw connectionError('disconnect', '无法确认自动化浏览器已关闭，请手动核对后重试', closeError);
  }
}

/**
 * DISCONNECT from Chrome without quitting it (for server process exit:
 * SIGINT / crash). This is what makes the browser survive a closed terminal —
 * Node drops the CDP socket on exit, but the detached Chrome keeps running with
 * all its logged-in tabs, ready for the next launch to reconnect.
 */
export async function disconnectContext() {
  if (connecting) {
    try { await connecting; } catch { /* nothing to disconnect */ }
  }
  const b = browser;
  browser = null;
  context = null;
  // Do NOT call Browser.close — just drop our handle. b.close() on a
  // connectOverCDP browser merely disconnects (Chrome is not Playwright-owned).
  if (b) { try { await b.close(); } catch {} }
}

export function cancelError() {
  return new Error('发布已取消');
}

/**
 * Reject as soon as the caller aborts, without cancelling a shared connection.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
export function withAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    // The caller already created the underlying wait; consume its eventual
    // rejection so an already-cancelled signal cannot create an unhandled one.
    Promise.resolve(promise).catch(() => {});
    return Promise.reject(cancelError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(cancelError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (err) => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}
