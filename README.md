# MD Publisher

<em>Markdown 一稿多发：批量填写六个平台的草稿，核对后手动发布。</em>

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE) [![365 开源计划 #044](https://img.shields.io/badge/365%20%E5%BC%80%E6%BA%90%E8%AE%A1%E5%88%92-%23044-1f6feb)](https://github.com/rockbenben/365opensource)

[**下载桌面应用**](https://github.com/rockbenben/md-publisher/releases/latest) · [使用说明](usage.md) · [CLI / 源码运行](#从源码运行)

Windows、macOS、Linux 桌面应用无需安装 Node.js，但需已有 Chromium 浏览器和目标平台账号。X 需具备长文（Articles）权限。

自动打开少数派、知乎、微信公众号、什么值得买、掘金、X 的编辑器，填标题、正文和封面。它不会代替你点击最终发布按钮，但稿件及图片会进入目标平台的编辑器或草稿；公众号转换步骤会打开 md.doocs.org。请在填写前确认内容适合发往所选网站。

![MD Publisher 桌面应用：稿件、平台勾选与登录检测](docs/images/hero.png)

## 快速开始

1. 从 [Releases](https://github.com/rockbenben/md-publisher/releases/latest) 下载对应系统和架构的成品：Windows 安装 EXE、macOS DMG（Intel / Apple Silicon）、Linux AppImage / DEB / RPM（x64 / ARM64）。
2. 在电脑上保存示例文件 `hello.md`（不能命名为 `README.md`），通过稿件区选择该文件或其目录。

   ```markdown
   # 我的第一篇文章

   这是一篇测试稿件。
   ```

3. 勾选这篇稿件和一个平台，点击「检测登录」。如果尚未登录，请在工具打开的浏览器中手动登录，该登录态在本机保存、可下次复用；状态「待确认」不等于未登录。
4. 点击「开始填写」，看到编辑器中的标题和测试正文即完成第一次试用。你可检查、修改、保留草稿或关闭页面；不想上线时不用点击「发布」。

## 支持范围

- **操作系统：** Windows / macOS / Linux。
- **浏览器：** 系统已安装的 Chrome / Edge / Brave / Vivaldi / 360 / QQ 等 Chromium 内核浏览器（Windows 自带 Edge）。
- **文章格式：** `.md` `.markdown` `.mdown` `.mkd` `.mkdn` `.mdwn` `.mdx` `.txt`。

扫描目录时会自动跳过 `README.md`、`CHANGELOG.md`、`LICENSE.md` / `LICENSE.txt`，以及 `node_modules/`、隐藏目录和 `user-data/`。

### 各平台自动做到哪一步

所有平台都支持自动填写标题和正文、设置封面。各有不同：

- **少数派（`sspai`）：** 粘贴 Markdown 并触发格式转换。
- **知乎（`zhihu`）：** 粘贴 Markdown 并自动解析。
- **微信公众号（`wechat`）：** Markdown 转富文本、填写摘要、上传封面。
- **什么值得买（`smzdm`）：** Markdown 转 HTML 后粘贴、上传长图封面。
- **掘金（`juejin`）：** 粘贴 Markdown 原文、匹配分类与标签。
- **X（`x`）：** 粘贴富文本、上传正文图片及插入代码块。

工具填完会保持页面打开，由你检查内容并手动点击该平台的「发布」。需要更多平台请到 [Issues](https://github.com/rockbenben/md-publisher/issues) 提。

## 能做什么

- **多篇 × 多平台** —— 一次勾选多篇文章和多个平台，批量自动填充
- **内容按平台适配** —— 原文粘贴、转富文本还是转 HTML，由各平台的编辑器决定
- **提示语法转换** —— GitHub 风格的 `> [!NOTE]` 等提示框自动转成 emoji 标签
- **历史记录与失败重试** —— 按稿件和平台查看填写时间、结果及失败原因，支持筛选后批量重试。再次填写内容未变的稿件时会提示确认。
- **填写可取消** —— GUI 可中断批次；已创建或填写的草稿不会自动撤销

应用常驻系统托盘，关窗口只是最小化；从托盘菜单可显示主界面、重新加载界面、重启服务、关闭自动化浏览器、打开日志文件、检查更新或退出。

退出应用或 CLI 会保留自动化浏览器和打开的稿件。需要关闭时，请先保存草稿，再使用「关闭浏览器」。

如果已有标签页长时间无响应，重新连接可能超时。此时本批次会停止继续连接，后续目标显示「未执行」，不写入失败历史。等浏览器恢复后，先检查已打开的编辑器和草稿箱，再选择需要补填的稿件和平台。

## 文章格式

在 Markdown 文件开头用 YAML frontmatter 声明元数据。全部字段都是可选的：

| 字段 | 说明 |
| --- | --- |
| `title` | 文章标题。省略时取正文第一个一级标题（`# 标题`），都没有则用文件名 |
| `description` | 文章摘要，公众号会自动填入摘要栏 |
| `date` | 发布日期 |
| `cover` | 封面图，支持网络 URL 或相对文章文件的本地路径 |
| `category` | 分类，字符串或数组 |
| `tag` | 标签，字符串或数组 |

```markdown
---
title: 我的文章标题
description: 文章摘要（可选）
date: 2026-06-18
cover: https://example.com/cover.png
category:
  - 技术
tag:
  - Markdown
---

正文从这里开始。

> [!NOTE]
> GitHub 风格的提示语法会自动转换为 emoji 标签。

![题图](./images/hero.png)
```

**预览和换图**　点击稿件右侧的缩略图或「添加封面」，可从正文图片中挑选、从电脑上传，或粘贴图片直链并预览。点击「恢复原封面」即可撤销。手动封面优先于 `cover` 和正文首图，仅当前页面有效，不修改原文件。

**封面从哪来：** frontmatter 的 `cover` 优先（6 个平台都支持，包括 X），否则自动取正文第一张**独立成行**的图片——`![alt](src)` 独占一行，行内图片不算封面，代码块内的图片语法会跳过（webp / gif 会转成 JPEG，超过 5MB 会压缩）。

**正文默认保留首图。** 写教程时，第一张步骤截图可以同时用作封面，正文里也能看到。想单独指定封面，在文件开头的 frontmatter 中写入 `cover: ./images/cover.png`。如果首图只是题图，想避免重复显示，可开启「正文去除首图」或在命令行路径后加 `--remove-cover-img`。已指定 `cover` 的稿件始终保留正文图片。

代码块里的图片、标题和提示语法都会被识别逻辑跳过，文档中的语法示例原样保留。

## 项目配置

在文章目录下放一个 `.md-publisher.yml`（或 `.md-publisher.yaml`），统一预设发布参数：

```yaml
platforms:
  - sspai
  - zhihu
  - juejin
category:
  - 技术
tag:
  - Markdown
```

CLI 和 GUI 都会自动读取并预选其中的平台。掘金会按名称匹配 `category` 和 `tag`，稿件中的设置分别优先于项目默认值。字段详见[使用说明 — 项目配置](usage.md#项目配置)。

## 从源码运行

需要 Node.js（`^22.13.0 || >=24.0.0`，下限取自 ESLint 与 Vite 的要求，见 `package.json` 的 `engines`）与一个 Chromium 内核浏览器。打包后的桌面应用自带运行时，使用者无需安装 Node。

```bash
git clone https://github.com/rockbenben/md-publisher.git
cd md-publisher
npm install
npm start          # CLI：交互式选择文章与平台
npm run gui        # GUI：浏览器打开 http://127.0.0.1:9870
```

GUI 前端构建产物已随仓库提供，无需额外构建即可 `npm run gui`。从源码打包桌面应用见 [CONTRIBUTING.md](CONTRIBUTING.md)。

<details>
<summary>环境变量</summary>

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `PORT` | GUI 服务端口 | `9870` |
| `HOST` | 监听地址 | `127.0.0.1`（仅本机） |
| `NO_OPEN` | 设为 `1` 跳过自动打开浏览器 | — |
| `MDPUB_DATA_DIR` | 设置、上传暂存（`.uploads/`）、登录态与浏览器配置（`user-data/`）的存放目录 | 仓库根目录 |
| `CHROME_PATH` | 指定用于自动化的浏览器可执行文件 | 自动探测 |
| `CDP_PORT` | 浏览器调试端口 | `9322` |

服务默认只监听回环地址；API 会校验 Host、Origin 和浏览器请求来源，写操作还需实例会话令牌。这不是用户登录认证，接口可读取文件并操作已登录的浏览器。不要暴露到公网；仅在可信隔离网络中按需配置 `HOST`。

</details>

维护者发版流程见 [docs/release.md](docs/release.md)。

## 已知限制

- **平台改版会让自动化失效。** 各平台的选择器依赖其页面结构，改版后可能"报成功但没填进去"。遇到这种情况请提 Issue。
- **安装包可能未签名。** 请从本仓库正式发布页下载并核对校验和。Windows/macOS 可能提示未知发布者；macOS 必要时在「系统设置 → 隐私与安全性」确认来源后放行。
- **封面裁剪确认在 CLI 里无法关闭。** 该开关只存在于 GUI；命令行一律自动确认裁剪。
- **分类与标签** 目前仅掘金支持自动匹配。找不到同名选项时请手动补充，最后由你点击「确定并发布」。
- **首次使用需要逐个平台登录一次**，工具不会替你保管账号密码。X Articles 还需目标账号具有长文权限。
- **Windows 安装版与 Linux AppImage 可以在应用内检查更新。** 启动时检查默认关闭，可在「设置 → 应用更新」开启。托盘和设置页也能手动检查。检查只向 GitHub 发匿名请求，下载和安装均需单独确认。
- **macOS、Windows 便携版与 Linux DEB/RPM 使用手动更新。** 「检查更新」会提供打开发布页的入口，从那里下载对应平台和架构的新包。这些包型启动时不查询更新。

## 关于 365 开源计划

[365 开源计划](https://github.com/rockbenben/365opensource) 的第 **#044** 个项目——一个人 + AI，一年 300+ 个开源项目。

[提交你的需求 →](https://365.aishort.top/) · [Discord](https://discord.gg/PZTQfJ4GjX) · [Telegram](https://t.me/aishort_top)
