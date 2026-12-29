import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { watchCover } from '../src/platforms/cover-preview.js';

test('cover verification requires a new loaded preview after cropping', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  const image = width => 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="8"/>`);
  await page.setContent(`<img src="${image(10)}"><div style="height:20px"></div>`);
  const img = page.locator('img');
  const changed = await watchCover(img);
  await assert.rejects(changed(1), /新封面/);
  const banner = await watchCover(img, 2.5);
  for (const src of ['data:image/png;base64,AAAA', image(1), image(15)]) {
    await img.evaluate((el, url) => { el.src = url; }, src);
    await assert.rejects(banner(1), /新封面/);
  }
  await img.evaluate((el, url) => { setTimeout(() => { el.src = url; }, 200); }, image(20));
  await banner(3000);

  const bg = page.locator('div');
  const decoded = await watchCover(bg);
  await bg.evaluate(el => { el.style.backgroundImage = 'url("data:image/png;base64,AAAA")'; });
  await assert.rejects(decoded(1), /新封面/);
  await bg.evaluate((el, url) => { el.style.backgroundImage = 'url("' + url + '")'; }, image(30));
  await decoded(3000);
});
