import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkManuscript } from '../src/preflight.js';
import { editorResult } from '../src/editor-result.js';

test('preflight reports unreadable local images once, skips code and leaves remote links alone', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mdpub-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'step 1.png'), 'readable');
  await writeFile(join(dir, 'empty.jpg'), '');
  const report = await checkManuscript({
    filePath: join(dir, 'guide.md'),
    meta: { title: '教程', cover: 'missing.png' },
    content: [
      '![封面](missing.png)', '正文 ![截图](step%201.png)', '![空白](empty.jpg)',
      '![截图](step%201.png)', '![远程](https://example.invalid/cover.png)',
      '~~~', '![示例](code.png)', '~~~',
    ].join('\n'),
  });
  assert.equal(report.remote, 1);
  assert.equal(report.local, 3);
  assert.equal(report.notes.length, 2);
  assert.match(report.notes[0], /封面和正文图片.*missing.png/);
  assert.match(report.notes[1], /empty.jpg/);
});

test('preflight checks the actual removal preference and respects an explicit cover', async () => {
  const article = { meta: { title: '教程' }, content: '![图](https://example.invalid/img.png)' };
  assert.deepEqual((await checkManuscript(article)).notes, []);
  assert.match((await checkManuscript(article, true)).notes[0], /移除首图后正文将为空/);
  article.meta.cover = 'https://example.invalid/manual.jpg';
  assert.deepEqual((await checkManuscript(article, true)).notes, []);
  assert.equal((await checkManuscript({ meta: { title: '空' }, content: '' })).notes.length, 2);
});

test('editor results distinguish optional covers, missing titles, crop confirmation and failed uploads', () => {
  const article = { meta: {}, content: '文字' };
  const flags = { filledTitle: true, bodyStatus: 'verified', setCover: false };
  assert.equal(editorResult('知乎', article, flags).needsReview, false);
  article.meta.cover = 'cover.png';
  const incomplete = editorResult('知乎', article, { ...flags, filledTitle: false });
  assert.equal(incomplete.success, true);
  assert.equal(incomplete.needsReview, true);
  assert.match(incomplete.message, /检查标题.*封面未确认/);
  const crop = editorResult('公众号', article, { ...flags, setCover: true, manualCrop: true });
  assert.equal(crop.success, true);
  assert.equal(crop.needsReview, true);
  assert.match(crop.message, /手动确认封面裁剪/);
  const images = editorResult('X', article, { ...flags, failedImages: 2 });
  assert.match(images.message, /2 张正文图片未上传/);
  assert.equal(editorResult('X', article, { ...flags, markerFailed: true }).success, false);
  assert.equal(editorResult('掘金', article, { ...flags, bodyStatus: 'failed' }).success, false);
});
