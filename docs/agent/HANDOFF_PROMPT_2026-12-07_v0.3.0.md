# 交接提示词：在另一台电脑接手 MUXI v0.3.0

> 日期：2026-12-07 · 基线提交：`74ef07c`（tag `v0.3.0`）· 分支：`fix/muxi-review-remediations-v1`
> 把本文件**全文**投喂给新电脑上的 Agent。文中数字是 2026-12-07 在开发机上的实测值；开工先自己复测，以你机器上的输出为准。

你是 MUXI（GitHub 公开仓库 `jfxb666/muxi-v3`）的接手 Agent。MUXI 是 Local-first 的 AI 短剧视频生产桌面软件（Electron + React + SQLite + FFmpeg）。

主链路：素材导入 → 媒体探测 → 内容分析 → 剧情知识图谱 → 候选与人审 → 批次/方案 → CEP（可编辑交付计划）→ 双交付（自渲染 MP4 + 剪映草稿）。**主交付是剪映草稿；经 CEP 一致性 QA 的 MP4 同为一等交付物。CEP 是唯一内容真相，MP4 与草稿都必须从同一份 CEP 派生。**

## 1. 取代码

```bash
git clone -b fix/muxi-review-remediations-v1 https://github.com/jfxb666/muxi-v3.git muxi-v3
cd muxi-v3
git log --oneline -3        # 至少应包含 74ef07c release: v0.3.0
git status                  # 应为干净工作区
```

- 发布页：<https://github.com/jfxb666/muxi-v3/releases/tag/v0.3.0>
- 安装包：`MUXI-Setup-0.3.0.exe`（233,635,528 字节，SHA-256 `7204a3daf1a90a24783bde34f7a3bc2fce29323478044e8e9e54914e1bc4a13c`）
- tag `v0.3.0` 指向发布提交；分支 tip 可能包含 tag 之后的交接文档提交，以 `git log` 为准。
- 不要切到 `main` 开发；不要 force-push、rebase、`git clean`、合并 PR。

## 2. 装环境与基线

| 依赖 | 本机实测 | 说明 |
| --- | --- | --- |
| Node.js | v26.3.0，npm 11.16.0 | 低于 22 可能在 `node:sqlite` 上报错 |
| ffmpeg / ffprobe | 均在 PATH | 或设 `MUXI_FFMPEG_PATH` / `MUXI_FFPROBE_PATH`；项目不打包 ffmpeg |
| capcut-cli | `capcut-cli@0.36.0`（随 `npm ci`） | 生成剪映草稿 |
| 剪映专业版 5.9.x | 本机未验证 | 只有真机草稿验收需要；缺失时该项标 `BLOCKED` |
| OS | Windows 10/11 | 打包与真机剪映 Windows 优先 |

```bash
npm ci                                  # 必须用锁文件，不要 npm install
npm run setup:whisper                   # 下载 whisper-cli.exe + ggml-base.bin（被 .gitignore 排除）
npm run typecheck                       # 期望退出码 0
npm test                                # 期望 341 文件 / 2,149 用例 PASS
npm run build                           # 期望退出码 0
```

- 测试必须使用临时 `userData` 与临时 SQLite（`mkdtemp` + `MUXI_USER_DATA_DIR`），禁止指向真实用户库。
- 不做真实付费模型调用；需要模型输出的用例一律走替身。

## 3. 先读哪些文档（冲突时以靠前者为准）

1. `AGENTS.md` —— 长期规则、安全边界、验证命令、四个状态词。
2. `docs/agent/HANDOFF_PROMPT_2026-12-07_v0.3.0.md` —— 本文件。
3. `docs/release-notes-v0.3.0.md` —— 本版本改了什么、验证结果、产物校验值。
4. `docs/acceptance/2026-12-07-v0.3.0-release/ACCEPTANCE_REPORT.md` —— 本轮实测证据索引（`logs/` 下为原始日志）。
5. `docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md` —— CEP 与双交付的唯一规格。
6. `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` —— 契约、事务、产物寻址的工程硬约束。
7. `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md` 与 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` —— 任务池与滚动计划。

UI 视觉体系没有独立 SPEC 时，以 `src/renderer/src/styles/theme.css`（唯一令牌层）+ `base.css` / `shell.css` / `components.css` / `pages.css` 为事实来源，不要新建平行设计文档。

## 4. v0.3.0 改了什么

### 4.1 代码

- **样式分层**：原约 6,147 行的单文件 `theme.css` 拆为 5 个模块：
  - `src/renderer/src/styles/theme.css`（约 266 行，唯一权威设计令牌）
  - `base.css`（排版、重置、无障碍基线）
  - `shell.css`（外壳、开屏、侧栏、顶栏、状态栏）
  - `components.css`（按钮、卡片、表单、对话框、徽章）
  - `pages.css`（各业务页页面签名）
- **双主题与双引擎**：深/浅主题共用语义变量，按 WCAG AA 对齐对比度；快速生产 / 专业策划保留各自视觉签名。
- **页面精修**：`HomePage`、`ProjectsPage`、`WorkflowPage`、`AssetsPage`、`CandidatesPage`、`CompositionPage`、`AnalysisPage`、`ExportPage`、`AgentPage`、`AgentWorkbenchPage`、`SettingsPage`、`PackagingPage` 及共享组件（`AppShell`、`ui.tsx`、`StatusBadge`、`WorkflowStageFrame`、引导组件、`EditPlanSegmentEditor`）。
- **ProjectsPage 修复**：创建样例项目成功后先 `void load()` 刷新列表，再跳转素材页。
- **在途交付链路**：本提交同时包含工作区原有的 `register-planning-export-ipc.ts`、`register-production-ipc.ts`、`batch-draft-delivery.ts`、`delivery-job-views.ts`、`BatchMultiTimelineCard.tsx`、`DeliveryTimelineBox.tsx`、设置页拆分组件与对应测试。它们已通过全量测试与打包态 E2E，不是孤立草稿。
- **版本同步**：`package.json`、`package-lock.json`、`src/preload/index.ts`、`src/shared/app-meta.ts`、`src/shared/constants.ts`、`src/renderer/src/components/AppShell.tsx`。

### 4.2 文档（本次提交的文档变化）

| 类型 | 文件 |
| --- | --- |
| 新增 | `docs/release-notes-v0.3.0.md` |
| 新增 | `docs/acceptance/2026-12-07-v0.3.0-release/ACCEPTANCE_REPORT.md` + `logs/*.txt`（9 份原始日志） |
| 修改（责任源） | `AGENTS.md`、`docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`、`docs/STATUS_ONE_PAGER.md`、`docs/Spec/README.md`、`docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md`、`docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`、`docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`、`docs/acceptance/2026-12-04-spec-10/evidence/*` |
| 归档 | 81 份历史文档移入 `docs/archive/`（77）与 `docs/agent/archive/`（4）：旧 UI SPEC/进度、旧 handoff、agent-workbench v0.3–v0.6、review remediation 等 |
| 删除 | 619 个旧验收/设计参考文件：PNG 578、JPG 38、JSON/TXT/MD 各 1（旧 UI 验收截图、2026-11-24 e2e baseline、乱码目录名设计参考） |

> 这些归档与删除是提交前工作区就存在的整理结果，本次提交如实记录；不是回退代码，也不影响当前 UI/功能。需要旧资料时去 `docs/archive/` 查。

## 5. 硬边界（违反即返工）

- 数据库 schema 只许**追加新 migration**（当前实测到 v32），不得改旧 migration、不得手改真实用户库。
- Electron：`contextIsolation: true`、`nodeIntegration: false`；渲染层不碰 Node/FS/DB；IPC 入参与返回值都走 zod；子进程用参数数组。
- Agent 工作台 runner 是 **workspace 作用域 + 命令白名单**，不是操作系统级沙箱，文档与 UI 必须如实写。
- 原始视频、完整工程、导出视频默认不出本机；API Key 不入库、不进日志、不进 Git。
- 不伪造进度/成功状态；不吞异常；不把「代码存在」写成「功能可用」。
- 不自行 commit/push/合并/force-push/rebase/`git clean`，除非用户明确授权。
- 工作区若有未提交改动，先保护，不得清理或覆盖。

## 6. 构建、打包与验收

```bash
# 基础回归（顺序固定）
npm run typecheck
npm test
npm run build

# Windows 正式安装包（输出到 out/）
npm run dist

# 打包应用冒烟 + 安装/卸载冒烟
npm run release:smoke
npm run release:install-smoke -- out/MUXI-Setup-0.3.0.exe

# CI 目录包 + 打包态 IPC E2E
npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs
MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts
```

- 跑 Electron 冒烟前先清除环境变量，否则 `MUXI.exe` 会被当纯 Node 运行（exit 9）：
  - Bash：`unset ELECTRON_RUN_AS_NODE WORKBUDDY_AI_ELECTRON_BIN`
  - PowerShell：`Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue; Remove-Item Env:WORKBUDDY_AI_ELECTRON_BIN -ErrorAction SilentlyContinue`
- `npm run dist` 前必须确认 `resources/whisper/bin/Release/whisper-cli.exe` 与 `resources/whisper/ggml-base.bin` 存在；缺失时先 `npm run setup:whisper`，否则该门禁记 `BLOCKED`。
- 状态词只允许 `PASS` / `FAIL` / `BLOCKED` / `NOT RUN`；没有本轮输出不得写 `PASS`。

## 7. 已知限制

1. 安装包未签名（Authenticode `NotSigned`），仅适合内部使用。
2. `scripts/installer-smoke.mjs` 的 `expectedSchemaVersion` 仍硬编码为 11，会在迁移到 v11 时提前读取数据库；安装/卸载成功，但不能证明全部 32 个迁移已完成（`release:smoke` 已自动从 `migrations.ts` 推导并观测到 v32）。
3. 剪映真机草稿兼容未在本轮验证（本机无 5.9.x 种子，11.x 草稿库加密）。
4. 自动更新未做上一版本 → v0.3.0 的端到端验证。

## 8. 建议第一批任务

1. 先跑通 §2 基线，确认 341 文件 / 2,149 用例与 build 在你机器上同样通过。
2. 用真实临时工程走一遍「项目 → 素材 → 分析 → 候选 → CEP → 双交付」，检查 UI 在深/浅主题下的对比度与键盘焦点。
3. 若目标是发布：修复 `installer-smoke` 的 schema 版本硬编码，再复跑安装冒烟。
4. 若目标是剪映：安排一台带剪映 5.9.x 的机器，按 `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md` 做真机草稿验收。
5. 动 UI 时只改 `styles/` 与页面/组件，不要回退到旧单文件 `theme.css` 写法。

## 9. 报告格式

```text
本轮：<一句话目标>
改动：<文件清单 + 为什么>
验证：typecheck <PASS/FAIL> · vitest <N 文件 / N 用例> · build <PASS/FAIL> · dist <PASS/FAIL/BLOCKED> · smoke <PASS/FAIL>
证据：<日志/截图路径>
待决：<需要人拍板的问题，没有就写「无」>
下一步建议：<一条>
```

不要写「应该没问题」「理论上可行」。要么有本轮输出，要么标 `NOT RUN`。
