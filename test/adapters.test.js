import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { marked } from 'marked';
import { chromium } from 'playwright';

test('all six adapters fill only their new editor in an isolated browser', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mdpub-adapters-'));
  process.env.MDPUB_DATA_DIR = dir;
  const ctx = await chromium.launchPersistentContext(join(dir, 'user-data'), {
    channel: 'chrome', headless: true, serviceWorkers: 'block',
  }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  t.after(async () => {
    await ctx?.close();
    await rm(dir, { recursive: true, force: true });
  });
  if (!ctx) return t.skip('Chrome not installed');
  t.mock.method(chromium, 'connectOverCDP', async () => ctx.browser());
  const { runJobs } = await import('../src/run-jobs.js');
  const { setGuiMode } = await import('../src/browser.js');
  setGuiMode(true);

  // Simulate the sites' conversion step from actual pasted input.
  await ctx.exposeFunction('renderMarkdown', text => marked(text));
  const convert = `<script>
    async function convert() {
      const editor = document.querySelector('[contenteditable]');
      editor.innerHTML = await renderMarkdown(editor.innerText);
    }
    async function copyRichText() {
      const html = await renderMarkdown(document.querySelector('.CodeMirror').value);
      await navigator.clipboard.write([new ClipboardItem({'text/html': new Blob([html], { type: 'text/html' })})]);
      receipt.hidden = false;
    }
  </script>`;
  // Preserve indentation on text paste. A normal div substitutes NBSP in runs of spaces.
  const body = (cls) => '<div contenteditable="true" style="min-height:60px;white-space:pre-wrap" class="' + cls + '"></div>';
  const title = '<textarea class="article-title" placeholder="请输入文章标题"></textarea>';
  const editors = {
    'sspai.com/write': title + body('ck-content') + convert + '<button onclick="convert()">立即转换</button>',
    'zhuanlan.zhihu.com/write': title + body('public-DraftEditor-content') + convert + '<button style="position:fixed;left:-9999px">确认并解析</button><button style="position:fixed;top:0;right:0" onclick="convert();this.remove()">确认并解析</button>',
    'post.smzdm.com/tougao/': '<a class="release-new" target="_blank" href="/edit/abcd">发布新文章</a>',
    'post.smzdm.com/edit/abcd': title + body('ProseMirror'),
    'juejin.cn/editor/drafts/new': '<div class="coverselector_container"><img alt="add_cover" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2217%22 height=%2216%22/%3E"></div><div class="title-input"><input></div><div class="bytemd-editor"><div class="CodeMirror" onclick="this.querySelector(\'textarea\').focus()"><textarea></textarea></div></div><script>document.querySelector(".CodeMirror").CodeMirror={getValue:()=>document.querySelector("textarea").value,replaceSelection:s=>{document.querySelector("textarea").value=s;document.body.dataset.model="yes"}}</script><div class="bytemd-preview"><div class="markdown-body"><img src="https://assets.invalid/1"><img src="https://assets.invalid/2"></div></div>',
    'x.com/compose/articles': '<button data-testid="AppTabBar_Profile_Link" aria-label="create" onclick="location.href=\'/compose/articles/edit/123\'">撰写</button>',
    'x.com/compose/articles/edit/123': title + body('public-DraftEditor-content'),
    'md.doocs.org/': convert + '<textarea class="CodeMirror"></textarea><button aria-label="公众号格式" onclick="copyRichText()">复制</button><span id="receipt" hidden>已复制渲染后的内容到剪贴板</span>',
    'mp.weixin.qq.com/': '<script>history.replaceState({}, "", "/cgi-bin/home?token=123")</script><div class="new-creation__menu">新的创作</div>',
    'mp.weixin.qq.com/cgi-bin/appmsg': title + '<section class="js_editor_area">' + body('ProseMirror') + '</section>',
  };
  // Intercept every request including popups. Never fall back to the network.
  await ctx.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.host === 'assets.invalid') {
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>' });
    }
    const html = editors[u.host + u.pathname];
    return html ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : route.abort();
  });
  const platformIds = ['sspai', 'zhihu', 'smzdm', 'juejin', 'wechat', 'x'];
  const content = [
    '首段 **加粗** 与 `a + b`',
    '第一张 ![甲](https://assets.invalid/1) 第二张 ![乙](https://assets.invalid/2)',
    '| 城市 | 数量 |\n| --- | --- |\n| 北京 | 12 |',
    '正文段落。'.repeat(2100),
    '结尾标记',
  ].join('\n\n');
  const article = { meta: { title: '隔离稿件' }, content, filePath: join(dir, 'demo.md') };
  const saved = [];
  // X replaces fenced blocks via DraftJS, covered by x-platform.test.js.
  const fenced = content.replace('结尾标记', '```js\nif (ok) {\n  run()\n}\n```\n\n结尾标记');
  const results = await runJobs([
    { platformIds: platformIds.slice(0, -1), article: { ...article, content: fenced } },
    { platformIds: ['x'], article },
  ], {
    record: (_, id, result) => saved.push([id, result.draftRef]),
    signal: new AbortController().signal,
  });
  assert.deepEqual(results.map(r => r.message.includes('已填入标题、正文') && r.success), platformIds.map(() => true), JSON.stringify(results));
  assert.deepEqual(saved.map(pair => pair[1]), ['unknown', 'unknown', 'abcd', 'unknown', 'unknown', '123']);
  for (const p of ctx.pages().filter(p => p.url().startsWith('https:'))) {
    if (p.url().startsWith('https://juejin.cn')) {
      assert.equal(await p.locator('.CodeMirror textarea').inputValue(), fenced);
      assert.equal(await p.locator('body').getAttribute('data-model'), 'yes');
      continue;
    }
    const root = p.locator('[contenteditable]');
    assert.equal(await root.locator('tbody td').last().textContent(), '12');
    if (new URL(p.url()).host !== 'x.com') {
      assert.equal((await root.locator('pre').textContent()).trimEnd(), 'if (ok) {\n  run()\n}');
    }
    assert.deepEqual(await root.locator('img').evaluateAll(imgs => imgs.map(img => img.src)),
      ['https://assets.invalid/1', 'https://assets.invalid/2']);
    assert.match(await root.innerText(), /结尾标记\s*$/);
  }
  const editor = ctx.pages().find(p => p.url().includes('post.smzdm.com/edit/'));
  await editor.locator('.ProseMirror').fill('');
  const { insertSmzdmBody } = await import('../src/platforms/smzdm.js');
  await editor.locator('.ProseMirror').evaluate(el => { el.onpaste = e => e.preventDefault(); });
  const target = { selector: '.ProseMirror', beforePaste: async () => {} };
  await insertSmzdmBody(editor, target, '<h2>小节</h2>\n<p><strong>粗体</strong></p>\n');
  assert.equal(await editor.locator('.ProseMirror strong').innerText(), '粗体');
  assert.equal(await editor.locator('.ProseMirror h2').innerText(), '小节');
  assert.equal(await editor.locator('.ProseMirror p').count(), 1);
  await editor.locator('.ProseMirror').fill('');
  await insertSmzdmBody(editor, target, '<p onclick="alert(1)">不受信任</p>');
  assert.equal(await editor.locator('.ProseMirror [onclick]').count(), 0);
  await editor.locator('.ProseMirror').fill('');
  // Emulate ProseMirror dropping standalone images and adding a new blank
  // paragraph after each successful upload. Earlier slots must not shift.
  await editor.locator('.ProseMirror').evaluate(el => {
    const document = el.ownerDocument;
    el.oninput = () => {
      if (el.querySelectorAll('img').length === 2) {
        el.innerHTML = '<h2>开头</h2><p><br></p><p>中间</p><p><br></p><p>结尾</p>';
      }
    };
    const menu = document.createElement('div');
    menu.className = 'floating-menus';
    menu.innerHTML = '<input type="file" id="picture">';
    document.body.append(menu);
    menu.firstChild.onchange = e => {
      const slot = document.getSelection().anchorNode;
      const image = document.createElement('img');
      image.src = URL.createObjectURL(e.target.files[0]);
      slot.className = 'image-view__body';
      slot.replaceChildren(image);
      slot.after(document.createElement('p'));
    };
  });
  await editor.route('**/test-*.png', route => route.fulfill({
    contentType: 'image/png', path: 'build/icon.png',
  }));
  const img = n => '<p><img src="https://post.smzdm.com/test-' + n + '.png"></p>';
  await insertSmzdmBody(editor, target, '<h2>开头</h2>' + img(1) + '<p>中间</p>' + img(2) + '<p>结尾</p>');
  assert.deepEqual(await editor.locator('.ProseMirror > *').evaluateAll(nodes =>
    nodes.map(el => el.querySelector('img') ? '图' : el.innerText.trim()).filter(Boolean)),
  ['开头', '图', '中间', '图', '结尾']);
  const zhihu = ctx.pages().find(p => p.url().includes('zhuanlan.zhihu.com'));
  assert.equal(await zhihu.getByText('确认并解析').count(), 1);
  assert.match(results.at(-1).message, /长文发布权限/);
});
