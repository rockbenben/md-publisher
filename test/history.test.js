import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHistory } from '../src/history.js';
import { parseArticleAsync } from '../src/parser.js';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mdpub-history-'));
  const store = createHistory(dir);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const filePath = join(dir, 'guide.md');
  await writeFile(filePath, '# guide\n\nprivate-document-body');
  const article = await parseArticleAsync(filePath);
  const options = { autoCover: true, removeCoverImg: false, tag: ['Java'], coverOverride: 'https://example.org/image' };
  return { dir, store, job: { filePath, article, options, platformIds: ['juejin', 'wechat'] } };
}

test('history persists results but never the body, checks duplicates and invalidates stale retries', async t => {
  const { dir, store, job } = await setup(t);
  store.record(job, 'wechat', { success: true, needsReview: true, message: '裁剪' });
  store.record(job, 'juejin', { success: false, message: '登录超时' });
  store.close();
  assert.ok(!(await readFile(join(dir, 'publish-history.sqlite'))).includes('private-document-body'));
  const [failed, review] = store.list();
  assert.deepEqual([failed.status, failed.retryable, review.status, review.retryable], ['failed', true, 'review', false]);
  assert.equal(failed.options, undefined);
  assert.throws(() => store.retryJobs([review.id]));
  assert.deepEqual(store.duplicates([job]), ['guide · 公众号']);
  await writeFile(job.filePath, '# guide\n\nupdated');
  const jobs = store.retryJobs([failed.id, failed.id]);
  assert.equal(jobs.length, 1);
  const retry = jobs[0];
  assert.deepEqual(retry.platformIds, ['juejin']);
  assert.deepEqual(retry.options, job.options);
  retry.article = await store.loadRetry(retry);
  assert.match(retry.article.content, /updated/);
  assert.equal(retry.article.meta.cover, job.options.coverOverride);
  assert.deepEqual(store.duplicates([{ ...job, article: await parseArticleAsync(job.filePath) }]), []);
  store.record(retry, 'juejin', { success: true, message: '已填入' });
  assert.ok(store.list().every(row => !row.retryable));
  assert.throws(() => store.retryJobs([failed.id]));
  store.clear();
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.duplicates([job]), []);
});

test('history upgrades existing attempts and guards retries when a remote draft may exist', async t => {
  const { dir, store, job } = await setup(t);
  const legacy = new DatabaseSync(join(dir, 'publish-history.sqlite'));
  legacy.exec(`CREATE TABLE attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, filePath TEXT, title TEXT,
    platformId TEXT, digest TEXT, status TEXT, message TEXT, options TEXT);
    INSERT INTO attempts VALUES (1, 0, 'old.md', '旧稿', 'wechat', '', 'failed', '超时', '{}')`);
  legacy.close();
  assert.equal(store.list()[0].title, '旧稿');
  assert.equal(store.retryJobs([1]).length, 1);
  store.record(job, 'wechat', { success: false, draftRef: 'unknown' });
  store.record(job, 'juejin', { success: false, draftRef: '7723440096288849935' });
  store.close();
  const [identified, possible, old] = store.list();
  assert.equal(identified.draftRef, '7723440096288849935');
  assert.equal(possible.draftRef, 'unknown');
  assert.equal(old.draftRef, null);
  assert.equal(store.duplicates([job]).length, 2);
  assert.throws(() => store.retryJobs([old.id, possible.id]), /新建草稿/);
  assert.throws(() => store.retryJobs([identified.id], 'true'), /新建草稿/);
  const [retry] = store.retryJobs([identified.id, possible.id], true);
  assert.deepEqual(retry.options, job.options);
  store.record(retry, 'juejin', { success: false, message: '读取失败' });
  assert.throws(() => store.retryJobs([store.list()[0].id]), /新建草稿/);
});

test('only latest failures are retryable, and lost local covers cannot silently fall back', async t => {
  const { store, job } = await setup(t);
  job.options.coverOverride = 'a'.repeat(32) + '.png';
  for (let i = 0; i < 2; i++) store.record(job, 'juejin', { success: false, message: '失败' });
  const [current, old] = store.list();
  assert.equal(current.retryable, true);
  assert.equal(old.retryable, false);
  assert.throws(() => store.retryJobs([old.id]));
  await assert.rejects(store.loadRetry(store.retryJobs([current.id])[0]), /封面已失效/);
});
