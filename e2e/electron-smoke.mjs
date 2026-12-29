// Electron smoke test — launches the Electron main process from the repo root,
// waits for the window, asserts the embedded API responds and the SPA rendered.
// Run explicitly via `npm run test:e2e` (not part of the fast unit suite).
import { createHistory } from '../src/history.js';
import { _electron as electron } from 'playwright';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const log = (...a) => console.log('[e2e]', ...a);

// Isolate the run: without a dedicated --user-data-dir the child inherits the
// developer's real userData, so this test would read/write the actual
// settings.json and .uploads and contend for the single-instance lock of a
// running md-publisher (which then exits without ever opening a window).
const tempRoot = realpathSync(tmpdir());
const profilePrefix = 'md-pub-e2e-';
const userDataDir = mkdtempSync(join(tempRoot, profilePrefix));
// Historical login evidence must not appear as current after a restart.
writeFileSync(join(userDataDir, 'settings.json'), JSON.stringify({
  articleDir: userDataDir,
  loginStatus: { sspai: { loggedIn: true, username: 'old-test-account' } },
}));
writeFileSync(join(userDataDir, 'tutorial.md'), '按下图配置 JDK\n\n![配置](jdk%20sample.png)\n\n第二步 ![结果](result.png)');
writeFileSync(join(userDataDir, 'custom.md'), '---\ncover: cover.png\n---\n![配置](jdk.png)');
writeFileSync(join(userDataDir, 'inline.md'), '行内 ![配置](jdk.png) 示例');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
writeFileSync(join(userDataDir, 'jdk.png'), png);
writeFileSync(join(userDataDir, 'jdk sample.png'), png);
writeFileSync(join(userDataDir, 'result.png'), png);
// Windows can reserve ranges of ports. Ask the OS for a free loopback port.
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', resolve);
});
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));

let app;
try {
  // An Electron-based terminal/IDE exports ELECTRON_RUN_AS_NODE=1, which makes
  // the launched electron binary behave as plain Node and refuse to start the
  // app ("Process failed to launch!"). Strip it so the test also runs from there.
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1' };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    args: [root, `--user-data-dir=${userDataDir}`],
    cwd: root,
    env,
  });
  let ok = false;
  try {
    const page = await app.firstWindow({ timeout: 60000 });
    await page.waitForURL(`http://127.0.0.1:${port}/**`, { timeout: 60000 });
    await page.waitForLoadState('domcontentloaded', { timeout: 30000 });
    // Same-origin API call from within the renderer
    const platforms = await page.evaluate(async () => {
      const r = await fetch('/api/platforms');
      return r.json();
    });
    log('platforms:', Array.isArray(platforms) ? platforms.map((p) => p.id).join(',') : platforms);
    if (!Array.isArray(platforms) || platforms.length === 0) throw new Error('platform list is empty');
    await page.getByRole('button', { name: '检测登录' }).waitFor();
    await page.getByText('未检测', { exact: true }).first().waitFor();
    if (await page.getByText('old-test-account', { exact: true }).count()) {
      throw new Error('historical login state shown as current');
    }
    const remove = page.getByRole('switch', { name: '正文去除首图' });
    await page.getByText('1 篇稿件用首图作封面，正文保留首图', { exact: true }).waitFor();
    if (await remove.isChecked()) throw new Error('first image removal enabled by default');
    await page.setViewportSize({ width: 900, height: 540 });
    const start = page.getByRole('button', { name: '开始填写' });
    const bounds = await start.boundingBox();
    if (!bounds || bounds.y + bounds.height > 540 || bounds.x + bounds.width > 900) {
      throw new Error('start button outside the minimum desktop viewport');
    }
    await page.getByRole('button', { name: '全不选' }).click();
    if (await start.isEnabled()) throw new Error('start enabled without manuscripts');
    await page.getByText('请选择稿件', { exact: true }).waitFor();
    await page.getByRole('button', { name: '全选', exact: true }).click();
    await page.getByText('已选 3 / 3', { exact: true }).waitFor();
    await page.setViewportSize({ width: 1180, height: 780 });
    const check = page.getByRole('button', { name: '发布前检查' });
    await check.click();
    await page.getByText('共 3 篇稿件，2 篇需要留意').waitFor({ timeout: 8000 });
    await page.getByText('封面不存在、为空或不可读：cover.png').waitFor({ timeout: 8000 });
    await page.getByText('返回稿件').click();
    await remove.click();
    await page.reload();
    await page.getByText('1 篇稿件用首图作封面，将从正文移除首图', { exact: true }).waitFor();
    if (!(await remove.isChecked())) throw new Error('first image preference lost');
    log('cover source, default and saved removal preference: PASS');
    const cover = page.getByRole('button', { name: '管理封面 tutorial' });
    await cover.press('Enter', { timeout: 6000 });
    await page.locator('.cover-preview img').waitFor({ timeout: 6000 });
    await page.waitForFunction(() => globalThis.document.querySelector('.cover-preview img')?.naturalWidth > 0);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => globalThis.document.activeElement?.matches('.cover-picker'));
    await cover.press('Enter');
    await page.locator('.cover-preview img').waitFor({ timeout: 6000 });
    const picker = page.locator('.ant-modal input[type=file]');
    await picker.setInputFiles(join(root, 'build', 'icon.png'));
    await page.getByText('手动封面 · icon.png').waitFor({ timeout: 6000 });
    await page.getByText('恢复原封面').click();
    await page.getByText('正文首图 · jdk%20sample.png').waitFor();
    await page.getByText('从正文选择').click();
    await page.getByRole('button', { name: '选择第 2 张图片 结果' }).click({ timeout: 8000 });
    await page.getByText('正文选图 · result.png').waitFor({ timeout: 8000 });
    await page.getByRole('button', { name: /完 *成/ }).click();

    // Use a separate manuscript to check URL selection and batch isolation.
    const imageUrl = 'https://images.example.test/cover.png?x=1&y=2';
    await page.route('https://images.example.test/**', route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.getByRole('button', { name: '管理封面 inline' }).click();
    await page.getByText('输入图片链接').click();
    const link = page.getByRole('textbox', { name: '图片链接' });
    await link.fill('file:///private.png');
    await page.getByText('预览链接').click();
    await page.getByText('请输入不含用户名和密码的 HTTP 或 HTTPS 图片链接。').waitFor({ timeout: 6000 });
    await page.route('https://images.example.test/missing.png', route => route.fulfill({ status: 404 }));
    await link.fill('https://images.example.test/missing.png');
    await page.getByText('预览链接').click();
    await page.getByText('无法加载图片，请检查链接或改用本地图片。').waitFor({ timeout: 6000 });
    await link.fill(imageUrl);
    await page.getByText('预览链接').click();
    await page.getByText('用作封面').click({ timeout: 8000 });
    await page.getByText('图片链接 · ' + imageUrl).waitFor({ timeout: 6000 });
    await page.getByRole('button', {name:/完 *成/}).click();
    await check.click();
    await page.getByText('共 3 篇稿件，1 篇需要留意').waitFor({ timeout: 8000 });
    await page.getByText('本地图片 1 张 · 网络图片 1 张').waitFor({ timeout: 8000 });
    await page.getByText('返回稿件').click();
    log('preflight with initial and saved preferences plus cover overrides: PASS');
    // Capture the exact per-article override without opening a real editor.
    await page.route('**/api/publish', route => route.fulfill({ json: { status: 'started' } }));
    const request = page.waitForRequest('**/api/publish', { timeout: 10000 });
    await page.locator('.dispatch-btn').click();
    const body = (await request).postDataJSON();

    const tutorial = join(userDataDir, 'tutorial.md');
    if (body.filePaths.length !== 3 || Object.keys(body.coverOverrides).length !== 2
      || body.coverOverrides[join(userDataDir, 'inline.md')] !== imageUrl || !body.coverOverrides[tutorial]) {
      throw new Error('cover replacement changed selection or targeted the wrong article');
    }
    log('local preview, body and link selection, reset and per-article publish payload: PASS');
    await page.reload();
    await page.getByText('1 篇稿件用首图作封面，将从正文移除首图', { exact: true }).waitFor();
    await page.route('**/api/publish',route=>route.fulfill({json:{status:'duplicates',duplicates:['测试稿件 · 知乎']}}));
    await page.locator('.dispatch-btn').click();
    await page.getByText('测试稿件 · 知乎').waitFor({timeout:6000});
    await page.getByText('返回检查').click();
    await page.locator('.dispatch-btn:enabled').waitFor({timeout:6000});
    log('duplicate confirmation cancel: PASS');
    // Open-platform is intercepted: keyboard activation must not also toggle
    // its enclosing platform card, and must never contact a real platform.
    let opens = 0;
    await page.route('**/api/open-platform', async route => {
      opens += 1;
      await route.fulfill({ json: { success: true } });
    });
    const card = page.locator('.dest').filter({ has: page.getByRole('button', { name: '打开 少数派' }) });
    const selected = await card.getAttribute('aria-checked');
    const open = page.getByRole('button', { name: '打开 少数派' });
    await open.focus();
    await open.press('Enter');
    await page.getByText('已在自动化浏览器中打开「少数派」', { exact: false }).waitFor();
    if (opens !== 1 || await card.getAttribute('aria-checked') !== selected) {
      throw new Error('opening a platform changed its selection');
    }
    await page.getByRole('tab', { name: '历史记录' }).click();
    await page.getByText('暂无填写记录').waitFor({ timeout: 6000 });
    // The missing file exercises a real retry without opening a platform.
    const history = createHistory(userDataDir);
    history.record({ filePath: join(userDataDir, 'missing.md'), title: '缺失稿件', options: {} },
      'juejin', { success: false, message: '上次未完成', draftRef: 'unknown' });
    history.record({filePath:tutorial,title:'一次配置好 JDK 和项目环境', options:{}},'zhihu',{success:true,message:'已填入'});
    history.record({filePath:tutorial,title:'一次配置好 JDK 和项目环境', options:{}},'wechat',{success:true,needsReview:true,message:'待裁剪'});
    history.close();
    await page.getByRole('button', { name: /刷 *新/ }).click();
    await page.getByText('缺失稿件', { exact: true }).waitFor({ timeout: 6000 });
    await page.getByRole('textbox', { name: '搜索历史稿件' }).fill('缺失');
    await page.getByText('共 1 条',{exact:false}).waitFor({timeout:5000});
    await page.getByRole('button', { name: /重试筛选内失败项/ }).click();
    await page.getByText(/请先检查平台草稿箱/).waitFor({ timeout: 5000 });
    await page.getByText('新建草稿并重试').click();
    await page.getByText('共 2 条', { exact: false }).waitFor({ timeout: 6000 });
    await page.getByText('清空记录').click();
    await page.getByText('清空全部', { exact: true }).click();
    await page.getByText('暂无填写记录').waitFor({ timeout: 6000 });
    log('history empty state, persisted failure, retry and clear: PASS');
    await page.getByRole('tab', { name: '设 置' }).click();
    await page.getByRole('tabpanel').waitFor();
    log('isolated login state, keyboard activation, settings navigation: PASS');

    // Replay the same event stream on reload without opening live editors.
    const snapshot = {
      taskId: 'reload-test', state: 'running',
      progress: { articleIndex: 1, articleCount: 2, title: '第二篇' },
      targets: [
        { articleIndex: 0, articleTitle: '第一篇', platform: 'zhihu', name: '知乎', status: 'review', at: Date.now(),
          result: { articleTitle: '第一篇', platform: '知乎', message: '请检查封面', success: true, needsReview: true } },
        { articleIndex: 1, articleTitle: '第二篇', platform: 'zhihu', name: '知乎', status: 'running', at: Date.now() },
      ],
    };
    await page.route('**/api/events', route => route.fulfill({
      contentType: 'text/event-stream',
      body: 'event: connected\ndata: {}\n\nevent: snapshot\ndata: ' + JSON.stringify(snapshot) + '\n\n',
    }));
    await page.route('**/api/cancel-publish', route => route.fulfill({ json: { ok: true } }));
    await page.reload();
    await page.getByText('正在填写（2/2）第二篇').waitFor({ timeout: 8000 });
    await page.locator('.editor-results').getByText('待确认 · 知乎 · 第一篇').waitFor();
    const cancel = page.waitForRequest('**/api/cancel-publish', { timeout: 6000 });
    await page.locator('.progress button').click();
    if ((await cancel).postDataJSON().taskId !== snapshot.taskId) throw new Error('cancel missing current task id');
    snapshot.state = 'cancelling';
    await page.reload();
    await page.getByText(/正在取消填写/).waitFor({ timeout: 6000 });
    if (await page.locator('.progress button').isEnabled()) throw new Error('duplicate cancellation enabled');
    snapshot.state = 'cancelled';
    snapshot.targets.pop();
    await page.reload();
    await page.getByText('已取消，保留填写结果 · 1 处').waitFor({ timeout: 6000 });
    if (await page.locator('.editor-results strong').count() !== 1) throw new Error('duplicate result on reconnect');
    log('task snapshots across reload, cancellation and retained results: PASS');
    snapshot.state = 'done';
    snapshot.targets.push({
      articleIndex: 1, articleTitle: '第二篇', platform: 'juejin', name: '掘金', status: 'skipped', at: Date.now(),
      result: { articleTitle: '第二篇', platform: '掘金', message: '浏览器连接异常，本次未执行', success: false, skipped: true },
    });
    await page.reload();
    await page.locator('.editor-results').getByText('未执行 · 掘金 · 第二篇').waitFor({ timeout: 6000 });
    log('skipped target survives reload: PASS');

    // The handshake endpoint must stay closed to anyone without the token the
    // main process generated — otherwise a foreign process on the port could be
    // mistaken for our own server.
    const handshake = await page.evaluate(async () => {
      const r = await fetch('/api/handshake');
      return r.status;
    });
    log('handshake without token:', handshake, '(expect 404)');
    ok = handshake === 404;
  } catch (err) {
    ok = false;
    log('ERROR:', err.message);
  } finally {
    await app.close();
  }
  console.log(ok ? '\nE2E RESULT: PASS' : '\nE2E RESULT: FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  try {
    const profile = realpathSync(userDataDir);
    if (dirname(profile) === tempRoot && basename(profile).startsWith(profilePrefix)) {
      rmSync(profile, { recursive: true, force: true });
    }
  } catch { /* best effort */ }
}
