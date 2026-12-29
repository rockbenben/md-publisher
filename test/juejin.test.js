import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fillJuejinDrawer, juejinFields } from '../src/platforms/juejin.js';
import { editorResult } from '../src/editor-result.js';

test('Juejin resolves category and tags independently, keeping first spelling and order', () => {
  const defaults = { category: ['后端', '前端'], tag: ['Java', 'JVM'] };
  assert.deepEqual(juejinFields({ category: ' 开发工具 ', tag: [] }, defaults),
    { categories: ['开发工具'], tags: ['Java', 'JVM'] });
  assert.deepEqual(juejinFields({ tag: [' C++ ', 'c++', '.NET', '', null, {}] }, defaults),
    { categories: ['后端', '前端'], tags: ['C++', '.NET'] });
});

test('Juejin does not open a drawer without metadata or cover', async () => {
  const result = await fillJuejinDrawer(null, {});
  assert.equal(result.extraNotes.length, 2);
  assert.equal(result.setCover, false);
});

test('Juejin drawer verifies real selections and leaves the final action to the user', async t => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(err => {
    if (!/not found|doesn.t exist/i.test(err.message)) throw err;
  });
  if (!browser) return t.skip('Chrome not installed');
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <header class="editor-header">
      <div class="publish-popup">
      <button class="xitu-btn" onclick="if(this.dataset.clicked){panel.hidden=false; this.disabled=true} this.dataset.clicked=1">发布</button>
      <div class="panel" id="panel" hidden>
        <div class="category-list">
          <div class="item" onclick="this.classList.add('active')">后端</div>
          <div class="item" onclick="this.classList.add('active')">前端</div>
        </div>
        <div class="form-item"><div class="label">创作话题：</div><div class="tag-input"><input class="byte-select__input" id="topic"></div></div>
        <div class="form-item"><div class="label" onclick="menu.hidden=true">添加标签：</div>
          <div class="tag-input"><input id="search" class="byte-select__input" onclick="menu.hidden=false"></div>
        </div>
        <div class="coverselector_container"><input type="file" onchange="this.after(Object.assign(document.createElement('img'),{src:'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%228%22/%3E#xtjj'}))"></div>
        <button id="confirm" onclick="this.remove()">确定并发布</button>
      </div></div>
    </header>
    <div id="menu" hidden class="byte-select-dropdown tag-select-add-margin">
      <div id="quota"></div>
      <li class="byte-select-option">JavaScript</li>
      <li class="byte-select-option">Java</li>
      <li class="byte-select-option">C++</li>
      <li class="byte-select-option">忽略</li>
    </div>
    <script>
      const field = document.querySelector('#search');
      field.onkeydown = e => {
        if (!field.value && e.key === 'Delete') document.querySelector('.byte-select__tag')?.remove();
      };
      menu.onclick = event => {
        const tag = event.target.textContent;
        if (tag === '忽略') return;
        const chip = document.createElement('span');
        chip.className = 'byte-select__tag';
        chip.textContent = tag;
        field.before(chip);
        field.value = '';
        if (document.querySelectorAll('.byte-select__tag').length === 2) quota.textContent = '你还能添加 0 个标签';
      };
    </script>`);
  const first = await fillJuejinDrawer(page, { category: ['无效', '后端'], tag: ['java', '忽略', 'C++', 'JavaScript'] });
  assert.deepEqual(first.extraParts, ['分类「后端」', '标签「Java、C++」']);
  assert.deepEqual(first.extraNotes, ['标签未确认：忽略、JavaScript']);
  const result = editorResult('掘金', { meta: {}, content: '正文' }, { ...first, filledTitle: true, bodyStatus: 'verified' });
  assert.ok(result.success && result.needsReview);
  assert.match(result.message, /标签未确认/);
  const second = await fillJuejinDrawer(page, { category: '前端', tag: ['C++', 'Java'] }, {}, 'iVBORw0KGgo=');
  assert.ok(second.setCover);
  assert.deepEqual(second.extraNotes, ['分类未确认：前端']);
  assert.equal(await page.locator('.item.active').innerText(), '后端');
  assert.deepEqual(await page.locator('.byte-select__tag').allTextContents(), ['Java', 'C++']);
  assert.equal(await page.locator('#topic').inputValue(), '');
  assert.ok(await page.locator('#confirm').isVisible());
});
