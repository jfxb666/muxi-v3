# 本地 Agent 执行任务：MUXI Agent × Workflow 联调、验证与 Render Job 关联

> **现在就开始执行本任务，不要只给建议或停留在分析报告。**  
> 目标是在现有实现上完成代码检查、修复、测试，并优先补齐 Workflow Stage 与真实 Render Job 的可追溯关联。

## 必须先读的项目交接文档

- [MUXI Agent × Workflow 工作台升级交接文档](../MUXI_AGENT_WORKFLOW_HANDOFF_2026-11-23.md)
- [PR #3：当前功能分支](https://github.com/jfxb666/muxi-v3/pull/3)

交接文档说明已提交功能、涉及文件、当前架构边界和待验收风险。不要重复实现已存在的功能；先核对代码，再补缺口。

## 当前仓库与分支约束

- 仓库：`jfxb666/muxi-v3`
- 工作分支：`feat/agent-workbench-v0.3`
- 已知代码基线：`8df527b6d62123fc1f94a972c520f00c6823b462`；远端可能已有后续文档提交，先 fetch 并检查最新 HEAD。
- PR #3 必须保持 **Open + Draft**。严禁合并、发布或改动 base branch。
- 不要 reset、clean、覆盖或 stash 用户已有未提交改动。发现工作区改动先保护并报告。
- 保留现有 Agent/Workflow UI，不做视觉重设计。
- 所有测试结果必须来自实际执行；没有运行就明确写“未运行”。

---

## 现在要做什么：按顺序执行

### 第 1 步：确认工作区和当前实现

执行并记录：

1. `git status --short`、`git branch --show-current`、`git rev-parse HEAD`。
2. `git fetch` 后检查本地分支与远端分支差异；不要强制重置。
3. 确认 PR #3 head 仍是当前功能分支。
4. 阅读上方交接文档，并检查：
   - `src/renderer/src/pages/AgentPage.tsx`
   - `src/renderer/src/pages/WorkflowPage.tsx`
   - workflow service、dispatcher、DB migrations、IPC、preload/global types
   - Render Job 的 schema、创建入口、查询接口、Task Center 页面
5. 输出简短现状清单：哪些功能已存在、哪些只有 UI 展示、哪些有数据库持久化和约束。

**不要在完成这一步前改代码。**

### 第 2 步：先跑基线检查，找出真实问题

从 `package.json` 和项目配置确认实际脚本，不要猜命令。依次执行：

1. TypeScript/typecheck。
2. Agent、Workflow、项目切换、artifact、Render Job 相关定向测试。
3. 全量 Vitest。
4. Production build。

记录每条命令、退出码、通过/失败数量和关键错误。先修复本分支当前代码存在的类型问题、回归问题、异步竞态和重复副作用；增加测试，不得删除或跳过测试来伪造通过。

### 第 3 步：优先补齐 Stage 与 Render Job 的真实关系（本轮核心开发任务）

当前交接文档明确指出：workflow stage 已有持久化的 `runId + stageId`、stage events 和 artifacts，但它与 Task Center 的 `render_jobs` 尚未建立可靠的显式关系。**这就是本轮优先要完成的结构性缺口。**

先追踪真实的 Render Job 创建链路，然后设计并实现最小、可靠的关联方案：

1. 使用结构化字段或关系表，至少能表达 `projectId`、`workflowRunId`、`workflowStageId`、`renderJobId`。
2. 加入适当外键/索引/唯一性约束，保证关联不能跨项目。
3. 在真正创建 Render Job 的服务入口写入关联；保证事务一致性，或使用可审计、幂等的 outbox/补偿机制。
4. 明确失败、重试、取消、重复提交、stage invalidation、job 删除时关联如何保留或更新。
5. Workflow stage 详情可查询真实 Render Job 状态和详情；Task Center 的 Render Job 详情可反查 workflow run/stage。
6. 历史 Render Job 没有来源关系时明确显示“历史任务/无关联”，绝不通过名称、时间戳或最近任务猜测。
7. 查询必须校验当前 `projectId`。
8. 增加 migration 和测试：新建关联、双向查询、项目隔离、幂等、失败补偿、重试、历史数据兼容。
9. 先写简短设计说明，再实施。若当前架构不支持安全的事务关联，采用 outbox/补偿并说明一致性边界；不要只在前端拼一个假 ID。

### 第 4 步：验证并修复 Agent ↔ Workflow 联动

- Agent 页面只展示当前项目 workflow runs。
- events、轮询、dispatch、retry 和 completion 回传都防止 stale response。
- 项目切换清理项目级状态；旧项目迟到响应不能覆盖新项目。
- Agent 终态消息每个 run 只写入一次，不能因 effect 重跑、轮询或组件重挂载重复追加。
- Agent 工具失败重跑创建新 Agent run，旧历史保留。
- Workflow stage retry 遵循状态机和依赖关系，attempt/events/artifacts 记录准确。
- queued/paused run 可恢复调度。
- blocked approval 必须由人工明确批准，普通 dispatch 不能绕过审批。
- `scan_project` 完成后进入当前项目 Assets；`prepare_local_evidence` 完成后进入当前项目 Analysis；路由必须保留正确项目上下文。
- 成功、部分成功、失败、取消的回传内容应准确，并包含有效下一步入口。

### 第 5 步：做双项目隔离测试

准备 Project A 和 Project B，至少验证：

1. A 启动长时间 workflow，切换到 B。
2. B 页面不能出现 A 的 runs、events、artifacts、Agent completion 或 Render Jobs。
3. A 的迟到响应不能覆盖 B 的页面状态或对话。
4. 快速 A↔B 切换时轮询和 events 请求不能串项目。
5. A/B 分别执行 Agent 和 workflow 任务，所有记录关联正确 projectId。
6. 在 A 中失败、重试或取消，不得改变 B 的任务和产物。

尽量使用 deferred promise/fake timers 增加自动化竞态测试；无法自动化的部分提供明确 Electron 手工验收步骤。

### 第 6 步：复测、更新文档并提交

1. 重跑 typecheck、定向测试、全量测试和 production build。
2. 尽可能启动 Electron，实测项目切换、workflow dispatch/retry、artifact 查看、Render Job 双向追溯和 Agent 结果回传。
3. 更新[交接文档](../MUXI_AGENT_WORKFLOW_HANDOFF_2026-11-23.md)，记录本轮改动和真实测试证据。
4. 仅提交本任务相关文件到 `feat/agent-workbench-v0.3`。
5. 确认 PR #3 仍然 Open + Draft，不得合并。

---

## 完成标准（必须逐项给结论）

- [ ] TypeScript 检查通过。
- [ ] Agent/Workflow 相关定向测试通过。
- [ ] 全量 Vitest 通过。
- [ ] Production build 通过。
- [ ] Electron smoke test 完成，或明确说明阻塞原因。
- [ ] Agent 能看到真实 workflow run、阶段状态、事件和产物。
- [ ] Workflow stage 与 Render Job 有真实、持久化、双向可查询的关联；若无法完成，必须列出具体阻塞和安全替代方案，不得声称已完成。
- [ ] Agent 和 Workflow 的失败恢复可用，审批边界未被绕过。
- [ ] 双项目切换和并发场景无数据串用。
- [ ] Agent 对话只收到一次正确终态回传，下一步入口准确。
- [ ] 交接文档已更新，PR #3 保持 Open + Draft。

## 最终汇报格式

1. **现状盘点**：原本已有的能力与实际缺口。
2. **本轮改动**：文件列表、核心设计、migration/schema 变化。
3. **Render Job 关联**：关联模型、写入时机、双向查询方式、幂等和补偿策略。
4. **测试证据**：每条真实命令、退出码、通过/失败数；未运行项目明确标记。
5. **双项目验证**：A/B 场景和结果。
6. **遗留风险**：未解决事项及原因。
7. **提交信息**：commit SHA、分支、PR 状态。

## 绝对禁止

- 不得重做现有 UI。
- 不得伪造 Stage 与 Render Job 关联。
- 不得绕过审批、权限、风险等级或项目隔离。
- 不得删除/跳过测试或弱化断言来制造绿色结果。
- 不得丢弃用户本地改动。
- 不得把未执行的测试写成通过。
- 不得合并 PR #3、推送 base branch 或发布。

**执行原则：现在开始按第 1 步到第 6 步推进。先盘点，再跑测试；优先补真实的 Stage ↔ Render Job 关联；随后完成双项目隔离与端到端验证。不要只输出计划，能安全实施的代码和测试要实际完成。**
