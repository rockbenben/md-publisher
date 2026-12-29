import { marked } from 'marked';
import { withAbort, connectionError } from '../browser-connection.js';

// Editors can replace their DOM during Markdown conversion. Re-read the matched
// body, never the focused element (which may have switched to the title).
export async function verifyBody(page, selector, markdown, { checkMarkers = false, uploadedImages = 0, timeout = 1500, signal } = {}) {
  signal?.throwIfAborted();
  try {
    return await withAbort(page.evaluate(async ({ selector, markdown, html, checkMarkers, uploadedImages, timeout }) => {
      const normalize = text => text.replace(/[\s\u200b\ufeff]/gu, '');
      const raw = normalize(markdown);
      let rendered, expected;
      try {
        const template = document.createElement('template');
        template.innerHTML = html;
        expected = template.content;
        rendered = normalize(expected.textContent);
      } catch { /* Trusted Types can block HTML parsing. Still check the actual editor. */ }
      // Text alone survives dropped images, flattened code and rewritten links.
      // X uploads standalone images separately and omits those from this Markdown.
      function matchesStructure(el) {
        const images = [...el.querySelectorAll('img')];
        const wantedImages = [...expected.querySelectorAll('img')];
        if (images.length !== wantedImages.length + uploadedImages) return false;
        if (images.some(img => !img.complete || !img.naturalWidth || !img.naturalHeight)) return false;
        // A CDN rewrite can hide the original identity. Don't certify the
        // order of multiple images when it cannot be reconstructed.
        if (wantedImages.length > 1 && wantedImages.some((img, i) =>
          img.src !== images[i].src && img.src !== images[i].dataset.original)) return false;
        const contains = (selector, value, styled) => {
          const wanted = [...expected.querySelectorAll(selector)];
          if (!wanted.length) return true;
          const nodes = styled ? [...el.querySelectorAll(selector + ',[style]')].filter(node =>
            node.matches(selector) || styled(node.style)) : [...el.querySelectorAll(selector)];
          const actual = nodes.map(value);
          // Rich editors can add their own styled runs (e.g. bold headings).
          let next = 0;
          return wanted.every(node => {
            const index = actual.indexOf(value(node), next);
            next = index + 1;
            return index >= 0;
          });
        };
        const href = a => new URL(a.getAttribute('href'), document.baseURI).href;
        const code = node => node.textContent.replace(/\r?\n$/, '');
        const text = node => normalize(node.textContent);
        // Flattened row text cannot distinguish "1 | 23" from "12 | 3".
        const tables = root => [...root.querySelectorAll('table')].map(table =>
          [...table.rows].map(row => [...row.cells].map(cell => [text(cell), cell.rowSpan, cell.colSpan])));
        if (JSON.stringify(tables(expected)) !== JSON.stringify(tables(el))) return false;
        return contains('a[href]', href) && contains('pre', code)
          && contains('code:not(pre code)', node => node.textContent)
          && contains('strong,b', text, style => style.fontWeight === 'bold' || Number(style.fontWeight) >= 600)
          && contains('em,i', text, style => style.fontStyle === 'italic')
          && contains('blockquote', text);
      }
      function inspect() {
        const root = document.querySelector(selector);
        if (!root) return 'review';
        if (root.closest('#title, [data-placeholder*="标题"], [placeholder*="标题"], .title-editor')) return 'failed';
        // SSPAI embeds CodeMirror inside a rich body for individual snippets.
        const cm = root.closest('.CodeMirror') || (root.isContentEditable ? null : root.querySelector('.CodeMirror'));
        const model = cm?.CodeMirror?.getValue();
        const editable = '[contenteditable="true"], [contenteditable=""], textarea, input';
        const el = root.matches(editable) ? root : root.querySelector(editable);
        // A virtualized CodeMirror viewport or its hidden textarea is not the document.
        if (model == null && (cm || !el)) return 'review';
        let value = model ?? el.value ?? el.innerText;
        // WeChat inserts a real text node as a prompt in an empty document.
        const prompt = '.editor_content_placeholder[contenteditable="false"]';
        if (el?.querySelector(prompt)) {
          const copy = el.cloneNode(true);
          copy.querySelector(prompt).remove();
          value = copy.textContent;
        }
        const text = normalize(value);
        if (checkMarkers && /___(?:IMG|CODE)_\d+___/.test(text)) return 'markers';
        if (!text && expected && !rendered && expected.querySelector('img') && el && matchesStructure(el)) return 'verified';
        if (!text) return el?.querySelector('img,video,figure,[data-block] [contenteditable="false"]') ? 'review' : 'failed';
        if (model != null || el.matches('textarea,input')) {
          const plain = value => value.replace(/\r\n/g, '\n').trim();
          return plain(model ?? el.value) === plain(markdown) ? 'verified' : 'failed';
        }
        if (text === raw || text === rendered) {
          return expected && matchesStructure(el) ? 'verified' : 'review';
        }
        // Rich editors may rewrite Markdown or show only part of the document.
        return 'review';
      }
      const deadline = performance.now() + timeout;
      let status = inspect();
      while (status !== 'verified' && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
        status = inspect();
      }
      return status;
    }, { selector, markdown, html: marked(markdown), checkMarkers, uploadedImages, timeout }), signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (page.context().browser()?.isConnected() === false) {
      throw connectionError('disconnect', '浏览器连接已断开，请检查草稿后重试', error);
    }
    if (page.isClosed()) throw new Error('编辑器已关闭，无法核对正文', { cause: error });
    return 'review';
  }
}
