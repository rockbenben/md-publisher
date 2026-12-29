import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openSmzdmEditor, setSmzdmCover } from '../src/platforms/smzdm.js';

test('SMZDM targets only a new blank editor on its own origin, in either tab mode', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const ctx = await browser.newContext();
  const listing = 'https://post.smzdm.com/tougao/';
  let target, href, title, body;
  await ctx.route('**/*', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: route.request().url() === listing
      ? `<a href="/edit/old">旧稿</a><a class="release-new J_create_draft" target="${target}" href="${href}">发布新文章</a>`
      : `<textarea class="article-title" placeholder="请输入文章标题">${title}</textarea><div class="ProseMirror" style="min-height:40px" contenteditable="true">${body}</div>`,
  }));
  const page = await ctx.newPage();
  for (const tab of ['_blank', '_self']) {
    [target, href, title, body] = [tab, '/edit/123', '', '<p><br></p>'];
    await page.goto(listing);
    const editor = await openSmzdmEditor(page);
    assert.equal(editor === page, tab === '_self');
    assert.equal(editor.url(), 'https://post.smzdm.com/edit/123');
    if (editor !== page) await editor.close();
  }
  await page.goto(listing);
  await page.setContent(`<button onclick="const w=window.open('about:blank'); setTimeout(()=>w.location.href='https://post.smzdm.com/edit/late',350)">发布新文章</button>`);
  const late = await openSmzdmEditor(page);
  assert.equal(late.url(), 'https://post.smzdm.com/edit/late');
  await late.close();
  await page.goto('https://post.smzdm.com/edit/123');
  await page.locator('body').evaluate(el => el.insertAdjacentHTML('beforeend', '<div class="form-imgs"><div class="image-url"><img></div></div>'));
  await assert.rejects(openSmzdmEditor(page), /非空/);
  for (const setup of [
    ['/edit/123', '旧标题', ''], ['/edit/123', '', '旧正文'], ['/edit/123', '', '<img>'],
    ['https://other.invalid/edit/123', '', ''], ['/another', '', ''],
  ]) {
    [href, title, body] = setup;
    await page.goto(listing);
    await assert.rejects(openSmzdmEditor(page), /非空|编辑页/);
  }
});

test('SMZDM confirms only the crop and waits for a loaded preview in automatic mode', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  const png = (await page.screenshot({ clip: { x: 0, y: 0, width: 16, height: 16 } })).toString('base64');
  for (const auto of [false, true]) {
    await page.setContent(`
      <button onclick="document.title='wrong'">确认</button>
      <div class="form-imgs"><button class="img-upload-btn" onclick="upload.hidden=false">添加封面图</button>
        <div class="image-url" id="preview"></div></div>
      <div class="btn-item" id="upload" hidden><input type="file" onchange="choose.hidden=false"></div>
      <button hidden id="choose" onclick="crop.hidden=false">设为封面图</button>
      <div hidden id="crop" class="el-dialog"><div class="cropper-container"></div>
        <button onclick="crop.hidden=true; setTimeout(showPreview,150)">确认</button>
        <script>
          function showPreview() {
            const reader = new FileReader();
            reader.onload = () => {
              const img = new Image();
              img.src = reader.result;
              document.querySelector('#preview').append(img);
            };
            reader.readAsDataURL(document.querySelector('input').files[0]);
          }
        </script>
      </div>`);
    assert.equal(await setSmzdmCover(page, png, auto), true);
    assert.equal(await page.title(), '');
    assert.equal(await page.locator('#crop').isVisible(), !auto);
    if (auto) assert.equal(await page.locator('#preview img').evaluate(img => img.naturalWidth), 16);
  }
});
