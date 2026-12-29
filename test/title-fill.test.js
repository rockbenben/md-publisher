import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fillTitle } from '../src/browser.js';

test('title fill survives body autofocus and verifies the settled field', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <input id="title" onfocus="setTimeout(() => document.querySelector('#body').focus(), 40)">
    <textarea id="body">原正文</textarea>
    <textarea id="rejected" oninput="setTimeout(() => this.value = '', 40)"></textarea>
    <div id="rich" contenteditable="true">旧标题</div>`);
  assert.equal(await fillTitle(page, '#title', '测试标题'), true);
  assert.equal(await page.inputValue('#body'), '原正文');
  assert.equal(await page.inputValue('#title'), '测试标题');
  assert.equal(await fillTitle(page, '#rejected', '不接受'), false);
  assert.equal(await fillTitle(page, '#rich', '富文本标题'), true);
  assert.equal(await page.innerText('#rich'), '富文本标题');
});
