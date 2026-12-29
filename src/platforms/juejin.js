import { setTimeout as delay } from 'node:timers/promises';
import { prepareDraft } from './draft.js';
import { watchCover } from './cover-preview.js';
import { verifyBody } from './verify-body.js';
import { editorResult } from '../editor-result.js';
import chalk from 'chalk';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLATFORMS } from '../config.js';
import { withPage, ensureLoggedIn, pasteText } from '../browser.js';
import { preprocessCallouts, prepareCoverImage, coverFileMeta, stripFirstImage } from '../parser.js';

const config = PLATFORMS.juejin;

// The drawer stays open for review. Only the user clicks 确定并发布.
async function setJuejinCover(panel, coverB64, signal) {
  let tmpPath = null;
  try {
    const ext = coverFileMeta(coverB64).name.split('.').pop();
    tmpPath = join(tmpdir(), `md-pub-cover-${process.pid}-juejin.${ext}`);
    await writeFile(tmpPath, Buffer.from(coverB64, 'base64'));

    const fileInput = panel.locator('.coverselector_container input[type="file"]').first();
    await fileInput.waitFor({ signal, state: 'attached', timeout: 8000 });
    const verifyCover = await watchCover(panel.locator('.coverselector_container img[src*="xtjj"]'));
    await fileInput.setInputFiles(tmpPath, { signal });

    await verifyCover(undefined, signal);
    console.log(chalk.green('   ✓ 已设置封面'));
    return true;
  } catch (err) {
    console.log(chalk.yellow(`   ⚠ 封面图片设置失败: ${err.message}`));
    return false;
  } finally {
    if (tmpPath) await unlink(tmpPath).catch(() => {});
  }
}

/**
 * 掘金 - Native markdown editor (ByteMD), simplest platform.
 */
export async function publish(article, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  console.log(chalk.blue(`\n📝 正在发布到 ${config.name}...`));

  return withPage(config.url, async (page) => {
    await ensureLoggedIn(page, config, signal);

    // Fill title — wait for element to confirm editor loaded
    const editorEl = await prepareDraft(page, 'juejin',
      ['.title-input input', 'input[placeholder*="标题"]', '.byte-md-editor input'],
      ['.bytemd-editor .CodeMirror', '.CodeMirror-code', '.bytemd-editor', '[role="textbox"]'],
      article.meta.title, options);
    const { filledTitle } = editorEl;

    // Prepare the cover early — frontmatter `cover`, else the body's first standalone
    // image — before stripping that image from the body.
    const coverB64 = await prepareCoverImage(page, article, { signal }).catch(() => null);

    // Paste markdown into editor. When the cover came from the body's first image
    // (no frontmatter `cover`), strip it so it isn't duplicated in the body.
    let content = article.content;
    if (options.removeCoverImg && coverB64 && !article.meta?.cover) content = stripFirstImage(content);
    const contentWithCallouts = preprocessCallouts(content);
    // ByteMD's paste handler can asynchronously rewrite remote URLs to 转存失败.
    const remote = /!\[[^\]]*\]\(https?:\/\//i.test(contentWithCallouts);
    let inserted = false;
    if (remote && editorEl.selector === '.bytemd-editor .CodeMirror') {
      const field = page.locator(editorEl.selector);
      await field.click({ signal });
      await editorEl.beforePaste();
      signal?.throwIfAborted();
      inserted = await field.evaluate((el, text) => {
        const cm = el.CodeMirror;
        if (!cm?.replaceSelection) return false;
        if (cm.getValue().trim() || !el.contains(document.activeElement)) throw new Error('掘金编辑器已变化，请检查草稿');
        cm.replaceSelection(text);
        return true;
      }, contentWithCallouts);
    }
    if (!inserted) await pasteText(page, editorEl.selector, contentWithCallouts, editorEl.beforePaste, signal);

    const fields = await fillJuejinDrawer(page, article.meta, options, coverB64);
    let bodyStatus = await verifyBody(page, editorEl.selector, contentWithCallouts, { signal });
    if (remote && inserted && bodyStatus === 'verified') {
      const loaded = await page.evaluate(() => {
        const images = [...document.querySelectorAll('.bytemd-preview .markdown-body img')];
        return images.length && images.every(img => img.complete && img.naturalWidth);
      });
      if (!loaded) bodyStatus = 'review';
      fields.extraNotes.push('正文保留外链图片，请检查预览及外链可用性');
    }
    signal?.throwIfAborted();
    return editorResult(config.name, article, {
      filledTitle, bodyStatus, ...fields,
    });
  }, signal);
}

function names(value) {
  const unique = new Map();
  for (const raw of Array.isArray(value) ? value : [value]) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const name = String(raw).trim().replace(/\s+/g, ' ');
    if (name && !unique.has(name.toLowerCase())) unique.set(name.toLowerCase(), name);
  }
  return [...unique.values()];
}

export function juejinFields(meta, options) {
  const categories = names(meta.category);
  const tags = names(meta.tag);
  return {
    categories: categories.length ? categories : names(options.category),
    tags: tags.length ? tags : names(options.tag),
  };
}

// Match the whole displayed name, including punctuation in C++, .NET, etc.
// Substring matching would select JavaScript when asked for Java.
function exact(name) {
  return new RegExp('^\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+') + '\\s*$', 'i');
}

async function selectCategory(panel, categories, signal) {
  const items = panel.locator('.category-list .item');
  await items.first().waitFor({ signal, state: 'visible', timeout: 4000 });
  const active = panel.locator('.category-list .item.active');
  const current = (await active.allTextContents())[0]?.trim();
  if (current) return categories.some(name => exact(name).test(current)) ? current : null;
  for (const name of categories) {
    const item = items.filter({ hasText: exact(name) });
    if (await item.count() !== 1) continue;
    await item.click({ signal, timeout: 2500 });
    const selected = active.filter({ hasText: exact(name) });
    await selected.waitFor({ signal, state: 'visible', timeout: 2500 });
    return (await selected.innerText({ signal, timeout: 1000 })).trim();
  }
  return null;
}

async function selectTags(page, panel, tags, signal) {
  // The topic selector also uses .tag-input. Only the tag dropdown itself
  // is portalled outside the panel, so constrain both ends of each click.
  const field = panel.locator('.form-item').filter({ has: page.locator('.label', { hasText: /^\s*添加标签\s*[：:]?\s*$/ }) });
  const input = field.locator('.tag-input input.byte-select__input');
  const chips = field.locator('.byte-select__tag');
  const popup = page.locator('.byte-select-dropdown.tag-select-add-margin:visible');
  const full = popup.getByText(/还能添加\s*0\s*个标签/);
  await input.waitFor({ signal, state: 'visible', timeout: 3500 });
  for (const tag of tags) {
    const selected = chips.filter({ hasText: exact(tag) });
    if (await selected.isVisible()) continue;
    if (await full.isVisible() || !await input.isVisible() || !await input.isEditable({ signal, timeout: 1000 })) break;
    if (!await popup.isVisible()) {
      // The placeholder intercepts pointer events over an empty text input.
      const placeholder = field.locator('.byte-select__placeholder');
      await (await placeholder.isVisible() ? placeholder : input).click({ signal, timeout: 2000 });
    }
    if (await full.isVisible()) break;
    await input.fill(tag, { signal, timeout: 2000 });
    const option = popup.locator('.byte-select-option').filter({ hasText: exact(tag) });
    try {
      await option.or(full).first().waitFor({ signal, state: 'visible', timeout: 3000 });
      if (await full.isVisible()) break;
      await option.click({ signal, timeout: 1500 });
      await selected.waitFor({ signal, state: 'visible', timeout: 2000 });
    } catch {
      // A missing option is local to one tag. Re-read every chip after blur.
    }
  }
  // Blurring clears the query. Filling an already empty search input with
  // an empty string sends Delete, which can remove the last selected tag.
  await field.locator('.label').click({ signal, timeout: 1500 }).catch(() => {});
  // A removed chip stays in the DOM for ~400 ms during the exit animation.
  await delay(600, undefined, { signal });
  return names(await chips.allTextContents());
}

export async function fillJuejinDrawer(page, meta, options = {}, coverB64 = null) {
  const { signal } = options;
  signal?.throwIfAborted();
  const { categories, tags } = juejinFields(meta, options);
  const extraParts = [];
  const extraNotes = [];
  let setCover = false;
  let category;
  let selected = [];
  if (coverB64 || categories.length || tags.length) {
    const panel = page.locator('header.editor-header .publish-popup .panel:visible');
    try {
      if (!await panel.isVisible()) {
        const opener = page.locator('header.editor-header .publish-popup > button.xitu-btn').filter({ hasText: /^\s*发布\s*$/ });
        await opener.click({ signal, timeout: 8000 });
        // On a new draft the first click may leave the panel closed. Retry only the opener.
        if (!await panel.waitFor({ signal, state: 'visible', timeout: 2000 }).then(() => true, () => false)) {
          signal?.throwIfAborted();
          if (!await panel.isVisible()) await opener.click({ signal, timeout: 5000 });
        }
      }
      await panel.waitFor({ signal, state: 'visible', timeout: 5000 });
      if (categories.length) category = await selectCategory(panel, categories, signal).catch(() => null);
      if (tags.length) selected = await selectTags(page, panel, tags, signal).catch(() => []);
      if (coverB64) setCover = await setJuejinCover(panel, coverB64, signal);
    } catch (err) {
      signal?.throwIfAborted();
      console.log(chalk.yellow('   ⚠ 掘金发布设置未打开，' + err.message.split('\n')[0]));
      extraNotes.push('请手动打开发布抽屉');
    }
  }
  signal?.throwIfAborted();
  if (category) extraParts.push('分类「' + category + '」');
  else extraNotes.push(categories.length ? '分类未确认：' + categories.join(' / ') : '请手动选择分类');
  const matched = selected.filter(name => tags.some(tag => exact(tag).test(name)));
  const missing = tags.filter(tag => !selected.some(name => exact(tag).test(name)));
  if (matched.length) extraParts.push('标签「' + matched.join('、') + '」');
  if (missing.length) extraNotes.push('标签未确认：' + missing.join('、'));
  if (!tags.length) extraNotes.push('请手动添加标签');
  for (const part of extraParts) console.log(chalk.green('   ✓ 已选择' + part));
  for (const note of extraNotes) console.log(chalk.yellow('   ⚠ ' + note));
  return { setCover, extraParts, extraNotes };
}
