import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { normalizeHeadings, parseSegments, replaceMarkers, selectCoverImage, sniffImageExt } from '../src/platforms/x.js';

// Supply only the DraftJS surface used by the real browser callback. Observe
// what reaches onChange, including marker classification and block replacement.
async function rearrange(blocks, uploadedMarkers, codeAtomicCount, keys) {
  const draftBlocks = blocks.map(({ id, type, num }) => ({
    id, getKey: () => id,
    getText: () => type === 'img' ? '\u200B___IMG_' + num + '___\u200B'
      : type === 'code' ? '\u200B___CODE_' + (num ?? 0) + '___\u200B' : id,
    getType: () => type === 'media' ? 'atomic' : 'unstyled',
    getCharacterList: () => ({ size: 1, first: () => ({ getEntity: () => id }) }),
  }));
  class ContentState {
    getBlocksAsArray() { return draftBlocks; }
    getEntity() { return { getType: () => 'MEDIA' }; }
    createEntity(_type, _mutability, { markdown }) { this.key = markdown.split('\n')[1]; return this; }
    getLastCreatedEntityKey() { return this.key; }
    getEntityMap() { return {}; }
    static createContentBlockFromJS({ characterList }) { return { id: characterList[0].entity }; }
    static createFromBlockArray(items) { return items; }
  }
  class EditorState {
    getCurrentContent() { return new ContentState(); }
    static push(_old, items) { return items; }
  }
  let ids;
  const editor = { __reactFiberTest: { memoizedProps: {
    editorState: new EditorState(),
    onChange: items => { ids = items.map(item => item.id); },
  } } };
  const page = { evaluate: (fn, args) => fn(args, {
    querySelector: selector => selector === '.actual-editor' ? editor : null,
  }) };
  const codes = Array.from({ length: codeAtomicCount }, (_, i) => ({ content: 'CODE_ATOMIC_' + i }));
  const result = await replaceMarkers(page, codes, uploadedMarkers, '.actual-editor', keys);
  assert.ok(result.ok, result.error);
  return { ...result, ids };
}

test('replaceMarkers: all images succeed → each media lands at its own marker', async () => {
  // Upload order img0,img1 → DraftJS appends with img0 (first) last: [m1, m0].
  const blocks = [
    { type: 'text', id: 'T0' },
    { type: 'img', num: 0, id: 'IM0' },
    { type: 'text', id: 'T1' },
    { type: 'img', num: 1, id: 'IM1' },
    { type: 'media', id: 'MEDIA1' },
    { type: 'media', id: 'MEDIA0' },
  ];
  const r = await rearrange(blocks, [0, 1], 0);
  assert.deepEqual(r.ids, ['T0', 'MEDIA0', 'T1', 'MEDIA1']);
  assert.equal(r.movedImages, 2);
  assert.equal(r.droppedImages, 0);
});

test('replaceMarkers: a failed middle image does not shift later images, leaves no marker', async () => {
  // img1 failed; uploaded img0,img2 → appended [m2, m0] (img0 first → last).
  const blocks = [
    { type: 'img', num: 0, id: 'IM0' },
    { type: 'text', id: 'T1' },
    { type: 'img', num: 1, id: 'IM1' }, // failed
    { type: 'text', id: 'T2' },
    { type: 'img', num: 2, id: 'IM2' },
    { type: 'media', id: 'MEDIA2' },
    { type: 'media', id: 'MEDIA0' },
  ];
  const r = await rearrange(blocks, [0, 2], 0);
  // img0 at marker0, img2 at marker2 (NOT shifted into marker1), marker1 gone.
  assert.deepEqual(r.ids, ['MEDIA0', 'T1', 'T2', 'MEDIA2']);
  assert.equal(r.movedImages, 2);
  assert.equal(r.droppedImages, 1);
  assert.ok(!r.ids.includes('IM1'), 'no leftover literal marker block');
});

test('replaceMarkers: a single failed image (no code) is dropped, not left as text', async () => {
  const blocks = [
    { type: 'text', id: 'T0' },
    { type: 'img', num: 0, id: 'IM0' }, // failed, no media uploaded
  ];
  const r = await rearrange(blocks, [], 0);
  assert.deepEqual(r.ids, ['T0']);
  assert.equal(r.movedImages, 0);
  assert.equal(r.droppedImages, 1); // > 0 ⇒ real change ⇒ no early-return
});

test('replaceMarkers: code markers and image markers coexist', async () => {
  const blocks = [
    { type: 'img', num: 0, id: 'IM0' },
    { type: 'code', id: 'CM0' },
    { type: 'media', id: 'MEDIA0' },
  ];
  const r = await rearrange(blocks, [0], 1);
  assert.deepEqual(r.ids, ['MEDIA0', 'CODE_ATOMIC_0']);
  assert.equal(r.movedImages, 1);
  assert.equal(r.movedCode, 1);
});

test('replaceMarkers: a lost code marker must not shift the next code block', async () => {
  const r = await rearrange([{ type: 'code', num: 1, id: 'second' }], [], 2);
  assert.deepEqual(r.ids, ['CODE_ATOMIC_1']);
  assert.equal(r.movedCode, 1);
});

test('replaceMarkers: an uploaded image whose marker text vanished is still appended (not lost)', async () => {
  // Marker for img0 missing from the doc, but media exists → safety-net append. Never count it as positioned.
  const blocks = [
    { type: 'text', id: 'T0' },
    { type: 'media', id: 'MEDIA0' },
  ];
  const r = await rearrange(blocks, [0], 0);
  assert.deepEqual(r.ids, ['T0', 'MEDIA0']);
  assert.equal(r.movedImages, 1);
  assert.equal(r.unplacedImages, 1);
});

// The single `unshift(pop())` rotation in x.js is only correct because DraftJS
// leaves the FIRST uploaded image last and the rest in upload order. With just
// two media blocks that invariant is indistinguishable from several other
// orderings, so it was never actually pinned down. n=3 is the smallest case
// that distinguishes them — if this ever fails, the rotation no longer matches
// how DraftJS appends.
test('replaceMarkers: 3 images — one-step rotation still restores upload order', async () => {
  const blocks = [
    { type: 'img', num: 0, id: 'IM0' },
    { type: 'text', id: 'T1' },
    { type: 'img', num: 1, id: 'IM1' },
    { type: 'text', id: 'T2' },
    { type: 'img', num: 2, id: 'IM2' },
    // DOM order: img0 (uploaded first) landed last; img1, img2 kept upload order.
    { type: 'media', id: 'MEDIA1' },
    { type: 'media', id: 'MEDIA2' },
    { type: 'media', id: 'MEDIA0' },
  ];
  const r = await rearrange(blocks, [0, 1, 2], 0);
  assert.deepEqual(r.ids, ['MEDIA0', 'T1', 'MEDIA1', 'T2', 'MEDIA2']);
  assert.equal(r.movedImages, 3);
  assert.equal(r.droppedImages, 0);
});

test('replaceMarkers: 3 images with the middle one failed keeps the rest aligned', async () => {
  const blocks = [
    { type: 'img', num: 0, id: 'IM0' },
    { type: 'text', id: 'T1' },
    { type: 'img', num: 1, id: 'IM1' }, // failed
    { type: 'text', id: 'T2' },
    { type: 'img', num: 2, id: 'IM2' },
    { type: 'media', id: 'MEDIA1' },
    { type: 'media', id: 'MEDIA0' },
  ];
  const r = await rearrange(blocks, [0, 2], 0);
  // img0 → marker0, img2 → marker2, marker1 dropped. MEDIA1 must NOT drift
  // into marker0 just because it sits first in the DOM.
  assert.deepEqual(r.ids, ['MEDIA0', 'T1', 'T2', 'MEDIA1']);
  assert.equal(r.droppedImages, 1);
  assert.ok(!r.ids.includes('IM1'), 'no leftover literal marker block');
});

// --- sniffImageExt -----------------------------------------------------------
// A downloaded image must be saved with an extension matching its BYTES, not
// just the server's Content-Type: CDNs routinely answer
// `application/octet-stream` for a real JPEG, and saving those bytes under a
// guessed `.png` gives the upload dialog a file whose type contradicts its
// name — which it rejects with an opaque error.

function bytes(...b) { return Buffer.from(b); }

test('sniffImageExt: recognises JPEG, PNG, GIF', () => {
  assert.equal(sniffImageExt(bytes(0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0)), '.jpg');
  assert.equal(sniffImageExt(bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0)), '.png');
  assert.equal(sniffImageExt(Buffer.from('GIF89a......')), '.gif');
  assert.equal(sniffImageExt(Buffer.from('GIF87a......')), '.gif');
});

test('sniffImageExt: recognises WEBP via its RIFF container', () => {
  assert.equal(sniffImageExt(Buffer.from('RIFF????WEBPVP8 ')), '.webp');
});

test('sniffImageExt: recognises AVIF/HEIC via the ISO-BMFF ftyp box', () => {
  assert.equal(sniffImageExt(Buffer.concat([bytes(0, 0, 0, 0x20), Buffer.from('ftypavif')])), '.avif');
});

test('sniffImageExt: recognises SVG even behind an XML prolog', () => {
  assert.equal(sniffImageExt(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), '.svg');
  assert.equal(sniffImageExt(Buffer.from('<?xml version="1.0"?>\n<svg/>')), '.svg');
});

test('sniffImageExt: returns null for non-image bytes so a bogus file is never uploaded', () => {
  assert.equal(sniffImageExt(Buffer.from('<!doctype html><html>404</html>')), null);
  assert.equal(sniffImageExt(Buffer.from('%PDF-1.7 ...')), null);
  assert.equal(sniffImageExt(bytes(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)), null);
});

test('sniffImageExt: rejects truncated buffers instead of guessing', () => {
  assert.equal(sniffImageExt(Buffer.alloc(0)), null);
  assert.equal(sniffImageExt(bytes(0xFF, 0xD8)), null); // too short to be sure
});
// ─── x cover selection ──────────────────────────────────────────────────────

const bodyImage = (src) => ({ src, localPath: null, tempPath: undefined });

test('selectCoverImage: frontmatter cover wins over the first body image', () => {
  // README/usage.md: 「cover 优先，否则自动取正文第一张图」. X used to ignore the
  // frontmatter field and upload the body's first image instead.
  const article = { meta: { cover: 'https://cdn.example/cover.jpg' }, filePath: 'posts/a.md' };
  const picked = selectCoverImage(article, [bodyImage('https://cdn.example/body.png')]);
  assert.equal(picked.src, 'https://cdn.example/cover.jpg');
  assert.equal(picked.localPath, null, 'a remote cover is downloaded by the caller');
});

test('selectCoverImage: a relative frontmatter cover resolves next to the article', () => {
  const article = { meta: { cover: './img/cover.png' }, filePath: 'posts/a.md' };
  assert.equal(
    selectCoverImage(article, []).localPath,
    resolve('posts', './img/cover.png'),
  );
});

test('selectCoverImage: falls back to the first body image, or null', () => {
  const fallback = selectCoverImage({ meta: {}, filePath: 'posts/a.md' }, [bodyImage('https://cdn/body.png')]);
  assert.equal(fallback.src, 'https://cdn/body.png');
  assert.equal(selectCoverImage({ meta: {}, filePath: 'posts/a.md' }, []), null);
});

// ─── x normalizeHeadings ─────────────────────────────────────────────────────

test('normalizeHeadings: remaps lowest level to h1, deeper to h2', () => {
  assert.equal(normalizeHeadings('## A\n### B\n#### C'), '# A\n## B\n## C');
});

test('normalizeHeadings: no-op when already h1-based', () => {
  const input = '# A\n## B';
  assert.equal(normalizeHeadings(input), input);
});

test('normalizeHeadings: no-op when there are no headings', () => {
  const input = 'just text\nmore text';
  assert.equal(normalizeHeadings(input), input);
});

test('normalizeHeadings: ignores # inside fenced code blocks', () => {
  const input = '## Title\n```\n# not a heading\n```\n### Sub';
  const out = normalizeHeadings(input);
  assert.equal(out, '# Title\n```\n# not a heading\n```\n## Sub');
});

// ─── x parseSegments ─────────────────────────────────────────────────────────

test('parseSegments: splits text / image / code segments', () => {
  const md = 'intro\n\n![img](pic.png)\n\n```js\ncode\n```\nmore';
  const { segments, images, codeBlocks } = parseSegments(md, null);

  assert.equal(images.length, 1);
  assert.equal(codeBlocks.length, 1);
  assert.equal(segments.filter(s => s.type === 'text').length, 2);

  assert.equal(images[0].src, 'pic.png');
  assert.equal(images[0].alt, 'img');
  assert.ok(images[0].localPath, 'local image gets a resolved localPath');

  assert.equal(codeBlocks[0].lang, 'js');
  assert.equal(codeBlocks[0].content, 'code');
});

test('parseSegments: remote images have null localPath', () => {
  const { images } = parseSegments('![a](https://cdn/x.png)', null);
  assert.equal(images.length, 1);
  assert.equal(images[0].localPath, null);
  assert.equal(images[0].src, 'https://cdn/x.png');
});

test('parseSegments: unterminated code block is still captured', () => {
  const { codeBlocks } = parseSegments('```py\nx = 1\nstill code', null);
  assert.equal(codeBlocks.length, 1);
  assert.equal(codeBlocks[0].lang, 'py');
  assert.ok(codeBlocks[0].content.includes('x = 1'));
});

test('parseSegments: code fence with an info string (```js {1,2}) parses correctly', () => {
  const { segments, codeBlocks } = parseSegments('intro\n\n```js {1,2}\nconst a = 1;\n```\n\noutro', null);
  assert.equal(codeBlocks.length, 1, 'exactly one code block');
  assert.equal(codeBlocks[0].lang, 'js', 'language captured, info string ignored');
  assert.equal(codeBlocks[0].content, 'const a = 1;', 'code body intact');
  // The trailing paragraph must remain text — not swallowed into a bogus block.
  assert.ok(segments.some((s) => s.type === 'text' && s.content.includes('outro')));
});
test('replaceMarkers: observed upload keys override either DraftJS ordering', async () => {
  for (const ids of [['a', 'b'], ['b', 'a']]) {
    const r = await rearrange([
      { type: 'img', num: 0 }, { type: 'text', id: 'middle' }, { type: 'img', num: 1 },
      ...ids.map(id => ({ type: 'media', id })),
    ], [0, 1], 0, ['a', 'b']);
    assert.deepEqual(r.ids, ['a', 'middle', 'b']);
  }
});
