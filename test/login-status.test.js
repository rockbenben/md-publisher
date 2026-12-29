import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { checkOnePlatform } from '../src/login-status.js';
import { PLATFORMS } from '../src/config.js';
import { profileMatches } from '../src/browser-connection.js';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cfg = { url: 'https://example.com/write', checkUrl: 'https://example.com/', checkSelector: '.account', loginUrlPattern: /^\/login$/, usernameJs: 'name' };
const fake = ({ status = 200, url = cfg.checkUrl, found = true, name = 'user', fail = false } = {}) => ({
  goto: async (target, options) => {
    assert.equal(target, cfg.checkUrl);
    assert.equal(options.timeout, 30000);
    if (fail) throw new Error('connection failed');
    return { status: () => status };
  },
  url: () => url,
  waitForSelector: async (selector, options) => {
    assert.equal(selector, cfg.checkSelector);
    assert.equal(options.timeout, 15000);
    if (!found) throw new Error('timeout');
    return {};
  },
  evaluate: async () => name,
});

test('a confirmed account is logged in, even without a display name', async () => {
  for (const name of ['user', '', null]) {
    const result = await checkOnePlatform(fake({ name }), cfg);
    assert.equal(result.loggedIn, true);
    assert.equal(result.reason, 'account');
    assert.ok(Number.isFinite(result.checkedAt));
  }
});
test('busy dashboards can hydrate after the default account timeout', async () => {
  for (const id of ['wechat', 'smzdm', 'x']) {
    const page = fake();
    let waited;
    page.waitForSelector = async (_, options) => { waited = options.timeout; return {}; };
    const result = await checkOnePlatform(page, { ...cfg, accountTimeout: PLATFORMS[id].accountTimeout });
    assert.equal(result.loggedIn, true);
    assert.equal(waited, 30000);
  }
});
test('explicit login redirect wins over stale positive markup', async () => {
  const result = await checkOnePlatform(fake({ url: 'https://example.com/login' }), cfg);
  assert.equal(result.loggedIn, false);
  assert.equal(result.reason, 'login-page');
});
test('slow hydration or changed selector is unknown, not logged out', async () => {
  assert.equal((await checkOnePlatform(fake({ found: false }), cfg)).loggedIn, null);
});
test('network and access errors are unknown even if markup matches', async () => {
  for (const options of [{ status: 403 }, { status: 500 }, { fail: true }, { url: 'https://other.example.com/' }]) {
    assert.equal((await checkOnePlatform(fake(options), cfg)).loggedIn, null);
  }
});
test('all platform probes use explicit account selectors, not generic avatars', () => {
  for (const config of Object.values(PLATFORMS)) {
    assert.ok(config.checkSelector);
    assert.doesNotMatch(config.checkSelector, /\[class[~*]?=/);
    assert.doesNotMatch(config.checkUrl || config.url, /\/write|\/drafts\/new|\/compose\/articles/);
  }
});

test('guest control only proves logout when actually visible', async () => {
  const config = { ...cfg, loggedOutSelector: '.guest-login' };
  for (const visible of [true, false]) {
    const page = fake({ found: false });
    page.locator = (selector) => {
      assert.equal(selector, '.guest-login');
      return { filter: () => ({ first: () => ({ isVisible: async () => visible }) }) };
    };
    assert.equal((await checkOnePlatform(page, config)).loggedIn, visible ? false : null);
  }
});

test('WeChat and SMZDM read the account nickname on current and legacy dashboards', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const [config, current, legacy] of [
    [PLATFORMS.wechat, '<div class="mp_account_box"><span class="acount_box-nickname">Alice</span></div>',
      '<span class="weui-desktop-account__nickname">Alice</span>'],
    [PLATFORMS.smzdm, '<h1 class="user-profile-card__name">Alice</h1>',
      '<span class="info-stuff-nickname">Alice</span>'],
  ]) {
    const probe = {
      goto: async () => ({ status: () => 200 }),
      url: () => config.checkUrl || config.url,
      waitForSelector: selector => page.waitForSelector(selector, { timeout: 500 }),
      locator: selector => page.locator(selector),
      $: selector => page.$(selector),
    };
    await page.setContent('<img class="app-header__avatar"><a hidden class="header-user-panel__nickname">Other</a>');
    assert.equal((await checkOnePlatform(probe, config)).loggedIn, null);
    for (const html of [current, legacy]) {
      await page.setContent(html);
      const result = await checkOnePlatform(probe, config);
      assert.equal(result.loggedIn, true);
      assert.equal(result.username, 'Alice');
    }
  }
});

test('X landing page needs a visible sign-in field to prove logout', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  const probe = {
    goto: async () => ({ status: () => 200 }),
    url: () => 'https://x.com/',
    waitForSelector: async () => null,
    locator: selector => page.locator(selector),
  };
  await page.setContent('<input autocomplete="username"><input name="username_or_email" autocomplete="username webauthn" hidden>');
  assert.equal((await checkOnePlatform(probe, PLATFORMS.x)).loggedIn, null);
  await page.locator('[hidden]').evaluate(el => { el.hidden = false; });
  assert.equal((await checkOnePlatform(probe, PLATFORMS.x)).loggedIn, false);
});

test('CDP profile identity rejects another data directory', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  assert.equal(profileMatches(resolve(root, 'test'), root), true);
  assert.equal(profileMatches(resolve(root, 'test'), resolve(root, 'src')), false);
});
