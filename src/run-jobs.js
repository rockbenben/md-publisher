// @ts-check
import { draftRef } from './platforms/draft.js';
import { PLATFORMS } from './config.js';
import { history, saveAttempt } from './history.js';
import * as platformPublishers from './platforms/index.js';

/**
 * @param {import('./publish.js').PublishJob[]} jobs
 * @param {{signal?: AbortSignal, emit?: import('./publish.js').PublishEmitter,
 *   publishers?: typeof platformPublishers, record?: typeof saveAttempt}} [options]
 * @returns {Promise<import('./publish.js').EditorResult[]>}
 */
export async function runJobs(jobs, {
  signal, emit = () => {}, publishers = platformPublishers, record = saveAttempt,
} = {}) {
  const results = [];
  let blocked = false;
  const loginFailed = new Set();
  for (const [articleIndex, job] of jobs.entries()) {
    if (signal?.aborted) break;
    let loadError;
    if (!blocked && !job.article) {
      try {
        job.article = await history.loadRetry(job);
      } catch (error) {
        loadError = '无法重试，请检查原文件和手动封面：' + (error instanceof Error ? error.message : String(error));
      }
      if (signal?.aborted) break;
    }
    const articleTitle = job.article?.meta.title || job.title || job.filePath;
    emit('progress', { articleIndex, articleCount: jobs.length, title: articleTitle });

    for (const platform of job.platformIds) {
      if (signal?.aborted) break;
      const name = PLATFORMS[platform].name;
      const target = { articleIndex, articleTitle, platform, name };
      /** @type {import('./publish.js').PlatformResult & {skipped?: boolean}} */
      let result;
      if (blocked) {
        result = { success: false, skipped: true, platform: name, message: '浏览器连接异常，本次未执行' };
      } else if (loadError || loginFailed.has(platform)) {
        result = { success: false, platform: name, message: loadError || '登录未完成，本次已跳过' };
      } else {
        emit('platform', { ...target, status: 'running' });
        /** @type {import('playwright').Page | undefined} */
        let draft;
        try {
          result = await publishers[platform](job.article, {
            ...job.options, signal, onDraft: (/** @type {import('playwright').Page} */ page) => { draft = page; },
          });
        } catch (error) {
          if (signal?.aborted) {
            // Preserve provenance for duplicate detection without calling cancellation a failure.
            if (draft) record(job, platform, {
              cancelled: true, platform: name, draftRef: draftRef(platform, draft.url()),
              message: '已取消填写，请检查平台是否保留了部分草稿',
            });
            break;
          }
          const code = error instanceof Error && 'code' in error ? error.code : undefined;
          if (code === 'BROWSER_CONNECTION') blocked = true;
          if (code === 'LOGIN_REQUIRED') {
            loginFailed.add(platform);
            console.log(`⚠ ${name} 登录未完成，本次运行将跳过该平台剩余稿件`);
          }
          // Playwright errors can include a navigation URL with account tokens.
          const message = String(error instanceof Error ? error.message : error).replace(/(https?:\/\/[^?\s]+)\?[^\s]+/gi, '$1');
          result = { success: false, platform: name, message };
        }
        if (draft) result.draftRef = draftRef(platform, draft.url());
      }
      if (!result.skipped) record(job, platform, result);
      const completed = { ...result, articleTitle };
      results.push(completed);
      const status = result.skipped ? 'skipped' : !result.success ? 'error' : result.needsReview ? 'review' : 'done';
      emit('platform', { ...target, status, result: completed });
    }
  }
  if (signal?.aborted) emit('cancelled', {});
  else emit('done', { results });
  return results;
}
