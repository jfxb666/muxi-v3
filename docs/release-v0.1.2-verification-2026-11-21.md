# MUXI v0.1.2 本地验证与发布报告

日期：2026-11-21  
平台：Windows 10 19045，Node `v26.3.0`，npm `11.16.0`

## 1. 结论

- 用户本地 `muxi-v3` 工作区没有未提交源码；ChatGPT 看到的“未提交改动”来自父目录 `E:\chatgpt workspace\MUXI` 的另一个空 Git 仓库。
- 阶段 1 代码级验收完成：备份/诊断异常处理、渲染暂停/恢复状态机均已有真实测试覆盖。
- `typecheck`、36 文件 / 188 项单元测试、构建、18/18 打包态 E2E 全部通过。
- `v0.1.2` NSIS 安装包已构建，发布冒烟与安装/卸载冒烟通过，并已上传 GitHub Release。
- 自动更新所需 `latest.yml` 与 `.blockmap` 已随 Release 上传；已安装 `v0.1.1` 的用户可检查到 `v0.1.2`。
- 仍未完成：代码签名、干净 Windows 10/11 机器验收、macOS/Linux 验证、真实公网 Provider 计费请求。

## 2. 代码与发布坐标

| 项目 | 值 |
| --- | --- |
| 仓库 | `https://github.com/jfxb666/muxi-v3` |
| 分支 | `feature/muxi-commercial-upgrade-2026-11-21` |
| 应用代码测试提交 | 本地 `64ac99f` / 远端等价提交 `63dde64` |
| 后续发布脚本修复 | `ad7b058`、`bb4a8a8` |
| 当前远端代码提交 | `905ff6ce75b52b04609e4db3ac193b91d04ccec6` |
| Release | `https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.2` |
| Release tag 目标 | `ff9dd3a6aae7d767f4cebc7dc22496e7ada29dc2` |
| 版本 | `0.1.2` |

说明：`v0.1.2` 标签之后的 `bb4a8a8`、`905ff6c` 只修改发布脚本，不进入安装包 `files`，不影响已验证的应用代码与安装包内容。

## 3. 实际执行结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | 通过，**36 个测试文件 / 188 个测试**，耗时 5.80s |
| `npm run build` | 通过，Vite 2162 modules |
| `npm run e2e` | 通过，**18/18**，耗时 4.3 分钟 |
| `npm run dist` | 通过，生成 NSIS 安装包、`latest.yml`、`.blockmap` |
| `npm run release:smoke` | 通过，schema v11，11 条迁移，`integrity = ok`，ASR 资源齐全，签名 `NotSigned` |
| `npm run release:install-smoke` | 通过，安装/卸载退出码 0，schema v11，数据库 `ok`，ASR 资源齐全 |
| `npm run release:new -- --skip-dist` | 通过，GitHub Release 创建并上传 3 个资产 |

E2E 覆盖：

- 六页真实媒体与工作流状态截图；
- 1120x720 六页无横向溢出；
- Windows 打包态 IPC 只信任打包 renderer，拒绝外部页面；
- 阻止主窗口导航到不可信 URL；
- Provider Key 加密持久化、重启后可用、模型角色保留；
- 本地中文 ASR、任务中心、真实 FFmpeg 渲染与 QA；
- 真实导出、项目目录重关联与备份恢复。

## 4. 本次修复记录

### 4.1 备份与诊断

- 新增文件系统错误映射，覆盖 `EACCES`、`EPERM`、`ENOSPC`、`ENOENT`、`ENOTDIR`、`EISDIR`、`EBUSY`、`EROFS`、`EEXIST`、`EMFILE`、`ENFILE`。
- 备份创建、预览、恢复失败时返回可操作中文原因，不泄露绝对路径。
- 失败时清理半成品目录；清单损坏、项目快照损坏、媒体/帧缺失给出具体原因。
- 诊断导出跳过不可读日志并返回警告；设置页显示警告。
- `tests/backup.test.ts` 扩展为 9 项；新增 `tests/diagnostics-service.test.ts` 4 项。

### 4.2 渲染暂停/恢复

- QA 检查阶段禁止暂停/取消，避免界面显示已暂停但后台继续运行。
- 排队中的单片段任务暂停/取消同步片段状态。
- 恢复前校验批次、分段、证据与素材可用性，再改动输出与数据库。
- 取消正在运行的渲染时清理暂停标记。
- 新增 `tests/render-pause-resume.test.ts` 6 项。

### 4.3 发布脚本回归

- 发现并修复 `scripts/publish-release.mjs` 在 Windows 下直接 `spawnSync("npm")` 找不到 `npm.cmd` 的问题。
- 进一步修复 Node 26 下 `spawnSync("npm.cmd")` 返回 `EINVAL` 的问题；改为通过当前 Node 运行 `npm_execpath`。
- 修复 `scripts/release-smoke.mjs` 把 schema 硬编码为 v10 的过期断言，更新为 v11。
- `scripts/installer-smoke.mjs` 同步把最低 schema 校验更新为 v11。

## 5. 安装资产

| 资产 | 大小 | SHA-256 |
| --- | --- | --- |
| `MUXI-Setup-0.1.2.exe` | 232,707,912 bytes | `61D63E373D2154E58166D3C4FE73248A872B2D6BF7112AF26234F6D488CC4812` |
| `MUXI-Setup-0.1.2.exe.blockmap` | 244,511 bytes | 由 GitHub API 返回 `3bab5983...dc65f8` |
| `latest.yml` | 337 bytes | 已声明 `version: 0.1.2` |

签名状态：`NotSigned`。Windows SmartScreen 可能提示未知发布者。

## 6. 自动更新

- 运行时使用 `electron-updater` + GitHub Provider。
- 设置页「应用更新」支持保存/清除 GitHub Token、检查、下载、安装并重启。
- Token 通过 Electron `safeStorage`（Windows DPAPI）加密保存，不进入日志、数据库、诊断包或 Git。
- 启动后只自动检查；下载与安装需要用户确认。
- 开发模式与 E2E 不连接更新源。

验证路径：

1. 安装 `v0.1.1`。
2. 设置页保存具备私有仓库 Release 读取权限的 Token。
3. 点击「检查更新」，应显示 `v0.1.2` 与发行说明。
4. 下载完成后点击「安装并重启」。

本次已验证 `latest.yml`、安装包和 `.blockmap` 上传完整；未在干净 Windows 机器上执行完整的“v0.1.1 自动升级到 v0.1.2”验收，因此不得把自动更新端到端写成通过。

## 7. 安全整改与 DNS SSRF 状态

详见 `docs/security-integration-report-2026-11-21.md`。

- PR #1 未合并；安全能力已集成到当前开发分支。
- IPC 注册统一经过受信任 sender 校验；打包态正常页面可用，外部页面被拒绝。
- Provider Key 使用加密存储；列表接口不返回明文 Key。
- DNS 解析后校验全部 A/AAAA，并将实际连接钉死到已校验地址；禁止 3xx 重定向，限制响应体与超时。
- 仍有残余风险：本机 hosts/DNS 被控制、系统代理/TLS 中间人、无 Provider 域名白名单、Windows 之外的 DNS/safeStorage/rename 行为未验证。

## 8. 截图对照

本轮 E2E 重新生成六页真实状态截图：

- 合并对照总图：`docs/p0b-screenshots/00-reference-vs-app-2026-11-21.png`
- `docs/p0b-screenshots/01-projects.png`
- `docs/p0b-screenshots/02-assets.png`
- `docs/p0b-screenshots/03-analysis.png`
- `docs/p0b-screenshots/04-candidates.png`
- `docs/p0b-screenshots/05-composition.png`
- `docs/p0b-screenshots/06-export.png`
- 目录修复态：`docs/p0b-screenshots/01-projects-root-repair.png`
- 预算页：`docs/p0-budget-blocked.png`、`docs/p0-budget-within.png`

截图来自真实打包应用与真实媒体/数据库状态，不使用 Mock。

## 9. 未执行项与剩余风险

以下项目未执行，不能视为通过：

- 干净 Windows 10/11 机器安装、升级、卸载验收；
- 代码签名与 SmartScreen 信誉验证；
- 自动更新 `v0.1.1 → v0.1.2` 的完整端到端升级；
- `npm run release:ui-smoke`；
- `npm run release:asr-smoke`；
- `npm run media:regression` 阶段 1 重跑；
- 使用真实第三方公网 Provider 与计费 Key 的在线请求；
- macOS / Linux 打包、IPC、`safeStorage` 与 DNS 行为；
- DNS 重绑定、IPv4-mapped IPv6、重定向链、localhost 例外与域名白名单的外部渗透验收。

## 10. Git 核对

```powershell
cd "E:\chatgpt workspace\MUXI\muxi-v3"
git status --porcelain=v1 --untracked-files=all   # 期望：无输出
git rev-parse HEAD
git ls-remote origin refs/heads/feature/muxi-commercial-upgrade-2026-11-21
# 两个 SHA 应一致（提交本报告后，HEAD 会前进一个纯文档提交）
```

不要从 `E:\chatgpt workspace\MUXI` 父目录判断未提交状态；父目录是另一个空 Git 仓库，正确项目是 `muxi-v3`。
