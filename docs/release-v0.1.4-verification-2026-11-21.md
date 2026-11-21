# MUXI v0.1.4 发布验证报告

日期：2026-11-21

分支：`feature/muxi-commercial-upgrade-2026-11-21`

版本：`0.1.4`

标签：`v0.1.4` → `6277d36e8d05b8ceacf5dd39bc70193dcbf47eba`

Release：<https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.4>

## 1. 结论

`v0.1.4` 已发布，Release 非草稿、非预发布，三个资产均为 `uploaded`。安装包 SHA-256 与本地构建产物一致，`latest.yml` 指向 `0.1.4`。本版本发布 UI 六轮升级后的本地验收结果，不包含 IPC 业务协议、数据库 schema、Provider 请求/计费或媒体处理流程变更。

## 2. 版本与提交

| 项目 | 值 |
| --- | --- |
| 代码基线 | `48d1a4ce1c65a8ec1567d8ec06b19438e3e26f60` |
| 版本提交 | `6277d36e8d05b8ceacf5dd39bc70193dcbf47eba` |
| 版本提交标题 | `release: bump version to 0.1.4` |
| 标签 | `v0.1.4`（轻量标签，指向 `6277d36`） |
| 分支远端 | `feature/muxi-commercial-upgrade-2026-11-21` |
| Release ID | `453532208` |
| Release | <https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.4> |
| 发布状态 | `draft = false`，`prerelease = false` |

## 3. 发布资产

| 资产 | 大小 | SHA-256 / 状态 |
| --- | --- | --- |
| `MUXI-Setup-0.1.4.exe` | 232,713,984 bytes | `A9FDC7379131F6BD07B07C7F20494A547079181F2CD0B3F7021828FB2F12C7D5`，`uploaded` |
| `latest.yml` | 337 bytes | `6239FFFA06627C37A0BCF2C952E88BE1B8C831F854196C9A95754DCEADE8654E`，`uploaded` |
| `MUXI-Setup-0.1.4.exe.blockmap` | 244,479 bytes | `46116091C4994F15D3E9C72AA6A7C43DA53F4A55EEFC4C371B511D50E6DA01A`，`uploaded` |

GitHub API 返回的安装包 `digest` 与本地 `Get-FileHash -Algorithm SHA256` 完全一致。

## 4. 验证命令

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | 通过，36 个测试文件 / 189 个测试 |
| `npm run build` | 通过，Vite 2162 modules；CSS 72.52 kB；JS 445.64 kB |
| `npm run e2e` | 通过，20/20，约 2.2 分钟 |
| 12 页 x 5 尺寸审计 | 可执行问题 0；60 条 INFO 为模糊指标；对比度 6.06:1；每页 2 个模糊元素 |
| `npm run dist` | 通过，生成 `MUXI-Setup-0.1.4.exe`、`latest.yml`、`.blockmap` |
| `npm run release:smoke` | 通过，schema v11，11 条迁移，`integrity = ok`，whisper 资源齐全，`signature = NotSigned` |
| `npm run release:install-smoke -- out\MUXI-Setup-0.1.4.exe` | 通过，安装/卸载退出码 0，schema v11，`integrity = ok` |

## 5. 上传异常与恢复

当前网络对 `github.com` / `api.github.com` 的 DNS 解析间歇性指向不可用 IP，导致 `git push` 与 `gh release create` 出现连接超时/重置。处理方式：

1. Git 使用 `http.curloptResolve=github.com:443:140.82.112.4` 完成分支和 tag 推送。
2. Release 通过 GitHub REST API + `curl --resolve` 创建（id `453532208`）。
3. `uploads.github.com` 使用 `20.205.243.161` 上传三个资产。
4. 上传安装包耗时较长，最终返回 HTTP 201；API 确认 `state = uploaded` 且 digest 与本地一致。

该过程没有覆盖 `v0.1.3`，也没有删除或重建既有 Release。

## 6. 真实功能回归边界

本版本应用代码验证在 `48d1a4c` 上完成；版本提交只改版本号、版本显示、验收截图和发行说明，未改业务逻辑。以下链路保持原实现：

- Provider、API Key 加密存储、模型角色配置与 AI 请求；
- 项目创建/打开、目录扫描、素材入库、FFprobe、缩略图；
- 场景切分、本地 ASR、候选生成、人工审核；
- 组合编排、版本恢复、FFmpeg 渲染、QA、批准与导出；
- 既有 E2E 选择器与真实 IPC/SQLite/媒体链路。

## 7. 剩余风险

- 安装包未签名，Windows SmartScreen 可能提示未知发布者。
- 尚未在干净 Windows 10/11 机器完成安装/卸载验收；本轮只在本机临时目录做自动化安装 smoke。
- 自动更新尚未在真实 `v0.1.3 → v0.1.4` 安装环境完成端到端验收；私有仓库仍需 Release 读取 Token。
- 外部真实 Provider 未做线上调用，当前无外部 API Key；Provider 链路由单元测试和本机 OpenAI-compatible HTTP 服务覆盖。
- `prefers-reduced-transparency` 未做运行时媒体仿真，CSS 规则已审查但未声称运行时验证。
