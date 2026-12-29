import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from 'fs';
import { readdir, stat, readFile, access, realpath } from 'fs/promises';
import { join, extname, basename, resolve, dirname, relative, sep, isAbsolute } from 'path';
import { load as loadYaml } from 'js-yaml';
import { PLATFORMS } from './config.js';

/**
 * Supported article file extensions.
 *
 * Mirrored in the browser at `web/src/lib/filePicker.ts` (the file picker
 * filters what the user selects before it is uploaded). The two live in
 * different processes, so they cannot share an import and must be kept in
 * step BY HAND — if you add an extension here, add it there too. The lists
 * differ deliberately in two places: the browser side also skips `.git` /
 * `.vscode` (this side skips every dot-directory outright), and the browser
 * side has no need to skip the `.md-publisher.yml` config files because its
 * extension check already rejects them.
 */
export const ARTICLE_EXTS = new Set([
  '.md', '.markdown', '.mdown', '.mkd', '.mkdn', '.mdwn', '.mdx', '.txt',
]);

/** Files to skip during directory scan (common non-article files) */
const SKIP_FILES = new Set(['readme.md', 'changelog.md', 'license.md', 'license.txt',
  '.md-publisher.yml', '.md-publisher.yaml']);

/** Directories to skip during scan */
const SKIP_DIRS = new Set(['node_modules', 'user-data']);

/**
 * Opening fence: `---` must be the very first thing in the file (a leading BOM
 * is tolerated).
 */
const FM_OPEN_RE = /^(?:\uFEFF)?---[ \t]*\r?\n/;
/**
 * Closing fence: a bare `---` (or YAML's `...`) on its own line. The `m` flag is
 * required — without it `^` anchors to the start of the string and a non-empty
 * frontmatter block would never be found.
 */
const FM_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m;

/**
 * Split `raw` into YAML frontmatter data and the remaining body.
 *
 * Replaces gray-matter, which is unmaintained and pins an EOL js-yaml@3 whose
 * CLI dependency chain (argparse -> sprintf-js) carries an unfixed DoS advisory
 * (npm's only "fix" is a semver *downgrade* of gray-matter). We already depend
 * on js-yaml directly, so the fenced block is read with it instead.
 *
 * Malformed YAML throws, matching gray-matter: a file with broken frontmatter
 * should be reported and skipped, not silently published with dropped metadata.
 *
 * @param {string} raw
 * @returns {{ data: object, content: string, hasFrontmatter: boolean }}
 */
function splitFrontmatter(raw) {
  const text = String(raw);
  const plain = () => ({
    data: {}, content: text.replace(/^\uFEFF/, ''), hasFrontmatter: false,
  });

  const open = text.match(FM_OPEN_RE);
  if (!open) return plain();

  // Scan for the closing fence line by line rather than with one big regex, so
  // an EMPTY block (`---\n---\n`) is recognised — that is valid frontmatter
  // declaring no keys, and the body still has to be extracted.
  const rest = text.slice(open[0].length);
  const close = rest.match(FM_CLOSE_RE);
  if (!close) return plain();

  const yamlBody = rest.slice(0, close.index);
  // An empty block (`---\n---\n`) declares no keys. js-yaml THROWS on empty
  // input, so it must not be handed one.
  const loaded = yamlBody.trim() ? loadYaml(yamlBody) : undefined;
  return {
    data: (loaded && typeof loaded === 'object') ? loaded : {},
    content: rest.slice(close.index + close[0].length),
    hasFrontmatter: true,
  };
}

// Track top-level Markdown fences, including longer fences around literal
// examples. A closing fence must use the same character and be at least as long.
export function codeFenceScanner() {
  let fence = '';
  return line => {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, ''));
    if (!fence) {
      if (!match || (match[1][0] === '`' && match[2].includes('`'))) return null;
      fence = match[1];
      return 'open';
    }
    if (match && match[1].startsWith(fence) && !match[2].trim()) {
      fence = '';
      return 'close';
    }
    return 'code';
  };
}

/**
 * Parse a markdown file, extracting frontmatter metadata and body content.
 * @param {string} filePath - Absolute or relative path to the .md file
 */
export function parseArticle(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  return parseArticleString(raw, filePath);
}

/**
 * Parse a markdown string directly (no disk I/O).
 * Used by the upload endpoint to avoid writing temp files.
 * @param {string} raw - Raw markdown content (with optional frontmatter)
 * @param {string} filePath - Virtual file path (for display purposes)
 */
export function parseArticleString(raw, filePath) {
  const { data, content } = splitFrontmatter(raw);

  // Ensure scalar values — YAML can produce objects/arrays for fields we expect as strings
  const str = (v) => (typeof v === 'string' || typeof v === 'number') ? String(v) : '';

  // If no frontmatter title, extract from the first H1 heading — skipping
  // fenced code blocks so a `# comment` inside ```...``` isn't mistaken for it.
  let title = str(data.title);
  if (!title) {
    const fenced = codeFenceScanner();
    for (const line of content.split('\n')) {
      if (fenced(line)) continue;
      const m = line.match(/^#\s+(.+)$/);
      if (m) { title = m[1].trim(); break; }
    }
  }
  // Still no title: use the file name. The GUI list and the CLI summary already
  // display that fallback, so without it the platform title field (and its
  // success report) disagreed with what the user was shown.
  if (!title) title = basename(filePath, extname(filePath));

  return {
    meta: {
      title,
      shortTitle: str(data.shortTitle),
      description: str(data.description),
      date: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : str(data.date),
      category: Array.isArray(data.category) ? data.category : data.category ? [data.category] : [],
      tag: Array.isArray(data.tag) ? data.tag : data.tag ? [data.tag] : [],
      cover: str(data.cover),
    },
    content: content.trim(),
    filePath,
  };
}

/**
 * Scan a directory for markdown files and parse them all.
 * @param {string} dirPath - Absolute path to the directory
 * @param {object} options
 * @param {boolean} options.recursive - Scan subdirectories (default: false)
 * @returns {ReturnType<typeof parseArticleString>[]}
 */
export function scanArticleDir(dirPath, { recursive = false } = {}) {
  if (!existsSync(dirPath)) return [];

  const files = []; // { path, mtimeMs }
  const seen = new Set(); // real paths already scanned — breaks symlink cycles

  function scan(dir) {
    let real;
    try { real = realpathSync(dir); } catch { real = dir; }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try { entries = readdirSync(dir); } catch { return; }
    for (const entry of entries) {
      if (entry.startsWith('.') || SKIP_DIRS.has(entry)) continue;

      const fullPath = join(dir, entry);
      let stat;
      try { stat = statSync(fullPath); } catch { continue; } // dangling symlink, EPERM, EBUSY, etc.

      if (stat.isFile() && ARTICLE_EXTS.has(extname(entry).toLowerCase())) {
        if (SKIP_FILES.has(basename(entry).toLowerCase())) continue;
        files.push({ path: fullPath, mtimeMs: stat.mtimeMs });
      } else if (stat.isDirectory() && recursive) {
        scan(fullPath);
      }
    }
  }

  scan(dirPath);

  // Sort by modification time (newest first) — mtime already cached during scan
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  // Parse all found files
  const articles = [];
  for (const { path: f } of files) {
    try {
      articles.push(parseArticle(f));
    } catch (err) {
      console.warn(`⚠ 跳过无法解析的文件: ${basename(f)} — ${err.message}`);
    }
  }

  return articles;
}

// --- Project config: .md-publisher.yml ---

const CONFIG_NAMES = ['.md-publisher.yml', '.md-publisher.yaml'];
const validPlatformIds = new Set(Object.keys(PLATFORMS));

/**
 * Parse raw config file text into a data object.
 * `.md-publisher.yml` is documented as plain YAML, but it may also be written
 * as `---`-fenced frontmatter (a legacy form that must keep loading). Support
 * both: fenced → frontmatter block, plain → the whole file as YAML.
 * @param {string} raw
 * @returns {object} parsed data (never throws — returns {} on parse error)
 */
function parseConfigData(raw) {
  try {
    const { data, hasFrontmatter } = splitFrontmatter(raw);
    if (hasFrontmatter) return data;
    const loaded = loadYaml(String(raw).replace(/^\uFEFF/, ''));
    return (loaded && typeof loaded === 'object') ? loaded : {};
  } catch {
    return {};
  }
}

/**
 * Parse and validate a raw project config object.
 * Returns null if no valid config fields found.
 */
function parseProjectConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const config = {};
  let hasField = false;

  // platforms — array of valid platform IDs
  if (Array.isArray(raw.platforms)) {
    const valid = raw.platforms.filter(p => typeof p === 'string' && validPlatformIds.has(p));
    if (valid.length) { config.platforms = valid; hasField = true; }
  }

  // category — string or array of strings
  if (raw.category) {
    config.category = Array.isArray(raw.category) ? raw.category : [String(raw.category)];
    hasField = true;
  }

  // tag — string or array of strings
  if (raw.tag) {
    config.tag = Array.isArray(raw.tag) ? raw.tag : [String(raw.tag)];
    hasField = true;
  }

  // customText — string for X platform
  if (typeof raw.customText === 'string') {
    config.customText = raw.customText;
    hasField = true;
  }

  return hasField ? config : null;
}

/**
 * Load project config from a directory (sync).
 * Looks for .md-publisher.yml or .md-publisher.yaml.
 * @param {string} dirPath
 * @returns {object|null} Parsed config or null if not found
 */
export function loadProjectConfig(dirPath) {
  for (const name of CONFIG_NAMES) {
    const fp = join(dirPath, name);
    if (existsSync(fp)) {
      try {
        return parseProjectConfig(parseConfigData(readFileSync(fp, 'utf-8')));
      } catch { return null; }
    }
  }
  return null;
}

/**
 * Load project config from a directory (async).
 * @param {string} dirPath
 * @returns {Promise<object|null>}
 */
export async function loadProjectConfigAsync(dirPath) {
  for (const name of CONFIG_NAMES) {
    const fp = join(dirPath, name);
    try {
      await access(fp);
      const raw = await readFile(fp, 'utf-8');
      return parseProjectConfig(parseConfigData(raw));
    } catch { continue; }
  }
  return null;
}

/**
 * Async version of parseArticle — non-blocking for GUI server routes.
 */
export async function parseArticleAsync(filePath) {
  const raw = await readFile(filePath, 'utf-8');
  return parseArticleString(raw, filePath);
}

/**
 * Async version of scanArticleDir — non-blocking for GUI server routes.
 * Prevents blocking the Express event loop (SSE heartbeat, etc.).
 */
export async function scanArticleDirAsync(dirPath, { recursive = false, onSkip } = {}) {
  try { await access(dirPath); } catch { return []; }

  const files = []; // { path, mtimeMs }
  const seen = new Set(); // real paths already scanned — breaks symlink cycles

  async function scan(dir) {
    let real;
    try { real = await realpath(dir); } catch { real = dir; }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try { entries = await readdir(dir); } catch { return; }
    for (const entry of entries) {
      if (entry.startsWith('.') || SKIP_DIRS.has(entry)) continue;

      const fullPath = join(dir, entry);
      let s;
      try { s = await stat(fullPath); } catch { continue; } // EBUSY, EPERM, etc.

      if (s.isFile() && ARTICLE_EXTS.has(extname(entry).toLowerCase())) {
        if (SKIP_FILES.has(basename(entry).toLowerCase())) continue;
        files.push({ path: fullPath, mtimeMs: s.mtimeMs });
      } else if (s.isDirectory() && recursive) {
        await scan(fullPath);
      }
    }
  }

  await scan(dirPath);

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  // Parse files with bounded concurrency to avoid exhausting file handles
  const CONCURRENCY = 16;
  const results = [];
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    const batch = files.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.allSettled(batch.map(({ path: f }) => parseArticleAsync(f)));
    results.push(...batchResults);
  }
  const articles = [];
  for (let i = 0; i < results.length; i++) {
    if (results[i].status === 'fulfilled') {
      articles.push(results[i].value);
    } else {
      const fileName = basename(files[i].path);
      const reason = results[i].reason?.message || String(results[i].reason);
      console.warn(`⚠ 跳过无法解析的文件: ${fileName} — ${reason}`);
      const rel = relative(dirPath, files[i].path);
      onSkip?.({
        fileName,
        relativePath: rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : '',
        // Keep the UI warning short and free of the YAML snippet; the full
        // parser error is already in the server log above.
        reason: reason.split(/\r?\n/)[0].slice(0, 240),
      });
    }
  }

  return articles;
}

// ─── Markdown preprocessing (shared across platforms) ────────────────────────

const CALLOUT_EMOJI = {
  NOTE: '\u2139\uFE0F',       // ℹ️ 
  TIP: '\uD83D\uDCA1',        // 💡 
  IMPORTANT: '\uD83D\uDCE2',  // 📢 
  WARNING: '\u26A0\uFE0F',    // ⚠️ 
  CAUTION: '\uD83D\uDED1',    // 🛑 
};

/** Convert GitHub callout syntax `> [!TYPE]` to emoji label, skipping fenced
 *  code blocks so a literal `> [!NOTE]` documented inside ```...``` is preserved. */
export function preprocessCallouts(markdown) {
  const re = /^(>\s*)\[!(WARNING|IMPORTANT|CAUTION|NOTE|TIP)\]\s*$/;
  const fenced = codeFenceScanner();
  return markdown.split('\n').map((line) => {
    if (fenced(line)) return line;
    return line.replace(re, (_m, prefix, type) =>
      `${prefix}${CALLOUT_EMOJI[type]} **${type.charAt(0) + type.slice(1).toLowerCase()}**  `);
  }).join('\n');
}

// ─── Cover image helpers (shared across platforms) ───────────────────────────

/**
 * Src of the first STANDALONE image line (`![alt](src)` on its own line) that is
 * NOT inside a fenced code block. Keeps the cover off a `![](...)` that only
 * appears inside a ```...``` example. Returns undefined when there is none.
 *
 * Inline (mid-sentence) images are deliberately NOT candidates. The cover is
 * the image `stripFirstImage` removes from the body, and that only ever removes
 * a standalone line; treating an inline image as the cover made the tool delete
 * a DIFFERENT, later image from the article. X's segment splitter also only sees
 * standalone images, so this keeps all platforms pairing the same image.
 */
export function firstContentImageSrc(content) {
  const fenced = codeFenceScanner();
  for (const line of content.split('\n')) {
    if (fenced(line)) continue;
    const m = line.match(/^\s*!\[[^\]]*\]\(([^)]+)\)\s*$/);
    if (m) return m[1];
  }
  return undefined;
}

// Preview the source without fetching or decoding images during a directory scan.
export function usesBodyCover(article) {
  return !article.meta.cover && Boolean(firstContentImageSrc(article.content));
}

/**
 * Remove the first standalone markdown image line (the one used as cover),
 * skipping fenced code blocks so an image line inside ```...``` isn't deleted —
 * that would both pick a wrong cover and corrupt the code example.
 */
export function stripFirstImage(content) {
  const lines = content.split('\n');
  const fenced = codeFenceScanner();
  for (let i = 0; i < lines.length; i++) {
    if (fenced(lines[i])) continue;
    if (/^\s*!\[[^\]]*\]\([^)]+\)\s*$/.test(lines[i])) {
      lines.splice(i, 1);
      break;
    }
  }
  return lines.join('\n').replace(/^\n{2,}/, '\n');
}

// Markdown destinations are URLs, but explicit frontmatter and uploaded cover
// values are filesystem paths. Decode only Markdown paths, never literal cover
// file names; strip URI query/fragment before decoding the local path.
export function markdownImagePath(src) {
  const path = src.split(/[?#]/, 1)[0];
  try { return decodeURIComponent(path); } catch { return path; }
}

const MAX_COVER_SIZE = 5242880; // 5MB

/**
 * Prepare cover image base64 for upload. Downloads once, converts once, caches on article.
 * - Downloads the cover source — frontmatter `cover`, else the first standalone body
 *   image (cached in article._coverRaw)
 * - If format unsupported or oversized, converts to JPEG via Canvas (cached in article._coverJpegB64)
 * @param {Page} page - Playwright page (for Canvas compression)
 * @param {object} article - Article object (result cached on it)
 * @param {object} [opts]
 * @param {boolean} [opts.acceptWebp=false] - Whether the platform accepts webp
 * @param {number} [opts.maxSize=5242880] - Max file size in bytes
 * @returns {Promise<string|null>} base64 string or null
 */
export async function prepareCoverImage(page, article, { acceptWebp = false, maxSize = MAX_COVER_SIZE, signal } = {}) {
  signal?.throwIfAborted();
  // 1. Download raw image (cached per article across platforms)
  // Priority: frontmatter `cover` field > first image in content
  if (article._coverRaw === undefined) {
    article._coverRaw = null;
    const rawSrc = article.meta?.cover || firstContentImageSrc(article.content);
    if (rawSrc) {
      try {
        const src = rawSrc.trim().replace(/\?imageMogr2\/format\/webp$/, '');
        if (/^https?:\/\//i.test(src)) {
          const res = await fetch(src, { signal });
          if (res.ok) article._coverRaw = Buffer.from(await res.arrayBuffer());
        } else {
          const local = article.meta?.cover ? src : markdownImagePath(src);
          if (!/^[\\/]{2}/.test(local) || article.meta?.cover) {
            article._coverRaw = await readFile(resolve(dirname(article.filePath), local));
          }
        }
      } catch (err) {
        if (signal?.aborted) { delete article._coverRaw; signal.throwIfAborted(); }
        console.warn(`⚠ 封面图下载失败: ${rawSrc} — ${err.message}`);
      }
    }
  }
  if (!article._coverRaw) return null;

  // 2. Check if raw image is already usable
  const buf = article._coverRaw;
  const isJpeg = buf[0] === 0xFF && buf[1] === 0xD8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isWebp = buf.length > 12 && buf.slice(8, 12).toString() === 'WEBP';
  const formatOk = isJpeg || isPng || (isWebp && acceptWebp);

  if (formatOk && buf.length <= maxSize) return buf.toString('base64');

  // 3. Convert to JPEG via Canvas (cached per article)
  if (!article._coverJpegB64) {
    const mime = isJpeg ? 'image/jpeg' : isPng ? 'image/png' : 'image/webp';
    article._coverJpegB64 = await page.evaluate(({ data, mime, maxSize }) => {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          for (let q = 0.85; q >= 0.1; q -= 0.15) {
            const url = canvas.toDataURL('image/jpeg', q);
            if (url.length * 0.75 <= maxSize) return resolve(url.split(',')[1]);
          }
          resolve(canvas.toDataURL('image/jpeg', 0.1).split(',')[1]);
        };
        img.onerror = () => reject(new Error('image decode failed'));
        img.src = `data:${mime};base64,` + data;
      });
    }, { data: buf.toString('base64'), mime, maxSize });
  }
  return article._coverJpegB64;
}

/**
 * Pick the upload File MIME + name from a base64 image payload's magic prefix,
 * so a raw PNG/WEBP/GIF isn't mislabeled as image/jpeg (strict upload
 * validators reject the mismatch). Defaults to JPEG (covers Canvas output).
 * @param {string} base64Data
 * @returns {{ mime: string, name: string }}
 */
export function coverFileMeta(base64Data) {
  if (base64Data.startsWith('iVBOR')) return { mime: 'image/png', name: 'cover.png' };
  if (base64Data.startsWith('UklGR')) return { mime: 'image/webp', name: 'cover.webp' };
  if (base64Data.startsWith('R0lG')) return { mime: 'image/gif', name: 'cover.gif' };
  return { mime: 'image/jpeg', name: 'cover.jpg' };
}

export async function injectCoverToInput(page, selector, base64Data) {
  const meta = coverFileMeta(base64Data);
  await page.evaluate(({ data, selector, mime, name }) => {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], name, { type: mime });
    const input = document.querySelector(selector);
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, { data: base64Data, selector, mime: meta.mime, name: meta.name });
}
