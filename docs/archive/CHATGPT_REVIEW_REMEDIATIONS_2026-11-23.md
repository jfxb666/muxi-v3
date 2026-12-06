# MUXI v0.6.4 独立复核后的修复记录

- 日期：2026-11-23
- 分支：`feat/agent-workbench-v0.3`
- 本记录只描述代码变更和静态核对结果，不替代 Windows 本地验收报告。
- PR #3 继续保持 Draft；本次没有合并 PR。

## 修复内容

### 1. 将单主进程约束落实到 Electron 启动入口

`src/main/index.ts`

- 在应用设置 userData 路径后调用 `app.requestSingleInstanceLock()`。
- 未取得锁的重复进程直接退出，不初始化数据库、IPC、Artifact Store 或窗口。
- 已运行实例接收 `second-instance` 并聚焦已有窗口；macOS 无窗口时重建窗口。
- 这使 Artifact Store / GC 所依赖的进程内 mutex 与“单个 Electron 主进程共享 userData”的前提相匹配。

尚需 Windows Electron 双启动实测，确认第二次启动能退出并聚焦既有窗口。

### 2. 将阶段失效影响范围预览移到主进程

文件：
- `src/main/workflows/maintenance.ts`
- `src/main/ipc/register-ipc.ts`
- `src/preload/index.ts`
- `src/renderer/src/types/global.d.ts`
- `src/renderer/src/pages/AgentPage.tsx`

新增 `previewWorkflowStageInvalidation({ runId, stageId })` 和 `muxi:workflows:previewInvalidateStage` IPC。主进程从数据库中读取 stage definition，在即时事务内校验 run/stage 的 running 状态并计算传递下游。Renderer 不再自行复制依赖闭包算法，只展示后端返回的阶段 ID。预览会签发 2 分钟有效的一次性令牌，令牌绑定 run、stage 和持久化阶段定义摘要；执行时在同一即时事务内重新核对摘要与影响范围。依赖定义在确认前发生变化、令牌过期或令牌重放，均拒绝写入并要求重新预览。

### 3. 隔离项目切换时的维护数据和异步响应

`src/renderer/src/pages/AgentPage.tsx`

- Workflow summary 和 GC preview 均带有所属 projectId；界面只展示当前项目的数据。
- 项目切换时清空旧 summary、preview、选中 run 和维护通知。
- 使用 request sequence 和当前 projectId ref 拒绝过期请求响应。
- 旧项目请求不会因晚返回而覆盖新项目的维护数据。

### 4. GC 对部分删除失败如实报告

`src/main/workflows/maintenance.ts`、`src/renderer/src/pages/AgentPage.tsx`

- GC 结果增加 `partial` 状态和 `failed` 计数。
- `ENOENT` 视为候选对象已不存在；权限或 I/O 等其他 unlink 错误计入失败数。
- UI 分开显示实际删除数、失败数和实际释放字节，不再将部分失败显示成完整成功。

## 新增测试

`tests/workflow-maintenance.test.ts` 增加：

- 从持久化 stage definitions 计算权威失效闭包。
- 任一 stage running 时拒绝失效预览。
- 令牌过期时不删除文件。
- unlink 返回 EACCES 时返回 partial，保留未能删除的对象。
- 混合删除成功/失败时精确报告 removed、failed 和 reclaimedBytes。
- 缓存复用与 GC 并发时，已被 Artifact Store 引用的缓存对象保持可读。
- 阶段失效预览后依赖定义改变时拒绝执行，且不改变阶段/产物；重新预览返回新的影响范围。
- 阶段失效预览令牌一次性消费，重放被拒绝。

测试均使用项目既有临时 userData / 临时 SQLite fixture。

## 验证状态与未解决事项

**本次代码修改由 GitHub 远程提交完成；我没有 Windows 本地运行环境，因此没有执行修改后的 typecheck、Vitest、build 或 Electron 手工验收。** 新增测试目前是待本地运行的测试，不得视为 PASS。

需要本地 Agent 继续验证：

1. `npx tsc -b --noEmit`
2. `npx vitest run`
3. `npm run build`
4. Windows Electron 双实例启动、窗口恢复和关闭流程。
5. 维护中心项目快速切换与旧请求延迟返回场景。
6. destructive GC 的 partial 失败 UI 和真实确认路径（使用 disposable userData）。

仍未实现的功能包括 workflow 自动 dispatcher / 执行器及可恢复的执行入口、缓存 hit/miss 遥测、可配置 GC 保留期和持久化 GC token registry。现有 workflow service 提供阶段 claim/complete/fail/retry/recovery 内核，但尚未提供将具体阶段映射到受控 executor 的 dispatcher；不能把它标为完整 Workflow Runner。此次修复不将这些未实现功能标为已完成。
