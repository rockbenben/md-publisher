import { createInterface } from 'readline';
import { execFile } from 'node:child_process';
import chalk from 'chalk';
import { PLATFORMS, TIMEOUTS } from './config.js';
import { getContext, newBlankPage, connectionError, withAbort, cancelError } from './browser-connection.js';

/** Platform-aware modifier key: Meta (Cmd) on macOS, Control on Windows/Linux */
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

let guiMode = false;
// Optional GUI sink for "login required" states. The console line lands in the
// log panel below the fold; the progress banner needs this to say what the run
// is actually waiting for.
let noticeHandler = null;

/** Enable GUI mode — skips terminal-based waitForEnter calls */
export function setGuiMode(enabled) { guiMode = enabled; }

/** Route user-actionable waiting states (e.g. a login prompt) to the GUI. */
export function setNoticeHandler(handler) { noticeHandler = handler; }


function emitNotice(notice) {
  try { noticeHandler?.(notice); } catch { /* a UI hint must never break publishing */ }
}

/**
 * Open a new page and navigate to the given URL.
 */
export async function openPage(url, signal) {
  signal?.throwIfAborted();
  const ctx = await withAbort(getContext(), signal);
  signal?.throwIfAborted();
  const page = await newBlankPage(ctx, signal);
  try {
    signal?.throwIfAborted();
    await page.goto(url, { signal, waitUntil: 'domcontentloaded', timeout: TIMEOUTS.navigation });
  } catch (err) {
    signal?.throwIfAborted();
    if (ctx.browser()?.isConnected() === false) throw connectionError('disconnect', '浏览器连接已断开，请检查草稿后重试', err);
    if (page.url() === 'about:blank' || page.url().startsWith('chrome-error:')) await page.close().catch(() => {});
    throw err;
  }
  return page;
}

/**
 * Open a page and run `fn(page)`. Cancellation leaves the draft open for review.
 * On success the page is kept open (user reviews in browser).
 * @param {string} url - URL to navigate to
 * @param {(page: import('playwright').Page) => Promise<T>} fn
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
export async function withPage(url, fn, signal) {
  const page = await openPage(url, signal);
  try {
    const result = await fn(page);
    signal?.throwIfAborted();
    return result;
  } catch (err) {
    // The editor may already contain unsaved work, even after an error.
    signal?.throwIfAborted();
    if (page.context().browser()?.isConnected() === false) {
      throw connectionError('disconnect', '浏览器连接已断开，请检查草稿后重试', err);
    }
    throw err;
  }
}

/**
 * Write plain text to the page clipboard.
 */
const clipboardOrigins = new Set(Object.values(PLATFORMS)
  .flatMap(p => [p.url, p.converterUrl]).filter(Boolean).map(url => new URL(url).origin));

async function allowClipboardWrite(page, signal) {
  const origin = new URL(page.url()).origin;
  if (!clipboardOrigins.has(origin)) throw new Error('请确认页面是否为平台编辑器');
  // Keyboard paste needs no programmatic read access. Some channels don't
  // support permission overrides, so let the actual write decide success.
  await withAbort(page.context().grantPermissions(['clipboard-write'], { origin }).catch(() => {}), signal);
  signal?.throwIfAborted();
  if (new URL(page.url()).origin !== origin) throw new Error('编辑器页面已切换，已停止写入剪贴板');
}

async function writeClipboardText(page, text, signal) {
  await allowClipboardWrite(page, signal);
  const ok = await page.evaluate(async (t) => {
    try { await navigator.clipboard.writeText(t); return true; }
    catch { return false; }
  }, text);
  if (!ok) throw new Error('剪贴板写入失败，请检查浏览器权限');
}

/**
 * Select existing text only in the converter. Drafts must pass a final focus and emptiness check.
 * If selector is provided, clicks it first to focus.
 */
export async function pasteClipboard(page, selector, beforePaste, signal) {
  signal?.throwIfAborted();
  if (selector) {
    await page.click(selector, { signal, timeout: TIMEOUTS.selector });
    await page.waitForTimeout(TIMEOUTS.pasteBeforeKeys);
  }
  if (beforePaste) {
    await beforePaste();
  } else {
    signal?.throwIfAborted();
    await page.keyboard.press(`${MOD}+A`);
    await page.waitForTimeout(TIMEOUTS.pasteBetweenKeys);
  }
  signal?.throwIfAborted();
  await page.keyboard.press(`${MOD}+V`);
  await page.waitForTimeout(TIMEOUTS.pasteAfterKeys);
}

/**
 * Paste plain text into an element via clipboard.
 *
 * Uses fixed delays between keystrokes — clipboard paste has no reliable
 * DOM event to await. See TIMEOUTS.paste* in config.js to tune.
 */
export async function pasteText(page, selector, text, beforePaste, signal) {
  signal?.throwIfAborted();
  await writeClipboardText(page, text, signal);
  await pasteClipboard(page, selector, beforePaste, signal);
}

/**
 * Paste rich HTML into an element via clipboard (for rich-text editors like ProseMirror).
 */
export async function pasteHtml(page, selector, html, beforePaste, signal) {
  signal?.throwIfAborted();
  await allowClipboardWrite(page, signal);
  const ok = await page.evaluate(async (htmlContent) => {
    try {
      const htmlBlob = new Blob([htmlContent], { type: 'text/html' });
      const textBlob = new Blob([htmlContent.replace(/<[^>]+>/g, '')], { type: 'text/plain' });
      const item = new ClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob });
      await navigator.clipboard.write([item]);
      return true;
    } catch { return false; }
  }, html);
  if (!ok) throw new Error('剪贴板写入失败，请检查浏览器权限');
  await pasteClipboard(page, selector, beforePaste, signal);
}

/**
 * Forceful alert — BEL sound + colored output + terminal title flash + Windows notification.
 * Used when manual intervention is required (e.g. login).
 */
export function alertUser(message) {
  // BEL character for system beep
  process.stdout.write('\x07');
  // Change terminal title (causes taskbar to flash on Windows)
  process.stdout.write(`\x1b]0;\u26A0 md-publisher: ${message}\x07`);
  // Bright colored terminal output
  console.log(chalk.bgRed.white.bold(`\n  \u26A0  ${message}  \u26A0  `));
  // System notification (non-blocking, fire-and-forget)
  if (process.platform === 'win32') {
    // PowerShell: escape single quotes AND neutralize $ and backticks to prevent variable expansion
    const escaped = message.replace(/[`$'"]/g, (c) => c === "'" ? "''" : `\`${c}`);
    execFile('powershell', ['-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; ` +
      `$n = New-Object System.Windows.Forms.NotifyIcon; ` +
      `$n.Icon = [System.Drawing.SystemIcons]::Warning; ` +
      `$n.BalloonTipIcon = 'Warning'; ` +
      `$n.BalloonTipTitle = 'md-publisher'; ` +
      `$n.BalloonTipText = '${escaped}'; ` +
      `$n.Visible = $true; ` +
      `$n.ShowBalloonTip(5000); ` +
      `Start-Sleep 4; $n.Dispose()`],
      { stdio: 'ignore' }, () => {});
  } else if (process.platform === 'darwin') {
    // macOS: escape backslashes and double quotes for AppleScript string
    const escaped = message.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    execFile('osascript', ['-e',
      `display notification "${escaped}" with title "md-publisher" sound name "Ping"`],
      { stdio: 'ignore' }, () => {});
  } else {
    // Linux: execFile with args array avoids shell injection
    execFile('notify-send', ['-u', 'critical', 'md-publisher', message],
      { stdio: 'ignore' }, () => {});
  }
}

/** A timeout/undetectable login must be distinguishable from a generic failure. */
function loginError(message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = 'LOGIN_REQUIRED';
  return error;
}

/**
 * Check if user is logged in. If not, alert and wait for manual login.
 *
 * Strategy: always try loggedInSelector FIRST (generous timeout so slow
 * pages don't trigger false alerts), then fall back to URL pattern check.
 * Fast path: if already logged in, returns as soon as the selector appears.
 */
export async function ensureLoggedIn(page, platformConfig, signal) {
  const { name, loggedInSelector, loginUrlPattern } = platformConfig;
  signal?.throwIfAborted();
  // Step 1: Try to find logged-in indicator first (give the page time to load)
  if (loggedInSelector) {
    try {
      await withAbort(
        page.waitForSelector(loggedInSelector, { signal, timeout: platformConfig.accountTimeout ?? 15000 }),
        signal,
      );
      return; // Already logged in
    } catch (err) {
      if (signal?.aborted) throw err;
      // Selector not found — might need login, check URL pattern next
    }
  }

  // Step 2: Check URL pattern as secondary signal
  if (loginUrlPattern && loginUrlPattern.test(page.url())) {
    alertUser(`${name} 需要登录`);
    await waitForLogin(page, platformConfig, signal);
    return;
  }

  // Missing editor controls alone may indicate a site change or a restricted account.
  if (loggedInSelector && platformConfig.loggedOutSelector &&
      await page.locator(platformConfig.loggedOutSelector).filter({ visible: true }).first().isVisible()) {
    alertUser(`${name} 需要登录`);
    await waitForLogin(page, platformConfig, signal);
  } else if (loggedInSelector) {
    throw new Error(name + ' 未检测到账号或编辑器，请检查页面加载、访问验证和创作权限');
  }
}

/**
 * Wait for the user to complete login by detecting the logged-in selector.
 *
 * CLI: race selector detection against a manual Enter press.
 * GUI: no terminal exists, so wait only for the selector. Resolving on an
 * immediate fake "Enter" is what used to print 登录成功 and then fail on a
 * login page; timeout must surface as an error instead.
 *
 * Exported for the login-wait regression test.
 */
export async function waitForLogin(page, platformConfig, signal) {
  const { name, loggedInSelector } = platformConfig;
  emitNotice({ platform: name, status: 'waiting' });
  console.log(chalk.gray(guiMode
    ? '   请在自动化浏览器中完成登录，完成后会自动继续...'
    : '   登录完成后按 Enter 继续，或等待自动检测...'));

  try {
    if (!loggedInSelector) {
      if (guiMode) throw loginError(`${name} 登录状态无法自动检测，请先在平台页面登录后重试`);
      await waitForEnter(null);
      console.log(chalk.green('   ✓ 继续执行'));
      return;
    }

    const selectorPromise = page.waitForSelector(loggedInSelector, { signal, timeout: TIMEOUTS.login });

    if (guiMode) {
      await withAbort(selectorPromise, signal);
    } else {
      // Abort the readline prompt when the selector wins; the reverse case
      // (Enter pressed first) leaves the selector wait running, which is fine
      // — the user explicitly chose to continue.
      const enterAbort = new AbortController();
      try {
        await Promise.race([
          withAbort(selectorPromise, signal),
          waitForEnter(null, enterAbort.signal),
        ]);
      } finally {
        enterAbort.abort();
      }
    }

    console.log(chalk.green('   ✓ 登录成功'));
  } catch (err) {
    if (signal?.aborted || err?.message === '发布已取消') throw cancelError();
    if (err?.name === 'TimeoutError' || /timeout/i.test(err?.message || '')) {
      throw loginError(`${name} 登录未完成，请先在自动化浏览器中登录后重试`, err);
    }
    throw err;
  } finally {
    // alertUser changed the terminal title; restore it however the wait ended.
    process.stdout.write('\x1b]0;md-publisher\x07');
    emitNotice({ platform: name, status: 'done' });
  }
}

/**
 * Wait for the user to press Enter in the terminal.
 * In GUI mode, resolves immediately (user interacts via browser, not terminal).
 * @param {string|null} message - Optional message to print
 * @param {AbortSignal} [signal] - Optional AbortSignal to cancel the wait (closes readline)
 */
export function waitForEnter(message, signal) {
  if (message) console.log(chalk.cyan(message));
  if (guiMode) return Promise.resolve();
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    if (signal) {
      signal.addEventListener('abort', () => { rl.close(); resolve(); }, { once: true });
    }
    rl.question('', () => {
      rl.close();
      resolve();
    });
  });
}

/**
 * Try multiple selectors in PARALLEL, return the first one found.
 * Uses Promise.any() so all selectors race — no more sequential 3s×N waits.
 */
export async function findElement(page, selectors, timeout = TIMEOUTS.selector, signal) {
  const sels = Array.isArray(selectors) ? selectors : [selectors];
  try {
    return await Promise.any(
      sels.map(sel =>
        page.waitForSelector(sel, { timeout, signal }).then(el => {
          if (!el) throw new Error('null');
          return { element: el, selector: sel };
        })
      )
    );
  } catch {
    return null;
  }
}

/**
 * Find a title input by selectors, clear it, and type the given title.
 * @returns {Promise<boolean>} true if title was filled
 */
export async function fillTitle(page, selectors, title, timeout, matched, signal) {
  const el = matched || await findElement(page, selectors, timeout);
  if (el) {
    try {
      // Juejin can autofocus CodeMirror after the title gains focus. Bind the
      // fill to the title field and check it after the editor has settled.
      const field = await el.element.evaluateHandle(node =>
        node.closest('input, textarea, [contenteditable="true"]') || node.querySelector('[contenteditable="true"]'));
      if (matched && await field.evaluate(node => (node.value ?? node.innerText).trim())) {
        throw new Error('标题已有内容，已停止填写以保护原稿');
      }
      await field.asElement()?.fill(title, { signal, timeout: timeout ?? TIMEOUTS.selector });
      await page.waitForTimeout(200);
      const verified = await field.evaluate((node, expected) =>
        node?.isConnected && (node.value ?? node.innerText).trim() === expected, title.trim());
      if (verified) {
        console.log(chalk.green('   ✓ 已填写标题'));
        return true;
      }
    } catch (err) {
      if (matched) throw err;
    }
    console.log(chalk.yellow('   ⚠ 标题未确认，请手动检查'));
    return false;
  }
  console.log(chalk.yellow('   ⚠ 未找到标题输入框，请手动填写'));
  return false;
}
