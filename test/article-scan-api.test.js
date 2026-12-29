import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';
import http from 'node:http';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test('article API reports relative paths and skipped files for scan and upload', { timeout: 30000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mdpub-api-data-'));
  const articleDir = mkdtempSync(join(tmpdir(), 'mdpub-api-articles-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let child;

  try {
    writeFileSync(join(articleDir, 'good.md'), '---\ntitle: Good\n---\nbody');
    mkdirSync(join(articleDir, 'sub'));
    writeFileSync(join(articleDir, 'sub', 'deep.md'), '---\ntitle: Deep\n---\nbody');
    writeFileSync(join(articleDir, 'sub', 'bad.md'), '---\ntitle: [bad\n---\nbody');
    mkdirSync(join(articleDir, 'sub-a'));
    mkdirSync(join(articleDir, 'sub-b'));
    writeFileSync(join(articleDir, 'sub-a', 'same.md'), '---\ntitle: Same A\n---\nbody');
    writeFileSync(join(articleDir, 'sub-b', 'same.md'), '---\ntitle: Same B\n---\nbody');

    // Simulate a diagonal failure matrix: retrying the Cartesian product
    // would open two extra editors. No test is allowed to contact platforms.
    const publishers = `
      const seen = new Set();
      async function publish(platform, article, options) {
        if (article.meta.title === 'Offline') {
          throw Object.assign(new Error('连接超时'), { code: 'BROWSER_CONNECTION', stage: 'attach' });
        }
        if (article.meta.title === 'Hold' && platform === 'zhihu') {
          options.onDraft({ url: () => 'https://zhuanlan.zhihu.com/p/91234/edit' });
          await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
          await new Promise(resolve => setTimeout(resolve, 250));
          options.signal.throwIfAborted();
        }
        if (article.meta.title.startsWith('Batch')) {
          if (platform === 'zhihu') throw Object.assign(new Error('登录超时'), { code: 'LOGIN_REQUIRED' });
          return { platform, success: true, needsReview: true, message: '请检查正文' };
        }
        const key = platform + article.meta.title;
        const success = seen.has(key) || !['juejinGood', 'zhihuDeep'].includes(key);
        seen.add(key);
        return { platform, success, message: success ? 'filled' : 'failed' };
      }
      export const juejin = article => publish('juejin', article);
      export const zhihu = (article, options) => publish('zhihu', article, options);
    `;
    const prompts = `
      export const checkbox = ({ choices }) => typeof choices[0].value === 'number'
        ? choices.sort((a,b) => a.name.localeCompare(b.name)).map(c => c.value)
        : ['zhihu', 'juejin'];
      export const input = () => '';
      export const confirm = () => true;
    `;
    const hook = `
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === '@inquirer/prompts') {
          return { shortCircuit: true, url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(prompts))} };
        }
        return specifier === './platforms/index.js'
          ? { shortCircuit: true, url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(publishers))} }
          : next(specifier, context);
      } });
    `;
    child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook), 'src/gui.js'], {
      cwd: root,
      env: { ...process.env, MDPUB_DATA_DIR: dataDir, PORT: String(port), NO_OPEN: '1' },
      stdio: 'ignore',
      windowsHide: true,
    });

    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(`${base}/api/settings`);
        if (res.ok) { ready = true; break; }
      } catch { /* starting */ }
      await delay(100);
    }
    assert.ok(ready, 'GUI server should start');

    const sessionRes = await fetch(`${base}/api/session`);
    assert.equal(sessionRes.status, 200);
    const { token } = await sessionRes.json();
    const headers = { 'Content-Type': 'application/json', 'X-MDPUB-Session': token };
    for (const denied of [
      { 'Origin': 'http://localhost:31415' },
      { 'Origin': 'http://127.0.0.1:31415', 'X-MDPUB-Session': token },
      { 'Sec-Fetch-Site': 'same-site', 'X-MDPUB-Session': token },
      {},
    ]) {
      const response = await fetch(`${base}/api/settings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...denied },
        body: JSON.stringify({ articleDir: 'must-not-save' }),
      });
      assert.equal(response.status, 403, Object.keys(denied).join(', '));
    }
    // Node fetch normalizes Host, so use raw HTTP to exercise DNS-rebinding checks.
    const foreignStatus = await new Promise((resolve, reject) => {
      const request = http.request(`${base}/api/settings`, {
        method: 'POST', headers: { Host: `foreign.example:${port}`, 'X-MDPUB-Session': token },
      }, response => { response.resume(); resolve(response.statusCode); });
      request.on('error', reject);
      request.end();
    });
    assert.equal(foreignStatus, 403);
    const unchanged = await fetch(`${base}/api/settings`).then(r => r.json());
    assert.equal(unchanged.articleDir, '');
    const tokenCrossOrigin = await fetch(`${base}/api/session`, { headers: { Origin: 'http://localhost:31415' } });
    assert.equal(tokenCrossOrigin.status, 403);
    const valid = await fetch(`${base}/api/settings`, {
      method: 'POST', headers: { ...headers, Origin: base },
      body: JSON.stringify({ articleDir }),
    });
    assert.equal(valid.status, 200);
    const scanRes = await fetch(`${base}/api/articles?dir=${encodeURIComponent(articleDir)}`);
    assert.equal(scanRes.status, 200);
    const scan = await scanRes.json();
    assert.equal(scan.error, undefined);
    assert.deepEqual(
      scan.articles.map((a) => a.relativePath).sort(),
      ['good.md', 'sub-a/same.md', 'sub-b/same.md', 'sub/deep.md'],
    );
    assert.equal(scan.skipped.length, 1);
    assert.equal(scan.skipped[0].fileName, 'bad.md');
    assert.equal(scan.skipped[0].relativePath, 'sub/bad.md');
    assert.ok(scan.skipped[0].reason);
    assert.ok(!scan.skipped[0].reason.includes('\n'), 'scan reason is one line');

    const uploadRes = await fetch(`${base}/api/articles/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        files: [
          { name: 'upload-good.md', content: '---\ntitle: Uploaded\n---\nbody' },
          { name: 'upload-bad.md', content: '---\ntitle: [bad\n---\nbody' },
        ],
      }),
    });
    assert.equal(uploadRes.status, 200);
    const upload = await uploadRes.json();
    assert.equal(upload.articles.length, 1);
    assert.equal(upload.articles[0].title, 'Uploaded');
    assert.equal(upload.skipped.length, 1);
    assert.equal(upload.skipped[0].fileName, 'upload-bad.md');
    assert.ok(!upload.skipped[0].reason.includes('\n'), 'upload reason is one line');

    const post = (path, payload) => fetch(base + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(payload) });
    const history = () => fetch(base + '/api/history').then(r => r.json());
    const selection = {
      filePaths: [join(articleDir, 'good.md'), join(articleDir, 'sub', 'deep.md')],
      platforms: ['zhihu', 'juejin'],
    };
    assert.equal((await post('publish', selection)).status, 200);
    const rows = await history();
    assert.equal(rows.length, 4);
    const ids = rows.filter(row => row.retryable).map(row => row.id);
    assert.equal(ids.length, 2);
    assert.equal((await post('history/retry', { ids })).status, 200);
    // The queue acknowledges the request before reading retry files.
    let after = await history();
    for (let i = 0; i < 50 && after.length < 6; i++) {
      await delay(50);
      after = await history();
    }
    assert.equal(after.length, 6);
    assert.deepEqual(after.slice(0, 2).map(r => r.title + '/' + r.platformId).sort(), ['Deep/zhihu', 'Good/juejin']);
    assert.ok(after.every(r => !r.retryable));
    assert.equal((await post('history/retry', { ids })).status, 400);
    const duplicate = await (await post('publish', selection)).json();
    assert.equal(duplicate.duplicates.length, 4);
    assert.equal((await history()).length, 6);
    assert.equal((await fetch(base + '/api/history/clear', { method: 'POST' })).status, 403);
    assert.equal((await post('history/clear', {})).status, 200);
    assert.deepEqual(await history(), []);

    // Drop the SSE connection entirely between reads. No subscriber should be
    // needed to accumulate progress, nor should reconnection run any work.
    async function snapshot() {
      const response = await fetch(base + '/api/events');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      try {
        let text = '';
        while (!text.includes('event: login-check')) text += (await reader.read()).value;
        const data = text.split('\n\n').find(part => part.startsWith('event: snapshot'));
        return data ? JSON.parse(data.split('data: ')[1]) : null;
      } finally {
        await reader.cancel();
      }
    }
    assert.equal(await snapshot(), null);
    const hold = join(articleDir, 'hold.md');
    writeFileSync(hold, '# Hold\n\n正文');
    const live = await (await post('publish', { filePaths: [...selection.filePaths, hold], platforms: selection.platforms })).json();
    const running = await snapshot();
    assert.equal(running.state, 'running');
    assert.equal(running.taskId, live.taskId);
    assert.equal(running.progress.articleIndex, 2);
    assert.equal(running.progress.title, 'Hold');
    assert.deepEqual(running.targets.map(t => [t.articleIndex, t.platform, t.status]), [
      [0, 'zhihu', 'done'], [0, 'juejin', 'done'], [1, 'zhihu', 'done'], [1, 'juejin', 'done'], [2, 'zhihu', 'running'],
    ]);
    assert.deepEqual(await snapshot(), running);
    assert.equal((await post('cancel-publish', {})).status, 409);
    assert.equal((await post('cancel-publish', { taskId: 'old' })).status, 409);
    assert.equal((await post('cancel-publish', { taskId: live.taskId })).status, 200);
    assert.equal((await snapshot()).state, 'cancelling');
    await delay(350);
    const stopped = await snapshot();
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.targets.length, 4);
    assert.equal(stopped.targets[2].result.articleTitle, 'Deep');
    const stoppedHistory = await history();
    assert.equal(stoppedHistory.length, 5);
    assert.equal(stoppedHistory[0].status, 'cancelled');
    assert.equal(stoppedHistory[0].draftRef, '91234');
    assert.equal(stoppedHistory[0].retryable, false);
    assert.equal((await post('history/clear', {})).status, 200);

    // Exercise both entry points against the same browser-free adapters.
    const batch = join(articleDir, 'batch');
    mkdirSync(batch);
    const filePaths = ['Batch1', 'Batch2'].map(title => {
      const file = join(batch, title + '.md');
      writeFileSync(file, '# ' + title + '\n\n正文');
      return file;
    });
    const project = rows => rows.map(({ title, platformId, status, message }) => [title, platformId, status, message]).reverse();
    assert.equal((await post('publish', { filePaths, platforms: selection.platforms })).status, 200);
    const finished = await snapshot();
    assert.equal(finished.state, 'done');
    assert.notEqual(finished.taskId, live.taskId);
    assert.equal(finished.targets.length, 4);
    const guiRows = project(await history());
    assert.deepEqual(guiRows, [
      ['Batch1', 'zhihu', 'failed', '登录超时'], ['Batch1', 'juejin', 'review', '请检查正文'],
      ['Batch2', 'zhihu', 'failed', '登录未完成，本次已跳过'], ['Batch2', 'juejin', 'review', '请检查正文'],
    ]);
    assert.equal((await post('history/clear', {})).status, 200);
    const cli = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook), 'src/index.js', batch], {
      cwd: root, env: { ...process.env, MDPUB_DATA_DIR: dataDir }, input: '\n', encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(project(await history()), guiRows);
    assert.match(cli.stdout, /待确认/);
    const offline = join(articleDir, 'offline.md');
    writeFileSync(offline, '# Offline\n\n正文');
    assert.equal((await post('publish', { filePaths: [offline], platforms: selection.platforms })).status, 200);
    const interrupted = await snapshot();
    assert.deepEqual(interrupted.targets.map(t => t.status), ['error', 'skipped']);
    assert.equal(interrupted.targets[1].result.skipped, true);
    assert.equal((await history()).filter(row => row.title === 'Offline').length, 1);
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), delay(5000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(articleDir, { recursive: true, force: true });
  }
});
