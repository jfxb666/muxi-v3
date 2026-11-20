# MUXI v3 — ChatGPT 开发交接文档

日期：2026-11-21

## 0. 给接手开发的 ChatGPT 的阅读说明

这是一份面向新开发会话的交接文档。仓库是 **私有仓库** `jfxb666/muxi-v3`，ChatGPT 需要先连接有该仓库权限的 GitHub 集成，或由用户粘贴本文件内容。

建议阅读顺序：

1. 本文件（全局状态、分支拓扑、已完成工作、下一步）。
2. `docs/security-hardening-followup-2026-11-21.md`（本轮安全整改的详细审查与测试报告）。
3. PR #2 的 diff（安全整改的唯一可发布分支）。

开始工作前必须知道：

- **不要合并 PR #1**。它保持 open + draft，已被 PR #2 取代。
- **不要 reset / 覆盖用户主工作区** `E:\chatgpt workspace\MUXI\muxi-v3`。该目录有 67 项未提交的本地 WIP，尚未发布。
- **PR #2 与本地 WIP 是两条线**：PR #2 只包含安全整改；本地 WIP 包含 P0-B 六页、预算、自动更新等改动，位于隔离的本地集成分支。
- 报告中的所有测试结果都来自实际执行；未执行项已在报告末尾明确列出。

## 1. 项目概况

MUXI v3 是一个 Windows 本地优先的视频高光生产工具：

- Electron + React + TypeScript + Vite。
- SQLite 本地数据库，ffmpeg / ffprobe 本地媒体处理。
- 本地 ASR（whisper.cpp），支持带时间轴的中文转写证据。
- Provider / API Key / 模型角色配置，支持 OpenAI 兼容接口。
- 六页主流程：项目总览、素材管理、AI 识别、高光审核、组合编排、导出成片。
- 主要入口：
  - `src/main/index.ts`：Electron 主进程。
  - `src/main/ipc/register-ipc.ts`：全部 IPC 通道。
  - `src/preload/index.ts`：`window.muxi` API。
  - `src/renderer/src/`：React 渲染层。
  - `src/main/services/`：业务服务。
  - `src/main/ai/`：Provider 适配与 AI 分析。
  - `tests/`：Vitest 单元测试。
  - `e2e/`：Playwright Electron E2E。

## 2. 分支与 PR 拓扑

| 对象 | 位置 | 状态 | 说明 |
| --- | --- | --- | --- |
| `main` | `b4c6f0d` | 基线 | 用户仓库主分支 |
| PR #1 | `security/auth-hardening-2026-11`，head `a81e997` | OPEN / draft / 未合并 | 初始安全整改，存在 IPC 回归和 DNS SSRF 缺口 |
| PR #2 | `security/ipc-dns-followup-2026-11-21` | OPEN / MERGEABLE | 基于 PR #1 head，包含完整安全整改 + 修复 + 测试，取代 PR #1 |
| 本地快照 | `cfa1da5` | 仅本地对象库 | 合并前对用户 67 项 WIP 的保护快照 |
| 本地集成分支 | `codex/security-integration`，commit `4e171b3` | 仅本地，未 push | 快照 + PR #1 的完整合并，保留全部本地功能 |
| 用户主工作区 | `E:\chatgpt workspace\MUXI\muxi-v3` | `main` + 67 项未提交 | 未被本轮操作修改 |

### 为什么有两条本地线

- **PR #2（干净线）**：只包含安全整改，基于 PR #1 head，适合合入 `main`。
- **本地集成分支（完整线）**：包含用户尚未提交的 P0-B/预算/自动更新等 WIP，用于验证安全整改没有破坏用户当前正在开发的完整应用。它不能直接推送，否则会把未发布 WIP 一起公开。

## 3. 本轮已完成的工作

### 3.1 接收与审查

- 拉取并审查 PR #1 的 5 个文件：
  - `src/main/services/secret-store.ts`
  - `src/main/ipc/register-ipc.ts`
  - `src/main/services/provider-service.ts`
  - `src/main/ai/provider-adapter.ts`
  - `docs/security-hardening-2026-11.md`
- 未覆盖用户主工作区；先创建本地快照 `cfa1da5`，再在隔离 worktree 合并。

### 3.2 发现并修复的问题

#### P0：未打包 Electron 启动时所有 IPC 被拒绝

PR #1 的守卫在 `app.isPackaged === false` 时强制要求 `VITE_DEV_SERVER_URL`。但项目 E2E 和 `npm run electron:start` 使用：

```text
electron dist/main/index.js
```

此时既未打包，也没有 dev server URL，导致全部 IPC 被拒绝，首次向导无法继续。实测原 PR 会让 14 个 E2E 全部失败。

修复：新增 `src/main/ipc/trusted-sender.ts`，接受：

- 打包：`appPath/dist/renderer/index.html`；
- `electron dist/main/index.js`：`appPath/../renderer/index.html`；
- `dist/main/ipc/../../renderer/index.html`；
- 配置 `VITE_DEV_SERVER_URL` 时的同协议同 origin 页面。

#### P0：IPC 覆盖不全（仅本地 WIP 分支存在）

PR #1 只把当时存在的 72 个 handler 换成 `secureHandle`。用户本地 WIP 已增加到 92 个 handler（新增 scan/export/update/预算等）。本地集成分支通过注册期统一包装 `ipcMain.handle`，保证 92 个通道全部经过守卫；PR #2 的干净分支仍是 72 个通道，全部通过 `secureHandle` 注册。

#### P1：Frame 身份比较不可靠

原实现用 `event.senderFrame !== event.sender.mainFrame` 做对象身份比较。修复为：

- `frame.parent === null`；
- `frame.processId === mainFrame.processId`；
- `frame.routingId === mainFrame.routingId`。

#### P1：DNS SSRF 缺口

原 PR 只校验 URL 字面量，域名仍可解析到内网。修复后：

- `dns.lookup(host, { all: true, verbatim: true })` 解析全部 A/AAAA；
- 任一结果属于私有、回环、链路本地、CGNAT、保留、文档、组播、ULA、IPv4-mapped、NAT64、6to4、Teredo 等范围即拒绝；
- 用自定义 `lookup` 把实际 socket 连接钉死到已校验地址，消除 DNS rebinding / TOCTOU；
- 禁止 3xx 重定向；
- 响应体上限 5 MB，超时 5s–300s，重试上限 5 次；
- 不向渲染进程返回原始响应体或底层网络异常文本。

#### 保留的本地功能

合并冲突中保留了本地已有的：

- Provider 模型列表 / 刷新；
- 连接测试；
- 模型推理测试；
- `provider_models` / `provider_tests` 持久化；
- 错误码字段；
- 六页 P0-B、预算、自动更新等全部 WIP。

### 3.3 新增测试

PR #2 分支：

- `tests/ipc-sender.test.ts`（7）
- `tests/secret-store.test.ts`（6）
- `tests/provider-adapter-security.test.ts`（11）
- `tests/provider-service-security.test.ts`（3）
- `e2e/packaged-ipc.spec.ts`（2）

本地集成分支额外保留原有 129 个单元测试与 16 个 E2E 的验证结果。

## 4. 实际验证结果

### 4.1 PR #2 干净分支

环境：Windows 10 19045，Node `v26.3.0`，npm `11.16.0`。

| 命令 | 结果 |
| --- | --- |
| `npm ci` | 通过，447 packages |
| `npm run typecheck` | 通过 |
| `npm test` | 22 files / 100 tests passed |
| `npm run build` | 通过，2160 modules |
| `npm run e2e` | 7 passed / 2 skipped（打包专项在未打包时跳过） |
| `npm run dist` | 通过，生成 `out/MUXI-Setup-0.1.0.exe` |
| `npx playwright test e2e/packaged-ipc.spec.ts` | 2 passed |
| `npm run release:smoke` | 通过，schema v8，integrity ok |
| `npm run release:install-smoke` | 通过，安装/卸载 exit 0，schema v8 |

### 4.2 本地集成分支（完整 WIP）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 27 files / 129 tests passed |
| `npm run build` | 通过 |
| `npm run e2e` | 16 passed（含 2 个打包版实测） |
| `npm run dist` | 通过，生成 `out/MUXI-Setup-0.1.1.exe` |
| `release:smoke` / `release:install-smoke` | 通过 |

### 4.3 Windows 打包版 IPC 实测

测试对象：`out/win-unpacked/MUXI.exe`（真实打包产物）。

运行时观测：

```text
app.getAppPath() = ...\resources\app.asar
renderer URL      = file:///.../resources/app.asar/dist/renderer/index.html
app.isPackaged    = true
mainFrame.parent  = null
```

- 受信任页面：`system.health`、`system.dbPath`、`providers.list` 正常；首次向导“下一步”可启用。
- 不受信任页面：第二个 `BrowserWindow` 加载临时 `foreign.html` 后调用 IPC，被拒绝为 `拒绝来自非受信任页面的 IPC 调用`。

### 4.4 Provider / API Key / 模型角色

打包版实测通过：

- `providers.list` 不返回明文 Key 或密钥字段。
- `secrets.enc` 文件字节中不含明文 Key。
- 重启后 Key 仍可用。
- 删除另一个 Provider 不影响当前 Provider 的 Key。
- 轮换 Key 后重启仍可用。
- `story_analysis` 模型角色重启后保留。
- `provider-adapter-security.test.ts` 用真实本地 HTTP Server 验证 `chatCompletion` 成功返回。

## 5. 当前产物与 URL

- PR #2：https://github.com/jfxb666/muxi-v3/pull/2
- PR #1：https://github.com/jfxb666/muxi-v3/pull/1（不要合并）
- 详细安全报告：`docs/security-hardening-followup-2026-11-21.md`
- 原 PR 交接说明：`docs/security-hardening-2026-11.md`
- 安全分支：`security/ipc-dns-followup-2026-11-21`
- 最新安全实现提交：`d4b694a`（`security: harden IPC sender validation and DNS resolution`）

注意：GitHub 当前显示 PR #2 **没有 CI checks**，上述结果为本地实际执行。若需要，下一步应补 GitHub Actions。

## 6. 本地运行与环境注意事项

### 6.1 安装

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm run e2e
```

本机环境问题：

- Node `v26.3.0` + npm `11.16.0` 默认拦截 dependency install scripts。
- 已在 `package.json` 增加 `allowScripts`：`electron@35.7.5`、`electron-winstaller@5.4.0`、`esbuild@0.25.12`。
- 即使允许脚本，本机 Electron 35 postinstall 仍未完整解压；需要从官方缓存 zip 手动解压到 `node_modules/electron/dist`，并写入 `path.txt` 内容 `electron.exe`。
- 建议后续固定 Node LTS（如 Node 22）并在 CI 固化 Electron 安装步骤。

### 6.2 Whisper 资源

`resources/whisper/bin` 与 `resources/whisper/ggml-base.bin` 未纳入 Git。运行本地 ASR E2E 前需要：

- 执行 `npm run setup:whisper`，或
- 从已有工作区复制/链接 `bin` 与 `ggml-base.bin`。

### 6.3 打包

```powershell
npm run dist
npm run release:smoke
npm run release:install-smoke
npx playwright test e2e/packaged-ipc.spec.ts
```

`e2e/packaged-ipc.spec.ts` 在 `out/win-unpacked/MUXI.exe` 不存在时会自动 skip。

## 7. 已知残余风险

1. 本机 hosts / DNS 被篡改、系统代理或根证书被控制，属于本地信任边界外。
2. 未配置 Provider 域名白名单。
3. `secret-store` 是读-改-写，无跨进程锁；Windows `0o600` 不生效，内容依赖 DPAPI。
4. Provider SQLite 记录与密钥文件是补偿式一致性，不是事务；进程在两次写入间崩溃可能留下孤儿数据。
5. 密钥文件损坏时 `providers:list` fail-closed 报错，UI 提示仍需产品化。
6. 未增加 `will-navigate` 导航限制；外部页面无法调用 IPC，但 UI 钓鱼风险独立存在。
7. `BrowserWindow` 仍为 `sandbox: false`（preload 需要 Node 能力），本轮未改变架构。
8. macOS / Linux 的 `safeStorage`、rename 语义、DNS 行为未验证。

## 8. 建议的下一步

### 优先级 P0

1. 审阅并合并 PR #2；确认后用 PR #2 取代 PR #1，关闭或标记 PR #1 为 superseded。
2. 补 Windows GitHub Actions：typecheck、unit test、build、E2E、打包 smoke。
3. 把安全整改合入用户本地完整 WIP（本地集成分支 `4e171b3` 已做过一次合并，可作为参考）。

### 优先级 P1

1. 为 `secret-store` 增加跨进程锁或单实例保护。
2. 为 Provider 增加可配置域名白名单。
3. 产品化密钥文件损坏提示与恢复指引。
4. 评估 `will-navigate` / `setWindowOpenHandler` 之外的导航防护。

### 优先级 P2

1. 升级开发依赖并处理 npm audit 告警（生产依赖当前 0 漏洞）。
2. 补 macOS/Linux 打包与 `safeStorage` 验证。
3. 运行 `release:ui-smoke`、`release:asr-smoke`、`media:regression`。

## 9. 绝对不能做

- 不要合并 PR #1。
- 不要 reset 或覆盖 `E:\chatgpt workspace\MUXI\muxi-v3` 的 67 项未提交改动。
- 不要把本地集成分支 `codex/security-integration` 直接 push（包含未发布 WIP）。
- 不要把未实际执行的测试写成“通过”。
- 不要在日志、错误摘要、`providers.list` 或文档中暴露真实 API Key。

## 10. 文件地图（本轮新增/修改）

```text
src/main/ipc/trusted-sender.ts                 新增：IPC 来源校验
src/main/ipc/register-ipc.ts                   修改：统一接入守卫
src/main/ai/provider-adapter.ts                修改：DNS/SSRF/重定向/限额
src/main/services/secret-store.ts              修改：fail-closed + 原子写
src/main/services/provider-service.ts          修改：密钥补偿回滚
tests/ipc-sender.test.ts                       新增
tests/secret-store.test.ts                     新增
tests/provider-adapter-security.test.ts        新增
tests/provider-service-security.test.ts        新增
e2e/packaged-ipc.spec.ts                       新增
docs/security-hardening-2026-11.md             原 PR 文档 + 后续说明
docs/security-hardening-followup-2026-11-21.md 本轮详细报告
docs/chatgpt-development-handoff-2026-11-21.md 本文件
```
