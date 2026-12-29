import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';

// electron/main.cjs cannot be imported under plain Node (it requires the
// Electron runtime), so it is evaluated in a VM with stubbed modules — the same
// approach test/update-check.test.js uses. This test drives the tray's
// 「重启服务」action, which is the documented recovery path when the server
// child dies: it must replace the child exactly once.

const source = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);

function fakeProc() {
  const handlers = new Map();
  return {
    killed: false,
    messages: [],
    stdout: { on() {} },
    stderr: { on() {} },
    on(event, fn) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(fn); },
    once(event, fn) { this.on(event, fn); },
    emit(event, arg) { for (const fn of handlers.get(event) ?? []) fn(arg); },
    postMessage(message) { this.messages.push(message); },
    kill() { if (this.killed) return false; this.killed = true; return true; },
  };
}

function load(closeReply) {
  const children = [];
  const dialogs = [];
  const exits = [];
  const timers = [];
  let trayHandlers = null;
  const app = {
    isPackaged: false,
    isQuitting: false,
    requestSingleInstanceLock: () => true,
    setAppUserModelId() {},
    whenReady: () => ({ then(start) { app.start = start; } }),
    on() {},
    quit() {},
    getPath(name) {
      if (name === 'logs') throw new Error('no log dir in test');
      return 'C:/tmp/userData';
    },
  };
  const electron = {
    app,
    BrowserWindow: class {},
    utilityProcess: {
      fork() { const child = fakeProc(); children.push(child); return child; },
    },
    dialog: {
      showErrorBox(message, detail) { dialogs.push({ message, detail }); },
      async showMessageBox() { return { response: 1 }; },
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
    shell: { openExternal: async () => {}, openPath: async () => {} },
    session: { defaultSession: { setPermissionRequestHandler() {} } },
    ipcMain: { handle() {}, on() {} },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 720 } }) },
    nativeTheme: { themeSource: 'system' },
  };
  const policy = {
    reset() {},
    recordExit(uptimeMs) { exits.push(uptimeMs); return { restart: true, delayMs: 10 }; },
  };
  runInNewContext(source, {
    __dirname: 'C:/app/electron',
    console,
    module: { exports: {} },
    process: { env: {}, platform: process.platform },
    setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'node:path') return require('node:path');
      if (name === 'node:fs') return require('node:fs');
      if (name === 'node:crypto') return require('node:crypto');
            if (name === 'node:http') return {
        get() { return { on() { return this; }, destroy() {} }; },
        request(_url, _options, onResponse) {
          const req = new EventEmitter();
          req.setTimeout = () => req;
          req.destroy = error => req.emit('error', error);
          req.end = () => {
            if (closeReply instanceof Error) return req.emit('error', closeReply);
            const res = new EventEmitter();
            res.statusCode = closeReply.status;
            res.resume = () => {};
            res.setEncoding = () => {};
            onResponse(res);
            res.emit('data', JSON.stringify(closeReply.body));
            res.emit('end');
          };
          return req;
        },
      };
      if (name === './supervisor.cjs') return { createRestartPolicy: () => policy };
      if (name === './tray.cjs') return { buildTray(handlers) { trayHandlers = handlers; return { destroy() {} }; } };
      if (name === './update-check.cjs') return { checkForUpdates: async () => 'skipped' };
      if (name === './context-menu.cjs') return require('../electron/context-menu.cjs');
      throw new Error(`Unexpected module: ${name}`);
    },
  });
  assert.equal(children.length, 0, 'start() is called by whenReady().then, not on load');
  app.start();
  assert.equal(children.length, 1, 'start() forks the server child once');
  return { children, dialogs, exits, timers, get tray() { return trayHandlers; } };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('tray 重启服务 replaces the server child exactly once', async () => {
  const ctx = load();
  const [first] = ctx.children;

  ctx.tray.onRestartServer();
  assert.equal(first.killed, true, 'the old child is killed');

  // The old child's exit arrives asynchronously, exactly like the real event.
  first.emit('exit', 0);
  await tick(60);

  assert.equal(ctx.children.length, 2, 'one replacement child, not a duplicate');
  assert.equal(ctx.exits.length, 0, 'an intentional restart is not a crash');
  assert.equal(ctx.dialogs.length, 0, 'no crash-loop error dialog');

  // The supervisor must now own the replacement: quitting asks THAT child to
  // shut down (the bug left it tracking the duplicate that never started).
  ctx.tray.onQuit();
  assert.equal(ctx.children[1].messages.at(-1)?.type, 'shutdown');
  ctx.children[1].emit('exit', 0);
});

test('a second 重启服务 click while the restart is pending is a no-op', async () => {
  const ctx = load();
  const [first] = ctx.children;

  ctx.tray.onRestartServer();
  ctx.tray.onRestartServer();
  assert.equal(ctx.children.length, 1, 'no replacement is forked before the old child exits');

  first.emit('exit', 0);
  await tick(60);
  assert.equal(ctx.children.length, 2, 'the pending restart still replaces the child once');
  assert.equal(ctx.exits.length, 0);
});

test('a child that cannot be killed is replaced without waiting for an exit', async () => {
  const ctx = load();
  ctx.children[0].kill = () => false; // already terminating
  ctx.tray.onRestartServer();
  assert.equal(ctx.children.length, 2, 'the replacement starts immediately');

  // A late exit from the superseded child must not start a third one.
  ctx.children[0].emit('exit', 0);
  await tick(40);
  assert.equal(ctx.children.length, 2);
  assert.equal(ctx.exits.length, 0);
});

test('an unexpected child exit is still supervised', async () => {
  const ctx = load();
  ctx.children[0].emit('exit', 1);
  await tick(60);
  assert.equal(ctx.children.length, 2, 'the supervisor restarts a crashed child');
  assert.equal(ctx.exits.length, 1, 'the crash is recorded by the restart policy');
  assert.equal(ctx.dialogs.length, 0);
});

test('tray close failure surfaces the server explanation', async () => {
  const ctx = load({ status: 409, body: { error: 'waiting for current task' } });
  ctx.tray.onCloseBrowser();
  assert.equal(ctx.dialogs.length, 1);
  assert.match(ctx.dialogs[0].detail, /waiting for current task/);
});

test('tray close failure from a verified-profile rejection surfaces the explanation', async () => {
  const ctx = load({ status: 500, body: { error: 'foreign browser profile' } });
  ctx.tray.onCloseBrowser();
  assert.equal(ctx.dialogs.length, 1);
  assert.match(ctx.dialogs[0].detail, /foreign browser profile/);
});

test('tray close request failure is not a silent no-op', async () => {
  const ctx = load(new Error('connect ECONNREFUSED'));
  ctx.tray.onCloseBrowser();
  assert.equal(ctx.dialogs.length, 1);
});

test('successful tray close does not interrupt the user with an error', async () => {
  const ctx = load({ status: 200, body: { success: true } });
  ctx.tray.onCloseBrowser();
  assert.equal(ctx.dialogs.length, 0);
});
test('a response lacking explicit close success is treated as a failure', async () => {
  const ctx = load({ status: 200, body: { unexpected: true } });
  ctx.tray.onCloseBrowser();
  assert.equal(ctx.dialogs.length, 1);
});