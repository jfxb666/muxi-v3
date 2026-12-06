# ChatGPT 交接提示词（2026-11-24）

> 用途：把 MUXI 当前开发状态交接给 ChatGPT 继续开发。直接把下文"提示词正文"整段发给 ChatGPT 即可。
> 仓库最新状态：`feat/agent-workbench-v0.3` @ `40bfcf7`（已推送远端）。

---

## 提示词正文

你是继续开发 MUXI 的工程师。MUXI（仓库 `jfxb666/muxi-v3`）是一个本地优先的 Electron + React + TypeScript + SQLite 短剧智能生产工作台。请基于以下最新状态继续开发。

### 0. 先读这些

1. `docs/MUXI_AGENT_WORKFLOW_HANDOFF_2026-11-23.md` —— 权威交接文档，已更新至 2026-11-24 状态（§9 工作流↔渲染任务关联、§10 UI 换肤记录、§10 末尾的下一阶段候选工作）。
2. `docs/prompts/LOCAL_AGENT_AGENT_WORKFLOW_INTEGRATION.md` —— 本阶段任务书。
3. 本提示词。

### 1. 当前分支与基线

- 工作分支：`feat/agent-workbench-v0.3`（PR #3，必须保持 Open + Draft，不得合并、不得推 base）。
- 最新提交：`40bfcf7`（docs 刷新），其前：`3c400d0`（UI 换肤）、`4796884`（stage↔render job 关联）、`6b7a314`（文档）。
- 全部已推送远端，工作树干净。

### 2. 已完成并验证的能力（不要重做）

1. **Workflow Stage ↔ Render Job 显式双向关联**（本阶段核心）：
   - migration 16 新表 `workflow_render_jobs`：`project_id`/`workflow_run_id`/`workflow_stage_id`/`stage_key`/`render_job_id`(UNIQUE)/`idempotency_key`，级联删除，partial UNIQUE 幂等索引。
   - `src/main/services/render-service.ts`：`startVariantRender`/`startRender` 接受可选 `workflow: { runId, stageId, idempotencyKey? }` 上下文，与 render job 在同一 `BEGIN IMMEDIATE` 事务内写入关联；幂等键命中直接返回既有任务。
   - `src/main/services/workflow-render-link.ts`：`listWorkflowRenderJobs`（stage→jobs 正向）、`getWorkflowLinkForRenderJob`（job→run/stage 反向），全部按 `project_id` 隔离，历史任务返回 null。
   - IPC：`muxi:workflows:stageRenderJobs`；`muxi:render:start` 与 `muxi:batches:startRender` 入参增加 `workflow` 字段；preload 已暴露。
   - UI：WorkflowPage 阶段卡片显示"关联渲染任务"（可点击跳任务中心 `?task=<jobId>`）；TasksPage 详情显示"来源工作流：〈run〉/ 阶段〈stageKey〉"（可跳回 `/workflow?workflowRunId=`），无关联显示"历史任务（无工作流阶段关联）"。
   - 测试：`tests/workflow-render-link.test.ts` 11 用例；Electron CDP 冒烟 16/16。
2. **UI 放映室暖色主题**（2026-11-24 换肤，勿推翻）：
   - 暖炭底 `#14110C→#241F16` + 琥珀 `#F0A63C` 主色 + 银蓝 `#A9B6C4`(AI) + 橄榄 `#A3C255`(成功) + 朱陶 `#E4604E`(错误)。
   - 实施在 `src/renderer/src/styles/theme.css`（token + Tailwind v4 调色板变量）与 14 个 tsx 的硬编码色重映射。只换肤不改布局交互；旧原型 `docs/design-demos/dir-*.html` 保留。
3. **验证基线（全部真实执行通过）**：`npm run typecheck` exit 0；`npm run test`（vitest）60 文件/362 用例全过；`npm run build` exit 0。

### 3. 架构纪律（重要）

- stage task 与 render job 的关联只能通过 `workflow_render_jobs` 表与 `workflow-render-link.ts` API 读取；禁止用名称/时间戳/最近任务推测关联，禁止前端拼假 ID。
- 未来任何新的 render job 创建入口必须在创建事务内写关联（复用 `linkRenderJobInTransaction`）。
- 所有 IPC handler 沿用 `validate(zod schema)` + `withTrustedSender` 模式（见 `src/main/ipc/register-ipc.ts`）。
- 查询一律按 `project_id` 隔离；跨项目资源一律拒绝（错误文案："工作流不属于当前项目"等）。
- 人工审批（blocked-approval 阶段）不可被 dispatch 绕过。

### 4. 下一阶段候选工作（按优先级）

1. **渲染接线（P1，最推荐先做）**：当前 `short-drama.batch-edit` 工作流本身还不创建 render job。把"组合编排/导出"阶段真正接入 render job 创建入口（`startVariantRender`/`startRender`），并在创建时传入 `workflow` 上下文，让"机制就绪"的关联默认产生。参考 `src/main/workflows/short-drama-batch/workflow.ts` 与 `src/main/services/render-service.ts`。
2. **并发与边界验证**：双项目（A/B）快速切换的 stale response 防护、项目删除/run 不存在/请求失败边界、Agent 终态消息不重复追加（React effect 重跑/轮询/重挂载）。相关守卫模式见 AgentPage 的 `*Sequence` ref 与 `activeProjectIdRef`。
3. **审批流复测**：blocked-approval 人工确认体验与不可绕过性。
4. **性能观察**：任务中心 2.5s 与工作流 3s 轮询在多项目多任务下的开销。

### 5. 验证要求（每次改动后必须）

```
npm run typecheck   # 必须 exit 0
npm run test        # vitest，60 文件/362 用例基线，只能增加不能减少
npm run build       # 必须成功
```

Electron 实测提示：本环境启动 Electron 需去掉 `ELECTRON_RUN_AS_NODE` 环境变量（`env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --disable-gpu --disable-crashpad-reporter dist/main/index.js`），再用 Playwright/CDP 连 `http://127.0.0.1:9333` 验证。`_electron.launch` 在受限环境可能无法启动，属环境限制，不算代码问题。

### 6. 汇报要求

- 每项测试报告真实命令、退出码和结果摘要；未运行的明确标注"未运行"。禁止伪造测试结果。
- 完成后汇报：commit SHA、改动文件清单、测试证据、遗留风险、人工验收步骤。
- 提交信息用 conventional commits（feat/fix/docs/style/test/chore）。

### 7. 第一步

请先：拉取 `feat/agent-workbench-v0.3` → 通读 §0 的两份文档 → 运行 §5 三条验证命令确认基线 → 输出你对"渲染接线"（候选工作 1）的实施计划，等确认后再动代码。
