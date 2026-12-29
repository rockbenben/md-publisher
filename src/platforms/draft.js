import { PLATFORMS } from '../config.js';
import { findElement, fillTitle } from '../browser.js';

// Keep only stable IDs. In particular, WeChat editor query strings carry credentials.
const paths = {
  zhihu: /^\/p\/(\d+)\/edit\/?$/,
  juejin: /^\/editor\/drafts\/(\d+)\/?$/,
  smzdm: /^\/edit\/([a-z0-9]+)\/?$/i,
  x: /^\/compose\/articles\/edit\/(\d+)\/?$/,
};

export function draftRef(id, url) {
  const u = new URL(url);
  if (u.origin !== new URL(PLATFORMS[id].url).origin) return 'unknown';
  if (id === 'wechat' && u.pathname === '/cgi-bin/appmsg') {
    const key = u.searchParams.get('appmsgid');
    if (/^[1-9]\d*$/.test(key)) return key;
  }
  return paths[id]?.exec(u.pathname)?.[1] || 'unknown';
}

function checkRoute(id, url) {
  const u = new URL(url);
  const entry = new URL(PLATFORMS[id].url);
  if (u.origin === entry.origin) {
    if (id === 'wechat' && u.pathname === '/cgi-bin/appmsg' && u.searchParams.get('isNew') === '1'
        && !u.searchParams.has('appmsgid')) return;
    if (['sspai', 'juejin', 'zhihu'].includes(id) && u.pathname === entry.pathname) return;
    if (id !== 'wechat' && draftRef(id, url) !== 'unknown') return;
  }
  throw new Error('未确认新稿编辑页，已停止填写以保护原稿');
}

// Check the actual body model before touching even the title, and again at paste.
// A blank CodeMirror textarea is not evidence of a blank document.
export async function prepareDraft(page, id, titleSelectors, bodySelectors, title, options) {
  options.onDraft?.(page);
  const { signal } = options;
  signal?.throwIfAborted();
  const [heading, body] = await Promise.all([
    findElement(page, titleSelectors, 15000, signal), findElement(page, bodySelectors, 15000, signal),
  ]);
  signal?.throwIfAborted();
  if (!heading || !body) throw new Error('未找到标题或正文编辑器，已停止填写');
  const initial = draftRef(id, page.url());
  const check = async (beforePaste = false) => {
    signal?.throwIfAborted();
    checkRoute(id, page.url());
    if (initial !== 'unknown' && draftRef(id, page.url()) !== initial) throw new Error('稿件已切换，已停止填写');
    const safe = await body.element.evaluate((root, { heading, title, beforePaste }) => {
      const field = heading.closest('input,textarea,[contenteditable=true]') || heading.querySelector('[contenteditable=true]');
      // SSPAI embeds CodeMirror inside a rich body for individual snippets.
      const cm = root.closest('.CodeMirror') || (root.isContentEditable ? null : root.querySelector('.CodeMirror'));
      const editor = cm || root.closest('[contenteditable=true],textarea') || root.querySelector('[contenteditable=true],textarea');
      if (!field?.isConnected || !editor?.isConnected || field.contains(editor) || editor.contains(field)) return false;
      const clean = s => s.replace(/[\u200b\ufeff]/gu, '').trim();
      const current = clean(field.value ?? field.innerText);
      if (current && (!beforePaste || current !== clean(title))) return false;
      const doc = root.ownerDocument;
      if (beforePaste && !editor.contains(doc.activeElement)) return false;
      const cover = doc.querySelector('.form-imgs .image-url img, .coverselector_container img:not([alt="add_cover"]), img[alt="封面图"]:not([contenteditable] img), .upload-preview img');
      if (cover?.naturalWidth > 1) return false;
      const preview = doc.querySelector('.js_cover_preview_new');
      if (preview && /mmbiz/.test(getComputedStyle(preview).backgroundImage)) return false;
      const summary = doc.querySelector('#js_description');
      if (preview && summary?.value?.trim()) return false;
      if (cm) return cm.CodeMirror?.getValue()?.trim() === '';
      const copy = editor.cloneNode(true);
      copy.querySelectorAll('.editor_content_placeholder[contenteditable=false]').forEach(e => e.remove());
      return !clean(editor.value ?? copy.textContent) && !copy.querySelector('img,video,audio,iframe,figure,table,hr,.CodeMirror,[data-block] [contenteditable=false]');
    }, { heading: heading.element, title, beforePaste });
    if (!safe) throw new Error('编辑器非空、已切换或焦点异常，已停止填写以保护原稿');
  };
  await check();
  const filledTitle = await fillTitle(page, heading.selector, title, 15000, heading, signal);
  return { selector: body.selector, filledTitle, beforePaste: () => check(true) };
}
