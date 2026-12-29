import { setTimeout as delay } from 'node:timers/promises';
import { prepareDraft } from './draft.js';
import { watchCover } from './cover-preview.js';
import { verifyBody } from './verify-body.js';
import { editorResult } from '../editor-result.js';
import chalk from 'chalk';
import { PLATFORMS } from '../config.js';
import { withPage, ensureLoggedIn, pasteText } from '../browser.js';
import { codeFenceScanner, preprocessCallouts, prepareCoverImage, injectCoverToInput, stripFirstImage } from '../parser.js';

const config = PLATFORMS.sspai;

/**
 * Transform content for 少数派: remove image optimization params.
 */
export function transformContent(content) {
  const fenced = codeFenceScanner();
  return preprocessCallouts(content).split('\n').map(line =>
    fenced(line) ? line : line.replace(/\?imageMogr2\/format\/webp/g, '')).join('\n');
}

/**
 * 少数派 - Paste markdown, click "立即转换" in the stable modal dialog.
 *
 * Editor: CKEditor 5 (classes: .ck-editor__editable, .ck-content)
 * The dialog is a persistent modal (stays until user clicks).
 * Use Playwright's auto-waiting click which handles visibility detection natively.
 */
export async function publish(article, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  console.log(chalk.blue(`\n📝 正在发布到 ${config.name}...`));

  return withPage(config.url, async (page) => {
    await ensureLoggedIn(page, config, signal);

    // Step 1: Fill title
    const editorEl = await prepareDraft(page, 'sspai',
      ['input[placeholder*="请输入标题"]', 'textarea[placeholder*="标题"]', '[placeholder*="标题"]'],
      ['.ck-editor__editable', '.ck-content', '.ck-editor__editable_inline', '.wangEditor-txt', '.ProseMirror', '[contenteditable="true"]', 'div[role="textbox"]'],
      article.meta.title, options);
    const { filledTitle } = editorEl;

    // Prepare the cover early (frontmatter `cover`, else the body image) before any stripping
    const coverB64 = await prepareCoverImage(page, article, { signal }).catch(() => null);

    // Step 2: Paste markdown into CKEditor body
    let content = article.content;
    if (options.removeCoverImg && coverB64 && !article.meta?.cover) content = stripFirstImage(content);
    const transformed = transformContent(content);
    await pasteText(page, editorEl.selector, transformed, editorEl.beforePaste, signal);

    // Step 3: Click "立即转换"
    try {
      await page.getByText('立即转换', { exact: true }).click({ signal, timeout: 10000 });
      console.log(chalk.green('   ✓ 已点击「立即转换」'));
      await delay(1000, undefined, { signal });
    } catch {
      signal?.throwIfAborted();
      console.log(chalk.yellow('   ⚠ 未检测到 Markdown 转换对话框'));
    }
    const bodyStatus = await verifyBody(page, editorEl.selector, transformed, { signal });

    const categories = article.meta.category?.length ? article.meta.category : options.category;
    const tags = article.meta.tag?.length ? article.meta.tag : options.tag;
    if (bodyStatus !== 'failed' && (categories?.length || tags?.length)) {
      console.log(chalk.gray('   ℹ 分类/标签请手动设置'));
    }

    // Step 4: Set cover image (frontmatter `cover`, else first content image).
    // Injecting the file pops a crop dialog (「裁切并使用」appears within ~0.5s).
    // The preview initially shows a 1×1 placeholder, even after the dialog closes.
    let setCover = false;
    if (coverB64) {
      console.log(chalk.gray('   ℹ 正在上传封面图片...'));
      try {
        if (!await page.locator('.upload-image-container input[type="file"]').count()) throw new Error('未找到封面上传入口');
        const verifyCover = await watchCover(page.locator('.upload-preview img'));
        signal?.throwIfAborted();
        await injectCoverToInput(page, '.upload-image-container input[type="file"]', coverB64);
        const cropBtn = page.getByText('裁切并使用', { exact: true }).first();
        await cropBtn.waitFor({ signal, state: 'visible', timeout: 10000 });
        if (options.autoCover !== false) {
          // 「裁切并使用」only applies once the original finishes uploading in the
          // background — there's no DOM signal for that, and an early click is
          // silently ignored. So retry the click until the dialog actually closes.
          let applied = false;
          for (let i = 0; i < 10 && !applied; i++) {
            signal?.throwIfAborted();
            await cropBtn.click({ signal }).catch(() => {});
            applied = await cropBtn.waitFor({ signal, state: 'hidden', timeout: 2000 }).then(() => true).catch(() => false);
          }
          if (!applied) throw new Error('裁切未生效（封面可能仍在上传）');
          await verifyCover(undefined, signal);
          setCover = true;
          console.log(chalk.green('   ✓ 已设置封面图片'));
        } else {
          // Crop left to the user — image uploaded but not yet applied.
          setCover = true;
          console.log(chalk.green('   ✓ 已上传封面图片（请手动裁切）'));
        }
      } catch (err) {
        console.log(chalk.yellow(`   ⚠ 封面图片设置失败: ${err.message}`));
      }
    }

    signal?.throwIfAborted();
    return editorResult(config.name, article, {
      filledTitle, bodyStatus, setCover, manualCrop: options.autoCover === false,
    });
  }, signal);
}
