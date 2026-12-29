import test from 'node:test';
import assert from 'node:assert/strict';
import { runJobs } from '../src/run-jobs.js';

function job(title) {
  return { article: { meta: { title } }, platformIds: ['zhihu', 'juejin'], options: { removeCoverImg: true } };
}

test('queue awaits each editor, records each pair once and reports progress in order', async () => {
  const calls = [];
  const events = [];
  const saved = [];
  async function publish(article, options) {
    assert.equal(options.removeCoverImg, true);
    const title = article.meta.title;
    calls.push(title);
    await Promise.resolve();
    calls.push('end ' + title);
    if (calls.length === 2) throw new Error('打开失败');
    return { success: true, needsReview: title === '乙' };
  }
  const results = await runJobs([job('甲'), job('乙')], {
    publishers: { zhihu: publish, juejin: publish },
    record: (job, id) => saved.push([job.article.meta.title, id]),
    emit: (event, data) => events.push(data.status || event),
  });
  assert.deepEqual(calls, ['甲', 'end 甲', '甲', 'end 甲', '乙', 'end 乙', '乙', 'end 乙']);
  assert.deepEqual(saved, [['甲', 'zhihu'], ['甲', 'juejin'], ['乙', 'zhihu'], ['乙', 'juejin']]);
  assert.deepEqual(events, ['progress', 'running', 'error', 'running', 'done',
    'progress', 'running', 'review', 'running', 'review', 'done']);
  assert.equal(results[0].message, '打开失败');
  assert.deepEqual(results.map(r => r.articleTitle), ['甲', '甲', '乙', '乙']);
});

test('cancel stops later platforms and never records an interrupted login as a failure', async () => {
  for (const state of ['before', 'waiting', 'filled']) {
    const controller = new AbortController();
    const saved = [];
    const events = [];
    if (state === 'before') controller.abort();
    const results = await runJobs([job('甲'), job('乙')], {
      signal: controller.signal,
      publishers: {
        zhihu: () => {
          controller.abort();
          if (state === 'waiting') throw new Error('发布已取消');
          return { success: true };
        },
      },
      record: (_job, id) => saved.push(id),
      emit: event => events.push(event),
    });
    assert.deepEqual(saved, state === 'filled' ? ['zhihu'] : []);
    assert.equal(results.length, saved.length);
    assert.equal(events.at(-1), 'cancelled');
    assert.equal(events.filter(e => e === 'cancelled').length, 1);
    assert.ok(!events.includes('done'));
    if (state === 'before') assert.deepEqual(events, ['cancelled']);
  }
});

test('browser failure stops repeated connects, preserves prior work and leaves unattempted targets out of history', async () => {
  const calls = [], saved = [], events = [];
  const results = await runJobs([job('甲'), job('乙')], {
    publishers: {
      zhihu: async () => { calls.push('zhihu'); return { success: true }; },
      juejin: async () => {
        calls.push('juejin');
        throw Object.assign(new Error('连接超时'), { code: 'BROWSER_CONNECTION', stage: 'attach' });
      },
    },
    record: (_, id) => saved.push(id),
    emit: (event, data) => { if (event === 'platform') events.push(data.status); },
  });
  assert.deepEqual(calls, ['zhihu', 'juejin']);
  assert.deepEqual(saved, calls);
  assert.deepEqual(events, ['running', 'done', 'running', 'error', 'skipped', 'skipped']);
  assert.deepEqual(results.map(r => r.skipped ?? false), [false, false, true, true]);
  assert.equal(results[1].message, '连接超时');
});
