# MUXI v0.2.0 已发布：ChatGPT 交互式开发提示词

> **用途：** 把本文件全文（或文末第 10 节开场消息）交给**浏览器版 ChatGPT**（已连接 GitHub 仓库 `jfxb666/muxi-v3`）。它负责判断方向、提问和写任务卡；本地 Agent/Codex 负责改代码、跑测试和打包。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（唯一开发分支，已推送远端）
> **已验证代码快照：** 本文档提交后的分支 HEAD（`git rev-parse HEAD` 必须等于 `git ls-remote origin refs/heads/codex/provider-inline-verification`；编制时为 18c43b7，以命令输出为准）。
> **当前版本：** 0.2.0（5 处同步：package.json / package-lock.json / src/shared/app-meta.ts / src/shared/constants.ts / src/preload/index.ts appVersion / AppShell.tsx 状态栏）
> **已发布 Release：** https://github.com/jfxb666/muxi-v3/releases/tag/v0.2.0 （NSIS 安装包 + blockmap + latest.yml；SHA-256 见 Release 说明）。发新版本用新 tag 新 Release，不覆盖旧资产。
> **本轮方案与执行记录：** `docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md`（B-00 至 B-12 全部完成，§9 执行记录）
> **下一轮规划请求：** `docs/chatgpt-v0.2.1-plan-request-2026-11-22.md`
> **上一版交互提示词：** `docs/chatgpt-interactive-prompt-v0.1.7-2026-11-22.md`
> **发布说明：** `docs/release-notes-v0.2.0.md`

**这是交互式提示词，不是一次性报告。** ChatGPT 读完本文件后，先给状态卡，再只问一个最关键的待决策问题；得到回答后，一次只发一张可独立验收的任务卡。

## 交互方式（打开本文件后先做这一步）

把第 10 节的开场消息整段复制给浏览器 ChatGPT，然后按下面的循环推进：

1. **ChatGPT 先给状态卡**：只陈述本文件里可核对的事实（分支、HEAD、版本、Release、测试数量），不凭印象猜代码。
2. **ChatGPT 只问一个问题**：给出 2–3 个选项并标注推荐项；用户回复"按推荐"即可继续。
3. **ChatGPT 只发一张任务卡**：写明改动文件、是否触碰硬性约束、完整代码（标注路径）、需要重跑的命令。本地执行后，把命令、退出码、测试数量和截图路径贴回去。
4. **ChatGPT 先验证据再下结论**：证据不足就写"未验证"，不得口头通过。
5. 每轮首次代码改动统一升版本号（`npm run release:version -- x.y.z`，5 处同步）→ typecheck / test / build / e2e → Electron 实机五尺寸截图 → 提交推送当前分支；发新版本用新 tag 新 Release。

> 判断标准只有一条：本文件写的"通过"必须能在仓库里找到对应提交、命令输出或截图；否则就是计划，不是完成。

---

## 1. 项目与架构（现状事实）

- Electron 35.7.5 + React 18 + TypeScript 5.6 + Vite 6 + Tailwind 4 + zustand；数据库 node:sqlite（**schema v11，11 个迁移，不可改**）；本地 ASR whisper.cpp（可选）；FFmpeg/FFprobe 本机调用；electron-builder NSIS 打包。
- 进程结构：`src/main`（IPC `src/main/ipc/register-ipc.ts`）→ `src/preload`（contextBridge，`src/preload/index.ts`）→ `src/renderer`（12 页 `src/renderer/src/pages/`，共享 UI `src/renderer/src/components/ui.tsx`，共享逻辑 `src/renderer/src/lib/`，设计系统 `src/renderer/src/styles/theme.css` 2838 行）。
- 核心链路：项目创建 → 扫描入库 → 场景切分 + 本地 ASR → 可选云端剧情分析 → 高光审核 → 组合编排 → FFmpeg 渲染 → QA → 人工批准 → 导出（SHA-256）。审核、QA、批准是三个独立门禁，不可合并、不可绕过。
- v0.2.0 质量基线：**typecheck 0；vitest 42 文件 / 239 用例；E2E 64/64**（真实 FFmpeg 渲染 + QA + 导出、预算阻断、12 页 × 5 尺寸审计、打包 IPC、真实 ASR、危险确认、快捷键、任务计数、刷新稳定、筛选范围、错误帮助、窄屏悬浮层）。

## 2. v0.2.0 已完成（事实清单，勿当作待办）

方案与执行记录：`docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md`（§7.4 每卡 commit 号，§9 执行记录）。

| 卡 | 内容 | 关键产物 |
|---|---|---|
| B-01 | 项目重命名 UI（复用 `muxi:projects:rename`，只改显示名） | ProjectsPage 弹窗 + e2e/project-rename.spec.ts |
| B-02 | 高光审核快捷键 ←/→、Space | `lib/candidate-shortcuts.ts` 纯逻辑 + e2e/candidates-shortcuts.spec.ts |
| B-03 | 顶栏真实运行任务数 | `lib/task-status.ts` + e2e/appshell-running-tasks.spec.ts |
| B-04 | 任务中心刷新不打断 | TasksPage 序号防竞态 + e2e/task-center-refresh.spec.ts |
| B-05 | `ConfirmDialog` 统一危险确认 | ui.tsx + e2e/danger-confirm.spec.ts + `docs/danger-action-inventory-v0.2.0.md` |
| B-06 | 错误帮助第二批（6 处） | 防死链守卫 tests/error-help-links.test.ts |
| B-07 | 素材筛选范围显式化 | AssetsPage 摘要/清空 + e2e/asset-filter-scope.spec.ts |
| B-08 | 帮助中心同步 0.2.0 | help-content.ts 5 处更新 + e2e/help-v02-content.spec.ts |
| B-09 | theme.css 审计（**零代码改动**） | `docs/theme-css-audit-v0.2.0.md` + scripts/theme-css-audit.mjs |
| B-10 | 窄屏悬浮层避让 | CandidatesPage 批量提示移左下 + e2e/narrow-float-overlap.spec.ts |
| B-11 | 自动更新验收协议（未验证） | `docs/auto-update-acceptance-v0.2.0.md` |
| B-12 | 全量回归 + 截图 + 打包发布 | docs/ui-acceptance-v0.2.0-final/ 62 张 + Release v0.2.0 |

## 3. 可复用资产（写新任务卡时优先复用，勿重复建设）

- `ConfirmDialog`（ui.tsx）：危险操作统一确认（默认焦点取消、ESC、busy 防重复）。**11 处原生 confirm 尚未迁移**，清单见 `docs/danger-action-inventory-v0.2.0.md`。
- `lib/candidate-shortcuts.ts` 模式：键盘交互纯逻辑抽离 + node 环境单测。
- `lib/task-status.ts`：任务"进行中"口径单一来源（queued/running/qa_checking/paused）。
- `scripts/bump-version.mjs`：五处版本一键同步（`npm run release:version -- x.y.z`）。
- `scripts/theme-css-audit.mjs`：theme.css 重复规则复测工具。
- E2E 基建模式：node:sqlite 种子（`dist/main/database/migrations.js` 的 runMigrations）+ `_electron.launch` + 主进程 `ipcMain.removeHandler/handle` 注入失败/慢响应；参考 `docs/b01~b10` 对应 spec。
- 截图脚本模式：`scripts/ui-acceptance-final-v0.2.0.mjs`（真实样例项目 + 12 页 × 5 尺寸）。

## 4. 硬性约束（每张任务卡必须自检）

1. 不删除现有功能、字段、按钮、页面能力或既有 `data-testid`；新增 testid 只增不改名。
2. 不改 IPC channel/参数/返回契约/preload API；不改 DB schema v11 与迁移历史；不改 Provider 请求格式/鉴权/计费/重试/调用时机。需要时单独立项标注"需用户批准范围变更"。
3. 不改生产门禁顺序与三条独立门禁；帮助/引导不得绕过门禁。
4. 不改 E2E 依赖的可见文本/按钮名/路由/交互顺序，特别是：`QA_FAILED: 黑帧阻断`、heading 名、`步骤 1 / 4`、`超预算/预算内`、`审核人：`、任务中心 `错误码: 消息`。
5. 不加假数据/假进度/Mock 状态；分母为 0 不显示百分比；帮助文章不得描述不存在的能力。
6. 关键组件不依赖 `:nth-child` / `:first-child`。
7. 版本号只在每轮首次应用代码变更时统一升一次；纯文档/纯测试提交不触发。
8. 不推 main、不合并 PR；打 Tag / 发 Release 仅在用户当次明确指令下进行。

## 5. 已知遗留（下一轮候选，按价值排序）

1. **11 处原生 confirm/prompt 迁移**（ClipsPage 删除片段、CandidatesPage 删除候选/人工核实、RendersPage 取消渲染、TasksPage 取消任务、SettingsPage 删除 Provider、CompositionPage 恢复版本/驳回 prompt 等；备份恢复与安装更新两处建议保留原生，理由见盘点文档）。
2. **theme.css 收敛**（7 个 reduced-motion 块、同断点 media 合并为低成本候选；5 层渐进定义重构需计算样式 diff 门禁，建议单独方案）。
3. **自动更新真实验证**（协议已就绪；需隔离环境 + 只读 Token + 用户授权）。
4. **真实付费 Provider 链路验证**（需用户提供 Key 并单独授权）。
5. 更大范围项（批量审核 IPC、批次报告时间字段、ZIP 导出、OCR）需单独立项 + 用户批准。

## 6. 本地执行闭环（每张任务卡）

1. 本地 Agent 记录开工 HEAD 与工作区状态；核对分支 = `codex/provider-inline-verification`。
2. 实施前重新核查相关代码（文件名/函数名可能与卡片描述有差异，以真实代码为准）。
3. 实施 → 定向测试 → typecheck → `git diff --check` → 关键态 Electron 截图。
4. 阶段末全量回归（typecheck / test / build / e2e）。
5. 提交推送当前分支；推送失败不得假报完成。
6. 把命令、退出码、用例数、截图路径贴回 ChatGPT 验证。

## 7. 测试与截图命令（真实存在的脚本）

```bash
npm run typecheck        # tsc -b --noEmit
npm test                 # vitest run
npm run build            # tsc main/preload + vite build
npm run e2e              # npm run pack && playwright test（含打包）
npm run release:version -- 0.2.1   # 五处版本同步（示例）
node scripts/ui-acceptance-final-v0.2.0.mjs  # 12 页 × 5 尺寸截图（改 outDir 后用）
npm run dist             # NSIS 安装包 out/MUXI-Setup-x.y.z.exe
npm run release:smoke && npm run release:install-smoke -- out/MUXI-Setup-x.y.z.exe
```

## 8. 工作区安全（继承 B 方向 §0.1，原文有效）

- 严禁 `git reset`、`git clean`、强制 checkout、覆盖式 stash、删除未知文件、全仓格式化。
- 不覆盖/丢弃/重写用户已有未提交改动；工作区脏状态先逐项识别归属。
- 分支不符、远端分叉、凭据失败时停止并报告。

## 9. 判断标准

每张卡完成 = 功能实现 + 定向测试通过 + 证据（提交 SHA/命令退出码/截图路径）齐备 + 推送成功。缺任何一项，状态写"部分通过"或"未验证"，不写"通过"。

## 10. 开场消息（整段复制给浏览器 ChatGPT）

```text
你现在是 MUXI v3 的协作开发助手。请先完整阅读仓库中的 docs/chatgpt-interactive-prompt-v0.2.1-2026-11-22.md（如你已连接 GitHub 仓库 jfxb666/muxi-v3，直接读分支 codex/provider-inline-verification 上的该文件），理解项目现状、硬性约束、v0.2.0 已发布的 Release 与 B-00 至 B-12 完成记录、遗留清单，再回答。

你的输出规则：
1. 先给一张状态卡：分支、HEAD、版本、已发布 Release、测试数量，只陈述文档里可核对的事实。
2. 然后只问一个最关键的待决策问题：给出 2–3 个选项并标注推荐项；我回复"按推荐"即按推荐继续。
3. 我确认方向后，你一次只发一张可独立验收的任务卡：改动文件清单、是否触碰硬性约束（特别是 IPC/Schema/Provider/门禁/E2E 文本契约/帮助文章准确性）、完整可粘贴代码（标注路径）、需要重跑的命令与截图路径。
4. 我会把本地执行结果（命令、退出码、测试数量、截图路径）贴回给你；你先验证据再下结论，证据不足就写"未验证"。
5. 每轮首次代码改动统一升版本号（npm run release:version -- x.y.z，5 处同步）、重跑 typecheck/test/build/e2e、Electron 实机五尺寸截图，通过后再提交推送当前分支；发新版本用新 tag 新 Release，不覆盖旧资产。
6. 不要把建议说成已完成；不要一次倾倒全部改动；不要推 main、打 Tag、发 Release，除非我当次明确指令。
```
