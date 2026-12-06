# MUXI v0.1.3 发布验证报告

日期：2026-11-21  
分支：`feature/muxi-commercial-upgrade-2026-11-21`  
版本：`0.1.3`  
标签：`v0.1.3` → `cc572fd913e9b4e30b0c48262e3f108e6891dbd9`  
Release：<https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.3>

## 1. 结论

`v0.1.3` 已发布，Release 非草稿、非预发布，三个资产均为 `uploaded`。安装包 SHA-256 与本地构建产物一致，`latest.yml` 指向 `0.1.3`。本版本包含阶段 2 设计系统与可访问外壳，不包含数据库 schema、IPC 业务协议或 Provider 逻辑变更。

## 2. 版本与提交

| 项目 | 值 |
| --- | --- |
| 版本提交 | `cc572fd913e9b4e30b0c48262e3f108e6891dbd9` |
| 版本提交标题 | `release: bump version to 0.1.3` |
| 标签 | `v0.1.3`（轻量标签，指向 `cc572fd`） |
| 分支远端 | `feature/muxi-commercial-upgrade-2026-11-21` |
| Release | <https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.3> |
| 发布状态 | `draft = false`，`prerelease = false` |

## 3. 发布资产

| 资产 | 大小 | SHA-256 / 状态 |
| --- | --- | --- |
| `MUXI-Setup-0.1.3.exe` | 232,709,713 bytes | `97DE9AF5EDDD6A5650B7332DCEB891274511DBE8D90726FDE23C74223C3E40B2`，`uploaded` |
| `latest.yml` | 337 bytes | `71d86f2240daf10324f943c9d543d41c83f4a1b29920438784729812e9cb4ec3`，`uploaded` |
| `MUXI-Setup-0.1.3.exe.blockmap` | 244,365 bytes | `8a9ac2ed184187695538c95a8f8657cedd1a9dca3e16551405a74517a7a48d7b`，`uploaded` |

GitHub API 返回的安装包 `sha256` 摘要与本地 `Get-FileHash -Algorithm SHA256` 完全一致。

## 4. 验证命令

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0（阶段 2 代码树） |
| `npm test` | 通过，36 个测试文件 / 188 个测试（阶段 2 代码树） |
| `npm run build` | 通过，Vite 2162 modules |
| `npm run e2e` | 通过，19/19，约 5.3 分钟（阶段 2 代码树） |
| `npm run dist` | 通过，生成 `MUXI-Setup-0.1.3.exe`、`latest.yml`、`.blockmap` |
| `npm run release:smoke` | 通过，schema v11，11 条迁移，`integrity = ok`，ASR 资源齐全，`signature = NotSigned` |
| `npm run release:install-smoke -- <installer>` | 通过，安装/卸载退出码 0，schema v11，`integrity = ok` |
| `npm run release:new -- --skip-dist` | 首次执行在上传安装包时 GitHub 返回 HTTP 408；已保留草稿与另外两个资产，重试安装包后手动发布成功 |

### 上传异常与恢复

首次 `gh release create` 上传 232,709,713 bytes 安装包时，GitHub 返回：

```text
HTTP 408: Upload body timed out due to inactivity
```

恢复步骤：

1. 确认草稿 Release `453394323` 已保留 `latest.yml` 与 `.blockmap`。
2. 通过 `gh release upload v0.1.3 ... --clobber` 单独重传安装包。
3. 通过 `gh api` 确认安装包 `state = uploaded` 且 `digest` 与本地一致。
4. 通过 `gh release edit v0.1.3 --draft=false` 发布。

该过程没有覆盖 `v0.1.2`，也没有删除或重建既有 Release。

## 5. 真实功能回归边界

本版本的应用代码验证在 `20120c9` 上完成，版本提交只改版本号、发行说明与版本显示，未改业务逻辑。以下链路保持原实现：

- Provider、API Key 加密存储、模型角色配置与 AI 请求；
- 项目创建/打开、目录扫描、素材入库、FFprobe、缩略图；
- 场景切分、本地 ASR、候选生成、人工审核；
- 组合编排、版本恢复、FFmpeg 渲染、QA、批准与导出；
- 既有 E2E 选择器与真实 IPC/SQLite/媒体链路。

## 6. 剩余风险

- 安装包未签名，Windows SmartScreen 可能提示未知发布者。
- 尚未完成干净 Windows 10/11 机器安装/卸载验收。
- 自动更新尚未在真实 `v0.1.2 → v0.1.3` 安装环境完成端到端验收；私有仓库仍需 Release 读取 Token。
- 阶段 2 尚未做正式 WCAG 2.1 AA 审计，未覆盖 125%/150%/200% 缩放与超宽屏。
- Release 上传对网络稳定性敏感；本次已通过重传恢复，但发布脚本尚未内置自动重试。
