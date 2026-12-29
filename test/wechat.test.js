import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { copyRenderedContent } from '../src/platforms/wechat.js';

test('WeChat waits for a fresh Doocs copy confirmation and rejects missing or stale feedback', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <button aria-label="公众号格式" title="公众号格式" onclick="setTimeout(() => { receipt.hidden = false; }, 650)">复制</button>
    <div id="receipt" hidden>已复制渲染后的内容到剪贴板，可直接到公众号后台粘贴。</div>`);
  assert.equal(await copyRenderedContent(page, 3000), true);
  assert.ok(await page.locator('#receipt').isVisible());
  assert.equal(await copyRenderedContent(page, 200), false);
  await page.setContent('<button>复制</button><div>复制失败</div>');
  assert.equal(await copyRenderedContent(page, 300), false);
});
