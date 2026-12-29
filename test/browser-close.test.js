import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

// A freshly imported module models restarting md-publisher: its detached
// browser may still exist, but it has no in-memory connection or child handle.
const root = mkdtempSync(join(tmpdir(), 'mdpub-close-'));
const expected = join(root, 'user-data', 'Default');
const foreign = join(root, 'foreign', 'Default');
mkdirSync(expected, { recursive: true });
mkdirSync(foreign, { recursive: true });
const oldDataDir = process.env.MDPUB_DATA_DIR;
process.env.MDPUB_DATA_DIR = root;
const { closeContext } = await import('../src/browser-connection.js');
if (oldDataDir === undefined) delete process.env.MDPUB_DATA_DIR;
else process.env.MDPUB_DATA_DIR = oldDataDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

function browserWithProfile(profile) {
  const calls = [];
  const page = {
    goto: async url => calls.push(url),
    locator: () => ({ textContent: async () => profile }),
    close: async () => calls.push('close-probe'),
  };
  return {
    calls,
    contexts: () => [{ newPage: async () => page }],
    newBrowserCDPSession: async () => ({ send: async method => calls.push(method) }),
    close: async () => calls.push('disconnect'),
  };
}

test('closing after server restart reconnects to the existing verified browser', async t => {
  const browser = browserWithProfile(expected);
  const connect = t.mock.method(chromium, 'connectOverCDP', async () => browser);
  await closeContext();
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(browser.calls, ['chrome://version/', 'close-probe', 'Browser.close']);
});

test('closing refuses a foreign CDP profile without terminating it', async t => {
  const browser = browserWithProfile(foreign);
  t.mock.method(chromium, 'connectOverCDP', async () => browser);
  await assert.rejects(closeContext(), err => err.stage === 'profile');
  assert.deepEqual(browser.calls, ['chrome://version/', 'close-probe', 'disconnect']);
});

test('closing when no browser is listening is a no-op, not a launch', async t => {
  const connect = t.mock.method(chromium, 'connectOverCDP', async () => { throw new Error('connect ECONNREFUSED'); });
  await closeContext();
  assert.equal(connect.mock.callCount(), 1);
});

test('disconnecting after a failed close must not claim Chrome exited', async t => {
  const browser = browserWithProfile(expected);
  browser.newBrowserCDPSession = async () => ({ send: async () => { throw new Error('CDP close failed'); } });
  t.mock.method(chromium, 'connectOverCDP', async () => browser);
  await assert.rejects(closeContext(), err => err.stage === 'disconnect');
  assert.deepEqual(browser.calls, ['chrome://version/', 'close-probe', 'disconnect']);
});
