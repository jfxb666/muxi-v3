# MUXI v0.6.4 本地代理复核与验收报告

- 报告时间：2026-11-23（本机本地时区）
- 执行者：本地代理（在隔离 git worktree 中完成，未触碰用户原工作区）
- 任务书基准 HEAD：`a09d22587c2f786b6fd2febc93f70956c72b8a95`（执行前已通过 GitHub API 与本地 `git rev-parse` 双向核实）

## 1. 环境信息

| 项目 | 值 |
| --- | --- |
| 操作系统 | Windows（x64） |
| Node.js | v24.21.0 |
| npm | 11.19.0 |
| git | 2.56.0.windows.2 |
| Electron | 35.7.5（devDependency，验收时真实启动） |
| TypeScript | 5.6.3 |
| Vitest | 3.2.7 |
| 分支 | `feat/agent-workbench-v0.3` |
| 基线提交 | `a09d22587c2f786b6fd2febc93f70956c72b8a95` |
| 包版本 | `muxi-v3` 0.2.2（`package.json` 未改动） |

工作区隔离说明：所有改动落在独立 worktree `D:\zcode workspace\muxi-v3-v064`（由 `git worktree add` 从远程 `feat/agent-workbench-v0.3` 创建）。用户原工作区 `D:\zcode workspace\muxi -v3\muxi-v3`（分支 `codex/provider-inline-verification`，含 88 个未提交 PNG 修改）全程未被写入、未被切换分支、未被 stash/reset/clean。为让 worktree 可运行，`node_modules` 以 junction 指向原工作区的安装结果（两分支 `package.json`/`package-lock.json` 完全一致）。

网络说明：本机 `github.com` DNS 被污染（解析到 20.205.243.166，连接超时），GitHub 访问通过 `git -c http.curloptResolve=github.com:443:140.82.114.3` 完成；`api.github.com` 正常。

## 2. 复核结论（基线）

- 任务书要求的 v0.6.4 代码与文档在 `a09d2258` 上确实存在：`src/main/workflows/`（artifact-store、artifact-lock、maintenance、workflow-service、contracts、executor-registry）与 `docs/agent-workbench-v0.6.4.md` 均已合入该分支。
- 基线状态下 P1-1（GC 确认未与服务端候选集合绑定）、P1-2（缺真实 fs+SQLite 集成测试）、P1-3（指标文案近似"命中率"）、P1-4（running 阶段耗时冻结）、P1-5（失效非事务、claim 无并发保护）五项缺陷全部复现确认。
- 另发现两处阻塞构建的既有缺陷（与任务书无关但阻断本次全部验证）：`src/main/media/scene-detect.ts:110` 引用未定义变量 `outputPath`（TS2304），`src/main/services/evidence-service.ts:58` 行类型缺少 `asset_count`（TS2339）。
- 另有两处既有测试在基线 HEAD 上失败，属于实现与测试期望不一致，已按测试表达的契约修正实现（见 3.7）。

## 3. 代码变更

### 3.1 P1-1 GC 预览与服务端令牌绑定

`src/main/workflows/maintenance.ts`
- 新增 `previewWorkflowArtifactGc()`：在 artifact 互斥锁内扫描对象库，返回 `{ scanned, orphaned, removed, bytes, digest, token, expiresAt }`。`digest` 为排序后的 `<sha256>:<size>` 行拼接再取 SHA-256，由主进程计算，renderer 无法构造。
- 新增 `executeWorkflowArtifactGc({ token })`：锁内取令牌并立即作废（单次使用），再重扫候选集合；令牌未知/已用/过期 → `status: "expired-preview"` 且不删任何文件；`digest`/`orphaned`/`bytes` 与令牌不一致 → `status: "stale-preview"` 且不删任何文件，两种情况都返回新预览；一致才逐个候选再执行 `SELECT 1 FROM workflow_artifacts WHERE sha256=?` 复查后 `unlink`，累计真实 `removed`/`reclaimedBytes`。
- 令牌有效期 120 秒，最多保留 32 个未使用令牌，超出按最早签发淘汰。
- 删除旧的 `collectUnreferencedWorkflowArtifacts({ dryRun })`（其 dry-run 语义由 `previewWorkflowArtifactGc` 承接）。GC 默认仍为 dry-run：只有显式令牌才能触发删除。

`src/main/ipc/register-ipc.ts`（`:674` 起）、`src/preload/index.ts:104`、`src/renderer/src/types/global.d.ts:97`
- `artifactGcPreview` 返回上述预览结构。
- `artifactGcRun` 的入参由 `{ confirm: true }` 改为 `{ confirm: true, token: string(1..512) }`，renderer 传来的 count/bytes 一律忽略。

`src/renderer/src/pages/AgentPage.tsx`
- 确认弹窗以服务端预览的数量与字节为准，按钮在缺少令牌时禁用。
- 按服务端 `status` 反馈：`deleted` 报告实际清理数量与实际释放字节；`stale-preview` 明确"集合已变化、未删除任何文件、请按新预览重新确认"；`expired-preview` 提示令牌过期或被使用过。执行后重新加载预览。
- GC 面板显示令牌有效期与"确认前会重新校验候选集合"。

### 3.2 P1-2 真实集成测试

新增 `tests/helpers/workflow-fixture.ts`（每例独立临时 `userData` + 临时 SQLite，`vi.mock("electron")` 仅提供 `app.getPath("userData")`），以及三组集成测试文件，覆盖任务书列出的并发、跨 run 共享、失效隔离、保留期、dry-run、异常后锁释放、SQLite 失败、重复提交一致等场景（清单见第 5 节）。所有破坏性用例只在 `os.tmpdir()` 下的临时目录与临时数据库中执行。

### 3.3 P1-3 缓存指标口径

- `getWorkflowMaintenanceSummary` 的 `cacheReuseCount` 更名为 `reusedArtifactCount`（SQL 别名同步）。
- UI 文案由「缓存复用」「复用占比」改为「已复用产物」「已复用产物占比」，并附 title 说明该值来自 `reusedFromRunId` 元数据、不是命中率。
- 未新增 hit/miss 遥测（真实执行器尚未接入，凭空计算会臆造数据）。

### 3.4 P1-4 阶段耗时实时刷新

- 新增 `src/renderer/src/lib/workflow-duration.ts`：`formatWorkflowStageDuration(stage, now)` 纯函数，无效/缺失起始时间返回 "—"，已结束阶段固定，起始晚于结束返回 "—"。
- AgentPage 仅在有 running 阶段时启用本地 1 秒 tick（不查 SQLite、不整项目刷新），依赖 `[maintenanceHasRunningStage, projectId]`，cleanup 清理 timer，切项目重建；已有间隔不会被重复创建。

### 3.5 P1-5 失效事务原子性与 claim 并发

`src/main/database/transaction.ts`（新增）提供 `inImmediateTransaction(db, fn)`：`BEGIN IMMEDIATE` → fn → `COMMIT`，异常时 `ROLLBACK` 后再抛出。

`invalidateWorkflowStageAndDependents`
- 全部读取（run、stages）、running 守卫、依赖闭包、artifact 引用删除、阶段重置、run 状态更新、审计事件，均在同一 `BEGIN IMMEDIATE` 事务内完成；不再有事务外读取造成的 TOCTOU。
- 拒绝条件：run 不存在；run 状态为 `running`；任一受影响阶段为 `running`；reason 非 1–1000 字符；阶段不存在。
- 重置只清 `status`/`started_at`/`finished_at`/`error`/`validation_json`，保留 `attempt`。
- 异常（含审计触发器失败）完整回滚，事件序列不产生重复行。

`claimNextWorkflowStage`
- 领取改为在同一类即时事务内执行，并以条件更新保护，两个 dispatcher 并发时只有一个能成功；失败方不会把阶段重复置为 running。

### 3.6 附带修复（阻塞构建）

- `src/main/media/scene-detect.ts:110`：删除引用未定义 `outputPath` 的清理语句（该分支原本在任务取消时会抛 `ReferenceError`）。
- `src/main/services/evidence-service.ts:58`：查询结果类型补 `asset_count`，与真实 SQL 列一致。

### 3.7 附带修复（既有测试与实现不一致）

- `src/renderer/src/pages/AgentPage.tsx`：AI 助手图标内联色 `rgba(163,91,255,...)` 改为既有 token `var(--step-dot-bg)`/`var(--step-dot-border)`（`theme.css:1036` 已定义）。`tests/shared-visual-tokens.test.ts` 禁止页面内联该调色板，且其他页面已是同样用法。
- `src/main/workflows/contracts.ts`：`validateWorkflowDefinition` 将循环检测提前到"依赖顺序"检查之前，使真实环被报告为"循环"而不是"必须排在其依赖之后"。`tests/workflow-contracts.test.ts:15` 期望前者。
- 说明：以上两处是修改实现以满足既有测试表达的契约，并非放宽或删除测试；校验强度未下降（仍拒绝重复 ID、无效依赖、顺序违规与环）。

### 3.8 明确的非变更

- 未实现 OCR/音频/剧情/时长求解/剪映等 v0.7 执行器；未引入任何自动 dispatcher。
- 未降低 SHA-256、size、fingerprint、producerVersion、validator 的任何要求。
- 未修改任何既有 migration，未新增 migration 版本。
- Workflow 内核仍为 domain-neutral，短剧规则仍留在 `src/main/workflows/short-drama-batch/`。
- 模型输出未获得任何本地写权限；`get_project_status` 仍只读。

## 4. 命令结果

工作目录：`D:\zcode workspace\muxi-v3-v064`（Windows，pwsh/git-bash）

| # | 命令 | 开始 | 结束 | 退出码 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 1 | `node --version` | 13:07:12 | 13:07:12 | 0 | v24.21.0 |
| 2 | `npm --version` | 13:07:12 | 13:07:12 | 0 | 11.19.0 |
| 3 | `git rev-parse HEAD` | 13:07:12 | 13:07:12 | 0 | a09d22587c2f786b6fd2febc93f70956c72b8a95 |
| 4 | `npx tsc -b --noEmit` | 13:07:13 | 13:07:18 | 0 | 无诊断（约 5s） |
| 5 | `npx vitest run` | 13:07:19 | 13:07:26 | 0 | 55 个测试文件 / 332 个用例全部通过（约 7s） |
| 6 | `npm run build` | 13:07:27 | 13:07:34 | 0 | tsc main + tsc preload + vite build 成功；仅 chunk >500kB 警告（约 7s） |
| 7 | lint | — | — | NOT RUN | `package.json` 无 `lint` 脚本，项目未配置 linter |

失败并修复过的运行（保留记录，避免只报最终绿灯）：
- `npx tsc -b --noEmit` 首轮 exit 1，4 处 TS2322/TS2769 源自本次新增测试中 `stored.sha256` 的 `string | undefined`，已用本地常量断言修正后复跑 exit 0。
- `npx vitest run` 曾有一次在紧接编辑后的运行中报 2 failed（`tests/workflow-service.test.ts` 约第 91 行附近），随后连续 4 次全量运行均为 332/332 通过，未能复现；已记录为遗留风险 P3（见第 7 节）。

## 5. 新增与扩充测试

| 文件 | 用例数 | 覆盖 |
| --- | --- | --- |
| `tests/helpers/workflow-fixture.ts` | 辅助 | 临时 userData/SQLite 夹具、project/run/stage/artifact 播种、对象根路径 |
| `tests/workflow-artifact-store.integration.test.ts` | 8 | 对象落盘与引用行/URI、跨 run 同内容单对象双引用、同 key 覆盖、跨 run 复用写 `reusedFromRunId`、损坏对象拒绝复用、引用校验（uri/size/存在性）、6 并发写单对象、临时文件清理与 import 失败后锁可用 |
| `tests/workflow-maintenance.test.ts` | 18 | 原 2 例纯函数闭包；失效：单阶段、全闭包、unknown 阶段、非法 reason、run 为 running 拒绝、存在 running 阶段拒绝、审计触发器失败时完整回滚、`reusedArtifactCount` 且不再暴露 `cacheReuseCount`；GC：预览不删、令牌删除并报 `reclaimedBytes`、令牌重放为 `expired-preview`、集合变化为 `stale-preview`、24 小时保留、被引用对象受保护、预览后新增引用转为 `stale-preview`、GC 与写入并发后对象仍在 |
| `tests/workflow-service.test.ts` | 8 | 首阶段领取、双 dispatcher 不重复领取、依赖未完成不领、unknown/terminal run 拒绝、高风险需批准流程、完成需已持久化产物、完成事件序列（run.created/stage.started/stage.completed）、requiresValidation 缺 PASS 拒绝 |
| `tests/workflow-duration.test.ts` | 5 | 缺失/非法起始时间、已结束阶段固定、running 阶段随时间递增、结束早于开始、非法 now |
| `tests/workflow-artifact-lock.test.ts` | 2（既有） | 互斥顺序、抛错后释放 |

测试不等待真实 24 小时：保留期用例通过把临时对象文件 `mtime` 回拨到 48 小时前构造，避免长时间睡眠。

## 6. Electron 手工验收

真实启动 Electron 35.7.5 主进程并对 `#/project/<id>/agent` 页面采样（同一 `userData` 种子、同一 1424×835 视口、同一深色主题，Before/After 各一次）。启动时需 `env -u ELECTRON_RUN_AS_NODE`，否则本机会话环境中的 `ELECTRON_RUN_AS_NODE=1` 会让 electron 二进制退化为 node。

| # | 验收项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 指标文案为"已复用产物 / 已复用产物占比"，页面不出现"缓存命中率" | PASS | `after-agent.png`（Before 为"缓存复用 / 复用占比"） |
| 2 | running 阶段耗时每秒递增 | PASS | 观测 1 分 37 秒 → 3.2s 后 1 分 40 秒；Before 冻结在 1 分 35 秒 |
| 3 | 已结束阶段耗时固定 | PASS | 前后两次采样均为 1 分 40 秒 |
| 4 | GC 面板显示候选数量、预计字节、24 小时保留期 | PASS | `after-maintenance.png`：扫描 1 个对象 · 预计释放 25 B · 24 小时保留期 |
| 5 | GC 面板显示预览令牌有效期与"确认前会重新校验候选集合" | PASS | `after-maintenance.png`：预览令牌 有效至 13:07:08 …（Before 无此行） |
| 6 | 破坏性确认按钮在有候选与令牌时可用 | PASS | 同截图按钮为可用态 |
| 7 | 点击确认后真实删除与陈旧/过期分流 | NOT RUN（真机未点击） | 该路径由 8 例 GC 单测在临时目录覆盖；为避免在验收数据库上执行不可逆删除未点击 |
| 8 | 阶段失效"重置并排队"交互（prompt/confirm） | NOT RUN（真机未点击） | 后端事务、running 守卫与回滚由 8 例单测覆盖；页面按钮在 run 有 running 阶段或维护请求进行中时禁用（`AgentPage.tsx:566`） |
| 9 | 后端独立拒绝 running 的失效请求 | PASS | 单测（run.running 与 stage.running 两种拒绝文案） |
| 10 | downstream 依赖闭包由后端返回 affected IDs | PASS | 单测断言返回数组内容；前端仅展示返回值 |
| 11 | 字段缺失/时间戳非法的安全回退 | PASS | 5 例 `workflow-duration` 单测（"—"），未真机造脏数据 |
| 12 | 切换项目清理上一项目的 summary/preview 与 timer | NOT RUN | 需要连续交互采样；当前 timer 由 `[maintenanceHasRunningStage, projectId]` 依赖与 cleanup 保证，未在真机上做跨项目切换实测 |
| 13 | 空状态（无 run / 无产物）渲染 | NOT RUN | 未构造空数据库截图；代码路径未改动 |
| 14 | run 下拉在多 run 时可辨识 | NOT RUN | 验收库仅播种 1 个 run |
| 15 | 渲染进程控制台无错误 | PASS | Before/After 两次采样 `consoleErrors` 均为空 |

截图位置（仓库外临时目录）：`C:\Users\Administrator\AppData\Local\Temp\opencode\muxi-ui\out\` — `before-agent.png`、`after-agent.png`、`before-maintenance.png`、`after-maintenance.png`、`before-projects.png`、`after-projects.png`。

关于 After 截图中"错误: 应用重启中断，可安全重试"：这是主进程启动时 `recoverInterruptedWorkflowRuns` 对遗留 running 阶段写入的历史行，本次改动未触碰该逻辑，Before 同样存在。

## 7. 尚存风险

P0（阻断发布）：无。

P1：
- GC 令牌登记表在内存中，主进程重启即失效（表现为 `expired-preview`，行为安全）；多主进程/多实例部署需要改为持久化登记。
- 破坏性 GC 的真机点击路径本次未实测（第 6 节第 7 项），仅有单测证据。

P2：
- `findReusableWorkflowArtifactUnlocked` 在 `fs.rename` 冲突（EEXIST/EPERM）时的分支在 Windows 上实测不可达（NTFS 的 rename 会覆盖目标），该分支无法用真实文件系统覆盖，只能保留为防御性代码。
- 缓存复用仍是"引用计数"口径，缺少真实执行器后才有意义的 hit/miss 遥测；当前不推算、不展示衍生百分比（占比是复用引用数 ÷ 产物引用数，已在文案中说明）。
- 阶段耗时 tick 在页面隐藏时仍每秒触发 setState（开销极小，未做 `visibilitychange` 优化）。

P3：
- `tests/workflow-service.test.ts` 曾出现一次 2 例失败、随后 4 次全量运行未复现；怀疑与编辑后残留旧 `dist`/`node_modules/.vite` 缓存相关，未定位到根因。
- 任务书列出的 v0.7 执行器、自动 dispatcher、缓存命中率遥测均未实现（按任务书要求不在本轮范围）。

## 8. 后续建议

1. 引入真实 workflow dispatcher 后，把 GC 的 `reclaimedBytes` 与实际磁盘占用做对账，验证长期无泄漏。
2. 将 24 小时保留期改为可配置策略，并在 UI 标注当前策略来源。
3. 为令牌登记表补一个"最近使用时间"维度，便于诊断 renderer 端确认弹窗长时间停留的场景。
4. 在 CI 上固定 `npx tsc -b --noEmit` + `npx vitest run` + `npm run build` 三段，并补 `lint` 脚本（当前项目未配置）。
5. 把第 6 节第 7、8、12、13、14 项的交互路径补成 Playwright 端到端用例，避免长期依赖手工验收。

## 9. 边界与安全声明

- 未删除用户工作区任何文件；未执行 `git reset --hard`、`git clean -fd`、`rebase`、`force push`、自动合并。
- 未覆盖原工作区的 88 个未提交 PNG 修改（原工作区分支与 HEAD 保持 `codex/provider-inline-verification` / `2e60b68`）。
- 未删除真实 Electron `userData`、真实数据库、素材或 Artifact Store 对象；所有破坏性测试只在 `os.tmpdir()` 的临时目录与临时 SQLite 上执行；Electron 验收使用 `app.setPath("userData", ...)` 指向独立临时目录。
- 未通过关闭校验、删除测试或放宽类型使测试通过。
- PR #3 保持 Draft 状态，未合并。
