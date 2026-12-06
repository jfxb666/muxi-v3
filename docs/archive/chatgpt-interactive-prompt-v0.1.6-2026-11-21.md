# MUXI v3 12 页 UI/UX 升级完成：ChatGPT 交互式开发提示词（v0.1.6）

> **用途：** 把本文件全文交给**浏览器版 ChatGPT**（已连接 GitHub 仓库 `jfxb666/muxi-v3`）。它负责判断方向、提问和写任务卡；本地 Agent/Codex 负责改代码、跑测试和打包。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（主开发分支，已推送远端）
> **已验证代码快照：** `5aabf4a` — `feat(ui): complete 12-page UI/UX upgrade (implementation plan batches A-F, v0.1.6)`。`typecheck`、36 文件 / 189 项单测、`build`、20/20 E2E 均在此树执行通过。
> **v0.1.7 进行中（A 方向：帮助与学习体系）**：docs/product-completeness-upgrade-plan-2026-11-22.md 的 A-01 至 A-12 已全部实施（帮助中心 22 篇文章/6 分类、首次制作引导、向导优化、页面上下文帮助、助手协同、错误帮助链接、日期格式统一），执行记录见该文档第 10 节。工作分支 HEAD 已包含 v0.1.7 改动（版本 5 处已同步 0.1.7），尚未打包发布。
> **已发布 Release：** https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.6 — tag `v0.1.6` 指向 `f55fc4e`，资产含 `MUXI-Setup-0.1.6.exe`（232,717,790 bytes）、`latest.yml`、`MUXI-Setup-0.1.6.exe.blockmap`，均已 `uploaded`。发布前已通过 `release:smoke` 与 `release:install-smoke`（schema v11 / integrity ok / 安装卸载退出码 0）。
> **提交核对：** `git rev-parse HEAD` 必须等于 `git ls-remote origin refs/heads/codex/provider-inline-verification`。两者相等即无未推送提交；不要用本文件里的 SHA 代替这条核对。
> **版本：** 0.1.6（5 处同步：package.json / src/shared/app-meta.ts / src/shared/constants.ts / src/preload/index.ts appVersion / AppShell.tsx 状态栏）
> **实施报告：** `docs/ui-ux-implementation-report-batches-abcdef-2026-11-21.md`
> **发布说明：** `docs/release-notes-v0.1.6.md`
> **实施方案（已完成）：** `docs/ui-ux-implementation-plan-12-pages-2026-11-21.md`
> **逐页评审：** `docs/ui-ux-page-by-page-review-2026-11-21.md`
> **用户流程评审：** `docs/user-workflow-and-ux-review-2026-11-21.md`
> **上一版协作上下文：** 工作区根目录 `MUXI-ChatGPT协作提示词.md`（内容为 0.1.5 时期，事实以本文为准）

**这是交互式提示词，不是一次性报告。** ChatGPT 读完本文件后，先给状态卡，再只问一个最关键的待决策问题；得到回答后，一次只发一张可独立验收的任务卡。不要一次倾倒全部想法，不要把建议说成已完成。

## 交互方式（打开本文件后先做这一步）

把第 10 节的开场消息整段复制给浏览器 ChatGPT，然后按下面的循环推进：

1. **ChatGPT 先给状态卡**：只陈述本文件里可核对的事实（分支、HEAD、版本、测试数量），不凭印象猜代码。
2. **ChatGPT 只问一个问题**：给出 2–3 个选项并标注推荐项；用户回复"按推荐"即可继续。
3. **ChatGPT 只发一张任务卡**：写明改动文件、是否触碰硬性约束、完整代码（标注路径）、需要重跑的命令。本地执行后，把命令、退出码、测试数量和截图路径贴回去。
4. **ChatGPT 先验证据再下结论**：证据不足就写"未验证"，不得口头通过。
5. 每完成一批改动：升版本号（5 处）→ typecheck / test / build / e2e → Electron 实机截图 → 提交并推送当前分支。

> 判断标准只有一条：本文件写的"通过"必须能在仓库里找到对应提交、命令输出或截图；否则就是计划，不是完成。

---

## 1. 项目与架构

- Electron 35.7.5 + React 18 + TypeScript 5.6 + Vite 6 + Tailwind 4 + zustand；数据库 node:sqlite（schema v11）；本地 ASR 用 whisper.cpp（`resources/whisper/`，gitignore 大文件）；FFmpeg/FFprobe 本机调用；electron-builder NSIS 打包。
- 进程结构：`src/main`（主进程，IPC 在 `src/main/ipc/register-ipc.ts`）→ `src/preload`（contextBridge，`appVersion` 字段）→ `src/renderer`（页面 `src/renderer/src/pages/`，共享 UI `src/renderer/src/components/ui.tsx`，设计系统 `src/renderer/src/styles/theme.css`，共享逻辑 `src/renderer/src/lib/`）。
- 核心链路：项目创建 → 目录扫描入库（FFprobe）→ 场景切分 + 本地转写 → 云端剧情分析（OpenAI 兼容 Provider）→ 高光审核 → 组合编排 → FFmpeg 渲染 → QA/人工批准 → 导出（SHA-256）。
- 12 个页面路由见 `src/renderer/src/App.tsx`；测试：vitest（36 文件 / 189 测试）+ Playwright Electron E2E（20 用例，含 12 页 × 5 尺寸真实审计、溢出/对比度/可访问名称检查、打包 IPC 校验、真实渲染导出）。

## 2. v0.1.6 已完成的 12 页 UI/UX 升级（事实清单，勿当作待办）

批次 A–F（对应 `docs/ui-ux-implementation-plan-12-pages-2026-11-21.md` 第 3 节）已全部实施并验收：

- **A（AppShell + ProjectsPage）**：助手建议逻辑抽为共享模块 `src/renderer/src/lib/next-step.ts`（AppShell 行为逐字不变）；项目卡新增 5 段生产阶段条（素材→识别→审核→渲染→导出，由 overviews 真实字段推导）；新增"建议下一步"行动卡（异常优先：目录失效/为空/扫描失败 → 修复按钮）。新 testid：`next-step-card` / `next-step-jump` / `next-step-fix-root` / `next-step-rescan` / `project-stage-bar`。
- **B（Candidates + Export）**：详情层级重排（证据 → 推荐理由（标注"模型生成，非客观证据"）→ 风险 → 动作）；候选上一条/下一条导航（‹ 1/2 ›）；inferred 候选审核按钮上方阻断 InlineNote；导出页"导出门禁"清单（渲染已完成 / QA 非失败 / 人工批准），未满足行内嵌"前往任务中心"按钮。
- **C（Analysis + Settings）**：执行顺序指示（①场景切分→②本地转写→③云端分析可选）；OCR/视觉收进"当前不可用能力（2）"折叠区；日志默认最近 3 条 + 展开；设置页 AI 标签 5 步配置条；Provider 卡片"测试历史"（真实 `provider_tests` 表，IPC `muxi:providers:tests`，最近 5 条）。
- **D（Clips + Composition + Renders + Tasks）**：四页迁移设计系统（PageHeader/Panel/EmptyState/mui-table-wrap）；Clips 职责副标题 + 素材总时长/合法范围提示 + 空态入口；Renders 职责说明 + "前往任务中心" + 失败项"查看任务详情"→ `tasks?task=<renderJobId>`；TasksPage 支持 URL 参数定位初始化选中、取消前确认、详情面板 `minmax(320px,440px)` 响应式；Composition 脏状态 Chip 邻近保存按钮 + 版本恢复前确认。
- **E（Batches + Reports + Assets）**：Batches 核心目标第一层 + "高级输出设置（分辨率/帧率/质量）"折叠区（不清空输入）；Reports 漏斗转化率（仅分母>0 显示）+ 口径说明行 + `grid-cols-2 md:grid-cols-4` 响应式；Assets"查看问题素材（N）"快捷筛选（缺失/探测失败存在时出现）+ 批量栏"操作仅作用于选中素材" + 刷新后选中同步清理。
- **F（全局）**：StatusBadge 状态语义词典校准（queued/qa_checking → 紫；进行中族统一）；Batches/Reports/Settings 错误与提示条统一为 ErrorBanner/NoticeBanner。

**tests/ 与 e2e/ 零改动**；所有既有 `data-testid` 保留（新增 8 个：上述 5 个 + `provider-history-*` 等）；E2E 依赖的关键文本契约（`QA_FAILED: 黑帧阻断`、heading 名、"超预算/预算内"等）全部保持。

## 3. 硬性约束（违反即回滚）

1. 不删除原有功能、真实数据字段和业务按钮。
2. 不删除或重命名既有 `data-testid`；E2E 断言文本（`QA_FAILED: 黑帧阻断`、`审核人：`、`导出完成`、`超预算/预算内`、heading 名等）不得变更。
3. 不改变 IPC 接口、数据库结构、Provider 请求与计费逻辑。
4. 不改变素材扫描、识别、审核、渲染、QA、批准、导出流程。
5. 不添加假数据、假进度、Mock 状态；阶段/转化率等展示由真实数据推导，分母为 0 不显示百分比。
6. 关键组件不依赖 nth-child / :first-child，用显式 class。
7. 每次代码改动同步升版本号（5 处）并重跑测试；通过后提交推送当前分支。
8. 不推 main，不打 Tag、不发 Release，除非用户当次明确指令。

## 4. 当前基线（0.1.6 实测，本机 Windows 10 19045）

- typecheck 退出码 0；单测 36 文件 / 189/189；build ≈459 kB JS（gzip ≈129 kB）+ 73.5 kB CSS；E2E 20/20（约 1.4–1.8 分钟）。
- 本地安装包：`out/MUXI-Setup-0.1.6.exe`，232,717,790 bytes，SHA-256 `A3829A2F36B7AB1C7C14115974BDD0C98B00FE9E4470122845BBDDD02A0750CF`（NSIS，未签名——本机无证书，已知情况）。**该安装包与 `latest.yml`、`.blockmap` 已作为资产发布到 GitHub Release `v0.1.6`**（见头部链接），已安装用户配置 Release Token 后可通过设置页检查更新。
- 环境：Node v24.21.0、npm 11.x、Electron 35.7.5、Playwright 1.65.1、FFmpeg/FFprobe 9.0.1。
- 截图证据（真实 Electron 运行，167 张）：
  - `docs/ui-acceptance-batchA-2026-11-21/`（64 张，含项目阶段条/行动卡特写）
  - `docs/ui-acceptance-batchB-2026-11-21/`（8 张，高光审核详情/导出门禁）
  - `docs/ui-acceptance-batchC-2026-11-21/`（8 张，识别三段式/设置步骤条）
  - `docs/ui-acceptance-batchD-2026-11-21/`（10 张，剪辑/渲染/任务 URL 定位）
  - `docs/ui-acceptance-batchE-2026-11-21/`（15 张，漏斗转化率/参数分层/失败筛选）
  - `docs/ui-acceptance-final-2026-11-21/`（62 张，最终 12 页 × 5 尺寸：1440×900 / 1280×800 / 1024×768 / 768×900 / 640×800）
  - `docs/p0b-screenshots/`、`docs/ui-acceptance-2026-11-21/`（E2E 标准产物，已随 0.1.6 再生成）
- 验收脚本（可复用）：`scripts/ui-acceptance-batch-a.mjs` 至 `batch-e.mjs`、`ui-acceptance-final.mjs`（playwright electron 启动 + 真实样例项目 + 种子数据，输出到 docs/ui-acceptance-*）。

## 5. 已知遗留（不要误判为回归）

1. 安装包未签名（无签名证书）。
2. **任务中心错误码折叠展示未做**：E2E 断言错误文本为 `QA_FAILED: 黑帧阻断` 连写格式（文本契约）；渲染任务页已实现"消息优先 + 错误码小字"（无断言依赖）。要改任务中心格式需先与测试维护者协调。
3. **校验错误定位片段未做**：`validateVariant` 返回纯文本 errors，无稳定片段定位信息；按实施方案"仅当现有数据有稳定定位信息"跳过。
4. **批次报告数据更新时间未做**：报告接口无生成时间字段；当前显示"实时读取本机数据库"。
5. **侧栏/状态栏运行任务数未做**（user-workflow P1-1）：需全局轮询，当时评估推迟。
6. theme.css 仍为多 stage 叠加结构（约 2837 行，`.mui-card` 定义 4 次），本批未重构；两处已知非关键结构选择器（`.mui-page-tight .mui-table-wrap td:first-child`、`.mui-page.max-w-4xl section [style*="surface-raised"]`）。
7. 640px 下"小幕"FAB 与页面底部浮动条存在既有悬浮层重叠（按钮均可点，E2E 审计通过）。
8. OCR/视觉能力未启用（真实能力边界，UI 已折叠如实说明）；外部 Provider 无线上调用（无外部 Key）。
9. 自动更新未在真实 0.1.5→0.1.6 环境验收。

## 6. 下一步候选方向（供 ChatGPT 与用户讨论，均未实施）

1. theme.css 债务收敛：合并 6 个 stage 的重复定义，产出单层 token 化样式（视觉不变，需全量截图回归）。
2. 任务中心错误码折叠：先改 E2E 断言（与维护者确认）再实现"人话优先"。
3. 侧栏/状态栏运行任务数（读 `muxi:tasks:list` filter=active，注意轮询成本）。
4. 帮助中心/使用指南页（`docs/user-workflow-and-ux-review-2026-11-21.md` 第 7 节方案 1）。
5. P2 精修：键盘快捷键（候选上一条/下一条、播放暂停）、危险操作确认统一组件化。

## 7. 你（ChatGPT）现在的任务

等我贴出下一个需求或问题。给出方案时请：
1) 说明会动哪些文件；
2) 是否触碰硬性约束（特别是 IPC/Provider/流程/E2E 文本契约）；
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

`git rev-parse HEAD` 与 `git ls-remote` 相等即无未推送提交。本地工作目录参考：`D:\zcode workspace\muxi -v3\muxi-v3`（以实际为准）。

## 9. 开场消息（整段复制给浏览器 ChatGPT）

```text
你现在是 MUXI v3 的协作开发助手。请先完整阅读仓库中的 docs/chatgpt-interactive-prompt-v0.1.6-2026-11-21.md（如你已连接 GitHub 仓库 jfxb666/muxi-v3，直接读分支 codex/provider-inline-verification 上的该文件），理解项目现状、硬性约束、v0.1.6 已完成的 12 页 UI/UX 升级与已发布的 GitHub Release v0.1.6，再回答。

你的输出规则：
1. 先给一张状态卡：分支、HEAD、版本、已发布 Release、测试数量，只陈述文档里可核对的事实。
2. 然后只问一个最关键的待决策问题：给出 2–3 个选项并标注推荐项；我回复"按推荐"即按推荐继续。
3. 我确认方向后，你一次只发一张可独立验收的任务卡：改动文件清单、是否触碰硬性约束（特别是 IPC/Provider/流程/E2E 文本契约）、完整可粘贴代码（标注路径）、需要重跑的命令与截图路径。
4. 我会把本地执行结果（命令、退出码、测试数量、截图路径）贴回给你；你先验证据再下结论，证据不足就写"未验证"。
5. 每次代码改动同步升版本号（5 处）、重跑 typecheck/test/build/e2e、Electron 实机截图，通过后再提交推送当前分支；发新版本用新 tag 新 Release，不覆盖旧资产。
6. 不要把建议说成已完成；不要一次倾倒全部改动；不要推 main、打 Tag、发 Release，除非我当次明确指令。
```
