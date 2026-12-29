import { setTimeout as delay } from 'node:timers/promises';
import { prepareDraft } from './draft.js';
import { watchCover } from './cover-preview.js';
import { verifyBody } from './verify-body.js';
import { editorResult } from '../editor-result.js';
import { writeFile, rm, mkdtemp } from 'fs/promises';
import { resolve, dirname, join } from 'path';
import { tmpdir } from 'os';
import chalk from 'chalk';
import { marked } from 'marked';
import { PLATFORMS } from '../config.js';
import { withPage, ensureLoggedIn, pasteHtml, findElement } from '../browser.js';
import { codeFenceScanner, markdownImagePath, preprocessCallouts, stripFirstImage } from '../parser.js';

const config = PLATFORMS.x;

const MIME_EXTS = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };

const EDITOR_SELECTORS = [
  '.public-DraftEditor-content',
  '[data-testid="composer"]',
  '[contenteditable="true"]',
];

const IMG_MARKER_PREFIX = '\u200B___IMG_';
const CODE_MARKER_PREFIX = '\u200B___CODE_';
const MARKER_SUFFIX = '___\u200B';

/**
 * Normalize headings to two levels: highest → h1, next → h2.
 * Scans for the minimum heading level actually used (outside code blocks),
 * then remaps: minLevel → #, minLevel+1..6 → ##.
 */
export function normalizeHeadings(markdown) {
  const lines = markdown.split('\n');
  const fenced = codeFenceScanner();
  const codeLines = lines.map(fenced);
  let minLevel = 7;

  for (const [i, line] of lines.entries()) {
    if (codeLines[i]) continue;
    const m = line.match(/^(#{1,6})\s/);
    if (m && m[1].length < minLevel) minLevel = m[1].length;
  }
  if (minLevel >= 7 || minLevel === 1) return markdown; // no headings or already h1-based

  return lines.map((line, i) => {
    if (codeLines[i]) return line;
    const m = line.match(/^(#{1,6})\s/);
    if (!m) return line;
    const level = m[1].length;
    const mapped = level === minLevel ? 1 : 2;
    return '#'.repeat(mapped) + line.slice(m[1].length);
  }).join('\n');
}

// ─── Markdown → segments (split at images AND code blocks) ──────────────────

export function parseSegments(markdown, filePath) {
  markdown = preprocessCallouts(markdown);
  markdown = normalizeHeadings(markdown);
  const lines = markdown.split('\n');
  const imgRegex = /^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/;
  const fenced = codeFenceScanner();
  const articleDir = filePath ? dirname(filePath) : process.cwd();

  const segments = [];
  const images = [];
  const codeBlocks = [];
  let textBuf = [];
  let codeLang = '';
  let codeBuf = [];

  const flushText = () => {
    if (textBuf.length > 0) {
      const content = textBuf.join('\n');
      if (content.trim()) segments.push({ type: 'text', content });
      textBuf = [];
    }
  };

  for (const line of lines) {
    const kind = fenced(line);
    if (kind === 'code' || kind === 'close') {
      if (kind === 'close') {
        const code = { type: 'code', lang: codeLang, content: codeBuf.join('\n') };
        segments.push(code);
        codeBlocks.push(code);
        codeBuf = [];
        codeLang = '';
      } else {
        codeBuf.push(line);
      }
      continue;
    }

    if (kind === 'open') {
      flushText();
      codeLang = line.replace(/^ *(?:`+|~+)\s*/, '').split(/\s/)[0];
      continue;
    }

    const imgMatch = line.match(imgRegex);
    if (imgMatch) {
      flushText();
      const src = imgMatch[2].trim();
      const alt = imgMatch[1].trim();
      const isLocal = !/^https?:\/\//i.test(src);
      const local = isLocal ? markdownImagePath(src) : '';
      const img = { type: 'image', src, alt, localPath: local && !/^[\\/]{2}/.test(local) ? resolve(articleDir, local) : null };
      segments.push(img);
      images.push(img);
      continue;
    }

    textBuf.push(line);
  }

  if (codeBuf.length > 0) {
    const code = { type: 'code', lang: codeLang, content: codeBuf.join('\n') };
    segments.push(code);
    codeBlocks.push(code);
  }
  flushText();

  return { segments, images, codeBlocks };
}

// ─── Image helpers ───────────────────────────────────────────────────────────

async function downloadToTemp(url, tempDir, signal) {
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    // Trust the bytes over the header. A server can answer
    // `application/octet-stream` for a JPEG (very common behind CDNs); saving
    // those bytes under a guessed extension gives the uploader a file whose type
    // does not match its name, which it rejects with an opaque error.
    const buf = Buffer.from(await res.arrayBuffer());
    const ext = MIME_EXTS[contentType] || sniffImageExt(buf);
    if (!ext) return null; // not an image we can hand to the upload dialog
    const tempPath = join(tempDir, `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    await writeFile(tempPath, buf);
    return tempPath;
  } catch { return null; }
}

/** Identify an image by its magic bytes; null when it is not a known format. */
export function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return '.jpg';       // JPEG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return '.png';  // PNG
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buf.slice(0, 3).toString('ascii') === 'GIF') return '.gif';
  if (buf.slice(4, 8).toString('ascii') === 'ftyp') return '.avif';                 // ISO-BMFF (avif/heic)
  // SVG is text and may sit behind an XML prolog, DOCTYPE or comments, so look
  // for the root element rather than only the very first bytes. Binary image
  // formats are extremely unlikely to contain "<svg" in their first 512 bytes.
  if (buf.slice(0, 512).toString('utf-8').includes('<svg')) return '.svg';
  return null;
}

/**
 * Insert image via X Articles native media dialog (file input).
 */
async function insertImage(page, filePath, signal) {
  const imageKeys = () => [...document.querySelectorAll('.public-DraftEditor-content img')]
    .map(img => img.closest('[data-block]')?.dataset.offsetKey?.split('-')[0]);
  const before = await page.evaluate(imageKeys);
  const imgCountBefore = before.length;

  const mediaBtn = await findElement(page, [
    'button[aria-label="添加媒体内容"]',
    '[aria-label="Add media"]',
  ], undefined, signal);
  if (!mediaBtn) throw new Error('找不到插入媒体按钮');
  await page.click(mediaBtn.selector, { signal });

  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('[role="menuitem"]')).some(i => i.offsetParent !== null),
    null, { signal, timeout: 3000 }
  );

  signal?.throwIfAborted();
  const clicked = await page.evaluate(() => {
    const items = document.querySelectorAll('[role="menuitem"]');
    for (const item of items) {
      const t = item.textContent.trim();
      if (t === '媒体' || t === 'Media') { item.click(); return true; }
    }
    return false;
  });
  if (!clicked) throw new Error('找不到媒体菜单项');

  await page.waitForFunction(
    () => {
      const sheet = document.querySelector('[data-testid="sheetDialog"]');
      return sheet && sheet.querySelector('input[type="file"]');
    },
    null, { signal, timeout: 5000 }
  );

  const sheetInput = page.locator('[data-testid="sheetDialog"] input[type="file"]');
  if (await sheetInput.count() === 0) throw new Error('找不到文件上传输入框');
  await sheetInput.setInputFiles(filePath, { signal });

  // Wait for dialog to close or action button
  try {
    await Promise.race([
      page.waitForSelector('[data-testid="sheetDialog"]', { signal, state: 'detached', timeout: 30000 }),
      page.waitForFunction(
        () => {
          const sheet = document.querySelector('[data-testid="sheetDialog"]');
          if (!sheet) return true;
          return Array.from(sheet.querySelectorAll('button')).some(b => {
            const t = b.textContent.trim();
            return /^(插入|保存|Insert|Save|完成|Done|确认)$/.test(t) &&
              b.offsetParent !== null && !b.disabled;
          });
        },
        null, { signal, timeout: 30000 }
      ),
    ]);
  } catch {}

  signal?.throwIfAborted();
  await page.evaluate(() => {
    const sheet = document.querySelector('[data-testid="sheetDialog"]');
    if (!sheet) return;
    for (const btn of sheet.querySelectorAll('button')) {
      const t = btn.textContent.trim();
      if (/^(插入|保存|Insert|Save|完成|Done|确认)$/.test(t) && btn.offsetParent !== null && !btn.disabled) {
        btn.click(); return;
      }
    }
  });

  try {
    await page.waitForSelector('[data-testid="sheetDialog"]', { signal, state: 'detached', timeout: 5000 });
  } catch {}

  // Wait for image to fully load
  try {
    await page.waitForFunction(
      (before) => {
        const imgs = document.querySelectorAll('.public-DraftEditor-content img');
        if (imgs.length <= before) return false;
        return Array.from(imgs).slice(before).every(img => img.complete && img.naturalWidth > 0);
      },
      imgCountBefore,
      { signal, timeout: 15000 }
    );
  } catch {}

  // Verify the image actually landed. Every step above swallows its own
  // timeout, so without this the function returns "success" even when the
  // dialog was renamed / never applied / inserted nothing. The caller records
  // the image in `uploadedMarkers`, and replaceMarkers maps each marker's image
  // index to the k-th uploaded media block. A phantom success therefore shifts
  // later images onto the wrong markers and drops the last marker. Throwing
  // instead lets the caller's catch() drop just this image and keeps the rest
  // aligned.
  const imgCountAfter = await page.evaluate(() =>
    document.querySelectorAll('.public-DraftEditor-content img').length
  ).catch(() => 0);
  if (imgCountAfter <= imgCountBefore) {
    throw new Error('图片未插入编辑器（对话框未应用或图片被拒绝）');
  }

  await delay(500, undefined, { signal });
  const added = (await page.evaluate(imageKeys)).filter(key => key && !before.includes(key));
  return added.length === 1 ? added[0] : null;
}

/**
 * Reorder DraftJS blocks: move image atomic blocks from the end
 * to replace marker blocks at their correct positions.
 *
 * `editorSelector` must be the selector that actually matched in Phase 1 —
 * hardcoding one root here would make this report `no editor` whenever only a
 * fallback selector had matched, even though the paste succeeded.
 */
export async function replaceMarkers(page, codeBlocks, uploadedMarkers = [], editorSelector = '[data-testid="composer"]', uploadedKeys = []) {
  return await page.evaluate(({ codeBlocks, uploadedMarkers, editorSelector, uploadedKeys, IMG_M, CODE_M, M_END }, root = document) => {
    try {
      const editorEl = root.querySelector(editorSelector);
      if (!editorEl) return { ok: false, error: 'no editor' };

      const fk = Object.keys(editorEl).find(k => k.startsWith('__reactFiber'));
      if (!fk) return { ok: false, error: 'no fiber' };

      let fiber = editorEl[fk];
      for (let i = 0; i < 30 && fiber; i++) {
        if (fiber.memoizedProps?.editorState && fiber.memoizedProps?.onChange) break;
        fiber = fiber.return;
      }
      if (!fiber?.memoizedProps?.editorState) return { ok: false, error: 'no editorState' };

      const EditorState = fiber.memoizedProps.editorState.constructor;
      const es = fiber.memoizedProps.editorState;
      const onChange = fiber.memoizedProps.onChange;
      let cs = es.getCurrentContent();
      const ContentState = cs.constructor;
      const genKey = () => Math.random().toString(36).substring(2, 7);

      const blocks = cs.getBlocksAsArray();

      // Classify blocks
      const imgMarkers = new Set();
      const imgMarkerNum = new Map(); // block index → image marker number (the n in ___IMG_n___)
      const codeMarkers = new Map();
      const mediaBlocks = [];

      blocks.forEach((block, i) => {
        const text = block.getText();
        if (text.includes(IMG_M) && text.includes(M_END)) {
          imgMarkers.add(i);
          const m = text.match(/___IMG_(\d+)___/);
          imgMarkerNum.set(i, m ? Number(m[1]) : -1);
        } else if (text.includes(CODE_M) && text.includes(M_END)) {
          const m = text.match(/___CODE_(\d+)___/);
          if (m) codeMarkers.set(i, Number(m[1]));
        } else if (block.getType() === 'atomic') {
          const cl = block.getCharacterList();
          if (cl.size > 0) {
            const ek = cl.first().getEntity();
            if (ek) {
              const entity = cs.getEntity(ek);
              if (entity.getType() === 'MEDIA') {
                mediaBlocks.push({ index: i, block });
              }
            }
          }
        }
      });

      // Create MARKDOWN atomic blocks for code
      const codeAtomics = codeBlocks.map(code => {
        const runs = code.content.match(/`{3,}/g) || [];
        const fence = '`'.repeat(runs.reduce((n, run) => Math.max(n, run.length + 1), 3));
        const md = fence + (code.lang || '') + '\n' + code.content + '\n' + fence;
        cs = cs.createEntity('MARKDOWN', 'MUTABLE', { markdown: md });
        const ek = cs.getLastCreatedEntityKey();
        return ContentState.createContentBlockFromJS({
          key: genKey(), type: 'atomic', text: ' ',
          characterList: [{ style: [], entity: ek }],
          depth: 0, data: {}
        });
      });

      // Restore upload order.
      //
      // X can append in upload order or rotate the first image to the end.
      // Use the actual DraftJS block observed after each upload when available.
      if (uploadedKeys.length) {
        const order = new Map(uploadedKeys.map((key, i) => [key, i]));
        if (order.size !== mediaBlocks.length || uploadedKeys.length !== mediaBlocks.length
            || mediaBlocks.some(({ block }) => !order.has(block.getKey()))) {
          return { ok: false, error: '无法确认图片顺序，请检查图片位置' };
        }
        mediaBlocks.sort((a, b) => order.get(a.block.getKey()) - order.get(b.block.getKey()));
      } else if (mediaBlocks.length > 1) mediaBlocks.unshift(mediaBlocks.pop());

      // Map each image marker NUMBER to its uploaded media block.
      // mediaBlocks[k] (after sorting) is the k-th successfully uploaded image,
      // and uploadedMarkers[k] is that image's marker number. Markers whose
      // image failed to upload have no entry here, so they are dropped below —
      // this removes the leftover literal "___IMG_n___" text AND keeps the
      // surviving images aligned to their correct markers (an ordinal walk
      // would shift every image after a failed one).
      const mediaCount = Math.min(mediaBlocks.length, uploadedMarkers.length);
      const numToK = new Map();
      for (let k = 0; k < mediaCount; k++) numToK.set(uploadedMarkers[k], k);

      // Build new block array
      const mediaSet = new Set(mediaBlocks.map(mb => mb.index));
      const newBlocks = [];
      const placedK = new Set();
      const placedCode = new Set();
      let movedImages = 0;
      let movedCode = 0;
      let droppedImages = 0;

      for (let i = 0; i < blocks.length; i++) {
        if (imgMarkers.has(i)) {
          const k = numToK.get(imgMarkerNum.get(i));
          if (k !== undefined && !placedK.has(k)) {
            newBlocks.push(mediaBlocks[k].block);
            placedK.add(k);
            movedImages++;
          } else {
            droppedImages++; // failed/unmatched image → drop the marker block
          }
        } else if (codeMarkers.has(i)) {
          // If a marker vanished, keep subsequent snippets at their own positions.
          const index = codeMarkers.get(i);
          if (!codeAtomics[index] || placedCode.has(index)) {
            newBlocks.push(blocks[i]); // Keep the unresolved marker visible for review.
            continue;
          }
          newBlocks.push(codeAtomics[index]);
          placedCode.add(index);
          movedCode++;
        } else if (!mediaSet.has(i)) {
          newBlocks.push(blocks[i]);
        }
      }
      // Safety net: append any uploaded media not placed at a marker (count
      // mismatch or a marker whose text didn't survive) so no image is lost.
      for (let k = 0; k < mediaBlocks.length; k++) {
        if (!placedK.has(k)) { newBlocks.push(mediaBlocks[k].block); movedImages++; }
      }

      // Skip state rebuild only if there is genuinely nothing to do — avoids
      // overwriting a still-settling paste with stale blocks. A dropped marker
      // is a real change, so don't early-return when droppedImages > 0.
      if (movedImages === 0 && movedCode === 0 && droppedImages === 0) {
        return { ok: true, movedImages: 0, movedCode: 0, droppedImages: 0 };
      }

      const newCs = ContentState.createFromBlockArray(newBlocks, cs.getEntityMap());
      const newEs = EditorState.push(es, newCs, 'insert-fragment');
      onChange(newEs);

      return { ok: true, movedImages, movedCode, droppedImages, unplacedImages: mediaBlocks.length - placedK.size };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, { codeBlocks, uploadedMarkers, editorSelector, uploadedKeys, IMG_M: IMG_MARKER_PREFIX, CODE_M: CODE_MARKER_PREFIX, M_END: MARKER_SUFFIX });
}

// ─── Cover selection ────────────────────────────────────────────────────────

/**
 * Pick X's cover source: frontmatter `cover` wins over the first body image,
 * the same priority every other platform applies (src/parser.js
 * prepareCoverImage). A relative local path is resolved against the article
 * file; a remote URL is downloaded by the caller before it is uploaded.
 *
 * @param {object} article - parsed article ({ meta, filePath, content })
 * @param {Array<{src: string, localPath?: string|null, tempPath?: string}>} bodyImages
 *   images from parseSegments() over the ORIGINAL content
 * @returns {{src: string, localPath: string|null}|null}
 */
export function selectCoverImage(article, bodyImages) {
  const front = typeof article.meta?.cover === 'string' ? article.meta.cover.trim() : '';
  if (front) {
    const remote = /^https?:\/\//i.test(front);
    return {
      src: front,
      localPath: remote || !article.filePath ? null : resolve(dirname(article.filePath), front),
    };
  }
  return bodyImages[0] || null;
}

// ─── Main Publish Flow ──────────────────────────────────────────────────────

export async function publish(article, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  console.log(chalk.blue(`\n📝 正在发布到 ${config.name}...`));

  return withPage(config.url, async (page) => {
    await ensureLoggedIn(page, config, signal);

    // ── Navigate to editor ──
    const composeBtn = await findElement(page, [
      'button[aria-label="create"]',
      'button[aria-label="Create"]',
      '[data-testid="empty_state_button_text"]',
    ], undefined, signal);
    signal?.throwIfAborted();
    if (composeBtn) {
      if (new URL(page.url()).origin !== new URL(config.url).origin || new URL(page.url()).pathname !== '/compose/articles') throw new Error('未进入 X 文章列表，已停止填写');
      options.onDraft?.(page);
      await page.click(composeBtn.selector, { signal });
      try {
        await page.waitForURL(/\/compose\/articles\/edit\//, { signal, timeout: 10000 });
        await delay(1000, undefined, { signal });
        console.log(chalk.green('   ✓ 已创建新文章'));
      } catch {
        throw new Error('X 未打开新文章，请检查长文权限及草稿箱');
      }
    } else {
      const denied = await page.getByText(/升级.*Premium|订阅.*Premium|Upgrade to Premium/i).first().isVisible();
      throw new Error(denied ? 'X 提示需要订阅，请检查长文权限' : '未找到 X 撰写入口，请检查长文权限或页面是否变化');
    }

    let insertedImages = 0;
    let failedSegments = 0;

    // ── Fill title ──
    const editorEl = await prepareDraft(page, 'x', [
      'textarea[placeholder*="标题"]',
      'textarea[placeholder*="Title" i]',
    ], EDITOR_SELECTORS, article.meta.title, options);
    const { filledTitle } = editorEl;

    // ── Parse content ──
    // If removeCoverImg and there is no frontmatter cover, strip the first standalone
    // image — it is the cover, and Phase 4 recovers it from the original content.
    const contentForParse = (options.removeCoverImg && !article.meta?.cover) ? stripFirstImage(article.content) : article.content;
    const { segments, images, codeBlocks } = parseSegments(contentForParse, article.filePath);
    const textCount = segments.filter(s => s.type === 'text').length;
    console.log(chalk.gray(`   ℹ 解析: ${textCount} 段文本, ${images.length} 张图片, ${codeBlocks.length} 个代码块`));

    // ── Download remote images (parallel) ──
    let tempDir = null;
    const tempFiles = [];
    try {
    const remoteImages = images.filter(img => !img.localPath);
    if (remoteImages.length > 0) {
      tempDir = await mkdtemp(join(tmpdir(), 'x-article-'));
      console.log(chalk.gray(`   ℹ 并行下载 ${remoteImages.length} 张远程图片...`));
      const results = await Promise.allSettled(
        remoteImages.map(img => downloadToTemp(img.src, tempDir, signal))
      );
      results.forEach((result, i) => {
        if (result.status === 'fulfilled' && result.value) {
          remoteImages[i].tempPath = result.value;
          tempFiles.push(result.value);
        } else {
          console.log(chalk.yellow(`   ⚠ 无法下载: ${remoteImages[i].src}`));
        }
      });
      if (tempFiles.length > 0) {
        console.log(chalk.green(`   ✓ 已下载 ${tempFiles.length}/${remoteImages.length} 张图片`));
      }
    }

    // ── Phase 1: Build complete HTML with markers and paste at once ──
    let imgMarkerIdx = 0;
    let codeMarkerIdx = 0;
    const htmlParts = [];
    for (const seg of segments) {
      if (seg.type === 'text') {
        htmlParts.push(marked(seg.content));
      } else if (seg.type === 'image') {
        htmlParts.push(`<p>${IMG_MARKER_PREFIX}${imgMarkerIdx}${MARKER_SUFFIX}</p>`);
        imgMarkerIdx++;
      } else if (seg.type === 'code') {
        htmlParts.push(`<p>${CODE_MARKER_PREFIX}${codeMarkerIdx}${MARKER_SUFFIX}</p>`);
        codeMarkerIdx++;
      }
    }

    const fullHtml = htmlParts.join('');
    await pasteHtml(page, editorEl.selector, fullHtml, editorEl.beforePaste, signal);

    // ── Phase 2: Upload all images via dialog (they append at the end) ──
    // images[mi] corresponds to image marker number mi (same document order).
    // Record the marker numbers that actually produced a media block, in upload
    // order, so Phase 3 can align them and drop the markers of failed images.
    const uploadedMarkers = [];
    const uploadedKeys = [];
    for (let mi = 0; mi < images.length; mi++) {
      signal?.throwIfAborted();
      const img = images[mi];
      const imgPath = img.localPath || img.tempPath;
      if (!imgPath) {
        console.log(chalk.yellow(`   ⚠ 跳过图片: ${img.src}`));
        failedSegments++;
        continue;
      }

      try {
        uploadedKeys.push(await insertImage(page, imgPath, signal));
        insertedImages++;
        uploadedMarkers.push(mi);
        console.log(chalk.green(`   ✓ 已上传图片 (${insertedImages}/${images.length}): ${img.alt || img.src.substring(0, 40)}`));
      } catch (err) {
        signal?.throwIfAborted();
        failedSegments++;
        console.log(chalk.yellow(`   ⚠ 图片失败: ${err.message}`));
        try { await page.keyboard.press('Escape'); await delay(300, undefined, { signal }); } catch {}
      }
    }

    // Wait for all images to fully settle before reordering
    if (insertedImages > 0) {
      try {
        await page.waitForFunction(
          (count) => {
            const imgs = document.querySelectorAll('.public-DraftEditor-content img');
            return imgs.length >= count && Array.from(imgs).every(img => img.complete && img.naturalWidth > 0);
          },
          insertedImages,
          { signal, timeout: 10000 }
        );
      } catch {}
      await delay(3000, undefined, { signal });
    }

    // ── Phase 3: Replace markers — move images + create code blocks, and
    //    drop the markers of any images that failed to upload ──
    // When no images were uploaded, DraftJS needs extra time to process the
    // paste (image uploads naturally provide this delay via upload + 3s wait).
    if (insertedImages === 0 && (codeBlocks.length > 0 || images.length > 0)) {
      await delay(2000, undefined, { signal });
    }
    // Run whenever there is anything to place OR a leftover marker to clean up.
    let movedCode = 0;
    let markerFailed = false;
    if (insertedImages > 0 || codeBlocks.length > 0 || images.length > 0) {
      signal?.throwIfAborted();
      const editor = page.locator(editorEl.selector);
      const original = await editor.innerText({ signal });
      let result = await replaceMarkers(page, codeBlocks, uploadedMarkers, editorEl.selector, uploadedKeys);
      // A late media update can undo onChange. Retry once only if the same
      // complete marker text and the same uploaded block keys are still there.
      if (result.ok && insertedImages && /___IMG_\d+___/.test(original)) {
        await delay(1800, undefined, { signal });
        if (await editor.innerText({ signal }) === original) {
          signal?.throwIfAborted();
          result = await replaceMarkers(page, codeBlocks, uploadedMarkers, editorEl.selector, uploadedKeys);
        }
      }
      if (result.ok && !result.unplacedImages && result.movedImages === insertedImages && result.movedCode === codeBlocks.length) {
        movedCode = result.movedCode;
        const moved = [];
        if (result.movedImages > 0) moved.push(`${result.movedImages} 张图片`);
        if (result.movedCode > 0) moved.push(`${result.movedCode} 个代码块`);
        if (result.droppedImages > 0) moved.push(`清理 ${result.droppedImages} 个失败图片占位`);
        if (moved.length) console.log(chalk.green(`   ✓ 已定位 ${moved.join(' + ')}`));
      } else {
        // Images appended as a safety net are preserved but not positioned.
        markerFailed = true;
        console.log(chalk.yellow(`   ⚠ 内容定位失败: ${result.error || '图片或代码块位置未确认'}`));
      }
    }

    const bodyText = segments.filter(seg => seg.type === 'text').map(seg => seg.content).join('\n\n');
    const bodyStatus = await verifyBody(page, editorEl.selector, bodyText, { signal, checkMarkers: true, uploadedImages: insertedImages });

    signal?.throwIfAborted();
    // ── Phase 4: Set cover image (frontmatter `cover`, else the body's first) ──
    // `allOrigImages` reads the ORIGINAL content, so when the body image was
    // stripped above (it is the cover) it is still available here.
    let setCover = false;
    const allOrigImages = (options.removeCoverImg && !article.meta?.cover)
      ? parseSegments(article.content, article.filePath).images
      : images;
    const coverImg = selectCoverImage(article, allOrigImages);
    if (coverImg) {
      console.log(chalk.gray('   ℹ 正在处理封面图片...'));
      try {
        // Download cover image if remote and not already downloaded
        let coverPath = coverImg.localPath || coverImg.tempPath;
        if (!coverPath && coverImg.src && /^https?:\/\//i.test(coverImg.src)) {
          if (!tempDir) tempDir = await mkdtemp(join(tmpdir(), 'x-article-'));
          coverPath = await downloadToTemp(coverImg.src, tempDir, signal);
        }
        if (coverPath) {
          const coverInput = page.locator('[data-testid="fileInput"]');
          if (await coverInput.count() > 0) {
            // The observed banner was 1280×512. Exclude article media and crop previews.
            const verifyCover = await watchCover(page.locator('main img:not([contenteditable] img, [role="dialog"] img)'), 2.5);
            await coverInput.setInputFiles(coverPath, { signal });
            await delay(2000, undefined, { signal });
            // The existing selector hasn't been re-verified live. A missing
            // crop control must not be reported as a successful application.
            const apply = page.locator('[data-testid="applyButton"]');
            await apply.waitFor({ signal, state: 'visible', timeout: 5000 });
            if (options.autoCover !== false) {
              await apply.click({ signal, timeout: 5000 });
              await apply.waitFor({ signal, state: 'hidden', timeout: 5000 });
              await verifyCover(undefined, signal);
              console.log(chalk.green('   ✓ 已确认封面裁剪'));
            } else {
              console.log(chalk.yellow('   ⚠ 请手动确认封面裁剪'));
            }
            setCover = true;
          }
        }
      } catch (err) {
        console.log(chalk.yellow(`   ⚠ 封面图片设置失败: ${err.message}`));
      }
    }

    signal?.throwIfAborted();
    return editorResult(config.name, article, {
      filledTitle, bodyStatus, setCover, manualCrop: options.autoCover === false,
      extraNotes: ['X 草稿填写不代表具备长文发布权限',
        ...(/^[ |]*:?-{3,}:? *\|/m.test(bodyText) ? ['X 可能将表格转为纯文本，请核对行列'] : [])],
      insertedImages, movedCode, failedImages: failedSegments, markerFailed,
    });
    } finally {
      // Remove the whole temp dir (and everything in it) — covers both the
      // images downloaded before Phase 1 and the Phase-4 cover image, which was
      // written here but never tracked in tempFiles.
      if (tempDir) { try { await rm(tempDir, { recursive: true, force: true }); } catch {} }
    }
  }, signal);
}
