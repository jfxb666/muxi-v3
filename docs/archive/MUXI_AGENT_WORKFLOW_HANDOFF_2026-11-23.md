# MUXI Agent × Workflow 工作台升级交接（2026-11-23）

> 仓库：`jfxb666/muxi-v3`  
> 工作分支：`feat/agent-workbench-v0.3`  
> 关联 PR：[#3](https://github.com/jfxb666/muxi-v3/pull/3)（保持 Draft，不得合并）  
> 本轮代码基线：`8df527b6d62123fc1f94a972c520f00c6823b462`

## 1. 目标

本阶段围绕五项产品目标推进 MUXI 双引擎智能工作台：

1. Agent 能看到真实工作流运行及阶段状态，而不是只看到静态说明。
2. 工作流阶段能追溯到阶段任务、事件和产物。
3. 失败任务能从 Agent 与 Workflow 两个入口恢复。
4. 切换项目时，不串用其他项目的任务、结果、事件或产物。
5. 执行结果回传 Agent 对话，并给出与结果类型匹配的下一步入口。

## 2. 本轮已提交的实现

以下提交均已进入 `feat/agent-workbench-v0.3`：

| Commit | 内容 |
|---|---|
| `c6c8178` | Agent 页面展示实时 workflow runs、阶段状态和事件；活跃运行轮询；项目切换清理；Agent 终态结果回传及失败重试入口 |
| `8d43613` | 按 Agent 工具类型路由完成后的下一步：项目扫描到 Assets，证据准备到 Analysis；阶段卡片展示阶段事件 |
| `1416670` | Workflow 页面按 stage 分组审计事件和 artifacts，展示 URI、media type、SHA-256 |
| `0837f47` | Agent 页面显示持久化阶段任务标识（run/stage） |
| `c1f2584` | Workflow 页面显示阶段任务标识 |
| `8df527b` | Agent 工作台支持继续调度 queued/paused workflow run；执行前检查当前项目与 run 身份 |

### 2.1 Agent 工作台

涉及：`src/renderer/src/pages/AgentPage.tsx`

- 读取当前项目的 workflow runs，并展示运行选择器。
- 展示阶段状态、attempt、错误、validation、artifacts 与 stage-scoped events。
- 活跃运行以约 2.5 秒间隔刷新。
- 对 queued/paused 且具备可调度阶段的运行提供“继续调度”入口。
- 对失败阶段提供 retryStage；人工审批阻塞阶段引导到完整 Workflow 页面，不绕过审批。
- Agent 失败/部分失败/取消时提供重新执行工具任务的入口；这是一次新的 Agent run，不覆盖历史记录。
- 终态执行结果自动回传 Agent 对话。
- 下一步入口按工具类型路由：`scan_project → assets`；`prepare_local_evidence → analysis`。
- 项目切换时清空 workflow run、选中 run、events 和 completion-report 状态；异步响应需再次校验项目身份。

### 2.2 Workflow 页面

涉及：`src/renderer/src/pages/WorkflowPage.tsx`

- 阶段卡片展示阶段事件。
- 阶段卡片展示 artifact key、media type、URI、SHA-256。
- 展示阶段任务标识：`<runId 前缀>/<stageId>`。
- 沿用已有 retry、dispatch、approval 等工作流操作。

## 3. 架构边界：Workflow stage task 与 Render job 的关联（已建立）

目前有两种不同的任务概念：

- **Workflow stage task**：由持久化 workflow run 与 stage 组成，阶段拥有自己的状态、attempt、事件和 artifacts；当前可用 `runId + stageId` 追踪。
- **Render job（Task Center）**：独立的渲染任务记录，属于另一套任务实体。

**2026-11-23 更新：二者已通过 migration 16 的 `workflow_render_jobs` 表建立显式双向关联**（见 §9.1）。此前“无外键、不得推测关联”的限制已解除，但以下纪律继续有效：

- 关联只能通过 `workflow_render_jobs` 表与 `workflow-render-link.ts` 的查询 API 读取；不得通过名称、时间戳、最近任务或 UI 位置推测关联关系。
- 创建 render job 时若携带 `workflow` 上下文，必须在同一事务内写入关联（现有 `startVariantRender`/`startRender` 已实现）；未来新的创建入口必须沿用该模式。
- 关联支持双向查询：`listWorkflowRenderJobs`（stage→jobs）、`getWorkflowLinkForRenderJob`（job→run/stage），全部按 `project_id` 隔离。
- 删除、重试、重复提交、失败补偿规则：run/stage/job 删除级联清理；重试/取消/暂停复用同一 render_jobs 行，关联保留；幂等键防止重复提交。

## 4. 五项目标状态

| 目标 | 当前状态 | 说明 |
|---|---|---|
| Agent 显示真实工作流运行 | 已实现，本地验证通过 | runs、阶段状态、事件、轮询与调度入口已接入 |
| 阶段关联任务/事件/产物 | 已实现（2026-11-23） | stage→render job 经 `workflow_render_jobs` 表显式关联，双向查询 + 项目隔离 + 幂等；详见 §9.1 |
| 失败恢复 | 已接入主要入口，待并发验证 | Agent 工具重跑、stage retry、queued/paused dispatch；人工审批仍需人工处理 |
| 项目隔离 | 已加防护，待并发验证 | 清理状态、projectId 过滤、异步响应身份检查；关联查询同样按项目隔离并已测 |
| 结果回传与后续入口 | 已实现基础路径，待边界验证 | 终态写回对话，并按工具类型跳转 Assets/Analysis |

“已实现”仅表示代码已提交，不代表已通过本地测试或生产验收。

## 5. 关键验收风险与待办

### P0 — 本地静态检查和回归（2026-11-23 本地 Agent 已完成）

- [x] TypeScript 类型检查通过（`npm run typecheck`，exit 0）。
- [x] 全量 Vitest 通过（60 文件 / 362 用例，exit 0）。
- [x] Production build 通过（`npm run build`，exit 0）。
- [x] Electron 能正常启动，Agent 与 Workflow 页面无运行时错误（CDP 冒烟 16/16，含 UI 深链验证）。
- [x] 对本轮新增 effect、轮询、异步竞态和状态清理做针对性 review（含 `render-service` 事务写入 review）。
- [x] 确认 workflow events API、dispatch/retry API、stageRenderJobs API 的返回结构与 renderer 类型完全一致（typecheck + 冒烟）。

### P0 — 项目隔离与竞态

至少准备 Project A、Project B：

- [ ] A 中启动一个长时间 workflow，立刻切换到 B；A 的迟到响应不得覆盖 B 页面。
- [ ] B 页面不得显示 A 的 runs、events、artifacts、completion message 或下一步链接。
- [ ] 在 A/B 间快速连续切换，检查轮询与事件请求的 stale response。
- [ ] 在两个项目分别执行 Agent 工具，确认结果与 projectId 一一对应。
- [ ] 处理项目删除、当前项目为空、run 已不存在、events 请求失败等边界。

### P0 — 恢复行为

- [ ] Agent 工具失败后重新执行，生成新的 Agent run，历史失败记录仍保留。
- [ ] Workflow 失败阶段 retry 后 attempt、events、artifacts 状态正确。
- [ ] queued/paused run 可继续 dispatch。
- [ ] blocked approval 阶段不能被普通 dispatch 绕过；必须进入审批流程。
- [ ] 并发点击 retry/dispatch 不产生重复执行或错误状态。

### P1 — Workflow stage 与 Render job 的显式关系

这是当前产品链路最重要的结构性缺口：

1. 盘点 render job 的创建入口、数据库 schema、IPC/preload API、Task Center 查询入口。
2. 确定关联模型：优先使用明确的 `workflowRunId`、`workflowStageId` 字段或关系表，避免只把 ID 塞进自由文本。
3. 设计 migration、索引、唯一性和项目作用域约束。
4. 在创建 render job 时写入来源 stage 关系；保证失败/重试/重复提交时幂等。
5. 在 Workflow 阶段卡片显示真实 render job 状态和可点击详情入口。
6. 在 Task Center 任务详情显示来源 workflow/run/stage。
7. 增加双向查询、项目隔离、删除/重试和 migration 测试。

不要仅为 UI 展示而添加无法保证一致性的假关联。

### P1 — 结果回传

- [ ] 检查 Agent 终态消息不会重复追加（React effect 重跑、轮询、组件重挂载）。
- [ ] 检查失败、取消、部分成功、完全成功的消息文案和后续入口。
- [ ] 消息应包含 run 标识、状态摘要、错误信息（如有）和有效的下一步 action。
- [ ] 目标项目切换后，迟到的终态结果不能写进另一个项目的对话。
- [ ] 目标页面路由必须在当前项目中有效；不满足前置条件时给出安全回退。

## 6. 本地建议执行顺序

1. 拉取最新分支并确认工作区干净；不要覆盖本地未提交改动。
2. 阅读本文件和 `docs/LOCAL_AGENT_REVIEW_AND_V0.6.4_VALIDATION.md` 等既有交接文档。
3. 先做静态代码 review，确认 API、状态模型、项目隔离和 effect 生命周期。
4. 运行类型检查、相关定向测试、全量测试、production build。
5. 修复本轮引入的问题，并补测试。
6. Electron 实测项目切换、真实 workflow、失败恢复、结果回传。
7. ~~单独设计并实现 workflow stage ↔ render job 显式关联~~（已完成，见 §9.1；后续仅剩“组合编排/导出阶段真正接入渲染创建入口”的接线工作）。
8. 更新本文件的状态与测试证据，提交到当前功能分支。

## 7. 分支与 PR 纪律

- 继续使用 `feat/agent-workbench-v0.3`，除非维护者明确要求另开分支。
- PR #3 必须保持 **Open + Draft**。
- 不得合并 PR，不得推送到 base branch，不得发布或创建 release。
- 不得重做已有 UI；保留现有视觉与交互成果，做增量修复。
- 不得删除或覆盖用户已有本地改动。
- 每项测试必须报告真实命令、退出码和摘要；未运行的测试明确标记为“未运行”。
- 完成后汇报 commit SHA、改动文件、测试结果、未解决风险和人工验收步骤。

## 8. 本轮验证声明

本轮 ChatGPT 通过 GitHub 提交了上述代码，但没有在 Windows 本地环境运行 TypeScript、Vitest、Production build 或 Electron 实测。GitHub commit status 为空也不等于测试通过。请以本地 Agent 的真实执行结果作为验收依据。

## 9. 本地 Agent 实施记录（2026-11-23，feat/agent-workbench-v0.3）

### 9.1 已完成：Workflow Stage ↔ Render Job 显式关联（P1 核心）

- **存储模型**：新增 migration 16 `workflow-render-job-links`，创建 `workflow_render_jobs` 表：
  - `id` PK；`project_id` FK→projects(CASCADE)；`workflow_run_id` FK→workflow_runs(CASCADE)；`workflow_stage_id` FK→workflow_stages(id)(CASCADE)；`stage_key`（逻辑阶段 ID）；`render_job_id` UNIQUE FK→render_jobs(CASCADE)；`idempotency_key`（可空）；`created_at`/`updated_at`。
  - 索引：`(workflow_run_id, workflow_stage_id)`、`(project_id, created_at DESC)`、`(render_job_id)`、partial UNIQUE `(workflow_run_id, stage_key, idempotency_key) WHERE idempotency_key IS NOT NULL`。
  - 一个 render job 至多一条关联；删除 run/stage/job 级联清理；重试/取消/暂停复用同一 render_jobs 行，关联天然保留。
- **写入时机**：`render-service.ts` 的 `startVariantRender` 与 `startRender` 均接受可选 `workflow: { runId, stageId, idempotencyKey? }` 上下文；在真正创建 render job 的同一 `BEGIN IMMEDIATE` 事务内写入关联（job、clip 派生、关联、首个事件原子落库）。幂等键命中时直接返回既有任务，不重复创建。
- **查询 API**：`src/main/services/workflow-render-link.ts` 提供 `listWorkflowRenderJobs`（run→jobs，正向）与 `getWorkflowLinkForRenderJob`（job→run/stage provenance，反向）；所有查询严格按 `project_id` 过滤，跨项目一律不可见；历史任务返回 `null`。
- **IPC/preload**：新增 `muxi:workflows:stageRenderJobs`；`muxi:batches:startRender` 与 `muxi:render:start` 的入参 schema 增加可选 `workflow` 字段；preload 暴露 `workflows.stageRenderJobs`。
- **UI**：
  - WorkflowPage 阶段卡片新增"关联渲染任务"小节（任务短 ID、状态、进度、幂等键、关联时间、错误信息），点击"查看任务"跳转任务中心详情（`/tasks?task=<jobId>`）。
  - TasksPage 任务详情新增"来源工作流：〈run 标题〉/ 阶段〈stageKey〉"入口，点击跳回工作流页（`/workflow?workflowRunId=<runId>`）；无关联任务显示"历史任务（无工作流阶段关联）"。

### 9.2 顺带修复的分支预存问题

- `ExportPage.tsx`：`<WorkflowStageFrame>` 开/闭标签跨函数错配导致的 TS1381 语法错误（cdb35df 引入），已把闭标签移回 ExportPage 的 return 内；补 `useRef` 导入。
- `AppShell.tsx`：tasks.list 结果 cast 类型不兼容的 TS2769，已修正 cast 类型。
- `global.d.ts`：workflows 接口补 `dispatch` 方法声明。
- `WorkflowPage.tsx`：阶段产物接口补 `sha256?` 字段。
- `tests/workflow-contracts.test.ts`：期望阶段列表补入 `jianying-export`（b7815b4 加阶段时漏更新测试）。
- `tests/migrations.test.ts`：migration 计数 15→16。
- `render-service.ts`：`startRender` 的 workflow 上下文校验提前到片段状态检查之前（先拒绝无效关联请求，再做业务校验）。

### 9.3 验证证据（本地真实执行）

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过（exit 0） |
| 单元/集成测试 | `npm run test`（vitest run） | 60 文件 / 362 用例全部通过（exit 0） |
| 生产构建 | `npm run build` | 通过（exit 0；chunk >500kB 警告为分支预存） |
| 新增关联测试 | `npx vitest run tests/workflow-render-link.test.ts` | 11 用例通过（migration 结构、双向查询、项目隔离、幂等、历史任务、重试保留、级联删除、事务写入） |
| Electron 实机冒烟 | CDP 连接真实 Electron（`node cdp-smoke.cjs`） | 16/16 通过 |

Electron 冒烟覆盖：带工作流上下文创建任务、同幂等键去重、异幂等键新建、`stageRenderJobs` 双向查询与 stageId 过滤、Task Center 反查 provenance、跨项目上下文拒绝（"工作流不属于当前项目"）、不存在 run/stage 拒绝、B 项目查 A run 返回空、历史任务 `workflowLink=null`、DB 关联行三方项目一致，以及 UI 层：首页项目卡片→工作流页阶段卡片显示关联渲染任务→点击"查看任务"深链到任务中心并显示"来源工作流：运行A / 阶段 draft-build"。

说明：`npx playwright test`（`_electron.launch`）在当前 Agent 会话环境无法启动 Electron（进程被强制结束，属环境限制）；已改用 CDP 直连真实 Electron 完成同等验证。仓库内保留 `e2e/workflow-render-link.spec.ts` 供可启动 GUI 的环境/CI 使用。

### 9.4 遗留风险与人工验收建议

- 当前工作流（short-drama.batch-edit）本身仍不创建 render job；关联机制已就绪，待后续把"组合编排/导出"阶段真正接入渲染时，在创建入口传入 `workflow` 上下文即可自动建立关联。
- 冒烟中渲染任务因种子素材文件不存在而进入 failed 状态，属预期（冒烟只验证关联与 UI，不验证 FFmpeg 本身）。
- 人工验收：启动应用后，从首页"最近项目"进入工作流页，查看阶段卡片的"关联渲染任务"小节；点击"查看任务"应落到任务中心详情并显示"来源工作流"入口；对无关联的历史任务应显示"历史任务（无工作流阶段关联）"。

## 10. UI 换肤：放映室暖色主题（2026-11-24，commit `3c400d0`）

按 huashu-design 流程完成三方向设计门（A 精密工作台 / B 放映室 / C 墨韵朱砂），用户选定 **B 放映室** 后落地：

- **调色板**：暖炭底（`#14110C`→`#241F16` 分层）+ 放映琥珀 `#F0A63C`（主操作/进行中）+ 月光银蓝 `#A9B6C4`（AI/理解）+ 橄榄 `#A3C255`（成功）+ 朱陶 `#E4604E`（错误/失败）+ 钨丝金 `#D9B25E`（警告）。
- **实施范围**：
  - `src/renderer/src/styles/theme.css`：全量 token 换肤（71 个 hex + 164 处 rgba 覆盖层），圆角 16/14/12/10px→8/6/6/5px，琥珀色 shadow，body 放映暖光背景；并覆盖 Tailwind v4 调色板变量（sky→琥珀、cyan→银蓝、emerald→橄榄、rose→朱陶、amber→钨丝金、slate→暖炭灰），使所有 utility class 跟随新调色板。
  - 14 个 tsx/组件文件的硬编码色重映射（AgentPage、AssetsPage、CandidatesPage、AnalysisPage、CompositionPage、ExportPage、HomePage hero 渐变、ProjectsPage、HelpCenter、FirstRunGuide、AppShell、OnboardingWizard、WorkflowStageFrame、ui.tsx）。
- **设计偏好存档**：`C:\Users\Administrator\.huashu-design\preferences.json`（方向 B + 完整调色板），后续会话可直接沿用。
- **验证**：typecheck exit 0；vitest 60 文件/362 用例全过；build 成功；6 个核心页面（首页/素材库/工作流/任务中心/批量生产/组合编排）实机截图逐一目检通过。
- **纪律**：仅换肤不改布局与交互逻辑；旧方向原型 `docs/design-demos/dir-*.html` 保留；未动任何业务代码。

### 下一阶段候选工作（供后续会话规划）

1. **渲染接线**：把"组合编排/导出"阶段真正接入 render job 创建入口，传入 `workflow` 上下文，让关联从"机制就绪"变为"默认产生"。
2. **并发与边界验证**：双项目快速切换的 stale response、项目删除/run 不存在/请求失败边界、Agent 终态消息不重复追加。
3. **审批流完善**：blocked approval 阶段的人工确认体验与不可绕过性复测。
4. **性能观察**：任务中心 2.5s 轮询与工作流 3s 轮询在多项目多任务下的开销。
