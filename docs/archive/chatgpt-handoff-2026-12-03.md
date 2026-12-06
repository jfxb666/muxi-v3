# MUXI 交接说明（2026-12-03）—— P0–P4 批次 + 审查修复 + 转写超时埋点

> 一页纸。写给下一位接手的人或 AI 协作者。
> 本文所有数字都带测量日期；与代码冲突时以命令实测为准。
> 项目长期规则见根目录 `AGENTS.md`，AI 协作细则见 `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`。
> 配套的可直接粘贴提示词见 `docs/chatgpt-interactive-prompt-2026-12-03.md`。

## 1. 这次落地了什么

分支 `fix/muxi-review-remediations-v1`，两个提交：

| 提交 | 内容 | 规模 |
| --- | --- | --- |
| `4ed27ef` | P0–P4 五个工作面 + 自动调度审查修复 | 57 文件 / +6049 −169 |
| `bccf246` | 本地转写读取超时埋点，区分"读不到"与"没有数据" | 3 文件 / +192 −6 |

五个工作面（P0–P4）：

- **P0 只读 Agent 工具 + 用量指标**：`src/main/ai/agent-read-tools.ts`、`agent-metrics.ts`（104 行）。Agent 能只读查询项目/素材/候选，每次调用记一行指标。
- **P1 可撤销的写动作**：`src/main/ai/agent-action-journal.ts`（295 行）。Agent 的写操作先记台账，可逐条撤销；不允许直接落盘执行。
- **P2 策划质量门禁接入策划器**：`src/main/services/planning-quality-gate.ts`（185 行）+ `planning-quality-service.ts` + `story-batch-planner.ts`。策划产出先过门禁再进候选池。
- **P3 可选的工作流自动推进**：`src/main/workflows/auto-driver.ts`（420 行）。**默认关闭**，只有在设置页显式打开才起定时器。
- **P4 上手引导 + 跨机器迁移帮助**：`AgentStarterGuide.tsx`（91 行）+ `agent-starter-guide.ts`（66 行）+ `help-content.ts` 新增 `cross-machine-migration` 文章。

数据层新增三个迁移版本（只追加，未改旧版本）：**27**（agent 指标 / 台账）、**28**（批次质量报告 + `ending_candidate_id`）、**29**（`app_settings`）。最新为 v29。

## 2. 自动调度的安全边界（P3 是全批次风险最高的一块）

默认 `enabled: false`；只认布尔 `true`，字符串 `"true"` 不算；高风险阶段**永不自动批准**；失败即停 + 冷却；不自动重试；每轮有工作流数与阶段数上限；只推进既有工作流，不自动新建。

审查中改掉的 7 个缺陷（都在 `4ed27ef` 内，已修）：

1. **`saveAutoDriverConfig` 只改间隔会偷偷跑一轮生产工作流** —— 原每次保存都调 `startAutoDriver()`（内含立即推进）。改为仅 `false→true` 起定时器并补跑，已开启只 `armTimer()` 重排。
2. **关掉开关后本轮剩余 picks 仍在推进** —— 循环内每次 pick 前重读开关，关闭即 `break`。
3. **`no_progress` 空转刷审计表** —— 执行器未注册时 run 被置回 `paused`，原逻辑误判为 `advanced`、不进冷却，每 30 秒重选并写 2 条事件（约 5760 条/天）。新增 `countFinishedStages` 前后对比判 `no_progress` 并冷却。
4. **冷却基准用轮次开始时间** —— 长阶段失败会少给几分钟冷却。改为从失败时刻算。
5. **`cooldowns` 永不清理** —— 状态查询时顺手剪枝过期项。
6. **上手引导把有序列表序号当真实数据** —— 助手回 `1. … / 2. …` 就勾上第三步。`countCitedNumbers` 先剥 `1.` `2)` `- ` 与 `v3` `v1.2.0` 再计数。
7. **`runOnce` 提示吐英文枚举**（`stage_failed`）—— 加 `AUTO_DRIVER_SKIP_LABELS` 中文映射。

**只记录、未修**：`executor-registry.ts:100` 手动调 `dispatchWorkflowRun` 不传 `maxStages` 时，64 阶段护栏会 `throw` 而 run 留在 `running`，之后被自动调度判 `already_running` 永久跳过。现有短剧工作流只有 8 阶段，触不到；要改得动既有状态机语义，故留作已知缺陷。

## 3. 转写超时埋点（`bccf246`）

起因：e2e 里出现过一次 `p0b-visual` 42.7s 超时失败，页面显示「本地对白 0 段」。四组对照（单独跑 5.4s / 12 文件前缀 5.3s / 完整 71 用例 5.2s / 父提交 `7a38c2e` 独立 worktree 5.2s）**均未复现**；加压 6 个占满 CPU 的进程后 6.4s 通过。定性为 flaky，**根因未查明**。

追查 `seedDatabase` 时序后确认不是锁或迁移冲突：`seedDatabase()` 是同步函数，`new DatabaseSync` → `runMigrations` → 插入 → `finally { db.close() }` 全部完成才 `electron.launch`，两进程严格串行；seed 已写入 27/28/29，app 侧迁移只剩两条 PRAGMA 为 no-op。反证是失败快照里项目卡片、候选计数（待审 2 / 已批准 3）、导出计数都在，只有该素材转写为 0。

真问题在渲染层（`AnalysisPage.tsx`）：

- 原代码只在 `result.ok` 时 `setTranscripts`，**没有失败分支** → IPC 失败、请求未返回、确实没有转写，三者渲染成同一句「当前素材还没有本地转写」。
- 切换素材失败时不清空旧 `transcripts` → 面板显示**上一个素材**的对白（确定性缺陷，与负载无关）。

改动：

- 新增 `src/renderer/src/lib/ipc-timeout.ts`（74 行）：`invokeWithTimeout(label, call, { timeoutMs=8000, slowMs=1500 })`。超时抛 `IpcTimeoutError`（带 `label` / `elapsedMs` / `timeoutMs`），message 形如 `evidence.transcripts 请求超时：已等待 8123ms，上限 8000ms`，会直接进 UI 与 Playwright 快照。慢但成功只打 `[ipc-slow] … 用时 2600ms（阈值 1500ms）`。`pending.catch(() => undefined)` 吞掉超时后的迟到 rejection，避免冒 unhandled。
- 转写加载改四态 `idle / loading / ready / error`：请求前清空并置 `loading`；`!ok` 与 `catch` 都落 `error`；面板 meta 显示「读取中…／读取失败／N 段」，error 分支带 `data-testid="transcript-error"` 与重试按钮。

效果：下次再 flake，失败快照会直接区分是**超时**、**handler 报错**，还是**确实没有数据**。

## 4. 测试结论（唯一可信的完成标准）

| 项 | 命令 | 结果 | 测于 |
| --- | --- | --- | --- |
| 类型检查 | `npx tsc -b --noEmit` | **PASS**，exit 0，无输出 | `bccf246` |
| 单元测试 | `npx vitest run` | **PASS**，89 文件 / **572 用例全过**，17.58s | `bccf246` |
| 构建 | `env -u ELECTRON_RUN_AS_NODE npm run build` | **PASS**，renderer 517.34 kB | `bccf246` |
| 打包 | `electron-builder --win dir` 到独立目录 | **PASS** | `4ed27ef` |
| e2e 全量 | `npx playwright test`（35 文件） | **PASS**，119 用例，4.1m | `4ed27ef` |
| e2e 冒烟 | `p0b-visual.spec.ts -g "captures the six P0-B pages"` | **PASS**，6.0s | `bccf246` |
| **跨机器验收** | 另一台 Windows 11 + 剪映真机 | **NOT RUN** | — |

必须说清楚的三点：

1. e2e 全量 119 例是在 `4ed27ef` 上跑的；`bccf246` 之后只重跑了 `p0b-visual` 一条冒烟。想给 119 例盖章到 `bccf246`，得重跑一次全量。
2. **跨机器一律 `NOT RUN`**。判定口径：另一台电脑没有真机验收记录前，相关状态只能写 `NOT RUN`，不得用本机 PASS 代替。已知跨机器卡点：FFmpeg/FFprobe 需手工安装或配环境变量、whisper 二进制与模型被 Git 忽略、草稿库路径写死 `C:/Users/Administrator/…`、剪映 11.8 版本守卫、私有仓库 Token 无首次启动引导、素材绝对路径绑定。
3. 项目**没有 lint 脚本**，不要说"lint 通过"。

## 5. 状态词与提交纪律

沿用项目既有四态：`PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。

- `main` 落后于开发分支，**不要**从 `main` 推断当前能力。
- 2026-12-03 实测：分支 `fix/muxi-review-remediations-v1`，HEAD `bccf246`，**无 upstream，尚未推送远端**。开工先自己跑 `git status -sb` 与 `git rev-parse HEAD`，把实测值写进报告，不要抄本文。
- 禁止：`git reset --hard`、`git clean -fd`、`rebase`、`push --force`、自动 merge、覆盖未提交改动。
- 提交信息 Conventional Commits，一次提交一个主题。
- **跑完 e2e 必须清理截图**：playwright 会重写 `docs/**/screenshots/*.png`（约 155 张）并新增 c01 截图，提交前 `git checkout -- docs/` 并删掉新增的未跟踪截图，否则验收截图会混进功能提交。

## 6. 已知坑（会咬人的）

- `recoverInterruptedWorkflowRuns` 在启动时把遗留 `running` 阶段重置为 `pending`，UI 显示"应用重启中断，可安全重试"——设计行为，不是 bug。
- `artifact-store.ts` 里 `fs.rename` 冲突（EEXIST/EPERM）分支在 Windows/NTFS 上不可达（rename 会覆盖），只能作防御代码，不要挂测试期望。
- 维护中心的「已复用产物占比」= 带 `reusedFromRunId` 的引用数 ÷ 产物引用数，**不是**命中率，也不是时间窗性能指标。
- shell 带 `ELECTRON_RUN_AS_NODE=1`，跑 electron 相关命令必须 `env -u ELECTRON_RUN_AS_NODE`。
- electron-builder 重复打同一目录会被 safe-delete 护栏拦，需换新目录。
- Playwright 启动会清 `test-results/`，文件超 50 个触发批量删除护栏，需先手动移出。
- `.gitignore` 只有 `out/`，`out-*/` 构建目录（13 个）仍以未跟踪状态堆在工作区，**未修复**。

## 7. 尚未实现（不要声称已实现）

- 真实的业务执行器：OCR、音频分析、剧情理解、时长求解、剪映对接等 v0.7 内容——自动调度推进的是既有阶段，执行器注册表里没注册的阶段会走 `no_progress`。
- 缓存 hit/miss 遥测与趋势（缺真实执行器，凭空算就是造假）。
- 24 小时保留期可配置化；GC 令牌登记表持久化（现在在内存，主进程重启即失效）。
- 跨机器一键迁移（文档写了，工具没做）。

## 8. 建议的下一步

按风险与收益排序，选一个，不要同时开：

1. **给 `bccf246` 补一次 e2e 全量**（4 分钟成本），把 119 例重新盖章到当前 HEAD，消掉唯一一个"PASS 但不在同一提交上"的含糊点。
2. **把 `out-*/` 写进 `.gitignore`**，顺手清掉 13 个未跟踪构建目录。纯卫生，零风险。
3. **跨机器验收**：在另一台 Windows 11 上从零走一遍安装→导入→分析→导出，把 `NOT RUN` 变成有证据的 `PASS` 或 `FAIL`。这是当前最大的未验证面。
4. 修 `executor-registry.ts:100` 的 `maxStages` 护栏（会动状态机语义，需单独设计）。
