import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { chromium } from 'playwright';
import { getContext, newBlankPage } from '../src/browser-connection.js';
import { openPage } from '../src/browser.js';

test('a slow CDP handshake does not launch another Chrome, but a refused port does', async t => {
  const oldPath = process.env.CHROME_PATH;
  process.env.CHROME_PATH = process.execPath;
  const launch = t.mock.method(childProcess, 'spawn', () => { throw new Error('mock launch'); });
  syncBuiltinESMExports();
  t.after(() => {
    launch.mock.restore();
    syncBuiltinESMExports();
    if (oldPath === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = oldPath;
  });
  const timeout = Object.assign(new Error('handshake timed out'), { name: 'TimeoutError' });
  const connect = t.mock.method(chromium, 'connectOverCDP', async () => { throw timeout; });
  await assert.rejects(getContext(), err => err.code === 'BROWSER_CONNECTION' && err.stage === 'attach' && err.cause === timeout);
  assert.equal(launch.mock.callCount(), 0);
  assert.ok(connect.mock.calls[0].arguments[1].timeout > 42473);
  connect.mock.mockImplementation(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1'); });
  await assert.rejects(getContext(), /mock launch/);
  assert.equal(launch.mock.callCount(), 1);

  // Chrome has started listening but is still restoring old tabs. Never
  // abandon that handshake every 3s or spawn again on a slow restore.
  launch.mock.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  let attempts = 0;
  connect.mock.mockImplementation(async () => {
    if (++attempts === 1) throw new Error('connect ECONNREFUSED');
    throw timeout;
  });
  await assert.rejects(getContext(), err => err.stage === 'attach');
  assert.equal(attempts, 2);
  assert.equal(launch.mock.callCount(), 2);
  assert.equal(connect.mock.calls.at(-1).arguments[1].timeout, connect.mock.calls[0].arguments[1].timeout);
});

test('cancelling a shared connection never navigates a late tab or starts a second handshake', async t => {
  const pending = Promise.withResolvers();
  const connect = t.mock.method(chromium, 'connectOverCDP', () => pending.promise);
  const controller = new AbortController();
  const opening = openPage('https://example.invalid/', controller.signal);
  const other = getContext();
  controller.abort();
  await assert.rejects(opening, /取消/);
  pending.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  await assert.rejects(other, err => err.stage === 'attach');
  assert.equal(connect.mock.callCount(), 1);
});

test('late tabs after cancellation are released only while blank', async () => {
  for (const url of ['about:blank', 'https://example.invalid/edit']) {
    const pending = Promise.withResolvers();
    const controller = new AbortController();
    let closed = false;
    const opening = newBlankPage({ newPage: () => pending.promise }, controller.signal);
    controller.abort();
    await assert.rejects(opening);
    pending.resolve({ url: () => url, close: () => { closed = true; } });
    await pending.promise;
    assert.equal(closed, url === 'about:blank');
  }
});

test('wrong profile disconnects before opening a target page', async t => {
  let disconnected = false;
  const urls = [];
  const ctx = { newPage: async () => ({
    goto: async url => urls.push(url),
    locator: () => ({ textContent: async () => '/missing-profile/Default' }),
    close: async () => {},
  }) };
  t.mock.method(chromium, 'connectOverCDP', async () => ({
    contexts: () => [ctx], close: async () => { disconnected = true; },
  }));
  await assert.rejects(openPage('https://example.invalid/'), err => err.stage === 'profile');
  assert.equal(disconnected, true);
  assert.deepEqual(urls, ['chrome://version/']);
});
