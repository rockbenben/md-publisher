import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const smoke = fileURLToPath(new URL('../e2e/electron-smoke.mjs', import.meta.url));
const hookSource = `
import { registerHooks } from 'node:module';
const mock = ${JSON.stringify('data:text/javascript,' + encodeURIComponent(`
import { join } from 'node:path';
export const _electron = {
  async launch({ args }) {
    console.log('FIXTURE_PROFILE=' + args.find((arg) => arg.startsWith('--user-data-dir=')).split('=').slice(1).join('='));
    if (process.env.SMOKE_MOCK === 'launch-error') throw new Error('fixture launch failure');
    return {
      async firstWindow() {
        let routeHandler;
        const locator = {
          async waitFor() {},
          async boundingBox() { return { x: 0, y: 0, width: 120, height: 40 }; },
          async isEnabled() { return false; },
          async count() { return this.selector === '.editor-results strong' ? 1 : 0; },
          getByText() { return this; },
          first() { return this; },
          filter() { return this; },
          async fill() {},
          async setInputFiles() {},
          async focus() {},
          async press() { await routeHandler?.({ fulfill: async () => {} }); },
          async click() { this.checked = !this.checked; },
          async isChecked() { return !!this.checked; },
          async getAttribute() { return 'true'; },
        };
        return {
          async waitForRequest(path) {
            if (path.endsWith('/cancel-publish')) return { postDataJSON: () => ({ taskId: 'reload-test' }) };
            const dir = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
            return { postDataJSON: () => ({ filePaths: [1, 2, 3], coverOverrides: { [join(dir, 'tutorial.md')]: 'fixture', [join(dir, 'inline.md')]: 'https://images.example.test/cover.png?x=1&y=2' } }) };
          },
          keyboard: { async press() {} },
          async setViewportSize() {},
          async reload() {},
          async waitForURL() {},
          async waitForLoadState() {},
          async waitForFunction() {},
          getByRole() { return locator; },
          getByText() { return locator; },
          locator(selector) { locator.selector = selector; return locator; },
          async route(_pattern, handler) { routeHandler = handler; },
          async evaluate(fn) {
            return fn.toString().includes('/api/platforms')
              ? (process.env.SMOKE_MOCK === 'pass' ? [{ id: 'fixture' }] : [])
              : 404;
          },
        };
      },
      async close() {},
    };
  },
};
`))};
registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === 'playwright' ? { url: mock, shortCircuit: true } : nextResolve(specifier, context);
  },
});
`;

for (const [scenario, exitCode] of [['pass', 0], ['fail', 1], ['launch-error', 1]]) {
  test(`desktop smoke removes its own temporary profile (${scenario})`, () => {
    const tempRoot = realpathSync(tmpdir());
    const fixture = mkdtempSync(join(tempRoot, 'md-publisher-profile-test-'));
    try {
      const result = spawnSync(process.execPath, [
        '--import', 'data:text/javascript,' + encodeURIComponent(hookSource), smoke,
      ], {
        encoding: 'utf8',
        env: { ...process.env, TEMP: fixture, TMP: fixture, TMPDIR: fixture, SMOKE_MOCK: scenario },
        timeout: 10000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, exitCode, result.stderr);
      const profile = result.stdout.match(/^FIXTURE_PROFILE=(.+)$/m)?.[1].trim();
      assert.ok(profile, result.stdout);
      assert.equal(dirname(profile), fixture);
      assert.equal(existsSync(profile), false, 'smoke left its temporary Electron profile behind');
    } finally {
      const resolved = realpathSync(fixture);
      if (dirname(resolved) === tempRoot && basename(resolved).startsWith('md-publisher-profile-test-')) {
        rmSync(resolved, { recursive: true, force: true });
      }
    }
  });
}
