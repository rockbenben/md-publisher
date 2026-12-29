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
import { pasteText, openPage, ensureLoggedIn, findElement, pasteClipboard } from '../browser.js';
import { preprocessCallouts, prepareCoverImage, coverFileMeta, stripFirstImage } from '../parser.js';

const config = PLATFORMS.wechat;

/**
 * Upload the article cover into WeChat's 图片库 and set it as the 封面.
 *
 * Verified live against the real appmsg editor (2026-06):
 *   封面热区 → 从图片库选择 → 上传文件(webuploader) → 选中首图(此前「下一步」是灰的)
 *   → 下一步 → 编辑封面(2.35:1 / 1:1) → 确认.
 *
 * Never throws — returns false on any failure so publishing still succeeds.
 * @param {import('playwright').Page} page - editor page
 * @param {string} coverB64 - base64 cover image (from prepareCoverImage)
 * @returns {Promise<boolean>} true if the cover was set
 */
async function setWechatCover(page, coverB64, autoConfirm, signal) {
  let tmpPath = null;
  try {
    // Materialise the (already downloaded/normalised) cover to a temp file —
    // WeChat's uploader is webuploader, which reliably accepts setInputFiles.
    const ext = coverFileMeta(coverB64).name.split('.').pop();
    tmpPath = join(tmpdir(), `md-pub-cover-${process.pid}-${ext}.${ext}`);
    await writeFile(tmpPath, Buffer.from(coverB64, 'base64'));

    const verifyCover = await watchCover(page.locator('.js_cover_preview_new'));
    // 1. Open the cover picker (从图片库选择). Clicking the cover hot-zone
    //    surfaces the entry buttons; each click auto-waits for its target, so
    //    no fixed sleeps are needed between these steps.
    await page.locator('#js_cover_area .js_cover_btn_area').first().click({ signal });
    await page.locator('#js_cover_area a.js_imagedialog:visible').first().click({ signal });
    const dialog = page.locator('.weui-desktop-dialog:visible');
    await dialog.waitFor({ signal, state: 'visible', timeout: 8000 });

    // 2. Inject the file into the (hidden) webuploader input. Wait for the
    //    「上传文件」pick button to render first — that signals webuploader has
    //    initialised and bound its change handler, so the injection is picked up.
    await dialog.locator('.single_upload_btn_container').first().waitFor({ signal, state: 'visible', timeout: 8000 });
    await dialog.locator('input[type="file"]').first().setInputFiles(tmpPath, { signal });

    // 3. Wait for the upload to land as the first thumbnail, then select it.
    //    「下一步」stays disabled until a thumbnail is selected, so poll-click
    //    the newest image until the button enables (skip if already enabled —
    //    avoids deselecting an auto-selected upload).
    const firstThumb = dialog.locator('.weui-desktop-img-picker__item').first();
    await firstThumb.waitFor({ signal, state: 'visible', timeout: 20000 });
    const nextBtn = dialog.locator('button.weui-desktop-btn_primary', { hasText: '下一步' }).first();
    let ready = false;
    for (let i = 0; i < 15; i++) {
      const disabled = await nextBtn.evaluate(b => /weui-desktop-btn_disabled/.test(b.className)).catch(() => true);
      if (!disabled) { ready = true; break; }
      await firstThumb.click({ signal }).catch(() => {});
      await delay(600, undefined, { signal });
    }
    if (!ready) throw new Error('上传后「下一步」未激活（图片可能仍在上传）');

    // 4. 下一步 → 编辑封面(裁剪). The 确认 (apply crop) is the manual-crop point,
    //    so it's gated on autoConfirm — off ⇒ leave the crop dialog for the user.
    await nextBtn.click({ signal, timeout: 8000 });
    const cropConfirm = dialog.locator('button.weui-desktop-btn_primary', { hasText: '确认' }).first();
    await cropConfirm.waitFor({ signal, state: 'visible', timeout: 8000 });
    if (!autoConfirm) {
      console.log(chalk.green('   ✓ 已上传封面，请在弹窗中手动裁切并确认'));
      return true;
    }
    await cropConfirm.click({ signal, timeout: 8000 });

    await verifyCover(undefined, signal);
    console.log(chalk.green('   ✓ 已设置封面'));
    return true;
  } catch (err) {
    console.log(chalk.yellow(`   ⚠ 封面设置失败: ${err.message}`));
    return false;
  } finally {
    if (tmpPath) await unlink(tmpPath).catch(() => {});
  }
}

// Doocs renders asynchronously. Before its confirmation, the clipboard may
// still contain the Markdown we pasted into CodeMirror.
export async function copyRenderedContent(page, timeout = 10000, signal) {
  const receipt = page.getByText('已复制渲染后的内容到剪贴板', { exact: false }).first();
  try {
    await receipt.waitFor({ signal, state: 'hidden', timeout });
    // Doocs labels the button “公众号格式” for accessibility and shows “复制”.
    await page.locator('button:visible').filter({ hasText: /^\s*复制\s*$/ }).click({ timeout, signal });
    await receipt.waitFor({ signal, state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

/**
 * 公众号 - Two-stage flow (manual page management, can't use withPage):
 * 1. Convert markdown via md.doocs.org (copies rich HTML to clipboard)
 * 2. Open WeChat MP editor, paste via Ctrl+V
 *
 * Close the converter on exit, preserving the editor for manual review.
 */
export async function publish(article, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  console.log(chalk.blue(`\n📝 正在发布到 ${config.name}...`));

  let converterPage = null;
  let coverB64;

  try {
    // ============================================================
    // Stage 1: Convert markdown via doocs/md → clipboard gets rich HTML
    // ============================================================
    console.log(chalk.gray('   ℹ 阶段一：通过 md.doocs.org 转换格式...'));

    converterPage = await openPage(config.converterUrl, signal);

    // Prepare the cover early — frontmatter `cover`, else the body's first standalone
    // image — before stripping it. When the cover came from that image (no frontmatter
    // `cover`), strip it so it isn't duplicated as both cover and body content.
    coverB64 = await prepareCoverImage(converterPage, article, { signal }).catch(() => null);
    let bodyContent = article.content;
    if (options.removeCoverImg && coverB64 && !article.meta?.cover) bodyContent = stripFirstImage(bodyContent);

    // Wait for CodeMirror editor
    const cmEl = await findElement(converterPage, ['.CodeMirror', '.cm-editor .cm-content', '.CodeMirror-code'], 10000, signal);

    signal?.throwIfAborted();
    if (!cmEl) {
      return { platform: config.name, success: false, message: '未找到 Markdown 转换器编辑区，请手动转换并填写正文' };
    }
    await pasteText(converterPage, cmEl.selector, preprocessCallouts(bodyContent), undefined, signal);
    await delay(800, undefined, { signal });
    if (!await copyRenderedContent(converterPage, 10000, signal)) {
      signal?.throwIfAborted();
      return { platform: config.name, success: false, message: '未确认转换器已复制富文本，已停止填写，请手动转换并填写正文' };
    }
    console.log(chalk.green('   ✓ 已复制渲染后的 HTML 到剪贴板'));

    // ============================================================
    // Stage 2: Open WeChat MP editor, paste clipboard content
    // ============================================================
    console.log(chalk.gray('   ℹ 阶段二：打开公众号编辑器...'));

    const wechatPage = await openPage(config.url, signal);
    await ensureLoggedIn(wechatPage, config, signal);
    options.onDraft?.(wechatPage);

    // Extract token → navigate directly to editor
    let editorPage = wechatPage;
    let enteredEditor = false;

    try {
      await wechatPage.waitForURL(/token=\d+/, { signal, timeout: 10000 });
      const tokenMatch = wechatPage.url().match(/token=(\d+)/);

      if (tokenMatch?.[1]) {
        const token = tokenMatch[1];
        const editorUrl = `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&token=${token}&lang=zh_CN`;
        await wechatPage.goto(editorUrl, { signal, waitUntil: 'domcontentloaded', timeout: 15000 });
        console.log(chalk.green('   ✓ 已直接进入图文消息编辑页'));
        enteredEditor = true;
      }
    } catch { /* token extraction failed */ }

    // Fallback: click through dashboard
    signal?.throwIfAborted();
    if (!enteredEditor) {
      try {
        const createBtn = await findElement(wechatPage, ['.new-creation__title', 'text=新的创作', 'button:has-text("新的创作")'], 5000, signal);
        if (createBtn) {
          await wechatPage.click(createBtn.selector, { signal });
          await delay(500, undefined, { signal });
          const articleBtn = await findElement(wechatPage, ['text=图文消息', 'a:has-text("图文")'], 3000, signal);
          if (articleBtn) {
            // Register page event BEFORE click to avoid race condition
            const newPagePromise = wechatPage.waitForEvent('popup', { signal, timeout: 5000 }).catch(() => null);
            await wechatPage.click(articleBtn.selector, { signal });
            const newPage = await newPagePromise;
            if (newPage) {
              await newPage.waitForLoadState('domcontentloaded', { signal });
              editorPage = newPage;
              console.log(chalk.green('   ✓ 已进入图文消息编辑页'));
              enteredEditor = true;
            }
          }
        }
      } catch { /* click-through failed */ }
    }

    signal?.throwIfAborted();
    if (!enteredEditor) throw new Error('未找到新建图文编辑页，请检查公众号创作权限');

    // --- Fill title (also serves as page-ready signal) ---
    const editorEl = await prepareDraft(editorPage, 'wechat',
      ['#title', 'span[data-placeholder="标题"]', '[contenteditable="true"][data-placeholder*="标题"]', 'input[placeholder*="标题"]', 'textarea[placeholder*="标题"]', '.title-editor [contenteditable]'],
      ['.js_editor_area .ProseMirror[contenteditable="true"]', '.js_editor_area [contenteditable="true"]', '.editor_area [contenteditable="true"]', '.ProseMirror[contenteditable="true"]:not(#title):not([data-placeholder*="标题"])', '.edui-default[contenteditable="true"]'],
      article.meta.title, options);
    const { filledTitle } = editorEl;

    await pasteClipboard(editorPage, editorEl.selector, editorEl.beforePaste, signal);
    signal?.throwIfAborted();
    // Fill description
    if (article.meta.description) {
      const descEl = await findElement(editorPage, ['#js_description', 'textarea[placeholder*="摘要"]'], 3000, signal);
      if (descEl) {
        if (!await descEl.element.evaluate(el => (el.value ?? el.innerText).trim())) {
          await descEl.element.fill(article.meta.description, { signal, timeout: 3000 });
          console.log(chalk.green('   ✓ 已填写摘要'));
        }
      }
    }

    // Upload + set cover (prepared above from frontmatter `cover` / first image).
    // The crop confirmation respects 封面自动确认 (autoCover).
    let setCover = false;
    if (coverB64) {
      console.log(chalk.gray('   ℹ 正在上传封面到图片库...'));
      setCover = await setWechatCover(editorPage, coverB64, options.autoCover !== false, signal);
    }

    // The editor may not render pasted content until remote image import finishes.
    const bodyStatus = await verifyBody(editorPage, editorEl.selector, preprocessCallouts(bodyContent), { signal, timeout: 5000 });

    // Log unsupported category/tag pass-through
    const categories = article.meta.category?.length ? article.meta.category : options.category;
    const tags = article.meta.tag?.length ? article.meta.tag : options.tag;
    if (bodyStatus !== 'failed' && (categories?.length || tags?.length)) {
      console.log(chalk.gray('   ℹ 分类/标签请手动设置'));
    }

    // Converter no longer needed — close it, keep editor open for user review
    await converterPage.close().catch(() => {});
    converterPage = null; // Prevent double-close in finally

    signal?.throwIfAborted();
    return editorResult(config.name, article, {
      filledTitle, bodyStatus, setCover, manualCrop: options.autoCover === false,
    });
  } finally {
    // Guarantee converter page cleanup on any exit path
    if (converterPage) await converterPage.close().catch(() => {});
  }
}
