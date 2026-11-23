# 交给本地 Agent 的执行提示词：MUXI Agent × Workflow 联调与补齐

你现在负责仓库 `jfxb666/muxi-v3` 的下一阶段工程工作。目标不是重做产品，而是在现有代码基础上完成 MUXI Agent 工作台与 Workflow Kernel 的可靠联调、验证，并补齐 Workflow Stage 与 Render Job 的显式关联。

## 开始前必须遵守

- 仓库：`jfxb666/muxi-v3`
- 工作分支：`feat/agent-workbench-v0.3`
- PR：[#3](https://github.com/jfxb666/muxi-v3/pull/3)，必须保持 Open + Draft。
- 已有交接文档：`docs/MUXI_AGENT_WORKFLOW_HANDOFF_2026-11-23.md`。先完整阅读。
- 当前代码基线至少包含 commit `8df527b6d62123fc1f94a972c520f00c6823b462`；先检查远端/本地分支是否已前进，不要 reset 到旧 SHA。
- 不得合并 PR、不得改 base branch、不得发布 release。
- 不得重做已有 Agent/Workflow UI。保留现有设计，只做必要增量修改。
- 不得覆盖、清理或 stash 用户已有未提交工作，除非先明确说明并获得许可。
- 不要把推测当成事实；所有结论必须指向代码、测试或运行证据。

## 核心目标

1. Agent 页面展示当前项目真实 workflow runs、阶段状态、事件、验证结果和产物。
2. 每个 workflow stage 可追踪其阶段任务、events、artifacts；进一步建立与真实 Render Job/Task Center 任务的显式、可靠关联。
3. Agent 和 Workflow 页面均可恢复失败任务；恢复操作幂等、可审计，不绕过人工审批。
4. 多项目切换、并发运行、异步响应和轮询过程中，绝不串用其他项目的 runs、events、结果或 artifacts。
5. Workflow/Agent 执行终态准确回传 Agent 对话，并提供与当前项目及结果类型匹配的下一步操作入口。

## 阶段 A：环境与代码盘点（先做，不要急着改代码）

1. 检查 `git status`、当前 branch、HEAD、remote tracking 和 PR head。
2. 若工作区有改动，先逐项识别归属并保护；不得丢弃。
3. 阅读：
   - `docs/MUXI_AGENT_WORKFLOW_HANDOFF_2026-11-23.md`
   - `src/renderer/src/pages/AgentPage.tsx`
   - `src/renderer/src/pages/WorkflowPage.tsx`
   - workflow service、dispatcher、数据库 migrations、IPC handlers、preload/global types
   - render job 创建、持久化、查询、Task Center UI 相关实现
4. 梳理真实数据流：Agent run → workflow run → workflow stage → executor → artifact → render job（如存在）→ Agent completion message。
5. 输出一份简短盘点：已存在的实体、字段、IPC、调用方、缺口。特别指出哪些关联是数据库约束、哪些只是 UI 展示。

## 阶段 B：静态检查与测试基线

先从 package scripts 确认项目实际命令，不要猜脚本名。执行并记录：
- TypeScript/typecheck
- 与 Agent、Workflow、project switching、artifact、render job 相关的定向 Vitest
- 全量 Vitest
- production build

每条命令记录：实际命令、退出码、通过/失败数量、关键错误。若某项因环境/依赖无法运行，说明原因和下一步，不得写成通过。

优先修复本次变更引入的类型错误、竞态、重复副作用和测试失败。新增回归测试，不要通过删除或跳过测试来制造绿色结果。

## 阶段 C：重点审查 Agent 与 Workflow 的联动

检查并验证：

### AgentPage
- workflow list 查询必须严格限定当前 projectId。
- 轮询、events 查询、dispatch、retry 和终态回传均需防 stale response。
- 项目切换时清空所有项目级临时状态。
- React effect 重跑、组件重挂载或轮询不能重复追加 completion message。
- 失败/取消/部分成功/成功的状态与文案准确。
- `scan_project` 的下一步应进入当前项目 Assets；`prepare_local_evidence` 的下一步应进入当前项目 Analysis。检查路由是否保留 project context。
- Agent tool retry 应生成新 run 并保留旧 run 历史。

### WorkflowPage / workflow APIs
- stage events/artifacts 必须通过真实 stageId/runId 归属，不得按时间或名称猜测。
- retry/dispatch 应服从状态机、依赖关系、幂等策略和审批要求。
- blocked approval 不得被普通 dispatch 自动批准。
- 处理 run 不存在、项目不匹配、events API 失败、stage 已变化、重复点击和并发请求。

## 阶段 D：建立 Workflow Stage ↔ Render Job 的真实关联（重点交付）

先确认当前代码是否已经存在等价可靠机制。若不存在，提出最小、可迁移的设计并实施。

要求：

1. 使用明确的结构化字段或关系表，不使用自由文本、标题匹配、时间戳猜测或“最近任务”推断。
2. 关系至少能表达 `projectId`、`workflowRunId`、`workflowStageId`、`renderJobId`，并有适当外键/索引/唯一性约束。
3. 在 render job 创建入口写入关联；确保事务一致性，或设计可靠的幂等补偿流程。
4. 明确失败、重试、取消、重复提交、stage invalidation、job 删除时关系如何处理。
5. 从 Workflow stage 能查到 Render Job 状态/详情；从 Task Center Render Job 能反查来源 run/stage。
6. 任何查询都必须校验 projectId，避免跨项目读取。
7. 迁移必须兼容已有数据；历史 job 没有关联时显示“无来源/历史任务”，不要猜测补链。
8. 为关联创建、双向查询、项目隔离、重复提交、重试/失败补偿和 migration 增加测试。
9. UI 沿用现有风格，在 stage 卡片和 Task Center 详情中提供真实链接/状态；不要为了显示而伪造数据。

如果架构上不能安全实现事务关系，先实现可审计的 outbox/补偿机制并说明一致性边界，不要留下“写一半”的关联。

## 阶段 E：多项目隔离与并发验证

至少使用两个独立项目 A/B 进行验证：

- A 启动一个持续运行的 workflow。
- 切换到 B，B 页面不得显示 A 的 runs、events、artifacts、Agent completion 或 Render Jobs。
- A 的迟到响应不得覆盖 B 的状态。
- 快速 A↔B 连续切换，检查轮询和请求竞态。
- A/B 分别启动 Agent 与 workflow 任务，检查 projectId 全链路一致。
- 在一个项目中失败/重试，另一个项目数据不能变化。
- 若可自动化，使用 deferred promise/fake timers 编写 stale response 回归测试；若做不到，提供 Electron 手工验收步骤。

## 阶段 F：失败恢复与结果回传

验证：
- Agent 工具失败后重新执行会创建新 run，旧 run 保留。
- workflow stage retry attempt 递增、旧 events 保留、旧 artifacts 不会被错误当作新结果。
- queued/paused run 可以恢复调度。
- 人工审批仍是显式人工动作。
- Agent completion message 每个 run 只写入一次。
- 结果消息包含准确状态、摘要、错误（如有）、run 标识及有效的下一步入口。
- 项目切换后，迟到结果不能写入新项目对话。
- 下一步 action 必须绑定当前 project context；若缺少前置条件，给出合理安全回退。

## 阶段 G：最终验收与提交

完成后：
1. 再跑 typecheck、相关定向测试、全量测试、production build。
2. 运行 Electron smoke test；尽可能执行真实项目切换、workflow dispatch/retry、产物读取与 Task Center 反查。
3. 更新交接文档，列出实际测试命令和结果。
4. 仅提交本次相关文件，提交到 `feat/agent-workbench-v0.3`。
5. 确认 PR #3 仍为 Open + Draft，绝不合并。
6. 汇报：
   - 代码审查发现
   - 改动文件与设计决策
   - migration/schema 变化
   - 真实测试命令、退出码与结果
   - 尚未解决的风险
   - Windows/Electron 人工验收步骤
   - commit SHA 和 PR 链接

## 绝对禁止

- 不得声称未运行的测试已通过。
- 不得通过跳过测试、弱化断言或删除测试来获得绿色结果。
- 不得伪造 stage 与 render job 的关联。
- 不得绕过审批、权限、风险等级或项目隔离。
- 不得把 render job 与 workflow stage 混为同一种实体。
- 不得重做现有 UI 或擅自改变产品交互方向。
- 不得合并 PR #3、推送 base branch 或发布。

**执行策略：先盘点和验证，再做最小必要修复；先证明数据关系，再实现 UI；每个重要结论都提供代码或测试证据。**
