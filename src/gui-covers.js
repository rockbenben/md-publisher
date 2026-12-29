import { randomBytes } from 'node:crypto';
import { dirname, extname, resolve } from 'node:path';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { marked } from 'marked';
import { ARTICLE_EXTS, firstContentImageSrc, markdownImagePath, parseArticleAsync } from './parser.js';

const maxBytes = 20 * 1024 * 1024;

// Only serve raster bytes. A Markdown path can point at HTML, SVG or unrelated files.
function imageType(buf) {
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) return 'jpeg';
  if (/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
}

export function coverInfo(article) {
  const cover = article.meta.cover || firstContentImageSrc(article.content) || '';
  return { cover: cover.trim().replace(/\?imageMogr2\/format\/webp$/, ''), usesBodyCover: !!cover && !article.meta.cover };
}

async function checkFile(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maxBytes) throw new Error('封面文件无效或超过 20 MB');
}

function remoteImage(src) {
  if (!/^https?:\/\//i.test(src) || !URL.canParse(src)) return;
  const url = new URL(src);
  if (!url.username && !url.password) return url.href;
}

// Explicit selection includes inline and reference images. Automatic removal
// remains limited to the standalone image identified by firstContentImageSrc.
export function bodyImages(content) {
  const images = new Map();
  marked.walkTokens(marked.lexer(content), token => {
    if (token.type !== 'image') return;
    let src = token.href.trim();
    if (!src || /^[\\/]{2}/.test(src)) return;
    if (/^[a-z][\w+.-]*:/i.test(src) && !/^[a-z]:[\\/]/i.test(src)) {
      src = remoteImage(src);
      if (!src) return;
    }
    if (!images.has(src)) images.set(src, { src, alt: token.text });
  });
  return [...images.values()];
}

export async function listBodyImages(filePath) {
  if (typeof filePath !== 'string' || !ARTICLE_EXTS.has(extname(filePath).toLowerCase())) return;
  return bodyImages((await parseArticleAsync(filePath)).content);
}

export async function previewCover(filePath, bodySrc) {
  if (typeof filePath !== 'string' || !ARTICLE_EXTS.has(extname(filePath).toLowerCase())) return;
  const article = await parseArticleAsync(filePath);
  // Only read a local path found in this manuscript, never a caller-supplied path.
  const cover = bodySrc === undefined ? coverInfo(article).cover
    : bodyImages(article.content).find(image => image.src === bodySrc)?.src;
  if (!cover || /^(?:https?:|[\\/]{2})/i.test(cover)) return;
  // Markdown authors often encode spaces and Chinese file names in local URLs.
  // Decode only the path, then reject UNC paths even when separators were encoded.
  const local = bodySrc !== undefined || !article.meta.cover ? markdownImagePath(cover) : cover;
  if (/^[\\/]{2}/.test(local)) return;
  const path = resolve(dirname(filePath), local);
  if (!/\.(?:jpe?g|png|webp|gif)$/i.test(path)) return;
  await checkFile(path);
  const bytes = await readFile(path);
  const type = imageType(bytes);
  if (type) return { bytes, type };
}

export async function saveCover(dir, bytes) {
  const type = Buffer.isBuffer(bytes) && imageType(bytes);
  if (!type || bytes.length > maxBytes) return;
  const id = randomBytes(16).toString('hex') + '.' + type;
  await mkdir(dir, { recursive: true });
  await writeFile(resolve(dir, id), bytes, { flag: 'wx' });
  return id;
}

// Apply only to the freshly parsed publish copy. All six platforms treat an
// explicit cover as independent of body images, even when removal is enabled.
export async function applyCover(article, dir, id) {
  const remote = typeof id === 'string' && remoteImage(id);
  if (remote) {
    article.meta.cover = remote;
    return;
  }
  if (typeof id !== 'string' || !/^[a-f0-9]{32}\.(jpeg|png|gif|webp)$/.test(id)) {
    throw new Error('手动封面无效，请重新选择');
  }
  const path = resolve(dir, id);
  await checkFile(path).catch(() => { throw new Error('手动封面已失效，请重新选择'); });
  article.meta.cover = path;
}
