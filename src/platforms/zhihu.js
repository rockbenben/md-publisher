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
import { codeFenceScanner, preprocessCallouts, prepareCoverImage, coverFileMeta, stripFirstImage } from '../parser.js';

const config = PLATFORMS.zhihu;

/**
 * Transform content for 知乎: remove blank lines around image lines.
 * Zhihu's markdown parser doesn't handle blank lines around ![...](...)
 * properly — they cause layout issues after conversion.
 */
export function transformContent(content) {
  const fenced = codeFenceScanner();
  const result = [];
  let blanks = [];
  let afterImage = false;
  for (const line of content.split('\n')) {
    const inCode = fenced(line);
    if (!inCode && !line.trim()) {
      if (!afterImage) blanks.push(line);
      continue;
    }
    afterImage = !inCode && /^\s*!\[.*\]\(.*\)/.test(line);
    if (!afterImage) for (const blank of blanks) result.push(blank);
    blanks = [];
    result.push(line);
  }
  return result.concat(blanks).join('\n');
}

/**
 * 知乎 - Paste markdown, auto-click "确认并解析" notification bar.
 *
 * The notification can disappear quickly. Use a single cancellable click
 * immediately after paste.
 */
export async function publish(article, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  console.log(chalk.blue(`\n📝 正在发布到 ${config.name}...`));

  return withPage(config.url, async (page) => {
    await ensureLoggedIn(page, config, signal);

    // Prepare the cover early (frontmatter `cover`, else the body image) before any stripping
    const coverB64 = await prepareCoverImage(page, article, { signal }).catch(() => null);

    let content = article.content;
    if (options.removeCoverImg && coverB64 && !article.meta?.cover) content = stripFirstImage(content);
    const transformed = transformContent(preprocessCallouts(content));

    // Step 1: Fill title
    const editorEl = await prepareDraft(page, 'zhihu',
      ['textarea[placeholder*="标题"]', 'input[placeholder*="标题"]', '[placeholder*="请输入标题"]'],
      ['.public-DraftEditor-content', '[contenteditable="true"]', '.ProseMirror', 'div[role="textbox"]'],
      article.meta.title, options);
    const { filledTitle } = editorEl;

    await pasteText(page, editorEl.selector, transformed, editorEl.beforePaste, signal);
    // A second copy of this button is rendered far outside the viewport.
    // Wait for the actionable prompt rather than scrolling to that copy.
    const prompt = await page.waitForFunction(() => [...document.querySelectorAll('button')].find(b => {
      if (b.textContent.trim() !== '确认并解析' || b.disabled) return false;
      const r = b.getBoundingClientRect();
      return r.width && r.height && b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), null, { signal, timeout: 10000 }).catch(() => null);
    const confirmed = prompt && await prompt.asElement().click({ signal, timeout: 2000 }).then(() => true, () => false);
    signal?.throwIfAborted();
    if (confirmed) {
      console.log(chalk.green('   ✓ 已自动点击「确认并解析」'));
      await delay(2000, undefined, { signal });
    } else {
      console.log(chalk.yellow('   ⚠ 未检测到 Markdown 解析提示，可能需要手动点击'));
    }
    const bodyStatus = await verifyBody(page, editorEl.selector, transformed, { signal });

    const categories = article.meta.category?.length ? article.meta.category : options.category;
    const tags = article.meta.tag?.length ? article.meta.tag : options.tag;
    if (bodyStatus !== 'failed' && (categories?.length || tags?.length)) {
      console.log(chalk.gray('   ℹ 分类/标签请手动设置'));
    }

    // Step 3: Set cover image (frontmatter `cover`, else first content image).
    // 知乎的封面框（发布设置 → 添加文章封面）触发的是一个【原生文件选择框】，
    // 隐藏的 .UploadPicture-input 并不响应程序化注入 —— 旧的 injectCoverToInput
    // 会静默失败却仍报成功。正解：拦截 filechooser 并点击封面框；上传后直接渲染
    // 预览（无裁剪步骤），成功信号是出现 <img alt="封面图">。
    let setCover = false;
    if (coverB64) {
      let tmpPath = null;
      try {
        const ext = coverFileMeta(coverB64).name.split('.').pop();
        tmpPath = join(tmpdir(), `md-pub-cover-${process.pid}-zhihu.${ext}`);
        await writeFile(tmpPath, Buffer.from(coverB64, 'base64'));

        // The cover box is a <label> wrapping the file input; clicking it opens
        // a native file chooser. Use an actionable locator click (auto-scrolls,
        // targets the element, avoids covered points) — raw coordinate clicks
        // miss once pasted content shifts the layout under the sticky footer.
        const coverBox = page.locator('.UploadPicture-wrapper').first();
        await coverBox.scrollIntoViewIfNeeded({ signal, timeout: 5000 });

        console.log(chalk.gray('   ℹ 正在上传封面图片...'));
        const verifyCover = await watchCover(page.locator('img[alt="封面图"]:not([contenteditable] img)'));
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser', { signal, timeout: 8000 }),
          coverBox.click({ signal, timeout: 5000 }),
        ]);
        await chooser.setFiles(tmpPath, { signal });

        await verifyCover(undefined, signal);
        setCover = true;
        console.log(chalk.green('   ✓ 已设置封面图片'));
      } catch (err) {
        console.log(chalk.yellow(`   ⚠ 封面图片设置失败: ${err.message}`));
      } finally {
        if (tmpPath) await unlink(tmpPath).catch(() => {});
      }
    }

    const extraNotes = [];
    if (/!\[[^\]]*\]\(/.test(transformed)) {
      await page.waitForFunction(selector => !document.querySelector(selector)?.querySelector(
        '.Editable-imageUploader:not(:has(.is-error))'), editorEl.selector, { signal, timeout: 15000 }).catch(() => {});
      signal?.throwIfAborted();
      const pending = await page.locator(editorEl.selector).evaluate(el => {
        const errors = el.querySelectorAll('.Editable-imageUploader-status.is-error').length;
        if (errors) return errors + ' 张正文图片上传失败，请手动补图';
        return el.querySelector('.Editable-imageUploader') ? '正文图片仍在上传，请检查结果' : '';
      });
      if (pending) extraNotes.push(pending);
    }
    signal?.throwIfAborted();
    return editorResult(config.name, article, {
      filledTitle, bodyStatus, setCover, extraNotes,
    });
  }, signal);
}
