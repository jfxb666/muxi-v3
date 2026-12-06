# MUXI v0.1.7 帮助与学习体系完成：ChatGPT 交互式开发提示词

> **用途：** 把本文件全文（或文末第 10 节链接）交给**浏览器版 ChatGPT**（已连接 GitHub 仓库 `jfxb666/muxi-v3`）。它负责判断方向、提问和写任务卡；本地 Agent/Codex 负责改代码、跑测试和打包。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（主开发分支，已推送远端）
> **已验证代码快照：** 本文档提交后的分支 HEAD（提交链以 `git log` 为准，最近一条为 v0.1.7 A 方向 A-12 验收记录）。`typecheck`、38 文件 / 217 项单测、`build`、23/23 E2E 均在此树执行通过。
> **提交核对：** `git rev-parse HEAD` 必须等于 `git ls-remote origin refs/heads/codex/provider-inline-verification`。两者相等即无未推送提交；不要用本文件里的 SHA 代替这条核对。
> **版本：** 0.1.7（5 处同步：package.json / src/shared/app-meta.ts / src/shared/constants.ts / src/preload/index.ts appVersion / AppShell.tsx 状态栏）
> **已发布 Release：** https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.6 — v0.1.7 尚未打包发布；如需发布用新 tag 新 Release，不覆盖旧资产。
> **A 方向方案与执行记录：** `docs/product-completeness-upgrade-plan-2026-11-22.md`（第 10 节：A-01 至 A-12 全部完成）
> **上一版交互提示词：** `docs/chatgpt-interactive-prompt-v0.1.6-2026-11-21.md`
> **实施方案（已完成）：** `docs/ui-ux-implementation-plan-12-pages-2026-11-21.md` 与 `docs/ui-ux-implementation-report-batches-abcdef-2026-11-21.md`
> **发布说明：** `docs/release-notes-v0.1.6.md`

**这是交互式提示词，不是一次性报告。** ChatGPT 读完本文件后，先给状态卡，再只问一个最关键的待决策问题；得到回答后，一次只发一张可独立验收的任务卡。

## 交互方式（打开本文件后先做这一步）

把第 10 节的开场消息整段复制给浏览器 ChatGPT，然后按下面的循环推进：

1. **ChatGPT 先给状态卡**：只陈述本文件里可核对的事实（分支、HEAD、版本、Release、测试数量），不凭印象猜代码。
2. **ChatGPT 只问一个问题**：给出 2–3 个选项并标注推荐项；用户回复"按推荐"即可继续。
3. **ChatGPT 只发一张任务卡**：写明改动文件、是否触碰硬性约束、完整代码（标注路径）、需要重跑的命令。本地执行后，把命令、退出码、测试数量和截图路径贴回去。
4. **ChatGPT 先验证据再下结论**：证据不足就写"未验证"，不得口头通过。
5. 每次代码改动同步升版本号（5 处）→ typecheck / test / build / e2e → Electron 实机五尺寸截图 → 提交推送当前分支；发新版本用新 tag 新 Release。

> 判断标准只有一条：本文件写的"通过"必须能在仓库里找到对应提交、命令输出或截图；否则就是计划，不是完成。

---

## 1. 项目与架构

- Electron 35.7.5 + React 18 + TypeScript 5.6 + Vite 6 + Tailwind 4 + zustand；数据库 node:sqlite（schema v11）；本地 ASR whisper.cpp（可选，`npm run setup:whisper`）；FFmpeg/FFprobe 本机调用；electron-builder NSIS 打包。
- 进程结构：`src/main`（IPC `src/main/ipc/register-ipc.ts`）→ `src/preload`（contextBridge）→ `src/renderer`（页面 `src/renderer/src/pages/`，共享 UI `src/renderer/src/components/ui.tsx`，共享逻辑 `src/renderer/src/lib/`，设计系统 `src/renderer/src/styles/theme.css`）。
- 核心链路：项目创建 → 扫描入库 → 场景切分 + 本地 ASR → 可选云端剧情分析 → 高光审核 → 组合编排 → FFmpeg 渲染 → QA → 人工批准 → 导出（SHA-256）。审核、QA、批准是三个独立门禁。
- 测试：vitest（38 文件 / 217 测试）+ Playwright Electron E2E（23 用例：12 页 × 5 尺寸审计、溢出/对比度/可访问名称、onboarding/任务中心/预算/导出/帮助中心/首次引导契约、打包 IPC、真实渲染导出）。

## 2. v0.1.7 已完成：帮助与学习体系（A 方向，事实清单，勿当作待办）

方案与执行记录：`docs/product-completeness-upgrade-plan-2026-11-22.md`（A-01 至 A-12 全部完成，含每卡 commit 号）。

- **帮助中心**（`/help`、`/help/:articleId` 路由）：6 分类、**22 篇经代码核对的文章**（结构化 TS 数据 `src/renderer/src/lib/help-content.ts`，无 Markdown 依赖）、本地搜索（标题/摘要/关键词/正文）、分类浏览、相关文章、真实路由深链、无结果与未知文章兜底；侧栏入口。
- **页面上下文帮助**：PageHeader 支持 `helpArticleId`（页面标题旁 ？ 按钮 → 弹层展示映射文章）；12 页全覆盖（映射见 `pageHelpMap`）。
- **首次制作引导**：项目总览可关闭的 7 步清单（`components/FirstRunGuide.tsx`），每步完成状态由真实 overviews 推导；云端分析步骤标注可选；关闭按项目持久化 localStorage。
- **生产阶段统一**：`lib/next-step.ts` 是唯一推导源——productionStages（五段阶段条）、buildGuideSteps（七步引导）、nextStepAction、assistantMessage 同链同序；AppShell 顶栏阶段导航（项目内路由 xl 宽度，点击跳对应页面）。
- **首次启动向导优化**：媒体工具行标注必需/可选；步骤 4 样例/空白双路径并列预期说明；E2E 契约完整保留。
- **小幕助手协同**：助手面板"当前页面相关帮助"区域，点击打开对应帮助文章（单一来源 pageHelpMap）。
- **错误帮助链接**：ErrorBanner 支持 `helpArticleId`（错误原文不变，附"可能的原因与处理"链接）；第一批接入 7 页。
- **日期格式统一**：`formatDateTime` 替换手写 slice（导出页/组合版本行/Provider 测试历史）。

## 3. 硬性约束（违反即回滚）

1. 不删除原有功能、真实数据字段和业务按钮。
2. 不删除或重命名既有 `data-testid`；E2E 断言文本（`QA_FAILED: 黑帧阻断`、heading 标题名、`超预算/预算内`、`步骤 1 / 4`、`首次启动`、`审核人：`等）不得变更。
3. 不改变 IPC channel/参数/返回契约、preload 暴露 API。
4. 不改变数据库 schema、迁移历史和数据语义。
5. 不改变 Provider 请求格式、鉴权、计费、重试和调用时机。
6. 不改变核心生产流程及业务门禁；帮助/引导内容不得绕过审核、QA、批准、导出门禁。
7. 不添加假数据、假进度、Mock 状态；帮助文章不得描述不存在的能力，必须标注 `verifiedAgainstVersion` 并在功能变更时同步核对。
8. 帮助文章的 `relatedRoutes` 只能引用 `knownHelpRoutes` 白名单中的真实路由（单测自动校验）。
9. 每次代码改动同步版本号（5 处）→ typecheck / test / build / e2e → 五尺寸 Electron 截图 → 提交推送当前分支。
10. 不推 main、不打 Tag、不发 Release，除非用户当次明确指令；发新版本用新 tag 新 Release，不覆盖旧资产。

## 4. 当前基线（v0.1.7 实测，本机 Windows 10 19045）

- typecheck 退出码 0；单测 38 文件 / 217/217；build 通过；E2E 23/23（约 1.5–1.7 分钟）。
- Electron 实机截图：
  - `docs/ui-acceptance-final-v0.1.7/`：12 页 × 5 尺寸 62 张（1440×900 / 1280×800 / 1024×768 / 768×900 / 640×800）
  - `docs/ui-acceptance-help-v0.1.7/`：帮助中心 9 张（首页/搜索命中/文章详情/无结果/项目上下文）
  - 历史批次：`docs/ui-acceptance-batchA~batchE-2026-11-21/`（v0.1.6 过程记录）、`docs/ui-acceptance-final-2026-11-21/`（v0.1.6 最终 62 张）
- 已发布安装包：v0.1.6 Release（232,717,790 bytes，SHA-256 `A3829A2F36B7AB1C7C14115974BDD0C98B00FE9E4470122845BBDDD02A0750CF`，未签名）。**v0.1.7 未打包。**
- 环境：Node v24.21.0、Playwright 1.65.1、FFmpeg/FFprobe 9.0.1。
- 验收脚本：`scripts/ui-acceptance-final.mjs`、`scripts/ui-acceptance-help-v0.1.7.mjs`、批次脚本 `scripts/ui-acceptance-batch-a~e.mjs`。

## 5. 已知遗留（不要误判为回归）

1. 安装包未签名（无证书）；v0.1.7 未打包发布。
2. 任务中心错误详情保持 `错误码: 消息` 连写格式（E2E 文本契约）；渲染任务页与 ErrorBanner 已实现新格式。
3. OCR/视觉能力未启用（帮助与 UI 均如实说明）；外部 Provider 无线上调用。
4. theme.css 仍为多 stage 叠加结构（约 2837 行）未重构；两处已知非关键结构选择器。
5. 640px 下"小幕"FAB 与页面底部浮动条存在既有悬浮层重叠（按钮均可点，审计通过）。
6. 侧栏/状态栏运行任务数未做（需全局轮询）。
7. 批次报告无数据更新时间字段（显示"实时读取本机数据库"）。
8. 自动更新未在真实 0.1.6→0.1.7 环境验收。
9. 帮助文章基于 0.1.6/0.1.7 代码核对，功能演进时需同步（每篇已标注核对版本）。

## 6. 下一步候选方向（供讨论，均未实施）

1. v0.1.7 打包发布（`npm run dist` + 双冒烟 + release-notes + 新 Tag/Release）。
2. B 方向或其他产品升级方向（由 ChatGPT/用户规划新方案文档）。
3. 帮助中心增强：文章内"相关功能"在无项目上下文时的引导流；帮助内容版本对比核对工具。
4. theme.css 债务收敛：合并 6 个 stage 重复定义（视觉不变，需全量截图回归）。
5. 侧栏/状态栏运行任务数；帮助搜索无结果率等指标（方案 §7.1，需真实埋点前提）。

## 7. 你（ChatGPT）现在的任务

等我贴出下一个需求或问题。给出方案时请：
1) 说明会动哪些文件；
2) 是否触碰硬性约束（特别是 IPC/Provider/流程/E2E 文本契约/帮助文章准确性）；
3) 给出完整可粘贴的代码（标注文件路径）；
4) 列出我需要重跑的测试命令与验收截图路径；
5) 若信息不够，先问我，不要假设。

## 8. 本地核对命令（执行后把输出贴给 ChatGPT）

```bash
cd <本地仓库路径>
git rev-parse HEAD
git ls-remote origin refs/heads/codex/provider-inline-verification
git status --short
npm run typecheck
npm test
npm run build
npm run e2e
```

本地工作目录参考：`D:\zcode workspace\muxi -v3\muxi-v3`（以实际为准）。

## 9. 使用方式

- 已连接 GitHub 的 ChatGPT：直接贴本文档链接
  `https://github.com/jfxb666/muxi-v3/blob/codex/provider-inline-verification/docs/chatgpt-interactive-prompt-v0.1.7-2026-11-22.md`
  （或 raw：`https://raw.githubusercontent.com/jfxb666/muxi-v3/codex/provider-inline-verification/docs/chatgpt-interactive-prompt-v0.1.7-2026-11-22.md`）
- 未连接：把本文件全文粘贴给 ChatGPT。

## 10. 开场消息（整段复制给浏览器 ChatGPT）

```text
你现在是 MUXI v3 的协作开发助手。请先完整阅读仓库中的 docs/chatgpt-interactive-prompt-v0.1.7-2026-11-22.md（如你已连接 GitHub 仓库 jfxb666/muxi-v3，直接读分支 codex/provider-inline-verification 上的该文件），理解项目现状、硬性约束、v0.1.6 已发布的 Release、v0.1.7 已完成的帮助与学习体系（A-01 至 A-12），再回答。

你的输出规则：
1. 先给一张状态卡：分支、HEAD、版本、已发布 Release、测试数量，只陈述文档里可核对的事实。
2. 然后只问一个最关键的待决策问题：给出 2–3 个选项并标注推荐项；我回复"按推荐"即按推荐继续。
3. 我确认方向后，你一次只发一张可独立验收的任务卡：改动文件清单、是否触碰硬性约束（特别是 IPC/Provider/流程/E2E 文本契约/帮助文章准确性）、完整可粘贴代码（标注路径）、需要重跑的命令与截图路径。
4. 我会把本地执行结果（命令、退出码、测试数量、截图路径）贴回给你；你先验证据再下结论，证据不足就写"未验证"。
5. 每次代码改动同步升版本号（5 处）、重跑 typecheck/test/build/e2e、Electron 实机五尺寸截图，通过后再提交推送当前分支；发新版本用新 tag 新 Release，不覆盖旧资产。
6. 不要把建议说成已完成；不要一次倾倒全部改动；不要推 main、打 Tag、发 Release，除非我当次明确指令。
```
