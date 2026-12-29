import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parseArticleAsync } from './parser.js';
import { applyCover } from './gui-covers.js';
import { PLATFORMS } from './config.js';

const require = createRequire(import.meta.url);
const dataDir = process.env.MDPUB_DATA_DIR || fileURLToPath(new URL('../', import.meta.url));

// Hash the parsed manuscript before any platform-specific transformation.
// Never persist the body, image bytes, cookies or browser state.
export function fingerprint(article) {
  return createHash('sha256').update(JSON.stringify([article.meta, article.content])).digest('hex');
}

export function createHistory(dir = dataDir) {
  let db;
  function database() {
    if (db) return db;
    // Lazy opening keeps a read-only or damaged history from blocking startup.
    const { DatabaseSync } = require('node:sqlite');
    const connection = new DatabaseSync(resolve(dir, 'publish-history.sqlite'));
    try {
      connection.exec(`
        PRAGMA busy_timeout=2000;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS attempts (
          id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
          filePath TEXT NOT NULL, title TEXT NOT NULL, platformId TEXT NOT NULL,
          digest TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL,
          options TEXT, draftRef TEXT
        );
        CREATE INDEX IF NOT EXISTS by_pair ON attempts(filePath, platformId, id);
      `);
      if (!connection.prepare("SELECT 1 FROM pragma_table_info('attempts') WHERE name='draftRef'").get()) {
        connection.exec('ALTER TABLE attempts ADD COLUMN draftRef TEXT');
      }
      db = connection;
      return db;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  const latest = 'NOT EXISTS (SELECT 1 FROM attempts b WHERE b.filePath=a.filePath AND b.platformId=a.platformId AND b.id>a.id)';
  function list() {
    return database().prepare(`SELECT id, at, filePath, title, platformId, status, message, draftRef,
      (status='failed' AND ${latest}) AS retryable FROM attempts a ORDER BY id DESC`).all()
      .map(row => ({ ...row, retryable: Boolean(row.retryable && Object.hasOwn(PLATFORMS, row.platformId)) }));
  }

  function retryJobs(ids, confirmNewDraft = false) {
    if (!Array.isArray(ids) || !ids.length || !ids.every(Number.isSafeInteger)) throw new Error('请选择失败记录');
    const query = database().prepare(`SELECT * FROM attempts a WHERE id=? AND status='failed' AND ${latest}`);
    return [...new Set(ids)].map(id => {
      const row = query.get(id);
      if (!row || !Object.hasOwn(PLATFORMS, row.platformId)) throw new Error('记录已更新或不可重试，请刷新历史记录');
      if (row.draftRef && confirmNewDraft !== true) throw new Error('平台可能已有草稿，请先确认是否新建草稿');
      return {
        filePath: row.filePath, title: row.title, platformIds: [row.platformId],
        options: JSON.parse(row.options), retryId: id, previousDraftRef: row.draftRef,
      };
    });
  }

  async function loadRetry(job) {
    const article = await parseArticleAsync(job.filePath);
    if (job.options.coverOverride) await applyCover(article, resolve(dir, '.uploads'), job.options.coverOverride);
    return article;
  }

  function record(job, platformId, result) {
    const status = result.cancelled ? 'cancelled' : !result.success ? 'failed' : result.needsReview ? 'review' : 'filled';
    const { article, options } = job;
    // A failed retry (even a local read error) must not erase the warning for the next retry.
    const draftRef = result.draftRef || (status === 'failed' && job.previousDraftRef) || null;
    database().prepare(`INSERT INTO attempts(at,filePath,title,platformId,digest,status,message,options,draftRef)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(Date.now(), job.filePath, article?.meta.title || job.title, platformId,
      article ? fingerprint(article) : '', status, String(result.message || '').slice(0, 2000),
      status === 'failed' ? JSON.stringify(options) : null, draftRef);
  }

  function duplicates(jobs) {
    const query = database().prepare(`SELECT id FROM attempts WHERE filePath=? AND platformId=?
      AND digest=? AND (status IN ('filled','review') OR draftRef IS NOT NULL) ORDER BY id DESC LIMIT 1`);
    const matches = [];
    for (const { article, platformIds } of jobs) {
      const digest = fingerprint(article);
      for (const id of platformIds) {
        if (query.get(article.filePath, id, digest)) matches.push(article.meta.title + ' · ' + PLATFORMS[id].name);
      }
    }
    return matches;
  }

  return {
    list, record, retryJobs, loadRetry, duplicates,
    clear: () => database().exec('DELETE FROM attempts'),
    close() { db?.close(); db = null; },
  };
}

export const history = createHistory();

export function saveAttempt(job, platformId, result) {
  try {
    history.record(job, platformId, result);
  } catch (error) {
    console.error('⚠ 历史记录保存失败：' + error.message);
  }
}
