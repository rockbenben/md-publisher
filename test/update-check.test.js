import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../electron/update-check.cjs', import.meta.url), 'utf8');
const releases = 'https://github.com/rockbenben/md-publisher/releases/latest';

function fixture({ platform, env = {}, isPackaged = true, answers = [], available = true, waitForCheck }) {
  const calls = [];
  const module = { exports: {} };
  const electron = {
    app: { isPackaged },
    dialog: {
      async showMessageBox(options) {
        calls.push(options.message);
        return { response: answers.shift() ?? 1 };
      },
    },
    shell: { async openExternal(url) { calls.push(url); } },
  };
  const autoUpdater = {
    on() {},
    async checkForUpdates() {
      calls.push('check');
      await waitForCheck;
      return { isUpdateAvailable: available, updateInfo: { version: '9.9.9' } };
    },
    async downloadUpdate() { calls.push('download'); },
    quitAndInstall() { calls.push('install'); },
  };
  runInNewContext(source, {
    console,
    module,
    process: { platform, env },
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'electron-updater') return { autoUpdater };
      if (name === '../package.json') return { repository: { url: 'git+https://github.com/rockbenben/md-publisher.git' } };
      throw new Error(`Unexpected module: ${name}`);
    },
  });
  return { check: (manual) => module.exports.checkForUpdates({ getWindow: () => null, manual }), calls };
}

for (const [label, platform, env] of [
  ['macOS', 'darwin', {}],
  ['Windows portable', 'win32', { PORTABLE_EXECUTABLE_DIR: 'C:/Apps' }],
  ['Linux DEB/RPM', 'linux', {}],
]) {
  test(`${label} only offers the release page on a manual check`, async () => {
    const { check, calls } = fixture({ platform, env, answers: [1, 0] });
    assert.equal(await check(false), 'skipped');
    assert.deepEqual(calls, []);
    assert.equal(await check(true), 'manual');
    assert.deepEqual(calls, ['请手动更新']);
    assert.equal(await check(true), 'manual');
    assert.deepEqual(calls, ['请手动更新', '请手动更新', releases]);
  });
}

for (const [label, platform, env] of [
  ['Windows NSIS', 'win32', {}],
  ['Linux AppImage', 'linux', { APPIMAGE: '/home/user/md-publisher.AppImage' }],
]) {
  test(`${label} still requires separate consent to download and install`, async () => {
    const { check, calls } = fixture({ platform, env, answers: [1, 0, 1, 0, 0] });
    assert.equal(await check(true), 'available');
    assert.equal(await check(true), 'downloaded');
    assert.equal(await check(true), 'downloaded');
    assert.deepEqual(calls, [
      'check', '发现新版本 v9.9.9',
      'check', '发现新版本 v9.9.9', 'download', '新版本 v9.9.9 已下载',
      'check', '发现新版本 v9.9.9', 'download', '新版本 v9.9.9 已下载', 'install',
    ]);
  });
}

test('development does not check for updates', async () => {
  const { check, calls } = fixture({ platform: 'win32', isPackaged: false });
  assert.equal(await check(false), 'skipped');
  assert.equal(await check(true), 'skipped');
  assert.deepEqual(calls, ['开发运行不检查更新']);
});

test('startup, settings, and tray checks share one confirmation flow', async () => {
  const { check, calls } = fixture({ platform: 'win32', answers: [0, 0] });
  const results = await Promise.all([check(false), check(true), check(true)]);
  assert.deepEqual(results, ['downloaded', 'downloaded', 'downloaded']);
  assert.deepEqual(calls, [
    'check', '发现新版本 v9.9.9', 'download', '新版本 v9.9.9 已下载', 'install',
  ]);
});

test('a manual request joining a startup check still gets the up-to-date result', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { check, calls } = fixture({ platform: 'win32', available: false, waitForCheck: promise });
  const background = check(false);
  await Promise.resolve();
  assert.deepEqual(calls, ['check']);
  const manual = check(true);
  resolve();
  assert.deepEqual(await Promise.all([background, manual]), ['upToDate', 'upToDate']);
  assert.deepEqual(calls, ['check', '\u5df2\u662f\u6700\u65b0\u7248\u672c']);
  assert.equal(await check(false), 'upToDate');
  assert.deepEqual(calls, ['check', '\u5df2\u662f\u6700\u65b0\u7248\u672c', 'check']);
});
