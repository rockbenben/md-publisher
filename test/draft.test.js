import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { draftRef, prepareDraft } from '../src/platforms/draft.js';
import { runJobs } from '../src/run-jobs.js';
import { pasteText } from '../src/browser.js';

const urls = {
  zhihu: 'https://zhuanlan.zhihu.com/p/2120497597643282243/edit',
  wechat: 'https://mp.weixin.qq.com/cgi-bin/appmsg?isNew=1&token=123',
  x: 'https://x.com/compose/articles/edit/555',
  juejin: 'https://juejin.cn/editor/drafts/222',
  smzdm: 'https://post.smzdm.com/edit/abcd',
  sspai: 'https://sspai.com/write',
};

test('only platform IDs survive a failure, never query strings or a foreign URL', async () => {
  assert.equal(draftRef('wechat', urls.wechat), 'unknown');
  assert.equal(draftRef('wechat', urls.wechat + '&appmsgid=234'), '234');
  assert.equal(draftRef('x', urls.x.replace('x.com', 'x.com.invalid')), 'unknown');
  const [failed] = await runJobs([{ article: { meta: { title: '测试' } }, platformIds: ['zhihu'] }], {
    record() {},
    publishers: { zhihu: (_, options) => {
      options.onDraft({ url: () => urls.zhihu + '?secret=123' });
      throw new Error('中断 ' + urls.wechat);
    } },
  });
  assert.equal(failed.success, false);
  assert.doesNotMatch(failed.message, /token=/);
  assert.equal(failed.draftRef, '2120497597643282243');
});

test('six editors refuse existing drafts before title changes and stop on later content or focus changes', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  const blank = '<input id="title"><div contenteditable="true" id="body" style="min-height:50px"></div><input id="other">';
  await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: blank }));
  for (const [id, url] of Object.entries(urls)) {
    await page.goto(url);
    const prepare = () => prepareDraft(page, id, '#title', '#body', '新标题', {});
    await page.fill('#body', '保留原文');
    await assert.rejects(prepare(), /保护原稿/);
    assert.equal(await page.inputValue('#title'), '');
    assert.equal(await page.innerText('#body'), '保留原文');
    await page.fill('#body', '');
    await page.fill('#title', '原标题');
    await assert.rejects(prepare(), /保护原稿/);
    assert.equal(await page.inputValue('#title'), '原标题');
    await page.fill('#title', '');
    const draft = await prepare();
    await page.focus('#other');
    await assert.rejects(draft.beforePaste(), /焦点异常/);
    await page.fill('#body', '延迟恢复的草稿');
    await assert.rejects(draft.beforePaste(), /保护原稿/);
    assert.equal(await page.innerText('#body'), '延迟恢复的草稿');
    await page.fill('#body', '');
    await pasteText(page, draft.selector, '测试正文', draft.beforePaste);
    assert.equal(await page.innerText('#body'), '测试正文');
  }
  // A rich editor can contain an empty CodeMirror widget beside existing text.
  await page.goto(urls.sspai);
  await page.locator('#body').evaluate(el => {
    el.innerHTML = '保留原文<div class="CodeMirror"></div>';
    el.querySelector('.CodeMirror').CodeMirror = { getValue: () => '' };
  });
  await assert.rejects(prepareDraft(page, 'sspai', '#title', '#body', '新标题', {}), /保护原稿/);
  assert.equal(await page.inputValue('#title'), '');
  const wx = () => prepareDraft(page, 'wechat', '#title', '#body', '标题', {});
  await page.goto(urls.wechat + '&appmsgid=333');
  await assert.rejects(wx(), /保护原稿/);
  await page.goto(urls.wechat);
  await page.locator('#body').evaluate(el => { el.innerHTML = '<figure></figure>'; });
  await assert.rejects(wx(), /保护原稿/);
  await page.locator('#body').evaluate(el => { el.innerHTML = '<div class="editor_content_placeholder" contenteditable="false">从这里开始写正文</div>'; });
  assert.equal((await wx()).filledTitle, true);
});
