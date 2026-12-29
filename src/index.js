// Node.js version check — keep in sync with package.json "engines" (^22.13.0 || >=24.0.0).
// Vite 8 and Electron 45 cannot run on older majors, so fail here with a clear message
// instead of letting an ESM/engine error surface later.
const [major, minor] = process.versions.node.split('.').map(Number);
if (!((major === 22 && minor >= 13) || major >= 24)) {
  console.error(`\n❌ md-publisher 需要 Node.js 22.13+ 或 24+（当前: ${process.version}）`);
  console.error('   请升级 Node.js: https://nodejs.org/\n');
  process.exit(1);
}

import { checkbox, input, confirm } from '@inquirer/prompts';
import { resolve, basename, extname } from 'path';
import { existsSync, statSync } from 'fs';
import chalk from 'chalk';
import { history } from './history.js';
import { runJobs } from './run-jobs.js';
import { checkManuscript } from './preflight.js';
import { usesBodyCover, parseArticle, scanArticleDir, loadProjectConfig } from './parser.js';
import { disconnectContext } from './browser-connection.js';
import { waitForEnter } from './browser.js';
import { PLATFORMS } from './config.js';

const shutdown = new AbortController();

async function main() {
  console.log(chalk.bold('\n📮 Markdown 批量发布工具\n'));

  if (process.argv[2] === '--history' || process.argv[2] === '--retry-failed') {
    const rows = history.list();
    if (process.argv[2] === '--history') {
      if (!rows.length) console.log('暂无历史记录');
      for (const row of rows) {
        const label = { filled: '已填入', review: '待确认', failed: '失败', cancelled: '已取消' }[row.status];
        console.log(new Date(row.at).toLocaleString(), row.title, PLATFORMS[row.platformId]?.name, label, row.message);
      }
      return;
    }
    const failed = rows.filter(row => row.retryable);
    if (!failed.length) return console.log('没有可重试的失败项');
    const ids = await checkbox({
      message: '选择重试项（重新读取原文件，沿用上次选项）',
      choices: failed.map(row => ({ name: row.title + ' · ' + PLATFORMS[row.platformId].name + ' · ' + row.filePath, value: row.id, checked: true })),
    });
    const hasDraft = failed.some(row => ids.includes(row.id) && row.draftRef);
    const warning = hasDraft ? '平台可能已有草稿，请先检查。重试将新建稿件，可能重复。' : '';
    if (!ids.length || !await confirm({ message: warning + '确认重试所选的 ' + ids.length + ' 项？', default: false })) return;
    return runCliJobs(history.retryJobs(ids, hasDraft));
  }

  // Step 1: Select markdown file(s) — supports single file, directory, or interactive
  const { articles, projectConfig } = await selectArticles();

  if (articles.length === 0) {
    console.log(chalk.yellow('未找到文章，退出。'));
    return;
  }

  console.log(chalk.green(`\n✓ 已加载 ${articles.length} 篇文章:`));
  for (const a of articles) {
    console.log(chalk.gray(`  - ${a.meta.title || basename(a.filePath, extname(a.filePath))}`));
  }
  if (projectConfig) {
    const parts = ['📋 项目配置'];
    if (projectConfig.platforms) parts.push(`平台: ${projectConfig.platforms.map(id => PLATFORMS[id]?.name || id).join(', ')}`);
    if (projectConfig.category) parts.push(`分类: ${projectConfig.category.join(', ')}`);
    if (projectConfig.tag) parts.push(`标签: ${projectConfig.tag.join(', ')}`);
    console.log(chalk.cyan(`   ${parts.join('  ·  ')}`));
  }

  // Step 2: Select platforms (project config overrides defaults)
  const defaultPlatforms = projectConfig?.platforms
    ? new Set(projectConfig.platforms)
    : new Set(['sspai', 'zhihu', 'wechat']);
  const selectedPlatforms = await checkbox({
    message: '选择发布平台:',
    choices: Object.entries(PLATFORMS).filter(([, p]) => !p.hidden).map(([key, p]) => ({
      name: p.name,
      value: key,
      checked: defaultPlatforms.has(key),
    })),
  });

  if (selectedPlatforms.length === 0) {
    console.log(chalk.yellow('未选择任何平台，退出。'));
    return;
  }

  // Step 3: Confirm
  const removeCoverImg = process.argv.includes('--remove-cover-img') && !process.argv.includes('--keep-cover-img');
  const bodyCoverCount = articles.filter(usesBodyCover).length;
  if (bodyCoverCount) {
    const action = removeCoverImg ? chalk.yellow('将从正文移除首图') : '正文保留首图';
    console.log(`${bodyCoverCount} 篇稿件用首图作封面，${action}。`);
  }
  for (const article of articles) {
    const report = await checkManuscript(article, removeCoverImg);
    for (const note of report.notes) console.log(chalk.yellow(`⚠ ${report.title} · ${note}`));
  }
  const jobs = articles.map(article => ({
    article, filePath: article.filePath, platformIds: selectedPlatforms,
    options: { category: projectConfig?.category, tag: projectConfig?.tag, removeCoverImg },
  }));
  try {
    for (const pair of history.duplicates(jobs)) console.log(chalk.yellow('⚠ 相同稿件已填写或可能已有草稿：' + pair));
  } catch (err) { console.error('⚠ 无法检查历史记录：' + err.message); }
  const platformNames = selectedPlatforms.map((k) => PLATFORMS[k].name).join(', ');
  const titleList = articles.map(a => a.meta.title || basename(a.filePath, extname(a.filePath))).join('、');
  const confirmed = await confirm({
    message: `将新建并填写「${titleList}」到: ${platformNames}，确认？`,
    default: true,
  });

  if (!confirmed) {
    console.log(chalk.yellow('已取消。'));
    return;
  }

  return runCliJobs(jobs);
}

async function runCliJobs(jobs) {
  const allResults = await runJobs(jobs, {
    signal: shutdown.signal,
    emit(event, data) {
      if (event === 'progress' && data.articleCount > 1) {
        console.log(chalk.bold(`\n━━━ 稿件 ${data.articleIndex + 1}/${data.articleCount}: ${data.title} ━━━`));
      } else if (event === 'platform' && data.status === 'error') {
        console.log(chalk.red('✗ ' + data.name + ' 填写失败：' + data.result.message));
      }
    },
  });
  if (shutdown.signal.aborted) return;

  // Step 5: Print summary
  // CJK-aware string padding: each character with code point ≥ 0x1100 occupies 2 columns
  const displayWidth = (s) => { let w = 0; for (const c of s) w += c.codePointAt(0) >= 0x1100 ? 2 : 1; return w; };
  const padCJK = (s, width) => s + ' '.repeat(Math.max(0, width - displayWidth(s)));

  console.log(chalk.bold('\n📊 发布结果:\n'));
  if (jobs.length > 1) {
    console.log('  文章          平台          状态       备注');
    console.log('  ' + '─'.repeat(64));
    for (const r of allResults) {
      const status = r.skipped ? chalk.gray('未执行') : !r.success ? chalk.red('✗ 失败') : r.needsReview ? chalk.yellow('⚠ 待确认') : chalk.green('✓ 已填入');
      const title = padCJK((r.articleTitle || '').slice(0, 10), 14);
      console.log(`  ${title}${padCJK(r.platform, 14)}${status}     ${r.message}`);
    }
  } else {
    console.log('  平台          状态       备注');
    console.log('  ' + '─'.repeat(50));
    for (const r of allResults) {
      const status = r.skipped ? chalk.gray('未执行') : !r.success ? chalk.red('✗ 失败') : r.needsReview ? chalk.yellow('⚠ 待确认') : chalk.green('✓ 已填入');
      console.log(`  ${padCJK(r.platform, 14)}${status}     ${r.message}`);
    }
  }

  if (allResults.some(r => r.skipped)) {
    await disconnectContext();
    return;
  }
  // Step 6: Keep browser open for review
  await waitForEnter('\n✅ 所有平台已处理完毕，请在浏览器中检查各标签页内容。\n   检查完毕后按 Enter 退出，浏览器将保持打开...');
  await disconnectContext();
}

/**
 * Select articles: handles directory, single file, or interactive selection.
 * Also loads .md-publisher.yml project config from the resolved directory.
 * @returns {{ articles: Array, projectConfig: object|null }}
 */
async function selectArticles() {
  const arg = process.argv[2];
  const result = (articles, dir) => ({
    articles,
    projectConfig: dir ? loadProjectConfig(dir) : null,
  });

  // CLI argument provided
  if (arg) {
    const absPath = resolve(arg);

    // Directory mode: scan for all article files
    if (existsSync(absPath) && statSync(absPath).isDirectory()) {
      const articles = scanArticleDir(absPath, { recursive: true });
      if (articles.length === 0) {
        console.log(chalk.yellow(`目录 ${absPath} 下没有找到文章文件`));
        return result([], null);
      }

      // Let user pick which articles to publish
      if (articles.length === 1) return result(articles, absPath);

      const selected = await checkbox({
        message: `找到 ${articles.length} 篇文章，选择要发布的:`,
        choices: articles.map((a, i) => ({
          name: `${a.meta.title || basename(a.filePath, extname(a.filePath))} (${basename(a.filePath)})`,
          value: i,
          checked: true,
        })),
      });

      return result(selected.map(i => articles[i]), absPath);
    }

    // Single file mode
    if (existsSync(absPath) && statSync(absPath).isFile()) {
      try {
        return result([parseArticle(absPath)], resolve(absPath, '..'));
      } catch (err) {
        console.log(chalk.red(`文件解析失败: ${err.message}`));
        return result([], null);
      }
    }

    console.log(chalk.red(`路径不存在: ${absPath}`));
    return result([], null);
  }

  // No argument: scan current directory recursively for all supported article types
  const cwd = process.cwd();
  const articles = scanArticleDir(cwd, { recursive: true });

  if (articles.length === 0) {
    const filePath = await input({ message: '请输入 Markdown 文件或目录路径:' });
    const abs = resolve(filePath);
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      const found = scanArticleDir(abs, { recursive: true });
      if (found.length > 1) {
        const selected = await checkbox({
          message: `找到 ${found.length} 篇文章，选择要发布的:`,
          choices: found.map((a, i) => ({
            name: `${a.meta.title || basename(a.filePath, extname(a.filePath))} (${basename(a.filePath)})`,
            value: i,
            checked: true,
          })),
        });
        return result(selected.map(i => found[i]), abs);
      }
      return result(found, abs);
    }
    try {
      return result([parseArticle(abs)], resolve(abs, '..'));
    } catch (err) {
      console.log(chalk.red(`文件解析失败: ${err.message}`));
      return result([], null);
    }
  }

  if (articles.length === 1) {
    return result(articles, cwd);
  }

  // Multiple files found — let user pick
  const selected = await checkbox({
    message: '选择要发布的文章:',
    choices: articles.map((a, i) => ({
      name: `${basename(a.filePath, extname(a.filePath))} - ${a.meta.title || '(无标题)'}`,
      value: i,
    })),
  });

  return result(selected.map(i => articles[i]), cwd);
}

// Leave unfinished drafts open on Ctrl+C or interruption.
let _shuttingDown = false;
function gracefulShutdown() {
  if (_shuttingDown) return;
  _shuttingDown = true;
  shutdown.abort();
  console.log(chalk.gray('\n   已取消，保留浏览器中的草稿。'));
  const forceExit = setTimeout(() => process.exit(0), 3000);
  disconnectContext().catch(() => {}).finally(() => { clearTimeout(forceExit); process.exit(0); });
}
process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
process.on('unhandledRejection', (reason) => {
  console.error(chalk.red(`\n未处理的异步错误: ${reason}`));
  gracefulShutdown();
});

main().catch((error) => {
  console.error(chalk.red(`\n错误: ${error.message}`));
  disconnectContext().catch(() => {}).finally(() => process.exit(1));
});
