import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyCover, bodyImages, coverInfo, previewCover, saveCover } from '../src/gui-covers.js';
import { parseArticleAsync, prepareCoverImage, stripFirstImage } from '../src/parser.js';
import { checkManuscript } from '../src/preflight.js';
import { parseSegments, selectCoverImage } from '../src/platforms/x.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('cover preview and publish use the selected file without editing the manuscript', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mdpub-cover-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'tutorial.md');
  const markdown = '按下图配置 JDK\n\n![配置](step.png)';
  await writeFile(path, markdown);
  await writeFile(join(dir, 'step.png'), png);
  const article = await parseArticleAsync(path);
  assert.deepEqual(coverInfo(article), { cover: 'step.png', usesBodyCover: true });
  assert.deepEqual(await previewCover(path), { type: 'png', bytes: png });
  assert.equal(await previewCover(path, 'not-in-body.png'), undefined);
  assert.deepEqual(await previewCover(path, 'step.png'), { type: 'png', bytes: png });
  const id = await saveCover(dir, png);
  await applyCover(article, dir, id);
  assert.equal(coverInfo(article).usesBodyCover, false);
  assert.equal(selectCoverImage(article, []).localPath, join(dir, id));
  assert.equal(await prepareCoverImage(null, article), png.toString('base64'));
  assert.equal(article.content.trim(), markdown);
  assert.equal(await readFile(path, 'utf8'), markdown);
  await assert.rejects(applyCover(article, dir, '../step.png'), /无效/);
  await rm(join(dir, id));
  await assert.rejects(applyCover(article, dir, id), /失效/);
});

test('explicit cover wins and non-image files cannot be served as previews', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mdpub-cover-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'tutorial.md');
  await writeFile(path, '---\ncover: cover.png\n---\n![配置](step.png)');
  await writeFile(join(dir, 'cover.png'), '<svg/>');
  assert.deepEqual(coverInfo(await parseArticleAsync(path)), { cover: 'cover.png', usesBodyCover: false });
  assert.equal(await previewCover(path), undefined);
  await writeFile(join(dir, '示例 图.png'), png);
  await writeFile(path, '![示例](示例%20图.png)');
  assert.deepEqual(await previewCover(path, '示例%20图.png'), { type: 'png', bytes: png });
  assert.equal(await previewCover(path, 'cover.png'), undefined);
  assert.equal(await saveCover(dir, Buffer.from('<svg/>')), undefined);
});

test('gallery includes inline and reference images once, skipping code and non-image schemes', () => {
  const md = [
    '![封面](<a b.png> "title")',
    '正文 ![重复](<a b.png>) 和 ![示意图][example]',
    '',
    '[example]: https://example.org/a(b).jpg?x=1&y=2',
    '',
    '~~~md', '![示例](code.png)', '~~~',
    '`![行内代码](inline.png)`',
    '![无效](file:///tmp/a.png) ![无效](data:image/png;base64,abcd)',
    '![网络路径](//host/share.png)',
  ].join('\n');
  assert.deepEqual(bodyImages(md), [
    { src: 'a b.png', alt: '封面' },
    { src: 'https://example.org/a(b).jpg?x=1&y=2', alt: '示意图' },
  ]);
});

test('URL overrides are explicit covers, preserve signed query parameters and reject invalid schemes', async () => {
  const article = { meta: { cover: 'before.png' }, content: '![配置](step.png)' };
  const url = 'https://example.org/image?x=1&sig=a%2Fb%3D';
  await applyCover(article, '', url);
  assert.equal(article.meta.cover, url);
  assert.equal(coverInfo(article).usesBodyCover, false);
  assert.equal(selectCoverImage(article, []).src, url);
  for (const value of ['https://', 'file:///test.png', 'https://user:secret@example.org/x', 'data:image/png,', '//host/test.png']) {
    await assert.rejects(applyCover(article, '', value), /无效/);
    assert.equal(article.meta.cover, url);
  }
});


test('encoded standalone Markdown paths resolve consistently through preview, preflight and publishing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mdpub-encoded-cover-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'tutorial.md');
  const imagePath = join(dir, '示例 图.png');
  const source = '示例%20图.png?cache=1#preview';
  await writeFile(imagePath, png);
  await writeFile(path, `![示例](${source})\n\n正文`);
  const article = await parseArticleAsync(path);
  assert.deepEqual(await previewCover(path), { type: 'png', bytes: png });
  assert.deepEqual(await previewCover(path, source), { type: 'png', bytes: png });
  const report = await checkManuscript(article);
  assert.deepEqual(report.notes, []);
  assert.equal(report.local, 1, 'the cover and body refer to the same local image');
  assert.equal(await prepareCoverImage(null, article), png.toString('base64'));
  const { images } = parseSegments(article.content, path);
  assert.equal(images[0].localPath, imagePath);
  assert.equal(selectCoverImage(article, images).localPath, imagePath);
  assert.equal(stripFirstImage(article.content).trim(), '正文');
  // Explicit file names are not URL-decoded. Both sources must be verified.
  const literalName = '示例%20图.png';
  await writeFile(join(dir, literalName), png);
  await writeFile(path, `---\ncover: ${literalName}\n---\n![示例](${literalName})\n\n正文`);
  const explicit = await parseArticleAsync(path);
  assert.deepEqual(await previewCover(path), { type: 'png', bytes: png });
  assert.equal(await prepareCoverImage(null, explicit), png.toString('base64'));
  assert.equal(selectCoverImage(explicit, images).localPath, join(dir, literalName));
  assert.equal((await checkManuscript(explicit)).local, 2);
});
