import { prepareDraft } from './draft.js';
import { watchCover } from './cover-preview.js';
import { verifyBody } from './verify-body.js';
import { editorResult } from '../editor-result.js';
import chalk from 'chalk';
import { marked } from 'marked';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLATFORMS } from '../config.js';
import { withPage, ensureLoggedIn, pasteHtml } from '../browser.js';
import { preprocessCallouts, prepareCoverImage, coverFileMeta, stripFirstImage } from '../parser.js';

const config = PLATFORMS.smzdm;

// New editors offer a single cover with several crop ratios. Older ones
// offered a separate 长图 control. Only the crop confirmation may be automated.
export async function setSmzdmCover(page, coverB64, autoConfirm, signal) {
  let tmpPath = null;
  try {
    const ext = coverFileMeta(coverB64).name.split('.').pop();
    tmpPath = join(tmpdir(), `md-pub-cover-${process.pid}-smzdm.${ext}`);
    await writeFile(tmpPath, Buffer.from(coverB64, 'base64'));

    const verifyCover = await watchCover(page.locator('.form-imgs .image-url img'));
    const addCover = page.locator('.form-imgs .img-upload-btn').filter({ hasText: '添加封面图' });
    const modern = await addCover.isVisible();
    const trigger = modern ? addCover : page.getByText('添加长图', { exact: true }).first();
    await trigger.click({ signal, timeout: 6000 });
    const fileInput = page.locator('.btn-item input[type="file"]').first();
    await fileInput.waitFor({ signal, state: 'attached', timeout: 8000 });
    await fileInput.setInputFiles(tmpPath, { signal });

    // The uploaded image gets a 「设为封面图」 button → click it to open the cropper.
    const setBtn = page.getByText('设为封面图', { exact: true }).first();
    await setBtn.waitFor({ signal, state: 'visible', timeout: 20000 });
    await setBtn.click({ signal });

    const cropDialog = page.locator('.el-dialog:has(.cropper-container)');
    const cropConfirm = cropDialog.getByText('确认', { exact: true });
    await cropConfirm.waitFor({ signal, state: 'visible', timeout: 8000 });

    if (!autoConfirm) {
      console.log(chalk.green('   ✓ 已上传封面图，请在弹窗中手动裁切并确认'));
      return true; // cover uploaded; crop left to the user (封面自动确认 已关闭)
    }
    await cropConfirm.click({ signal });
    await cropConfirm.waitFor({ signal, state: 'hidden', timeout: 10000 });
    await verifyCover(undefined, signal);
    console.log(chalk.green('   ✓ 已设置封面图'));
    return true;
  } catch (err) {
    console.log(chalk.yellow(`   ⚠ 封面图片设置失败: ${err.message}`));
    return false;
  } finally {
    if (tmpPath) await unlink(tmpPath).catch(() => {});
  }
}

const titleSelector = 'textarea.article-title, textarea[placeholder*="请输入文章标题"], input[placeholder*="标题"]';
const bodySelector = '.ProseMirror[contenteditable="true"]';

export async function openSmzdmEditor(listing, signal) {
  const origin = new URL(config.url).origin;
  const isEditor = url => url.origin === origin && /^\/edit\/[^/]+\/?$/.test(url.pathname);
  const start = new URL(listing.url());
  let page = listing;
  if (!isEditor(start)) {
    if (start.origin !== origin || !/^\/tougao\/?$/.test(start.pathname)) throw new Error('未进入投稿页面');
    // The new-article link can open a popup. Other /edit/ links are saved drafts.
    const [editor] = await Promise.all([
      Promise.race([
        listing.waitForEvent('popup', { signal, timeout: 15000 }),
        listing.waitForURL(url => url.pathname !== start.pathname, { signal, timeout: 15000, waitUntil: 'domcontentloaded' }).then(() => listing),
      ]),
      listing.locator('a.release-new, a.J_create_draft, button').filter({ hasText: /^\s*发布新文章\s*$/ }).click({ signal, timeout: 6000 }),
    ]);
    page = editor;
    // The popup can start on about:blank while the listing requests a draft ID.
    if (page.url() === 'about:blank') {
      await page.waitForURL(url => url.href !== 'about:blank', { signal, timeout: 20000, waitUntil: 'domcontentloaded' });
    }
  }
  if (!isEditor(new URL(page.url()))) throw new Error('未进入什么值得买编辑页');
  const title = page.locator(titleSelector);
  const body = page.locator(bodySelector);
  await Promise.all([title.waitFor({ signal, timeout: 15000 }), body.waitFor({ signal, timeout: 15000 })]);
  if (!isEditor(new URL(page.url())) || (await title.inputValue()).trim() || (await body.innerText()).trim()
      || await body.locator('img, video, iframe, figure').count()
      || await page.locator('.form-imgs .image-url img').count()) {
    throw new Error('编辑页非空或已跳转，已停止填写以保护原稿');
  }
  return page;
}

// SMZDM's paste handler collapses HTML into a single plain paragraph.
// Use Chromium's editing command for simple Markdown, never for arbitrary HTML.
export async function insertSmzdmBody(page, editor, html, signal) {
  const field = page.locator(editor.selector);
  await field.click({ signal });
  await editor.beforePaste();
  signal?.throwIfAborted();
  const inserted = await field.evaluate((el, html) => {
    const doc = el.ownerDocument;
    const template = doc.createElement('template');
    template.innerHTML = html;
    for (const node of template.content.querySelectorAll('*')) {
      if (!node.matches('p,br,h1,h2,h3,h4,h5,h6,strong,em,blockquote,ol,ul,li,pre,code,hr,del,a,img,table,thead,tbody,tr,th,td')) return false;
      for (const { name, value } of node.attributes) {
        if (name === 'alt' || name === 'title') continue;
        if (node.matches('td,th') && name === 'align' && /^(left|center|right)$/.test(value)) continue;
        if (node.matches('code') && name === 'class' && /^language-[\w-]+$/.test(value)) continue;
        if (((node.matches('a') && name === 'href') || (node.matches('img') && name === 'src')) && /^https?:\/\//i.test(value)) continue;
        return false;
      }
    }
    // ProseMirror turns marked's newlines between blocks into empty paragraphs.
    for (const node of [...template.content.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) node.remove();
    }
    const selection = doc.getSelection();
    if (doc.activeElement !== el || !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)
        || el.textContent.trim() || el.querySelector('img,video,figure,iframe')) return false;
    // Chromium may return false even after dispatching an input event.
    const before = el.innerHTML;
    doc.execCommand('insertHTML', false, template.innerHTML);
    if (el.innerHTML === before) return false;
    return [...template.content.children].flatMap((p, index) =>
      p.matches('p') && p.childNodes.length === 1 && p.firstElementChild?.matches('img')
        ? [{ index, src: p.firstElementChild.src }] : []);
  }, html);
  if (!inserted) {
    await pasteHtml(page, editor.selector, html, editor.beforePaste, signal);
    return;
  }
  // SMZDM strips standalone images to empty paragraphs. Upload from the end
  // because the local picture control adds a paragraph after each image.
  if (!inserted.length) return;
  const url = page.url();
  await field.focus({ signal });
  const input = page.locator('.floating-menus input#picture');
  if (await field.locator('img').count()) return;
  for (const { index, src } of inserted.reverse()) {
    signal?.throwIfAborted();
    if (page.url() !== url) break;
    // The floating menu is mounted only after the caret enters an empty line.
    const selected = await field.evaluate((el, index) => {
      const slot = el.children[index];
      if (!slot?.matches('p') || slot.textContent.trim() || slot.querySelector(':not(br)')) return false;
      document.getSelection().collapse(slot, 0);
      return true;
    }, index);
    if (!selected) break;
    await input.waitFor({ state: 'attached', timeout: 3000, signal }).catch(() => {});
    signal?.throwIfAborted();
    const file = await field.evaluateHandle(async (el, src) => {
      if (!el.matches('.ProseMirror')) return null;
      const res = await fetch(src, { credentials: 'omit', signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!/^image\/(png|jpeg|gif)$/.test(blob.type) || blob.size > 8 * 1024 * 1024) return null;
      return new File([blob], 'image.' + blob.type.split('/')[1], { type: blob.type });
    }, src).catch(() => null);
    if (!file) break;
    if (signal?.aborted) await file.dispose();
    signal?.throwIfAborted();
    const uploaded = await field.evaluate((el, { index, file, url }) => {
      const slot = el.children[index];
      if (!file) return '图片下载失败';
      if (location.href !== url || !el.isConnected || document.activeElement !== el) return '编辑器已切换';
      if (!slot?.matches('p') || slot.textContent.trim() || slot.querySelector(':not(br)')
          || document.getSelection().anchorNode !== slot) return '图片位置已变化';
      const inputs = document.querySelectorAll('.floating-menus input#picture');
      if (inputs.length !== 1) return '未找到本地图片控件';
      const dt = new DataTransfer();
      dt.items.add(file);
      inputs[0].files = dt.files;
      inputs[0].dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, { index, file, url }).catch(() => false).finally(() => file.dispose());
    if (uploaded !== true) {
      console.log('   ⚠ 正文图片未插入，' + (uploaded || '图片控件异常'));
      break;
    }
    const loaded = await page.waitForFunction(({ selector, index }) =>
      document.querySelector(selector)?.children[index]?.querySelector('.image-view__body img')?.naturalWidth > 0,
    { selector: editor.selector, index }, { signal, timeout: 12000 }).catch(() => null);
    if (!loaded) break;
  }
  signal?.throwIfAborted();
}

export async function publish(article, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  console.log(chalk.blue(`\n📝 正在发布到 ${config.name}...`));

  return withPage(config.url, async (listing) => {
    await ensureLoggedIn(listing, config, signal);
    options.onDraft?.(listing);
    const page = await openSmzdmEditor(listing, signal);
    if (page !== listing) await listing.close().catch(() => {});
    const editorEl = await prepareDraft(page, 'smzdm', titleSelector, bodySelector, article.meta.title, options);
    const { filledTitle } = editorEl;

    // Prepare the cover early — frontmatter `cover`, else the body's first standalone
    // image — before stripping that image from the body.
    const coverB64 = await prepareCoverImage(page, article, { signal }).catch(() => null);

    // Step 3: Convert markdown to HTML, paste as rich text into ProseMirror.
    // When the cover came from the body's first image (no frontmatter `cover`),
    // strip that image so it isn't duplicated as both cover and body content.
    let content = article.content;
    if (options.removeCoverImg && coverB64 && !article.meta?.cover) content = stripFirstImage(content);
    const transformed = preprocessCallouts(content);
    const html = marked(transformed);

    await insertSmzdmBody(page, editorEl, html, signal);
    const bodyStatus = await verifyBody(page, editorEl.selector, transformed, { signal });

    let setCover = false;
    if (coverB64) {
      console.log(chalk.gray('   ℹ 正在上传封面图片...'));
      setCover = await setSmzdmCover(page, coverB64, options.autoCover !== false, signal);
    }

    signal?.throwIfAborted();
    return editorResult(config.name, article, {
      filledTitle, bodyStatus, setCover, manualCrop: options.autoCover === false,
    });
  }, signal);
}
