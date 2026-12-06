# MUXI v3 商业化升级：阶段 0 基线报告

> 生成时间：2026-11-21（Asia/Shanghai）
> 仓库：https://github.com/jfxb666/muxi-v3
> 分支：`feature/muxi-commercial-upgrade-2026-11-21`
> 测试时 HEAD：`a90c4c2`（本文档与截图随后单独提交）
> 结论：**阶段 0 完成；六页可运行、全链路 E2E 通过；进入阶段 1 业务闭环加固。**

---

## 1. 接管核对

### 1.1 Git 状态

| 项目 | 结果 |
| --- | --- |
| 当前分支 | `feature/muxi-commercial-upgrade-2026-11-21` |
| 测试时 HEAD | `a90c4c2 docs: turn ChatGPT handoff into interactive prompt` |
| 远程跟踪 | 与 `origin/feature/muxi-commercial-upgrade-2026-11-21` 一致 |
| 工作区 | 测试前干净；E2E 重新生成 8 张受跟踪截图，随本报告提交 |
| 其他 worktree | `muxi-v3-security-review`、`muxi-v3-security-clean` 均干净 |

升级分支必须保留的既有提交均已在历史中：

1. `a0030cc` — 毛玻璃设计 Token（`src/renderer/src/styles/theme.css`）
2. `43c0d70` — 首次运行可打开已有项目目录（`ProjectsPage.tsx`）
3. `d33a574` — 首次打开空项目目录的 E2E 覆盖

后续文档提交：`74017cb`（升级计划）、`3165769`（Agent 提示词）、`a90c4c2`（交互式提示词）。

### 1.2 分支与 PR 边界

- PR #1 `security/auth-hardening-2026-11`：open + draft，**未合并**。
- PR #2 `security/ipc-dns-followup-2026-11-21`：**未合并**。
- 本轮未修改、未合并、未推送任何安全分支；只在升级分支追加文档与截图。

---

## 2. 真实测试基线

以下结果均来自当前工作区实际执行，不以历史文档代替。

| 命令 | 结果 | 关键证据 |
| --- | --- | --- |
| `npm run typecheck` | **通过**（退出码 0） | `tsc -b --noEmit` 无输出 |
| `npm test` | **通过 27 文件 / 129 测试** | Vitest 3.2.7，4.84s |
| `npm run build` | **通过**（退出码 0） | Vite 6.4.6，2162 modules，JS 438.55 kB |
| `npm run dist` | **通过**（退出码 0） | `out/MUXI-Setup-0.1.1.exe`，232,702,262 bytes |
| `npm run e2e`（首次） | **15 通过 / 1 失败** | 失败项使用旧 `out/win-unpacked`，见 2.1 |
| `npx playwright test e2e/packaged-ipc.spec.ts`（新包） | **2/2 通过** | 打包态 IPC 信任边界、密钥持久化 |
| `npm run e2e`（修复后完整重跑） | **17/17 通过** | 3.8 分钟，退出码 0；含新增导航拦截用例 |
| `npm run media:regression` | **通过 13/13** | `failures: []`；损坏、黑场、字幕越界等负例符合预期 |

安装包校验：

- 路径：`out/MUXI-Setup-0.1.1.exe`
- SHA-256：`934E183498E88FA4503307ABBE512892812D7E03E679EF7B04C994725BBBD034`
- 签名：**未签名**（`no code signing certificate configured`）
- `app.asar` 时间：2026-11-21 02:56:05，已包含当前安全整改源码

### 2.1 E2E 首轮失败的真实原因

首轮 `packaged-ipc.spec.ts` 的“拒绝外来页面”用例失败。排查结果：

- `out/win-unpacked/resources/app.asar` 生成于 **2026-11-20 23:03**；
- 安全整改源码修改于 **2026-11-21 02:42**；
- `packaged-ipc.spec.ts` 只在 `out/win-unpacked/MUXI.exe` 不存在时跳过，不会自动重新打包。

因此首轮测试的是**旧安全代码**，失败不代表当前源码回归。重新执行 `npm run dist` 后，同一用例与完整 E2E 均通过。

**这是流程缺陷，不是产品功能缺陷：** E2E 可能静默验证过期安装包。

**已在阶段 0 收尾修复：**

- 新增 `npm run pack`（build + `electron-builder --win dir`）。
- `npm run e2e` 改为 `npm run pack && playwright test`，每次都验证新鲜打包产物。
- `packaged-ipc.spec.ts` 增加产物时间守卫：`app.asar` 早于 `dist/main` 时直接失败并提示运行 `npm run pack`，不再静默复用旧包。

### 2.2 未执行项

- `npm run release:smoke`
- `npm run release:ui-smoke`
- `npm run release:asr-smoke`
- `npm run release:install-smoke`
- 干净 Windows 10/11 机器安装、启动、卸载验收
- 代码签名与公证

以上均不得写成“通过”。

---

## 3. 六页与辅助页面矩阵

### 3.1 六个核心工作区

| 页面 | 路由 | 关键组件 | 主要服务 | 主要 IPC | 主要数据表 | 现有测试 |
| --- | --- | --- | --- | --- | --- | --- |
| 项目总览 | `/projects` | `OnboardingWizard`、`AppShell` | `project-service`、`scan-service`、`sample-service` | `projects:*`、`scan:latest`、`system:health`、`dialog:selectDirectory` | `projects`、`assets`、`project_scan_runs` | `p0-business`、`onboarding`、`onboarding-skip`、`p0b-visual` |
| 素材管理 | `/project/:id/assets` | `StatusBadge`、`VideoPreviewModal` | `asset-service`、`scan-service`、`thumbnail-service` | `assets:*`、`scan:start/status/list/cancel`、`dialog:selectFile` | `assets`、`project_scan_runs` | `asset-import`、`scan-service`、`asset-duplicate`、`p0b-visual` |
| AI 识别 | `/project/:id/analysis` | 页面内状态卡与证据面板 | `analysis-service`、`provider-adapter`、`evidence-service`、`transcription-service`、`scene-detect`、`whisper` | `ai:analyze/requestPreview`、`evidence:*`、`providers:getRole`、`system:asrStatus` | `analysis_runs`、`evidence`、`assets`、`providers` | `analysis-transcript`、`evidence`、`provider-adapter-security`、`local-asr`、`p0b-visual` |
| 高光审核 | `/project/:id/candidates` | 页面内候选卡与证据抽屉 | `candidate-service`、`evidence-service` | `candidates:list/review/updateRange/delete/confirmEvidence`、`assets:list` | `candidates`、`clips`、`evidence` | `evidence`、`p0-business`、`p0b-visual` |
| 组合编排 | `/project/:id/composition` | 页面内时间轴与方案面板 | `batch-service`、`plan-service`、`variant-validator`、`variant-similarity`、`render-service` | `batches:list/variants/segments/validate/savePlan/versions/restoreVersion/startRender`、`render:list`、`approvals:*` | `batches`、`variants`、`variant_segments`、`variant_plan_versions`、`render_jobs`、`approvals` | `batch-service`、`qa`、`export-service`、`task-center`、`p0b-visual` |
| 导出成片 | `/project/:id/export` | 页面内渲染选择、预览与导出表单 | `export-service`、`qa`、`render-service` | `exports:candidates/list/export`、`dialog:selectDirectory`、`shell:showItemInFolder` | `export_records`、`render_jobs`、`qa_reports`、`approvals` | `export-service`、`qa`、`p0-business`、`p0b-visual` |

### 3.2 辅助页面（必须保持可达）

| 页面 | 路由 | 职责 | 现有测试 |
| --- | --- | --- | --- |
| 剪辑片段 | `/project/:id/clips` | 从素材建立单片段与入出点 | `task-center`（间接） |
| 渲染任务 | `/project/:id/renders` | 单片段渲染历史、暂停/继续/取消/重试 | `task-center` |
| 任务中心 | `/project/:id/tasks` | 单任务与批量任务、QA、事件、批准 | `task-center` |
| 批量生产 | `/project/:id/batches` | 批次参数、产能、预算与执行 | `budget`、`batch-service` |
| 数据报告 | `/project/:id/reports` | 批次漏斗、策略、token/成本 | `report-api-usage` |
| 设置 | `/settings` | Provider、模型角色、备份、诊断、更新 | `update-settings`、`provider-*` |

路由总数 12；IPC handler 92 个；Preload 通过 `window.muxi` 暴露白名单 API。

---

## 4. 页面截图对照

E2E `p0b-visual.spec.ts` 使用真实媒体与种子工作流状态，在 1440×900 重新生成六页截图：

| 页面 | 截图 | 生成时间 | 大小 |
| --- | --- | --- | --- |
| 项目总览 | `docs/p0b-screenshots/01-projects.png` | 2026-11-21 03:20:46 | 674,587 B |
| 素材管理 | `docs/p0b-screenshots/02-assets.png` | 2026-11-21 03:20:48 | 765,559 B |
| AI 识别 | `docs/p0b-screenshots/03-analysis.png` | 2026-11-21 03:20:51 | 674,359 B |
| 高光审核 | `docs/p0b-screenshots/04-candidates.png` | 2026-11-21 03:20:54 | 873,056 B |
| 组合编排 | `docs/p0b-screenshots/05-composition.png` | 2026-11-21 03:20:57 | 902,477 B |
| 导出成片 | `docs/p0b-screenshots/06-export.png` | 2026-11-21 03:21:01 | 820,371 B |

同时通过“六页在 1120×720 无横向溢出”检查。目检确认：

- 深色玻璃工作台、侧边栏六步流程与顶部状态栏一致；
- 项目总览包含真实项目卡、扫描状态、素材/识别/渲染/导出计数；
- 导出页明确标注“流复制 · 不转码”，没有伪装转码能力；
- 页面数据来自本地 SQLite 与 E2E 种子工程，不是前端 Mock。

视觉层仍属于“基础商业化”，不是最终设计验收：页面间密度、空/错/载入状态、键盘焦点和细节一致性仍需阶段 2–3 继续打磨。

---

## 5. 业务闭环缺口清单

### A. 真实缺陷 / 必须修复

1. ~~**打包态 E2E 可能验证过期产物**~~：已修复；新增 `npm run pack`、E2E 强制打包与产物时间守卫。
2. **缺少 Windows CI**：仓库没有 `.github/workflows`，无法在干净 Windows runner 自动执行 typecheck/test/build/e2e。
3. ~~**主窗口 `sandbox: false`**~~：已改为 `sandbox: true`，完整 E2E 17/17 通过。
4. ~~**缺少 `will-navigate` 拦截**~~：已同时挂载 `will-navigate` 与 `will-redirect`，新增打包态用例验证外部 URL 被阻断。
5. **Provider 测试历史无 UI**：`provider_tests` 已落库、服务层可查询，但设置页未展示历史列表。
6. **导出仅流复制**：页面已如实标注，但产品能力仍缺转码、多规格、批量与断点续传。

### B. 体验与 UI

- 六页已有统一玻璃基底，但仍需逐页核对空状态、错误状态、加载骨架、危险操作确认与键盘可达性。
- 组合编排与审核页信息密度高，需在 1120×720 与更大窗口下继续校验可读性。
- 设置页体量大（约 67 KB），需要拆分信息层级并补齐 Provider 历史、更新状态说明。

### C. 缺失能力（不得包装为已完成）

- OCR、画面语义理解、镜头内容描述未实现；ASR 只提供对白文本。
- ASR 为整段一次性转写，无长视频分片、断点、细粒度进度与说话人分离。
- 导出无通用转码、多规格、批量队列与断点续传。
- API 成本按项目累计口径，不是精确批次消耗。

### D. 外部阻塞

- 安装包未签名，Windows SmartScreen 会提示未知发布者。
- 未在干净 Windows 10/11 机器完成安装、启动、核心流程、卸载验收。
- 真实第三方 Provider 的付费模型与大素材库压测需要用户提供条件。

### E. 本轮明确不处理

- 不合并 PR #1 / PR #2。
- 不推送 `main`，不创建 Release。
- 不删除或重写既有页面与 E2E 选择器。

---

## 6. 安全复核（IPC 与 DNS SSRF）

### 6.1 IPC 来源校验

- 所有 92 个 `ipcMain.handle` 通过 `withTrustedSender` 包装，统一调用 `assertTrustedIpcSender`。
- 校验窗口归属、主 Frame、`processId`、`routingId` 与页面 URL。
- 打包态 E2E 已验证：主窗口可调用；新建外来 `BrowserWindow` 加载 `foreign.html` 时被拒绝。
- 主窗口已启用 `sandbox: true`，并同时拦截 `will-navigate` / `will-redirect`；尝试跳转 `https://example.invalid` 后仍停留在 `app.asar`。
- 首轮失败由旧包导致；新包 3/3 通过，说明**当前源码在 Windows 打包环境下有效**。

### 6.2 DNS SSRF

当前 `provider-adapter.ts` 已包含后续整改：

- `validateBaseUrl` 限制协议、userinfo、query、fragment、本地域名与私有/回环/链路本地 IP。
- `resolveAllowedAddresses` 对域名做 `dns.lookup({ all: true })`，任一解析结果为私有/回环地址即拒绝。
- `createPinnedLookup` 把已验证地址固定到本次连接，避免“校验后再解析”的 DNS rebinding。
- 3xx 重定向直接拒绝，不转发 API Key。
- `tests/provider-adapter-security.test.ts` 12 项覆盖 URL、IPv4/IPv6、DNS 解析、连接固定、重定向与响应上限。

**结论：** PR #1 单独的 DNS 缺口已在集成分支由后续修复补齐，代码层具备解析后校验与连接固定。仍需在阶段 5 做一次独立安全复核（真实 DNS 切换、IPv6 映射、代理环境与打包运行），不得仅凭单测宣称“外部渗透通过”。

---

## 7. 阶段顺序与本轮影响范围

阶段 0 的产品源码改动仅限安全收尾与测试可重复性：

- `src/main/index.ts`：启用渲染进程沙箱，增加外部导航拦截。
- `package.json`：新增 `pack`，`e2e` 改为先打包再测试。
- `e2e/packaged-ipc.spec.ts`：新增产物时间守卫与导航拦截用例。

其余为阶段 0 报告、交互提示词与 E2E 重新生成的受跟踪截图。

后续顺序：

1. **阶段 1：业务闭环与数据可靠性**（当前下一阶段）
2. 阶段 2：全局 UI 与设计系统
3. 阶段 3：六个核心工作区体验完善
4. 阶段 4：AI 与媒体能力增强（先评估后实施）
5. 阶段 5：安全、稳定性与数据一致性
6. 阶段 6：自动化测试、Windows CI 与发布验收
7. 阶段 7：最终交付与用户验收

### 阶段 1 首批核对项

1. 项目创建/打开/切换、空目录与目录不可用。
2. 素材扫描、重复识别、移动/缺失、探测失败、取消与重试。
3. 分析状态流转、Provider 不可用、失败持久化。
4. 候选证据、人工核实、通过/拒绝/稍后与区间修改。
5. 审核结果进入组合/批量的约束。
6. 方案保存、版本、顺序、参数与素材引用。
7. 渲染真实进度、取消、重试、重启恢复与临时文件清理。
8. QA 阻断、人工批准、批准失效与审计。
9. 导出门禁、同名保护、哈希、失败清理与历史。
10. 备份/恢复、诊断、项目迁移与异常提示。

**阶段 1 完成标准：** 至少一条真实素材生产链路可重复完成；关键状态在 UI/DB/日志一致；失败/取消/重试不产生伪完成、孤儿记录或素材覆盖；核心服务有测试、核心流程有 E2E。

---

## 8. 证据索引

- 单元/集成测试：`tests/`（27 文件，129 用例）
- E2E：`e2e/`（11 spec，16 用例）
- 六页截图：`docs/p0b-screenshots/`
- 当前流程审计：`docs/current-flow-audit.md`
- 安全整改报告：`docs/security-integration-report-2026-11-21.md`
- 发布就绪记录：`docs/release-readiness-2026-11-20.md`
- 安装包：`out/MUXI-Setup-0.1.1.exe`（未签名）

**基线结论：** 六页真实业务链路与 Windows 打包态 IPC 校验已通过；阶段 0 完成，进入阶段 1。未执行的发布验收项保持“未执行”，不得记为通过。
