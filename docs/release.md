# 发版流程

发布版本来自 Git tag。维护者先在本地验证发布提交，再推送稳定 tag。工作流在测试和打包前把该版本写进 runner 的 npm 清单和锁文件。

```bash
git tag v0.6.0
git push origin v0.6.0
```

## 流水线做了什么

| job | 内容 |
| --- | --- |
| `validate` | 校验 tag 与远端发布状态、注入应用版本、校验 Electron 主版本（`desktop-version-targets.json`）和英文 NSIS 安装器配置；跑 lint、单测、前端构建；再检查入库的 `src/public` 与 `web/` 的构建结果**逐字节一致**（改了前端忘了提交构建产物，这里会拦住） |
| `build` | Windows / macOS / Linux 三个平台并行打包（每个平台同时构建 x64 与 arm64）：Windows 出 NSIS 与 portable，macOS 出 DMG 与更新协议需要的 ZIP（当前客户端引导手动更新），Linux 出 AppImage、DEB 与 RPM（AppImage 支持应用内更新，DEB / RPM 手动换包）。 |
| `publish` | 需要**人工审批**（`release` environment）；还原 electron-builder 的资产改名规则（空格 → 短横线），校验每份更新清单指向的文件确实存在、SHA512 与文件一致、且指向可自更新的载体（Windows=NSIS、macOS=zip、Linux=AppImage）；算 SHA256SUMS 并出 provenance attestation；建草稿、上传产物、校验草稿资产摘要、按版本决定是否提升 Latest；最后以匿名用户身份再核验一遍 |

三个平台并行是安全的：只有 `publish` 一个 job 有写权限，不存在多条流水线抢同一个 release 的问题。

## 常见问题

**想重跑一次**。在 tag 的原 workflow run 中重跑失败的 job，或执行 `gh workflow run release.yml --ref v0.6.0`。工作流可复用草稿。已公开版本的修复使用新 tag。

**产物没签名** —— Windows 首次运行显示「未知发布者」、SmartScreen 可能拦截；macOS 首次打开需右键 →「打开」。release 说明里已写明。Apple Developer ID 凭据配好后，在仓库 secrets 里填 `MAC_CSC_*` / `APPLE_*` 即自动生效，配置不用改；Windows 的 Azure Artifact Signing 还须先在 `electron-builder.yml` 加 `win.azureSignOptions`（凭据到位前不要加，否则打包会直接失败），并在 secrets 里填 `AZURE_*`（`release.yml` 已预留这些变量）。

**应用内更新查不到新版本** —— 先确认 `releases/latest` 指向新 tag，再匿名拉一次 `https://github.com/rockbenben/md-publisher/releases/latest/download/latest.yml` 看内容对不对。
