# ChatGPT 协作开发手册（MUXI Workbench v0.6.4）

> 本文件写给"通过 GitHub 读取代码、与人类结对开发"的 AI 协作者（ChatGPT / Codex / Claude 等）。
> 读完这一份就能安全改动本仓库。项目自身的长期规则见根目录 `AGENTS.md`；**滚动状态与里程碑台账见 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`**（本文档 §5 的状态快照是 2026-11-23 的历史记录，不再更新）。
>
> 2026-11-28 勘误：本文 §1 的核心链路、§2 的文件行数、§3 的分支说明、§4 的测试基线曾与实际代码不符，已按当日实测更正；今后凡是数字都必须带测量日期，否则以命令实测为准。

## 1. 这是什么项目

MUXI 是 **Local-first AI 短剧视频生产桌面软件**（Electron + React + TypeScript + SQLite）。

核心链路：素材导入 → 媒体探测 → 内容分析（含压缩关键帧视觉证据）→ 剧情知识图谱 → 候选与人审 → 整组策划 → **CEP 与双交付**（主交付为 `capcut-cli` 剪映草稿 + 多时间线装配 + 模板/片尾轨道；一等交付物含经 CEP 一致性 QA 校验的 MP4 成片，2026-12-06 对齐 SPEC-10 Q-02）。

- 主进程：`src/main/`（Node/Electron，直接碰 fs、SQLite、FFmpeg 子进程）
- 渲染进程：`src/renderer/`（React，**不允许**访问 Node/fs/DB/key）
- 桥：`src/preload/index.ts`（只暴露窄 API），IPC 契约在 `src/renderer/src/types/global.d.ts`
- 测试：`tests/`（Vitest，**2026-11-28 实测 76 文件 / 476 用例**；`e2e/` 为 Playwright 桌面用例，已纳入类型检查）
- 文档：`docs/`（含验收报告与 UI 截图基线）

关键文件与规模（改动前必读；行数为 2026-11-28 实测，会漂移，以 `wc -l` 为准）：

| 文件 | 职责 |
| --- | --- |
| `src/main/ipc/register-ipc.ts`（~1528 行） | 所有 IPC handler，三段式：zod 校验 → 调 service → `ok()/fail()` |
| `src/main/database/connection.ts` | 单例 `getDatabase()`，`userData/data/muxi.db`，打开即迁移 |
| `src/main/database/migrations.ts`（~940 行，最新 schema v25） | 全部 schema；**只许追加新版本，不许改旧 migration** |
| `src/main/database/transaction.ts` | `inImmediateTransaction()`（BEGIN IMMEDIATE + 回滚） |
| `src/main/workflows/contracts.ts` | zod 契约：workflow 定义/权限/风险/校验报告 |
| `src/main/workflows/artifact-store.ts` | SHA-256 内容寻址产物库、跨 run 缓存复用 |
| `src/main/workflows/artifact-lock.ts` | 进程级异步互斥（写入/复用/GC 串行） |
| `src/main/workflows/maintenance.ts` | 阶段失效（事务）、维护汇总、GC 预览令牌与执行 |
| `src/main/workflows/workflow-service.ts` | run/stage 状态机：create/claim/complete/fail/retry/recover |
| `src/renderer/src/pages/AgentPage.tsx` | Agent 工作台 + 维护中心（指标、阶段、GC 面板） |
| `src/renderer/src/lib/workflow-duration.ts` | 阶段耗时格式化（纯函数，有单测） |

## 2. 架构硬不变量（违反即返工）

1. **Renderer 零特权**：不 import `node:*`、不 `require`、不直接读文件/DB/密钥。一切经 preload → IPC。
2. **IPC 必须双向校验**：入参 zod 校验，出参 `ok()/fail()` 包装，不要新增"信任 renderer 传来的数量/路径/字节"的接口。
3. **Workflow 内核 domain-neutral**：`src/main/workflows/` 不得出现"短剧/剧本/分镜"业务概念；短剧规则只能放 `src/main/workflows/short-drama-batch/`。
4. **产物必须内容寻址**：`objects/<sha[0:2]>/<sha>.artifact`，`muxi-artifact://sha256/<64hex>`。不得降低 SHA-256、size、fingerprint、producerVersion、validator 的任何校验强度来"让测试过"。
5. **破坏性操作三重约束**：默认 dry-run；执行前由**主进程**重算目标集合并与服务端令牌比对；令牌单次使用 + 过期。参见 `maintenance.ts` 的 `previewWorkflowArtifactGc` / `executeWorkflowArtifactGc`（生产代码即范例，照它抄）。
6. **状态变更走事务**：多步写（尤其是"读-判断-写"）必须包在 `inImmediateTransaction` 里，禁止事务外读后再写。
7. **失败要如实**：异常不许吞、不许把 NOT RUN 写成 PASS、不许用占位数据宣称功能完成。
8. **模型无写权限**：AI 输出只能变成"建议 + 需人工确认的动作"，绝不能直接落盘执行。

## 3. 分支与 PR 纪律

- `main` 落后于开发分支，**不要**从 `main` 推断当前能力。
- **分支与 HEAD 不写死在本手册里**：开工先跑 `git status -sb` 与 `git rev-parse HEAD`，把实测值写进报告。2026-11-28 实测为分支 `fix/muxi-review-remediations-v1`、HEAD `6d8af50e517ab69deee07aa7b583b80eb84df74c`（无 upstream，领先 `feat/muxi-product-alignment-v1` 5 个提交）。
- PR #3（`feat/agent-workbench-v0.3` → `codex/provider-inline-verification`）与 PR #4 **必须保持 Draft，禁止合并**，由人类决定何时提升。远端 head 只能通过 `git fetch` 核对；本机无网络时标 `BLOCKED`，不得用本地分支推测远端。
- 提交前先 `git fetch` 并核对远程 HEAD；若他人已推送新提交，**停下来报告**，不要自行合并。
- 禁止：`git reset --hard`、`git clean -fd`、`rebase`、`push --force`、自动 merge、覆盖未提交改动。
- 提交信息用 Conventional Commits，例：`fix(agent): …`、`feat(workflow): …`、`docs: …`，一次提交一个主题。

## 4. 本地验证（唯一可信的完成标准）

Windows + Node v24.21.0 + npm 11.19.0：

```bash
npx tsc -b --noEmit      # 类型检查，必须 exit 0（已覆盖 src + tests + e2e）
npx vitest run           # 全量单元测试，2026-11-28 基线 76 文件 / 476 用例通过
npm run build            # tsc main + tsc preload + vite build
```

- 项目**没有 lint 脚本**，不要说"lint 通过"。
- 测试使用临时 `userData` + 临时 SQLite（`tests/helpers/workflow-fixture.ts` 已封装），禁止对真实用户库跑破坏性用例。
- Electron 真机验收需 `env -u ELECTRON_RUN_AS_NODE`，否则 electron 退化为 node；`userData` 用 `app.setPath("userData", …)` 指向临时目录。
- 报告结果必须给：命令、退出码、用例总数/通过数、失败原文。没跑就写 NOT RUN。

## 5. 当前状态快照（2026-11-23）

- 已完成的硬化（提交 `8f0afde`）：
  - GC 预览令牌绑定（digest/数量/字节，单次使用，120s，执行前重扫；集合变化或令牌失效则不删任何文件）
  - `invalidateWorkflowStageAndDependents` 全事务 + running 守卫 + 完整回滚（保留 `attempt`）
  - `claimNextWorkflowStage` 事务内条件更新，双 dispatcher 不会重复领取
  - 缓存指标改名 `reusedArtifactCount`，UI 文案"已复用产物 / 已复用产物占比"（**不是**命中率）
  - running 阶段耗时本地 1s tick，卸载/切项目清 timer
  - 新增真实 fs + SQLite 集成测试（artifact store / maintenance+GC / stage claim / duration）
- 详细证据与逐项 UI 验收状态：`docs/LOCAL_AGENT_V0.6.4_ACCEPTANCE_REPORT.md`
- 既有缺陷已修：`src/main/media/scene-detect.ts` 未定义 `outputPath`；`src/main/services/evidence-service.ts` 行类型缺 `asset_count`。

## 6. 尚未实现（不要声称已实现）

- 真实的 workflow **自动 dispatcher / 执行器**：目前失效后排队的阶段没有任何进程自动领取。
- OCR、音频分析、剧情理解、时长求解、剪映对接等 v0.7 执行器。
- 缓存 hit/miss 遥测与趋势（缺真实执行器，凭空算就是造假）。
- 24 小时保留期可配置化；GC 令牌登记表持久化（现在在内存，主进程重启即失效）。

## 7. 已知陷阱

- `recoverInterruptedWorkflowRuns` 在应用启动时会把遗留 `running` 阶段重置为 `pending`，UI 上表现为"应用重启中断，可安全重试"。这是设计行为，不是 bug。
- `artifact-store.ts` 里 `fs.rename` 冲突（EEXIST/EPERM）分支在 Windows/NTFS 上不可达（rename 会覆盖），只能作为防御代码，不要在它上面挂测试期望。
- 维护中心的 `已复用产物占比` = 带 `reusedFromRunId` 元数据的引用数 ÷ 产物引用数，不是时间窗性能指标。
- 截图基线在 `docs/*-screenshots/`，UI 改动后需重新生成并提交（图片文件较大，逐个确认，别整目录无脑覆盖）。

## 8. 和人类协作的方式

每轮任务请按此顺序输出，再动手：

1. 复述目标与验收标准（一句话）。
2. 列出要改的文件、依赖、风险（尤其是否触碰上面的不变量）。
3. 说明验证方式（跑哪几条命令、看什么结果）。
4. 实现，改动范围控制在声明的文件内。
5. 报真实结果（命令 + 退出码 + 用例数），失败就贴原文。
6. 更新相关文档，并给出一个最合理的下一步建议。

不确定的产品决策**不要替人类决定**：列出选项、影响、推荐，然后停下等确认。
