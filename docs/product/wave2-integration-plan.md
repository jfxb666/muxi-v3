# Wave 2 逐文件接线与改造计划

## 1. 目标和边界

Wave 2 负责把 Wave 1 的统一状态、预检和错误契约接入现有短剧切片与多源混剪界面。本文只描述接线和可回退改造，不在本轮直接修改业务代码、IPC schema 或媒体算法。

本计划基于审计脚本在当前工作树的真实行数快照。并行 worker 的未提交改动可能改变行数，施工前先重新运行审计并把变更记录到任务单。

### Wave 1 模块现状

本次扫描已发现 Wave 1 模块由并行 worker 落在以下路径，表中的行数来自当前工作树。后续施工应沿用这些路径，禁止不同泳道各自新建同名文件。

| 模块 | 建议路径 | 当前行数 | 责任契约 |
| --- | --- | ---: | --- |
| `workflow-state.ts` | `src/shared/workflow-state.ts` | 271 | 纯数据、动作和状态迁移，不能调用 IPC 或 React |
| `useUnifiedProjectState.ts` | `src/renderer/src/hooks/useUnifiedProjectState.ts` | 342 | 将状态迁移包装为 hook，暴露稳定 selectors 和 commands |
| `WorkflowShell.tsx` | `src/renderer/src/components/WorkflowShell.tsx` | 146 | 统一首页、工作流步骤、返回、错误和任务上下文 |
| `GateBlockerBanner.tsx` | `src/renderer/src/components/GateBlockerBanner.tsx` | 108 | 展示预检阻断原因、修复动作和可访问关联描述 |
| `ReviewTriageBar.tsx` | `src/renderer/src/components/ReviewTriageBar.tsx` | 105 | 审片筛选、锁定、修复、重跑和“待处理”计数 |
| `DeliveryPreflightPanel.tsx` | `src/renderer/src/components/DeliveryPreflightPanel.tsx` | 224 | 草稿/MP4 交付前的资源、权限、路径和任务预检 |

Wave 1 模块先提供最小接口，Wave 2 不复制第二份状态。建议最小接口如下，命名可以在实现前由 D 泳道确认，但一旦合并就冻结。

当前真实导出包括 `WorkflowStage`、`WorkflowRunState`、`GateBlocker`、`ReviewItemState`、`DeliveryPreflightInput`、`DeliveryPreflightCheck`，以及 `transitionStage`、`summarizeReviewItems`、`evaluateDeliveryPreflight`。renderer 侧的 `useUnifiedProjectState` 已提供 `projectSeriesSnapshot`、`projectMashupSnapshot` 和稳定的 `UnifiedProjectState` 快照。Wave 2 应直接复用这些导出，不再引入另一个 `WorkflowState` 或 `StructuredUiError` 类型。

## 2. 逐文件接线蓝图

行数是审计快照。写入边界按泳道划分，施工时不要顺手重排相邻文件。

### 2.1 A 泳道：首页与 Step 1 快速/专业模式

| 文件 | 当前行数 | 接线和改造点 | 写入边界 |
| --- | ---: | --- | --- |
| `src/renderer/src/App.tsx` | 1,139 | 由 `WorkflowShell` 接管 `activeView`、步骤导航、全局错误和 `JobDock`/`RunLogDrawer` 挂载。保留现有 `useMuxiWorkflow` 和 `useMashupWorkflow` 作为适配输入，逐步改为 unified selectors。 | 只改壳层组合与 props 适配，不改 IPC 调用和媒体业务函数。 |
| `src/renderer/src/components/HomeLaunchpad.tsx` | 373 | 读取统一 view、最近项目、环境 gate 和后台任务。入口按钮 dispatch `navigate`，不直接写多份 step state。 | 只改展示 props、入口事件和可访问提示。 |
| `src/renderer/src/components/Step1Inputs.tsx` | 1,241 | 接入 `GateBlockerBanner`，把目录、模板、FFmpeg/OCR/Whisper 和模式门禁转为 gate 数据。快速/专业模式只切换 selector，不清空输入。 | 保留现有拖拽、inspect、生成回调和 DTO，不改主进程调用。 |
| `src/renderer/src/components/MashupStep1Inputs.tsx` | 1,091 | 接入同一 gate 语义，批量来源、时长、AI 质量和片尾设置写入统一 session draft。快速模式显示最少选项，专业模式展开现有高级项。 | 只改表单编排和状态 adapter，不改混剪算法或 `window.muxi` 方法。 |
| `src/renderer/src/hooks/useMuxiWorkflow.ts` | 1,207 | 将 view、step、session、settings、error 和 jobs 迁移到 `useUnifiedProjectState`，保留旧返回字段一个 Wave 2 周期。 | 允许加 adapter 和 selectors，禁止删除现有公开返回字段。 |
| `src/renderer/src/hooks/useUnifiedProjectState.ts` | 342 | 复用现有 snapshot 计算，补齐 `useMuxiWorkflow` 适配所需的 selectors 和 commands。 | A 泳道独占，接口由 D 泳道先审阅。 |
| `src/shared/workflow-state.ts` | 271 | 复用现有 `WorkflowStage`、`WorkflowRunState`、`GateBlocker` 和预检函数，补充 Wave 2 需要的兼容 adapter。 | A 泳道只允许新增纯函数或类型，不导入 React、Electron 或业务模块。 |
| `src/renderer/src/components/WorkflowShell.tsx` | 146 | 扩展现有壳层组件，汇总 `HomeLaunchpad`、两条 Step 1/2/3 路由、全局 `GateBlockerBanner`、错误条和 `JobDock` 插槽。 | A 泳道独占，不能拥有第二个 workflow reducer。 |
| `src/renderer/src/components/GateBlockerBanner.tsx` | 108 | 扩展现有 gate 展示，统一展示 blocking/warning/ready，提供修复动作和 `aria-describedby` ID。 | A 泳道独占，gate 计算由 D 提供 DTO。 |

A 泳道的完成定义是首页进入两条工作流、快速/专业切换不丢输入、返回首页再进入可恢复 session，缺依赖时每个禁用控件有原因提示。

### 2.2 B 泳道：Series + Mashup 审片工作台

| 文件 | 当前行数 | 接线和改造点 | 写入边界 |
| --- | ---: | --- | --- |
| `src/renderer/src/components/Step2Review.tsx` | 457 | 使用 `ReviewTriageBar` 展示待处理计数、筛选和锁定状态，保留现有片段编辑和预览 props。 | 只改审片布局和 triage props，不重写切点算法。 |
| `src/renderer/src/components/MashupStep2Review.tsx` | 835 | 把 rerun、repair、lock、fingerprint、筛选和批量更新接到 `ReviewTriageBar`，统一 mutation busy 和禁用原因。 | 不改 `MashupPlanSessionDto` 结构，不改导出。 |
| `src/renderer/src/components/MashupReviewToolbar.tsx` | 211 | 两个疑似图标按钮补 `aria-label`/`title` 和 `aria-describedby`，读取 triage selectors。 | 仅工具栏可访问性和事件 props。 |
| `src/renderer/src/components/MashupClipCard.tsx` | 283 | 让播放、锁定、修复按钮使用统一 mutation 状态与原因提示。 | 只改按钮属性和 triage action 传递。 |
| `src/renderer/src/components/SeriesDirectorOverview.tsx` | 469 | 处理审计命中的图标按钮，显示当前待审计/待修复摘要。 | 只改摘要和可访问属性，不改导演评分。 |
| `src/renderer/src/components/ClipHealthBadge.tsx` | 362 | 接入健康 gate，显示修复进行中、失败和下一步，补 disabled 原因。 | 只改展示和回调，不改 oracle。 |
| `src/renderer/src/components/ReviewFilters.tsx` | 62 | 作为 triage 的轻量筛选 UI，增加可复用的 controlled props。 | 只改筛选 props 和键盘行为。 |
| `src/renderer/src/hooks/useMashupWorkflow.ts` | 886 | 保留 session mutation lock 和导出校验，输出 triage 所需 selectors/actions。错误改用 D 泳道 safe message adapter。 | 禁止在此 hook 新增第二套 workflow 状态。 |
| `src/renderer/src/components/ReviewTriageBar.tsx` | 105 | 扩展现有 triage 控件，接收当前 session 的待处理集合和 action，输出筛选、锁定、修复、重跑入口。 | B 泳道独占，不直接调用 `window.muxi`。 |

B 泳道的完成定义是短剧与混剪审片各能按“待处理”收敛、锁定后重跑不丢状态、键盘可遍历工具栏、两个图标按钮命中归零。

### 2.3 C 泳道：交付中心与任务中心

| 文件 | 当前行数 | 接线和改造点 | 写入边界 |
| --- | ---: | --- | --- |
| `src/renderer/src/components/Step3Deliver.tsx` | 627 | 在草稿/MP4 操作上方挂 `DeliveryPreflightPanel`，将预检结果与现有导出回调关联。 | 只改交付编排，不改导出 payload。 |
| `src/renderer/src/components/MashupStep3Deliver.tsx` | 522 | 同样接入预检，显示片段健康、时长、片尾和输出目录问题，保留现有诊断短缺说明。 | 只改 UI 和回调，不改混剪导出实现。 |
| `src/renderer/src/components/JobDock.tsx` | 385 | 从 unified state 读取 queued/running/failed/completed，统一重试、取消、dismiss 和失败 safe message。 | 只改任务呈现与 actions，不改 `sharedJobManager`。 |
| `src/renderer/src/components/RunLogDrawer.tsx` | 317 | 展示 run-ledger 阶段、diff、Markdown 和诊断 ID，默认折叠敏感详情。 | 只改展示和复制动作，不读原始未脱敏文件。 |
| `src/renderer/src/components/DeliverySelection.tsx` | 85 | 让交付选项受预检 gate 控制，禁用时引用原因元素。 | 只改受控 props。 |
| `src/renderer/src/components/ExportQcSummaryList.tsx` | 131 | 把导出 QC 和回执摘要接到交付预检结果，提供失败项跳转。 | 只改列表视图和回调。 |
| `src/renderer/src/components/DeliveryPreflightPanel.tsx` | 224 | 扩展现有预检面板，接收 workflow kind、session、环境、输出目录和任务能力，输出可操作的 blocking/warning/ready 列表。 | C 泳道独占，不直接访问主进程。 |

C 泳道的完成定义是两种交付在缺条件时明确阻断、后台失败可重试或取消、重新打开项目能看到回执和诊断 ID。

### 2.4 D 泳道：主进程错误码、预检、恢复契约与状态接线

| 文件 | 当前行数 | 接线和改造点 | 写入边界 |
| --- | ---: | --- | --- |
| `src/shared/ipc-channels.ts` | 102 | 只在确认缺少能力时增加 channel，优先复用现有 `getEnvironment`、`auditRuntimeEnv`、job 和 ledger 通道。 | 禁止平行复制 IPC 常量，新增项必须同步 schema、bridge、preload、handler。 |
| `src/main/ipc/ipc-helpers.ts` | 36 | 在 `handleTrusted` 边界统一把异常映射为 `{ code, safeMessage, diagnosticId, retryable }`，保留 sender 校验和 Zod parse。 | 不改变现有 handler 注册方式。 |
| `src/main/ipc/register-settings-ipc.ts` | 306 | 环境体检、设置、诊断导出返回结构化错误和脱敏摘要。 | 只改错误适配和预检 DTO，不改设置存储流程。 |
| `src/main/ipc/register-series-ipc.ts` | 229 | 短剧 inspect、生成、预览、导出和 ledger 读取接入错误码/恢复契约。 | 只改 handler 边界和错误映射。 |
| `src/main/ipc/register-mashup-ipc.ts` | 97 | 混剪 inspect、计划、预览、修复和导出接入同一契约。 | 只改 handler 边界和错误映射。 |
| `src/main/ipc/register-job-ipc.ts` | 53 | 统一 enqueue/cancel/retry/dismiss 的状态事件、幂等键和可重试标记。 | 不改任务调度并发限制。 |
| `src/main/media/env-bootstrap.ts` | 638 | 保持 FFmpeg、Whisper、OCR、剪映探测和下载校验，补充 UI 可消费的 gate reason 和恢复动作。 | 不扩大下载域名白名单，不改资源路径策略。 |
| `src/main/duanju/run-ledger.ts` | 464 | 给阶段失败写入稳定 code/diagnosticId，继续通过 `redactSensitiveText` 输出 JSON/Markdown。 | 不写入 API key、完整路径或原始媒体文本。 |
| `src/main/duanju/export-receipt.ts` | 154 | 回执补充预检摘要和恢复关联 ID，保留输入摘要、文件大小和 hash。 | 不改变 receipt 的 hash 算法和目标目录安全检查。 |
| `src/main/storage/diagnostic-log.ts` | 150 | 统一错误码、诊断 ID 和脱敏字段，提供诊断包的 allowlist。 | 不记录 Authorization、Cookie、token 或未脱敏堆栈。 |
| `src/renderer/src/components/EnvSetupModal.tsx` | 346 | 消费结构化环境 gate，展示安装进度、失败原因、重试和手动剪映引导。 | 仅改展示和错误适配，安装实现仍在 env-bootstrap。 |

D 泳道的完成定义是主进程错误在 IPC 边界被收敛为稳定结构，环境和交付预检可被 renderer 消费，诊断包和 ledger 抽检无敏感字段。

## 3. 并发泳道、依赖顺序和回退策略

### 3.1 推荐顺序

1. D 先冻结结构化错误、gate DTO、diagnosticId 和现有 channel 复用规则。D 只触碰主进程、共享类型和 `EnvSetupModal`。
2. A 创建纯 reducer、unified hook、壳层和 Step 1 adapter。A 依赖 D 的 gate reason 类型，但可先用 fixture。
3. B 与 C 在 A 的 state selectors 冻结后并行施工。B 只写审片文件，C 只写交付/任务文件。
4. A 最后把 `App.tsx` 中的旧路由挂到 `WorkflowShell`。B/C 通过 props 接线，禁止各自修改 App。
5. 集成时按 D → A → B/C → App 组合顺序执行，任何一泳道失败都可以回退到旧组件出口。

### 3.2 泳道写入边界

| 泳道 | 允许写入 | 禁止写入 | 共享依赖处理 |
| --- | --- | --- | --- |
| A | state、壳层、首页、Step 1、`useMuxiWorkflow` | Step 2/3、main、IPC schema | 只导入 D 冻结的 types，fixture 放 A 自己的测试目录 |
| B | Step 2、review toolbar/card、triage hook/component | App、Step 1/3、main、导出函数 | 通过 unified selectors 和 props 接线 |
| C | Step 3、JobDock、RunLogDrawer、delivery preflight | App、Step 1/2、main 任务调度 | 通过 task selectors 和 delivery props 接线 |
| D | shared IPC、main handlers、env、ledger、diagnostic、EnvSetupModal | React 工作流布局、审片/交付业务 UI | 只提供 DTO、错误映射和兼容 adapter |

### 3.3 回退策略

- 每个新模块先以 feature flag 或 adapter 挂载。flag 关闭时继续渲染现有组件和 props。
- `workflow-state` 保留旧 hook 的返回字段至少一个 RC 周期。发现状态丢失时只切回旧 adapter，不回滚主进程资源探测。
- 结构化错误映射失败时返回兼容 `safeMessage`，不把原始 `err.message` 直接传给 renderer。
- 预检服务不可用时，交付按钮保持旧校验并显示“无法完成预检”的可操作提示，不能静默放行。
- 任何跨泳道冲突先停止合并，恢复到上一个可通过 typecheck、unit test 和审计数字的节点。

## 4. 每泳道施工清单和验收命令

### A 泳道

- [ ] 先写 `workflow-state` reducer 单测，覆盖 home → series/mashup、step 1 → 2 → 3、session hydrate、error clear。
- [ ] 加 `useUnifiedProjectState`，旧 `useMuxiWorkflow` 通过 adapter 返回原字段。
- [ ] 挂 `WorkflowShell` 和 `GateBlockerBanner`，再接 Home/Step 1。
- [ ] 快速/专业模式切换、刷新恢复、缺环境组件和返回首页各留一份截图。
- [ ] 验收命令 `npm run typecheck`、`npm run lint`、`npm run test:unit`、`node scripts/audit-product-gates.mjs --json`。

### B 泳道

- [ ] `ReviewTriageBar` 先用固定 session fixture 验证待处理计数、筛选和锁定。
- [ ] 接入 Series 与 Mashup Step 2，统一 mutation busy 和原因提示。
- [ ] 补两个图标按钮的 accessible name，并验证键盘焦点顺序。
- [ ] 验收命令 `npm run typecheck`、`npm run lint`、`npm run test:unit -- tests/unit/mashup-review.test.ts`、`node scripts/audit-product-gates.mjs --json`。

### C 泳道

- [ ] `DeliveryPreflightPanel` 先覆盖 ready、blocking、warning 三种 fixture。
- [ ] 接入两种 Step 3、JobDock 和 RunLogDrawer，验证重试、取消、dismiss、重新打开。
- [ ] 在 100+ 片段项目记录交付预检耗时、首帧和失败恢复。
- [ ] 验收命令 `npm run typecheck`、`npm run lint`、`npm run test:unit`、`npm run test:e2e -- --grep "delivery|job"`。

### D 泳道

- [ ] 冻结 `WorkflowErrorCode`、safe error DTO、gate reason 和 diagnosticId 类型，补 IPC contract 测试。
- [ ] 逐个 handler 接入映射，先 settings/env，再 series/mashup，最后 jobs。
- [ ] 运行脱敏抽检，确认 ledger、receipt、diagnostic bundle 不含密钥和未经授权路径。
- [ ] 验收命令 `npm run typecheck`、`npm run lint`、`npm run test:unit -- tests/unit/ipc-contract.test.ts`、`npm run test:integration`、`node scripts/audit-product-gates.mjs --json`。

## 5. 合并验收和完成标准

- [ ] 四泳道都没有越界写入，`git diff --name-only` 与泳道清单一致。
- [ ] 审计脚本退出码保持 0，`disabled` 疑似哑禁用、图标按钮和 raw error 命中不新增，减少项逐条有测试或截图。
- [ ] 1020×700、100%/125%/150%/175% 截图完成，首页、Step 1、Step 2、Step 3、任务和环境体检均可读。
- [ ] 原片切片和多源混剪各完成一组，导出失败可重试，取消后可继续，历史项目可恢复。
- [ ] 100+ 片段性能未超过基线 20% 回归线，筛选 p95、滚动丢帧和预览首帧有证据。
- [ ] 真实用户试用 5–8 人完成，阻断项关闭或有经过批准的回退方案。
- [ ] RC 发布前按 `docs/qa/windows-acceptance-matrix.md` 完成签名、干净安装、卸载和回滚演练。
