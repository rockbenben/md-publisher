import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareCoverImage } from '../src/parser.js';
import { prepareDraft } from '../src/platforms/draft.js';
import { fillJuejinDrawer } from '../src/platforms/juejin.js';
import * as platforms from '../src/platforms/index.js';

test('all six platforms reject a cancelled task before opening an editor', async () => {
  const signal = AbortSignal.abort();
  for (const publish of Object.values(platforms)) {
    await assert.rejects(publish({}, { signal }), { name: 'AbortError' });
  }
});

test('cancelling a stalled download leaves the cover eligible for a later retry', { timeout: 5000 }, async t => {
  const server = createServer();
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const article = { meta: { cover: 'http://127.0.0.1:' + server.address().port + '/test.png' } };
  const controller = new AbortController();
  const result = prepareCoverImage(null, article, { signal: controller.signal });
  await once(server, 'request');
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(article._coverRaw, undefined);
});

test('cancelling editor waits leaves the tab intact and prevents delayed clicks', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<input id="title" value="已有标题"><div id="body" contenteditable="true"></div>');
  const controller = new AbortController();
  const pending = prepareDraft(page, 'sspai', '#title', '#missing', '新标题', { signal: controller.signal });
  await delay(80);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(await page.inputValue('#title'), '已有标题');

  const next = new AbortController();
  const drawer = fillJuejinDrawer(page, { category: ['后端'] }, { signal: next.signal });
  await delay(100);
  next.abort();
  await assert.rejects(drawer, { name: 'AbortError' });
  await page.setContent('<header class="editor-header"><button class="xitu-btn" onclick="this.remove()">发布</button></header>');
  await delay(300);
  assert.equal(await page.locator('button').count(), 1);
  assert.equal(page.isClosed(), false);
});
