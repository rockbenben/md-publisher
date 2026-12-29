import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { marked } from 'marked';
import { parseArticleString, firstContentImageSrc, stripFirstImage, preprocessCallouts } from '../src/parser.js';
import { transformContent as zhihu } from '../src/platforms/zhihu.js';
import { transformContent as sspai } from '../src/platforms/sspai.js';
import { parseSegments } from '../src/platforms/x.js';
import { verifyBody } from '../src/platforms/verify-body.js';
import { pasteHtml, pasteText } from '../src/browser.js';

for (const fence of ['~~~', '````', '  ```']) {
  test('code examples stay intact through title, cover and platform transforms: ' + fence, () => {
    const code = '# 示例\n\n![示例](demo.png?imageMogr2/format/webp)\n\n> [!TIP]';
    const block = fence + 'c++\n' + code + '\n' + fence;
    const md = block + '\n\n# 正文\n\n![甲](a.png)\n\n![乙](b.png)';
    assert.equal(parseArticleString(md, 'demo.md').meta.title, '正文');
    assert.equal(firstContentImageSrc(md), 'a.png');
    assert.equal(stripFirstImage(md), md.replace('![甲](a.png)\n', ''));
    for (const transform of [preprocessCallouts, zhihu, sspai]) assert.ok(transform(md).startsWith(block), transform.name);
    const parsed = parseSegments(md);
    assert.deepEqual(parsed.images.map(i => i.src), ['a.png', 'b.png']);
    assert.equal(parsed.codeBlocks[0].lang, 'c++');
    assert.equal(parsed.codeBlocks[0].content, code);
  });
}

test('a shorter fence inside a Markdown example does not expose its images', () => {
  const example = '```md\n![示例](inner.png)\n```';
  const md = '````markdown\n' + example + '\n````\n![正文](outer.png)';
  assert.equal(firstContentImageSrc(md), 'outer.png');
  const { images, codeBlocks } = parseSegments(md);
  assert.deepEqual(images.map(i => i.src), ['outer.png']);
  assert.equal(codeBlocks[0].content, example);
});

test('an interrupted permission request cannot write or paste after cancellation or a redirect', async () => {
  for (const paste of [pasteText, pasteHtml]) {
    for (const reason of ['cancel', 'redirect']) {
      let url = 'https://juejin.cn/editor/drafts/new';
      const signal = new AbortController();
      let writes = 0;
      const page = {
        url: () => url,
        context: () => ({ grantPermissions: async () => {
          if (reason === 'cancel') signal.abort();
          else url = 'https://unexpected.invalid/';
        } }),
        evaluate: async () => { writes++; return false; },
      };
      await assert.rejects(paste(page, '#body', '正文', undefined, signal.signal), /取消|编辑器|abort/i);
      assert.equal(writes, 0);
    }
  }
});

test('complex editor readback and clipboard interruptions', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', route => route.request().resourceType() === 'image'
    ? route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"/>' })
    : route.fulfill({ contentType: 'text/html', body: '<div contenteditable="true" id="body"></div>' }));
  await page.goto('https://juejin.cn/isolated');
  const render = html => page.locator('#body').evaluate(async (el, html) => {
    el.innerHTML = html;
    await Promise.all([...el.querySelectorAll('img')].map(i => i.decode()));
  }, html);
  const status = (md, opts) => verifyBody(page, '#body', md, { timeout: 0, ...opts });
  const imgs = '![甲](https://img.invalid/a)\n\n![乙](https://img.invalid/b)';
  await t.test('loaded multi-image order, replacement and image-only bodies', async () => {
    const md = '正文\n\n' + imgs;
    await render(marked(md));
    assert.equal(await status(md), 'verified');
    await render(marked('正文\n\n' + imgs.split('\n\n').reverse().join('\n\n')));
    assert.equal(await status(md), 'review');
    await render(marked(md.replace('/b)', '/a)')));
    assert.equal(await status(md), 'review');
    await render(marked(imgs));
    assert.equal(await status(imgs), 'verified');
  });
  await t.test('table boundaries, inline code and indentation are checked independently', async () => {
    const md = '前言 `a + b`\n\n|甲|乙|\n|---|---|\n|1|23|\n\n```js\nif (x) {\n  go()\n}\n```';
    const html = marked(md);
    await render(html);
    assert.equal(await status(md), 'verified');
    for (const altered of [html.replace(/1<\/td>\s*<td>23/, '12</td><td>3'),
      html.replace('<code>a + b</code>', 'a + b'), html.replace('  go()', 'go()'), html.replace('  go()', '&nbsp; go()')]) {
      assert.notEqual(altered, html);
      await render(altered);
      assert.equal(await status(md), 'review');
    }
  });
  await t.test('a nested CodeMirror snippet is not the entire rich body', async () => {
    await render('前言<div contenteditable="false"><div class="CodeMirror">snippet</div></div>结尾');
    await page.locator('.CodeMirror').evaluate(el => { el.CodeMirror = { getValue: () => 'snippet' }; });
    assert.equal(await status('前言\n\n```js\nsnippet\n```\n\n结尾'), 'review');
    assert.equal(await status('snippet'), 'review');
  });
  await t.test('long body detects missing middle and duplicated tail', async () => {
    const md = '开头\n\n' + '长正文甲乙丙。'.repeat(2500) + '中段' + '多次换段。'.repeat(2500) + '\n\n结尾';
    for (const actual of [md, md.replace('中段', ''), md + '结尾']) {
      await render(marked(actual));
      assert.equal(await status(md), actual === md ? 'verified' : 'review');
    }
  });
  await t.test('permission denial never pastes stale data or selects existing content', async () => {
    await render('原稿');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        write: async () => { throw new DOMException('denied', 'NotAllowedError'); },
        writeText: async () => { throw new DOMException('denied', 'NotAllowedError'); },
      } });
    });
    for (const paste of [pasteHtml, pasteText]) await assert.rejects(paste(page, '#body', '测试'), /剪贴板写入失败/);
    assert.equal(await page.innerText('#body'), '原稿');
  });
  await t.test('cancellation interrupts a pending readback without modifying the draft', async () => {
    const controller = new AbortController();
    const pending = status('尚未转换', { timeout: 2000, signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(await page.innerText('#body'), '原稿');
  });
  await t.test('closing the editor cannot produce a successful review', async () => {
    await page.close();
    await assert.rejects(status('正文'), /关闭|closed/);
  });
});
