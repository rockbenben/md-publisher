import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { verifyBody } from '../src/platforms/verify-body.js';
import { editorResult } from '../src/editor-result.js';
import { pasteText, pasteHtml } from '../src/browser.js';

test('uncertain body goes to review without claiming verified content', () => {
  const flags = { filledTitle: true, bodyStatus: 'review' };
  const result = editorResult('知乎', { meta: {}, content: '稿件' }, flags);
  assert.ok(result.success && result.needsReview);
  assert.match(result.message, /正文未确认/);
  assert.doesNotMatch(result.message, /已填入标题、正文/);
  for (const bodyStatus of ['failed', 'markers']) {
    assert.equal(editorResult('X', { meta: {}, content: '稿件' }, { ...flags, bodyStatus }).success, false);
  }
});

test('clipboard writes only request write access for configured origins', async () => {
  const grants = [];
  const page = {
    url: () => 'https://md.doocs.org/',
    context: () => ({ grantPermissions: async (...args) => { grants.push(args); } }),
    evaluate: async () => false,
  };
  await assert.rejects(pasteText(page, '#body', '正文'), /剪贴板写入失败/);
  page.url = () => 'https://juejin.cn.example.org/';
  await assert.rejects(pasteHtml(page, '#body', '正文'), /平台编辑器/);
  assert.deepEqual(grants, [[['clipboard-write'], { origin: 'https://md.doocs.org' }]]);
});

test('local editor reads back paste, delayed conversion, rejection, wrong focus and X markers', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
    <meta charset="utf-8">
    <div contenteditable id="title" data-placeholder="标题">正文</div>
    <div id="body" contenteditable></div>
    <div id="wechat" contenteditable="true"><div class="editor_content_placeholder ProseMirror-widget" contenteditable="false">从这里开始写正文</div><section><br></section></div>
    <textarea id="other"></textarea>
    <div id="wrapper"><div class="CodeMirror"></div></div>
    <script>
      document.querySelector('.CodeMirror').CodeMirror = { getValue: () => '完整正文' };
    </script>` }));
  await page.goto('https://juejin.cn/editor-test');
  const check = (selector, text, options) => verifyBody(page, selector, text, { timeout: 180, ...options });
  assert.equal(await check('#wechat', '从这里开始写正文'), 'failed');
  await page.fill('#wechat', '从这里开始写正文');
  assert.equal(await check('#wechat', '从这里开始写正文'), 'verified');
  await pasteText(page, '#body', '正文');
  assert.equal(await check('#body', '正文'), 'verified');
  assert.equal(await check('#title', '正文'), 'failed');
  assert.equal(await check('#wrapper', '完整正文'), 'verified');
  assert.equal(await check('#missing', '正文'), 'review');
  assert.equal(await check('#body', '正文缺了后半段'), 'review');
  await pasteHtml(page, '#body', '<p><b>甲</b> &amp; 乙</p>');
  assert.equal(await check('#body', '**甲** & 乙'), 'verified');
  const md = '**重点** [参考](https://example.org)\n\n![图](local.png)\n\n```js\na + b\n```';
  const image = '<img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%2216%22/%3E">';
  const rich = `<b>重点</b> <a href="https://example.org/">参考</a>${image}<pre><code>a + b</code></pre>`;
  const render = html => page.locator('#body').evaluate((el, value) => { el.innerHTML = value; }, html);
  await render(rich);
  assert.equal(await check('#body', md), 'verified');
  await render('<b>标题</b><span style="font-weight:700">重点</span>');
  assert.equal(await check('#body', '标题 **重点**'), 'verified');
  await render('引用');
  assert.equal(await check('#body', '> 引用', { timeout: 0 }), 'review');
  await render('列值');
  assert.equal(await check('#body', '|列|\n|---|\n|值|', { timeout: 0 }), 'review');
  for (const altered of [
    rich.replace(image, ''), rich.replace(image, image + image), rich.replace(image, '<img src="data:,broken">'),
    rich.replace('example.org', 'example.net'), rich.replace('<b>重点</b>', '重点'),
    rich.replace('<pre><code>a + b</code></pre>', 'a + b'), rich.replace('a + b', 'a+b'),
  ]) {
    await render(altered);
    assert.equal(await check('#body', md, { timeout: 0 }), 'review', altered);
  }
  await page.fill('#other', md);
  assert.equal(await check('#other', md), 'verified');
  await render(`正文${image}`);
  assert.equal(await check('#body', '正文', { checkMarkers: true, uploadedImages: 1 }), 'verified');
  assert.equal(await check('#body', '正文', { checkMarkers: true, uploadedImages: 2, timeout: 0 }), 'review');
  await page.fill('#body', '');
  await page.fill('#other', '正文');
  assert.equal(await check('#other', '完全不同的内容'), 'failed');
  assert.equal(await check('#body', '正文'), 'failed');
  await page.evaluate(() => globalThis.document.querySelector('#body').onpaste = e => e.preventDefault());
  await pasteText(page, '#body', '正文');
  assert.equal(await check('#body', '正文'), 'failed');
  await page.evaluate(() => { setTimeout(() => { globalThis.document.querySelector('#body').textContent = '正文'; }, 40); });
  assert.equal(await check('#body', '正文'), 'verified');
  await page.evaluate(() => {
    const meta = globalThis.document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy';
    meta.content = "require-trusted-types-for 'script'";
    globalThis.document.head.append(meta);
  });
  await page.fill('#body', '');
  assert.equal(await check('#body', '正文'), 'failed');
  await page.fill('#body', '正文\u200b___IMG_2___\u200b');
  assert.equal(await check('#body', '正文', { checkMarkers: true }), 'markers');
});
