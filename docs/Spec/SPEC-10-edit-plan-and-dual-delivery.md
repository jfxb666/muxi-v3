# SPEC-10 — CEP（Canonical Edit Plan）与 MP4 / 剪映双交付技术规格

- **状态**：`NOT RUN`（本文件为技术 SPEC 初稿，2026-12-03 提交；**未实施**，等产品负责人审阅）
- **优先级**：P0（决定 MUXI 能否从"草稿生成器"变成"剧情剪辑专家 + 双交付"）
- **编写 / 测量日期**：2026-12-03（Asia/Shanghai）
- **基线**：分支 `fix/muxi-review-remediations-v1`，HEAD `78954b878e9c55d6f5f314af985fa227f37112ea`（2026-12-03 15:39:03）
- **本文件的责任源地位**：`docs/Spec/SPEC-10…` 是「CEP 数据契约 + 双交付执行契约 + 一致性 QA + v30 schema 建议」的唯一工程责任源。产品范围仍归 `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`，滚动状态仍归 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`，长期规则仍归 `AGENTS.md`。
- **本轮范围**：只做盘点和出 SPEC。**不写业务代码、不改 UI、不改 workflow 状态机、不执行 migration、不改 `AGENTS.md`。**

---

## 0. 一页结论（TL;DR）

1. 现有系统的真实形状是「一个 workflow run → 10 个 stage → `jianying_projects` artifact」，**时间线语义只存在于 `variant_segments(start_ms/end_ms)` 与剪映适配器的 `cursorMs` 累加里**，没有单一机器可读的「剪辑意图」文档。这是"剧情剪辑专家"和"双交付"都做不动的根因。
2. 推荐引入 **CEP（Canonical Edit Plan）**：一份**不可变、内容寻址、纯语义（不含时间线绝对位置、不含绝对路径）**的 JSON 文档，作为 MP4 与剪映草稿的**唯一共同输入**。两个交付物是同一个 CEP 的**两个投影**，不是两条流水线。
3. 推荐 **`edit_plans` 薄表 + `delivery_jobs` 双目标（`mp4` / `jianying`）+ 复用既有 `render_jobs` / `qa_reports` / `approvals` / 剪映适配器**，而不是把双输出塞进同一个 workflow stage（方案 C 被否，理由见 §5）。
4. 时间语义必须是**整数毫秒 + 半开区间 + 派生时间线位置**，帧与微秒只出现在投影层，且换算用**整数有理数运算**（§9）。
5. 一致性 QA 对 MP4 是**帧级可信**，对剪映只能做到**结构级 + CLI 级**（剪映 11.x 草稿加密不可回读，`docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md:40`）。这个不对称必须在 SPEC 里写明，不能在验收里假装对等（§13.5）。
6. 附录给出可直接落地的 v30 DDL、11 个新 IPC channel、30 条单测用例、验收命令与状态判定表。

---

## 1. 背景与输入

### 1.1 用户本轮书面要求（原文要点，视为任务基线）

> 「现在开始执行 MUXI 剧情剪辑专家升级任务。」「本轮必须产出正式技术 SPEC。」「SPEC 必须明确数据契约、版本管理、时间语义、双输出任务状态、部分成功、幂等重试、崩溃恢复、一致性 QA、数据库 migration、IPC 影响面和测试验收标准。」「请比较可行技术方案，说明推荐方案和理由，并区分已经确认的决策、代码事实、工程建议和待我确认的问题。」

门禁（用户明确列出，本 SPEC 全程遵守）：不重复询问 PRD 已确认的产品决策；不写业务代码；不改 UI / workflow 状态机 / migration；不覆盖工作区现有改动；SPEC 完成后停止等审阅；未经批准不得进入实施计划；实施计划获批后才允许 TDD。

### 1.2 指定输入的不可达取证（**必须如实记录**）

用户要求先读 GitHub 分支 `docs/muxi-story-editing-prd-handoff-2026-12-03` 上的两份文档：

- `docs/product/MUXI_PRODUCT_UPGRADE_PRD_STORY_EDITING_EXPERT_2026-12-03.md`
- `docs/product/MUXI_LOCAL_AGENT_HANDOFF_STORY_EDITING_EXPERT_2026-12-03.md`

2026-12-03 实测结论：**本轮无法读取**。取证：

| 探测 | 结果 |
| --- | --- |
| `curl https://github.com/jfxb666/muxi-v3` | HTTP code `000`（TCP 不通） |
| `git fetch --all` | `Recv failure: Connection was reset` |
| `gh` CLI / `~/.git-credentials` / `GITHUB_TOKEN` | 均不存在 |
| gh-proxy.com、ghproxy.net、cdn.jsdelivr.net 取 raw 文件 | 返回 GitHub 原生 404 |
| `api.github.com/repos/jfxb666/muxi-v3` | 404（私有或已改名，**无凭据不可读**） |
| 本地两个 clone（`muxi-v3`、`muxi-v3-v064`）、`muxi-handoff-2026-11-30.bundle` | 均无该 docs 分支 |
| 全盘 `*STORY_EDITING*` | 0 命中 |

因此本 SPEC 的**产品侧基线**只能来自三处，并逐条标源：

1. 用户本轮书面要求（`用户本轮要求`）；
2. 仓库内既有责任源（`AGENTS.md`、`docs/product/*`、`docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`）；
3. 代码实测（`代码事实`，带 `文件:行号`）。

PRD 原文中可能已确认、但本地无从核实的点，统一进 §21 待确认问题列表，并在 §2 明确标注哪些判据是**代 PRD 暂定**的。**本 SPEC 不假装读过两份文档。**

### 1.3 三类标记约定（贯穿全文）

| 标记 | 含义 |
| --- | --- |
| `【决策】` | 已有权威来源（用户本轮要求 / AGENTS.md / 既有责任源）明确规定，本 SPEC 不重开讨论 |
| `【事实】` | 2026-12-03 在本地代码或实测输出中可直接验证，附 `文件:行号` 或命令 |
| `【建议】` | 工程判断，需要评审但不需要产品决策 |
| `【待确认 Q-nn】` | 只有产品负责人能裁决，见 §21 |

---

## 2. 术语与「剧情剪辑专家」的可测判据

| 术语 | 定义 |
| --- | --- |
| **CEP** | Canonical Edit Plan：一份不可变、可哈希、纯语义的剪辑计划 JSON（§7） |
| **spec** | CEP 内承载全部语义的子对象；规范序列化后取 sha256 即 `specSha256`（§8.4） |
| **envelope** | CEP 的身份与审计外壳（planId / planVersion / createdAt / createdBy / derivedFrom） |
| **Delivery** | 一个 `(CEP, target)` 的交付任务，`target ∈ {mp4, jianying}` |
| **Delivery Key** | `sha256(specSha256 \| profileDigest \| target)`，幂等唯一键（§11） |
| **部分成功** | 同一 CEP 的两个 target 一个终态 `succeeded`、另一个 `failed`/`cancelled`（§10.3，**派生值不落库**） |
| **一致性 QA** | 拿 CEP 当期望值去校验产物（MP4 / 草稿），以及两个产物互相校验（§13） |
| **投影** | 由 CEP 单向派生出渲染器输入或草稿时间线；投影不反向修改 CEP |

「剧情剪辑专家」不是营销词，本 SPEC 把用户要的能力落成 6 条可测判据（**其中 D3/D4 依赖 PRD，见 Q-03**）：

| ID | 判据 | 现状 |
| --- | --- | --- |
| D1 | 一条成片的片段序列由「选起点 + 选终点 → 连续展开」决定，中间不自由拼接 | `【事实】` SPEC-09 已实现（`continuous-range.ts`、v26 `variant_segments.asset_id`） |
| D2 | 成片时长可控（批次 `duration_min_sec`/`duration_max_sec`） | `【事实】` `batches` 表 + `variant-validator` |
| D3 | 同一 CEP 能同时产出**帧级可校验的 MP4** 与**可被剪映打开的草稿**，两侧段序/段数/时长一致 | **缺失**，本 SPEC 定义 |
| D4 | 任一交付物失败/中断不得污染另一个，且可单独重试到收敛 | **缺失**，本 SPEC 定义 |
| D5 | 交付结论机器可判（PASS/FAIL/BLOCKED/NOT RUN），不允许"渲染完了就算成功" | 部分具备（`src/main/media/qa.ts` 14 项），缺 CEP 对照 |
| D6 | 全部产物可溯源到源素材时间码（`assetId + srcInMs + srcOutMs`） | 部分具备（`variant_segments`），草稿侧只到侧车 |

---

## 3. 现状盘点（代码事实）

### 3.1 数据层

`【事实】` `src/main/database/migrations.ts` 共 1040 行，**最新版本 v29**（`app-settings`，:974-990）；`runMigrations` 在 :992 起，`PRAGMA journal_mode = WAL`。

| 表 | 行号 | 与本次相关的关键列 |
| --- | --- | --- |
| `projects` | :14-21 | `root_path`（项目根，唯一绝对路径来源） |
| `assets` | :23-42 | 时长/分辨率/fps/文件大小探测结果 |
| `clips` | :44-56 | `asset_id` + `start_ms`/`end_ms` |
| `render_jobs` | :58-73 | `status`、`progress_stage`、`progress_percent`、`error_code`、`ffmpeg_command`、`checkpoint_ref`；v2 :203-204 追加 `variant_id`/`batch_id`；v5 :278 追加 `pause_requested` |
| `task_events` | :75-86 | 任务事件流 |
| `qa_reports` | :88-95 | `overall_status`、`checks`(JSON)、`ruleset_version` |
| `candidates` | :130-147 | 候选片段（人审对象） |
| `batches` | :150-168 | `target/min/max_count`、`duration_min_sec`/`duration_max_sec`、`quality_threshold`、`dedupe_threshold`；v25 :879-887 追加 `max_hook_reuse`/`max_ending_reuse`；:957 `quality_report` |
| `variants` | :171-182 | `strategy_type`、`title`、`hook`、`synopsis`、`status`、`plan_status`；:962 `ending_candidate_id` |
| `variant_segments` | v26 重建 :894-912 | `asset_id`(可空) + `candidate_id`(可空) + `order_index` + `role` + `start_ms`/`end_ms` |
| `variant_plan_versions` | :258-267 | `version` + `segments`(JSON) + `UNIQUE(variant_id, version)` ← **现有最接近 CEP 的东西：只存"哪几段"，不存样式/音频/交付规格，且以 variant 为锚而非不可变计划** |
| `export_records` | :364-376 | 导出记录 |
| `approvals` | v2 建表 :194-201；v11 `approval-qa-binding` :394-410 加 `qa_report_id`/`invalidated_at` | QA 门禁绑定 |
| `workflow_artifacts` | v12 建表 :450-462；v14 `workflow-artifact-integrity-cache` :511-534 加 `stage_config_hash`/`producer_version`/`size_bytes`/`verified_at` + `idx_workflow_artifacts_unique_key`（:524-525） | artifact key 唯一 + 复用索引 |

时间戳风格统一 `TEXT NOT NULL DEFAULT (datetime('now'))`（`【事实】` :19-20 等），新增表沿用。

### 3.2 服务层

| 能力 | 位置 | 现状 |
| --- | --- | --- |
| 变体渲染启动 | `render-service.ts:190` `startVariantRender` | 幂等：同 `(run, stage, idempotencyKey)` 复用既有 job（:197-206 → `workflow-render-link.ts:87`） |
| 渲染执行 | `render-service.ts:507` `executeRender` | 逐段 ffmpeg；`cancel:595` / `pause:648` / `resume:704` / `retry:774` |
| 单 clip 导出 | `export-service.ts:95` `exportRender` | 单 job → 单文件 |
| QA | `src/main/media/qa.ts:412` `runQaChecks` | **14 项**：`file_exists/file_size/decodable/duration_match/resolution_min/audio_present/black_frames/audio_level/audio_peak/silence/subtitle_safe_margin/shot_continuity/join_integrity/media_scan` |
| 剪映草稿生成 | `jianying-adapter.ts:492` `createNativeJianyingDrafts` | 调 `capcut-cli 0.36.0`（:10）编译 + `lint` + `version`；草稿库根由 `resolveJianyingDraftsDir():258` 硬编码平台路径 |
| 时间线规格 | `jianying-adapter.ts:67` `buildCapcutTimelineSpec` | **`cursorMs` 累加**计算 start/duration，秒为单位写出；片尾/模板各自独立轨；**不写字幕轨**（:97-100） |
| 多时间线装配 | `src/main/workflows/short-drama-batch/multi-timeline-assembler.ts:150` `validateMultiTimelineDraft` / `:278` `assembleMultiTimelineDraft` | 结构校验 + 单草稿多时间线 |
| 草稿侧车 | `jianying-adapter.ts:234-246` `DraftSidecar`（`schemaVersion:2`、`workflowRunId`、`sourceFingerprint`、`timelines[{timelineId,name,variantId,durationUs}]`、`capcutCliVersion`、`status: created_pending_lint\|ready\|lint_failed`） | 落 `.muxi-workflow.json`（:377）；这是**剪映侧唯一可回读的 MUXI 元数据** |
| 失败草稿清理 | `jianying-adapter.ts:359` `removeFailedDraftDirectory` | **直接删除目录**（与 AGENTS.md §6「不擅自删除」存在张力，见 Q-12） |

### 3.3 workflow 内核

`【事实】` `src/main/workflows/contracts.ts:2-21`：

- `risk ∈ {read_only, local_write, media_write, external}`
- `permission ∈ {project.read, asset.read, evidence.read, artifact.write, media.process, draft.write, network.call, shell.execute}`
- run 状态 `queued|running|paused|completed|completed_with_errors|failed|cancelled`
- stage 状态 `pending|ready|running|completed|failed|blocked|skipped`
- `WorkflowValidationReport { status: PASS|FAIL, validator, version, checkedAt, checks[] }`

`【事实】` `short-drama-batch/workflow.ts:3-18` 十阶段：`inventory → ocr → audio-index → story-understanding → duration-solver → audio-snap → validate-iterate → draft-build → jianying-export → human-review`；**workflow description 原文「不渲染、不导出成片」（:5）**。

`【事实】` `src/main/workflows/workflow-service.ts`：`claimNextWorkflowStage:86`、`completeWorkflowStage:127`、`failWorkflowStage:153`、`retryFailedWorkflowStage:168`、`recoverInterruptedWorkflowRuns:185`（启动时把遗留 `running` 重置 `pending`）、`pauseWorkflowRun:210`。

### 3.4 Artifact 层

`【事实】` `src/main/workflows/artifact-store.ts`：`writeWorkflowArtifact:108`、`importWorkflowArtifact:118`、`findReusableWorkflowArtifact:161`、`getWorkflowArtifactFilePath:164`、`computeWorkflowSourceFingerprint:64`、`computeWorkflowStageConfigHash:58`；内容寻址 `objects/<sha[0:2]>/<sha>.artifact`，`muxi-artifact://sha256/<64hex>`（`docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` §2）。剪映产物 key 为 `jianying_projects`，`src/main/workflows/short-drama-batch/executors.ts:759-800` 写入，:753-758 校验草稿数==变体数、:803-825 产出 6 条 validation id（`native-count`/`multi-timeline`/`lint`/`version-guard`/`outro-track`/`template-track`）。

### 3.5 IPC / preload

`【事实】` `src/main/ipc/register-ipc.ts` 1641 行、**158 个 handler**；命名 `muxi:<group>:<action>`；`withTrustedSender:82` 统一包裹 `assertTrustedIpcSender`。preload 暴露 **33** 个命名空间（2026-12-03 实测 `src/preload/index.ts`；早期稿误记 34 且清单漏 `developerAgent`）（projects/assets/scan/clips/render/tasks/system/providers/agent\*/ai/workflows/workflowAuto/candidates/evidence/storyKnowledge/packaging/templates/outros/batches/approvals/exports/quality/reports/backup/diagnostics/update/dialog/shell）。新增 channel 会把 158 变成 169（§15.1 共 11 个），**文档里"158 handlers"的数字必须带测量日期更新**（§22）。

### 3.6 能力矩阵（针对双交付的缺口）

| 需求 | 现状 | 判定 |
| --- | --- | --- |
| 机器可读的单一剪辑意图 | `variant_segments` + `variant_plan_versions`，缺样式/音频/交付规格 | **半具备** |
| 时间语义统一 | 源 ms（`variant_segments`）→ 秒（capcut spec）→ µs（sidecar、assembler）；三套换算散落在两处 | **缺失** |
| MP4 作为一等交付 | `render_jobs` 可渲，但**任何入口都只按 variant/clip 渲，没有"按 CEP 渲"**；QA 无 CEP 期望值 | **缺失** |
| 双交付任务状态 | 只有 `render_jobs` 单链 + workflow stage 状态；无 per-target 状态 | **缺失** |
| 部分成功 | 无 | **缺失** |
| 幂等 | workflow 层 `(run, stage, idempotencyKey)` ✅；交付层无 | **半具备** |
| 崩溃恢复 | workflow run/stage ✅（:185）；草稿目录侧车有 `created_pending_lint` 但**无启动扫描**；MP4 有 pause/resume 但**无重启自愈** | **半具备** |
| 一致性 QA | 14 项媒体检查 + 草稿结构校验 ✅；缺 CEP↔产物对照、缺跨输出对照 | **半具备** |

---

## 4. 新旧产品责任源冲突分析

冲突判定标准：**同一事实出现在两处且结论不同**。下表每行给出「以谁为准」的建议，但**只有产品负责人能批准改责任源**（AGENTS.md §2「文档冲突时不要自行猜测」）。

| # | 冲突点 | 旧责任源（原文位置） | 新要求来源 | 影响 | 建议裁决 |
| --- | --- | --- | --- | --- | --- |
| **C1** | 交付物到底是剪映草稿还是「草稿 + MP4 双交付」 | `AGENTS.md` §1：「交付物是剪映草稿，**不是 MUXI 自己渲染的 MP4**。本地渲染只用于预览、校验和兜底」；同句见 `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md:12` | `用户本轮要求`：SPEC 必须定义「MP4/剪映双交付」 | **最高**。若 MP4 升为一等交付物，AGENTS.md §1 与 Handbook §1 的核心链路表述都要改，且 `render_jobs` 的地位从"预览/兜底"变成"交付产物"，连带影响 QA 门禁与验收口径 | `【待确认 Q-02】` 必须先裁决。本 SPEC 采用「MP4 = 一等交付物，但仍不取代草稿作为主交付」的中间解释（§7.1 `delivery` 段），若裁决为"MP4 仍是兜底"，§10/§13 的 mp4 target 降级为可选产物，其余不变 |
| **C2** | "不以 MP4 为当前交付目标" | `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md:39`：「不以 MUXI 渲染最终 MP4 作为当前交付目标」 | 同上 | 与 C1 同源，但它是**产品范围**责任源，修订需产品负责人签字 | 随 C1 一起裁决 |
| **C3** | workflow 是否允许产出成片 | `src/main/workflows/short-drama-batch/workflow.ts:5` description：「不渲染、不导出成片」 | 双交付要求在 workflow 内驱动 MP4 | 代码里的契约文字，改它属于改 workflow 契约（本轮**不改**） | `【建议】` 实施阶段的第一个 commit 就应更新该 description 并同步 `docs/workflows` 说明；本轮只登记 |
| **C4** | 剪映侧能力是否可用 | `docs/chatgpt-handoff-2026-12-03.md:101`：「OCR、音频分析、剧情理解、时长求解、**剪映对接**等 v0.7 执行器未实现」 | 代码事实：适配器早已存在（`jianying-adapter.ts:492`）且 roadmap M4 已机器 PASS | **版本漂移**（旧交接文档没跟上代码）。后果：若按旧文档做计划会误判"从零开始" | `【建议】` 以 roadmap:35 与代码为准，旧交接文档标注"剪映对接已落地，描述过期" |
| **C5** | 剪映 11.8 能否写入 | roadmap:35 记「产品路径在本机仍被 F1 版本守卫挡住（`write_guard=refuse`），探针靠 `--force-write` 写入」 | 双交付要求"用户点一下就能拿到草稿" | 若版本守卫拒绝，jianying target 常态 `BLOCKED`，双交付在真实机器上退化为单交付 | `【待确认 Q-08】` 是否把 `--force-write` 暴露为用户显式选项（现在 `safety.forceWrite=false`，`executors.ts` 固定值） |
| **C6** | 一组多少条 / 多长 | `MUXI_IMPLEMENTATION_GAP_AND_TASKS.md:25`「一组 10–20 条、2–8 分钟」；`batches` 表有 `min/max_count`、`duration_min/max_sec` | 本轮未提 | 影响 CEP 校验的时长/条数上下限 | `【事实】` 以 DB 列运行期值为准，SPEC 校验只读 `batches` 行，不硬编码 10–20/2–8 |
| **C7** | 草稿失败目录能否删 | `AGENTS.md` §6「不应未经用户确认删除原始素材」；`jianying-adapter.ts:359` `removeFailedDraftDirectory` 直接删目录 | 崩溃恢复要求"不丢用户可恢复的东西" | 现有实现会删**我们自己刚建的**失败草稿目录（不是用户素材），风险可控但与"隔离而非删除"不一致 | `【待确认 Q-12】` 建议改为"移到 `._muxi_quarantine/` 并记录"，需产品确认是否接受磁盘增长 |

**不冲突但需澄清**（避免以后被当成冲突）：`MUXI_DUAL_MODE_UX_SPEC.md:56-57`「剪映草稿交付需要独立版本，不覆盖历史导出」「不把快速生产描述为已实现一键全自动交付」——与本 SPEC 的"每 CEP 每 target 独立 job、不覆盖历史"完全一致，**作为设计约束吸收**（§10.1、§8.2）。

---

## 5. 可行技术方案比较

### 方案 A — 在现有 `variants` / `variant_segments` 上加列

做法：给 `variants` 加 `style_json`、`audio_json`、`delivery_json`，渲染与草稿都从这三列读。

- 优点：改动最小，无新表，`variant_plan_versions` 已有版本机制可借用。
- 致命缺陷：① 三列各自可变，无法表达"这一版计划是一个不可分割的整体"；② 无法对**内容**做哈希（多列分别序列化顺序不稳定）；③ 一个 variant 的渲染/草稿产物无法反查"当时用的是哪一版语义"；④ 样式改动会**原地改写**历史，违反「剪映草稿交付需要独立版本，不覆盖历史导出」（`MUXI_DUAL_MODE_UX_SPEC.md:56`）。
- **否决。**

### 方案 B — CEP 文档 + 薄关系表 + 双 target delivery（**推荐**）

做法：`spec` 子对象承载全部语义 → 规范序列化 → `specSha256`；`edit_plans` 只存身份/版本/哈希/状态；`delivery_jobs` 每个 `(plan, target)` 一行；MP4 复用 `render_jobs`，剪映复用 `jianying-adapter` 并新增 `draft_exports` 记录。

- 优点：① 单一语义源，天然可哈希 → 幂等键稳定；② 历史不可变（只 INSERT 新 planVersion，不 UPDATE 语义）；③ 两个 target 独立状态机 → 部分成功自然成立；④ 复用度最高（既有 `render_jobs`/`qa_reports`/`approvals`/artifact/适配器全不动协议）；⑤ 崩溃恢复边界清晰（§12）。
- 代价：新增 3 张业务表（`edit_plans`/`delivery_jobs`/`draft_exports`）+ 1 张事件表（`delivery_events`）+ 1 个可空外键；CEP 需要一层校验器；时间线位置必须派生（不能存，否则又成双真源）。
- **推荐。**

### 方案 C — 双输出作为同一 workflow run 的兄弟 stage（`render-mp4` + `jianying-export`）

做法：在 10 阶段 workflow 里并列两个交付 stage，各自 `media_write` / `draft.write`。

- 优点：不用新表，状态机现成，UI 已有 stage 视图，`recoverInterruptedWorkflowRuns` 免费拿到恢复。
- 致命缺陷：① workflow stage 的粒度是"一批"（`draft-build` 一次出 N 条），**无法表达"这一条 MP4 成了、那条草稿失败了"**，部分成功无处安放；② 两个 stage 的重试粒度是整批，重试 MP4 会连带重跑草稿；③ `render_jobs` 与 workflow stage 已经是两层，再加一层 target 语义会把 `workflow-render-link` 的三元幂等键扩成四元，历史数据无法迁移。
- **否决**（但保留"在 workflow 内**触发** delivery"的形态，见 §16.1）。

### 方案对比表

| 维度 | A 加列 | **B CEP+双 job** | C 双 stage |
| --- | --- | --- | --- |
| 语义单一真源 | ✗ | ✓ | 部分（stage 内各自持有一份） |
| 内容哈希 / 幂等键 | ✗ | ✓ | ✗ |
| 历史不可变 | ✗ | ✓ | 部分（artifact 不可变，但无 plan 概念） |
| 逐条部分成功 | ✗ | ✓ | ✗（整批粒度） |
| 崩溃恢复复杂度 | 中（无边界） | 低（job 状态机 + 扫描） | 低（复用 run 恢复）但语义错 |
| 代码改动面 | 小 | 中（+3 表、+11 IPC、+校验器） | 中（+2 stage、link 键扩维） |
| 与既有责任源一致性 | 差 | 好（帧/µs 换算集中到投影层） | 差（`workflow.ts:5` 契约冲突） |
| 可回滚性 | 差（列污染） | 好（新增表可留空、feature flag 关闭） | 中 |

---

## 6. 推荐架构总览

```
                     ┌──────────────────────────────┐
                     │  planner / human review      │  （不改）
                     │  variant_segments → 候选段    │
                     └──────────────┬───────────────┘
                                    │ compile
                                    ▼
                    ┌────────────────────────────────┐
                    │  CEP (immutable, sha256)        │  edit_plans
                    │  spec: sources/segments/        │  status: draft→validated→locked
                    │        style/audio/captions/    │
                    │        outro/template/delivery  │
                    └────────┬───────────────┬────────┘
                    project │               │ project
                   ┌────────▼───────┐   ┌───▼─────────────────┐
                   │  MP4 projector  │   │  JianYing projector │
                   │  frames + AAC   │   │  µs timelines       │
                   └────────┬───────┘   └───┬─────────────────┘
                            │               │
                   delivery_jobs(target=mp4) delivery_jobs(target=jianying)
                            │               │
                   render_jobs → output  draft_exports → 草稿库
                            │               │
                            └──────┬────────┘
                                   ▼
                         consistency QA（§13）→ 通过才 succeeded
```

责任边界（`【建议】`）：

| 层 | 职责 | 禁止 |
| --- | --- | --- |
| CEP 编译器 | 把 planner 产出 + 用户选择 + 交付档案编译成 `spec` | 不得写入时间线绝对位置、不得写绝对路径、不得读环境 |
| 校验器 | schema → 语义 → 素材存在性 → 预算（4 层，§7.7） | 不得回写 `spec` |
| 投影层 | ms → 帧/µs，产出渲染器/适配器入参 | 不得反向修改 `spec`，不得改变段序 |
| 执行层 | `render_jobs` / `capcut-cli` | 不得自行判定成功（成功由 §13 决定） |
| 汇总层 | 派生 aggregate（部分成功） | 不得把 aggregate 落库 |

---

## 7. 数据契约：CEP

### 7.1 顶层结构

```jsonc
{
  "schemaVersion": 1,                    // CEP 契约版本（整数，单调）
  "envelope": { ... },                   // 身份与审计（§7.1.1），不参与 specSha256
  "spec": { ... }                        // 全部语义（§7.1.2），参与 specSha256
}
```

#### 7.1.1 `envelope`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `planId` | string | ✓ | `plan_<26 base32>`，创建时生成 |
| `planVersion` | int ≥1 | ✓ | 同 `variantId` 下单调 +1（§8.2） |
| `createdAt` | string | ✓ | ISO-8601 UTC；**不参与哈希** |
| `createdBy` | string | ✓ | `story-batch-planner@<ver>` / `human:<operator>` |
| `derivedFrom` | object | ✓ | `{ batchId, variantId, plannerVersion, sourceFingerprint, planVersionOfVariantPlan? }`；用于溯源，不参与哈希 |
| `supersedesPlanId` | string\|null | | 被本版取代的 plan |

#### 7.1.2 `spec`

| 段 | 必填 | 说明 |
| --- | --- | --- |
| `sources` | ✓ | 参与本次剪辑的素材清单（§7.2） |
| `segments` | ✓ | 有序片段（§7.3），**只含源区间，不含时间线位置** |
| `style` | ✓ | 画布、轨道、色彩（§7.4） |
| `audio` | ✓ | 音频策略（§7.5） |
| `captions` | ✓ | 字幕策略（§7.6） |
| `outro` | null | 片尾（独立轨） |
| `template` | null | 模板（整条覆盖轨） |
| `delivery` | ✓ | 双交付规格（§7.7） |

#### 7.1.3 `spec.outro` / `spec.template` / `role="outro"` 的关系

早期稿只有"片尾/模板"键名，没有字段表，实施者无法写校验器。契约定为：

| 字段 | 类型 | 必填 | 不变量 |
| --- | --- | --- | --- |
| `kind` | enum | ✓ | `asset`（项目内素材）或 `library`（`outro_library`/模板库行） |
| `assetId` | string | `kind=asset` | 必须存在于项目 `assets` |
| `libraryId` | string | `kind=library` | 必须存在于 `outro_library` / 模板库 |
| `relPath` | string | `kind=asset` | 项目相对路径，禁绝对路径（I11） |
| `assetSha256` | string(64hex) | `kind=asset` | 内容哈希（L3 校验） |
| `durationMs` | int | ✓ | `outro`：参与 `expectedDurationMs`（I2）；`template`：只用于循环铺满 |
| `loop` | bool | `template` | v1 只允许 `true`（不足即循环、末份裁剪；对照 `jianying-adapter.ts:133-141`） |
| `displayName` | string | | 仅轨道名/UI 用，不参与哈希 |

**H1 互斥**：`spec.outro != null` 时，`segments[]` 中**不得**出现 `role="outro"`；需要片尾段但无独立轨时，用 `role="outro"` 的普通段表达（落主轨）。两者同时出现 → `rejected`（I9）。
**H2 轨序**：`style.tracks` 只是名义标签，实际层级以适配器 push 顺序为准——`main` 先 push（`jianying-adapter.ts:103`）、`outro` 次之（:112）、`template` 最后（:148），注释「Last track = topmost overlay」（:147），即 **template 是最上层覆盖轨**。

### 7.2 `sources[]`
| 字段 | 类型 | 必填 | 不变量 |
| --- | --- | --- | --- |
| `assetId` | string | ✓ | 项目内唯一；重复即拒收（I7） |
| `assetSha256` | string(64hex) | ✓ | 内容哈希，跨机器可校验 |
| `relPath` | string | ✓ | **项目相对路径**（相对 `projects.root_path`），禁止绝对路径（I11） |
| `durationMs` | int | ✓ | 探测值；段尾不得超过它（I3） |
| `width`/`height` | int | ✓ | 探测值 |
| `fpsNum`/`fpsDen` | int | ✓ | 有理帧率（`30000/1001` 精确表达 29.97） |
| `hasAudio` | bool | ✓ | 无水印素材在 `audio.mode=source` 下必须为 true |

### 7.3 `segments[]`（有序）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `index` | int | ✓ | 必须 `0..n-1` 连续（I1） |
| `role` | enum | ✓ | `hook`\|`body`\|`ending`\|`outro`（与 `variant_segments.role` 对齐） |
| `assetId` | string | ✓ | 必须存在于 `sources`（I7） |
| `srcInMs` | int | ✓ | ≥0，半开区间左端 |
| `srcOutMs` | int | ✓ | > `srcInMs` 且 ≤ `sources[i].durationMs`（I3） |
| `continuity` | enum | ✓ | `continuous`（与上一段同一素材且首尾相接、无空洞）\| `hard_cut`（跨素材或跳切） |
| `audioMode` | enum | ✓ | `source`\|`mute`；v1 不允许 `speed≠1`、不允许变调（I5） |
| `speed` | number | | 默认 `1`；v1 **只允许 1**（I5）。字段预留是为 v2 支持变速时不破 schema（I5 判定读该字段，而不是靠"字段不存在"） |
**关键设计决定**：`spec.segments` **不含** `timelineStartMs`。时间线位置由 §9.3 派生，且只出现在投影产物里。这是避免"C1 双真源"的硬约束。

### 7.4 `style`

```jsonc
"style": {
  "canvas": { "width": 1080, "height": 1920, "fpsNum": 30, "fpsDen": 1 },
  "fill": "blur" ,                       // fit|blur|pillarbox
  "tracks": { "main": 0, "outro": 1, "template": 2 }   // 数字越大越靠上；template 为最上层覆盖轨（H2；与 jianying-adapter.ts:103/112/148 一致）
}
```

约束：`fpsNum/fpsDen` 必须落在白名单 `{24/1, 25/1, 30000/1001, 30/1, 50/1, 60000/1001, 60/1}`（I6）；`canvas` 必须让 `width/height` 为偶数（h264 `yuv420p` 要求）。

### 7.5 `audio`

```jsonc
"audio": {
  "mode": "source",          // source|normalize
  "targetLufs": -16,         // mode=normalize 时必填
  "sampleRate": 48000,
  "channels": 2,
  "gapToleranceMs": 5        // 段间允许的无音频空洞（见 §9.6）
}
```

### 7.6 `captions`

```jsonc
"captions": {
  "mode": "oversight_only",  // burned_in|oversight_only|none
  "source": "ocr",           // ocr|manual
  "segments": [ { "startMs": 0, "endMs": 1800, "text": "…" } ]   // 时间线相对
}
```

`【事实】` 剪映适配器**不写字幕轨**（`jianying-adapter.ts:97-100`）。因此 `mode=burned_in` 在 `jianying` target 上必须被判为**不可满足**：校验器在 target 级降级时产出 `checks[]` 项 `captions_not_supported_for_target`（级别 `warn`，不阻断），MP4 target 照常烧字幕。此不对称写进 §13.2。

### 7.7 `delivery`（双交付规格）

```jsonc
"delivery": {
  "profileVersion": 1,
  "mp4": {
    "container": "mp4", "videoCodec": "h264", "crf": 20, "preset": "medium",
    "pixFmt": "yuv420p", "audioCodec": "aac", "audioBitrateKbps": 160,
    "movflags": "+faststart", "faststart": true
  },
  "jianying": {
    "draftNameTemplate": "MUXI-{batchId}-{variantId}",
    "displayName": null,
    "forceWrite": false            // 【待确认 Q-08】是否允许用户显式开启
  }
}
```

`profileVersion` 进入 delivery key（§11.1），因此改编码参数必然产生新 job，不会误命中旧产物。

### 7.8 不变量清单（校验器必须逐条执行，编号稳定，测试按编号断言）

| ID | 不变量 | 违反判定 |
| --- | --- | --- |
| I1 | `segments` 非空且 `index` 为 `0..n-1` 连续 | reject |
| I2 | `expectedDurationMs == Σ(srcOutMs-srcInMs) + (outro?outro.durationMs:0)` | reject（冗余校验字段，不参与派生） |
| I3 | 每段 `0 ≤ srcInMs < srcOutMs ≤ source.durationMs` | reject |
| I4 | 连续段若 `continuity="continuous"`，必须同 `assetId` 且 `prev.srcOutMs == next.srcInMs` | reject |
| I5 | 禁止 `speed≠1`；单段时长 ∈ [500ms, 480000ms] | reject |
| I6 | 画布 fps 在白名单内；`width/height` 为偶数 | reject |
| I7 | `segments[].assetId` 全部存在于 `sources`，且 `sources` 无重复 | reject |
| I8 | 字幕段全部落在 `[0, expectedDurationMs)` 且不两两完全重叠 | reject |
| I9 | `outro` 不与正片同轨；`template` 允许覆盖整条但不得改变总时长 | reject |
| I10 | `planVersion` 同 variant 下单调；`specSha256` 与内容一致 | reject |
| I11 | 无绝对路径（`^[A-Za-z]:[\\/]` 或 `^/`）、无 `createdAt` 类易变字段进入 `spec` | reject |
| I12 | 所有时间字段为安全整数（禁浮点 ms） | reject |
| I13 | 总时长落在 `batches.duration_min_sec…duration_max_sec` 区间（读运行期值） | reject |
| I14 | 段数 ≤ 200、`spec` 序列化后 ≤ 512 KiB | reject（防 IPC / 存储滥用） |

### 7.9 校验四层（顺序固定，短路策略写明）

| 层 | 内容 | 失败后果 |
| --- | --- | --- |
| L1 schema | 字段缺失/类型/枚举/范围 | `rejected`，不落 `edit_plans`（防脏数据） |
| L2 语义 | I1–I14 | `rejected`，`validation_json` 落明细 |
| L3 素材存在性 | `relPath` 解析后存在、`sha256` 匹配、`durationMs` 不缩水超过 1 帧 | `blocked`（可修复：重新探测素材） |
| L4 预算 | 预计渲染时长、预计草稿媒体拷贝字节（`maxMediaCopyBytes`，`jianying-adapter.ts:513`） | `blocked` + `checks[]` 超限项，等人审 |

`【落库优先级】` L1 schema 失败 → **不写** `edit_plans`（无行可追溯，错误只进 IPC 返回与日志）；L2 语义失败 → 写一行 `status='rejected'` + `validation_json`（供人审追溯）；L3/L4 失败 → 写 `status='draft'` 且 `validation_json` 带 `checks[]`。三种结果互斥，按此优先级判定，实施时不得自行合并。

### 7.10 完整示例（可作 fixture）

`【fixture 前置】` 本示例所属 `batches` 行取 `duration_min_sec=30, duration_max_sec=180`：I13 只读运行期批次行，仓库默认值 30/60 在 `migrations.ts:157-158`，示例批次显式放宽到 180，否则示例自身会被 I13 拒收。
```json
{
  "schemaVersion": 1,
  "envelope": {
    "planId": "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    "planVersion": 1,
    "createdAt": "2026-12-03T10:00:00.000Z",
    "createdBy": "story-batch-planner@0.4.0",
    "derivedFrom": {
      "batchId": "batch_001",
      "variantId": "variant_003",
      "plannerVersion": "continuity-v2",
      "sourceFingerprint": "sha256:9f2c4b8a1d3e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718"
    },
    "supersedesPlanId": null
  },
  "spec": {
    "sources": [
      { "assetId": "asset_ep001", "assetSha256": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90", "relPath": "素材/第01集.mp4",
        "durationMs": 142000, "width": 1080, "height": 1920, "fpsNum": 30000, "fpsDen": 1001, "hasAudio": true },
      { "assetId": "asset_ep012", "assetSha256": "d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3", "relPath": "素材/第12集.mp4",
        "durationMs": 131000, "width": 1080, "height": 1920, "fpsNum": 30000, "fpsDen": 1001, "hasAudio": true }
    ],
    "segments": [
      { "index": 0, "role": "hook",   "assetId": "asset_ep001", "srcInMs": 12000, "srcOutMs": 58000, "continuity": "hard_cut", "audioMode": "source" },
      { "index": 1, "role": "body",   "assetId": "asset_ep001", "srcInMs": 58000, "srcOutMs": 120000, "continuity": "continuous", "audioMode": "source" },
      { "index": 2, "role": "ending", "assetId": "asset_ep012", "srcInMs": 96000, "srcOutMs": 131000, "continuity": "hard_cut", "audioMode": "source" }
    ],
    "expectedDurationMs": 143000,
    "style": { "canvas": { "width": 1080, "height": 1920, "fpsNum": 30000, "fpsDen": 1001 },
               "fill": "blur", "tracks": { "main": 0, "outro": 1, "template": 2 } },
               // 轨序：数字越大越靠上；template = 最上层覆盖轨（H2）
    "audio": { "mode": "source", "sampleRate": 48000, "channels": 2, "gapToleranceMs": 5 },
    "captions": { "mode": "oversight_only", "source": "ocr", "segments": [] },
    "outro": null,
    "template": null,
    "delivery": {
      "profileVersion": 1,
      "mp4": { "container": "mp4", "videoCodec": "h264", "crf": 20, "preset": "medium",
               "pixFmt": "yuv420p", "audioCodec": "aac", "audioBitrateKbps": 160,
               "movflags": "+faststart", "faststart": true },
      "jianying": { "draftNameTemplate": "MUXI-{batchId}-{variantId}", "displayName": null, "forceWrite": false }
    }
  }
}
```

---

## 8. 版本管理

### 8.1 四种版本（不可混用，各管各的维度）

| 版本 | 载体 | 何时 +1 | 谁改 |
| --- | --- | --- | --- |
| `schemaVersion` | CEP 顶层 | CEP 契约破坏性变更 | 代码（随 migration 一起发布） |
| `planVersion` | envelope + `edit_plans.plan_version` | 同一 `variantId` 下语义变更 | 编译器（新行，不 UPDATE） |
| `profileVersion` | `spec.delivery` | 编码/草稿规格变更 | 编译器默认值升级 |
| `rulesetVersion` | `qa_reports.ruleset_version`（已存在） | 一致性 QA 规则变更 | QA 服务 |

另有外部版本记录但不属 CEP：`capcutCliVersion`（`jianying-adapter.ts:10`）、`adapterVersion`（返回值）、`ffmpeg` 版本。**一致性 QA 必须把它们写进报告**，否则同样的 CEP 在不同环境产出不同结果却无法解释。

### 8.2 不可变与单调规则

1. `edit_plans.spec_json` / `spec_sha256` **只 INSERT，不 UPDATE**；语义变更一律新行 `plan_version+1`、`supersedes_plan_id` 指向旧行。
2. 状态列（`status`/`validated_at`/`locked_at`/`validation_json`）**允许 UPDATE**，这是"声明"不是"语义"。
3. **取代的原子语义**（解决早期稿 #1 与 #3 的冲突）：新行 INSERT 与旧行 `status='superseded'` 必须在**同一事务**内完成；`supersedes_plan_id` 可指向 `draft/validated/rejected/locked`，**唯独不能指向已 `superseded` 的行**（`invalid_state`）。`locked` 的语义是「该行内容永不再改写」（`spec_json`/`spec_sha256` 冻结），**不是**「不能有下一版」——否则一次批准就把这条线锁死了。2026-12-04 第九轮据此修正了早期「locked → `locked_plan_immutable`」的写法，见 §25.11。
4. 版本单调：`plan_version` 在同 scope 内 +1 且唯一；**scope = (project_id, variant_id)**。`variant_id` 可空，故唯一性靠表达式索引 `ux_edit_plans_version(project_id, ifnull(variant_id,''), plan_version)`（§14.2）——SQLite 的 `UNIQUE(variant_id, plan_version)` 视多个 NULL 互不相等，仅靠它会放过重复（早期稿的缺陷）。
5. 版本号分配必须"读 max + 1"发生在同一个写事务内（`BEGIN IMMEDIATE`）；并发冲突由唯一索引兜底，编译器重读后重试一次。
### 8.3 兼容矩阵

| 读到 | 当前代码 | 处理 |
| --- | --- | --- |
| `schemaVersion` == 当前 | ✓ | 正常 |
| `schemaVersion` < 当前 | 旧 plan | **只读**：可渲染/可导出，但复用既有产物时必须标记 `legacy`；禁止把它重新编译成新版本（除显式"升级计划"操作） |
| `schemaVersion` > 当前 | 未来版本 | **拒收**（`unsupported_schema`），禁止猜测字段 |

### 8.4 规范序列化（canonical JSON）与 `specSha256`

规则（实现必须唯一，测试按此断言）：

1. **只对 `spec` 取哈希**，`envelope` 全部排除（含 `createdAt`/`planId`/`planVersion`）。理由：同一份语义重复编译 → 同一哈希 → 幂等命中；审计信息变化不产生"伪新计划"。
2. 对象键按 **Unicode code point 升序**递归排序。
3. 无空白（`separators=(',',':')`）；字符串使用 JSON 标准转义（禁 `\uXXXX` 表达中文）；Unicode 归一化 **NFC**。
4. 数字：只允许整数（`-?(0|[1-9]\d*)`）；**禁止** `1.0`/`1e3`/`-0`；`fpsNum/fpsDen` 是整数对，不用浮点。
5. 数组保持声明顺序（顺序即语义，禁止排序）。
6. 编码 UTF-8 无 BOM，末尾无换行。
7. `specSha256 = sha256(canonicalJSON(spec))`，hex 小写 64 字符。

对 §7.10 示例的断言（`【建议】` 作为 fixture 固化）：同一 `spec` 换 `planVersion=2`、换 `createdAt`、换 `planId` → `specSha256` 不变；把 `segments[1].srcInMs` 改 1ms → `specSha256` 必变。

---

## 9. 时间语义（本 SPEC 最容易出错的部分）

### 9.1 三种时钟与唯一真源

| 时钟 | 单位 | 精度 | 出现位置 | 是否权威 |
| --- | --- | --- | --- | --- |
| **源时间** | 整数 ms | 1ms | `spec.segments[].srcInMs/srcOutMs`、`variant_segments` | **唯一权威** |
| **时间线时间** | 整数 ms | 1ms | 派生值；只写入投影产物与 QA 期望表 | 派生，不落 CEP |
| **帧 / 微秒** | 整数 frame / µs | 帧网格、µs | MP4 编码边界（ffmpeg 内部）；剪映草稿 | 投影层产物 |

裁定（`【决策】` 依据 §4 C1/C2 的双真源治理原则）：**CEPT 之外的任何位置都不得声称自己是"真实时间"**。QA 报告出现的时间一律带 `clock` 字段（`source_ms|timeline_ms|frame|us`）。

### 9.2 半开区间与边界一致性

- 统一 `[in, out)`：`duration = out - in`。
- 相邻段必须 `prev.out == next.in`（同素材、`continuity=continuous`，I4），**不允许重叠**（重叠会造成画面重复）。
- 素材末尾：`srcOutMs ≤ durationMs`。ffprobe 的 `duration` 通常大于最后一帧的展示结束时间，因此**不得**用 `durationMs` 反推帧数。
- `expectedDurationMs` 与派生值的比较必须是**精确相等**（整数），不做容差（I2）。

### 9.3 时间线位置派生（唯一算法）

```
cursor = 0
for seg in segments (按 index 升序):
    seg.timelineStartMs = cursor
    seg.timelineEndMs   = cursor + (seg.srcOutMs - seg.srcInMs)
    cursor = seg.timelineEndMs
# outro 独立轨：outroTimelineStartMs = cursor（正片结束后），不参与 cursor
# template：覆盖 [0, cursor)，不改变 cursor
totalTimelineMs = cursor + (outro ? outro.durationMs : 0)
```

`【事实】` 既有实现（`jianying-adapter.ts:67` `buildCapcutTimelineSpec`）：`cursorMs` 按段累加（:92-100）；`totalMs = cursorMs + (outro?.durationMs ?? 0)`（**含片尾**，:129）；模板按 `totalMs` 铺满（:130-142，视频循环、末份裁剪）。
`【更正】` 早期稿写"template 覆盖 `[0, cursor)`"，与实际不符：模板覆盖到**含片尾的整条**（`[0, totalTimelineMs)`），且是**最上层**轨（:147）。本 SPEC 以实际实现为准，把它写死为契约。
`【事实】` 适配器当前把时间以**秒**写出（`start/duration/sourceStart`，:92-100 处的 `÷1000`），见 §9.5 的改造点（CEP 用 ms/µs，换算只在适配器边界发生一次）。
### 9.4 帧网格与舍入（整数有理数，禁浮点）

帧率 `fpsNum/fpsDen`（例：`30000/1001`）。帧数换算必须用整数运算，**四舍五入（half-up）**：

```
frames(ms)   = (ms * fpsNum + 500 * fpsDen) div (1000 * fpsDen)
frameUs(f)   = (f * 1_000_000 * fpsDen + fpsNum div 2) div fpsNum     // 取整到 µs
frameMs(f)   = (f * 1000 * fpsDen + fpsNum div 2) div fpsNum
```

逐条性质（作为单测断言）：

| `ms` | fps | `frames` |
| --- | --- | --- |
| 1000 | 30000/1001 | 30 |
| 1001 | 30000/1001 | 30 |
| 1017 | 30000/1001 | 30（1 帧 ≈ 33.37ms，1017ms ≈ 30.48 帧） |
| 1000 | 30/1 | 30 |
| 33 | 30/1 | 1 |
| 17 | 30/1 | 1（half-up） |
| 16 | 30/1 | 0 |

**禁止**：`Math.round(ms/1000*fps)` 式浮点（`29.97` 的十进制近似会累积漂移）、`fps=30` 硬编码、用 `durationMs` 直接乘 fps 当帧数。

### 9.5 微秒（剪映）

`us = ms * 1000`（精确，整数）。`【事实】` 既有链路里出现三种写法：capcut spec 用**秒**（`jianying-adapter.ts` 内 `/1000`）、sidecar 与 assembler 用**µs**（`DraftSidecar.timelines[].durationUs`）、DB 用 **ms**。本 SPEC 规定：

1. CEP 与 DB 一律 ms。
2. 适配器入参一律 µs（整数）——**建议把 `buildCapcutTimelineSpec` 的秒写出改为 µs 入参 + 内部精确换算**，`【待确认 Q-06】`（涉及适配器改造，本轮不做）。
3. 若短期保留秒写出，则必须 `round(ms)/1000` 且 QA 容差按 §9.7 覆盖。

### 9.6 音频对齐与允许漂移

- 视频每段独立重编码 → 段边界受帧网格约束（≤1 帧误差）。
- AAC 帧 = 1024 samples @48kHz ≈ **21.33ms**；逐段编码会产生 AAC priming/padding，段数越多误差越大。
- `【建议】` **音频不做逐段重编码**：视频段 keep-video/重编码，音频用 `concat` 一次性拼接后统一编码（`-c:a aac`），或整片走 `filter_complex concat`。这样 `audio.gapToleranceMs` 才有意义（默认 5ms）。
- `audioMode="mute"` 的段：投影为 `anullsrc` 静音填充，时长与视频段严格一致，避免音画错位累积。

### 9.7 时长容差（QA 判定用，唯一口径）

`frameMs = ceil(1000 * fpsDen / fpsNum)`（最长一帧）。`aacMs = 1024 * 1000 / sampleRate`。`n = spec.segments.length`。
```
toleranceMs = max(frameMs, aacMs) + 2 + n * frameMs    // 每段最多累积 1 帧取整误差
// 例：29.97fps / 48kHz / n=3 → 34 + 2 + 102 = 138ms；n=1 → 70ms
```

| 判定对象 | 口径 | 级别 |
| --- | --- | --- |
| MP4 实测时长 vs `expectedDurationMs` | `\|Δ\| ≤ toleranceMs` → PASS | error |
| 两段相邻产物的边界连续性（逐边界） | `\|Δ\| ≤ 1 帧` | warn |
| 剪映各 timeline `durationUs` 之和 vs `expectedDurationMs` | `\|Δ\| ≤ toleranceMs` | error |
| 跨输出（MP4 vs 剪映） | `\|Δ\| ≤ toleranceMs` | warn |
`【口径冲突（必须由 rulesetVersion 2 明示，Q-13）】` 既有 `duration_match` 是 `Math.max(500, expected * 0.05)`（`src/main/media/qa.ts:459`）：143s 上容差 7.15s。新 `plan_duration_match` 是上式（143s / 3 段 → 138ms）。两者**并存但职责不同**：

1. 旧 `duration_match` 的阈值**不改**（历史 QA 报告可比），继续服务既有 `render_jobs` 流程。
2. 新 `plan_duration_match` 只在 `render_jobs.edit_plan_id IS NOT NULL` 时执行（CEP 驱动），error 级。
3. 两者同时存在时**以新的为门禁**，旧的降级为 `warn` 并在 `checks[]` 标 `supersededBy: "plan_duration_match"`；否则 7s 级错位会被旧口径放过（早期稿 `T20` 的"1s 差报 fail"就是踩了这个差）。
4. `qa_reports.ruleset_version = 2` 表示"新口径生效"。`【待确认 Q-13】` 是否允许把旧 checkId 直接降级（涉及历史报告语义）。

`【为什么随段数增长】` 单段产物要求 Δ=0 帧不现实：逐段 ffmpeg 输出在 GOP/音频帧边界各有 ≤1 帧取整误差，N 段最多累计 N 帧。因此"逐边界 1 帧"是 warn，"整片 2 + N 帧"是 error——两个口径同时存在，不要只留一个（早期稿只留固定 36ms，30 段必然假 FAIL）。
---

## 10. 双输出任务模型

### 10.1 实体与关系

```
edit_plans 1 ──< delivery_jobs (target='mp4')     ──> render_jobs 1:1
            └──< delivery_jobs (target='jianying') ──> draft_exports 1:1
```

- 一个 CEP 对每个 target 至多一个**有效** job（`delivery_key` 唯一，§11.1）。
- `render_jobs` 是既有表：`【事实】` 已有 `variant_id`/`batch_id`（:203-204）、`checkpoint_ref`、pause/resume/cancel/retry 全套（§3.2）。**不新建 MP4 任务表**，只加 `edit_plan_id` 可空外键（§14.4）。
- `draft_exports` 是新表：草稿路径、时间线 id、侧车哈希、`capcut_cli_version`、`lint_exit_code` 必须落库，因为草稿是**文件系统对象**，DB 是唯一索引。
- 两 target 通过 `delivery_jobs` 的并列行实现"部分成功"，**不引入 `delivery_groups`**（避免第三份状态）。

### 10.2 `delivery_jobs.status` 状态机

```
              ┌──────────── retry(attempt++) ────────────┐
              ▼                                          │
 queued ──► running ──► verifying ──► succeeded          │
   ▲            │            │                            │
   │            │            └──────► failed ─────────────┘
   │            └──────► failed
   │
   └── recovery: running|verifying ──► queued（不自增 attempt）        cancel:  queued|running|verifying ──► cancelled
```

状态集合（CHECK 约束，§14.2）：`queued | running | verifying | succeeded | failed | cancelled`。

| 迁移 | 触发 | 写者 | 备注 |
| --- | --- | --- | --- |
| `queued→running` | 执行器认领（单飞） | 执行器 | **全系统唯一自增点**：`UPDATE … SET attempt=attempt+1, status='running' WHERE id=? AND status='queued' AND attempt < max_attempts`；影响 0 行则不执行 |
| `running→verifying` | 产物落盘完成（MP4 文件存在 / 草稿 + 侧车完成） | 执行器 | **不得**在此直接 `succeeded` |
| `verifying→succeeded` | 一致性 QA 全部 `pass`（§13.4） | QA | 唯一合法成功入口 |
| `verifying→failed` | 任一 `error` 级检查失败 | QA | 需 `error_code='qa_failed'` |
| `running→failed` | ffmpeg/capcut 非零退出、崩溃识别 | 执行器 | `error_code` 见 §17.3 |
| `failed→queued` | 用户重试 / 自动重试（`attempt<max`） | server | **不自增**（自增只在认领）；保留同一行 |
| `cancelled→queued` | 用户显式重试已取消的 job | server | 不自增；需 `attempt < max_attempts` |
| `verifying→queued` | 恢复时产物不完整或无法判定 | 恢复器 | 不自增；语义为"再执行一次" |
| `queued\|running\|verifying→cancelled` | 用户取消 | server | MP4 附带 `cancelRender`；剪映只能取消进程并隔离目录 |
| `running→queued` | 启动恢复（§12） | 恢复器 | 记录 `delivery_events.kind='recovered_interrupted'` |

补充两条约束：

- **不设 `paused`**：剪映无断点（§10.5），MP4 的暂停走 `render_jobs.pause_requested`（既有），`delivery_jobs` 不再引入第二套暂停语义。
- **`verifying` 超时**：停留超过 `max(60s, 2 × 该 target 的 QA 时长中位数)` → `failed(error_code='qa_timeout')`；启动恢复同样处理，否则重启后永久卡在 `verifying`（早期稿漏了这个状态的时间边）。
**`verifying` 是本 SPEC 引入的关键状态**：没有它，"渲染完 = 成功"就无法在不伪造的前提下避免（`AGENTS.md` §6「不允许伪造渲染进度或成功状态」）。

### 10.3 部分成功（定义 + 派生表 + 禁止落库）

对同一 CEP 取两行 job 的终态 `(mp4, jianying)`，派生 aggregate：

终态笛卡尔积 **3 × 3 = 9**（`T24` 断言的就是这 9 行）：

| mp4 | jianying | aggregate | 语义 |
| --- | --- | --- | --- |
| succeeded | succeeded | `succeeded` | 双交付完成 |
| succeeded | failed | **`partial`** | MP4 可用，草稿失败需重试 |
| succeeded | cancelled | **`partial`** | MP4 可用，草稿被取消 |
| failed | succeeded | **`partial`** | 草稿可用（产品主交付），MP4 失败 |
| cancelled | succeeded | **`partial`** | 草稿可用，MP4 被取消 |
| failed | failed | `failed` | 两路都不可用 |
| failed | cancelled | `failed` | MP4 失败、草稿取消 |
| cancelled | failed | `failed` | MP4 取消、草稿失败 |
| cancelled | cancelled | `failed` | 两路都取消 |

非终态（任一 target ∈ `queued|running|verifying`）→ 全 `queued` 为 `pending`，任一 `running|verifying` 为 `running`；某 target 行不存在 → 按"未请求"处理，取另一行状态（单 target 交付合法）。

**`partial` 的进度**：`progress = 0.5 × progress(mp4) + 0.5 × progress(jianying)`（每侧 0..1，终态成功记 1，失败/取消记进度但不计成功）。该值只用于 UI，不落库。
规则：

1. **aggregate 只读派生，不落库、不参与 QA、不进 delivery key**。任何把 aggregate 写进表的实现都是双真源缺陷。
2. `partial` 不是终态：UI 必须提供"只重试失败的那一路"，且重试不得触碰已成功行（`delivery_key` 相同 → 已 `succeeded` 直接命中返回，§11.3）。
3. 审批（`approvals`）绑定 **MP4 的 `qa_report`**（`approvals.qa_report_id`，v11 :394-410 加的列）。草稿侧无审批行——`【待确认 Q-05】` 是否需要草稿侧审批，当前按"不需要"设计，理由：草稿由用户在剪映里肉眼验收（roadmap:35 M4 人工 NOT RUN），机器只能给结构级证据。

### 10.4 与 `render_jobs` / `qa_reports` / `approvals` 的关系

| 既有对象 | 关系 | 变化 |
| --- | --- | --- |
| `render_jobs` | 一条 `delivery_jobs(target='mp4')` 对应 1 个 `render_jobs` | 加 `edit_plan_id` 可空外键；不改语义 |
| `qa_reports` | 仍绑 `render_job`（`src/main/media/qa.ts:412`），**新增** `checks[]` 里的 CEP 对照项 | **v30 必加** `edit_plan_id` 可空列（§14.2）：C 类跨输出报告与 A 类新检查都要按 plan 聚合，靠 `render_job` 反查不可索引 |
| `approvals` | 不变 | 不变 |
| `export_records` | 不变（单 clip 导出是另一条路） | 不变 |
| `task_events` | 不变 | `delivery_events` 是并列新表，不复用 `task_events`（不同主体、不同生命周期） |

> `delivery_events.payload_json` 有 **4KiB 上限**（超出写 `{truncated:true,bytes,preview}`）：事件是审计线索，完整证据在 `delivery_jobs.checks_json` / `draft_exports.checks_json`。

### 10.5 取消 / 暂停语义

| target | 暂停 | 恢复 | 取消 |
| --- | --- | --- | --- |
| mp4 | 支持（`render-service.ts:648` `pauseRender`） | `resume:704`（断点重试） | `cancel:595`，删除临时文件 |
| jianying | **不支持**（capcut-cli 无断点） | 只能重试（新草稿名或同名前先隔离，§12.3） | 终止子进程 + 目录隔离到 quarantine |

### 10.6 并发与调度

1. 同 `(plan, target)` **单飞**：靠 `delivery_key` 唯一 + 认领事务（`UPDATE … WHERE id=? AND status='queued'`，仿 `workflow-service.claimNextWorkflowStage:86`）。
2. 不同 target **可并行**（互不争用同一 `render_jobs` 行、不争用同一草稿目录名）。
3. 不同 plan 的 mp4 target：受既有渲染并发上限约束，复用 `render-service` 的调度，不新开池。
4. `【建议】` 与 workflow dispatcher 的关系：workflow 只**触发** delivery（§16.1），不认领 delivery job；两者不共享队列，避免"stage 重试触发重复交付"（既有 `findIdempotentRenderJob` 已能挡住，但语义要写清）。
5. 反压：`delivery_jobs` 处于 `queued` 超过 `2 * p95` 时不新认领，记 `delivery_backlog` 指标（§17.2）。

---

## 11. 幂等与重试

### 11.1 Delivery Key

```
profileDigest(target) = sha256(canonicalJSON(spec.delivery[target]))   // 逐 target，不含另一侧
deliveryKey            = sha256(specSha256 + "|" + target + "|" + profileDigest(target))
```

性质（单测断言）：

| 变化 | deliveryKey |
| --- | --- |
| 改 `envelope.createdAt` / `planId` / `planVersion` | **不变** |
| 改任一段 `srcInMs` | 变 |
| 改 `crf` 20→23（profileVersion 也 +1） | 变（新产物，旧产物保留） |
| 同 spec 重建草稿（用户删了草稿目录） | 不变 → 命中旧成功行 → 需要显式"重建产物"而非重试 |
| 只改 `delivery.jianying.draftNameTemplate` | mp4 的 key **不变**（早期稿把两 target 一起哈希，会误重渲 mp4） |
最后一行是**有意设计**：文件被外部删除时，"重试"语义应为**重建产物**，不是幂等命中。

`【决策】` 重建**不改 `delivery_key`**（早期稿的 `|recreate:<n>` 后缀会让同一 `(plan,target)` 出现多行，与"至多一个有效 job"和 `UNIQUE(delivery_key)` 双冲突，且 `n` 的分配还要额外锁）。做法是**同一行复用**：`delivery_jobs.mode='recreate'`、重置 `status='queued'`、`attempt=0`、清 `finished_at`/`error_code`/`checks_json`，写 `delivery_events.kind='recreate_requested'`；旧产物按 Q-09 处理。

`【待确认 Q-09】` 重建时旧产物（MP4 / 草稿目录）删除、保留还是隔离？本 SPEC 默认"隔离不删"（与 Q-12 一致）。
### 11.2 唯一约束与冲突处理

`delivery_jobs.delivery_key TEXT NOT NULL UNIQUE`（§14.2）。插入冲突时：

1. 查既有行 → `succeeded` 且产物存在 → 直接返回该行（**幂等命中**，不新建、不重跑）。
2. 既有行 `succeeded` 但产物缺失 → 返回该行并带 `artifact_missing` 诊断；由 UI 决定 `recreate`。
3. 既有行 `queued|running|verifying` → 返回该行（**单飞**，不重复执行）。
4. 既有行 `failed|cancelled` → 若 `attempt < max_attempts` 且调用方要求重试 → `UPDATE` 回 `queued`（**不自增**，自增只在认领时，§10.2）；否则返回失败行并报 `attempts_exhausted`。
### 11.3 重试语义

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `max_attempts` | 3 | 逐 target 独立计数；`attempt` 表示"已认领执行次数"，列 `DEFAULT 0` 并 `CHECK (attempt <= max_attempts)` |
| 退避 | 5s / 30s（两次重试） | 3 次尝试 = 1 次首发 + 2 次重试，与 `max_attempts=3` 对齐（早期稿"5/30/120 三档"实为 4 次尝试，自相矛盾）；退避记录在 `delivery_events`，由 server 侧计时器驱动，不阻塞 IPC |
| 可重试错误码 | `ffmpeg_exit`、`capcut_lint_failed`、`capcut_spawn_failed`、`io_transient`、`recovered_interrupted` | 见 §17.3 |
| **不可重试** | `unsupported_schema`、`spec_invalid`、`source_missing`、`source_hash_mismatch`、`version_guard_refused`（除非用户切 forceWrite）、`disk_full` | 直接 `failed`，不消耗 attempt |

### 11.4 与既有幂等机制的关系（复用而非重造）

`【事实】` `workflow-render-link.ts:87` `findIdempotentRenderJob` 以 `(project_id, workflow_run_id, stage_key, idempotency_key)` 定位。本 SPEC 的关系是**包含**：

- workflow 触发层幂等：同一 stage 重试不重复建 job（既有，不动）。
- 交付层幂等：同一 CEP 同一 profile 不重复建 delivery（新增）。
- 两层同时生效时，以**交付层**为准（因为 CEP 语义更窄更准）；workflow 层的 `idempotencyKey` 由 `deliveryKey` 派生即可天然一致：`idempotencyKey = deliveryKey`。`【建议】`

### 11.5 双层幂等风险与处置

| 风险 | 现象 | 处置 |
| --- | --- | --- |
| stage 重试 + delivery 重试叠加 | 一次用户操作触发多次 ffmpeg | 认领事务 + 状态检查（`queued→running` 原子）+ 单飞约束 |
| 同一 plan 两次 `start`（双击） | 两个 IPC 并发插入 | `delivery_key` 唯一约束兜底，第二个请求捕获冲突转"返回既有行" |
| 崩溃后恢复 + 用户手动重试 | attempt 被重复消耗 | 全局单点：`attempt` 只在 `queued→running` 认领事务内 +1（§10.2），恢复与重试都不 +1，因此"执行了 N 次"与 `attempt == N` 恒等（早期稿三处规则互斥） |
---

## 12. 崩溃恢复

### 12.1 启动恢复顺序（确定性，不得并发）

```
1. workflow 层：recoverInterruptedWorkflowRuns()            // 既有 src/main/workflows/workflow-service.ts:185
2. delivery 层：running|verifying → queued
      UPDATE delivery_jobs SET status='queued', updated_at=now
       WHERE status IN ('running','verifying') AND project_id IN (open projects)
      （不 +attempt，写 delivery_events(kind='recovered_interrupted')）
3. 草稿扫描：对每个 status='queued' 的 jianying job，检查目标草稿目录
       - 存在且 sidecar.status='ready' → 直接进入 verifying（产物其实已完成）
       - 存在且 sidecar.status IN ('created_pending_lint','lint_failed') → 隔离（§12.3）
       - 存在但无 sidecar / sidecar.workflowRunId 不匹配 → 隔离（不删）
4. 临时文件清理：renders/<batchId>/.tmp-*  仅在 job 处于 queued 且 attempt 未变时清理
5. 输出 backlog 指标
```

### 12.2 MP4 恢复策略

`【事实】` `render_jobs` 有 `checkpoint_ref` 与 pause/resume，但"应用重启"不在恢复路径里（`recoverInterruptedWorkflowRuns` 只管 workflow stage）。

规则：

1. 重启后 `render_jobs.status ∈ {running, qa_checking}` 的视为**孤儿**：置 `queued`，保留 `checkpoint_ref` 供 src 段级断点（`checkpoint_ref` 的读取恢复已存在：`render-service.ts:724` 解析 `{completedSegments, workingDir}`；缺的是**跨进程孤儿识别**，不是"没读"）。
1b. 同时把 `render_jobs.status ∈ {paused, qa_failed}` 纳入扫描：`paused`（`render-service.ts:393` 起的暂停态）重启后既不会自愈也不会被用户再次看到；`qa_failed` 若有 CEP 关联则同样回 `queued`，否则保持只读（历史数据不追溯）。
2. **不复用半成品 MP4**：`输出文件已存在但未通过 QA` → 一律覆盖（写入 `<name>.part` 后原子 rename），因为部分 mp4 可解码但内容错，属于最危险的"假成功"。
3. `attempt` 在恢复路径上**不 +1**；它只在认领事务内 +1（§10.2）。因此"崩溃一次 = 消耗一次执行预算"是有意口径：崩溃不会无限重跑同一 attempt。
4. 磁盘守卫：恢复后若 `expectedDurationMs * bitrate` 超出可用空间，直接 `failed(disk_full)`，不进入 `running`。

### 12.3 剪映恢复策略（草稿目录非事务）

`【事实】` 草稿写入是"多文件 + 外部 CLI"的非事务操作（`jianying-adapter.ts:492` 起），并且 `AGENTS.md` §6 要求写真实草稿库前备份 `root_meta_info.json`；剪映 11.x 会**加密**草稿且不可原地改写。

规则：

1. **侧车是唯一真相**：`.muxi-workflow.json`（`jianying-adapter.ts:234-246`）的 `status` 是"草稿是否可信"的判据。`sidecar.status='ready'` 才可能进入 `verifying`。
2. 状态机：`created_pending_lint → ready | lint_failed`；新增建议值 `quarantined`（隔离标记，`【建议】`）。
3. 孤儿处置：**不删除**，移动到 `<draftsDir>/._muxi_quarantine/<draftName>-<jobId>-<ts>/`，并在 `delivery_events` 记 `quarantined_draft`。理由见 Q-12。
4. 草稿名冲突：`draftNameTemplate` 渲染后若目标目录已存在且不是本 job 创建的 → 追加 `-a{attempt}` 后缀，**绝不覆盖**（`MUXI_DUAL_MODE_UX_SPEC.md:56`「不覆盖历史导出」）。
5. `root_meta_info.json` 备份：由 `draft-backup-service`（实施期新增，先做窄接口 `backupBeforeWrite(draftsDir)`）在**每次写草稿库之前**执行，落 artifact store（内容寻址）并在 `delivery_events` 记 `draft_backup`；备份失败 → `failed(precondition_failed)`，**不写草稿库**。该备份是 `AGENTS.md` §6 的硬规则，不是可选优化；失败时 UI 必须显示"未备份，已阻止写入"，不得静默继续。
6. `draft_exports` 行与草稿目录的写入顺序：先插 `draft_exports`（`status='creating'` 语义由 `delivery_jobs.status='running'` 表达）→ 写盘 → 回填 `sidecar_sha256`/`lint_exit_code`/`generated_at`。原因：先写盘后插行会产生"磁盘有、DB 无"的孤儿（W10），而先插行最多产生"DB 有、磁盘无"的可识别残行。
### 12.4 崩溃窗口清单

| # | 崩溃点 | 磁盘/DB 状态 | 收敛动作 | 是否会假成功 |
| --- | --- | --- | --- | --- |
| W1 | 认领后、ffmpeg 前 | job=running，无产物 | 恢复置 queued，重跑 | 否 |
| W2 | ffmpeg 写 `.part` 中 | 半成品 `.part` | 删除 `.part`，重跑 | 否（`.part` 永不改名） |
| W3 | `.part` → 正式名 rename 前 | 完整 `.part` | 删除重跑（不复用） | 否 |
| W4 | rename 后、QA 前 | 完整 mp4，job=running | 恢复→queued→重跑（覆盖）或直接 verifying（可配置） | 否（`verifying` 未过不算成功） |
| W5 | QA 半途、写 `qa_reports` 前 | mp4 + 无报告 | 重跑 QA（幂等：按 render_job 覆盖写） | 否 |
| W6 | 草稿目录创建后、sidecar 写前 | 目录无侧车 | 隔离 → 重跑 | 否 |
| W7 | sidecar `created_pending_lint` 后 | 目录 + 侧车 pending | 隔离或续跑 lint（`【建议】` 续跑） | 否 |
| W8 | lint 通过、`status='ready'` 写后、job 更新前 | 草稿 ready + job=running | 恢复→verifying，不重写草稿（省时、防重复写库） | 否 |
| W9 | 两个 target 中一个完成、另一个中断 | mp4 succeeded / jy running | 恢复只修 jy，**不动 mp4** | 否（部分成功） |

| W10 | 草稿已落盘、`draft_exports` 行未插 | 目录 + 侧车齐全，DB 无行 | 恢复器按 `draft_path`/sidecar `workflowRunId`+`planId` 反查 `delivery_jobs`：命中 → 补插 `draft_exports` 并进 `verifying`；未命中 → 隔离 | 否（未登记不算成功） |
| W11 | `delivery_jobs` 行已插、子行未建 | job=queued，无 `render_jobs`/`draft_exports` | `start` 必须幂等重建子行（按 `delivery_key` + target 查后补建），不新建第二个 job | 否 |

### 12.5 收敛保证（必须成立的三条不变量）

1. **终态唯一**：任一 `delivery_key` 在执行结束时只有一个终态（`succeeded`/`failed`/`cancelled`）。
2. **不产生第二份产物**：恢复与重试都走同一 `delivery_key`，产物路径由 `spec` 派生（MP4 文件名含 `specSha256[0:8]`，草稿名含 plan 版本），因此重复执行**覆盖同路径**而不是并列。
3. **不丢用户可恢复对象**：草稿目录只隔离不删除；`.part` 可删（我们自己创建且未完成）。

---

## 13. 一致性 QA

### 13.1 三类检查

| 类 | 对象 | 判据来源 | 可信度 |
| --- | --- | --- | --- |
| **A. CEP ↔ MP4** | 产物文件 + ffprobe/ffmpeg 抽帧 | `spec` 期望值 | **帧级可信** |
| **B. CEP ↔ 剪映草稿** | 草稿目录 + 侧车 + `capcut-cli lint/version` + assembler 结构校验 | `spec` + 侧车 | **结构级**（加密不可回读，GAP:40） |
| **C. 跨输出** | A 与 B 互校 | `spec` | 结构级 |

### 13.2 检查项表（id 稳定，`qa_reports.checks[]` 与 `delivery_jobs.checks_json` 共用同一 id）

**A 类（MP4）** — 前三项为新增，其余复用 `src/main/media/qa.ts` 既有：

| id | 判据 | 容差 | 失败级别 |
| --- | --- | --- | --- |
| `plan_schema_version_supported` | `spec.schemaVersion ≤ 当前` | — | error |
| `plan_segment_count` | 产物探测段数/内部计数 == `segments.length` | 0 | error |
| `plan_duration_match` | `\|实测 - expectedDurationMs\| ≤ toleranceMs(n)`（§9.7，随段数线性增长） | 138ms（n=3 @29.97） | error |
| `file_exists` / `file_size` | 既有 | >0 | error |
| `decodable` | 既有（ffprobe 可解） | — | error |
| `duration_match` | 既有（对 clip 期望） | 沿用 | error |
| `resolution_min` / `audio_present` | 既有 | 沿用 | error |
| `black_frames` / `silence` | 既有 | 沿用 | error |
| `audio_level` / `audio_peak` | 既有（响度/峰值） | 沿用 | error |
| `subtitle_safe_margin` | 既有 | 沿用 | error |
| `shot_continuity` / `join_integrity` | 既有（冻帧/拼接完整性） | 沿用 | error |
| `plan_cut_points_probe` | 在每段内部切点 ±2 帧抽帧，与源段对应时刻的 pHash/直方图比对 | 允许 1 帧偏移 | warn |

**B 类（剪映）**：

| id | 判据 | 级别 |
| --- | --- | --- |
| `draft_exists` | `draft_path` 存在且含 `draft_content.json` | error |
| `draft_meta_id_match` | 目录 UUID == `draft_content.json.content.id`（`AGENTS.md` §6） | error |
| `sidecar_schema` | `.muxi-workflow.json` `schemaVersion==2` 且 `status=='ready'` | error |
| `sidecar_fingerprint` | `sidecar.sourceFingerprint == sha256(源集合)`（复用 `computeWorkflowSourceFingerprint:64`） | error |
| `multi_timeline` | `validateMultiTimelineDraft():150` 通过 | error |
| `timeline_count_match` | timeline 数 == 1 | error（单 CEP = 单时间线；批量另论） |
| `timeline_segments_match` | 每 timeline 段数与 `[srcInMs,srcOutMs)` 区间匹配 | error |
| `capcut_lint` | `lint` 退出码 0（`jianying-adapter.ts:433`） | error |
| `version_guard` | `write_guard != refuse`，否则 `BLOCKED` | error/blocked |
| `outro_track_present` / `template_track_present` | spec 有 outro/template 时必须存在对应轨 | error |
| `captions_not_supported_for_target` | `captions.mode=burned_in` 时提示 | warn |

**C 类（parity）**：

| id | 判据 |
| --- | --- |
| `parity_plan_hash` | 两 target 的 job 记录 `spec_sha256` 相同（同一个 CEP） |
| `parity_segment_count` | 两产物段数相同 |
| `parity_sequence` | `sha256(concat(assetSha256\|srcInMs\|srcOutMs))` 相同 |
| `parity_duration` | `\|mp4Duration − Σ jianying.durationUs/1000\| ≤ toleranceMs` |

### 13.3 报告结构

```jsonc
{
  "rulesetVersion": 2,
  "overallStatus": "PASS",
  "checks": [
    { "id": "plan_duration_match", "status": "pass", "detail": { "expected": 143000, "actual": 143008, "toleranceMs": 138, "segments": 3 } }  ],
  "provenance": { "specSha256": "…", "profileDigest": "…", "ffmpeg": "9.0.1", "capcutCli": "0.36.0", "adapterVersion": "…" }
}
```

落库（修正早期稿的三处不实）：

1. **MP4 / A 类 + C 类**：进 `qa_reports`，列是 `checks TEXT`（`migrations.ts:92`）与 `ruleset_version`（:93）——**`qa_reports` 没有 `content` 列**（早期稿写"`content` 列 JSON"是错的）。按 `render_job_id` 写，并新增 `edit_plan_id` 便于按 plan 聚合（§14.2）。
2. **剪映 / B 类**：进 `draft_exports.checks_json`（结构性事实，跟草稿走）+ `delivery_jobs.checks_json`（跟 job 走）。
3. **C 类跨输出报告**：`qa_reports`（`render_job_id` = mp4 那一行 + `edit_plan_id` 非空）为主，另在 `workflow_artifacts` 存一份 `artifact_key='delivery_qa'` 供 UI 按 run 取（§16.4）。三处必须带同一 `provenance.specSha256`，否则无法判定它们描述的是同一份 CEP。
### 13.4 判定聚合

- `overallStatus = FAIL` 当且仅当存在 `status='error'` 且未 `waived` 的检查。
- `status='warn'` 不影响 PASS，但必须出现在 UI（`【建议】`）。
- `delivery_jobs.verifying→succeeded` 要求**对应 target 的报告** `overallStatus=PASS`；跨输出 C 类检查只在**两个 target 都 succeeded 之后**作为额外的"批次一致性报告"产出，**不回写**已成功行（否则已交付物会被追溯判失败，破坏不可变性）。
  - 例外：`【决策】` 若 C 类失败，允许把**新**的 delivery job 标 `failed`，但已成功的两个 job 保持 `succeeded`，并在 UI 显示"批次不一致，建议重建"。

### 13.5 明确承认的能力边界（不许在验收里假装）

1. 剪映加密草稿（11.x）**不可回读**，因此 B 类只能到"结构 + CLI + 侧车"级别：**不校验像素、不校验帧级切点、不校验草稿内部时间线是否被剪映重新解析**。
2. `draft_content.json` 的 `content.id` 一致性校验依赖未加密读；加密时降级为 `warn` + 依赖 `capcut-cli version/lint` 的结论。
3. 因此"双交付一致性"的对外表述必须是"**结构级一致 + MP4 帧级可校验**"，`【待确认 Q-05】` 确认用户是否接受这个等级。

---

## 14. 数据库 migration v30

### 14.1 规则（`AGENTS.md` §3、§6）

- **只追加 v30，不改 v29 及以前**（`migrations.ts` 是 `{version,name,sql}` 数组，:3 起）。
- `CREATE TABLE IF NOT EXISTS`；不加 `NOT NULL` 无默认值列；破坏性变更（改列类型/删列）一律"造新表 + 迁移数据"。
- 本轮**不执行** migration，只给 DDL 草稿（Q-09 批准后随实施提交）。

### 14.2 DDL 草稿（v30）

```sql
-- v30: CEP + 双交付
-- edit_plans：不可变计划快照。语义列只 INSERT；status 类列允许 UPDATE。
CREATE TABLE IF NOT EXISTS edit_plans (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_id            TEXT REFERENCES batches(id) ON DELETE SET NULL,
  variant_id          TEXT REFERENCES variants(id) ON DELETE CASCADE,
  schema_version      INTEGER NOT NULL,
  plan_version        INTEGER NOT NULL,
  spec_sha256         TEXT NOT NULL,
  spec_json           TEXT NOT NULL,
  envelope_json       TEXT NOT NULL,
  expected_duration_ms INTEGER NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('draft','validated','rejected','locked','superseded')),
  validation_json     TEXT,
  validated_at        TEXT,
  locked_at           TEXT,
  supersedes_plan_id  TEXT REFERENCES edit_plans(id) ON DELETE SET NULL,
  created_by          TEXT NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  -- 版本唯一性见 ux_edit_plans_version（variant_id 可空，普通 UNIQUE 会放过重复）
);
CREATE INDEX IF NOT EXISTS idx_edit_plans_project ON edit_plans(project_id, status);
CREATE INDEX IF NOT EXISTS idx_edit_plans_spec ON edit_plans(spec_sha256);
-- variant_id 可空 → 必须用表达式索引，否则同一 scope 可重复 plan_version（§8.2 #4）
CREATE UNIQUE INDEX IF NOT EXISTS ux_edit_plans_version
  ON edit_plans(project_id, ifnull(variant_id, ''), plan_version);
-- draft_exports：剪映交付事实（草稿是文件系统对象，DB 是唯一索引）
CREATE TABLE IF NOT EXISTS draft_exports (
  id                   TEXT PRIMARY KEY,
  project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  edit_plan_id         TEXT NOT NULL REFERENCES edit_plans(id) ON DELETE CASCADE,
  draft_name           TEXT NOT NULL,
  draft_path           TEXT NOT NULL,
  main_timeline_id     TEXT NOT NULL,
  timeline_count       INTEGER NOT NULL,
  sidecar_sha256       TEXT,
  capcut_cli_version   TEXT NOT NULL,
  jianying_support     TEXT,
  lint_exit_code       INTEGER,
  checks_json          TEXT,
  quarantined_path     TEXT,
  generated_at         TEXT NOT NULL,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (edit_plan_id, draft_path)
);

-- 草稿目录是文件系统对象：一个路径只能属于一个 plan（跨 plan 复用会让 quarantine/复用判断串味）
CREATE UNIQUE INDEX IF NOT EXISTS ux_draft_exports_path ON draft_exports(draft_path);
CREATE INDEX IF NOT EXISTS idx_draft_exports_plan ON draft_exports(edit_plan_id);
-- delivery_jobs：每个 (CEP, target) 一行，delivery_key 唯一 → 幂等/单飞
CREATE TABLE IF NOT EXISTS delivery_jobs (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  edit_plan_id     TEXT NOT NULL REFERENCES edit_plans(id) ON DELETE CASCADE,
  target           TEXT NOT NULL CHECK (target IN ('mp4','jianying')),
  delivery_key     TEXT NOT NULL,
  spec_sha256      TEXT NOT NULL,
  profile_version  INTEGER NOT NULL,
  status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','verifying','succeeded','failed','cancelled')),
  mode             TEXT NOT NULL DEFAULT 'ensure' CHECK (mode IN ('ensure','recreate')),
  attempt          INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts     INTEGER NOT NULL DEFAULT 3,
  render_job_id    TEXT REFERENCES render_jobs(id) ON DELETE SET NULL,
  draft_export_id  TEXT REFERENCES draft_exports(id) ON DELETE SET NULL,
  checks_json      TEXT,
  error_code       TEXT,
  error_message    TEXT,
  started_at       TEXT,
  finished_at      TEXT,
  heartbeat_at     TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (delivery_key),
  -- 表级约束必须写在列定义之后：SQLite 只在这个位置解析 table constraint。
  -- 子行在创建时还不存在（mp4 的 render_job_id 是执行完回填），所以只约束"不串类型"，
  -- "终态必须挂上子行"由服务层 settle() 保证。
  CHECK (attempt <= max_attempts),
  CHECK (NOT (target = 'mp4' AND draft_export_id IS NOT NULL)),
  CHECK (NOT (target = 'jianying' AND render_job_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_delivery_jobs_plan ON delivery_jobs(edit_plan_id, target);
CREATE INDEX IF NOT EXISTS idx_delivery_jobs_status ON delivery_jobs(status, updated_at);

-- delivery_events：审计与恢复证据（主体是 delivery_job，不复用 task_events）
CREATE TABLE IF NOT EXISTS delivery_events (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  delivery_job_id  TEXT NOT NULL REFERENCES delivery_jobs(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL,
  schema_version   INTEGER NOT NULL DEFAULT 1,
  payload_json     TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_delivery_events_job ON delivery_events(delivery_job_id, created_at);

-- MP4 交付引用 CEP（可空：历史 render_jobs 不背填）
ALTER TABLE render_jobs ADD COLUMN edit_plan_id TEXT REFERENCES edit_plans(id) ON DELETE SET NULL;
ALTER TABLE qa_reports ADD COLUMN edit_plan_id TEXT REFERENCES edit_plans(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_qa_reports_edit_plan ON qa_reports(edit_plan_id);CREATE INDEX IF NOT EXISTS idx_render_jobs_edit_plan ON render_jobs(edit_plan_id);
```

### 14.3 索引与约束说明

| 约束 | 目的 |
| --- | --- |
| `UNIQUE(variant_id, plan_version)` | 版本单调；并发编译只成功一个 |
| `UNIQUE(delivery_key)` | 幂等 + 单飞的唯一硬保障 |
| `UNIQUE(edit_plan_id, draft_path)` | 一个 plan 不重复登记同一路径草稿 |
| `ON DELETE RESTRICT`（delivery→plan） | 禁止删掉还有交付记录的 CEP |
| `ON DELETE SET NULL`（render_jobs.edit_plan_id） | 历史渲染任务不因 CEP 清理而丢 |
| `idx_delivery_jobs_status(status, updated_at)` | 恢复扫描与 backlog 查询 |

### 14.4 `ALTER TABLE render_jobs ADD COLUMN edit_plan_id`

- SQLite 允许 `ADD COLUMN ... REFERENCES`（默认 NULL，不触发全表重写）。
- 旧行为不回填：历史 `render_jobs.edit_plan_id IS NULL` 表示"非 CEP 驱动"，QA 走既有 14 项规则（无 CEP 对照），**不得**因此判 FAIL。
- `src/main/media/qa.ts` 需要按 `edit_plan_id IS NOT NULL` 决定是否跑 A 类前三项。

### 14.5 升级路径

1. `runMigrations` 顺序执行 v30 的 `db.exec(sql)`（既有机制，:992 起）。
2. 幂等：`CREATE … IF NOT EXISTS` 天然幂等；`ALTER TABLE ADD COLUMN` **不幂等**（重复执行报 `duplicate column`）。`runMigrations` 已按 `schema_migrations` 跳过已应用版本（`migrations.ts:989` 起，`BEGIN IMMEDIATE` 在 :1013-1028），所以正常路径不会重跑；真正要守的规则是**已发布 migration 条目的 SQL 永不修改**，需要变更就追加 v31。（早期稿那句"必须在 v30 之前的 migration 记录表里一次性生效"表述混乱，已删。）
3. 升级后自检（建议随 migration 后执行）：`PRAGMA foreign_key_check` 返回 0 行；4 张新表存在；`render_jobs` 有 `edit_plan_id` 列。

### 14.6 回滚策略

- **不写 down migration**（仓库既有惯例）。回滚手段：feature flag 关闭双交付入口 + 新表留空（不删表，避免误删用户数据）。
- 若 v30 有缺陷：追加 v31 修正，不改 v30 内容。

---

## 15. IPC / preload / 渲染层影响面

### 15.1 新增 channel（36 个契约 channel + 1 个宿主内部扩展 = 37，`register-ipc.ts` 内，遵循 `muxi:<group>:<action>`）

数量不写死在别处：`tests/channel-sources.test.ts` 把「注册源 / 本节表行 / preload 契约」三处比对，任何一处漂了都红（§26.44）。

统一约定：入参/返回值**双向 zod**；错误统一信封 `{ ok: false, code: DeliveryErrorCode, message, retryable: boolean, details? }`（`DeliveryErrorCode` 见 §17.3），成功为 `{ ok: true, data }`。渲染层不得依赖异常文本。
| channel | 入参（字段名，`?` 为可选） | 返回 | 说明 |
| --- | --- | --- | --- |
| `muxi:editPlans:create` | `{ projectId, batchId?, variantId?, spec, createdBy }` | `EditPlanView` | L1/L2 校验后落库（`draft` 或 `rejected`） |
| `muxi:editPlans:createFromVariant` | `{ variantId, createdBy, supersedesPlanId?, burnCaptions? }` | `{ plan, warnings }` | 从方案派生 CEP；批次窗口不满足 → `rejected`（§25.4 / §25.22） |
| `muxi:editPlans:createFromBatch` | `{ batchId, createdBy }` | `{ created, skipped, failed }` | 为一整批里每个就绪方案各派生一份 CEP；逐条不整体事务，已有可用版本或未就绪的方案进 `skipped` 并说明原因（§25.92） |
| `muxi:editPlans:validate` | `{ editPlanId }` | `EditPlanView` | L1–L4 全跑并写回 `validation_json`；写回带状态谓词（§25.59） |
| `muxi:editPlans:get` | `{ editPlanId }` | `EditPlanView` |  |
| `muxi:editPlans:list` | `{ projectId, variantId?, limit?, offset? }` | `{ plans, total }` | `limit ≤ 200`，`offset` 用于分页（§25.11） |
| `muxi:editPlans:regenerate` | `{ editPlanId }` | `{ plan, warnings }` | 丢弃段级改动、回到方案重新派生并取代基线（§25.15） |
| `muxi:editPlans:chain` | `{ editPlanId }` | `{ plans: PlanChainEntry[] }` | 递归 CTE 上下双向查找，成环也终止（§25.14） |
| `muxi:editPlans:diff` | `{ leftPlanId }` | `EditPlanDiff` | 段级差异：按「素材 + 入点」对齐，删段不算重排（§25.13） |
| `muxi:editPlans:revise` | `{ editPlanId, segments, createdBy }` | `EditPlanView`（新行） | 只换段清单；continuity 由服务端推导（§25.12） |
| `muxi:editPlans:lock` | `{ editPlanId }` | `EditPlanView` | `validated→locked`；锁定只锁内容，可被新版本取代（§8.2 / §25.11） |
| `muxi:editPlans:supersede` | `{ editPlanId, spec, createdBy }` | `EditPlanView`（新行） | 事务内插新行 + 旧行置 `superseded` |
| `muxi:editPlans:snap` | `{ editPlanId, toleranceMs?, minSegmentMs? }` | `SnapEditPlanResultDto` | 按静音区间算出「可吸附的切点」，**只建议不落库**（§26.7） |
| `muxi:delivery:preflight` | `{ editPlanId, targets? }` | `PreflightResult` | 计划状态 / 素材 / 输出目录 / 磁盘 / 草稿库 / CLI（§25.16 / §25.23） |
| `muxi:delivery:start` | `{ editPlanId, targets?, mode?, acknowledgeWarnings? }` | `{ plan, jobs, reused, revived }` | 幂等入口；产物还在就复用（`reused`），产物丢了才重做（`revived`）；快照过期 → `preflight_stale`（§25.51 / §25.120） |
| `muxi:delivery:startMany` | `{ editPlanIds, expectedSpecSha256, targets?, mode?, acknowledgeWarnings? }` | `{ started, failed }` | 逐条启动、局部成功；版本指纹**必填**、逐条核对，对不上报 `preflight_stale`，缺一条整批 `invalid_input`（§25.132 / §25.133） |
| `muxi:delivery:get` | `{ jobId }` | `DeliveryJobView` |  |
| `muxi:delivery:list` | `{ projectId, editPlanId?, statuses?, targets?, limit? }` | `DeliveryJobView[]` | 过滤在 SQL 里做（§25.47） |
| `muxi:delivery:aggregate` | `{ editPlanId }` | `{ aggregate, mp4, jianying }` | 派生值，不落库 |
| `muxi:delivery:cancel` | `{ jobId }` | `DeliveryJobView` | 幂等；会中断真在跑的端口（§25.35） |
| `muxi:delivery:diagnose` | `{ jobId }` | `DeliveryDiagnostics` | 只读聚合，含同项目审计（§25.19 / §25.69） |
| `muxi:delivery:exportDiagnostics` | `{ jobId }` | `{ path }` | 写 `<userData>/diagnostics/*.json`，不上传（§25.19） |
| `muxi:delivery:audit` | `{ projectId? }` | `{ checked, issues[] }` | 只读一致性审计，只报不修（§25.67） |
| `muxi:delivery:baseline` | `{ projectId, target }` | `{ samples, medianPortMs, medianQaMs, sufficient }` | 同项目同目标的历史耗时基准，供卡片把秒数写成倍数（§25.83/§25.84） |
| `muxi:delivery:stats` | `{ projectId, editPlanId?, target?, sinceDays? }` | `{ total, byStatus, decided, successRate, medianPortMs, windowDays, window }` | 交付历史统计：取消不进分母，判定 <3 次时不给成功率；给了 `sinceDays` 才返回窗口内的同口径数字（§25.86 / §25.109） |
| `muxi:delivery:overview` | `{ projectId, editPlanId?, queueLimit? }` | `{ aggregate, stats, health, queue, at }` | 面板轮询的一次性快照：同一屏的数字来自同一时刻（§25.107） |
| `muxi:delivery:reclaimables` | `{ projectId }` | `ReclaimReportDto` | 无引用项清单 + 清单指纹 `token`（§25.116） |
| `muxi:delivery:reclaim` | `{ projectId, token, paths, requestedBy? }` | `ReclaimRunResultDto` | 带指纹的安全删除：指纹不符整批拒绝；同一指纹只许成功一次；缺省归因由主进程补（§25.117、§25.136） |
| `muxi:delivery:reclaimHistory` | `{ projectId, limit? }` | `ReclaimHistoryDto` | 最近若干次清理的审计记录，新的在前（§25.118） |
| `muxi:delivery:diskUsage` | `{ projectId }` | `DiskUsageReportDto` | 成品/草稿/数据库三处占用：只扫不删、有界扫描（§25.115） |
| `muxi:delivery:planHistory` | `{ projectId, editPlanIds? }` | `PlanDeliveryCountDto[]` | 每条计划被交付过几次、最后一次成没成（§25.111） |
| `muxi:delivery:chainHistory` | `{ editPlanId, limit? }` | `DeliveryChainHistoryDto` |版本链上这个方案交出去过几次、哪一版成的（§25.142） |
| `muxi:delivery:draftFootprint` | `{ batchId }` | `DraftFootprintDto` |这个批次交付时会有几个草稿、素材复制多少字节（§26.11） |
| `muxi:delivery:exportBatchDraft` | `{ projectId, batchId, editPlanIds?, preferPortableBundle? }` | `BatchDraftExportResultDto` | 批次级一草稿多时间线剪映交付；系统库不兼容 5.9.x 时自动安全降级输出独立草稿包（§26.5 / §26.149） |
| `muxi:delivery:health` | `{ projectId }` | `{ state, checkedAt, ageMinutes, ready, fails, warns }` | 上次预检的结论与年龄：`unknown` ≠ `ready`，`stale` 表示不再担保（§25.87） |
| `muxi:delivery:retry` | `{ jobId }` | `DeliveryJobView` | 不自增 attempt（认领时才 +1）；不可重试码 → `not_retryable` |
| `muxi:delivery:retryFailed` | `{ projectId, editPlanId?, skipCodes? }` | `{ retried, skipped }` | 只重排后端判定可重试且次数未用尽的失败件；`skipCodes` 由界面按环境升级信号点名，被挡住的进 skipped（§25.36 / §26.30） |
| `muxi:delivery:executeNext` | `{ editPlanId }` 或 `{ jobId }` | `DeliveryJobView` | **宿主内部**：交付驱动认领并执行一条任务；界面不可调（白名单在 `tests/channel-sources.test.ts`） |

**字段名的唯一来源**：上表入参列由 `register-delivery-ipc.ts` 的 zod schema 生成，`tests/spec-ipc-fields.test.ts` 逐 channel 比对——文档与代码再出现字段名分歧时用例直接红。类型与约束不在表里重复，看 schema。`muxi:render:startVariant` 增加可选 `editPlanId` 尚未接线，列为下一阶段任务。
### 15.2 变更 channel（向后兼容）

| channel | 变更 | 兼容性 |
| --- | --- | --- |
| `muxi:render:startVariant` | 入参新增可选 `editPlanId` | 可空 → 旧调用不受影响；带值时写入 `render_jobs.edit_plan_id` 并跳过既有 segment 解析（改从 CEP 取） |
| `muxi:render:list` / `muxi:qa:*` | 返回值新增 `editPlanId` | 只增字段 |
| `muxi:workflows:*` | 不新增；delivery 由 workflow 内部调用服务层（§16.1），**不暴露 IPC** | 无变化 |

### 15.3 preload / 类型

- `src/preload/index.ts` 新增两个命名空间：`editPlans`（6 个方法）、`delivery`（7 个方法，含 `executeNext`），合计 13 个 channel；命名空间总数从 33 增到 35。
- `src/renderer/src/types/global.d.ts` 同步声明；**参数名与 zod schema 必须一一对应**（既有代码风格：preload 只做透传 + 类型，不校验；校验在 main）。
- 渲染层**不直接**接触文件系统、草稿路径；`draft_exports.draft_path` 只在 main 侧使用，IPC 返回值仅暴露 `draftName` 与 `timelineCount`（路径信息按项目相对化，避免 UI 拼路径）。

### 15.4 安全边界（`AGENTS.md` §4）

1. 全部新 channel 走 `withTrustedSender`（:82），入参与返回值双向 zod。
2. 路径类入参（`editPlanId`/`jobId`）一律按"ID 查库再取路径"，**不接受 UI 传路径**。
3. `spec` 入参大小上限 512 KiB（I14），超限直接拒（防 IPC 滥用）。
4. 不执行模型生成的命令：CEP 里没有任何 shell/命令字段（I11 禁止自由字段）。
5. `draft_exports.quarantined_path` 由 main 侧生成，不来自 IPC。

### 15.5 UI 影响（本轮不改，只登记未来需要展示的字段）

`aggregate`（含 `partial`）、per-target 状态徽标、`attempt/max_attempts`、`error_code` 人话映射、`checks[]` 里 `warn` 项、`version_guard` 的 blocked 原因。`【待确认 Q-07】`

---

## 16. workflow 接入

### 16.1 形态（不改状态机）

`【建议】` 在现有 `draft-build`/`jianying-export` 之后**不新增 stage**，而是让 `jianying-export` 执行器与一个新的 `delivery-trigger` 内部函数**调用服务层**：

```
stage(jianying-export) 完成 → executor 调 deliveryService.start({targets:['jianying','mp4']})
                            → 返回 jobs，写 artifact 'delivery_manifest'
                            → 不等待渲染完成（异步），stage 保持 completed
```

理由：workflow stage 粒度是"批"，交付粒度是"条/目标"；把等待塞进 stage 会让 stage 超时/重试语义污染（§5 方案 C 的失败模式）。

`【待确认 Q-10】` 如果产品需要"等所有交付完成才 human-review"，则改为 `human-review` 的进入条件检查 aggregate，而不是新增 stage。

### 16.2 契约字段（`contracts.ts`）

- 不新增 `permission` 枚举（`draft.write` 已覆盖草稿，`media.process` 覆盖 MP4）。
- `jianying-export` stage 的 `outputs` 增加 `delivery_manifest`（artifact key），`risk` 保持 `media_write`。
- `workflow.ts:5` description「不渲染、不导出成片」**必须改**（C3），但属实施阶段第一个 commit，本轮只登记。**注意区分**：这是**注释/描述文案**改动，不是 `stages` 数组、`permission`、`requiresApproval` 的改动——门禁只禁后者。实施时必须把"改 description"与"改状态机"分成两个 commit，并在 commit message 写明"仅注释"。
### 16.3 approval 门禁

- `requiresApproval` 保持不变（`human-review`）。
- 新增建议：MP4 target 若 `crf`/分辨率与 profile 默认不一致（人工覆盖），则 `requiresApproval=true`。`【建议】`

### 16.4 artifact key 规划

| key | 内容 | 说明 |
| --- | --- | --- |
| `edit_plans` | `{ plans: EditPlanView[] }` | 编译器产出快照 |
| `delivery_manifest` | `{ editPlanId, targets[{target,jobId,status}] }` | 触发结果 |
| `delivery_qa` | 跨输出 parity 报告 | C 类检查（§13.2） |

`【事实】` artifact key 唯一约束 `idx_workflow_artifacts_unique_key` 在 v14 :524-525，新增 key 需登记在 key 常量处（避免字符串散落）。

---

## 17. 可观测性

### 17.1 `delivery_events.kind` 取值

`created`、`claimed`、`progress`（可选，节流）、`artifact_written`、`verifying`、`succeeded`、`failed`、`cancelled`、`retry_scheduled`、`recovered_interrupted`、`quarantined_draft`、`quarantine_skipped`、`recreate_requested`。

### 17.2 指标

`delivery_backlog`（queued 数）、`delivery_duration_ms{target}`、`delivery_fail_total{error_code}`、`parity_mismatch_total`、`draft_quarantine_total{reason}`、`recover_total{layer}`。

### 17.3 错误码表（`delivery_jobs.error_code`）

| code | 可重试 | 来源 |
| --- | --- | --- |
| `spec_invalid` | ✗ | L1/L2 |
| `unsupported_schema` | ✗ | §8.3 |
| `source_missing` / `source_hash_mismatch` | ✗ | L3 |
| `budget_exceeded` | ✗（需改 spec） | L4 |
| `ffmpeg_exit` | ✓ | 渲染 |
| `io_transient` | ✓ | 文件系统 |
| `disk_full` | ✗ | 预检/写入 |
| `capcut_spawn_failed` | ✓ | `jianying-adapter.ts:300` |
| `capcut_lint_failed` | ✓（1 次后转 ✗） | lint 非 0 |
| `capcut_unsupported_library` | ✗ | 适配器的草稿库守卫拒绝：库里混了 11.x 加密/不可读工程、种子模板不是 5.9.x、或 `write_guard=refuse`。环境要整理，重试不会改变结果 |
| `version_guard_refused` | ✗（除非 forceWrite） | `write_guard=refuse` |
| `qa_failed` | ✓（重渲染） | §13.4 |
| `precondition_failed` | ✗ | 备份/草稿库不可写 |
| `recovered_interrupted` | ✓ | §12 |

---

## 18. 测试与验收

### 18.1 单元测试（30 条，编号即断言对象）

| # | 用例 | 断言 |
| --- | --- | --- |
| T01 | 规范序列化：键序无关 | 两种键序输入 → 同 `specSha256` |
| T02 | 规范序列化：数组顺序敏感 | 交换两段 → 哈希变 |
| T03 | 规范序列化：拒绝浮点 ms / `1.0` | 抛 `spec_invalid` |
| T04 | 规范序列化：NFC 归一 | NFD 文本与 NFC → 同哈希 |
| T05 | envelope 变化不影响哈希 | 改 `createdAt/planId/planVersion` → 哈希不变 |
| T05a | **I10** 版本单调 | 同 scope 两次 `plan_version=1` → 第二次因 `ux_edit_plans_version` 冲突被拒；`variant_id=null` 也生效（表达式索引用 `ifnull`） |
| T05b | **I12** 整数时间 | `srcInMs=1.5` / `9007199254740993` → `rejected`；合法大整数（安全范围内）通过 |
| T06 | I1 段序连续性 | 缺 index → reject |
| T07 | I2 时长冗余校验 | 手改 `expectedDurationMs` → reject |
| T08 | I3 段越界 | `srcOutMs > durationMs` → reject |
| T09 | I4 连续段空洞 | `continuous` 且不首尾相接 → reject |
| T10 | I5 禁 speed / 时长下限 | `speed=2.0` / 100ms → reject |
| T11 | I6 画布白名单 + 偶数 | 1080×1920 / 25fps 通过；1081×1920 拒（奇数，I6）；24.5fps 拒 |
| T12 | I7 重复 assetId | reject |
| T13 | I8 字幕越界 | reject |
| T14 | I9 outro 同轨 | reject |
| T15 | I11 绝对路径 | `C:\x` / `/x` → reject |
| T16 | I13 批次时长区间 | 读 `batches` 行，超界 reject |
| T17 | I14 体积/段数上限 | 513 KiB / 201 段 → reject |
| T18 | `frames(ms)` 有理数 | §9.4 六行断言 |
| T19 | `frameUs/ frameMs` | 29.97 下 30 帧 ≈ 1001ms |
| T20 | 时间线派生 | 三段 → start/end/total 精确匹配 |
| T21 | `toleranceMs(n)` | 29.97/48k：n=1 → 70；n=3 → 138；n=30 → **1056**（ceil(max(34, 21.34))+2+30×34），且随 n 单调 |
| T22 | `deliveryKey` 稳定性 | spec 同、profile 同 → 同 key；target 变 → 变 |
| T23 | `profileDigest` 隔离 | 只改 `crf` → key 变 |
| T24 | aggregate 派生表 | §10.3 的 **9** 个终态组合逐一断言（4 个 `partial`）；非终态 → `pending`/`running`；单 target → 取另一行 |
| T25 | aggregate 不落库 | 仓储层无写方法 / SQL 无该列 |
| T26 | 状态机合法迁移 | 非法 `queued→succeeded` 抛错 |
| T27 | 认领单飞 | 两个并发认领，只有一个成功 |
| T28 | 不可重试码 | `spec_invalid` retry 被拒 |
| T29 | `recreate` 生成新 key | `\|recreate:1` 后缀 |
| T30 | 侧车状态解析 | 侧车 `status` 四值：`created_pending_lint` → 隔离；`ready` → 进 verifying；`lint_failed` → failed；`quarantined` → 不再重试（`jianying-adapter.ts:244` 的既有三值 + SPEC 新增 quarantine 标记） |
### 18.2 集成测试（12 条，必须临时 `userData` + 临时 SQLite，`AGENTS.md` §7）

| # | 用例 | 关键点 |
| --- | --- | --- |
| I-T01 | v29→v30 迁移在库副本上执行 | 幂等、`foreign_key_check` 0 行、旧 `render_jobs` 不变 |
| I-T02 | 建 plan → validate → lock 全流程 | 状态与时间戳 |
| I-T03 | 非法 spec 不落库 | `edit_plans` 计数 0 |
| I-T04 | `delivery:start` 双 target 建两行 | key 不同，状态 queued |
| I-T05 | 重复 start（同 profile） | 只有一行，返回既有 |
| I-T06 | MP4 渲染 + A 类 QA | fixture 3 段拼出 143s（46+62+35），`plan_duration_match` pass（toleranceMs=138） |
| I-T07 | QA 失败 → `failed(qa_failed)`，不 succeeded | 状态断言 |
| I-T08 | 剪映 target：mock capcut-cli 成功 | `draft_exports` 一行，lint=0，侧车 ready |
| I-T09 | 剪映 target：lint 非 0 | `failed(capcut_lint_failed)`，草稿隔离不删 |
| I-T10 | 部分成功：mp4 成功 + jianying 失败 | aggregate=`partial`，mp4 行不被改写 |
| I-T11 | 崩溃恢复：模拟 running 行 + 无产物 | 恢复后 queued，不 +attempt |
| I-T12 | 崩溃恢复：草稿 ready + job running | 恢复→verifying→succeeded，不重写草稿 |

### 18.3 e2e（4 条，`e2e/` 现有打包 IPC 套件扩展）

| # | 用例 |
| --- | --- |
| E2E-01 | 打包后 IPC：`editPlans:create/validate` 经 preload 全链路（zod 拒绝非法入参） |
| E2E-02 | 双交付：单条 CEP 出 mp4 + 草稿，UI 聚合显示 `succeeded` |
| E2E-03 | 杀掉主进程后重启：delivery 收敛到终态，无重复产物 |
| E2E-04 | 双击式并发：连点两次 start，只产生一行 job |

约束（`AGENTS.md` §7）：`MUXI_USER_DATA_DIR` + `mkdtemp`；截图输出重定向到 `test-results/`，跑完 `git status` 复原。

### 18.4 真实剪映人工门禁（用户在场，本轮 NOT RUN）

- 在用户机器上用真实素材走一遍双交付；
- 剪映打开草稿，确认时间线可见、播放到结尾、片尾/模板轨正确；
- 记录 `write_guard` 值（当前路线图记录 11.8 = `refuse`，`--force-write` 仅在探针使用）；
- 证据落 `docs/acceptance/<日期>-spec-10/`。

### 18.5 验收标准（命令 + 期望，本轮全部 `NOT RUN`）

| 项 | 命令 | 期望 |
| --- | --- | --- |
| 类型 | `npm run typecheck` | exit 0 |
| 单测 | `npm test` | 全绿（基线 566/572，6 例并行超时已定性为抖动，见 §18.6） |
| 构建 | `npm run build` | exit 0 |
| 打包 | `npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs` | `out-ci/` 产出 |
| 打包 IPC | `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts`（先 `unset ELECTRON_RUN_AS_NODE`） | 全绿 |
| 迁移 | 副本库跑 v30 | `foreign_key_check` 0 行 |
| 双交付 | fixture 单 CEP | mp4 + 草稿，aggregate=`succeeded`；性崩溃重跑收敛 |
| 真实剪映 | 人工 | 用户签字 |

### 18.6 基线测量（2026-12-03，作为对照）

`【事实】` `npx tsc -b --noEmit` exit 0；`npx vitest run` 89 文件/572 用例 → 566 pass、6 fail（全部 `Test timed out in 5000ms`：`tests/workflow-analysis-idempotency.test.ts`、`tests/workflow-artifact-store.integration.test.ts`、`tests/workflow-auto-driver.test.ts`、`tests/workflow-dispatcher.test.ts`、`tests/workflow-maintenance.test.ts`、`tests/workflow-service.test.ts`）；这 6 个文件加 `--no-file-parallelism` 单跑 → 6 文件/65 用例全 PASS。结论：**并发下的 5s 超时抖动，非代码失败**；SPEC 实施后基线必须重新测量，不得引用本行为"当前状态"。

---

## 19. 范围边界

这一节保留**两个时点**的事实，不要混读：`SPEC 阶段`（2026-12-03，交付方案）与 `实施后`（2026-12-04，用户明确批准实施）。原稿只写了前者，读者会以为代码还没动——那与仓库现状相反。

### 19.1 SPEC 阶段的范围边界（历史记录，2026-12-03）

**做**：盘点（§3）、冲突分析（§4）、方案比较（§5）、CEP 契约（§7）、版本（§8）、时间语义（§9）、双交付状态机（§10）、幂等/重试（§11）、崩溃恢复（§12）、一致性 QA（§13）、v30 DDL（§14）、IPC 影响面（§15）、workflow 接入（§16）、可观测性（§17）、测试与验收（§18）、问题清单（§21）。

**不做**（当时，且需单独批准）：不写业务代码；不改 UI/workflow 状态机/`contracts.ts`；不执行 migration；不改 `AGENTS.md` 与 `docs/product/*` 责任源；不跑真实剪映与付费模型；不做实施计划（等 SPEC 获批）。

### 19.2 实施后的事实（2026-12-04）

用户在 2026-12-04 明确批准「按计划全部开发完毕，验收由用户最后做」，随后又要求「review 代码 + 修 bug + 提升体验」并多次「继续完善」。因此 19.1 的「不做」清单逐条发生了偏离，**以下是当前事实，逐条可查**：

| 19.1 的「不做」 | 当前事实 | 授权与证据 |
| --- | --- | --- |
| 不写业务代码 | 已实现：`src/main/edit-plan/*`、`src/main/services/edit-plan-service.ts`、`delivery-service.ts`、`delivery-ports.ts`、`delivery-driver.ts`、`delivery-qa.ts`、`delivery-preflight.ts`、`delivery-diagnostics.ts`、`delivery-jianying-input.ts`、`src/main/ipc/register-delivery-ipc.ts` | 用户批准实施；§25 各轮记录 |
| 不改 UI | 已改：`DualDeliveryPanel.tsx`、`EditPlanSegmentEditor.tsx`、`ExportPage.tsx` 挂载点 | 用户要求「提升体验感」 |
| 不改 workflow 状态机 / `contracts.ts` | **未改**（`contracts.ts` 与 stage 列表保持原样；`workflow.ts:5` 的 description 注释也未改） | 保持原状即符合原约束 |
| 不执行 migration | 已追加 **v30**（只追加、未改旧版，符合 `AGENTS.md` §3） | §14、`migrations.ts` 末尾 |
| 不改 `AGENTS.md` / `docs/product/*` | **仍未改**；§22 的修订建议依然挂着等你裁决 | 无授权 |
| 不跑真实剪映 / 付费模型 | **仍未跑**（fakes 与接口注入替代）；真机验收列为 AC-2 | 见验收清单 |
| 不做实施计划 | 改为直接实施（用户授权「直接按计划给我全部开发完毕」），未单独产出实施计划文档 | 用户指令原话 |

### 19.3 仍然不做（当前有效）

- 不改 `AGENTS.md`、不改 `docs/product/*` 现有责任源文字（§22 只列建议）。
- 不改 `src/main/workflows/contracts.ts`、不增删 workflow stage。
- 不读、不改剪映加密后的 `draft_content.json` / `draft_meta_info.json`。
- 不做需要付费模型调用的自动化验收（真机验收由用户执行）。
- 不动用户工作区里既有的未跟踪文件（13 个 `out-*/`、`docs/prompts/…`）。

### 19.4 人工验收的落点

打包态 e2e、真机剪映导出、真 MP4 帧级比对三项**机器不可达**，验收步骤、阈值与证据文件名统一写在 `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md`。SPEC 这边只保留结论口径：`PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。
## 20. 风险登记

| # | 风险 | 概率 | 影响 | 缓解 |
| --- | --- | --- | --- | --- |
| R1 | CEP 与 `variant_segments` 双真源漂移 | 中 | 高 | CEP 只由编译器写；`variant_segments` 降级为"候选落点"，不再被渲染器直接读（实施时统一入口） |
| R2 | 剪映加密不可回读 → B 类 QA 形同虚设 | 高 | 中 | 明确等级（§13.5）+ 侧车哈希 + `capcut lint/version` 双证据；不承诺像素级 |
| R11 | 适配器锁定剪映 **5.9.x** 模板，而现代剪映（11.x）草稿加密且 `write_guard=refuse` | **已发生** | 高 | 本机实测：库内 3 个可读工程全是 11.8.0 且 refuse、3 个不可读、**0 个 5.9.x 种子** → 真机剪映交付在当前环境必然被拦。缓解：预检 `draft_library` 提前说清并给出修法；后续需产品决策（支持 11.x 写入 / 提供 5.9.x 模板种子 / 明确「仅 5.9.x 环境受支持」）——见 §25.23 |
| R3 | 逐段重编码导致音画累积漂移 | 高 | 中 | §9.6 音频一次性拼接；`toleranceMs` 口径；`join_integrity` + `silence` 双检查 |
| R4 | 剪映 11.8 版本守卫拒绝 → jianying 常态 BLOCKED | 高 | 高 | Q-08 显式 forceWrite 选项；UI 显示 blocked 原因；不假装成功 |
| R5 | 32s/条 × N 条的草稿媒体拷贝撑爆磁盘 | 中 | 中 | `maxMediaCopyBytes` 预算（L4）+ 预检 `disk_full` |
| R6 | IPC 面扩大（158→169） | 高 | 低 | 全部 zod + `withTrustedSender`；不暴露路径 |
| R7 | 与 workflow dispatcher 争抢/重复触发 | 中 | 中 | `deliveryKey` 唯一 + `idempotencyKey = deliveryKey`（§11.4） |
| R8 | 误写用户真实草稿库 | 低 | **极高** | 写前备份 `root_meta_info.json`；`draftName` 冲突不覆盖；隔离不删除 |
| R9 | `planVersion` 并发编译冲突 | 中 | 低 | `UNIQUE(variant_id, plan_version)` + 重读重试 |
| R10 | 现有 6 例并行超时被误读为"实现引入的回归" | 中 | 低 | §18.6 基线写明；实施前后各测一次并在报告里并列 |

---

## 21. 待确认问题（只有产品负责人能裁决）

| # | 问题 | 为什么必须问 | 默认建议 | 不确认的后果 |
| --- | --- | --- | --- | --- |
| **Q-01** | 指定的 PRD/交接文档本轮不可达（§1.2）。是否授权以「用户本轮书面要求 + 本地责任源 + 代码事实」为 SPEC 基线？ | 若 PRD 里有明确的数据契约/时间语义决策，本 SPEC §7/§9 可能重做 | 接受本基线，PRD 到位后做一次 diff 评审 | SPEC 可能整体返工 |
| **Q-02** | MP4 是否升为**一等交付物**（与 `AGENTS.md` §1、`GAP:39` 直接冲突，C1/C2）？ | 决定 §10 的 mp4 target 是必需还是可选，决定两处责任源是否要改写 | 升为一等交付物，但仍以草稿为主交付 | 无法定稿 §10/§13 权重 |
| **Q-03** | 「剧情剪辑专家」的验收口径：是否确认 D1（连续展开）+ D2（时长可控）+ D3（双输出一致）三条即可判"专家级"？ | 本 SPEC §2 是**代 PRD 暂定** | 按 D1–D6 全量验收 | 验收标准漂移 |
| **Q-04** | CEP 是否需要**人工可编辑**（用户手动改段/换段）？ | 决定是否要 UI 编辑器与"人工覆盖"审计字段；本轮不改 UI | v1 只读（编译器产出），编辑走"重编译新版本" | 若需编辑，§8.2 需加 `editedBy` 语义 |
| **Q-05** | 剪映侧一致性只能到"结构 + CLI + 侧车"级（§13.5），是否接受？ | 决定验收话术与是否要求"草稿回读"专项攻关（GAP:40 明确不做） | 接受结构级，MP4 帧级 | 验收标准无法签字 |
| **Q-06** | MP4 渲染路径：复用 `render-service` 逐段方案，还是改一次性 `filter_complex concat`？ | 影响精度（§9.6）与性能，属实施细节但决定 QA 容差 | 逐段视频 + 一次性音频拼接（混合） | §9.7 容差无法定稿 |
| **Q-07** | 部分成功在 UI 怎么呈现（双徽标 vs 单一状态）？ | 本轮不改 UI，但 SPEC 需定义 `aggregate` 语义 | 双徽标 + 顶部派生状态 | §10.3 派生表可能不匹配 UI |
| **Q-08** | 剪映 `write_guard=refuse` 时是否允许用户**显式**开启 `--force-write`？ | 决定 jianying target 是常态 BLOCKED 还是可强制交付 | 允许显式开关，默认关，UI 明确风险 | 双交付在真实机器上退化 |
| **Q-09** | v30 DDL（§14.2）是否与本 SPEC 同批批准？`delivery:start` 是否要 `mode: ensure\|recreate`？ | 决定迁移时机与 IPC 形态 | 同批批准；保留 mode | 实施无法开工 |
| **Q-10** | 是否需要"批次级 delivery 聚合父任务"（一批 N 条 CEP 的总体进度）？ | 影响 §10 是否加一层，及 workflow `human-review` 进入条件 | 不加父任务，用 `muxi:delivery:aggregate` 聚合查询 | 大批次 UI 无总进度 |
| **Q-11** | 裁剪精度目标：帧精确（重编码成本高）还是"≤1 帧 + 关键帧友好"？ | 决定 ffmpeg 参数与验收严格度 | ≤1 帧 | 验收标准二义 |
| **Q-12** | 失败草稿目录：改为"隔离到 `._muxi_quarantine/` 不删除"是否接受（现实现会删，`jianying-adapter.ts:359`）？ | 与 `AGENTS.md` §6 张力；影响磁盘增长 | 隔离不删除 + 提供手动清理入口 | §12.3 无法落地 |
| **Q-13** | 是否允许把旧 `duration_match`（`Math.max(500, expected*5%)`，`src/main/media/qa.ts:459`）在新口径（§9.7）下**降级为 warn** 并标 `supersededBy`，以 `ruleset_version=2` 区分？ | 涉及历史报告语义与既有验收基线（§9.7 口径冲突） | 允许：新旧并存、规则版本号区分、历史报告不追溯 | §9.7 / §13.4 的实施口径无法定稿 |

---

## 22. 需同步修订的责任源（**本轮不改**，等批准）

| 文档 | 位置 | 需改内容 | 关联 |
| --- | --- | --- | --- |
| `AGENTS.md` | §1 第 4 段 | 「交付物是剪映草稿，不是 MP4」→ 若 Q-02 批准，改为"主交付=草稿；MP4 为一等交付物，渲染结果需过 CEP 一致性 QA" | C1 |
| `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` | :12 核心链路 / §2 产物寻址 / §4 内容哈希范围 | 核心链路补双交付；产物寻址补 `edit_plans`/`draft_exports` 的 artifact 与 DB 双存规则 | C1 |
| `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md` | :39 | 「不以 MUXI 渲染最终 MP4 作为当前交付目标」→ 按 Q-02 改 | C2 |
| `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` | §3 队列表 | 新增 `SPEC-10` 行（状态 `NOT RUN`） | 台账 |
| `src/main/workflows/short-drama-batch/workflow.ts` | :5 description | 删「不渲染、不导出成片」 | C3（实施期改） |
| `docs/chatgpt-handoff-2026-12-03.md` | :101 | 「剪映对接未实现」已过期 | C4 |
| 所有写「158 个 IPC handler」的文档 | — | 变 169（带测量日期） | §3.5 |

---

## 23. 证据索引（代码事实的定位）

| 主题 | 位置 |
| --- | --- |
| migrations 版本与风格 | `src/main/database/migrations.ts:3`、:14-21、:58-73、:974-990、:992 起 |
| variants 段模型 | `migrations.ts:171-182`；`variant_segments` v2 :185-192；v26 `variant_segment_assets` 重建 :888-912；`variant_plan_versions` v4 :258-267 |
| batches 预算 | `migrations.ts:150-168`；v25 :879-887 `max_hook_reuse`/`max_ending_reuse`；v28 :952-973 `quality_report` |
| approvals | `migrations.ts:194-201`（v2 建表）；v11 :394-410 加 `qa_report_id`/`invalidated_at` |
| workflow 契约 | `src/main/workflows/contracts.ts:2-21`（risk/permission/run 与 stage 状态/ValidationReport） |
| workflow 阶段表 | `src/main/workflows/short-drama-batch/workflow.ts:3-18`（:5 description 原文「不渲染、不导出成片」） |
| workflow 服务 | `src/main/workflows/workflow-service.ts:86,127,153,168,185,210` |
| render 服务 | `src/main/services/render-service.ts:190,197-206,294,413,507,595,648,704,774` |
| 幂等 link | `src/main/services/workflow-render-link.ts:16-21,87` |
| QA 规则（14 项 checkId） | `src/main/media/qa.ts:412`；checkId 见 :419-722；`qa_reports` 写入口 `render-service.ts:377,556` |
| 剪映适配器 | `src/main/workflows/short-drama-batch/jianying-adapter.ts:10,40-51,67,97-100,234-246,258,300,359,377,433,492` |
| 多时间线 | `src/main/workflows/short-drama-batch/multi-timeline-assembler.ts:150,278` |
| 剪映 executor | `src/main/workflows/short-drama-batch/executors.ts:744-800,803-825` |
| artifact store | `src/main/workflows/artifact-store.ts:58,64,108,118,161,164` |
| 人工验收清单（AC-1 打包态 / AC-2 真机剪映 / AC-3 真 MP4 帧级） | `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md` |
| IPC | `src/main/ipc/register-ipc.ts`（1641 行，158 handler，:82 `withTrustedSender`） |

---


## 24. 变更记录


| 日期 | 变更 | 状态 |
| --- | --- | --- |
| 2026-12-03 | 首版 SPEC：盘点 + 冲突分析 + 方案 B 推荐 + CEP 契约 + 双交付状态机 + v30 DDL + IPC/测试方案 | `NOT RUN`（待审阅） |
| 2026-12-04 | 代码评审后的行为修正（对应 §25）：新增交付调度器 `delivery-driver`（3s 串行 tick + 启动恢复 + 到期重排）并在 `src/main/index.ts` 接线、退出时 `abortAllRunningDeliveries()`；取消改走 `AbortController` 真正中断端口；C 类 parity 接进 `settle()`（两侧都 succeeded 才追加）；MP4 端口的段序标注 `sequenceSource:'spec'` 且 A 类段序降 warn（回显不是证据）；`readProgress` + `DeliveryJobView.progress` 提供 UI 进度；L3 新增 `source_range_bound`（I3 上界）；`deriveTimeline/deriveExpectedDurationMs` 改抛 `DeliveryError('spec_invalid')`；`deliveryKey` 命中他人计划时派生 `sha256(base|planId)` 防串行；B 类 `draft_name` 改校验命名规则（`draftNameTemplate` 降为展示/参考字段，adapter 才是命名责任源）；`severity` 的 pass 由 `blocking` 改 `info`；新增导出页「双交付（CEP）」面板（计划列表 + 状态 chip + 进度条 + 开始/校验/重试/取消/重新生成）。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 95 文件 / 636 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第二轮生产级补强（对应 §25.3）：`qa_failed` 变为可重试、`cancelled` 允许显式重试；剪映端口回传侧车结构字段，B 类新增 `sidecar_schema`/`sidecar_fingerprint`/`timeline_id_match`（读不到给 warn）；`draft_exports.checks_json` 真正落盘；草稿路径冲突判定改用 `normalizePathForCompare` 且跨项目比较，隔离后缀按 attempt 生成。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 96 文件 / 650 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第三轮：补上 CEP 生产入口（对应 §25.4）——新增 `src/main/edit-plan/from-variant.ts` 把方案确定性派生为 CEP（缺指纹/不可用/项目外一律拒绝）；`createEditPlanFromVariant` + `muxi:editPlans:createFromVariant` + preload 与面板入口；`createEditPlan` 补 I13 `batch_duration_window`（fail 即 rejected）。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 97 文件 / 659 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第四轮：交付后的可操作性（对应 §25.5）——`facts` 带 `outputPath`/`draftPath`（隔离后真实路径）；面板成功态加「打开成片/打开草稿」；新增 `src/renderer/src/lib/delivery-copy.ts`（21 个错误码的人话 + 阶段中文）与 `canRetry()` 作为重试唯一判据；`muxi:delivery:executeNext` 从 preload 与 `global.d.ts` 移除。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 98 文件 / 670 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第五轮：MP4 交付并入 render_jobs / qa_reports（对应 §25.6，收口 §25.2 #1 与 Q-14）——沿用 `render-service` 的「派生 clip」做法：`clips(status='derived')` → `render_jobs(succeeded, edit_plan_id)` → `qa_reports(ruleset_version=2, edit_plan_id)`；投影在 `settle()` 的 `afterSucceed` 同事务内完成；素材缺失时记 `artifact_projection_skipped` 且不判交付失败。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 99 文件 / 674 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第六轮：启动期隔离崩溃遗留草稿（对应 §25.7，§25.2 #3 一半）——`reconcileOrphanDrafts()` 只认侧车 `workflowRunId=delivery:<jobId>`，只改名不删除，已登记目录跳过，并写 `orphan_draft_quarantined` 事件；`startDeliveryDriver()` 接线。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 100 文件 / 679 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第七轮：审计载荷上限与幂等/并发不变量（对应 §25.8）——`delivery_events` 载荷封顶 4KiB（超出截断为 `{truncated,bytes,preview}`）；新增 `tests/delivery-idempotency.test.ts`（deliveryKey 恒定 / 逐 target profileDigest / 重复 start 不新增行 / canonicalJson 键序无关 / 并发 tick 只认领一次）。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 102 文件 / 684 用例 PASS，2026-12-04） |
| 2026-12-04 | 第八轮：主线程不冻 + 线上类型收敛（对应 §25.9）——L3 哈希改流式异步（`createReadStream` + `for await`），`validateCepDocument`/`validateEditPlan` 全链路 async；新增 `src/shared/schemas/delivery-ipc.ts` 与类型锁测试；修掉面板把 `aggregate.mp4`（状态字符串）当任务行用的真 bug，改为从 `aggregate.jobs` 取。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 102 文件 / 685 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第九轮：失败路径的脏数据窗口（对应 §25.10）——剪映端口抛错后立即按 `onlyDeliveryJobId` 扫描并隔离遗留草稿（窗口从「下次启动」缩到「同一 tick」）；新增 `cleanStaleRenderParts()` 在 MP4 渲染前清掉上一轮的 `part_*.mp4`，避免 concat 拼进旧片段。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 103 文件 / 689 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十轮：让「改一版」走得通（对应 §25.11）——修正 §8.2：`locked` 只锁内容、可被新版本取代（旧行保留 `locked_at`/`spec_sha256`）；`createEditPlanFromVariant` 与 IPC 支持 `supersedesPlanId`，面板每行加「改一版」；`listEditPlans` 返回 `{plans,total}` + `offset`，面板显示「已加载/总数」与「显示更多」。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 103 文件 / 690 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十一轮：段级改版（对应 §25.12）——新增 `reviseEditPlan()` 与 `muxi:editPlans:revise`（13 个契约 channel）；只换段清单、continuity 由服务端推导；新增 `EditPlanSegmentEditor`（上移/下移/删除/角色/静音/保存为新版本）；SPEC §15.1 的 lock 语义与 channel 计数同步更新。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 104 文件 / 695 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十二轮：版本差异（对应 §25.13）——新增 `src/main/edit-plan/diff.ts` 与 `compareEditPlans()`、IPC `muxi:editPlans:diff`（14 个契约 channel）；面板「对比上一版」。按「素材 + 入点」对齐，删段不误报重排；跨项目比较拒绝。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 105 文件 / 702 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十三轮：版本链（对应 §25.14）——新增 `getPlanChain()` 与 IPC `muxi:editPlans:chain`（15 个契约 channel）；递归 CTE + `UNION` 去重，脏数据成环也终止；面板显示 `v1 → v2 → v3` 可点击 chip。明确 `planVersion` 为项目级单调计数、链关系只由 `supersedes_plan_id` 决定。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 106 文件 / 707 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十四轮：入口收敛（对应 §25.15）——新增 `regenerateEditPlanFromPlan()` 与 IPC `muxi:editPlans:regenerate`（16 个契约 channel）；表格行「改一版」改名「重生成」并改走 `regenerate`（原来误调 `createFromVariant`，会静默丢弃段级改动）；顶部入口改为「开一条新线」。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 107 文件 / 711 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十五轮：交付前预检（对应 §25.16）——新增 `src/main/services/delivery-preflight.ts` 与 IPC `muxi:delivery:preflight`（17 个契约 channel）；六项检查：计划状态 / 素材可读 / 输出目录可写 / 磁盘余量 / 草稿库可写 / capcut-cli 版本；面板加「预检」并按 pass-warn-fail 逐条展示。刻意不重算素材哈希（属 L3）。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 108 文件 / 717 用例 PASS；`npm run build` PASS，2026-12-04） |
| 2026-12-04 | 第十六轮：预检成为 start 的强制闸门（`preflight_failed` / `preflight_needs_ack`，IPC 算快照、服务层判定，确认留痕）；EST 109 文件 / 722 用例 PASS |
| 2026-12-03 | 按本 SPEC 实施后回填三处偏差：① v30 的 target 一致性 CHECK 改为"只禁串类型"，因为 mp4 任务创建时还没有 render_job_id；`status` 补 `DEFAULT 'queued'`；② `delivery_jobs` 表级 CHECK 移到列定义之后（SQLite 语法要求）；③ §9.7/T21 的 n=30 容差由笔误的 1050 更正为公式真值 1056。另新增 1 个宿主内部 channel `muxi:delivery:executeNext`（12 个契约 channel 之外，认领并执行一条任务）。 | 实现 PASS（`tsc -b --noEmit` 0 error；`vitest run` 93 文件 / 624 用例全 PASS；`npm run build` PASS，2026-12-03） |
| 2026-12-04 | 第十七轮：CEP→剪映映射抽成纯函数（`delivery-jianying-input.ts`）并用适配器真实编译器做验收（7 例）；确认字幕轨当前不写入草稿；EST 110 文件 / 729 用例 PASS |
| 2026-12-04 | 第十八轮：失败诊断包（`delivery-diagnostics.ts` + `delivery:diagnose`/`exportDiagnostics`，面板「诊断包」按钮，created 事件记预检摘要）；EST 111 文件 / 733 用例 PASS |
| 2026-12-04 | 第十九轮：纵向自检（`delivery-vertical.test.ts`）+ 诊断包 `checks` 永远数组；EST 112 文件 / 734 用例 PASS |
| 2026-12-04 | 第二十轮：人工验收清单（`docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md`）——把 AC-1/AC-2/AC-3 三项 NOT RUN 写成可照着点的步骤、判定阈值、证据文件名与「按错误码查第一动作」表 |
| 2026-12-04 | 第二十一轮：§19 重写为「SPEC 阶段历史边界 + 实施后事实 + 当前仍不做 + 人工验收落点」——原稿只写「不写业务代码」，与仓库现状相反 |
| 2026-12-04 | 第二十二轮：真编码器/真 CLI 自检 + capcut 错误分类（新增 `capcut_unsupported_library`，§25.21） |
| 2026-12-04 | 第二十三轮：预检提前问「草稿库守卫」（§25.22），`preflightDelivery` 转 async |
| 2026-12-04 | 第二十四轮：实测 5.9.x 种子缺失 → 真机剪映交付不可行（§25.23、R11、Q-15） |
| 2026-12-04 | 第二十五轮：场景检测实测不可靠（漏测切点）→ 改为缩略帧来源比对（§25.24） |
| 2026-12-04 | 第二十六轮：坏素材的失败指到具体段（§25.25）——`SegmentRenderError` + `failed` 事件带 details |
| 2026-12-04 | 第二十七轮：错误码单一定义源 + 文案表穷尽（§25.26）——`DELIVERY_ERROR_CODES` 派生类型、`Record<DeliveryErrorCode, …>` 让 tsc 代替人肉对表 |
| 2026-12-04 | 第二十八轮：交付卡片显示证据 chip（§25.27）——「没有证据」必须显式写成「未核」，不能静默 |
| 2026-12-04 | 第二十九轮：交付场景集（`tests/delivery-scenarios.test.ts` + `docs/acceptance/2026-12-04-spec-10/SCENARIOS.md`，§25.28）——坏素材/目录不可写/草稿撞名/中途取消/崩溃恢复各一条，验的是用户看到的结论 |
| 2026-12-04 | 第三十轮：耗时可见（§25.29）——终态事件记 `portMs`/`qaMs`，卡片显示「已用/约剩/用时」，进度 <5% 时不给估算 |
| 2026-12-04 | 第三十一轮：画面比对的覆盖范围必须自证（§25.30）——`checked/skipped/unverified` 三分离，「没核到」降 warn 而不是判 fail |
| 2026-12-04 | 第三十二轮：主路径验收脚本（`tests/acceptance-run.test.ts`，§25.31）——方案→CEP→预检→交付→QA→证据一条真链路，10 行可打印结论 |
| 2026-12-04 | 第三十三轮：`npm run acceptance`（`scripts/acceptance.mjs` + package.json 脚本，§25.32）——主路径验收从 vitest 日志里独立出来，一行一个结论 |
| 2026-12-04 | 第三十四轮：验收报告接入主路径验收输出（`evidence/acceptance-run-2026-12-04.txt`，报告 §1a）——AC-3 MP4 侧从 NOT RUN 改为 PASS（机器侧），AC-2 如实标 BLOCKED |
| 2026-12-04 | 第三十五轮：CEP 入口选择器的过滤与记忆（`DualDeliveryPanel.tsx` + `tests/cep-entry-selector.test.ts`，§25.34）——批次 >8 才显示过滤框，选择记忆按项目存 localStorage |
| 2026-12-04 | 第三十六轮：项目交付队列（`listDeliveryJobs` 过滤 + `delivery-queue.ts` + 面板队列区，§25.35）——过滤放进 SQL，避免长尾失败把在跑的任务挤出窗口 |
| 2026-12-04 | 第三十七轮：批量重试可重试失败件（`retryFailedDeliveries` + `muxi:delivery:retryFailed` + 队列按钮，§25.36）——只碰 failed，跳过项必须带原因 |
| 2026-12-04 | 第三十八轮：首次使用三步引导（`src/renderer/src/lib/delivery-onboarding.ts` + 面板引导条，§25.37）——只指下一步，走通后自动消失 |
| 2026-12-04 | 第三十九轮：计划表筛选与键盘导航（`src/renderer/src/lib/plan-filter.ts`、`plan-keyboard.ts` + 面板，§25.38）——按「能不能对它做事」分组，行可聚焦、方向键移动 |
| 2026-12-04 | 第四十轮：失败项可展开并复制成纯文本报告（`src/renderer/src/lib/delivery-report.ts` + 面板 JobCard，§25.39）——证据从 checks[].evidence 摊平，复制失败有兜底 |
| 2026-12-04 | 第四十一轮：错误码对应可执行的排查清单（`src/renderer/src/lib/delivery-troubleshooting.ts` + 面板，§25.40）——26 个码全覆盖，写不出动作的兜底话被测试禁止 |
| 2026-12-04 | 第四十二轮：预检问题默认展开、通过项可收起（`src/renderer/src/lib/preflight-view.ts` + 面板，§25.41）——问题永远在屏幕上，`ready` 不在界面重算 |
| 2026-12-04 | 第四十三轮：版本差异从一句摘要变成逐段可读（`src/renderer/src/lib/plan-diff-view.ts` + 面板，§25.42）——未知字段原样透出，一致/仅样式变化都说清 |
| 2026-12-04 | 第四十四轮：版本链上任意两版对比（`src/renderer/src/lib/plan-chain-compare.ts` + 面板基线选择器，§25.43）——默认上一版，方向与不可比原因都写清 |
| 2026-12-04 | 第四十五轮：预检快照的时效与覆盖面（`delivery-preflight.ts` 带 targets/specSha256 + 闸门核对 + 面板时效文案，§25.44）——旧快照放行等于没预检 |
| 2026-12-04 | 第四十六轮：startDelivery 的组合不变量测试（`tests/delivery-invariants.test.ts`，固定种子 60 组，§25.45）——把「参数搭配」当风险面来测，而不是只测单条路径 |
| 2026-12-04 | 第四十七轮：拆出任务卡并做服务端渲染测试（`DeliveryJobCard.tsx` + `delivery-labels.ts` + `tests/delivery-job-card.render.test.ts`，§25.46）——按钮矩阵从「只能人工点」变成断言 |
| 2026-12-04 | 第四十八轮：拆出交付队列并断言其三条展示规则（`DeliveryQueue.tsx` + `tests/delivery-queue.render.test.ts`，§25.47）——面板 1111 → 1064 行 |
| 2026-12-04 | 第四十九轮：预检与差异两块拆成组件并补渲染断言（`DeliveryPreflightPanel.tsx`、`PlanDiffPanel.tsx`、`diffSummary`，§25.48）——面板 1064 → 947 行，默认视图只放问题 |
| 2026-12-04 | 第五十轮：把 CEP 入口的过滤/记忆/默认选择变成被测的产品代码（`src/renderer/src/lib/cep-entry.ts`，§25.49）——上一版测试抄了一份实现，改产品不会变红 |
| 2026-12-04 | 第五十一轮：「实现只有一份」守卫（`tests/implementation-uniqueness.test.ts`，§25.50）——并做了注入式反证，确认它真的会红 |
| 2026-12-04 | 第五十二轮：**修掉「预检按钮点了必然 TypeError」**，并加三处 channel 一致性守卫（`src/preload/index.ts`、`tests/ipc-contract-consistency.test.ts`，§25.51）——preload 少一个方法，tsc 不会报，只有用户点下去才报 |
| 2026-12-04 | 第五十三轮：入参契约收成一份，并用类型级闸门挡住「界面传了、后端收不到」（`src/preload/ipc-contracts.ts`、`register-delivery-ipc.ts` 末尾锁，§25.52）——zod 静默丢弃未知字段，这类错误以前只有用户点了才知道 |
| 2026-12-04 | 第五十四轮：给入参锁本身加守卫（`tests/ipc-input-lock.test.ts`，§25.53）——删掉那行断言 tsc 不报，只有用例会红；注入式反证通过 |
| 2026-12-04 | 第五十五轮：锁粒度落到 channel，补齐 `editPlans:lock` 缺失的断言（`DELIVERY_CHANNEL_LOCK_KEYS`，§25.54）——schema 级比较放过了共用 schema 的 channel |
| 2026-12-04 | 第五十六轮：状态机的「不可能迁移」用例（`tests/delivery-state-transitions.test.ts`，§25.55）——含真并发取消的迟到写入场景 |
| 2026-12-04 | 第五十七轮：扫描对坏目录逐条容错 + 隔离失败不再谎报（`delivery-service.ts` 的 `quarantineDraftPath` / `reconcileOrphanDrafts`、`tests/delivery-recovery-scan.test.ts`，§25.56）——改名没成功却记「已隔离」，等于给人工排查递假证据 |
| 2026-12-04 | 第五十八轮：MP4 产物也做磁盘核对，不在磁盘就不投影（`delivery-qa.ts` 的 `mp4_output_present`、`delivery-service.ts` 的投影前置条件、`tests/delivery-projection.test.ts`，§25.57）——上一轮只修了草稿一侧 |
| 2026-12-04 | 第五十九轮：**修掉 recreate 的读改写竞态**，并把「终态写入必须带状态谓词」变成断言（`delivery-service.ts`、`tests/delivery-terminal-writes.test.ts`，§25.58）——读与写之间任务可能刚被拉起，重置 attempt 会造出第二个执行者 |
| 2026-12-04 | 第六十轮：`edit_plans` 的校验/锁定写回也条件化（`edit-plan-service.ts`、`tests/delivery-terminal-writes.test.ts` 扩展到两表，§25.59）——同类竞态在计划服务里还有两处 |
| 2026-12-04 | 第六十一轮：全仓「缺状态谓词」棘轮（`tests/delivery-terminal-writes.test.ts`，§25.60）——扫描出 44 处，冻结基线只许减 |
| 2026-12-04 | 第六十二轮：棘轮首次下调 44→35，`render_jobs` 9 处补谓词（`render-service.ts`，§25.61）——认领不到就换人，不并行写同一路径 |
| 2026-12-04 | 第六十三轮：棘轮 35→28，`clips` 7 处补谓词 + `updateJob` 盲区用类型关掉（`render-service.ts`，§25.62）——`updateJob({status})` 现在是编译错误 |
| 2026-12-04 | 第六十四轮：棘轮 28→18，`workflow_runs` 10 处收进 `setRunStatus`（`workflow-service.ts`，§25.63）——写窄的条件被两条既有用例撞出来 |
| 2026-12-04 | 第六十五轮：棘轮 18→12，阶段与识别任务的 6 处状态写入补谓词（`workflow-service.ts` / `maintenance.ts` / `analysis-service.ts`，§25.64）——`analysis_runs` 的实际数量比基线记的多 1 |
| 2026-12-04 | 第六十六轮：棘轮清零 12→0（8 个模块、12 处），并把三个自己改出的回归写进文档（§25.65）——窄条件比宽条件危险 |
| 2026-12-04 | 第六十七轮：`JobFieldPatch` 编译期上锁 + 子行回填带状态（`render-service.ts`、`delivery-service.ts`、`tests/render-job-field-patch.test.ts`，§25.66）——`@ts-expect-error` 把「不许写状态」变成可执行断言 |
| 2026-12-04 | 第六十八轮：交付数据自洽审计（`delivery-consistency.ts` + `muxi:delivery:audit`，§25.67）——只报不修，新增 channel 被三道守卫同时逼同步 |
| 2026-12-04 | 第六十九轮：自检接进面板（`DeliveryAuditPanel.tsx` + `delivery-audit-view.ts`，§25.68）——只报告不改写，按误导程度排序 |
| 2026-12-04 | 第七十轮：诊断包带自洽审计（`delivery-diagnostics.ts`、`delivery-ipc.ts`，§25.69）——一次回答「为什么失败」与「数据对不对」 |
| 2026-12-04 | 第七十一轮：主路径自检 10→12 行（`tests/acceptance-run.test.ts`，§25.70）——自检与诊断包字段完整性进入真交付验收 |
| 2026-12-04 | 第七十二轮：SPEC 与代码漂移守卫（`tests/spec-drift.test.ts`，§25.71）——16 条结论逐条对应符号，注入式反证过 |
| 2026-12-04 | 第七十三轮：半自动漂移扫描（`tests/spec-identifiers.test.ts`，§25.72）——抓到文档 5 处 `deliveryJobId` 与实现 `jobId` 不一致 |
| 2026-12-04 | 第七十四轮：§15.1 入参表改由 schema 生成并被 `tests/spec-ipc-fields.test.ts` 钉住（§25.73）——删掉「读作」补丁，纠正 17→21 |
| 2026-12-04 | 第七十五轮：预检边界值表驱动（`delivery-preflight.ts` 注入 `freeBytes`、`tests/delivery-preflight-boundaries.test.ts`，§25.74）——2 倍/1 倍/差 1 字节/读不到五档 |
| 2026-12-04 | 第七十六轮：时间函数边界表驱动（`tests/delivery-time-boundaries.test.ts`，§25.75）——ETA 5% 与 100% 两个闸口、时钟回拨归零、9 vs 10 分钟阈值 |
| 2026-12-04 | 第七十七轮：进度只增不减（`recordProgress`、`tests/delivery-progress-monotonic.test.ts`，§25.76）——按段渲染的 percent 回退会让 ETA 从 3 分钟跳到 18 分钟 |
| 2026-12-04 | 第七十八轮：进度读取按写入顺序（`readProgress` 改 `rowid`、`tests/delivery-event-order.test.ts`，§25.77）——时钟回拨时按时间倒序会取到旧进度 |
| 2026-12-04 | 第七十九轮：`readTimings` 与诊断包事件窗口（`delivery-service.ts`、`delivery-diagnostics.ts`，§25.78）——升序 `LIMIT 200` 取到的是最早的 200 条 |
| 2026-12-04 | 第八十轮：事件序列号（`delivery-diagnostics.ts`、`delivery-ipc.ts`，§25.79）——同毫秒事件靠 `seq`(rowid) 分先后，窗口截断不重编号 |
| 2026-12-04 | 第八十一轮：卡片时间线（`delivery-timeline.ts`、`DeliveryJobCard.tsx`、`DualDeliveryPanel.tsx`，§25.80）——读成人话，编号取 `seq` 相对位置 |
| 2026-12-04 | 第八十二轮：步间隔与慢步标记（`delivery-timeline.ts`、`DualDeliveryPanel.tsx`，§25.81）——慢步常在中间；时钟回拨给 null 不给负数 |
| 2026-12-04 | 第八十三轮：历史耗时基准（`src/main/services/delivery-baseline.ts` + 诊断包 `baseline` 字段，§25.83）——把绝对值换成同项目同目标的中位数倍数 |
| 2026-12-04 | 第八十四轮：任务卡耗时带参照系（`src/renderer/src/lib/delivery-timings.ts` + `muxi:delivery:baseline`，§25.84）——把 Diagnostic 里的中位数搬到卡片上 |
| 2026-12-04 | 第八十五轮：没有进度时的剩余时间（`src/renderer/src/lib/delivery-timing.ts` 的 `estimateRemaining`，§25.85）——用历史中位数兜住前 5%，并标明来源 |
| 2026-12-04 | 第八十六轮：交付历史统计（`src/main/services/delivery-stats.ts` + `muxi:delivery:stats`，§25.86）——取消不进分母，样本不足不给百分比 |
| 2026-12-04 | 第八十七轮：环境健康快照（`src/main/services/delivery-health.ts` + `src/renderer/src/lib/delivery-health-view.ts`，§25.87）——没查过 ≠ 正常，过期 ≠ 有问题 |
| 2026-12-04 | 第八十八轮：队列头一句话（`src/renderer/src/lib/delivery-queue-health.ts`，§25.88）——12 个失败归到同一个原因上，没有证据就不下结论 |
| 2026-12-04 | 第八十九轮：环境归因表收进 shared（`src/shared/delivery-environment.ts`，§25.89）——队列头与诊断包引用同一张表，不再各抄一份 |
| 2026-12-04 | 第九十轮：诊断摘要四行（`src/renderer/src/lib/delivery-diagnostic-summary.ts` + `DeliveryDiagnosticSummary`，§25.90）——排障先看四行结论，文件仍在 |
| 2026-12-04 | 第九十一轮：按原因聚合失败（`src/renderer/src/lib/delivery-failure-breakdown.ts`，§25.91）——「12 个失败，其中 9 个是草稿库」可直接读出来并可点选 |
| 2026-12-04 | 第九十二轮：整批派生 CEP（`createEditPlansFromBatch` + `muxi:editPlans:createFromBatch` + 面板「整批生成」，§25.92）——一条坏掉不拖累其余，已在计划的方案跳过而不是再堆一条空版本 |
| 2026-12-04 | 第九十三轮：计划表直接说清「为什么不能交付」（`src/renderer/src/lib/plan-blockers.ts` + 表格行内提示，§25.93）——rejected 不再是只有两个字的状态 |
| 2026-12-04 | 第九十四轮：片段来源只读表（`src/renderer/src/lib/plan-segments.ts` + 面板「片段来源」，§25.94）——成片第几段用了哪条素材的哪一段，不用再回方案页对照 |
| 2026-12-04 | 第九十五轮：段级微调 ±0.5s 与「拆接」提示（`src/renderer/src/lib/plan-segment-nudge.ts` + 编辑器行内按钮，§25.95）——不用再人肉算毫秒出点 |
| 2026-12-04 | 第九十六轮：批次窗口出现在改之前（`src/renderer/src/lib/plan-window.ts` + 编辑器时长条，§25.96）——不再「保存成功但交付按钮不亮」 |
| 2026-12-04 | 第九十七轮：段改动本地暂存，基线变了就丢弃（`src/renderer/src/lib/segment-draft-store.ts` + 编辑器静默暂存，§25.97）——切走再切回不会白改一遍 |
| 2026-12-04 | 第九十八轮：计划行显示批次名与方案标题（`src/renderer/src/lib/plan-origin.ts` + 面板逐批次补标题，§25.98）——选对计划从猜变成读 |
| 2026-12-04 | 第九十九轮：列表链头标记（`src/main/services/edit-plan-service.ts` 的 `supersededIds` + 面板版本格，§25.99）——平铺表里也能看出哪个是当前版本 |
| 2026-12-04 | 第一百轮：列表的链内差异摘要（`src/renderer/src/lib/plan-chain-delta.ts` + 面板来源行，§25.100）——不点开「对比上一版」也能看出这版改了什么 |
| 2026-12-04 | 第一百零一轮：交付任务带计划版本（`DeliveryJobView.planVersion`/`planIsHead` + 队列版本标签，§25.101）——平铺的队列里也能看出「这是哪一版的结局」 |
| 2026-12-04 | 第一百零二轮：队列行打开产物（`artifactPathOf` + `DeliveryQueue` 行内按钮，§25.102）——历史版本的成功产物不必先选中那一版才能打开 |
| 2026-12-04 | 第一百零三轮：队列里的兄弟目标（`siblingJob`/`siblingNote` + 行内 chip，§25.103）——一个成功一个失败时，行内就能看见另一侧的结局 |
| 2026-12-04 | 第一百零七轮：面板快照（`src/main/services/delivery-overview.ts` + `muxi:delivery:overview`，§25.107）——一屏四个数字不再来自四个时刻 |
| 2026-12-05 | 第一百零八轮：进度事件裁剪（`pruneProgressEvents` + driver 启动时调用，§25.108）——遥测可以丢，审计不能 |
| 2026-12-05 | 第一百零九轮：交付统计加时间窗口（`deliveryStats({ sinceDays })` + `windowLine`，§25.109）——总量会被历史稀释 |
| 2026-12-05 | 第一百一十轮：交付来源证据行（`src/renderer/src/lib/delivery-provenance.ts`，§25.110）——只有指纹能把成片钉到版本上 |
| 2026-12-05 | 第一百一十一轮：计划行的交付足迹（`planDeliveryHistory` + `muxi:delivery:planHistory` + `plan-delivery-badge.ts`，§25.111）——选版本时先看交过几次 |
| 2026-12-05 | 第一百一十二轮：计划表排序（`src/renderer/src/lib/plan-sort.ts` + 面板，§25.112）——三种显式序，「没交过」排在「零失败」之后 |
| 2026-12-05 | 第一百一十三轮：跨计划选择集与影响预检（`src/renderer/src/lib/plan-selection.ts` + 计划表复选框，§25.113）——批量之前先说清每条会怎样 |
| 2026-12-05 | 第一百一十四轮：并发预算（`src/renderer/src/lib/delivery-budget.ts` + 选择集汇总条，§25.114）——交付是串行的，磁盘是唯一会互相挤压的资源 |
| 2026-12-05 | 第一百一十五轮：磁盘占用（`src/main/services/delivery-disk-usage.ts` + `muxi:delivery:diskUsage`，§25.115）——「越跑越满」第一次有数字 |
| 2026-12-05 | 第一百一十六轮：可清理清单（`src/main/services/delivery-reclaim.ts` + `muxi:delivery:reclaimables`，§25.116）——只报无引用项，删除留给下一步 |
| 2026-12-05 | 第一百一十七轮：带指纹的安全删除（`src/main/services/delivery-reclaim.ts` + `muxi:delivery:reclaim`，§25.117）——清单变了就一项都不删 |
| 2026-12-05 | 第一百一十八轮：清理审计留痕（`reclaim_records` v31 + `muxi:delivery:reclaimHistory`，§25.118）——删了什么、多大、按哪份清单 |
| 2026-12-05 | 第一百一十九轮：删除前只读快照（`src/main/services/delivery-reclaim-trash.ts`，§25.119）——删错了至少看得见删了什么 |
| 2026-12-05 | 第一百二十轮：复用成功任务前先确认产物还在（`startDelivery` 返回 `reused`/`revived`，§25.120）——幂等从「不重建行」推进到「不做无用功」 |
| 2026-12-05 | 第一百二十一轮：复用/重做讲给用户听（`src/renderer/src/lib/delivery-reuse-note.ts`，§25.121）——省下的渲染要说，重做的原因更要说 |
| 2026-12-05 | 第一百二十二轮：交接说明（`src/renderer/src/lib/delivery-handoff.ts` + 面板按钮，§25.122）——终态按钮铺满时，缺的是导航 |
| 2026-12-05 | 第一百二十三轮：CEP 带上字幕（`src/main/edit-plan/captions.ts` + from-variant + 面板，§25.123）——数据一直在库里，缺的是接进 CEP；模式只能是校对用 |
| 2026-12-05 | 第一百二十四轮：字幕烧录（`src/main/edit-plan/subtitles.ts` + `ffmpegBurnSubtitles` + 端口，§25.124）——单独一遍，路径转义靠四种写法实测 |
| 2026-12-05 | 第一百二十五轮：烧录开关（`createEditPlanFromVariant({burnCaptions})` + `src/renderer/src/lib/caption-burn-choice.ts`，§25.125）——意图要能记住，否则第二次生成会静默退回 |
| 2026-12-05 | 第一百二十六轮：交付指纹核对（`src/main/services/delivery-fingerprint.ts` + 诊断包，§25.126）——三者都能重算，所以可证伪 |
| 2026-12-05 | 第一百二十七轮：指纹进摘要（`src/renderer/src/lib/delivery-diagnostic-summary.ts`，§25.127）——先确定结论属于哪一版，再谈这版对不对 |
| 2026-12-05 | 第一百二十八轮：重做按钮按状态+版本分派（`recreateAvailability`，§25.128）——失败件跑旧版本时，重试它没有意义 |
| 2026-12-05 | 第一百二十九轮：版本格带上当前版本交付数（`planDeliveryHistory.currentVersion` + `plan-version-view.ts`，§25.129）——交付过 ≠ 当前内容被验过 |
| 2026-12-05 | 第一百三十轮：按钮叫对名字与提示条（`deliverButtonLabel` / `currentVersionNotice`，§25.130）——交付过 ≠ 这一版交付过 |
| 2026-12-05 | 第一百三十一轮：筛选条加「未验当前版」（`needsCurrentVersionDelivery` / `plan-filter.ts` 的 `factsOf`，§25.131）——版本维度不是状态维度 |
| 2026-12-05 | 第一百三十二轮：批量交付（`startDeliveries` / `muxi:delivery:startMany`，§25.132）——局部成功，逐条核对版本指纹 |
| 2026-12-05 | 第一百三十三轮：批量交付的版本指纹必填（`startDeliveries` + IPC schema，§25.133）——缺一条整批拒绝，不降级成无核对 |
| 2026-12-05 | 第一百三十四轮：重试与重做的边界（`delivery-service.ts` 的 `planVersionDrifted`/`headPlanOf`，§25.134）——计划改过之后，重试被拒并指向重做 |
| 2026-12-05 | 第一百三十五轮：漂移时说出重做的代价（`delivery-budget.ts` 的 `redoCostLine`，§25.135）——同一套估算口径，不另立经验值 |
| 2026-12-05 | 第一百三十六轮：清理审计可归因 + 同一清单只许删一次（`operator-identity.ts`、v32 `reclaim-attribution`，§25.136）——从「发生过」到「谁决定的」 |
| 2026-12-05 | 第一百三十七轮：诊断包带上清理记录与「第一嫌疑人」提示（`delivery-diagnostics.ts`、`delivery-reclaim-hint.ts`，§25.137）——产物不见了，先看是不是刚被清理 |
| 2026-12-05 | 第一百三十八轮：把本次失败和上次成功摆在一起（`delivery-comparison.ts`，§25.138）——同一内容成功过就查环境，内容改过就先看改动 |
| 2026-12-05 | 第一百三十九轮：同一环境项反复失败时升级成一个动作（`delivery-env-escalation.ts` + `EnvEscalationStrip.tsx`，§25.139）——三次 disk_full 不是三个错误，是一句「腾多少」 |
| 2026-12-05 | 第一百四十轮：环境项没解决时，重试按钮改成「先处理它」（`delivery-retry-gate.ts`，§25.140）——只拦确有失败卡在它上面的环境项 |
| 2026-12-05 | 第一百四十一轮：成功时记下从第几次失败恢复（`facts.recoveredFrom` + `recoveryNote`，§25.141）——重试三次成功与一次成功不再长得一样 |
| 2026-12-05 | 第一百四十二轮：方案级交付史按版本链串起来（`delivery-chain.ts` + `muxi:delivery:chainHistory`，§25.142）——v1 的失败不因 v2 成功而消失 |
| 2026-12-05 | 第一百六十三轮：批次剩余十二个入口契约化，挖出「界面传不进去」的 `maxHookReuse`/`maxEndingReuse`（`src/shared/schemas/ipc.ts` + `batch-contracts.ts`，§25.163）——服务端一直支持，界面从来没有传过 |
| 2026-12-05 | 第一百六十四轮：Provider 入参契约化，读角色的枚举把「拼错」和「没设」分开（`src/shared/schemas/ipc.ts` + `provider-contracts.ts`，§25.164）——getRole 曾用宽容字符串，打错一字母即显示「未配置」 |
| 2026-12-05 | 第一百六十五轮：两个聊天入口共用历史上限，界面先裁剪（`chat-limits.ts` + `chat-history.ts`，§25.165）——agentChat 曾限 1200 字，1300 字的回复会让下一次提问整次失败 |
| 2026-12-05 | 第一百六十六轮：开发者对话的历史也并入共享上限（`developerChatSchema` + `trimChatHistory`，§25.166）——「历史消息」曾有三个上限：1200 / 1600 / 2000 |
| 2026-12-05 | 第一百六十七轮：剧情知识图谱的八个入参具名化（`storyReviewSchema` + `story-contracts.ts`，§25.167）——审阅状态与审阅目标拆成两个枚举 |
| 2026-12-05 | 第一百六十八轮：跨项目挂接的审计与回归（`tests/story-cross-project.test.ts`，§25.168）——服务层已兜住，但结论要有用例 |
| 2026-12-05 | 第一百六十九轮：匿名 IPC 入参清零并把棘轮升级为结构约束（`z.object` 76 → 0，§25.169）——`validate(z.` 在 ipc 目录里一律算违规 |
| 2026-12-05 | 第一百七十轮：渲染层出参从扫描分组开始类型化（`shared/dto/scan.ts` + 棘轮 155 → 150，§25.170）——类型 import 也受 preload 的 rootDir 约束 |
| 2026-12-05 | 第一百七十一轮：工程与素材出参类型搬进 shared（`shared/dto/project.ts`、`shared/dto/asset.ts`，§25.171）——素材列表行带派生列，和单行不是同一个类型 |
| 2026-12-05 | 第一百七十二轮：模板/片尾/备份/诊断出参类型化，写入语义写明是 id 还是整行（`shared/dto/presentation.ts`、`shared/dto/maintenance.ts`，§25.172）——棘轮 138 → 127 |
| 2026-12-05 | 第一百七十三轮：备份与诊断的结构只留一份（`backup-service.ts`、`diagnostics-service.ts`，§25.173）——服务层改为共享 DTO 的别名 |
| 2026-12-05 | 第一百七十四轮：批次分组的估算/校验/相似度/分配类型化（`shared/dto/batch.ts`，§25.174）——棘轮 127 → 118 |
| 2026-12-05 | 第一百七十五轮：CEP 覆盖层对齐旧版（`src/main/edit-plan/from-variant.ts`，§26）——把片尾/模板两条独立轨写进 CEP，并把三处口径冲突留空等裁定 |
| 2026-12-05 | 第一百七十六轮：片尾进 MP4 的两种结局（`delivery-ports.ts`、`delivery-qa.ts`，§26.4）——视频片尾真的拼接，图片片尾记 warn 并按主轨核对时长 |
| 2026-12-05 | 第一百七十七轮：批次级交付的挑选规则（`delivery-batch-select.ts`，§26.5）——同方案只交最高版本，并把「一草稿多时间线」的差距与三方案写进 §26.5 |
| 2026-12-05 | 第一百七十八轮：音频落点吸附（`src/main/edit-plan/audio-snap.ts`+`src/main/media/silence-probe.ts`+`src/main/services/edit-plan-silence.ts`，§26.6/§26.7）——把旧版 audio-snap 补成「只建议不自动应用」，并留下十个阶段的对照矩阵 |
| 2026-12-05 | 第一百七十九轮：吸附建议接线（`muxi:editPlans:snap` + `src/renderer/src/lib/delivery-snap-view.ts`，§26.7）——把「可挪几处、为什么有不吸的」说成一句人话，界面只给建议不给「应用」 |
| 2026-12-05 | 第一百八十一轮：跨页面直达交付（`src/renderer/src/lib/delivery-deep-link.ts` + 批次页/导出页/面板，§26.9）——批次页每条方案多一个「交付」，URL 优先于记忆 |
| 2026-12-04 | 第一百零六轮：列表批量回查（`readExtras` + `toView(row, extras?)`，§25.106）——回查次数与行数脱钩（40 行从 160 次降到 4 次） |
| 2026-12-04 | 第一百零五轮：队列行显示心跳停顿（`DeliveryJobView.heartbeatAt` + `heartbeatNote`，§25.105）——“rendering 42%”不再分不清“在跑”与“死了” |
| 2026-12-04 | 第一百零四轮：心跳过期自动退回（`src/main/services/delivery-service.ts` 的 `requeueStaleDeliveries` + 调度器，§25.104）——进程还活着、子进程已死的任务不再永远挂在 running |
| 2026-12-05 | 第一百八十七轮：候选资格三条规则（`src/main/services/edit-plan-service.ts` 的 `variantSourceChecks`，§26.15）——旧版 `validateVariant` 拦下的「未过审 / 证据不可自动渲染 / 候选重复使用」，新版此前一条都没重放 |
| 2026-12-05 | 第一百八十八轮：SPEC-09 连续性自查（`sourceContinuityCheck` 复用 `checkContinuousSegments`，§26.16）——旧版可硬拦是因为它没有高光混剪，新版只提示 |
| 2026-12-05 | 第一百八十九轮：窗口只管主轨（`batchDurationWindowCheck` 改收 `mainDurationMs` + 新增 `batch_total_with_outro`，§26.17）——旧版预算从不含片尾，新版此前把总和交给窗口，等于悄悄变严 |
| 2026-12-05 | 第一百九十轮：计划级检查进列表（`src/renderer/src/lib/delivery-plan-checks.ts` + 计划行小字，§26.18）——查证发现 `EditPlanViewDto.checks` 从未被渲染，非阻断提示等于写进了没人打开的抽屉 |
| 2026-12-05 | 第一百九十一轮：DTO 字段使用率守卫（`tests/dto-field-usage.test.ts` + `planVersionTitle`/`planLockBadge`，§26.19）——审计出 4 个死字段，守卫自身两次假绿（helper 藏字段、import 行冒充调用） |
| 2026-12-05 | 第一百九十二轮：锁定入口（`DualDeliveryPanel.tsx`，§26.20）——`editPlans:lock` 一直有接口、没有按钮，补上并加共用确认弹窗与三条源码守卫 |
| 2026-12-05 | 第一百九十三轮：自检补素材存在性（`src/main/services/delivery-consistency.ts` 的 `planSources`，§26.21）——`source_material` 只在创建/校验时跑过，素材被删后计划仍显示可交付 |
| 2026-12-05 | 第一百九十四轮：重建任务的语义（`src/renderer/src/lib/delivery-mode-note.ts`，§26.22）——`mode: recreate` 失败与普通失败长得一样，用户会把「重建」当「重试」 |
| 2026-12-05 | 第一百九十五轮：批量重建（`src/renderer/src/lib/delivery-batch-recreate.ts`，§26.23）——`startMany` 早就有 `mode`，界面却只发 `ensure`，整批失败只能一条条点 |
| 2026-12-05 | 第一百九十六轮：验收脚本覆盖批量（`tests/acceptance-run.test.ts`，§26.24）——主路径只跑单条，批量交付/幂等/重建/复用账此前没有机器可跑的证据 |
| 2026-12-05 | 第一百九十七轮：验收只跑成功路径（`tests/acceptance-run.test.ts`，§26.25）——补 5 行失败路径：坏素材 → `ffmpeg_exit` → 诊断包指到第 3 段 |
| 2026-12-05 | 第一百九十八轮：失败段号进卡片与编辑器（`delivery-failure-focus.ts`、`DeliveryJobCard.tsx`、`EditPlanSegmentEditor.tsx`，§26.26）——顺带纠正「revise 没有入口」的误判 |
| 2026-12-05 | 第一百九十九轮：改版后一键交付（`delivery-revision-handoff.ts`、`DualDeliveryPanel.tsx`，§26.27）——交付调用带显式 planId，不吃选中项的异步状态 |
| 2026-12-05 | 第二百轮：批量失败逐条清单（`delivery-batch-failures.ts`、`DualDeliveryPanel.tsx`，§26.28）——汇总行之后能点开每一条 |
| 2026-12-05 | 第二百零一轮：失败归因是环境还是单条（`delivery-batch-failures.ts`，§26.29）——只有「环境码 + 打中多条」才敢说环境 |
| 2026-12-05 | 第二百零二轮：重试绕开环境类失败（`delivery-retry-env.ts`、`retryFailedDeliveries`，§26.30）——跳过要有依据：只有升级信号才跳 |
| 2026-12-05 | 第二百零六轮：取消与崩溃恢复进验收（`tests/acceptance-run.test.ts`，§26.34）——不退还 attempt：恢复不等于重来 |
| 2026-12-05 | 第二百零七轮：反复取消进验收（`tests/acceptance-run.test.ts`，§26.35）——上限处必须明确拒绝，不许悄悄回队列 |
| 2026-12-05 | 第二百零八轮：被取代计划的旧任务不许排队（`retryDelivery`，§26.36）——按计划状态判，不按内容指纹判 |
| 2026-12-05 | 第二百零九轮：新版本交付进历史链（`tests/acceptance-run.test.ts`，§26.37）——`versions` 只含真有交付的版本 |
| 2026-12-05 | 第二百一十轮：验收输出写成表格（`scripts/acceptance-report.mjs`，§26.38）——由同一份输出生成，不另写摘要 |
| 2026-12-05 | 第二百一十一轮：验收快照互相比对（`scripts/acceptance-report.mjs`，§26.39）——只比结论，「消失」必报 |
| 2026-12-05 | 第二百一十二轮：环境自检命令（`scripts/env-check.mjs`，§26.40）——一条命令说清卡在哪一项 |
| 2026-12-05 | 第二百一十三轮：现状一页纸由责任源生成（`scripts/status.mjs`，§26.41）——不手抄、抽不到就说抽不到 |
| 2026-12-05 | 第二百一十四轮：收口自检命令（`scripts/verify.mjs`，§26.42）——三步一条命令，顺带修掉 EBUSY 抖动 |
| 2026-12-05 | 第二百一十五轮：清单错误码表由代码生成（`ACCEPTANCE_CHECKLIST.md`，§26.43）——顺带把测试超时放宽到 20s 并记录理由 |
| 2026-12-05 | 第二百一十六轮：channel 三处同源比对（`tests/channel-sources.test.ts`，§26.44）——补上表里缺的宿主扩展行 |
| 2026-12-05 | 第二百一十七轮：待拍板口径进产品（`PolicyNotesPanel.tsx`，§26.45）——只写现状与影响，不给建议 |
| 2026-12-05 | 第二百一十八轮：口径行内提示（`delivery-plan-checks.ts`，§26.46）——有片尾且超窗的方案行上直接写「预算按主轨算」 |
| 2026-12-05 | 第二百一十九轮：改版重算字幕（`edit-plan-service.ts`，§26.47）——片段一变，时间线相对的字幕坐标就全错位 |
| 2026-12-05 | 第二百二十轮：字幕变化进提示（`caption-diff.ts`，§26.48）——改版后说清「动了几条」，烧录前可确认 |
| 2026-12-05 | 第二百二十一轮：孤儿草稿自检（`delivery-consistency.ts`，§26.49）——已取代版本的草稿目录只报不删 |
| 2026-12-05 | 第二百二十二轮：成片文件缺失自检（`delivery-consistency.ts`，§26.50）——succeeded 不等于文件还在 |
| 2026-12-05 | 第二百二十三轮：自检报告可复制（`delivery-audit-view.ts`，§26.51）——按类型分组、带处置说明，空清单只两行 |
| 2026-12-05 | 第二百二十四轮：概览页直达自检（`delivery-deep-link.ts`，§26.52）——发现不一致不再要用户自己找过去 |
| 2026-12-05 | 第二百二十五轮：交付链路的回去入口（`delivery-return-link.ts`，§26.53）——看完自检不再只能后退 |
| 2026-12-05 | 第二百二十六轮：同一页面两套数字的边界（`delivery-scope-note.ts`，§26.54）——说明渲染任务与交付任务互不包含 |
| 2026-12-05 | 第二百二十七轮：从「有几条失败」跳到「那一条」（`render-failure-focus.ts`，§26.55）——渲染侧也有了定位入口 |
| 2026-12-05 | 第二百二十八轮：渲染失败的自由文本该做什么（`render-error-advice.ts`，§26.56）——七条可识别特征，认不出就不猜 |
| 2026-12-05 | 第二百二十九轮：草稿是用哪些文件拼出来的（`draft-manifest.ts`，§26.57）——补回旧版 workflow manifest 的素材清单 |
| 2026-12-05 | 第二百三十轮：卡片上能看到那条草稿用了哪些文件（`draft-manifest-view.ts`，§26.58）——清单从 facts 走到界面 |
| 2026-12-05 | 第二百三十一轮：草稿里该有几条轨，以及一条写错的口径（`draft-manifest.ts`，§26.59）——轨结构进 facts；视频模板循环口径改正 |
| 2026-12-05 | 第二百三十二轮：轨结构从「算出来的」变成「读回来的」（`draft-tracks.ts`，§26.60）——capcut tracks 实测 + draft_tracks 检查 |
| 2026-12-05 | 第二百三十三轮：草稿落盘后失败时记下轨结构（`jianying-adapter.ts` 的 `NativeDraftError` + `delivery-ports.ts` 失败详情，§26.61）——失败详情直接给出那份草稿的实测分轨 |
| 2026-12-05 | 第二百三十四轮：失败详情里的草稿现场回到卡片（`delivery-failure-draft.ts` + `DeliveryJobCard.tsx`，§26.62）——几轨、各多少条一眼看到 |
| 2026-12-05 | 第二百三十五轮：复制的检查报告带上草稿现场（`delivery-report.ts`，§26.63）——贴进问题单的那份不再缺最有用的一行 |
| 2026-12-05 | 第二百三十六轮：把「结构不合法」翻译成「少了哪条轨」（`delivery-ports.ts` 的 `expected` + `delivery-failure-draft.ts`，§26.64）——差集由预期轨与实测轨直接得出 |
| 2026-12-05 | 第二百三十七轮：结构自查失败不再给重试（`capcut_structure_failed` 新码，§26.65）——确定性失败不该消耗重试额度 |
| 2026-12-05 | 第二百三十八轮：草稿现场那一行本来永远不会出现（`DeliveryJobCard.tsx`，§26.66）——端口失败时 checks 为空，挂在失败清单里等于不显示 |
| 2026-12-05 | 第二百三十九轮：草稿现场进诊断包正文（`shared/draft-failure.ts` + `delivery-diagnostics.ts`，§26.67）——判据一份，卡片/报告/诊断包共用 |
| 2026-12-05 | 第二百四十轮：诊断包第一屏给结论与下一步（`shared/diagnostics-summary.ts` + 文案表迁 `shared/delivery-copy.ts`，§26.68）——读包的人不拼字段 |
| 2026-12-05 | 第二百四十一轮：失败草稿给「打开失败草稿」（`DeliveryJobCard.tsx`，§26.69）——现场还在磁盘上，就别让人自己翻目录 |
| 2026-12-05 | 第二百四十二轮：自检列出失败时留下的草稿目录（`delivery-consistency.ts`，§26.70）——只报不删，顺带修了 projectId 分支漏选 checks_json 的 bug |
| 2026-12-05 | 第二百四十三轮：残留草稿的体量（`directory-size.ts`、`shared/bytes.ts`，§26.71）——量出来才谈得上要不要清，截断就说「至少」 |
| 2026-12-05 | 第二百四十四轮：自检条目「在文件夹中打开」（`delivery-consistency.ts`、`DeliveryAuditPanel.tsx`，§26.72）——看到残留在哪，才谈得上删不删 |
| 2026-12-05 | 第二百四十五轮：可清理清单（`shared/cleanup-list.ts`，§26.73）——按类型分组、带体量，MUXI 仍然不删 |
| 2026-12-05 | 第二百四十六轮：删完之后下一步（`cleanup-list.ts`、`DeliveryAuditPanel.tsx`，§26.74）——清单末尾与按钮措辞都指向「重新自检」 |
| 2026-12-05 | 第二百四十七轮：旧版本成片也是残留（`delivery-consistency.ts`、`cleanup-list.ts`，§26.75）——界面点不到、文件却占着，进清单 |
| 2026-12-05 | 第二百四十八轮：删完能不能看见效果（`shared/audit-delta.ts`，§26.76）——按路径取差集，清掉与新出现一起说 |
| 2026-12-05 | 第二百四十九轮：自检结论跟着项目走（`renderer/lib/delivery-audit-scope.ts`，§26.77）——换项目后旧结论隐藏并解释原因 |
| 2026-12-05 | 第二百五十轮：标出自检有多旧（`renderer/lib/delivery-audit-scope.ts`，§26.78）——手动刷新的界面必须让结论带上时刻 |
| 2026-12-05 | 第二百五十一轮：任务 facts 只留一个读取口（`shared/job-facts.ts`，§26.79）——同一份形状不再在三个文件里各写一遍 |
| 2026-12-05 | 第二百五十二轮：facts 强转的守卫（`tests/job-facts-guard.test.ts`，§26.80）——收拾干净之后再加一道棘轮 |
| 2026-12-05 | 第二百五十三轮：验收补残留两行（`tests/acceptance-run.test.ts`，§26.81）——自检报出失败草稿残留、删掉后不再报，29/29 PASS |
| 2026-12-05 | 第二百五十四轮：待定口径算成数字（`shared/policy-bench.ts`，§26.82）——拍板前先看片尾占比与模板缺口 |
| 2026-12-05 | 第二百五十五轮：口径实测的守卫（`tests/delivery-consistency-audit.test.ts`，§26.82）——片尾/模板从 spec 算、脏 spec 不拖垮审计 |
| 2026-12-05 | 第二百五十六轮：没登记素材的代价（`shared/overlay-bench.ts`，§26.83）——「跳过并告警」变成可数的条数 |
| 2026-12-05 | 第二百五十七轮：被跳过的绑定指名道姓（`shared/overlay-bench.ts`，§26.84）——汇总之后给可执行的明细 |
| 2026-12-05 | 第二百五十八轮：合并草稿的时间线代价（`shared/draft-timelines.ts`、`draft-footprint-service.ts`，§26.85）——磁盘之外补上「切换成本」 |
| 2026-12-05 | 第二百五十九轮：未通过的检查就地可读（`lib/delivery-plan-checks.ts`、`DualDeliveryPanel.tsx`，§26.86）——详情不再只藏在 title 里 |
| 2026-12-05 | 第二百六十轮：静音段的双交付差异如实提示（`delivery-qa.ts`、`delivery-service.ts`，§26.87）——MP4 静音、草稿不静音，不能假装一致 |
| 2026-12-05 | 第二百六十一轮：改正「交付时才取代」的错误文案（`lib/delivery-revision-handoff.ts`、§26.88）——取代发生在保存时 |
| 2026-12-05 | 第二百六十二轮：预检时效统一成一个阈值（`shared/preflight-window.ts`，§26.89）——界面说「可用」时行内就该能直接交付 |
| 2026-12-05 | 第二百六十三轮：取代关系只剩一半要报出来（`delivery-consistency.ts`，§26.90）——落库状态与派生判定必须一致 |
| 2026-12-05 | 第二百六十四轮：字节写法统一到一处（`shared/bytes.ts`、`ui.tsx`、`delivery-budget.ts`，§26.91）——同一数字不再有两种显示 |
| 2026-12-05 | 第二百七十轮：片尾/模板素材也在 L3 被检查（`validate.ts`、§26.92）——独立轨的素材不在 sources 里，之前一路绿灯到交付才失败 |
| 2026-12-05 | 第二百七十一轮：拷贝估算算上片尾/模板（`validate.ts`，§26.93）——独立轨的体量之前漏算，预检的磁盘判断跟着偏小 |
| 2026-12-05 | 第二百七十二轮：MP4 不含模板轨要说出来（`delivery-qa.ts`、`delivery-service.ts`，§26.94）——少一条轨不能当没发生 |
| 2026-12-05 | 第二百七十三轮：预检的素材可读算上片尾/模板（`delivery-preflight.ts`，§26.95）——预检全绿而交付必败的那类事 |
| 2026-12-05 | 第二百七十四轮：自检也查片尾/模板文件（`delivery-consistency.ts`，§26.96）——同一盲区在第四处补齐 |
| 2026-12-05 | 第二百七十五轮：创建期提示落成 `plan_note`（`edit-plan-service.ts`，§26.97）——一次性提示条关掉就没人知道为什么少了片尾 |
| 2026-12-05 | 第二百七十六轮：改版带着创建期提示（`edit-plan-service.ts`，§26.98）——v1 看得见的事 v2 不该看不见 |
| 2026-12-05 | 第二百七十七轮：草稿足迹算上片尾/模板（`draft-footprint-service.ts`，§26.99）——合并草稿的省量一直被算小 |
| 2026-12-05 | 第二百七十八轮：重新校验保留创建期提示（`edit-plan-service.ts`，§26.100）——校验一次就「什么都没说」 |
| 2026-12-05 | 第二百七十九轮：超窗口说清差多少（`edit-plan-service.ts`，§26.101）——用户要据此决定剪几秒还是调上限 |
| 2026-12-05 | 第二百八十轮：崩溃恢复记下崩在哪一步（`delivery-service.ts`，§26.102）——重排后仍能解释「为什么这次又慢」 |
| 2026-12-05 | 第二百八十一轮：时间线读「崩在哪」（`delivery-timeline.ts`，§26.103）——数据有了，话也得说 |
| 2026-12-05 | 第二百八十二轮：检查摘要接进界面（`DualDeliveryPanel.tsx`、§26.104）——写了没接的导出等于没有 |
| 2026-12-05 | 第二百八十三轮：纯函数库无孤儿导出（`tests/renderer-lib-exports-used.test.ts`、§26.105）——导出即承诺，孤儿要么接错要么是死代码 |
| 2026-12-05 | 第二百八十四轮：主进程孤儿导出基线棘轮（`tests/main-exports-used.test.ts`、§26.106）——19 条只许减 |
| 2026-12-05 | 第二百八十五轮：孤儿基线归零（§26.107）——6 条删掉、13 条去 export、手工候选确认是「没人能触发」 |
| 2026-12-05 | 第二百八十六轮：自检摘要说全查过什么（`delivery-audit-view.ts`、§26.108）——草稿与成片数取到了却没写，说少了等于白查 |
| 2026-12-05 | 第二百八十七轮：残留体量三类合并（`delivery-audit-view.ts`、§26.109）——只报失败草稿，恰好漏掉最占地方的旧版本成片 |
| 2026-12-05 | 第二百八十八轮：验收补片尾素材被挪走（`tests/acceptance-run.test.ts`、§26.110）——L3 守卫有了验收行，29 → 33 行 |
| 2026-12-05 | 第二百八十九轮：自检报告写清残留口径（`delivery-audit-view.ts`、§26.111）——逐类明细 + 注明成片不在清理清单里 |
| 2026-12-05 | 第二百九十轮：清理按钮写明它管不到成片（`reclaim-confirm.ts`、§26.112）——范围说明进悬停清单，两段式都带 |
| 2026-12-05 | 第二百九十一轮：报告先说哪些能一键清（`cleanup-list.ts`、§26.113）——清单与报告共用 `cleanableIssues` 口径 |
| 2026-12-05 | 第二百九十二轮：交付史条数上限要说出来（`delivery-chain-view.ts`、§26.114）——读满即可能被截断，标题与列表都标出 |
| 2026-12-05 | 第二百九十三轮：队列读满时说清还有更早的没读（`DeliveryQueue.tsx`、§26.115）——上限提成 `JOB_PAGE_LIMIT` 与读取同源 |
| 2026-12-05 | 第二百九十四轮：统计是「全量」，队列是「最近一批」（`delivery-stats-view.ts`、§26.116）——口径写进 chip 的悬停说明 |
| 2026-12-05 | 第二百九十五轮：静音段在草稿里也要真的静音（`jianying-adapter.ts`、§26.117）——`volume: 0` 只写给静音段 |
| 2026-12-05 | 第二百九十六轮：素材帧率与画布不一致时如实说（`validate.ts`、§26.118）——只报告不换算 |
| 2026-12-05 | 第二百九十七轮：字幕在两条交付上的差异要说清（`delivery-qa.ts`、§26.119）——`draft_captions` 按模式给 warn |
| 2026-12-05 | 第二百九十八轮：A 类差异提示在卡片上要看得见（`delivery-evidence.ts`、§26.120）——汇总 chip 只收 A 类 warn |
| 2026-12-05 | 第二百九十九轮：MP4 侧的 A 类差异也要看得见（`delivery-evidence.ts`、§26.121）——`notesChip` 两分支共用 |
| 2026-12-05 | 第三百轮：更正 §26.87 的静音文案（`delivery-qa.ts`、§26.122）——§26.117 之后草稿已写 volume 0 |
| 2026-12-05 | 第三百零一轮：静音段在成片里要能从产物证明（`delivery-qa.ts`、§26.123）——`mp4_audio_mute` 用 ffprobe 音轨回读 |
| 2026-12-05 | 第三百零二轮：更正 §26.123 的「全段静音」判定（`delivery-qa.ts`、§26.124）——视频片尾有声时成片有音轨是对的 |
| 2026-12-05 | 第三百零三轮：验收脚本支持只跑子集（`scripts/acceptance.mjs`、§26.125）——`--only` 不污染全量快照 |
| 2026-12-06 | 第三百零六轮：草稿缺一条轨判 fail（`src/main/edit-plan/draft-tracks.ts`、`src/main/services/delivery-qa.ts`，§26.128）—— 读不到轨只是证据缺失，仍按 warn；整条轨缺失是交付内容少了。 |
| 2026-12-06 | 第三百零七轮：同位置轨角色（`src/main/edit-plan/draft-tracks.ts`，§26.129）—— 片尾与模板互换位置时数量一致，加轨名角色比对。 |
| 2026-12-06 | 第三百零八轮：静音判据改成量音量（`src/main/media/qa.ts`、`src/main/services/delivery-qa.ts`，§26.130）—— 静音段渲染插的是 anullsrc 静音轨，「有没有音轨」判错了产物。 |
| 2026-12-06 | 第三百零九轮：小节编号乱序的守卫（`tests/spec-section-order.test.ts`，§26.131）—— 编号唯一/递增/标题级三条源码断言，抓出 26.4、26.3 两处错位并修好。 |
| 2026-12-06 | 第三百一十轮：静音从草稿回读（`src/main/edit-plan/draft-volume.ts`，§26.132）—— 主轨 volume 读回来判 pass/fail，读不到才退回 warn。 |
| 2026-12-06 | 第三百一十一轮：`totalSegments` 接线与「缺输入=没核到」（`src/main/services/delivery-qa.ts`，§26.133）—— `a ?? a` 让段数比较恒真，补字段并把缺输入变成可读结论。 |
| 2026-12-06 | 第三百一十二轮：覆盖层位置回读（`src/main/edit-plan/draft-overlay-range.ts`，§26.134）—— 片尾/模板落在哪一段，从草稿读回来按 100ms 容差判。 |
| 2026-12-06 | 第三百一十三轮：草稿事实单次读取（`src/main/edit-plan/draft-readback.ts`，§26.135）—— 音量与覆盖层位置不再各读一次文件。 |
| 2026-12-06 | 第三百一十四轮：队列按方案分组（`src/renderer/src/lib/delivery-queue.ts`，§26.136）—— 只收拢不排序，单行组不画组头。 |
| 2026-12-06 | 第三百一十五轮：组头状态分布（`src/renderer/src/lib/delivery-queue.ts`，§26.137）—— 只列出现过的档，按最需要看的顺序。 |
| 2026-12-06 | 第三百一十六轮：点组头只看这一组（`src/renderer/src/lib/delivery-queue.ts`，§26.138）—— 组从视觉分组变成可用的筛选。 |
| 2026-12-06 | 第三百一十七轮：筛选栈（`src/renderer/src/lib/queue-filter-stack.ts`，§26.139）—— 三种筛选一句话 + 一次清除。 |
| 2026-12-06 | 第三百一十八轮：筛选覆盖度（`src/renderer/src/lib/queue-filter-stack.ts`，§26.140）—— 筛掉一部分才补「显示 N / 共 M」。 |
| 2026-12-06 | 第三百一十九轮：筛选按项目记住（`src/renderer/src/lib/queue-filter-memory.ts`，§26.141）—— 去别处看完回来还是原样。 |
| 2026-12-06 | 第三百二十轮：归组计数与列表同源（`src/renderer/src/lib/delivery-queue.ts`，§26.142）—— 数字必须等于「点下去会看到什么」。 |
| 2026-12-06 | 第三百二十一轮：选档即收起更窄的组（`src/renderer/src/lib/delivery-plan-view.ts`，§26.143）—— 档比组宽，选档是换一层而不是加一层。 |
| 2026-12-06 | 第三百二十二轮：计划维度单一来源（`src/renderer/src/lib/delivery-plan-view.ts`、`queue-filter-memory.ts`，§26.144）—— 删掉「没有入口」的 `planOnly` 字段。 |
| 2026-12-06 | 第三百二十三轮：失效的计划筛选（`src/renderer/src/lib/delivery-plan-view.ts`，§26.145）—— 空列表必须给理由。 |
| 2026-12-06 | 第三百二十四轮：口径说法与正文对齐（`src/shared/policy-notes.ts`、§26.2，§26.146）—— 界面说「铺满」、文档说「不循环」，行号还指错了地方。 |
| 2026-12-06 | 第三百二十五轮：待决清单收口（SPEC §26.2 索引表、§26.147，§26.147）—— 四条待拍板事项有了索引、影响面与改动落点，正文仍只有一处。 |


## 25. 2026-12-04 代码评审修复与遗留

本节记录独立代码评审（subagent `code-reviewer`，范围 `1aef101..ba37265` + 工作区）之后实际改了什么、以及**明确没做**的部分，避免下一轮把"已知缺口"当成"已实现"。

### 25.1 已修（有新测试）

| 问题 | 修复 | 证据 |
| --- | --- | --- |
| 交付任务无人推进（`retryDueDeliveries`/`recoverInterruptedDeliveries` 无调用点） | 新增 `src/main/services/delivery-driver.ts`：启动恢复 + 3s 串行 tick + 退避重排；`src/main/index.ts` 启动/退出接线 | `tests/delivery-runtime.test.ts` |
| 取消只改状态，ffmpeg/capcut 继续跑 | `runningControllers` + `context.signal` + `abortAllRunningDeliveries()` | 同上「取消必须真的中断端口」 |
| C 类 parity 是死代码 | `settle()` 调用 `appendParityChecks()`，两侧都 succeeded 才追加 | 同上「parity 顺序无关」 |
| MP4 段序"自证" | 端口返回 `sequenceSource:'spec'`，A 类段序降 **warn** 并写明"回显不等于证据" | `delivery-qa.ts` |
| 进度不可见 | `readProgress()` + `DeliveryJobView.progress`（stage/percent/at） | 同上「进度」 |
| I3 上界未实现 | L3 新增 `source_range_bound`：段不得越过素材真实时长 | `tests/delivery-review-fixes.test.ts` |
| `derive*` 抛裸 `Error` → IPC 报 `internal_error` | 改抛 `DeliveryError('spec_invalid')` | 同上 |
| `deliveryKey` 跨计划复用导致归属错乱 | 命中他人计划时派生 `sha256(base|planId)` | 同上「两个计划各自拿到自己的任务行」 |
| 剪映草稿名校验按构造必失败 | B 类 `draft_name` 改校验命名规则；`draftNameTemplate` 降为参考（adapter 命名） | 同上 B 类三例 |
| `severity` 把 pass 标成 blocking | 改为 `info` | — |
| 导出页没有任何 CEP/交付入口 | `DualDeliveryPanel`（计划表 + 双目标卡片 + 校验/开始/重试/取消/重新生成 + 2.5s/10s 自适应轮询） | 手工 UI 走查 |

### 25.2 明确未做（下一阶段，别当成已完成）

1. ~~**MP4 端口未建 `render_jobs` 行**~~ —— 已修（§25.6）：交付成功后由 `projectMp4Delivery()` 在同一事务内补 `clips(status='derived')` + `render_jobs(succeeded, edit_plan_id)` + `qa_reports(ruleset_version=2, edit_plan_id)`，`delivery_jobs.render_job_id` 随即指向该行；素材已被删时跳过投影并记 `artifact_projection_skipped`（交付本身仍成功）。
2. **B 类结构性证据（部分已做，见 §25.3）**：`sidecar_schema`、`sidecar_fingerprint`、`timeline_id_match`、`draft_exports.checks_json` 已落地；`draft_meta_id_match`（目录 UUID == `content.id`）、`outro_track_present`、`template_track_present` 仍未做——剪映 11.x 加密 `draft_content`，这几项只能依赖 sidecar 或人工验收。
3. **崩溃恢复（部分已修，见 §25.7）**：~~草稿扫描~~ 已做——`reconcileOrphanDrafts()` 在 `startDeliveryDriver()` 里识别 `workflowRunId="delivery:<jobId>"` 的遗留草稿并改名隔离（只改名不删，无侧车的用户草稿完全不碰）；仍未做：`.`tmp` 中间产物清理、`finishJianying` 的「先 INSERT 后写盘」顺序（写盘发生在 adapter 内部，需要端口协议改成分段回报）。
4. ~~路径比较未统一过 `normalizePathForCompare`；隔离后缀仍是 `.muxi-dup-<ts>`~~ —— 已修（见 §25.3）：`finishJianying` 现在把全部 `draft_exports.draft_path` 归一化后比较（跨项目），隔离后缀按 attempt 生成。遗留：`ux_draft_exports_path` 在 Windows 上仍大小写敏感（数据库层解决不了，靠应用层比较兜底）。
5. ~~`qa_failed` 不可重试、`cancelled` 不能显式重试~~ —— 已修（见 §25.3）：`RETRYABLE_CODES` 纳入 `qa_failed`，`retryDelivery` 接受 `failed|cancelled`。注意 `qa_failed` 重试**仍消耗 attempt**（最多 3 次），要彻底重来用 `recreate`。
6. **素材哈希整段同步读**（`materials.ts`）：GB 级素材会冻结主线程，需 worker/异步流式；`probe()` 读的是 `assets` 表登记值而非真 ffprobe。
7. **契约与文档的两处硬偏离仍在**：`expectedDurationMs` 放在 envelope（spec 之外，不参与 `specSha256`）；`jianying.displayName` 仍要求非空（文档示例是 null）。要么改代码，要么把偏离写进 §7.10 的字段表——本轮未动，留待确认。
8. **preload/renderer 类型仍是 `Promise<unknown>`**：应在 `src/shared/` 导出信封与 `EditPlanView`/`DeliveryJobView`，两处引用，而不是每个调用点自己断言。

### 25.3 2026-12-04 第二轮：生产级补强（按 §25.2 逐条收口）

| # | 改动 | 关键实现 | 证据 |
| --- | --- | --- | --- |
| 1 | 重试策略与 §17.3 对齐 | `RETRYABLE_CODES` 纳入 `qa_failed`；`retryDelivery` 接受 `failed`/`cancelled`（只在 failed 时按可重试码 gate），事件记录 `from` | `tests/delivery-review-fixes.test.ts`「重试策略」两例 |
| 2 | B 类结构性证据 | `readSidecar` 返回 `{schemaVersion, sourceFingerprint, capcutCliVersion, timelineIds}`（读不到一律 null）；新增 `sidecar_schema` / `sidecar_fingerprint` / `timeline_id_match`，null 时 **warn** 而非假 pass | 同上「B 类侧车结构」四例 |
| 3 | `draft_exports.checks_json` 恒为 NULL | `settle()` 的 beforeSettle 回填 `JSON.stringify(checks)`，草稿判据不再只活在内存里 | 同上「路径冲突」用例断言 `checks_json` 非空 |
| 4 | 草稿路径冲突判定 | `finishJianying` 用 `normalizePathForCompare` 与**全部** `draft_exports.draft_path` 比较（路径唯一性跨项目）；隔离后缀改 `-a{attempt}-{stamp}`（attempt=0 用 `-dup-`） | 同上「大小写归一化 + attempt 后缀」 |
| 5 | 端口证据字段 | mp4 端口 `sequenceSource:'spec'`；剪映端口补 `sidecar*` 与 `timelineIds` | `src/main/services/delivery-ports.ts` |
| 6 | **IPC 入参契约错**（新发现，阻断级） | `edit_plans.id` 是 `plan_<26 base32>`，但 12 个 channel 的入参 schema 却按 `uuid` 校验 → 前端拿 `plan.id` 调 get/validate/lock/start 全部被判 `invalid_input`，面板等于不可用。改为 `z.string().regex(PLAN_ID_PATTERN)`；zod 失败统一经 `parseInput()` 报 `invalid_input`（新增错误码）并带 `details.issues` 前 5 条，不再被归成 `internal_error` | `tests/delivery-ipc.test.ts`（channel 面 + 2 例入参 + 2 例资源不存在 + 建/读回环） |

**这一轮刻意没做**：`render_jobs` 并线（§25.2 #1）、恢复流程的草稿扫描与 `.tmp` 清理（#3）、`draft_meta_id_match` 与轨存在性（#2 剩余）、`materials.ts` 异步哈希（#6）、`expectedDurationMs` 与 `displayName` 的契约偏离（#7）、shared 类型导出（#8）。

### 25.4 2026-12-04 第三轮：补上"CEP 生产入口"（此前产品不可达）

第二轮结束时，`edit_plans` 只能是测试或外部脚本插进去的行——**没有任何代码把 `variants`/`variant_segments` 翻译成 CEP**，导出页的双交付面板永远是空列表，用户走不到「开始交付」。这一轮把这条链路接通，并补上 I13 的落库检查。

| # | 改动 | 关键实现 | 证据 |
| --- | --- | --- | --- |
| 1 | 方案 → CEP 的确定性派生 | 新增 `src/main/edit-plan/from-variant.ts`：`buildCepSpecFromVariant(variantId)` 读 `variants`/`batches`/`projects.root_path` + `variant_segments LEFT JOIN assets`（按 `order_index`），产出 `sources`（按 `asset_id` 去重、`relPath` 相对项目根）、`segments`（`role` 由 `variant_segments.role` 映射，缺省首段 `hook`、末段 `ending`；`continuity` 只在**同素材且上一段 `srcOutMs === 本段 srcInMs`** 时为 `continuous`）、`style.canvas`（`evenDimension(min(1080, 素材宽))`，与原尺寸不同则 warning）、`captions.mode:'none'`、`outro/template:null` | `tests/edit-plan-from-variant.test.ts` 9 例（相对路径、continuity 三态、role 映射、时长越界只告警、四种拒绝） |
| 2 | 拒绝而非猜 | 缺片段 → `invalid_input`；素材 `availability_status !== 'available'` 或时长/宽高缺失 → `source_missing`；`content_hash` 非 64hex → `source_hash_mismatch`（提示重新探测）；素材不在 `root_path` 下 → `spec_invalid`（I11 不允许绝对路径） | 同上四例 |
| 3 | **I13 批次窗口落库** | `createEditPlan` 在 `validateSemanticsOnly` 之后追加 `batch_duration_window`（L2，fail → `rejected`，evidence 带 `expectedDurationMs/minMs/maxMs`）；批次缺失或窗口缺失返回 null（不凭猜测拦人） | 同上「总时长越界 → rejected」断言该 checkId |
| 4 | IPC + preload + UI 入口 | 新 channel `muxi:editPlans:createFromVariant`（`{variantId, createdBy}` → `{plan, warnings}`，入参走 `parseInput`）；preload `editPlans.createFromVariant`；`DualDeliveryPanel` 顶部加「从方案生成 CEP」行（批次 `batches.list` → 方案 `batches.variants` 两个 `<select>` + 生成按钮，成功后自动选中新计划并把首条 warning 显示在面板里） | `tests/delivery-ipc.test.ts` channel 面改为 13 契约 + 1 宿主扩展；`npm run build` PASS |

**这一轮也没做（原因写清，别误当完成）**：
- **`render_jobs` 并线仍未做**：`render_jobs.clip_id` 是 `NOT NULL REFERENCES clips(id)`，而 CEP 交付没有 `clips` 行——真接上去要么为每份 CEP 造一条"合成 clip"，要么改 `render_jobs` 的可空性（属于既有表语义变更）。这是**需要产品决策的 schema 问题**，不是纯工程改动，留给下一阶段（Q-14）。
- `mp4` 的产物证据仍活在 `delivery_jobs.checks_json` + `delivery_events` 里，不进 `qa_reports`：同理受 `qa_reports.render_job_id NOT NULL` 限制。
- 恢复流程的草稿扫描、`materials.ts` 异步哈希、shared 类型导出：与上一轮结论一致，仍在 §25.2 清单里。

### 25.5 2026-12-04 第四轮：把「交付」做成用户能自己走完的流程

第三轮接通了 CEP 入口，但界面到「成片在哪、草稿在哪、失败了怎么办」仍然是断的。这一轮补的是**交付之后**的那一段：产物可定位、错误可理解、重试判据唯一。

| # | 改动 | 关键实现 | 证据 |
| --- | --- | --- | --- |
| 1 | 产物路径进 `facts` | `finishMp4` 写 `{outputPath, sizeBytes, durationMs, sequence}`；`finishJianying` 写 `{draftPath, draftName, durationMs, sequence}`（`draftPath` 是**隔离后**的真实路径，不是端口自述值） | `tests/delivery-service.test.ts`「产物事实」两例 |
| 2 | 成功后可直接定位 | 面板对 `succeeded` 显示「打开成片」/「打开草稿」，走既有 `muxi:shell:showItemInFolder`（不在渲染层拼命令） | `DualDeliveryPanel.tsx` |
| 3 | 错误码 → 人话 | 新增 `src/renderer/src/lib/delivery-copy.ts`：21 个错误码各给 `{title, hint, retryable}`，未知码退化为「交付失败」不吞错；阶段码 `rendering/assembling/linting/verifying` 给中文 | `tests/delivery-copy.test.ts`（9 例，含「所有可重试码的 hint 必须提到重试」） |
| 4 | 重试判据唯一 | `canRetry(retryable, attempt, maxAttempts)`：只有后端 `retryable === true` **且** 还有剩余次数才显示按钮，避免用户点一个必然失败的按钮 | 同上 |
| 5 | 渲染层不再看见宿主内部通道 | `muxi:delivery:executeNext` 从 preload 与 `global.d.ts` 移除（只给 `delivery-driver` 用）；channel 仍在主进程注册，但渲染层无法调用 | `tests/delivery-ipc.test.ts` channel 面 13 契约 + 1 宿主扩展 |

**这轮仍然没做**：`render_jobs` 并线（Q-14，需产品决策）、恢复期的草稿目录扫描与 `.tmp` 清理、`materials.ts` 异步哈希、shared 包导出渲染层类型（现在仍靠 `global.d.ts` 手写）。
### 25.6 2026-12-04 第五轮：MP4 交付并入既有渲染/审批轨道（收口 §25.2 #1）

`render_jobs.clip_id` 是 `NOT NULL REFERENCES clips(id)`，而 CEP 交付天生没有片段行。这里不新造并行表（会让「谁能审批」分裂成两套），也不改已发布表的可空性（旧库要兼容两种语义），而是**沿用仓库已有的「派生 clip」做法**（`render-service.ts:270` 处理变体成片时就是这么做的）。

| # | 改动 | 关键实现 | 证据 |
| --- | --- | --- | --- |
| 1 | 派生片段行 | `clip_cep_<planId 前 8>`、`status='derived'`、`name='cep_<planVersion>'`、区间取首段；`INSERT OR IGNORE` 保证重复投影幂等 | `tests/delivery-projection.test.ts`「幂等」用例 |
| 2 | 渲染任务行 | `render_jobs`：`status='succeeded'`、`progress_stage='done'`、`progress_percent=100`、`output_path`=端口真实产物、`edit_plan_id`=计划、`preset` 写 `{source:'edit_plan', planId, planVersion, profile}` 便于区分来源 | 同上「成功交付」用例 |
| 3 | QA 报告行 | `qa_reports`：`ruleset_version=2`、`checks`=一致性检查全量、`overall_status` 由 checks 归并（fail / warn / pass）、`edit_plan_id` 挂上 | 同上「QA 结论」用例（断言 checks 含 `mp4_file_exists`） |
| 4 | 失败不传染 | 素材行缺失（历史 CEP 的素材已被删）→ 记 `artifact_projection_skipped{reason:'asset_missing'}` 并跳过投影，交付本身仍 `succeeded` | 同上「素材行已删除」用例 |
| 5 | 事务边界 | 投影在 `settle()` 的 `afterSucceed` 回调内执行——同一个 `BEGIN IMMEDIATE` 事务、且发生在 `succeeded` 写入之后，避免「状态成功但产物行缺失」 | `settle()` 新增第三个回调参数 |

**Q-14 因此收口**：不需要再决策 schema——「派生 clip」是仓库既有模式（变体成片早就是这么写的），`render_jobs.clip_id` 保持 `NOT NULL`。剩余只是语义洁癖：`clips` 会多出 `status='derived'` 的行，既有列表页本来就按 status 区分这类行。
### 25.7 2026-12-04 第六轮：崩溃遗留草稿的启动期隔离（§25.2 #3 的一半）

剪映端口是「先写盘、再由主进程插 `draft_exports` 行」。进程死在两者之间就会留下一个**没有任何数据库行**的草稿目录；下一次用同名模板交付时 adapter 判「目录已存在」，用户看到的是「每次都失败，但目录一直在」。

| # | 改动 | 关键实现 | 证据 |
| --- | --- | --- | --- |
| 1 | 认领标志取自侧车，不猜文件名 | 只处理 `.muxi-workflow.json` 里 `workflowRunId` 以 `delivery:` 开头的目录（这个值是我们自己写的）；没有侧车的目录一律 `skipped` | `tests/delivery-recovery-scan.test.ts`「用户自己的草稿」「非交付草稿」 |
| 2 | 只改名，绝不删除 | `quarantineDraftPath(dir, 0, now)` → `<dir>-dup-<stamp>`；草稿里可能有用户已在剪映里手改过的内容 | 同上「改名隔离」 |
| 3 | 已登记的不算孤儿 | 若 `draft_exports.draft_path` 已有行指向该目录（上次其实插成功了），`skipped` | 同上「已被登记」 |
| 4 | 可解释 | 隔离时写 `delivery_events.kind='orphan_draft_quarantined'`，payload 带 `from`/`to` | 同上断言事件存在 |
| 5 | 启动期接线 | `startDeliveryDriver()` 在 `recoverInterruptedDeliveries()` 之后调用，命中即打日志 | `src/main/services/delivery-driver.ts` |

**仍未做**：`.tmp` 中间产物清理；把「写盘 → 插行」改成端口分两段回报（需要 `createNativeJianyingDrafts` 的协议改造，属于 adapter 层变更）。
### 25.8 2026-12-04 第七轮：审计载荷上限与幂等/并发不变量

两个容易被忽略、但在真实使用中一定会咬人的点：

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | `delivery_events.payload_json` 无上限：一次 `migrated_from_render` 可以把整份 `checks`（含 30 段证据）写进事件表，列表接口随之变慢，数据库无界增长 | `recordEvent` 统一走 `serializeEventPayload()`：超 4KiB 的载荷改存 `{truncated:true, bytes, preview(512)}`；完整证据本来就在 `delivery_jobs.checks_json` / `draft_exports.checks_json`，事件表只做线索 | `src/main/services/delivery-service.ts` `MAX_EVENT_PAYLOAD_BYTES` |
| 2 | 「同一 CEP 重复点开始交付」和「并发 tick」这两条不变量此前只有文字 | `tests/delivery-idempotency.test.ts`：同 spec 同 target 的 `deliveryKey` 恒定、两次 `createEditPlanFromVariant` 的 `specSha256` 相同、改 mp4 profile 只改 mp4 的 `profileDigest`、重复 `startDelivery` 不新增行、`canonicalJson` 对键序不敏感（逐层反序后 sha 不变） | 同上 5 例 |
| 3 | 调度器并发 | 并发两次 `runDeliveryTickOnce()` 只有一次真正认领（`ticking` 串行锁），`attempt` 保持 1 | 同上「并发 tick 只认领一次」 |

**为什么载荷要截断而不是拒绝**：事件是诊断线索，丢一条事件比丢一次交付更糟；截断后仍保留 `bytes` 与 512 字节预览，排查时能看出「这里有个大对象」，需要细节就去查 `checks_json`。
### 25.9 2026-12-04 第八轮：主线程不冻 + 线上类型收敛（顺带修掉一个面板真 bug）

这一轮的目标是「用户点一下，界面不该死」和「改字段两边都报错」。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | L3 校验用 `readSync` 同步整段哈希：1GB 素材点「校验」会冻住 Electron 主进程数秒，期间所有 IPC 排队 | `MaterialResolver` 三个方法改为 `MaybePromise`；`l3Checks` / `l4Checks` / `validateCepDocument` / `validateEditPlan` 全链路 async；`materials.ts` 改 `createReadStream` + `for await`（每 64KB 让出事件循环）与 `fs.promises.stat` | `tests/edit-plan-*` 全部改为 await 后仍 685 例 PASS |
| 2 | 渲染层手写 `interface EditPlanRow/DeliveryJobRow/AggregateRow` 并 `as` 断言，服务端改字段两边都不报错 | 新增 `src/shared/schemas/delivery-ipc.ts`（`DeliveryEnvelope` / `EditPlanViewDto` / `DeliveryJobViewDto` / `DeliveryAggregateDto` / `CreateEditPlanFromVariantResultDto`），面板直接 import，`global.d.ts` 改用真实 DTO；preload 只声明信封形状（`tsconfig.preload.json` 的 `rootDir` 不允许跨目录 import，故不引入 shared） | `tests/delivery-ipc-types.test.ts` 用恒等函数参数赋值锁住「服务类型 → DTO」可赋值 |
| 3 | **真 bug**：面板把 `aggregate.mp4` / `aggregate.jianying` 当任务行用，但它们其实是**状态字符串**，真正的行在 `aggregate.jobs` 里 → 双卡永远拿到 `undefined`，`onRetry/onCancel` 的 `job.id` 读不到，成功态「打开成片」入口点不动 | 面板改为从 `aggregate.jobs` 按 `target` 取行；轮询节奏改用两个状态字符串判断是否 active | 类型锁测试第一次就把它顶出来了（`DeliveryAggregateView` 不可赋给旧 DTO） |

**为什么类型锁用「恒等函数参数」而不是条件类型**：条件类型失败只报 `Type 'false' does not satisfy the constraint 'true'`，看不出差在哪；参数赋值会直接指出是哪个字段不兼容——第 3 条 bug 就是这么定位的。

### 25.10 2026-12-04 第九轮：把「失败也会留脏」的两个窗口收掉

§25.2 #3 上一轮只堵了「崩溃」（下次启动扫描）。这一轮堵的是「失败」——端口抛错时它可能已经写完盘了，而进程没崩、不会重启，窗口就一直开着。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | 剪映端口是「先写盘、后回报」：`createNativeJianyingDrafts` 里目录已经落地、随后 lint 或 spawn 失败抛错 → 库里有目录、`draft_exports` 没行，用户下次在剪映里看到孤儿草稿，下次同名交付还会撞「目录已存在」 | `executeDeliveryJob` 的 catch 里，若 `target='jianying'` 立即 `reconcileOrphanDrafts({ onlyDeliveryJobId })`，把窗口从「下次启动」缩到「同一 tick」；扫描自身失败不影响交付结论（还有启动期兜底）。`reconcileOrphanDrafts` 新增 `onlyDeliveryJobId` 过滤器 | `tests/delivery-recovery-scan.test.ts`「交付失败时立刻扫本 job 的遗留目录」：端口写完盘再抛 `capcut_spawn_failed` → 任务 `failed`，目录只剩一个带 `-dup-` 的名字，`orphan_draft_quarantined` 事件带 `from` 路径 |
| 2 | 取消/崩溃后 plan 渲染目录里留着 `part_000.mp4` 这类分段文件；ffmpeg 的 concat 顺序表按 glob 生成，旧片段混进来会拼出上一轮画面——"重新生成"可能拼出半新半旧 | 新增 `cleanStaleRenderParts(dir)`（只删 `^part_\d+\.mp4$`，目录与其他文件不动，删不掉不报错），MP4 端口在 `mkdirSync` 之后、渲染之前调用 | `tests/delivery-render-parts.test.ts` 3 例：只删分段、不碰 `cep-*.mp4`/`concat.txt`/同名目录、幂等、目录不存在返回空 |

**顺手确认的两条边界**：① `executeDeliveryJob` 的 `now` 是**字符串**（`now?: string`）而不是取时间函数，测试里传 `() => stamp` 会让 `failJob` 把函数绑到 SQLite 参数 3 上并抛 `Provided value cannot be bound to SQLite parameter 3`——这个报错先前在 `recordEvent` 也出现过一次，同一类错误。② 失败路径的扫描用默认草稿库目录，所以测试必须 `vi.mock` 掉 `resolveJianyingDraftsDir` 指到临时目录，否则会在本机真实剪映草稿库上跑用例。

### 25.11 2026-12-04 第十轮：让「改一版」走得通（顺带修正 §8.2 的一个决策）

这一轮原本只打算补两个脏数据窗口（§25.10），做的时候发现产品上有一处断头路：**锁定之后没法再出新版**。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | §8.2 早期写成「`supersedes_plan_id` 只能指向非 locked 行，否则 `locked_plan_immutable`」。含义是：一旦把某版批准锁定，这条方案线就再也不能前进——批准越多，产品越死 | 改为：`locked` 只锁**内容**（`spec_json`/`spec_sha256` 永不改写），可以被子版本取代；旧行转 `superseded` 但 `locked_at`、`spec_sha256` 原样保留（审计能证明「当时批准的是哪一版」）；已 `superseded` 的行仍 `invalid_state` | `tests/edit-plan-service.test.ts`「已锁定的基线可以被新版本取代，但旧版内容一个字节都不改」、`tests/edit-plan-from-variant.test.ts`「基于已锁定版本改一版」 |
| 2 | 面板只有「校验/开始」，没有任何「基于这版改一版」入口，用户想调一版必须回编排页重生成，且新计划与旧计划毫无关系 | `createEditPlanFromVariant` 支持 `supersedesPlanId`；IPC `createFromVariantSchema` 增加该字段（`PLAN_PATTERN` 校验）；表格每行加「改一版」按钮（默认也允许对 locked 行点，title 说明旧版保留） | 面板「改一版」→ `tests/delivery-ipc.test.ts` 仍 13 channel 不变（沿用 `createFromVariant`） |
| 3 | 计划列表只有一个 `limit`，版本一多就只能看到最近 30 条，看不到总计 | `listEditPlans` 返回 `{ plans, total }` 并支持 `offset`；新增 `EditPlanListDto`；面板显示 `已加载/总数` 并在有更多时给「显示更多」 | `tests/edit-plan-service.test.ts`「list 按项目/方案过滤，并给出总数用于分页」（两页不重叠） |

**为什么这条决策改得动**：锁定的价值在于「已批准的东西不会被后来的改动静默篡改」，而不是「不许前进」。内容不可变 + 版本链可前进，两者互不冲突；早期写法把两件事混成了一条规则。

### 25.12 2026-12-04 第十一轮：段级改版（「改一版」之后要能改东西）

上一轮让「改一版」走得通，但那一版是**同一方案重新派生**的——v2 与 v1 内容完全一致，改了等于没改。这一轮补上真正要改的东西：**段清单**。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | 改版只能整份替换，用户想把某段删掉、换个顺序、把某段静音，都没有入口 | 新增 `reviseEditPlan({ editPlanId, segments, createdBy })`：只换 `spec.segments`，`sources/style/audio/captions/delivery` 全部沿用基线；新行 `supersedes_plan_id` 指向基线，照常走 L1/L2 与批次窗口 | `tests/edit-plan-revise.test.ts`（删段 / 重排 / 空清单 / 废线头 / 非法区间） |
| 2 | `continuity` 若让用户填，必然和素材事实打架（同素材首尾相接却是硬切） | 不暴露该字段：`segmentsOfRevision()` 按「同素材且 `prev.srcOutMs === cur.srcInMs`」推导，首段恒为 `hard_cut` | 用例断言序列 `[hard_cut, continuous, hard_cut]` |
| 3 | 面板只能看段，不能改 | 新增 `src/renderer/src/components/EditPlanSegmentEditor.tsx`：行内上移/下移/删除、角色下拉、原声↔静音、实时总时长与「接」标记；「保存为新版本」调 `editPlans.revise`，保存后自动选中新版本 | `npm run build` PASS（含 renderer JSX） |

**错误口径（改版也要有边界）**：① 空段清单 → `invalid_input`，不落库；② 基线已 `superseded` → `invalid_state`（不在废线头上长枝）；③ 区间非法 → `spec_invalid` 且基线**不被取代**（失败不在版本链上留痕）；④ 段落数、区间上下界仍由 L2 的 `seg_duration_bounds` / `segment_count_budget` 把关。

**没做的**：素材替换（换一个 asset 进来）需要重新取 `sources` 与画布，属于「重新派生」而不是「改段」，留给下一轮；时间轴上拖拽（UI 层）同理。

### 25.13 2026-12-04 第十二轮：版本差异要能看见（否则改版等于盲改）

第十一轮让用户能改段，但改完只看到新版本，**没有任何地方回答「到底改了什么」**。这一轮补上差异视图。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | 没有差异信息，v1→v2 只能靠肉眼比对两张表 | 新增 `src/main/edit-plan/diff.ts`：`diffSpecs(left,right)` 返回段级增删改、是否重排、时长增减、style/delivery 是否变化；`compareEditPlans({leftPlanId,rightPlanId})` 包一层读库 | `tests/edit-plan-diff.test.ts` 7 例 |
| 2 | 用通用 LCS 对齐会把「删一段」和「换了顺序」混成一个结论 | 先按 **素材 + 入点** 对齐（`assetId|srcInMs`），再比出点/角色/音频；顺序只在「被保留的片段」之间判定，因此**删段不会被误报成重排** | 用例断言 `removed=[1]` 且 `reordered=false` |
| 3 | 跨项目比较会产生没有业务含义的「差异」，还可能把别项目素材名带进当前视图 | `compareEditPlans` 要求 `left.projectId === right.projectId`，否则 `spec_invalid`「只能比较同一个项目内的版本」 | 用例覆盖 |
| 4 | 面板没有入口 | 计划有 `supersedesPlanId` 时出现「对比上一版」按钮，结果渲染为一行中文（`v1 → v2：−1 段；时长 −30.0s`）+ 画布/交付参数变化 chip；切换计划即清空 | `npm run build` PASS |

**语义边界**：差异只描述 `spec`（段、画布、交付参数），不描述 envelope（`planVersion`/`createdAt` 必然不同，列进去是噪音）。`identicalContent` 用整份 spec 的 JSON 相等判断，与 `specSha256` 同源——两者不一致即为实现 bug。

**没做的**：字幕轨与音轨的差异（v1 里 `captions.mode` 恒为 `none`，字段存在但无内容，等字幕轨道落地再补）；差异的持久化缓存（现在每次点按钮重算，13 段规模下耗时 <1ms，没必要缓存）。

### 25.14 2026-12-04 第十三轮：版本链要能看见（否则 v3 是哪来的没人知道）

第十二轮给了「改了什么」，但用户仍然不知道**这条链有多长、现在站在哪一版**。计划表只显示当前页的行，`supersedes_plan_id` 是数据库里的字段，界面上不可见。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | 不知道有几个版本、当前是第几版 | 新增 `getPlanChain({ editPlanId })`：用递归 CTE 同时向上找祖先、向下找后代（`UNION` 去重），按 `plan_version` 排序返回 `{ plans: [{ planId, planVersion, status, expectedDurationMs, createdAt, supersedesPlanId, isHead }] }` | `tests/edit-plan-chain.test.ts` 5 例 |
| 2 | 脏数据成环会把 IPC 打死（递归 CTE 无限展开） | `UNION`（不是 `UNION ALL`）天然去重，环在第二次访问时终止；用例把 v1.supersedes 指回 v2 验证仍返回 3 条 | 用例「脏数据成环时不会把 IPC 打死」 |
| 3 | 面板没有链视图 | 选中计划后加载链，渲染成 `v1 → v2 → v3` 的可点击 chip（当前版本高亮、标题带状态），点击即切换选中；加载失败**静默降级**——链只是导航辅助，不该把面板顶成错误态 | `npm run build` PASS |

**版本号语义（实现事实，写清避免误读）**：`planVersion` 是**项目级**计数（同项目同 variant 下 `MAX(plan_version)+1`），不是「每条链各自从 1 开始」。因此新建一条独立链会从上一版继续（例如 v4），`plan_version` 只保证单调，不保证连续。链的成员关系只由 `supersedes_plan_id` 决定。

**没做的**：链的分页（一条链通常 2–10 版，超长链罕见）；跨 variant 的「批次级版本树」（当前 `supersedes_plan_id` 是单亲指针，画不出树）。

### 25.15 2026-12-04 第十四轮：三个入口收敛成两条动线（改段 / 重新派生）

面板上原本有三个语义重叠的入口：`从方案生成 CEP`、表格行的 `改一版`、段编辑器的 `保存为新版本`。其中**表格行的「改一版」实际调的是 `createFromVariant`**（重新派生），而段编辑器的保存才是真正的段级改版 —— 按钮名与实际行为不符，用户点下去会丢掉自己的段级改动却以为只是「改一版」。

| # | 问题 | 处理 | 证据 |
| --- | --- | --- | --- |
| 1 | 「重生成」只能由 UI 自己拼 `createFromVariant(variantId, supersedesPlanId)`，没有服务端语义，也无法拒绝非法组合 | 新增 `regenerateEditPlanFromPlan({ editPlanId, createdBy })`：读基线取 `variantId` 重新派生一版并取代它；不是方案派生的计划 → `invalid_input`；在已被取代的版本上重生成 → `invalid_state`「请在链尾版本上重生成」 | `tests/edit-plan-regenerate.test.ts` 4 例 |
| 2 | 按钮名与实际行为不符 | 表格行按钮改名 `重生成`（title 说明「丢弃本版的段级改动，回到方案重新派生」）；段编辑器保留 `保存为新版本`（真正的段级改版）；顶部入口改为 `开一条新线（从方案生成）` | `npm run build` PASS |
| 3 | 两条动线的差别对用户不可见 | 语义分工写进 SPEC 与按钮 title：`revise`＝只换段，其余沿用（能保留手工调整）；`regenerate`＝全部重新派生（能吸收方案本身的变化，但丢弃手工调整） | 本文档 |

**动线结论**：改段 → 段编辑器「保存为新版本」；方案变了 → 行内「重生成」；要一条独立的新线 → 顶部「开一条新线」。三条都能产出版本，但**意图**与**代价**各不相同，现在名字对得上行为。

**没做的**：重生成前的确认弹层（当前是点一次即执行，靠 title 与 notice 交代代价）。真要做成「先预览差异再确认」，需要把 §25.13 的 diff 接到「将生成的版本」上，属于跨轮工作。

### 25.16 2026-12-04 第十五轮：交付前预检（把「跑完才失败」提前到「点之前说清楚」）

到目前为止，环境问题一律表现为交付跑完之后的 `ffmpeg_exit` / `capcut_spawn_failed` / `disk_full` —— 用户等了十几分钟才知道素材路径断了，或者草稿库不可写。这一轮补一条**诚实的**预检。

| # | 检查项 | 判据 | 失败后果 |
| --- | --- | --- | --- |
| 1 | `plan_state` | `validated` / `locked` | fail：草稿要先去点「校验」；rejected 说明 L2 有不过的项 |
| 2 | `sources_present` | 每个 `sources[].relPath` 在项目根下可读 | fail 并点名前 3 个缺失路径 |
| 3 | `mp4_output_writable` | `<root>/renders/delivery/<planId>` 建目录 + 写探针 + 立刻删 | fail：输出目录被占用/只读 |
| 4 | `disk_space` | `statfsSync` 可用空间 vs 预估体积 | 少于 2 倍 warn，少于 1 倍 fail；平台不支持 statfs → warn（不猜数字） |
| 5 | `drafts_dir` | 剪映草稿库可写（同样写探针） | fail：草稿库只读/不存在且建不出来 |
| 6 | `capcut_cli` | 磁盘上 `node_modules/capcut-cli/package.json` 的 version | fail：找了但没装；不 require 解析，避开 CJS/ESM 差异 |

**刻意不做的检查**：素材哈希。`spec.sources[].assetSha256` 的字节级校验属于 L3 校验，重算 3GB 素材会把「预检」变成第二个长任务——预检必须秒级、可反复点。这一点在实现注释里写明，避免后来者「顺手加个 sha 校验」。

**体积预估**：`estimateMp4Bytes` 按 8 Mbps 视频 + profile 音频码率计算，只用于「磁盘够不够」的粗判；不做精确码率控制（那取决于 ffmpeg 的实际编码结果，预检猜不准，猜了就是撒谎）。

**注入点**：`preflightDelivery({ draftsDir?, capcutCliVersion? })` 允许测试覆盖草稿库与 CLI 版本，否则在 CI（Linux）上 `resolveJianyingDraftsDir()` 必然抛错，预检只能测失败路径。

### 25.17 交付前预检的强制闸门（2026-12-04，第十六轮）

预检（§25.16）此前只是一份「参考信息」：用户可以看完 fail 仍然点「开始交付」。这一轮把它变成**服务层闸门**，而不是只靠按钮禁用。

| 规则 | 判据 | 结果 |
| --- | --- | --- |
| 任一 `status === "fail"` | 预检快照里存在 fail | `preflight_failed`（不可重试），`details.checks` 给出失败项，`delivery_jobs` 一行都不落 |
| 存在 `warn` 且未确认 | 调用方没传 `acknowledgeWarnings: true` | `preflight_needs_ack`（不可重试），`details.checks` 给出提醒项 |
| 用户确认 | `acknowledgeWarnings: true` | 放行；`delivery_events(kind='created').payload_json.acknowledgedWarnings === true` 留痕 |
| 无快照 | 内部调用未传 `preflight` | 保持旧行为（兼容既有脚本与测试） |

**快照由 IPC 层算、由服务层判**。理由：服务层不该碰文件系统与剪映草稿库（否则单测必须绕开真实草稿库）；而闸门不能只放 UI（IPC 可被任何客户端直接调用，「只有按钮会拦」等于没拦）。两条约束一起，只能把「算」放在 IPC、「判」放在服务。

**刻意不重算素材哈希**：字节级校验属于 L3 校验与真机验收，预检必须秒级、可反复点。预检只看「路径是否可读」，不看「内容是否变了」。

**渲染侧交互**：`startDeliveryFlow()` 只调一次 `delivery.start`。失败时按 `code` 分流——`preflight_needs_ack` 弹出带 check 列表的确认条（「仍要开始」/「先处理」），`preflight_failed` 直接把面板切回预检结果视图。**绝不「失败后再调一遍」**：那会把页面变成本地重试器，还会重复落库。

验收：`tests/delivery-preflight-gate.test.ts` 5 例（通过即建、fail 拦截且零落库、warn 需确认、确认后留痕、无快照兼容）。

### 25.18 CEP → 剪映的映射抽成纯函数，用真实编译器验收（2026-12-04，第十七轮）

此前 CEP 到剪映适配器的映射写在 `src/main/services/delivery-ports.ts` 端口闭包内部：**没有任何测试能碰到它**。理由是「要真机剪映才能验」——这个理由是错的：适配器的 `buildCapcutTimelineSpec` 是**不依赖剪映安装的纯编译器**，它自己就会校验绝对路径、`durationMs === endMs - startMs`、帧率范围、草稿名规则、轨序。映射只要被抽出来，就能让真实编译器跑在映射结果上。

| 抽出项 | 位置 | 说明 |
| --- | --- | --- |
| `nativeSegmentsForPlan(plan, rootPath, { sizeOf })` | `src/main/services/delivery-jianying-input.ts` | 段映射；`sizeOf` 可注入，测试不必碰真实文件 |
| `nativeOutroFor` / `nativeTemplateFor` | 同上 | 片尾与模板各自独立轨 |
| `buildNativeDraftVariant(plan, rootPath)` | 同上 | 一次给出适配器要的 `{id,title,segments,outro,template}` |
| 端口 | `delivery-ports.ts` | 只剩 `variants: [buildNativeDraftVariant(...)]` 一行调用 |

**边界判断**：抽出来的是映射，不是适配器。适配器仍然负责进程、草稿库、加密与 lint——那些依赖真实剪映，继续由 fake port 与真机验收覆盖。这条线划在「纯函数 vs 进程」上，而不是「测得了 vs 测不了」上。

**顺带确认的产品事实**：`buildCapcutTimelineSpec` 明确不写字幕轨（`jianying-adapter.ts:97-100` 的注释与既有决策一致），所以 `captions.mode = burned_in` 目前只是**保留证据**、不会进草稿。映射仍透传 `captions`，等字幕轨打开时不必再改一次。这一点写在这里，避免有人按「字幕应该出现在草稿里」验收。

验收：`tests/delivery-jianying-mapping.test.ts` 7 例——时间码一致性、真实编译器编译通过且轨道起点为 0/30/60s、草稿名过命名规则、片尾+模板三轨与模板铺满、缺素材报 `source_missing`、字幕仅 burned_in 透传、变体构建器字段完整。

### 25.19 失败诊断包：让「交付失败了」可回答（2026-12-04，第十八轮）

用户说「交付失败了」时，我们手上只有 `error_code` 与 `error_message`。真正决定成败的东西分散在四处：第几次尝试、卡在哪个阶段、哪条 check 挂了、当时预检有没有提醒、用户有没有确认。让人手工 `SELECT` 是把自己的工作推给用户。

| 组成 | 来源 | 为什么需要 |
| --- | --- | --- |
| `job`（target/status/mode/attempt/maxAttempts/deliveryKey/error/timings/子行 id/lastStage） | `delivery_jobs` + `checks_json.facts` + 最新 `progress` 事件 | 回答「第几次、卡在哪、挂在哪一步」 |
| `plan`（id/planVersion/status/specSha256/expectedDurationMs/variantId/batchId） | `edit_plans` | 回答「是哪一版、期望多长」；`specSha256` 是复现的唯一钥匙 |
| `checks` | `checks_json.checks` | 回答「哪条检查挂了、实测值多少」 |
| `events`（≤200 条，升序） | `delivery_events` | 回答「先后发生了什么」；上限 200 是因为诊断包给人看，审计仍在表里 |
| `app`（version/platform/arch/capcutCliVersion） | 运行时 + `node_modules/capcut-cli/package.json` | 回答「是不是环境版本不对」 |

**写入位置**：`<userData>/diagnostics/delivery-<jobId 前 8>-<ISO 时间戳>.json`。不写项目目录——诊断包属于这台机器，不属于某个项目，也不该被 git 看见。**不上传**，本地优先。

**created 事件新增预检摘要**：`{ready, fails, warns}` 随 `created` 落库。之前只记了 `acknowledgedWarnings`，事后无法回答「当时到底有没有提醒」——而「用户确认了一个 warn」与「根本没有 warn」是完全不同的两件事。

**刻意不做**：不把整份 CEP spec 打进诊断包。`specSha256` 足以定位版本，整份 spec 会让文件从几 KB 涨到几百 KB，且与 `edit_plans` 重复。

验收：`tests/delivery-diagnostics.test.ts` 4 例（聚合字段与 `lastStage`、事件上限与升序、落盘路径与可读 JSON、任务不存在报 `delivery_not_found`）。

### 25.20 纵向自检：把十八轮的行为串成一条链路（2026-12-04，第十九轮）

单测各自绿，不代表组合起来成立。预检、闸门、认领会话、双端口、parity、投影、改版、诊断包之间会互相踩状态，而这类问题只在「像用户那样走一遍」时暴露。`tests/delivery-vertical.test.ts` 就是那条链路：真 DB（`runMigrations` 到 v30）+ 真临时目录 + 真素材文件（真 SHA-256）+ fake 端口，从「方案」走到「两份产物」，中途故意失败一次、取消一次。

| 步骤 | 断言什么 | 抓的是什么 bug |
| --- | --- | --- |
| 方案 → CEP | `createEditPlanFromVariant` 得 `validated`、`planVersion=1` | 生产入口本身可用 |
| 预检 | `ready=true` 且六项检查全在 | 预检依赖真实 `node_modules/capcut-cli`，缺了会误报 |
| 双交付 | 两个 job，tick 三次后 `aggregate.overall=succeeded` | driver 一次只推一件，一次 tick 不够 |
| 投影 | `render_jobs.edit_plan_id` 已挂、`qa_reports.ruleset_version=2`、`draft_exports.checks_json` 非空 | 投影是否真的落在同一事务里 |
| parity | jianying 侧 checks 里有 `delivery_parity_duration` | C 类是否真的执行（曾经 import 了却从不调用） |
| 改版 | 锁 v1 → 改段 → v2 一段、diff 报 `removed=1`、链 `[1,2]` 且 v2 是 head | 锁死语义与链可见性 |
| 失败 | `ffmpeg_exit` 且 `retryable=true` | 错误分类是否到得了 UI |
| 诊断包 | 失败包 `checks=[]`、事件含 `failed`；成功包 `checks` 非空且 `facts.sizeBytes` 在 | 失败任务没有 check 是正常形态，接口不能给 null |
| 取消 | 取消后重排 `attempt=0` | 取消不该消耗重试预算 |
| 恢复扫描 | 用户自己的草稿不被误伤（`quarantined=[]`） | 只认 `delivery:` 前缀侧车 |

**自检逼出的两个真问题**：

1. `buildDeliveryDiagnostics` 原本返回 `checks: null`（因为 `failJob` 不写 `checks_json`，失败发生在端口阶段，那一刻确实还没有 check）。调用方和 UI 都要先判空，很容易在「失败任务没有检查」这条最常走的路径上崩。改为**永远数组**（`Array.isArray(payload.checks) ? payload.checks : []`），并把这条语义写进 DTO 注释——「没有 checks」是事实，不是缺失。
2. 「一次 tick 只推进一个 job」是 driver 的设计（同一时刻只执行一件，避免两个 job 抢同一项目目录），但读代码时容易误以为它会跑队列。自检里用三次 tick 显式表达这一点，写进断言旁边的注释。

验收：`tests/delivery-vertical.test.ts` 1 例（一条链路 10 步）；全量 112 文件 / 734 用例 PASS。

### 25.21 真编码器与真 CLI 自检：一次被发现的产品级缺陷（2026-12-04，第二十一轮）

前面二十轮的交付测试全部注入 fake 端口。这能证明状态机对，证明不了“ffmpeg 拼出来的片子对”。本轮补两条真自检，其中一条逼出了一个真实缺陷。

| 自检 | 用什么 | 结论 |
| --- | --- | --- |
| `tests/delivery-media-reality.test.ts` | 真 FFmpeg + 真 `ffprobe`（彩条三段 2s，320x240@25，带 AAC） | **PASS**：`aggregate.overall=succeeded`；`format.duration` 与 `expected` 差 ≤ `toleranceMs(25fps,3)=162ms`；`-count_frames` 150±2；`blackdetect` 无黑场；`mp4_segment_sequence` 为 `warn`（回显不是证据）；`qa_reports.ruleset_version=2`；`specSha256` 回环一致 |
| `tests/jianying-real-draft.test.ts` | 真 `createNativeJianyingDrafts` + 用户真实草稿库（只读） | **PASS（两结局断言）**：要么真写出草稿 + 侧车 + `Timelines/<uuid>/draft_content.json`，要么被守卫拦下且必须归类为 `capcut_unsupported_library` |

**发现的缺陷（已修）**：适配器会遍历用户真实草稿库，对每个工程跑 `capcut version`，只要有一个不可读（剪映 11.x 加密）就整体停止（`jianying-adapter.ts:545`）。我们的端口把这类环境性拒绝报成 `capcut_spawn_failed`，把用户引向“安装/进程占用”的错误方向。现在 `classifyCapcutFailure(message)` 把拒绝分三类：

| 消息特征 | 错误码 | 可重试 | 第一动作 |
| --- | --- | --- | --- |
| 加密 / 不可读取 / 无法识别 / 非剪映 / 5.9 / write_guard / refuse / 模板 | `capcut_unsupported_library` | ✗ | 整理草稿库、换库、或让种子工程可读 |
| lint / 校验 / 时间线 / 结构 | `capcut_lint_failed` | ✓（1 次后转 ✗） | 我们的 bug，看诊断包 checks |
| 其他 | `capcut_spawn_failed` | ✓ | 安装/路径/进程占用 |

**一个未能绕过的测试事实**：`vi.mock` 替换 `resolveJianyingDraftsDir` 无效——适配器内部直调同模块函数，不走 import 边界。所以真 CLI 测试面对的就是用户真实库。这也是为什么该测试只读用户库、写临时库。

实测：`npx tsc -b --noEmit` 0 error；`npx vitest run` **115 文件 / 740 用例 PASS**（连续三次）；`npm run build` PASS。

### 25.22 预检里提前问一次「草稿库守卫」（2026-12-04，第二十三轮）

第二十二轮发现：适配器启动时遍历整个草稿库，任一工程不可读（剪映 11.x 加密）就整体停止。也就是说用户点「开始交付」才被告知环境不行。这一轮把同一件事提前到预检。

| 改动 | 内容 |
| --- | --- |
| 新模块 | `src/main/services/draft-library-probe.ts`：`probeDraftLibrary({draftsDir, run, maxProjects=20})` 只读地跑 `capcut projects` + 逐工程 `capcut version`，把拒绝原因分成四类（不可读 / 认不出来源 / 非剪映 / 非 5.9.x）外加 `write_guard=refuse`；`summarizeDraftLibrary()` 给一句可执行的话 |
| 预检新增 | `draft_library` 检查（排在 `drafts_dir` 之后、`capcut_cli` 之前）：不合格 → `fail` 且消息点名「先整理或换一个草稿库」；体检本身跑不起来 → `warn`（CLI 缺失/超时不该被当成「绝对交不了」，真正的硬拦截交给 `capcut_cli` 与适配器守卫） |
| 预检变 async | `preflightDelivery()` 返回 `Promise<PreflightResult>`。体检要真的 spawn CLI，同步会把主线程按几秒——预检的意义是「点之前把话说清」，不能自己先冻界面。IPC 的 `muxi:delivery:preflight` 与 `muxi:delivery:start` 处理器改 async，start 先 `await` 预检快照再进服务层 |
| 上限 | `maxProjects=20`：库很大时不至于把预检拖成几十秒；超出部分不假装检查过（消息里报 scanned/total） |

测试：`tests/draft-library-probe.test.ts` 7 例（干净 / 不可读 / 三类不兼容 / write_guard / 列不出库 / 截断 / 形状），`tests/delivery-preflight.test.ts` 增 2 例（脏库 fail 且 ready=false、体检抛错降级 warn 且 ready 仍 true）。

实测：`npx tsc -b --noEmit` 0 error；`npx vitest run` **116 文件 / 749 用例 PASS**；`npm run build` PASS。

### 25.23 本机实测：5.9.x 种子缺失使真机剪映交付不可行（2026-12-04，第二十四轮）

为了判断 AC-2 能不能自动化，直接问了真实草稿库（只读）：

| 项 | 实测 |
| --- | --- |
| `capcut projects --drafts <库>` | 6 条 |
| `capcut version <path>` 成功 | 3 条，全为 `app_source=lv, app_version=11.8.0, write_guard=refuse` |
| `capcut version` 失败 | 3 条（加密/结构不认） |
| 5.9.x 种子 | **0** |

适配器要求：全部工程可读、`app_source==="lv"`、模板工程 5.9.x、`write_guard!=="refuse"`。四条没有一条满足 → **当前环境下 jianying 交付必然失败**，且失败原因与我们的代码无关。

**因此 AC-2 不可能在本机自动化**：5.9.x 工程目录里的 `draft_content.json` 是加密/带签名的，凭空造一个不会被 CLI 认；只能用真实 5.9.x 客户端建一个空工程。这一点已写进验收清单 §2.0，并把「BLOCKED」的判定条件写实。

**代码侧这轮做的**（不夸大，只做能做的）：

| 改动 | 理由 |
| --- | --- |
| `DraftLibraryProbeResult.compatibleSeeds` | 区分「库里有 5.9 工程但被 refuse」与「根本没有 5.9 工程」，两者的修法不同 |
| `ok` 现在要求 `compatibleSeeds > 0` | 没有可用模板时，「库可写」是个假绿灯：能写但一定失败 |
| 汇总文案 | 明确输出「库里没有 5.9.x 种子工程（适配器需要可读的 5.9.x 工程作模板）」 |

**需要你拍板（Q-15）**：产品对剪映版本的支持口径是什么？三个选项——① 明确「仅支持剪映 5.9.x 环境」并在安装/文档里写死；② 投入做 11.x 写入路径（等 capcut-cli 支持或自研模板转换，工作量未知）；③ 保留 5.9.x 路径 + 提供「导入一个 5.9.x 模板」的引导。我倾向 ③：成本最低、不假装支持 11.x，也不把用户直接挡在门外。**在你回答前我不改产品口径，只把事实说清。**

实测：`npx tsc -b --noEmit` 0 error；`npx vitest run` **116 文件 / 750 用例 PASS**；`npm run build` PASS。

### 25.24 画面来源验证：场景检测被实测否掉，改用缩略帧签名（2026-12-04，第二十五轮）

**动机**：AC-3 的核心不是「时长对不对」，而是「成片里那一段，是不是我选的那段素材」。此前的 A 类检查只能证明时长、帧数、无黑场，证明不了画面来源。

**第一版方案（已废弃）**：用 FFmpeg 的 `scene` 分数找切点（`select=gt(scene,阈值),showinfo`），再断言「计划切点 ±1 帧内必须出现画面变化」。测试写在 `src/main/services/mp4-scene-probe.ts`，接进 `mp4_cut_alignment`。

**实测否掉的证据**（这条必须留档，否则以后还会有人想用场景检测）：

| 观测 | 结果 |
| --- | --- |
| 三段彩条拼接成片，检测到的变化点 | `[4021]` —— **漏掉 2000ms 那个切点** |
| 把阈值从 0.4 一路降到 0.02 | 仍然是 `[4021]` |
| 用 4×3 缩略帧直接看画面（平均 RGB） | 0.2/1.2/1.9s ≈ `[121,130,128]`；2.1/2.9/3.9s ≈ `[89,92,107]`；4.1/5.5s ≈ `[44,41,44]` |

结论：**画面确实在 2.0s 换了**，只是 `testsrc → smptebars` 这种「同样花哨、只是内容不同」的切换在 scene 分数上不敏感。scene 衡量的是结构/直方图突变，拿它当切点验收会漏判，所以整条方案连同 `mp4-scene-probe.ts` 一起删除。

**采用方案**：`src/main/services/mp4-frame-probe.ts`

- `frameSignature(file, atMs)`：取该时刻一帧，缩到 4×3，算平均 RGB。
- `signatureDiff(a, b)`：平均通道差（0–255）。
- `verifySegmentFrames({segments, outputPath, sourcePaths, segmentAssetIds, tolerance=18, maxSegments, probe})`：逐段比对「成片第 N 段中点帧」与「声明素材在 `srcInMs + 段时长/2` 处的帧」。任一段对不上 → 整体不 ok。
- `maxSegments`（端口里用 6）：段多时均匀抽样，避免 30 段 spawn 60 个 ffmpeg 拖慢交付。抽样是**有代价的诚实**：检查名与消息里只说「抽样了 N 段」，不暗示全量验证过。

判定口径为什么是「帧对帧」而不是「切点存在」：前者直接回答「这段画面来自哪」，后者只能回答「这里换过画面」。前者对逐段替换、重排、错位都敏感；后者对「用同一个素材的另一段替换」完全无感。

**落地**：端口在 `ffmpegRenderSegments` 之后算 `frameMatches` 并放进 `Mp4PortResult`；`finishMp4` 传给 `buildMp4Checks` 的新检查 `mp4_frame_source_match`（A 类）：全部对得上 → `pass`（附最大通道差），有对不上 → `fail` 并列出最差段号；没测到 → 不出现该检查（不伪造）。

**验收**：

- `tests/delivery-media-reality.test.ts`（真 FFmpeg、真编码器）：`mp4_frame_source_match` 必须是 `pass`；时长在 `toleranceMs(25fps, n=3)=162ms` 内；150 帧 ±2；`blackdetect` 无黑场；段序检查仍是 `warn`（回显不是证据）。
- `tests/mp4-frame-probe.test.ts` 6 例：噪声下差异 ≤8、换素材差异 >100、部分段对不上判不 ok、素材路径缺失不静默跳过、探针读不出帧判失败、抽样上限内只探测 6 段（12 次探针）。
- 全量 **117 文件 / 756 用例 PASS**；`npm run build` PASS。

### 25.25 坏素材必须指到「第几段」（2026-12-04，第二十六轮）

**问题**：`ffmpegRenderSegments` 在分段循环里直接 `await ffmpegRenderClip(...)`，任一段失败只抛出原始错误——一串 stderr 加退出码。30 段的片子里，用户看到「FFmpeg 退出码 1: ...」时无法知道坏在第几段、坏的是哪个素材。这不是我们该让对方猜的事。

**改法**：

- `src/main/media/ffmpeg.ts` 新增 `SegmentRenderError extends Error`，字段 `segmentIndex / inputPath / startMs / endMs`，消息形如「第 3 段渲染失败（c.mp4 4000-9000ms）：Invalid data found when processing input」；分段循环包 try/catch 后重抛（`FFMPEG_CANCELLED` 原样透传，否则取消会被误报成渲染失败）。
- `src/main/services/delivery-ports.ts` 识别该类型 → `DeliveryError("ffmpeg_exit", message, { segmentIndex, inputPath })`。
- `failJob` 的 `failed` 事件带上 `details`（原本只有 `{code, retryable}`），诊断包里因此能看到段号。

**为什么改在 ffmpeg 层而不是端口层**：段号是渲染循环的局部知识，端口只看得到「一次渲染失败」。把它放在丢信息的地方再往上补，必然补不出来。

**验收**：

- `tests/delivery-render-segment-error.test.ts` 3 例（真 FFmpeg）：第三段素材被写坏 → 任务 `failed`、`error.code=ffmpeg_exit`、`retryable=true`、消息含「第 3 段渲染失败」与 `c.mp4`；`failed` 事件的 `details.segmentIndex === 2`；单段短路路径同样归类为 `ffmpeg_exit`；`SegmentRenderError` 的消息格式（1-based 段号 + 文件名 + 素材内区间）。
- 全量 **118 文件 / 759 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.26 错误码只有一个定义源，文案表必须穷尽（2026-12-04，第二十七轮）

**问题**：`DeliveryErrorCode` 定义在主进程，文案表定义在渲染层，两边靠人肉对齐。结果：`capcut_unsupported_library`、`preflight_failed`、`preflight_needs_ack` 三个码加进来之后，面板对它们仍显示兜底文案「交付失败」——最需要具体指导的三个码，恰好最不具体。同时 `qa_failed` 在后端改成可重试后，文案里还写着不可重试，于是「重试」按钮不出现。

**改法**：

- 错误码迁到 `src/shared/schemas/delivery-ipc.ts`，并且**用数组派生类型**：`DELIVERY_ERROR_CODES`（26 个码）→ `type DeliveryErrorCode = (typeof DELIVERY_ERROR_CODES)[number]`。`src/main/edit-plan/errors.ts` 改为 re-export，仓库里只剩一份联合。
- 渲染层文案表改成 `Record<DeliveryErrorCode, DeliveryErrorCopy>`：**新增码而没写文案，`tsc` 直接失败**，不会静默落兜底。
- 查询函数对未知码保留兜底：历史任务里可能存着已下线的码，读它不能崩。
- 补齐三个缺失码的文案，其中 `capcut_unsupported_library` 的 hint 直接给出动作：移走 11.x 加密工程或换一个草稿库。
- `qa_timeout` 在后端改为可重试（QA 超时多是机器忙/杀软扫描这类瞬态），文案与后端同步。

**为什么要一条测试**：类型能保证「有文案」，保证不了「语义一致」（两处都是布尔）。`tests/delivery-copy-parity.test.ts` 3 例把两件事钉住：每个码都有专属文案（与兜底文案不同）、文案里的 `retryable` 与后端 `RETRYABLE_CODES` 逐一相等、未知码走兜底。这条测试第一次跑就抓到了 `qa_timeout` 的不一致——正是它该抓的东西。

**验收**：全量 **119 文件 / 762 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.27 卡片上的证据 chip：没有证据要说「未核」，不能静默（2026-12-04，第二十八轮）

**问题不是「缺一个 UI」，是「缺一句诚实」。** A 类十几条 check、B 类七八条，全列在卡片上等于没列；但只挑几条显示又有陷阱：某条证据不存在时若干脆不显示，界面与「全部通过」长得一模一样，用户会把沉默读成绿灯。

**做法**（`src/renderer/src/lib/delivery-evidence.ts`）：把 checks 翻译成最多三条证据 chip，三态齐全。

| 目标 | chip | pass | 缺失 | 其他 |
| --- | --- | --- | --- | --- |
| mp4 | 画面来源 | mint「画面来源已核」 | neutral「画面来源未核」+ 说明为什么没测 | fail 为 danger「画面来源不符」 |
| mp4 | 段序 | 不出 chip（回显不是证据） | 不出 | warn 为「段序未验证」 |
| 剪映 | 侧车 | mint「侧车就位」 | neutral「侧车缺失」 | fail 为 danger |
| 剪映 | lint | mint「lint 通过」 | neutral「未跑 lint」 | fail 为 danger |
| 剪映 | 两侧一致性 | 仅当 `delivery_parity_duration` 存在时出现 | 不出现 | 按 status 取色 |

**两个刻意的判断**：

- 段序 check 即使 pass 也不出 chip。它的 pass 只表示「端口回显的段序与 CEP 一致」，不表示产物段序被解复用验证过（§25.4）；把回显当证据夸一遍，等于把未验证包装成已验证。
- 只有终态（`succeeded`/`failed`/`cancelled`）才渲染证据行。排队中的任务没有 checks，此时显示「画面来源未核」是在制造焦虑，不是在提供信息。

**验收**：`tests/delivery-evidence.test.ts` 8 例（三态、缺失显式、段序 pass 不出 chip、parity 条件出现）；全量 120 文件 / 770 用例 PASS（2026-12-04 实测）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.28 场景集：把「会出什么事」变成可执行清单（2026-12-04，第二十九轮）

**为什么还需要这一层。** 前面每轮都补了单测，但单测证明的是「函数在给定输入下正确」，不是「用户在出事时看到什么」。这两件事在事故里差别很大：例如端口把打包器的环境拒绝报成 `capcut_spawn_failed`，单元测试全绿，用户却被引向「重装 capcut-cli」。

**五个场景与各自要证明的结论：**

| 场景 | 构造方式 | 必须成立的结论 |
| --- | --- | --- |
| `corrupt-asset` | 端口抛 `ffmpeg_exit` + `segmentIndex` | 落 `failed`、可重试、消息点名「第 2 段」、话术的 `retryable` 与后端一致 |
| `unwritable-output` | 项目根指向一个普通文件 | 预检 `mp4_output_writable` 为 fail；`startDelivery` 带快照启动被拒且**一条 `delivery_jobs` 都不产生** |
| `draft-name-collision` | 两个计划共用同一草稿目录 | 第二次隔离改名（含 `dup-`/`a<N>-`）、两条 `draft_exports` 都在、有 `quarantined_draft` 事件 |
| `cancel-mid-render` | 端口等 abort 信号，状态 running 后取消 | 落 `cancelled`、端口真的被中断、不留 `draft_exports` |
| `crash-recovery` | 直接把行改成 `running` 模拟被杀 | `recoverInterruptedDeliveries` 退回 `queued`；再跑一次 `succeeded`；`attempt` 计为 2（重启不白送机会） |

**一条关于测试写法的教训。** 第一版场景里我先手工把任务置为 `running`，再调 `runDeliveryTickOnce`——于是调度器去认领了同计划另一个目标的任务，断言全落在错误的行上。改成「只交付一个目标 + 由调度器自己认领」后，场景才真的在演那件事。这也反向说明了：**测试里出现手工改状态的步骤时，先怀疑被测流程是否被绕过。**

**验收**：`npx vitest run tests/delivery-scenarios.test.ts` 6 例 PASS；全量 121 文件 / 776 用例 PASS（2026-12-04 实测）；`tsc -b --noEmit` 0 error。清单同步写在 `docs/acceptance/2026-12-04-spec-10/SCENARIOS.md`（一处可执行，一处可阅读）。

### 25.29 耗时：只回答「等了多久」和「还差多少」（2026-12-04，第三十轮）

**问题**：面板只有进度条和一个百分比。一段三分钟的 CEP 要跑两分钟，用户在这两分钟里拿不到任何时间感——不知道是卡住了还是正常，于是反复点「开始」（幂等挡住了重复任务，但焦虑是真的）。

**做法**：

1. 后端在 `executeDeliveryJob` 里量 `portMs`（FFmpeg 渲染 / capcut-cli 写草稿），在 `finishMp4`/`finishJianying` 里量 `qaMs`（一致性检查），一起写进 `succeeded`/`failed` 终态事件的 payload；`DeliveryJobView.timings` 从终态事件读回，没有终态就是 `null`——**不拿 0 冒充**。
2. 前端 `src/renderer/src/lib/delivery-timing.ts` 三个纯函数：`formatDuration`（毫秒/秒/分/时，四舍五入到人能读的量级）、`elapsedSince`（时间戳坏掉返回 `null`，时钟回拨取 0）、`estimateRemainingMs`（`elapsed * (100 - percent) / percent`，**进度 < 5% 或 ≥100% 返回 `null`**）。
3. 面板只在有任务运行时每秒推进一次 clock（`anyRunning` 才起 `setInterval`），静止时不空转。

**为什么进度太小时不给估算**：2% 时这个公式会把误差放大五十倍（「还剩 20 分钟」而实际 30 秒后结束）。给一个错的时间比不给更伤信任，因此宁可只显示「已用」。

**为什么不记更多阶段**：用户能采取的动作只有「等」和「看看素材是不是太大」。把渲染拆成读文件/解码/编码三段既不准也没有对应动作，属于观测噪音。

**验收**：`tests/delivery-timings.test.ts` 8 例（单位换算、坏输入、时钟回拨、估算阈值、服务层真有量且 QA 非负、未完成时为 `null`）；全量 122 文件 / 784 用例 PASS（2026-12-04 实测）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.30 画面比对的覆盖范围必须自证；「没核到」不等于「对不上」（2026-12-04，第三十一轮）

**问题一：数字会骗人。** `mp4_frame_source_match` 原来只说「N 段的成片画面都能对回声明素材」。可 `maxSegments` 是 6：一个 24 段的计划只核了 6 段，这句话读起来却像 24 段全核过。

**问题二：两种失败被混成一种。** 旧实现里「素材路径缺失」和「探针读不出帧」都记 `diff = Infinity, ok = false`，于是直接判 `fail`、整个交付失败。但这两种情况的真相是**没有证据**，不是**证据相反**——一次文件句柄抖动就能把正常交付判死。

**改法**：`verifySegmentFrames` 返回四个结论而不是一个布尔。

| 字段 | 含义 | 处置 |
| --- | --- | --- |
| `checked` | 真比过的段号 | 进消息分母 |
| `skipped` | 因 `maxSegments` 抽样跳过的段 | 消息里如实写「按抽样未核」，不算问题 |
| `unverified` | 比了但拿不到帧（探测器失败/素材不见） | 检查降为 `warn`，消息点出「另有 N 段没核到」 |
| `matches[].ok === false` | 真的比对不符 | 仍然 `fail`——这是交付错了 |

消息因此变成「核了 6/24 段：成片画面都能对回声明素材（最大通道差 8.7）；另 18 段按抽样未核」，`evidence` 里带 `checked/skipped/unverified/total` 四个数组，事后可复算。UI 的 chip 也据此分了三档：`已核` / `部分核到`(warn) / `不符`(fail)——黄灯配「已核」会被读成「全核过了，只是有点小问题」。

**连带修的原则**：`ok` 现在只表示「没有发现不符」。是否放行由 QA 层按 `unverified` 决定。这比让探测器兼任判决更清楚：探针报告事实，QA 报告结论。

**验收**：`tests/mp4-frame-probe.test.ts` 6 例（含「素材缺失 → unverified 而不是 fail」、抽样覆盖 6+24=30）；`tests/delivery-media-reality.test.ts` 断言真成片消息含「核了 3/3 段」；`tests/delivery-evidence.test.ts` 9 例（warn 时标签为「画面来源部分核到」）；全量 122 文件 / 785 用例 PASS（2026-12-04 实测）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.31 主路径验收：一条真链路，一行一个结论（2026-12-04，第三十二轮）

**为什么**：单测 785 例证明的是函数，场景集证明的是异常。**正常主路径**——用户真的做对了一切时产品走的那条路——此前没有任何一条测试从头到尾走过。它恰恰是最不该断的：任何一环的契约漂移（CEP 派生字段名变了、预检 id 改了、QA 消息换了格式）都会只红它自己那 20 行里的一行。

**做法**：`tests/acceptance-run.test.ts` 用真 FFmpeg 造三段彩条（hue 旋转区分内容，画面比对要能区分来源），真 `assets` 行（真 SHA-256、真文件大小），然后按用户实际顺序调用服务层：

```
方案 → createEditPlanFromVariant → CEP validated
     → preflightDelivery(targets: mp4) → 4 项 check
     → startDelivery + runDeliveryTickOnce(默认端口) → 真渲染
     → QA checks（画面来源 3/3 核过、时长 2253ms 容差内）
     → timings / aggregateDelivery
```

每个环节 `report(stage, ok, detail)` 一行，`FAIL` 前缀让人一眼扫到。输出样本：

```
PASS | 环境 | node v24.21.0 / ffmpeg 9.0.1-essentials
PASS | 素材 | 3 段彩条 × 2s（hue 旋转区分内容）
PASS | 数据 | 项目/批次/方案/3 片段/3 素材（duration 窗口 1-30s）
PASS | CEP 派生 | plan plan_z8mbhxem... v1 / validated / 期望时长 2200ms / warnings 0
PASS | 预检 (mp4) | plan_state:pass sources_present:pass mp4_output_writable:pass disk_space:pass
PASS | 交付 (mp4) | status=succeeded attempt=1
PASS | QA: 画面来源 | 核了 3/3 段：成片画面都能对回声明素材（最大通道差 0.7）
PASS | QA: 时长 | MP4 时长 2253ms（容差 162ms）
PASS | 耗时 | port 633ms / qa 1ms
PASS | 聚合 | overall=succeeded
```

**剪映一侧刻意不在主路径里**：本机 0 个 5.9.x 种子（R11），任何「剪映成功」都会是假端口编的。真实行为是「预检如实拦下」，那已经在 `tests/delivery-preflight.test.ts` 与场景集里钉住了。

**写这条脚本踩到的两个坑**（都不是脚本错，是主路径事实）：① `variant_segments` 引用 `assets`，但 `from-variant` 又要求 `assets.content_hash` 是真 64 位 hex——所以**必须先造文件、算真 SHA、再插行**，顺序不能反；② 主路径里 `assets.duration_ms` 填多少毫秒都行，但 CEP 的 `expectedDurationMs` 是片段区间算出来的（2200ms），与素材总时长无关。第一条如果跳过，`createEditPlanFromVariant` 会在「素材缺少 SHA-256 指纹」处正确拒绝——这本身证明该守卫活着。

**验收**：`npx vitest run tests/acceptance-run.test.ts` 1 例 PASS（908ms，含真渲染）；全量 123 文件 / 786 用例 PASS（2026-12-04 实测）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.32 `npm run acceptance`：把主路径验收从测试日志里独立出来（2026-12-04，第三十三轮）

**为什么**：主路径验收脚本（§25.31）的 10 行结论原本只活在 vitest 输出中间——前后是 786 个用例的噪音。验收时人要贴进报告的是那 10 行，不是翻一整段流水。

**做法**：`scripts/acceptance.mjs` 用 `execFileSync(npx.cmd, ["vitest","run","tests/acceptance-run.test.ts","--reporter=basic","--silent"], {shell:true})` 单文件运行，退出码透传。`package.json` 加 `"acceptance": "node scripts/acceptance.mjs"`。

**两个实现取舍（都写了注释）**：

1. **不做独立进程直跑服务层**。服务层经连接层依赖 Electron 的 `app.getPath("userData")`，该 mock 由测试文件自己完成；独立进程做不到，也不值得为「脱离 vitest」复刻一套环境。取舍是「干净输出 + 退出码」，不是「脱离测试运行器」。
2. **`--silent` 模式下测试的 stdout 会被 vitest 吞掉**：汇总同时写 stderr（`process.stderr.write(summary)`），stdout/stderr 双保险，无论哪个通道被劫持，10 行都在。

**Windows 坑（踩了三次才明白）**：`execFileSync("npx.cmd", args)` 不带 `shell:true` 会 `spawnSync npx.cmd EINVAL`——.cmd 批处理必须经 shell 解释。这是 Node 安全文档里 `.bat/.cmd` 直 exec 的已知限制，不是我们的脚本错。

**验收**：`npm run acceptance` exit 0，输出 10 行 PASS；`tsc -b --noEmit` 0 error；全量 123 文件 / 786 用例 PASS；`npm run build` PASS。剪映侧仍 BLOCKED（R11：本机 0 个 5.9.x 种子）。
### 25.33 验收报告接入主路径输出（2026-12-04，第三十四轮）`npm run acceptance` 的 10 行结论落盘为 `evidence/acceptance-run-2026-12-04.txt`（头部带运行时间 / HEAD / 退出码），验收报告新增 §1a 引用并摘录。AC-3 的 MP4 侧据此从 NOT RUN 改为 **PASS（机器侧）**——依据是可复跑的一条命令与落盘文件，不是叙述。AC-2 维持 BLOCKED（R11），不因报告改版而美化。

### 25.34 CEP 入口选择器：过滤与最近使用记忆（2026-12-04，第三十五轮）

**为什么**：「开一条新线（从方案生成）」的两个下拉是批次多起来之后唯一入口。几十个批次时翻下拉等于滚动找茬；每次进来都从第一个批次开始，等于让用户重走一遍上次的路径。

**做法**（`DualDeliveryPanel.tsx`）：

1. **过滤框按需出现**：批次或方案超过 8 个才显示对应输入框（`matchesQuery` 大小写不敏感子串；8 个以内不需要——避免为小列表添噪音）。
2. **最近使用记忆**：localStorage 键 `muxi.cep.entry.<projectId>` 存 `{batchId, variantId}`，按项目隔离。恢复顺序是 `current || 记忆 || 第一个`——记忆优先于列表顺序，但不覆盖用户本会话已做的选择。
3. **记忆失败不挡主流程**：localStorage 不可用（隐私模式）或 JSON 损坏都静默当没有记忆。

**测试**（`tests/cep-entry-selector.test.ts`，6 例）：匹配语义（空查询放行、大小写不敏感、不含即滤）、记忆读写（合法恢复、损坏/缺字段当 null 不抛错）、恢复优先级（记忆赢过列表第一个、无记忆时落到第一个）。过滤与记忆的语义抽成纯函数测试；组件形状由 tsc + build 保证。

**验收**：`tsc -b --noEmit` 0 error；全量 **124 文件 / 792 用例 PASS**（+6）；`npm run build` PASS。

### 25.35 项目交付队列：过滤在 SQL，解释在前端（2026-12-04，第三十六轮）

**为什么**：面板一直只显示「选中的那个计划」的两张卡片。20 个变体一起交付时，用户在界面上无法回答最基本的问题——**哪一条挂了**、**还有几条在跑**。`muxi:delivery:list` 早就存在，但没有任何界面用它。

**一个正确的实现细节**：过滤必须放进 SQL。若先取最近 50 条再由界面筛「进行中」，昨晚那批失败任务会把今天真正在跑的两条挤出窗口，用户看到「没有任务」——比看不到更糟。因此 `listDeliveryJobs` 增加了 `statuses[]` / `targets[]`，拼进 `WHERE`；`limit` 语义不变（仍是取多少条）。

**分层**：

- 主进程 `listDeliveryJobs`：只做查询与过滤，不认识中文；
- 渲染层 `src/renderer/src/lib/delivery-queue.ts`：`queueLine(job)` 把一行翻成 `{headline, detail, tone}`，`queueSummary(jobs)` 只计数；
- 面板：队列区列最近 40 条，点一行即选中对应计划（沿用已有的计划选择语义，不引入第二套导航）。

**三条不撒谎规则**（都进了断言）：①「能不能重试」只由后端 `retryable` + `attempt < maxAttempts` 决定；②进行中必须显示 `第 N/M 次尝试`，否则「卡住」与「第一次跑」长得一样；③没有 `timings` 就写「无耗时记录」，不显示 `0ms` 冒充很快。

**轮询**：只在队列里确有 `queued/running/verifying` 时 3s 刷新；全部终态即停，页面隐藏时跳过。

**验收**：`tests/delivery-queue-query.test.ts` 5 例（状态过滤、目标过滤、组合过滤、单计划视图不串计划、排序与截断语义未变）；`tests/delivery-queue-lines.test.ts` 9 例（成功/无耗时/失败可重试/次数用尽/不可重试/取消/进行中/排队/短号与摘要）。全量 **126 文件 / 806 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.36 批量重试：只碰 failed，跳过必须带原因（2026-12-04，第三十七轮）

**为什么**：队列能看出「哪条挂了」之后，5 条失败仍要逐张卡片点重试。批量操作的诱惑是一键全刷，但全刷会把**不可重试的错误**（`spec_invalid`、`disk_full`、`capcut_unsupported_library`）和**次数已用尽的**任务也重排一遍：前者注定再失败一次、后者把最后一个尝试额度浪费在同样的环境问题上。

**语义**（`retryFailedDeliveries`）：

- 只处理 `status='failed'`；**不碰 `cancelled`**——取消是用户的决定，批量操作没有资格推翻它；
- 每条的判定与单条 `retryDelivery` 完全一致：`attempt < max_attempts` 且 `error_code` 在 `RETRYABLE_CODES` 内；
- 通过的置 `queued` 并清空错误字段，记 `retry_scheduled {bulk:true, from:'failed', attempt}`；
- 不通过的进 `skipped` 并带 `reason`：`attempts_exhausted` 或 `not_retryable`；**不做静默跳过**——静默跳过会让用户以为全都重试了；
- 整体一个 `BEGIN IMMEDIATE` 事务：批量操作最怕「重排了一半」的中间态。

**界面**：队列头部在存在候选时出现「重试可重试的失败件（N）」，N 由 `retryableFailedJobs()` 在渲染层算，判定规则与后端逐字一致（多放行一条，用户点下去就收到 `attempts_exhausted`；少放行一条，那条任务永远没人处理）。返回后把 `describeRetryOutcome()` 的一句话写进提示：`已重新排队 2 条；跳过 1 条（次数已用尽）；跳过 2 条（错误重跑也不会变）`。

**验收**：`tests/delivery-queue-query.test.ts` 9 例（原 5 例 + 批量重试 4 例：重排/跳过原因/不碰取消与成功/单计划范围/事件标记 `bulk`）；`tests/delivery-queue-lines.test.ts` 12 例（原 9 例 + 候选判定一致性、空结果文案、跳过原因文案）；契约 channel 面 19 → **20**（`tests/delivery-ipc.test.ts` 同步）。全量 **126 文件 / 813 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.37 首次使用引导：指出下一步，而不是罗列全部能力（2026-12-04，第三十八轮）

**问题**：导出页的双交付面板跑起来之后，新用户看到的是三个下拉框、一张计划表、两条交付卡、队列和十几个按钮。控件本身的顺序（生成 → 校验 → 预检 → 交付）不等于**用户该做的顺序**：没有 CEP 时「预检」是灰的，校验没通过时「开始交付」会失败，而这些都只在点击之后才暴露。

**做法**：`onboardingSteps({ planCount, selectedPlanId, planStatus, overall })` 返回三步（`plan` / `validate` / `deliver`），每步带 `label`、`detail`、`done`、`current`；面板顶部的圆角 chip 条只把 `current` 那一步的 `detail` 展开成一句话，`onboardingComplete()` 为真时整条消失。

**四条判定规则**（都有对应用例）：

1. `plan` 完成 = 有计划**且**已选中——只看到表里有行、没选中，仍然不知道该点什么；
2. `validate` 完成 = 选中计划状态为 `validated` 或 `locked`（锁定只锁内容，不代表性不可交付）；
3. `planStatus === 'rejected'` 时 `detail` 明确写「校验未通过：按提示回去改片段，或重新生成」，而不是含糊的「去校验」；
4. `deliver` 完成 = `overall` 存在且不是 `not_started`——**失败也算走完**。失败之后用户需要的是错误码与重试，不是重新被教一遍怎么开始。

**取舍**：引导条不常驻。它只服务第一次走通，走通后消失；常驻的引导条会变成和被引导内容抢注意力的噪音，而真正的常驻信息（队列、状态 chip、证据 chip）已经在各自位置。

**验收**：`tests/cep-onboarding.test.ts` 6 例（初始指向生成、有表未选、选中已校验、被拒文案、失败也算走完、locked 与 validated 等价）。全量 **127 文件 / 819 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**附：并行负载下的已知抖动**：本轮首次全量跑有 3 个 workflow 用例超时（`workflow stage invalidation` 6490ms、`workflow artifact garbage collection` 的「never deletes during a preview」19218ms 与「deletes only the confirmed candidate set」7383ms），紧接着原样重跑 **127/819 全 PASS**。这是从基线起就存在的“并行 + 真实 fs/sqlite 的重用例超过默认超时”问题，不是本轮改动引入；处理方式仍是串行复跑确认（`--no-file-parallelism`），而不是放宽阈值。

### 25.38 计划表的筛选口径与键盘可达性（2026-12-04，第三十九轮）

**问题一：20 个变体时找不到「卡住的几条」。** 计划表原来只按创建时间倒序全量列出，想找出被拒或还是草稿的版本只能逐行看状态列。

**筛选口径按「能不能对它做事」分**，不按时间/版本：

| 筛选 | 成员 | 用户拿它做什么 |
| --- | --- | --- |
| 全部 | 所有状态 | 兜底与对账 |
| 可交付 | `validated` / `locked` | 直接预检并开始交付 |
| 待处理 | `draft` / `rejected` | 回编排改片段，或重新生成 |
| 已锁定 | `locked` | 确认哪些版本已定稿 |
| 已被取代 | `superseded` | 只作历史对照 |

`planFilterCounts()` 给出各分组计数并直接显示在筛选条上，**分组之和不必等于全部**（`locked` 同时属于「可交付」与「已锁定」）；未知状态只出现在「全部」里，不被任何分组静默吞掉。选中计划被筛掉时筛选条旁给一句「当前选中的计划不在此筛选结果里（交付卡仍显示它）」——计划的选中态与可见性是两件事，不能因为看不见就丢失。

**问题二：表格行只能用鼠标选。** `<tr onClick>` 可点但不可聚焦，键盘用户按 Tab 只会落到行内「重生成」按钮上，永远选不中这一行。

**做法**：行 `tabIndex={0}`、`aria-selected`、`onFocus` 即选中；`onKeyDown` 走纯函数 `nextRowIndex(current, count, key)`——`ArrowDown/ArrowUp/Home/End` 返回目标下标，**到边界返回 `null` 且不 `preventDefault`**，让浏览器保留默认滚动行为（把边界当成「什么都不做」比强行吞掉按键更不意外）。`Enter` 与空格是激活键（`isActivationKey`）。

**验收**：`tests/plan-table-ux.test.ts` 10 例（分组成员、lock/superseded 语义、计数、未知状态、被筛掉时的提示、筛选条自带说明、边界不移动、Home/End、空表与越界、激活键）。全量 **128 文件 / 829 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.39 失败项的证据要能被看见、能被粘走（2026-12-04，第四十轮）

**问题**：卡片上原来只列前 3 条 fail 的 `id：message`。真正能定位问题的 `checks[].evidence`（`expectedMs=2200 actualMs=2253 toleranceMs=162` 这种）在界面上完全不可见，用户报问题时只能截图或者自己拼一段话。

**做法**：

1. `evidenceText()` 把 `evidence` 摊平成稳定文本：对象 → `k=v` 空格分隔、数组 → 逗号、嵌套递归、空值与空对象 → `null`（不写 `undefined`）；
2. 默认只显示前 2 条（长错误不应把卡片撑开），`全部 N 项与证据` 展开后逐条附「证据：…」；只在「失败项 > 2 或有任一证据」时才出现展开按钮——两条错误且没证据时展开毫无收益；
3. `复制检查报告` 调用 `buildCheckReport(job)` 生成纯文本：固定标题行、目标、任务、计划、`spec` 前 16 位、状态与第 N/M 次尝试、错误码 + `[可重试]/[不可重试]` + 消息、耗时、通过/警告/失败计数、失败的 `id [level] message` 与证据、最后阶段与百分比；
4. `copyText()` 对 `navigator.clipboard` 缺失或抛错返回 `false`，按钮改成「复制失败（可展开手动选）」——**不假装复制成功**（file:// 页面下 clipboard 不一定可用，这是真实约束）。

**为什么报告不带 events**：事件时间线在 `诊断包`（`delivery-diagnostics.ts`）里，那是一份 JSON 文件；检查报告是**粘进对话**用的一小段文本，两者用途不同，不互相膨胀。

**验收**：`tests/delivery-report.test.ts` 10 例（摊平规则、只挑 fail、未知状态不计入、标题行、关键字段、sha 截断、无失败项、clipboard 缺失/抛错兜底）。全量 **129 文件 / 839 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.40 每个错误码都要有一到三步能被做出来的动作（2026-12-04，第四十一轮）

**问题**：卡片上原来只有一行 hint（「这个错误是什么」）。可用户真正卡住的是「现在点哪儿」。验收清单里那张「错误码 → 第一动作」表在文档里，界面没有，等于每次出事都要去翻文件。

**分工**：`delivery-copy.ts` 给**发生了什么**（一行 hint，卡片上）；`delivery-troubleshooting.ts` 给**接下来怎么做**（1–4 步，展开看）。同一个错误码驱动两者，但一行塞不下动作，动作也不该占满卡片。

**写作标准（已用测试固化）**：

1. 每步都必须能在界面上点得到，或能在文件管理器里做得到；
2. 不写「联系支持」「查看日志」「重启试试看」这类用户无法执行的兜底句——测试直接禁掉这四个短语；
3. 可重试的错误码，清单里必须出现「重试」（否则用户不知道还能再试）；
4. 每份清单 1–4 步，每步长度 > 8，避免退化成标签；
5. `Record<DeliveryErrorCode, TroubleshootingEntry>` 类型锁：**新增错误码而没写清单，`tsc` 直接报错**（本轮就是这样发现漏了 `draft_name_invalid`）。

**本轮测试逼出的一处真实不一致**：`capcut_lint_failed` 在 `RETRYABLE_CODES` 里（可重试），但它的清单只说「看 lint 输出 → 若合法则属映射缺陷」，从头到尾没提可以重试。已补成三步：看 lint → 修完后重试（可重试、次数累计）→ 合法却仍失败才是映射缺陷。**同一件事的两个说法不一致，就是产品在骗人。**

**验收**：`tests/delivery-troubleshooting.test.ts` 8 例（覆盖率、数量一致、未知码 null、非占位句、禁用兜底短语、可重试码含「重试」、草稿库那条同时说清移走加密工程与 5.9 模板、预检两条指向预检与确认）。全量 **130 文件 / 847 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.41 预检结果：问题永远展开，通过项默认收起（2026-12-04，第四十二轮）

**问题**：预检跑完有 4–6 条结论，面板原来把它们全部平铺。通过项和失败项一样重，真正要读的两条（草稿库被拒、磁盘只够 1.2 倍）被四行「通过」压住。反过来若全收进折叠，失败就被藏起来了。

**规则**（`preflight-view.ts`，全部为纯函数）：

| 函数 | 作用 | 关键取舍 |
| --- | --- | --- |
| `preflightCounts` | `{pass,warn,fail,total}` | 三类之和恒等于 `total`，不出现「6 项里 7 个结论」 |
| `preflightVerdict(checks, ready)` | 一句结论 | **不在界面重算 `ready`**：`ready` 由服务层判定，界面若自己算会和服务层各说一套 |
| `preflightProblems` | 折叠时只留 `warn`/`fail` | 通过项是噪音；问题项永不折叠 |
| `preflightExpandLabel` | 展开按钮文案；`pass===0` 返回 `null` | 没有通过项时不需要展开，问题已全在屏幕上 |
| `preflightBlocksStart` | 只有 `fail` 挡住开始 | `warn` 交给用户确认，不代替他决定 |

**结论文案的四档**（空集 / 有失败 / 无失败但 `ready=false` / 有提醒 / 全通过）：空集明说「预检没有返回任何检查项」，不冒充「全部通过」——零检查不是通过，是没证据。

**展开态的生命周期**：重新选计划或重跑预检时 `showAllChecks` 复位为 `false`，避免上一份结果的展开态带到下一份。

**验收**：`tests/preflight-view.test.ts` 11 例（四档结论、空集、计数一致、折叠只留问题、全通过时列表为空、无通过项不给按钮、按钮文案与展开态、only-fail 挡开始、三种状态中文标签）。全量 **131 文件 / 858 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.42 版本差异：从一句摘要到可读的逐段行（2026-12-04，第四十三轮）

**问题**：`compareEditPlans` 早已存在，面板也接了「对比上一版」，但结果只渲染成一行 `v2 → v3：改 2 段；时长 +6.0s`。用户知道「改了两段」，不知道**哪两段、改成什么**，于是只能回编排里逐段肉眼比对。

**做法**：新增 `plan-diff-view.ts` 把 DTO 翻成行模型：

| 行类型 | 内容 |
| --- | --- |
| 新增 / 删除 | `a3 · 12.0s–18.0s · 主体 · 原声`（素材 · 区间 · 角色 · 音轨，角色与音轨有中文就翻） |
| 修改 | `改了 出点、音轨`；字段名为空时退化成 `第 N 段内容变化`，不留空串 |

**三条不许撒谎的规则**：

1. **未知字段名原样透出**（`somethingNew` 就是 `somethingNew`）。后端将来加字段时，界面显示英文也比显示空白或猜错强；
2. **两版完全一致必须明说**「两版内容完全一致（段表、样式、交付参数都没变）」——否则用户会以为对比按钮没生效；
3. **只有样式/交付参数不同**时给「段表没有加减改，只有样式或交付参数不同」，并保留 `画布/样式不同`、`交付参数不同` 两个 chip。

**结构性提示与逐段行分开**：`段顺序变了（重组而不是内容改动）`、`N 段未变` 走 `diffStructuralNotes`，不塞进行列表——重排没有「哪一段」可言，混进去会让人以为某一段被改了。

**验收**：`tests/plan-diff-view.test.ts` 12 例（段引用文案、未知角色/音轨透出、已知/未知字段翻译、行排序与类型、空字段退化、段表未变无行、三种标签、结构性提示、时长三种情形、两种空态、有行时不显示空态）。全量 **132 文件 / 870 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.43 版本链上任意两版对比（2026-12-04，第四十四轮）

**问题**：`compareEditPlans` 接受任意两个同项目版本，界面却只接了「上一版」。想核对 `v1 → v5` 到底改了什么，只能一版一版点四次，还得自己把四次差异在脑子里串起来。

**做法**：版本链条上放一个「对比基线」下拉（`compareOptions` 排除当前版本，标签带状态：`v1 · 已取代`、`v2 · 被拒`、`v4 · 链头`），旁边常驻方向说明 `v2 → v5（较早 → 较新）`。默认基线由 `defaultBaselineId` 给出，规则写明：

| 当前版本在链中的位置 | 默认基线 |
| --- | --- |
| 中间或链头 | 比它小的最大版本（即**上一版**） |
| 链上最早的一版 | 最近的后续版本（没有更早的，取最近邻） |
| 不在链里（数据不一致） | 链头（链上的最新状态） |

**不可比较时要说原因**：`compareValidation` 区分「先选一个对比基线」「先选一个计划」「同一版本无法对比」三种，直接进错误行，不静默失败。

**方向为什么必须写**：差异的阅读方向是「基线 → 当前」。`+2 段` 与 `−2 段` 的区别全在这个方向上；把基线选成较新版本时如果不提示，用户会把整份差异读反。

**一处旧文案修正**：头部按钮原为「对比上一版」，现在按用户选的基线走，改名「对比基线」，title 说明默认是上一版——按钮的名字不能比它的行为更窄。

**验收**：`tests/plan-chain-compare.test.ts` 10 例（排除当前、状态标签、链头标签、无可选项、默认上一版、最早版本取最近后续、当前不在链里取链头、空链 null、三种不可比原因、方向文案含空值与相同版本）。全量 **133 文件 / 880 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.44 预检快照必须对得上版本与目标（2026-12-04，第四十五轮）

**漏洞**：`preflightDelivery({ targets: ['mp4'] })` 只查 MP4 相关项（`drafts_dir` / `capcut_cli` 根本不在 checks 里），而 `startDelivery({ targets: ['mp4','jianying'] })` 的闸门只看 `checks` 里有没有 fail。于是**只查过 MP4 的快照可以放行剪映交付**，一致性检查里最该被拦的那类问题被预检自己绕过了。同理，拿着旧版本的快照也能放行新版本的任务。

**修法（服务层，不是界面层）**：`PreflightResult` 增 `targets: DeliveryTarget[]` 与 `specSha256`；`assertPreflightGate(preflight, acknowledged, targets, plan)` 先做内容层核对：

| 情况 | 结果 |
| --- | --- |
| `preflight.specSha256` 与当前计划不同 | `preflight_stale`，`details` 带 `snapshotSha` / `currentSha` |
| 请求的 target 不在 `preflight.targets` 里 | `preflight_stale`，`details.missing` 点名缺哪个 |
| 都匹配 | 再走原来的 fail / warn 判定 |

新错误码 `preflight_stale`（不可重试）：重试不会让旧结论变新，正确动作是**重跑预检**。文案与排查清单由 `Record<DeliveryErrorCode, …>` 类型锁强制补齐——本轮 `tsc` 一次就同时点出了 `delivery-copy.ts` 与 `delivery-troubleshooting.ts` 两处缺口。

**界面的时效提示（只提示、不阻止）**：`preflightAgeLabel` 常显「结论来自 3 分钟前」，`preflightStaleNote` 在超过 `PREFLIGHT_STALE_MINUTES = 10` 分钟时给一句「磁盘、草稿库与 CLI 都可能已变，建议重跑预检再开始」。**不自动清空快照**：用户去接了杯水回来，不该发现按钮又变成不可点；内容层的真实过期由主进程闸门拦，时间层面的陈旧只提醒。

**验收**：`tests/delivery-preflight-gate.test.ts` 增至 8 例（指纹不一致拒绝且不建任务、目标未覆盖拒绝并点名、匹配时正常创建）；`tests/preflight-view.test.ts` 增至 16 例（分钟数、「刚才」、9/10 分钟边界、不可解析时间戳不给假结论、时钟倒流不出现负数、阈值可覆盖）。全量 **133 文件 / 888 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.45 参数组合的不变量测试（2026-12-04，第四十六轮）

**为什么不再加界面**：上一轮那个漏洞（只查过 MP4 的快照放行剪映）单看每一条路径的代码都读不出问题，它只在两条路径的**参数搭配**里成立。这类风险靠继续写单路径用例抓不到，只能换测法。

**做法**：`tests/delivery-invariants.test.ts` 用固定种子的线性同余生成 60 组组合——计划状态（validated / locked / draft / rejected）× 目标集（仅 MP4 / 仅剪映 / 两者）× 预检快照（无 / 匹配 / 带 warn / 带 fail / 指纹过期 / 目标未覆盖）× 是否确认提醒，每一组都对下列不变量做断言：

| 不变量 | 断言 |
| --- | --- |
| 失败必须是已定义的业务错误 | 抛出的都是 `DeliveryError`，且 `code ∈ DELIVERY_ERROR_CODES` |
| 行状态合法 | 只出现 `queued/running/verifying/succeeded/failed/cancelled` |
| 尝试次数不越界 | `attempt <= max_attempts` |
| 子行与目标不串 | mp4 行没有 `draft_export_id`，剪映行没有 `render_job_id` |
| 成功时行数与目标一致 | 每个请求目标恰好一行，无计划外目标，`delivery_key` 互不相同 |
| 拒绝时不落半成品 | 抛错后该计划下 **0 行** |
| 聚合与行状态一致 | 无行 → `not_started`；有行 → 不能是 `not_started` |
| 拒绝来自真实守卫 | 组合里必须出现 `invalid_state` 与至少一个 `preflight_*`，防止退化成统一兜底码 |

外加一条确定性用例：同一计划同一目标连调两次 `startDelivery`，行 id 集合与行数都不变（幂等）。

**本次没有抓到新 bug**——这一点也要如实写：它是回归网，不是战绩。上一轮的漏洞已由 `delivery-preflight-gate.test.ts` 的定向用例锁住，本轮的价值在于把「未来某个新参数组合」也纳入同一张网。

**验收**：全量 **134 文件 / 890 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。种子固定，失败可复现，不会成为偶发红灯。

### 25.46 任务卡的按钮矩阵现在有断言（2026-12-04，第四十七轮）

**问题**：面板 1300 行里 `JobCard` 一个人占 200 行，「哪个按钮在哪个状态下出现」这条规则此前只有人工点过。它的 lib 层（错误文案、证据 chip、检查报告）都有用例，唯独组合后的 JSX 没有——而 JSX 恰是最容易在改文案时被顺手改坏的地方。

**做法（两层）**：

1. **拆分**：`JobCard` 独立成 `src/renderer/src/components/DeliveryJobCard.tsx`（217 行），面板回落到 1111 行；状态词表与阈值抽到 `src/renderer/src/lib/delivery-labels.ts`（`PLAN_STATUS`、`JOB_STATUS`、`TARGET_LABEL`、`ACTIVE`、`formatDuration`）。抽词表时**刻意保持原文案**（`校验失败`、`排队中` 的 warning 色、`M:SS` 格式），重构不夹带改文案。
2. **服务端渲染断言**：`renderToStaticMarkup`（`react-dom/server`，不引入 jsdom / testing-library 这类新依赖）渲染 10 种状态，断言按钮的存在与缺席，且**只认按钮标签**（`重试</button>`）而不是整段 HTML 里出现「重试」——错误提示文案里本来就有「清理磁盘后再重试」，用整串匹配会把真实按钮和无害文案混为一谈。

**被断言钉住的矩阵**：

| 状态 | 重试 | 取消 | 诊断包 | 重新生成 | 打开成片/草稿 | 排查清单 |
| --- | --- | --- | --- | --- | --- | --- |
| 无任务 | — | — | — | — | — | — |
| 排队中 | — | ✅ | — | — | — | — |
| 执行中 | — | ✅ | — | — | — | — |
| 失败（可重试且未用尽） | ✅ | — | ✅ | — | — | ✅ |
| 失败（次数用尽 / 不可重试） | — | — | ✅ | — | — | ✅ |
| 已成功 | — | — | — | ✅ | ✅ | — |
| 已取消 | — | — | ✅ | ✅ | — | — |

**测试纠正了我一处判断**：我原以为「排队中不该有取消」，实际卡片允许撤回排队任务——这是对的（尚未开始，撤回有意义），重试才只对失败有意义。断言改成跟随行为，并在用例名里写清理由。

**验收**：`tests/delivery-job-card.render.test.ts` 10 例；全量 **135 文件 / 900 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.47 队列的三条展示规则，现在有断言（2026-12-04，第四十八轮）

**为什么是队列**：它是唯一同时回答「哪条、哪一侧、什么状态、试了几次、为什么停」的地方，也是最近改得最密的一块（第 36 轮加过滤、第 37 轮加一键重试）。改得密而没断言，等于把风险留给下次。

**拆分**：`DeliveryQueue.tsx`（77 行）接管整块，空列表时 `return null`——面板不再需要 `{queueJobs.length > 0 && …}` 这层判断，少一处可能写反的条件。面板随之 1111 → 1064 行。顺手删掉面板里已无引用的 `retryableFailedJobs`/`queueSummary`/`queueLine` 导入与 `retryableCount`（`noUnusedLocals` 未开，编译器不会提醒，只有读代码才会发现）。

**被断言的展示规则**：

1. **可重试数量由后端判定**：`attempt=3`（次数用尽）与 `retryable:false`（不可重试）都不出现「重试可重试的失败件」按钮；只有「failed + retryable + 未用尽」才出现并带条数。按钮消失比按钮点了没反应更好；
2. **进行中必须写第几次尝试**：失败行 headline 是 `MP4 失败（第 1/3 次）`，detail 是该错误码的具体处置（`ffmpeg_exit：第 2 段渲染失败——可以重试`）；「卡住」和「第一次跑」不能长得一样；
3. **没进度就不编造**：排队行只说「排队中」，断言其 HTML 里不含 `%`；
4. 空列表整块不渲染，避免面板底部留一个空框。

**测试纠正我的两处记忆偏差**：计划短号取的是 id **末八位**（`…8nj3yh`）而不是前八位；失败行的「第几次」在 headline，detail 是处置结论。断言按实现改，实现未动——这两条都是既有行为，不是新设计。

**验收**：`tests/delivery-queue.render.test.ts` 8 例；全量 **136 文件 / 908 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.48 面板的最后两块渲染也有了断言（2026-12-04，第四十九轮）

**拆分**：`DeliveryPreflightPanel.tsx`（预检）与 `PlanDiffPanel.tsx`（版本差异）各自持有自己的展开状态，面板 1064 → **947 行**；`describeDiff` 从面板搬到 `plan-diff-view.ts` 改名 `diffSummary`——它是那段文字的唯一来源，应该和 `diffRows` 放在一起被测试。面板只剩「拉数据 + 布局」。

**两个默认视图的取舍，现在都有断言**：

| 面板 | 默认显示 | 收起的是什么 | 为什么 |
| --- | --- | --- | --- |
| 预检 | 结论行 + 失败/提醒项 | 通过项 | 6 项里 4 项绿色时，要处理的那一行会被绿色淹掉 |
| 差异 | 结论行（加减改 + 时长）+ 结构性说明 | 逐段明细 | 20 段的版本一展开就把下面的交付卡挤出屏幕 |

**顺带发现的既有行为**：`preflightAgeMinutes` 用 `Math.round` 取整，30 秒前会显示「1 分钟前」而不是「刚才」。这不是 bug（不误导任何人），所以只把测试对准 5 秒前，并在用例注释里写明这一取整——把「已知的取整行为」写下来，比让它下次被当成 bug 改掉要好。

**验收**：`tests/delivery-panels.render.test.ts` 11 例（默认只放问题、结论按 fail 变色、只有提醒时的措辞、刚跑过/过期的时效、零检查不冒充通过；差异的结论常显、明细默认收起、未变段数单列、完全一致的说明、样式/交付参数 chip）。全量 **137 文件 / 919 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**教训**：用行首缩进 `      )}` 定位 JSX 块尾才可靠；我第一次用 `startWith` 匹配 `)}` 把块切坏，`tsc` 立刻报 `Expected corresponding JSX closing tag`，`git checkout --` 回到 HEAD 再按精确缩进重做。

### 25.49 测试抄了一份实现，等于没测（2026-12-04，第五十轮）

**发现**：`tests/cep-entry-selector.test.ts` 开头写着「面板里的过滤与记忆逻辑抽成了纯函数才能测」，然后**在测试文件里把 `matchesQuery` 和记忆解析重新写了一遍**再断言。产品代码里那份当时还留在面板内部（`DualDeliveryPanel.tsx` 里的局部函数与内联 `localStorage` 代码）。两份实现，一份测另一份：产品改坏了测试照样绿。

**修法**：真正抽出 `src/renderer/src/lib/cep-entry.ts`，面板改为导入，测试改为导入——同一份代码。顺手补了此前不存在的默认选择规则：

| 函数 | 规则 |
| --- | --- |
| `parseEntryMemory(raw)` | 损坏 JSON / 缺字段 / 字段类型不对 / 空串 / `null` 一律当作**没有记忆** |
| `pickBatchId(current, stored, batches)` | 当前值仍存在 > 记忆（且该批次仍存在）> 第一个 > 空串 |
| `pickVariantId(current, stored, batchId, variants)` | 当前值仍存在 > 记忆（**且属于当前批次**）> 第一个 > 空串 |

**两条此前只靠「碰巧没出事」的规则，现在写死了**：

1. 记忆里的批次被删掉后，**不能**把那个不存在的 id 当作选中值——否则下拉框显示空白、提交时是空串，用户以为选上了；
2. 记忆里的方案属于另一个批次时**不采用**——否则切批次会把上一个批次的方案静默带过来。

**验收**：`tests/cep-entry-selector.test.ts` 12 例（全部导入产品实现）；全量 **137 文件 / 925 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**附：并行负载下的超时仍在**：本轮首次全量跑有 4 个 workflow 用例超时（14033 / 9154 / 6254 / 12565ms），原样重跑 137/925 全 PASS。与第 38 轮记录的是同一问题（并行 + 真实 fs/sqlite 的重用例超过默认超时），处理方式仍是串行复跑确认，不放宽阈值。

### 25.50 把「不许再抄一份」变成会变红的用例（2026-12-04，第五十一轮）

**上一轮的教训没有被固化成机制**：`tests/cep-entry-selector.test.ts` 抄实现了 `matchesQuery`，产品改坏它也不会红。改完那一个文件之后，同类风险仍然存在——只是这次靠我读到了。

**做法**：`tests/implementation-uniqueness.test.ts` 扫描 `src/renderer/src/lib` 的全部导出函数名，再扫 `components/`、`pages/`、`hooks/`、`tests/`，凡在某个文件里出现同名 `function` 定义且该文件**没有 import 它**，即判为「重复实现」并指出路径。

**为什么限定 renderer/lib 与这三类目录**：这条规则的成本在误报。主进程的服务名会出现在渲染层的 IPC 包装函数里（例如 `exportDiagnostics` 既是 `src/main/services/diagnostics-service.ts` 的导出，也是面板里调用 IPC 的同名包装），把它们算进来只会训练人忽略这条用例。范围收窄之后，当前仓库**零命中**，所以它是一条干净的守卫，不需要维护例外名单。

**做了注入式反证**（不然没人知道这条用例会不会红）：临时新建 `src/renderer/src/components/ZzDupProbe.ts`，内容是 `function matchesQuery(...)` 的复制品 → 用例失败并指名 `src/renderer/src/components/ZzDupProbe.ts 重复定义 matchesQuery`；删除该文件后立即恢复绿。

**同时防止「扫描失效而恒绿」**：用例先断言 `libExports.size > 30`。如果哪天目录改名或正则失配，扫描结果为空集时用例会先在这一步失败，而不是安静地「零命中通过」。

**验收**：全量 **138 文件 / 926 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.51 三处同名不同源：preload 少一个方法，只有点下去才知道（2026-12-04，第五十二轮）

**发现过程**：`tests/ipc-contract-consistency.test.ts` 比对三份文本的方法名集合，报出 `delivery.preflight` 在 `global.d.ts` 里有、在 `src/preload/index.ts` 的 `delivery` 命名空间里没有。

**根因**：`preflight` 在 preload 里被写进了**上一行的 `scan` 命名空间**——两行放在一起、缩进一致，`invokeDelivery("muxi:delivery:preflight")` 的字符串又是对的，所以读代码时看不出异常。结果：

- `window.muxi.scan.preflight` 存在，但 `scan` 是新加的、没人调用；
- `window.muxi.delivery.preflight` **undefined**，而面板第 483 行正是 `window.muxi.delivery.preflight(...)`；
- 用户点「预检」→ `TypeError: window.muxi.delivery.preflight is not a function`。

**为什么 `tsc` 抓不到**：preload 的实现侧没有类型标注（`invokeDelivery` 返回 `Promise<…>`），`global.d.ts` 是手写的 `window.muxi` 声明，两者之间没有强制关系。缺一个方法属于「实现少一个成员」，而 TypeScript 只检查声明侧。

**修法**：把 `preflight` 从 `scan` 移到 `delivery`，`scan` 只剩扫描相关方法。

**新增守卫**（`tests/ipc-contract-consistency.test.ts`，4 例）：

1. 主进程注册的每个 `muxi:editPlans:*` / `muxi:delivery:*` channel 都在 preload 里暴露（宿主内部的 `muxi:delivery:executeNext` 白名单）；
2. preload 暴露的每个 channel 都在主进程注册过——否则就是「点了必然 `No handler registered`」；
3. 两个命名空间的方法名在 preload 与 `global.d.ts` 里**完全一致**（本轮靠这条抓到 bug）；
4. channel 命名符合 `muxi:<namespace>:<action>`。

**解析方式**：用花括号配平截取 `namespace: { … }` 块，再按 `name: (…)` 取方法名——不写死缩进（preload 4 空格、`global.d.ts` 8 空格），也不用整文件正则（会被嵌套对象带偏）。第一版就是靠写死 `^\s{8}` 得到空集，才反过来暴露缩进差异。

**验收**：全量 **139 文件 / 930 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.52 入参：一份契约 + 一个会红的类型闸门（2026-12-04，第五十三轮）

**问题（第 52 轮的同一个根因，换了一侧）**：出参已经收口到 `delivery-ipc.ts`，但**入参**仍在三处各写一遍——preload 的内联类型、`global.d.ts` 的内联类型、主进程的 zod schema。而 zod 的 `z.object` 默认**静默丢弃未知字段**，所以「界面上传了 `acknowledgeWarnings`、schema 里没有」不会报错，只会表现为功能不生效。

**做法**：

1. 新增 `src/preload/ipc-contracts.ts`，声明 20 个入参接口（`EditPlanCreateInput`、`DeliveryStartInput`、`ReviseSegmentInputDto` 等），**零 import**——目标是/状态联合类型在这里重述一份；
2. preload 与 `global.d.ts` 的方法签名改用这些接口；
3. 主进程 `register-delivery-ipc.ts` 末尾加编译期闸门：

```ts
type LockInput<DTO, S> = Exclude<keyof DTO, keyof S> extends never ? (DTO extends S ? true : never) : never;
const _ipcInputLocks = { start: true as LockInput<DeliveryStartInput, z.input<typeof deliveryStartSchema>>, … };
```

**为什么不用 `{} as DTO` 赋值**：类型断言不触发多余属性检查——第一版就是这么写的，临时给 `DeliveryStartInput` 加 `tmpProbeField?: string` 后 `tsc` 依然通过。改成「先比键集合（`Exclude<keyof DTO, keyof S>`），再比字段类型」，同样的注入立刻报 `TS2322: Type 'true' is not assignable to type 'never'`。**这道闸门是反证过的，不是写完就算。**

**为什么文件在 `src/preload` 而不是 `src/shared`**：preload 的 `tsconfig.preload.json` 里 `rootDir: "src/preload"`，引用目录外文件直接 `TS6059`；而这份契约恰恰要被 preload 引用。放在 shared 时 build 先在 preload 编译这一步失败，移到 `src/preload` 后三处（preload / global.d.ts / main）都能引用，且不改变任何产物路径。

**顺手排掉一个会掩盖问题的隐患**：`src/shared/schemas/delivery-ipc.js` 与 `…-input.js` 两个**编译产物残留在源码目录**，Vite 解析 import 时优先命中 `.js`，于是 `npm run build` 报「DELIVERY_ERROR_CODES is not exported」——明明是 `.ts` 里有的东西。删掉后再 build 通过。以后 `tsc` 若误带 emit，会以「Vite 找不到导出」这种刺眼方式暴露，而不是静默用旧产物。

**新增运行时用例**（`tests/delivery-ipc.test.ts` 追加 4 例，走真实注册的 handler）：枚举写错 → `invalid_input` 且 `details` 指向 `mode`；`targets: ["dvd"]` → 指向 `targets`；缺 `variantId` → 指向该字段；`statuses: ["paused"]` 被拒。**注意**：`delivery:start` 的 handler 是 async（预检要 await），直接读 `.ok` 会得到 `undefined`——用例里必须 `await`。

**验收**：全量 **139 文件 / 934 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.53 守卫也要被守卫（2026-12-04，第五十四轮）

**上一轮的锁有个空档**：`_ipcInputLocks` 里的 19 行 `LockInput<…>` 是编译期断言，但**删掉任意一行，`tsc` 依旧通过**——断言消失时没有任何东西会反对。等于「上了一把锁，但锁是挂在门框上的装饰」。

**做法**：`tests/ipc-input-lock.test.ts` 从 `register-delivery-ipc.ts` 文本里取两个集合——`parseInput(schema, …)` 实际用到的 schema，与 `LockInput<DTO, SchemaInputOf<typeof schema>>` 声明过锁的 schema——要求两者**完全相等**；另加一条「锁不许指向不存在的 schema」（改名漏改会红）。

**注入式反证**：手动删掉 `chain: LockInput<EditPlanRefInput, SchemaInputOf<typeof chainSchema>>;` 这一行 → 用例失败并指出 `chainSchema` 缺失；恢复后立即绿。**确认过它会红才留下。**

**这条用例覆盖不到什么（如实写明）**：它的粒度是 **schema**，不是 channel。`jobIdSchema` 同时服务 `get`/`cancel`/`retry`/`diagnose`/`exportDiagnostics`；若某天只剩其中一条 channel 带锁，集合比较仍然相等。要做到逐 channel，得解析 handler 块与锁表的键名对应关系——那需要给每个 handler 显式声明它用的锁键，属另一轮的设计改动，不在本轮硬凑。

**第一版的两次假失败也记一笔**：①锁里用的是 `SchemaInputOf<typeof schema>` 别名，正则按 `z.input<typeof …>` 匹配得到空集；②`reviseSegmentSchema`、`deliveryStatusSchema` 是别的 schema 的**子结构**，从不进入 `parseInput`，把它们算作「孤儿 schema」只会长期挂一个假失败。两处都按「实现的事实」修正断言，而不是为了让用例绿去改实现。

**验收**：全量 **140 文件 / 937 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.54 schema 级比较放过了谁：`editPlans:lock` 一直没有入参锁（2026-12-04，第五十五轮）

**上一轮我自己写下的限制成真了**：`tests/ipc-input-lock.test.ts` 比的是「schema 集合」，而 `muxi:editPlans:lock` 与 `muxi:editPlans:validate` 共用 `editPlanIdSchema`。于是 lock 这一侧即使**完全没有锁条目**，集合比较依然相等——用例绿，保护却不存在。

**做法**：在 `register-delivery-ipc.ts` 增加显式映射 `DELIVERY_CHANNEL_LOCK_KEYS: Record<string, keyof typeof _ipcInputLocks | null>`，22 个 channel 逐条写明用哪把锁（`editPlans:lock` 补上 `lock` 这一条，锁到 `editPlanIdSchema`）；`null` 只给宿主内部、无入参的 `muxi:delivery:executeNext`。键名由 `keyof typeof _ipcInputLocks` 约束——写错一个字，`tsc` 直接报。

**用例从 3 例扩到 5 例**：

1. 被 handler 解析的 schema 集合 == 声明了锁的 schema 集合；
2. 锁不指向不存在的 schema；
3. 锁表不是占位（条目数 ≥ 覆盖的 schema 数）；
4. **注册的 channel 集合 == 映射表键集合**（本轮新增，粒度落到 channel）；
5. 映射到的锁键都真实存在，且唯一的 `null` 只能是 `muxi:delivery:executeNext`。

**注入式反证（第二次）**：删掉 `"muxi:editPlans:lock": "lock",` 这一行 → 第 4 条失败并指出 channel 数量不符；恢复后全绿。

**验收**：全量 **140 文件 / 939 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.55 证明「走不通的路真的走不通」（2026-12-04，第五十六轮）

**此前的用例证明的是正向路径**：能开、能跑、能重试、能恢复。缺的是反面——终态会不会被改写、取消会不会被迟到的成功覆盖、批量与单条判定会不会分歧。

**9 例，全部对着真实 sqlite 跑**：

| 用例 | 守住什么 |
| --- | --- |
| 已成功 / 已取消的任务不被认领 | 终态不进队列 |
| 取消终态任务是空操作 | 不抛错、不改写结论、**不留 `cancelled` 事件** |
| 排队中的任务不能「重试」 | 没跑过的任务谈不上「再跑一次」 |
| 已成功的任务不能「重试」 | 成功不该被重新排队 |
| **端口在跑时取消** | 迟到的成功结果不落成 `succeeded`、不落 `checks_json` |
| 恢复只碰 running/verifying | 终态原样不动 |
| 重试排期只处理到期失败件 | 不碰终态、不碰未到期 |
| 批量与单条重试结论一致 | 同一份判定不出现两种答案 |

**并发取消那条是这轮真正的新增**：端口卡在一个测试控制的 gate 上（`entered()` 后 `await gate`），主线程先 `cancelDelivery`，再放行端口。断言 `executeDeliveryJob` 最终返回的视图是 `cancelled`，且 `checks_json` 仍为 `NULL`。它验证的是 `settle()` 里那条 `UPDATE … WHERE id = ? AND status IN ('running','verifying')` 的条件更新——把 `IN` 写宽一格，这条用例会红。

**测试纠正了我两处假设**：

1. `cancelDelivery` 对终态**不抛错**（幂等设计，重复点不该报错）——所以断言从「必须 throw」改成「不抛错 + 状态不变 + 无事件」；
2. `retryDueDeliveries` 的退避基准是 `updated_at` 而不是 `started_at`——我一开始改 `started_at`，用例红在「没被重排」，这正好逼我把基准写进注释。

**验收**：全量 **141 文件 / 948 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.56 隔离失败不能记成「已隔离」（2026-12-04，第五十七轮）

**两个缺陷，都在同一段代码里**：

1. **谎报隔离**：`quarantineDraftPath` 改名失败时吞掉异常，仍返回「打算用的路径」，调用方据此写 `draft_exports.quarantined_path` 并记 `orphan_draft_quarantined`。磁盘上目录还在原地，库里却写着已隔离——人工按记录去清理会找不到东西。
2. **一条坏目录掀翻整轮扫描**：`readdirSync`、`readFileSync(侧车)` 都没有 try/catch。侧车被改成目录、权限不足、库目录本身是文件，都会让 `reconcileOrphanDrafts` 抛错。而它是在 `startDeliveryDriver()` 启动路径上调用的——**一个坏目录可以让整个启动恢复流程失败**。

**改法**：

- `quarantineDraftPath` 返回 `string | null`：只有 `renameSync` 真的成功才返回新路径；源不存在或改名失败一律 `null`；
- `reconcileOrphanDrafts`：`readdir` 失败 → 返回 `{ quarantined: [], skipped: [draftsDir] }`；单条侧车读取失败 → 跳过该条继续；改名返回 `null` → 计入 `skipped` 并记 `orphan_quarantine_failed`（而不是 `orphan_draft_quarantined`）；
- `finishJianying`：同样按返回值分支——改名成功才更新 `draft_path` 与 `quarantined_path`，失败则保留原名并记 `quarantine_failed` 事件。

**4 条新用例（真实文件系统）**：

| 场景 | 断言 |
| --- | --- |
| 侧车被改成目录 | 该条 skipped、目录原样；**同一轮里的另一条孤儿照常被隔离**（证明逐条容错） |
| 侧车 JSON 损坏 | 按「不是交付草稿」处理，目录不动 |
| 改名目标名已被占用 | `quarantined` 为空、原目录仍在、事件是 `orphan_quarantine_failed` 且**没有** `orphan_draft_quarantined` |
| 草稿库路径其实是文件 | 不抛错，返回的 `skipped` 含该路径 |

**连带修正两个「靠假路径蒙对」的旧用例**：`tests/delivery-scenarios.test.ts` 与 `tests/delivery-review-fixes.test.ts` 里的端口只回传字符串路径、磁盘上没有目录，之前因为「谎报隔离」才通过。现在端口真的 `mkdirSync`，大小写冲突那条也改成真实目录（大写落盘、历史行存小写）——**改的是假夹具，不是实现**。

**验收**：全量 **141 文件 / 952 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.57 「端口说写好了」不是证据：MP4 也要核磁盘（2026-12-04，第五十八轮）

**上一轮只修了草稿一侧**：剪映草稿的 `draft_path_exists` 已经改成 `existsSyncSafe`，但 MP4 侧的 `buildMp4Checks({ exists: result.sizeBytes > 0 })` 仍在替端口背书——端口回一句「4096 字节」，就记为「成片存在」，随后 `projectMp4Delivery` 还会写一条 `render_jobs` 行指向那个不存在的文件。**库里有一条 succeeded 的渲染记录，磁盘上没有文件**，正是上一轮定性为「假证据」的那类问题。

**改法（不去推翻端口结论，而是独立核对）**：

- `Mp4Facts` 增 `outputOnDisk?: boolean`；`finishMp4` 用 `existsSyncSafe(result.outputPath)` 算它；
- 新增 A 类检查 **`mp4_output_present`**：磁盘上没有 → `warn`（消息明确写「端口报告写入成功，但磁盘上找不到成片」），有 → `pass`；`undefined`（没核对）不出现；
- `projectMp4Delivery` 增加前置：路径不在磁盘 → 记 `artifact_projection_skipped{reason:'output_missing'}` 并返回，**不写 `render_jobs`/`qa_reports`**。

**为什么是 warn 而不是 fail**：端口契约本身是「写成功了才回报」，把它判成失败等于推翻契约；这里要表达的是「我独立看到的东西对不上」，所以既不拦交付，也不给它盖通过章。用户看到的是黄灯 + 一句能执行的话。

**两条新用例**：文件被删后交付仍按端口结论 `succeeded`、`mp4_output_present` 为 `warn`、`renderJobId` 为 `null`、事件 `reason=output_missing`、`render_jobs` 行数为 0；文件在时该检查为 `pass` 且投影照常发生。

**这轮也顺手做了我承诺的那次扫描**：把伪造端口的 `outputPath` 从 `C:/tmp/renders/...` 改到临时目录并**真写一个 4KB 文件**（`tests/delivery-projection.test.ts`），因为投影现在要求文件真实存在。其余用例的假路径不影响其断言（它们不查投影），保持原样并在 SPEC 记下这个边界——不为了整洁去改 20 处无关夹具。

**验收**：全量 **141 文件 / 954 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.58 唯一一条没有状态谓词的终态写入（2026-12-04，第五十九轮）

**发现方式**：把「终态写入必须带 `WHERE … AND status = '…'`」写成源码级断言后，扫描立刻点出唯一一处例外——`startDelivery` 里 `mode: "recreate"` 的重置语句只有 `WHERE id = ?`。

**为什么它危险**：JS 侧先读 `existing.status` 判断在终态，再发 UPDATE。两步之间任务可能被**恢复扫描**或**重试**刚拉回 `queued`/`running`；此时裸 UPDATE 会把 `attempt` 清零、状态改回 `queued`，于是同一任务出现两个并行执行者——一个已经认领在跑，一个又被排队。

**改法**：`WHERE id = ? AND status IN ('succeeded','failed','cancelled')`，并检查 `changes`；不等于 1 说明它已不在终态，按现状返回视图，**不记 `recreate_requested`**——宁可如实说「没有重新排队」，也不能谎报。

**三类证据**（都在本轮跑过）：

| 类型 | 内容 |
| --- | --- |
| 源码级 | `tests/delivery-terminal-writes.test.ts` 3 例：扫描有效（≥4 条改状态的语句）、每条都在 WHERE 里再判 status、状态字面量在允许集合内 |
| 行为级 | `delivery-state-transitions.test.ts` 新增「任务还在跑时点重新生成 → 仍 running、attempt 不变、无 `recreate_requested` 事件」 |
| 回归级 | 既有 18 例 `delivery-service` 用例全绿（recreate 的正常路径没被改坏） |

**为什么源码级断言也要写清楚局限**：它只能说明「没有裸写终态的语句」，不能证明并发正确。行为侧那一条才真正把「不该发生的重置」钉住，两者缺一不可。

**验收**：全量 **142 文件 / 958 用例 PASS**（首跑有 3 个 workflow 用例并行超时 11060/14088/13188ms，原样重跑全绿——已知抖动，不放宽阈值）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.59 计划服务里的两处同款：校验写回与锁定（2026-12-04，第六十轮）

**把上轮的断言从一张表推广到两张表，立刻多出两处**（`edit-plan-service.ts`）：

| 位置 | 原来的写法 | 问题 |
| --- | --- | --- |
| `validateEditPlan` 写回 | `WHERE id = ?` | 校验是 async（要读素材哈希/探测），**await 期间**计划可能被 lock 或 supersede；写回会把 `superseded` 改回 `validated`，等于把已被取代的版本复活 |
| `lockEditPlan` | `WHERE id = ?` | 判完状态到写入之间同上，锁一个已被取代的版本 |

**改法**：校验写回加 `AND status IN ('draft','validated','rejected')`、锁定加 `AND status IN ('draft','validated')`，两者都检查 `changes`；不等于 1 就抛 `invalid_state` 并带上**当前真实状态**，而不是谎报成功。

**证据**：

| 类型 | 内容 |
| --- | --- |
| 源码级 | `delivery-terminal-writes.test.ts` 扩到 6 例：两张表各扫一遍，外加两条白名单断言 |
| 行为级（真竞态） | `edit-plan-service.test.ts` 新增一例：resolver 的 `sha256` 回调里把计划改成 `superseded`——**这正是「读状态」与「写回」之间的位置**；断言抛 `invalid_state`、状态保持 `superseded`、`validation_json` 与 `validated_at` 都没被改写 |

**写这条用例时被自己的断言教育了一次**：我最初断言 `validation_json IS NULL`，跑出来非空——因为 `createEditPlan` 落库时本来就写了一份「语义校验」结果。真正该比的是「这次写回没发生」，所以改成比对写前写后的 `validation_json` 与 `validated_at` 均未变化。**断言要说明的事情，比断言的形式更重要。**

**验收**：全量 **142 文件 / 962 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.60 全仓棘轮：缺状态谓词的写入只许减（2026-12-04，第六十一轮）

**为什么不在本轮全修**：把上一轮的断言从两张表推广到整个 `src/main`，扫描出 **44 处、14 个「文件::表」组合**的「`SET status =` 但 `WHERE` 里不再判 status」（`render-service.ts::render_jobs` 9 处、`workflow-service.ts::workflow_runs` 10 处、`clips` 7 处……）。这些不都是 bug——有的调用方自己做了互斥，有的表没有并发读者。但一次性改 44 处属于跨模块大重构，`AGENTS.md` 明确禁止在没有确认的情况下做，而且会把「交付」这条线拖进无关回归。

**所以用棘轮**：`tests/delivery-terminal-writes.test.ts` 冻结一份基线（每 file::table 的数量），两道用例：

1. 任何组合**不得增加**——新增一处「读后裸写」会指名文件与数量失败；
2. 基线里**已经修掉的条目必须从基线删除**——否则数字开始撒谎，未来的人会以为这块还没修。

**反证（两个方向都做了）**：把 `render_jobs` 基线从 9 改小到 8 → 第 1 条失败并报「现有 9 处，基线 8 处」；改大到 10 → 第 2 条失败并报「基线 10 处，实际 9 处」。两条都不是摆设。

**下一轮怎么用这份基线**：按模块下调。先做 `render-service.ts` 的取消/暂停/恢复（与交付最相关，9+7 处），每修一处就把基线数字减一——`tests/delivery-terminal-writes.test.ts` 会要求基线与实现同步，忘改数字也会红。

**本轮操作教训**：用 shell heredoc 写测试代码时，正则里需要匹配反引号的片段 `(?=`|")` 被 shell 吃掉，变成 `(?= |")`，扫描恒得 0、用例全红却看不出原因。**含反引号或 `${}` 的代码一律用 `edit`/`write` 直接落盘**，不要经 heredoc 传。

**验收**：全量 **142 文件 / 964 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.61 棘轮第一次下调：render_jobs 全部 9 处补谓词（2026-12-04，第六十二轮）

**按上一轮定的顺序做第一块**：`render-service.ts` 里所有改 `render_jobs.status` 的写入。修完 9 处，基线从 **44 → 35**（`render_jobs` 那一条从 9 直接删掉，剩 `clips` 7 处与其它模块）。

| 位置 | 补的条件 | 为什么是这个条件 |
| --- | --- | --- |
| `processQueue` 认领 | `AND status = 'queued'` | 队列在内存里，DB 那行可能已被取消/暂停 |
| `cancelRender`（内存队列） | `AND status = 'queued'` | 同上 |
| `cancelRender`（`job.status === 'queued'`） | `AND status = 'queued'` | 分支本身就是在判这个状态 |
| `cancelRender`（已暂停） | `AND status = 'paused'` | 只从暂停迁出，不覆盖别人刚改成 running 的行 |
| `pauseRender`（内存队列 / queued） | `AND status = 'queued'` | 同上 |
| `pauseRender`（无 controller 的 running） | `AND status IN ('queued','running')` | 该分支允许两种来源 |
| `resumeRender` | `AND status IN ('paused','pause_requested')` | 只有暂停态可以继续 |
| `retryRender` | `AND status IN ('failed','qa_failed','cancelled')` | 与函数开头的 JS 判断同源 |

**认领处多做了一件事**：`changes !== 1` 时不再启动执行器，而是释放 `processing` 并重新入队调度。否则「没认领到」与「开始渲染」会同时发生——一个没人认领的执行器会去写同一份输出路径。

**棘轮的自我校正生效了**：改完代码立刻跑用例，第 2 条（基线里已修掉的条目必须删除）指名 `render-service.ts::render_jobs 基线 9 处，实际 0 处`。**这就是棘轮该有的样子**——不是我在文档里记得改，而是忘了就红。

**没有做的一类**：`updateJob({status: …})` 动态拼 `SET` 的两处（`render-service.ts:334/523`）不在扫描覆盖内，因为它拼的是 `${sets}` 而不是字面量 `status =`。这两处分别在执行器内部与批量收尾处，语义上都是「当前执行者写自己的结果」，但**扫描看不见它们**——已记进 SPEC 的已知盲区，下一轮考虑把 `updateJob` 收紧成只允许非状态字段，或给它单独加校验。

**验收**：全量 **142 文件 / 964 用例 PASS**（渲染相关用例含取消/暂停/重试路径均未回归）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.62 棘轮第二次下调 35→28，并关掉 `updateJob` 的盲区（2026-12-04，第六十三轮）

**两件事一起做**：`clips` 的 7 处补谓词（35 → 28），以及把上一轮记下的「动态拼 `SET` 导致扫描看不见」的盲区用类型堵死。

### 1) `updateJob` 不再是后门

`updateJob({status: …})` 拼的是 `SET ${fields}`，源码里没有字面量 `status =`，所以全仓扫描对它视而不见。改法：

```ts
type JobFieldPatch = Partial<Omit<RenderJobRow, "id" | "status" | "created_at">>;
function updateJobFields(jobId: string, fields: JobFieldPatch): void
function transitionJobRow(jobId: string, from: string | string[], fields: JobFieldPatch & { status: string }): boolean
```

- `updateJob` 的参数类型**不含 status**，想写状态就只能走 `transitionJob`；
- `transitionJob` 必须声明「允许从哪些状态来」，并在 `changes !== 1` 时返回 `false`；
- 两个执行器（单片段 `executeRender`、多段 `executeVariantRender`）各自保留 `const updateJob = …` 的别名，函数体统一到模块级，避免两份 SQL 各写一遍。

**这一改立刻逼出 4 处编译错误**（`TS2353: 'status' does not exist in type …`），全部是原先藏在动态 SET 里的状态写入。它们各补了来源状态：QA 结论 `running → qa_failed/completed`、暂停/取消/失败 `running → paused/cancelled/failed`，批量执行器里则是 `running|qa_checking → 终态`。

### 2) `clips` 的 7 处

| 位置 | 条件 |
| --- | --- |
| 开始渲染（两处入口） | `AND status IN ('derived','paused','render_failed','cancelled')` |
| 执行器收尾（单片段 / 批量） | `AND status = 'rendering'` |
| 取消/暂停片段（两处） | `AND status IN ('rendering','paused')` |

**为什么「开始渲染」允许 `paused`/`render_failed`/`cancelled` 进**：继续一个暂停任务、重试一个失败任务，都要让片段重新进入 `rendering`；只允许 `derived` 会把这两条路径堵死。

### 3) 棘轮再次自证

删掉 `render-service.ts::clips` 基线条目后，第 1 条用例报「现有 1 处，基线 0 处」——我漏改了一处（`clips` 收尾那行的 `clipStatus` 写入）。补上后 8 例全绿，基线总数 **35 → 28**。

**验收**：全量 **142 文件 / 964 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.63 棘轮第三次下调 28→18，`workflow_runs` 10 处收进 `setRunStatus`（2026-12-04，第六十四轮）

**做法**：`workflow-service.ts` 里 10 处 `UPDATE workflow_runs SET status=…` 全部改成 `setRunStatus(runId, to, from[], now)`——一个显式的状态迁移函数，`changes !== 1` 返回 `false`。顺带把 `current_stage_id` 的更新拆成独立语句，因为它不属于状态迁移。

**每处允许的来源（都是从代码路径读出来的，不是猜的）**：

| 场景 | 允许来源 |
| --- | --- |
| 阶段等待执行器注册 / 重试次数用尽 | `queued`、`running` |
| 高风险阶段待批准 | `queued`、`running` |
| 认领阶段 → running | `queued`、`running`、`paused`、`failed` |
| 阶段完成 → running/completed | `running` |
| 阶段失败 → paused | `running` |
| 阶段重排 → queued | `paused`、`failed`、`completed_with_errors`、`running` |
| 启动恢复 → paused | `running`、`queued` |
| 用户暂停 / 等待前置 | `queued`、`running`、`paused` |

**两个测试立刻指出了我一开始写窄的条件**：`workflow-dispatcher` 的两条用例（「超出尝试预算」「执行器未注册」）失败在 `expected 'paused' to be 'queued'`——这两个分支在**跑之前**就会触发，那时 run 还是 `queued`。我把来源从 `["running"]` 放宽到 `["queued","running"]`，两条转绿。**这就是条件的价值：写窄了会被真实路径撞出来，写宽了只是白写；写窄且没人撞到，才是静默的坑。**

**验收**：全量 **142 文件 / 964 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。基线剩余 18 处：`analysis_runs` 3、`project_scan_runs` 3、`agent_runs` 2、`export_records` 2、`workflow_stages` 3、`batches` 2、`render_jobs`（recovery-service）1、`agent_action_journal` 1。

## 25.64 棘轮第四次下调 18→12：阶段与识别任务的状态写入（2026-12-04，第六十五轮）

**本轮修掉 6 处**：

| 位置 | 补的条件 | 说明 |
| --- | --- | --- |
| `workflow-service.ts` 阶段等待执行器 | `AND status IN ('pending','ready','blocked')` | 该分支已排除 running/completed/failed/skipped，条件与分支同源 |
| `workflow-service.ts` 阶段完成 | `AND status='running'` | 只有执行中的阶段能被标记完成 |
| `maintenance.ts` 阶段失效重置 | `AND status IN ('pending','ready','blocked','completed','failed','skipped')` | 函数开头已拒绝「仍有阶段在跑」，条件把这条拒绝再写进 SQL |
| `analysis-service.ts` 四处写回 | `AND status IN ('queued','running')` | `failed` / `completed` 都只能从进行中来；重启恢复那处原本就带 `WHERE status='running'` |

**一处值得记录的发现**：`analysis-service.ts` 的 `completed` 写回（`:399-403`）没有任何状态条件——识别的最终结论可以被一次迟到的成功响应覆盖掉后来的失败，反之亦然。基线只记了 3 处，实际是 4 处，因为我最初的扫描把它算在「多行模板字符串 + `WHERE id = ?` 后接反引号」的形状里，去重时被合并了；改完再跑基线校验，数字自己对上了，说明**基线校验的正确用法是「改完立刻跑」，让棘轮去核对，而不是靠我数**。

**验收**：全量 **142 文件 / 964 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。剩余 12 处：`project_scan_runs` 3、`agent_runs` 2、`export_records` 2、`batches` 2（batch-service + story-batch-planner）、`render_jobs`（recovery-service）1、`agent_action_journal` 1、`workflow_runs`（maintenance）1。

## 25.65 棘轮清零 12→0：剩下的 12 处，以及我自己改出来的 3 个回归（2026-12-04，第六十六轮）

**收尾这一轮把最后 12 处全部补上**，基线清空为 `{}`。从此这条守卫的含义变成：**任何新增的裸写状态都会失败**，不再有「历史欠账」。

| 位置 | 补的条件 |
| --- | --- |
| `agent-action-journal` 撤销 | `AND status = 'applied'` |
| `agent-run-store` 通用更新 / 中断失败 | `AND status NOT IN (终态四态)` / `AND status IN ('queued','running')` |
| `batch-service`、`story-batch-planner` 质量门槛写回 | `AND status NOT IN ('rendered','archived')` |
| `export-service` 成功 / 失败 | `AND status NOT IN ('exported','failed','cancelled')` |
| `recovery-service` 重启失败 | `AND status NOT IN ('completed','qa_failed','failed','cancelled')` |
| `scan-service` 取消 / 中断 / 开始 / 收尾 | 除终态外均允许写入 |
| `maintenance` 失效后重开 run | `AND status <> 'cancelled'` |

**这一轮真正值得写下来的是我改出的三个回归**，全部由既有用例当场抓住：

1. **`UPDATE assets … AND status NOT IN (…)` → 运行时 `no such column: status`**：`assets` 表根本没有 `status` 列（它是 `availability_status`）。原因是我用全局字符串替换改条件，把同文件里 `assets` 的那条语句一起改了。教训：**改 SQL 条件必须逐条看表结构**，批量替换在 SQL 上等于盲改。
2. **`workflow_runs` 失效重开被拦**：我先写成 `status IN ('queued','running','paused')`，而失效操作恰恰发生在 run 已 `completed` 的时候——用例报 `expected 'queued', got 'completed'`。放宽为「除已取消外都能重开」。
3. **`render_jobs` 重启恢复被拦**：先写成 `IN ('queued','running')`，但 QA 中断的任务状态是 `qa_checking`，正是这条恢复要处理的场景。改为除终态外都允许。

**三条共同的教训**：窄条件比宽条件更危险——写宽只是白做一次判断，写窄会让功能静默失效，而**只有当既有用例恰好覆盖那条路径时才会暴露**。这三条都是既有用例替我发现的，不是我想出来的。反过来说，这也是为什么「补谓词」不能只靠读代码。

**验收**：全量 **142 文件 / 964 用例 PASS**（首跑 3 个 workflow 用例并行超时 9.4s，重跑全绿）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.66 把「状态不许走顺手字段」写成编译期约束 + 回填子行也带状态（2026-12-04，第六十七轮）

**两件事**，都接着上一轮的棘轮。

### 一、`JobFieldPatch` 上锁

`JobFieldPatch = Partial<Omit<RenderJobRow, "id" | "status" | "created_at">>` 现在 `export`，并配了 `tests/render-job-field-patch.test.ts`：

```ts
const forbidden: JobFieldPatch = {
  // @ts-expect-error 状态必须走 transitionJob，不能经 updateJobFields 直写
  status: "running",
};
```

**为什么非要写这条**：`updateJobFields` 拼的是 `SET ${fields}`，源码里没有字面量 `status =`，全仓文本扫描看不见它——这一块的可信度完全建立在「类型里没有 status」之上。有人为省事把 status 加回类型，扫描依旧绿，而 bug 回来了。`@ts-expect-error` 把「不允许」变成可执行断言：类型放松 → `tsc` 报 unused directive。

写的时候踩到一个 TypeScript 细节：同一对象字面量里多条 `@ts-expect-error` 只有第一条会命中（TS 对每个字面量只报一个「多余属性」错误），把 `id` 与 `created_at` 拆成两个字面量才各自生效。

### 二、回填子行也带状态谓词

两处「把产物行挂到任务上」的写入此前是裸写：

| 位置 | 原写法 | 现在 |
| --- | --- | --- |
| `finishJianying` 回填 `draft_export_id` | `WHERE id = ?` | `AND status IN ('running','verifying')` |
| `projectMp4Delivery` 回填 `render_job_id` | `WHERE id = ?` | `AND status = 'succeeded'` |

**为什么这不是洁癖**：`settle()` 的条件更新在「任务已被取消」时会整段跳过，而回填发生在那之前（剪映）或之后（MP4）。裸写会让一个 `cancelled` 的任务挂着一份产物行——聚合视图里就会出现「已取消但有成片」，而 `aggregateDelivery` 是按任务行状态算的，用户看到的是自相矛盾的两句话。

**验收**：全量 **143 文件 / 966 用例 PASS**；`tsc -b --noEmit` 0 error（含两条 `@ts-expect-error` 生效）；`npm run build` PASS。

## 25.67 审计已经落库的数据，而不只是防止写错（2026-12-04，第六十八轮）

前面的守卫全在**写入侧**。这一轮加的是**读出来看数据说不说得通**：`src/main/services/delivery-consistency.ts` 的 `auditDeliveryJobs({ projectId? })`，只读，返回 `{ checked, issues[] }`。

三类不一致：

| kind | 含义 | 为什么会发生 |
| --- | --- | --- |
| `cancelled_with_artifact` | 已取消却挂着 `render_job_id` / `draft_export_id` | `settle()` 在取消时整段跳过，回填若不带状态谓词就会留下这一对矛盾；聚合视图会同时说「已取消」和「有成片」 |
| `succeeded_without_artifact` | 已完成但两个子行都为空 | 用户看到「已完成」却点不到任何东西 |
| `dangling_reference` | 子行 id 指向不存在的记录 | 手工改库 / 关掉外键后的历史数据 |

**审计只报不修**：自动修补数据是另一种谎言——它会让「当时到底发生了什么」永久消失。

**新增 `muxi:delivery:audit` channel**（只读，可按项目缩小范围）。这次加 channel 顺带把三道守卫都走了一遍，**它们都按设计逼我同步**：

1. `tests/delivery-ipc.test.ts` 的 channel 面断言从 20 条变成 21 条（少写一条就红）；
2. `DELIVERY_CHANNEL_LOCK_KEYS` 必须有 `"muxi:delivery:audit": "audit"`，且 `_ipcInputLocks` 里要有对应的 `LockInput<DeliveryAuditInput, SchemaInputOf<typeof auditSchema>>`；
3. preload 与 `global.d.ts` 的方法名必须同时出现，否则 `ipc-contract-consistency` 报错。

**测试里的一个真实约束**：`delivery_jobs.render_job_id` 有外键指向 `render_jobs`，所以「悬空引用」在正常路径下**造不出来**——只能先 `PRAGMA foreign_keys = OFF` 再写。这条写进用例注释：审计检查的是「关掉外键/手工改库之后的数据」，不是日常路径。

**验收**：全量 **144 文件 / 971 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.68 自检上界面：把「数据说不通」摆到用户面前（2026-12-04，第六十九轮）

**上一轮审计只有 API，没人看得见。**本轮接进面板：`DeliveryAuditPanel`（`data-testid="delivery-audit"`）+ 面板里的「自检」按钮，走 `window.muxi.delivery.audit({ projectId })`。

**措辞上的三条克制**（都有用例）：

| 情形 | 文案 | 为什么 |
| --- | --- | --- |
| 一条任务都没有 | 「还没有交付任务可供自检」 | 说「没有发现不一致」会让人以为已经查过 |
| 查过且干净 | 「检查 12 条交付任务，没有发现不一致」 | 把**检查条数**说出来，才有信息量 |
| 有不一致 | 「发现 N 项不一致」+ 「只报告，不会自动改写任何数据」 | 用户的第一反应是「那你帮我改啊」，得先说明为什么不改 |

**排序按误导程度**，不按时间：`succeeded_without_artifact` → `cancelled_with_artifact` → `dangling_reference`。第一类最坏——卡片说完成、点开什么都没有；第三类通常只是历史数据。同类内按 `jobId` 稳定排序，刷新不跳。

**未登记的类型原样透出**（不吞、不猜），并在 hint 里提示连同诊断包反馈——审计应该能发现「我们还没想到的不一致」，而不是只认识自己写的三种。

**验收**：`tests/delivery-audit-panel.test.ts` 11 例（措辞三态、未知类型透出、排序、单行格式、渲染四态）；全量 **145 文件 / 982 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.69 一份诊断包同时回答两个问题（2026-12-04，第七十轮）

**报障时用户其实在问两件事**：「这条为什么失败」和「这条数据本身对不对」。上一轮的审计能回答后者，但它是一个单独的按钮——导出诊断包时不会带上。于是照着诊断包排查的人，永远看不到那句「数据自相矛盾」。

**改法**：`buildDeliveryDiagnostics` 的返回体加 `audit`（同一项目的 `auditDeliveryJobs`），DTO 同步加字段。审计是只读的，**生成诊断包不会改动任何任务**——这条写进字段注释，因为「导出诊断包顺手修数据」是绝对不能发生的事。

**顺手记下的两条测试事实**：

1. `delivery_jobs.render_job_id` 有外键 → 想造「已取消却挂着产物」的样本必须先 `PRAGMA foreign_keys = OFF`。这与上一轮一致：审计防的是**手工改库/外键被关掉**之后的数据，不是我们自己的写入路径；
2. `DeliveryDiagnosticsDto` 里 `checks` 是 `unknown[]`（失败任务往往还没产生 check），所以新增的 `audit` 用具体类型 `DeliveryAuditDto`——一个字段该松该紧，取决于它是否真的可能为空。

**验收**：`tests/delivery-diagnostics.test.ts` 4 → 6 例（审计字段存在；矛盾数据进入诊断包）；全量 **145 文件 / 984 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.70 主路径自检从 10 行扩到 12 行（2026-12-04，第七十一轮）

上一轮把审计塞进诊断包，但**主路径自检（`npm run acceptance`）没覆盖它**——那意味着「跑通一条真交付」这句话里，仍然只有单测能证明数据自洽与诊断包完整。

**新增两行**：

| 行 | 断言什么 | 本轮实测输出 |
| --- | --- | --- |
| `自检` | `audit.checked >= 1` 且 `issues.length === 0`（不一致时把 kind 拼出来） | 检查 1 条交付任务，不一致 0 项 |
| `诊断包` | `schemaVersion===1`、`audit` 存在且是数组、`checks` 是数组、`job.id`/`plan.id` 对得上 | schema v1 / checks 8 项 / audit 0 项 / events 10 条 |

**为什么把「诊断包字段完整」也放进主路径**：诊断包是用户报障时唯一能带走的东西。它的字段一旦少一个，用户在对话里贴给我的是**一份读不全的 JSON**，而我这边没有任何办法补——这属于「必须在真交付之后立刻验证」的事，不能只靠单测里的构造数据。

**验收**：`npm run acceptance` **exit 0，12 行全 PASS**（新增两行在内）；全量 **145 文件 / 984 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.71 SPEC 与代码的漂移守卫（2026-12-04，第七十二轮）

**这个仓库最常复发的一种失败不是写错，而是「文档说修了、代码里没有」**：SPEC §25 每轮写「已修 N 项」，七十个小节靠人肉比对不现实，而重构回退一处、文档不会跟着动。

**做法**：`tests/spec-drift.test.ts` 有一张 16 行的对照表，每行是「一个小节结论 → 落地形态」，三种断言：

| 类型 | 含义 | 例 |
| --- | --- | --- |
| `must` | 文件里必须出现这段文本 | §25.57 → `mp4_output_present` 必须在 `delivery-qa.ts` |
| `mustNotExist` | 该文件不该存在 | §25.24 → `mp4-scene-probe.ts` 已被实测否掉并删除 |
| 小节存在性 | SPEC 里必须有对应标题（`## 25.x` 或 `### 25.x`） | 防止断言指向不存在的段落 |

**表里选的是「改坏会静默」的那些**：状态谓词、锁表、审计三类、基线数组、类型排除（`Omit<RenderJobRow, "id" | "status" | "created_at">`）、诊断包内嵌审计、主路径自检两行。它们共同点：不会让任何正向用例变红，只会让保证消失。

**注入式反证，以及我自己踩的一个坑**：把 `delivery-qa.ts` 里的 `mp4_output_present` 改成 `mp4_output_present_probe`，用例**仍然绿**——因为断言用的是 `includes`，新名字里还含着旧串。换成 `mp4_disk_probe` 后立刻红，报 `§25.57 缺少 mp4_output_present（…）`；`git checkout` 还原后转绿。**教训：子串断言必须留意「新名字包含旧名字」这种伪通过**，能用更长的上下文就写更长。

**这张表怎么维护**：新增一小节并声称「已修」时，顺手加一行。它不会自动覆盖全部结论，但会让**被写进表里的结论**无法悄悄回退——比起一份没人核对的清单，这已经是有牙齿的版本。

**验收**：`tests/spec-drift.test.ts` 2 例（16 条结论 + 小节存在性）；全量 **146 文件 / 986 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.72 半自动漂移扫描：文档里的名字必须在代码里活着（2026-12-04，第七十三轮）

上一轮的对照表是手挑的 16 条，容易漏。这一轮不挑：`tests/spec-identifiers.test.ts` 把 SPEC 里所有 `` `标识符` `` 抽出来（动词前缀 + camelCase，长度 ≥ 6），再去 `src/` 与 `tests/` 里找，**找不到就红**。

**第一跑抓到 5 处 `deliveryJobId`——这是文档级 bug，不是笔误**：§15.1 的入参表写着 `{ projectId, deliveryJobId }`，而实现校验的是 `{ jobId }`（且不需要 `projectId`）。照文档写客户端的人会直接拿到 `invalid_input`，而我们的 IPC 一致性测试只比对**方法名**、不比对**字段名**，所以一直没暴露。已按实现修正三处表格与两处行文。

**白名单只有两条，且理由写在注释里**：

| 名字 | 为什么留 |
| --- | --- |
| `retryableCount` | §25.47 在讲「这个局部变量被删掉了」，提到它正是为了说清删了什么 |
| `startWith` | §25.48 记录我第一次用错 `startsWith` 的匹配方式 |

**规则**：文档在叙述「某物已被删除 / 当时写错」时必然提到不存在的名字。白名单只接受这种历史叙述，**不接受「还没实现所以先写着」**——那属于下一句就会过期的承诺。

**注入式反证**：往 SPEC 末尾追加一句含「一个代码里不存在的函数名」（故意用新造的动词前缀 + camelCase）的话 → 用例红并指名那个词；删除后转绿。**这条反证本身也说明了扫描的边界**：只要文档写出一个字母串，它就会被当成「应当存在的名字」，所以记录反证过程时不要把那串原样留在文档里。

**扫描自检**：先断言抽出的标识符数量 > 60。正则失效时会给空集，那样「零缺失」毫无意义——这条断言让扫描哑火变成失败，而不是通过。

**验收**：全量 **147 文件 / 987 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.73 字段级合同：表从 schema 生成，再被用例钉回去（2026-12-04，第七十四轮）

**问题不是个别字段写错，而是那张表一直是手写复刻**。§15.1 的 22 行入参里，`{ projectId, planId }` 这种写法在实现里早已是 `{ editPlanId }`，而文档用一句「实现对齐说明：上表的 `{ projectId, planId }` 读作 `{ editPlanId }`」打了补丁——**需要读者做翻译的合同，等于没有合同**。

**两步修法**：

1. **表由代码生成**：`register-delivery-ipc.ts` 里每个 `handle("muxi:…")` 对应的 zod schema，取其顶层键与 `.optional()`，生成 `{ editPlanId, targets? }` 这样的入参列；返回列与说明列保持人工维护（它们表达意图，不能从代码读出来）。同时删掉那句「读作」的补丁，改成「字段名的唯一来源」。
2. **用例钉回去**：`tests/spec-ipc-fields.test.ts` 三条断言——扫描有效（≥20 channel 且每个能解析出字段）、每个 channel 都有表行、字段名与可选性**逐项相等**。

**顺带修正两处陈旧计数**：标题原写「17 个契约 channel」，实际 **21 个**（`audit` 等几个是后来加的，标题没跟上）；表格与 `DELIVERY_CHANNEL_LOCK_KEYS` 的 22 条（含 `executeNext`）现在一致。

**解析上的两个坑**（都靠「第一跑的输出不对」发现）：

| 现象 | 原因 | 修法 |
| --- | --- | --- |
| 一批 channel 的字段变成 `{ }` | schema 用简写 `z.object({ editPlanId })`，而我的键正则要求 `key:` | 正则接受「后面是 `:`、`,` 或行尾」 |
| 表格里 13 行匹配得到、9 行匹配不到 | 行内用 `\|` 转义了竖线（`targets: ('mp4'\|'jianying')[]`），破坏 `[^\|]*` 的表格式解析 | 放弃「按行解析旧表」，改为整表生成 |

**反证**：把 `muxi:editPlans:get` 那行改成 `{ editPlanId, projectId }` → 用例红并逐字指出「表 [editPlanId, projectId] / 代码 [editPlanId]」；还原后转绿。

**验收**：全量 **148 文件 / 990 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.74 预检的边界值，才是它值钱的地方（2026-12-04，第七十五轮）

预检此前只有 happy path 被覆盖：素材在、目录可写、磁盘够。但它存在的意义恰恰是**卡在边界上**——差一点点的磁盘余量该不该放人过去。

**先加一个测试注入点**：`preflightDelivery({ freeBytes })`。理由：磁盘余量用 `statfsSync` 读本机真实空间，测试里既不可控也没意义；`draftsDir` 与 `capcutCliVersion` 早就是注入的，补这一项与它们同类，注释写明「测试注入」。

**`disk_space` 四个边界（全部实测）**：

| 可用空间 | 结论 | 为什么这么定 |
| --- | --- | --- |
| 恰好 2 倍预估 | `pass` | 用 `>=` 而不是 `>`：等于就该过 |
| 2 倍减 1 字节 | `warn`，文案含「不足预估值的两倍」 | 够用但要提醒 |
| 恰好 1 倍 | `warn` | 够用就是够用，不是 fail |
| 1 倍减 1 字节 | `fail`，文案含「小于预估」 | 写到一半没空间的典型情形 |
| 读不到（`null`） | `warn`，文案「读不到磁盘余量」 | 没有证据 ≠ 有反证 |

**`drafts_dir` / `draft_library` 两种坏情况**：路径其实是普通文件 → `fail`；目录可写且库里有 5.9 种子 → `drafts_dir` 与 `draft_library` 都是 `pass`。

**写用例时撞到两个类型事实**（都是我记错了，实现是对的）：`DraftLibraryProbeResult` 必填 `scanned`/`total`/`ok` 三个字段——`ok` 不是「探测成功」而是「四项都为空」，而 `compatibleSeeds` 是另外一条独立判断（库里可作模板的 5.9 工程数）。

**验收**：`tests/delivery-preflight-boundaries.test.ts` 7 例；全量 **149 文件 / 997 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.75 时间边界：宁可不说，也不说错（2026-12-04，第七十六轮）

三个时间函数都直接变成界面上给人看的一句话，而它们的输入来自系统时钟与进度回调——两者都可能给出荒谬值。`tests/delivery-time-boundaries.test.ts` 16 例把它们钉住。

**`estimateRemainingMs`：只在进度够时才开口**

| 输入 | 结果 | 理由 |
| --- | --- | --- |
| `percent = 4` | `null` | 2% 时该公式把误差放大十几倍，报出来就是误导 |
| `percent = 5` | `95000`（elapsed 5000） | 阈值用 `>=`，恰好 5% 就值得说 |
| `percent = 100` | `null` | 已完成不该显示「还差 0」 |
| `elapsedMs = null` / `percent = null` | `null` | 缺一侧就不猜 |
| `NaN` / `Infinity` | `null` | 非有限数不进入文案 |

**`elapsedSince`：时钟回拨不显示负数**。`startedAt` 晚于 `now` 时返回 0；不可解析返回 `null`（而不是猜 0，那会让「已等 0 秒」顶替「不知道等了多久」）。

**`formatDuration`**：负数与 `NaN` 显示破折号；999ms 走毫秒档、1000ms 走秒档；整分钟不写 0 秒（`2 分`），跨小时补零（`1 时 05 分`）。

**`preflightAgeMinutes`：未来时间归零**。结论时间在未来（时钟被改到过去）时返回 0 而不是负数，标签落到「结论来自刚才」；不可解析返回 `null`，标签「结论时间未知」，且**不提示重跑**——不知道为什么旧，就不该催人重跑。

**阈值是「到点才算旧」**：9 分钟不提示、10 分钟才提示（`preflightStaleNote` 用 `minutes < threshold` 判空）。

**一条既有行为被记进用例而不是改掉**：`preflightAgeMinutes` 用 `Math.round`，所以 30 秒显示「1 分钟前」。这在面板上意味着「刚跑完」也可能读作 1 分钟，但它与 `preflightAgeLabel` 的「<1 分钟」分支共同构成一个可接受的口径；改 `Math.floor` 会让「跑了 59 秒」显示为 0 分钟，反而更不像真。记下来，是为了下次有人觉得奇怪时不用重新推一遍。

**验收**：全量 **150 文件 / 1013 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.76 进度只增不减：ETA 跳变比数字难看更糟（2026-12-04，第七十七轮）

上一轮留下的那个接缝，查实了。

**问题**：端口按段渲染，`ffmpegRenderSegments` 的回调会把 `percent` 从 66% 报回 33%（第 3 段开始时又从头算）。原来 `onProgress` 原样写进 `delivery_events`，而 `readProgress` 取最近一条——于是：

- 进度条**往回走**；
- `estimateRemainingMs` 用 33% 重算，把「还剩 3 分钟」变成「还剩 18 分钟」。

用户看到的是「进度条后退 + 剩余时间暴涨」，只能判定它坏了。

**做法**：`recordProgress(row, progress, now)` 在写事件前读最近一条进度，把回退的 `percent` 夹到已记录的最大值；不带 `percent` 的回调**沿用上次的值**而不是清空（清空会让 ETA 消失，比跳变好一点，但仍然是无故丢失信息）；`NaN` 与负数按「没有新进度」处理。

**为什么不改端口去保证单调**：端口是投影层，它如实转述 ffmpeg 的回调是它的职责；单调性是**存储语义**，属于服务层。在端口里夹会导致同一份端口被别处复用时各写各的规则。

**用例（4 例，全部实测）**：

| 场景 | 断言 |
| --- | --- |
| `[0, 33, 66, 33, 66, 90]` | 落库为 `[0, 33, 66, 66, 66, 90]`，且整体单调不减 |
| `[10, 50, 20]` | `readProgress` 读到 50 |
| `[{40}, {stage:"qa"}]` | 第二条 `{stage:"qa", percent:40}`，阶段推进但进度不丢 |
| `[30, NaN, -5]` | 落库 `[30, 30, 30]` |

**测试里的一个必要动作**：`executeDeliveryJob` 只接受 `running`（正常由 driver 的 claim 完成），用例必须先把行置为 running，否则报 `invalid_state`。这本身也是一条好约束——执行器不接受「排队中」的任务。

**验收**：全量 **151 文件 / 1017 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.77 进度读取按写入顺序，而不是时间戳（2026-12-04，第七十八轮）

上一轮的单调夹紧还有一个前提没验：**「最近一条」是按什么算的**。

`readProgress` 原来是 `ORDER BY created_at DESC, rowid DESC`。事件是只追加的，`rowid` 就是写入顺序；`created_at` 却来自可注入的 `now`：

- 同一毫秒内写两条不同 `percent`，两者 `created_at` 相同，靠 `rowid` 兜底才对；
- 调用方把时钟往回拨（或系统时间被校正），后写入的事件时间戳更早，**按时间倒序会取到更早写入的那条**——刚被夹紧的单调性在读取端又被破坏。

改为 `ORDER BY rowid DESC LIMIT 1`：语义变成「最后写入的进度」，与「事件表只追加」这一事实一致，也不依赖时钟。

**用例（4 例）**，其中最关键是第二条：

| 场景 | 断言 |
| --- | --- |
| 同毫秒 10% → 20% | 读到 20% |
| 10%（10:00:05）→ 20%（10:00:01，后写） | 读到 **20%** |
| 55% 后写入 `stage:"qa"` | `{stage:"qa", percent:55}` |
| 从未报过进度 | `progress === null`（不编造 0%） |

**做了注入式反证**：把排序改回 `created_at DESC, rowid DESC`，第二条用例立刻红（拿到 10%，也就是「进度退回去」）；改回 `rowid` 后全绿。一条不会因为改回旧实现而变红的用例，只是说明了当前实现而已。

**验收**：全量 **152 文件 / 1021 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.78 另外两处「取最近一条」：耗时与诊断包的事件窗口（2026-12-04，第七十九轮）

上一轮只修了 `readProgress`。同类写法还有两处，各自坏法不同。

### 一、`readTimings` 也按时间戳倒序

`kind IN ('succeeded','failed') ORDER BY created_at DESC, rowid DESC LIMIT 1` —— 同样的时钟回拨问题，后果是**卡片上显示的耗时来自另一条终态事件**（比如重试前那次失败）。改为 `ORDER BY rowid DESC`。

用例：先写 `failed`（`10:00:05`，100ms/10ms），再写 `succeeded`（`10:00:01`，200ms/20ms）→ 必须读到 200/20。**注入式反证**：把排序改回 `created_at DESC`，这条立刻红。

另加一条：终态事件里没有 `timings` 时返回 `null`，**不给 0ms**——`0ms` 会被读成「瞬间完成」，那是另一种撒谎。

### 二、诊断包拿错了 200 条

```sql
ORDER BY created_at ASC, rowid ASC LIMIT 200
```

`LIMIT` 跟升序一起用，取到的是**最早**的 200 条。而诊断包是为**出问题的长任务**准备的：跑得最久的那个任务，恰恰会把 `failed` 与最后的进度挤出窗口——导出的文件里全是开头的 `created`、`claimed`。

改为 `ORDER BY rowid DESC LIMIT 200` 再 `.reverse()`：**最后** 200 条，呈现仍按写入顺序。

原来的用例 `事件按时间升序，且限制在 200 条以内` 是照着旧实现写的（它喂的时间戳本身回绕，只断言「按时间戳排序」）。已改成断言真正想保证的事：插入 260 条 → 保留 `i=60..259`，即最后 200 条，`percent` 恰好是连续递增的 200 个值。

### 顺带确认的一致性

诊断包的 `lastStage` 用 `[...events].reverse().find(kind === "progress")`。事件现在按写入顺序返回，它和 `readProgress`（`rowid DESC` 取一条）口径一致——界面显示阶段与诊断包阶段不会再打架。

**验收**：全量 **152 文件 / 1023 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.79 事件序列号：同毫秒的先后只能靠 `seq`（2026-12-04，第八十轮）

`recordEvent` 的时间戳来自调用方，同一次 `executeDeliveryJob` 里几乎所有事件共享同一个 `now`。诊断包按 `at` 展示时，用户会看到四五条「同一秒」——**看不出哪一步在前**，`created → claimed → progress → failed` 的顺序全靠猜。

不用改时间戳（那是伪造时序），而是把 `rowid` 带出来当序列号：

- `DeliveryDiagnosticsEvent` / `DeliveryDiagnosticsDto.events[]` 新增 `seq: number`；
- 查询加 `SELECT rowid AS seq, …`，映射时带出，**窗口截断不重新编号**（`seq` 是它在整张事件表里的位置，不是「这次返回的第几条」）。

用例两条：

| 场景 | 断言 |
| --- | --- |
| 同毫秒写 4 条（created/claimed/progress/succeeded） | 4 条的 `at` 完全相同（集合大小 1），`seq` 严格递增且互不相同 |
| 连写 5 条后再取窗口 | `seq` 差值 = 条数 − 1，说明是连续的真实序列 |

第一次跑这条用例时它红在「集合大小应为 1、实际 3」——因为 `seedJob` 里 `startDelivery` 已经写过 `created`/`claimed` 事件，时间戳不同。改成只取我插入的那 4 条（按 payload 里的标记过滤），断言的才是要证明的事。

**为什么不做成展示层的「第 N 步」**：诊断包是 JSON，消费方不只是界面；`seq` 是事实，`第 3 步` 是渲染选择，后者留给界面。

**验收**：全量 **152 文件 / 1025 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.80 把事件表读成人话：卡片上的「时间线」（2026-12-04，第八十一轮）

上一轮把 `seq` 带进了诊断包。它落在 JSON 里只能我们自己看——而失败时用户的第一句追问是「它到底走到哪一步」。让他先导出 JSON 再自己打开找，等于把我们的工作交给他。

新增 `src/renderer/src/lib/delivery-timeline.ts`：

- `describeDiagnosticEvent(event)`：`progress` 带阶段与取整百分比（缺百分比只说阶段，不编 0%）、`failed` 带错误码、`retry_scheduled` 带第几次、`created` 带目标、**未登记的 kind 原样显示**（吞掉新的 kind 会让新加的事件在界面里消失）；
- `timelineLines(events, { limit })`：按 `seq` 排序取最后 N 条，**编号取 `seq` 相对位置**——截断窗口后下标会从 1 重来，那会把「第 87 步」显示成「第 1 步」。

卡片（`DeliveryJobCard.tsx`）在 `failed` / `cancelled` 时出现「时间线」按钮；面板 `loadTimeline` 调 `muxi:delivery:diagnose` 取事件并渲染成 `第 N 步 · 交付失败：ffmpeg_exit` 的列表，点「收起」清空。

**为什么复用 `diagnose` 而不是新开 channel**：诊断包里的 `events` 就是这份数据，再开一个 channel 意味着两处窗口大小、两处排序、两套 DTO。展示层只做「读成人话」，取数走已有入口。

**验收**：全量 **153 文件 / 1035 用例 PASS**（`delivery-timeline` 10 例 + 卡片渲染新增 2 例）；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.81 步与步之间的间隔：卡点常在中间，不在最后（2026-12-04，第八十二轮）

时间线回答了「先后」，还答不了「为什么等了这么久」。错误码说的是**结局**，而用户真正经历的是**等待**。

`timelineLines` 现在给每一行带 `gapMs` 与 `slow`：

- 间隔按 `at` 计算，**先算完整序列再截窗口**——否则截断后的第一条会显示「没有上一步」，而它可能恰恰是最慢的那一步；
- **时钟回拨给 `null` 而不是负值**：负间隔会被读成「瞬间完成」，是另一种撒谎；不可解析的时间戳同样给 `null`；
- `slow` 阈值默认 `SLOW_STEP_MS = 10_000`，可注入（测试不绑魔数）。

面板只在 `gapMs ≥ 1000` 时显示 `（+4.2s · 偏慢）`：亚秒级间隔全是噪音，写满每行反而看不出异常。

用例 6 条，其中两条是这一轮的关键：

| 场景 | 断言 |
| --- | --- |
| `claimed` → 31 秒后第一个 `progress` → 200ms 后 `failed` | 慢的是**中间那一步**，不是失败那一步 |
| 截断到 2 条 | 第一条（真第 2 步）仍带 20s 间隔且 `slow=true` |

**验收**：全量 **153 文件 / 1041 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.83 历史耗时基准：把「31 秒」变成「平时的 3.9 倍」（2026-12-04，第 83 轮）

**问题**：诊断包会告诉你这次端口用了 31 秒。这句话没有参照系。绝对阈值（比如「超过 10 秒算慢」）在两台机器上含义相反：快的机器上它从不报警，慢的机器上它每条都报警。用户真正要判断的是「对这台机器、这个素材集，这次是不是异常」。

**做法**：`src/main/services/delivery-baseline.ts`。

| 导出 | 语义 |
| --- | --- |
| `MIN_BASELINE_SAMPLES = 3` | 少于 3 次成功交付就不下结论 |
| `SLOW_RATIO = 1.5` | 达到中位数 1.5 倍判「偏慢」 |
| `timingBaseline({ projectId, target, sampleSize = 10, excludeJobId? })` | 同项目、同目标最近若干次**成功**交付的 `portMs`/`qaMs` 中位数 |
| `compareToBaseline(valueMs, baseline)` | 给出 `ratio` 与 `verdict: normal \| slow \| unknown` |

三条判定：

1. **样本不足不说谎**：`samples < 3` 时 `sufficient: false`、中位数 `null`。拿 1 次样本当中位数，会让第一次交付永远等于「正常」。
2. **排除当前任务**：`excludeJobId` 由诊断包调用时传入 `row.id`。否则「这次很慢」会把自己的耗时算进基准，把异常稀释掉。
3. **负耗时不是「很快」**：`valueMs < 0`、无基准、中位数 ≤ 0 一律 `unknown`。写成 `normal` 会让坏数据看起来健康。

**落点**：诊断包里新增 `baseline` 字段（`DeliveryDiagnosticsDto.baseline` 同步）。这样「31 秒」在 JSON 里就带着参照：`{ samples: 7, medianPortMs: 8000, sufficient: true }`，用户自己就能算出 3.9 倍，不需要我们在文案里猜一个阈值。

**验收**：`tests/delivery-baseline.test.ts` 8 例；`tests/delivery-diagnostics.test.ts` 加 2 例（样本不足 → `sufficient: false`；三次成功后 `medianPortMs: 6000` 且不含当前任务）。全量 **154 文件 / 1051 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**过程中修掉的两个自己的错**：测试 seed 直接插 `delivery_jobs` 时给了不存在的 `edit_plan_id`，被外键拦住（必须先 `createEditPlan` 拿真 id）；`compareToBaseline(-1, …)` 原本返回 `normal`，因为只判了 `Number.isFinite`。

## 25.84 任务卡上的耗时带上参照系（2026-12-04，第 84 轮）

**问题**：第 83 轮把基准算出来了，但它只躺在诊断包 JSON 里。任务卡上仍然写着「用时 31.7s」，用户得去导出诊断包、翻到 `baseline` 字段、自己做除法。算出来不显示，等于没算。

**做法**：

| 层 | 落点 |
| --- | --- |
| 主进程 | `muxi:delivery:baseline`（`{ projectId, target }` → `TimingBaseline`），channel 面 21 → 22 |
| preload | `delivery.baseline(input)`；`DeliveryBaselineInput` 进 `src/preload/ipc-contracts.ts` |
| 共享 DTO | `TimingBaselineDto`（诊断包与卡片共用同一个形状） |
| 渲染层 | `src/renderer/src/lib/delivery-timings.ts`：`formatMs` / `baselineNote` / `timingLine` |
| 卡片 | 「已完成 · 14:03 · 交付 31.2s · 检查 480ms · 平时的 3.9 倍（偏慢）」 |

**四条措辞规则**：

1. 没有基准写「还没有可比的历史」，**不省略这一句**——省略会让人以为这台机器的耗时本来就该这么长；
2. 达到中位数 1.5 倍写「（偏慢）」，不到一半写「（偏快）」，中间写「与平时接近」；
3. 完全没有测量值（`portMs` 缺失）返回 `null`，由调用方写「（无耗时记录）」，不写 `0ms`；
4. 基准随队列刷新（新任务成功会改变中位数），读失败保持上一次的值——基准是辅助信息，不该把面板顶成错误态。

**验收**：`tests/delivery-timings.test.ts` 9 例（`formatMs` 边界、3.9 倍、偏快、接近、无基准、非法值、缺 `qaMs`、缺 `portMs`）；`tests/delivery-ipc.test.ts` channel 面 22；`tests/ipc-input-lock.test.ts` 与新 channel 同步（`baseline: true` 入锁表，`muxi:delivery:baseline → "baseline"`）。全量 `npx vitest run` 通过；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**这一轮暴露的守卫价值**：加一个 channel 触发了三道既有守卫报错——channel 面计数（21→22）、入参锁映射（`DELIVERY_CHANNEL_LOCK_KEYS` 缺一行就红）、`global.d.ts` 的命名空间方法。它们不是阻碍，是提醒「新 channel 要在四处同时落地」，正是第 52 轮 `preflight` 丢失的那种错。

## 25.85 没有进度时的剩余时间：用历史中位数，并标明来源（2026-12-04，第 85 轮）

**问题**：`estimateRemainingMs` 只在进度 ≥ 5% 时给值——这个克制是对的（2% 会把误差放大十几倍）。但交付**最需要「还要等多久」的时刻，恰恰是前 5%**：用户刚点下「开始交付」，进度条空着，既没有比例也没有参照，只能盯着看。

**做法**：新增 `estimateRemaining({ elapsedMs, percent, baselineMedianMs })`，返回 `{ ms, source, exceeded }`，`source ∈ progress | baseline | none`。

| 情形 | 结果 |
| --- | --- |
| 进度 ∈ [5%, 100%) | 走本次比例，`source: "progress"` |
| 进度 < 5% 或缺失，且有可用中位数 | `中位数 - 已用`，`source: "baseline"` |
| 已用 ≥ 中位数 | `ms: 0`、`exceeded: true` |
| 进度 ≥ 100% | 不预测（那是「该出结果了」，不是「还剩 0」） |
| 中位数缺失/≤0/NaN，或已用时间缺失 | `source: "none"`，不硬算 |

**为什么必须带 `source`**：两个数字的可信度不同。来自本次比例的是「这台机器正在跑这个任务」的证据；来自历史中位数的是「这机器平时跑这类任务」的常态，不谈本次速度。界面据此加后缀「（按历史中位数）」，用户才知道该不该信。

**卡片的三种措辞**：`约剩 6 秒`（progress）、`约剩 29 秒（按历史中位数）`（baseline）、`已超过平时用时`（exceeded）。第三种尤其要紧——剩余 0 秒若照字面显示，会让人以为马上出结果，而真相是这次比平时慢。

**验收**：`tests/delivery-time-boundaries.test.ts` 新增 7 例（进度优先、<5% 回退、无进度但有基准、超时标记、100% 不预测、中位数不可用、已用缺失）；`tests/delivery-panels.render.test.ts` 与 `delivery-timings` 仍全绿。全量 **154 文件 / 1059 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.86 交付历史统计：这条方案到底稳不稳（2026-12-04，第 86 轮）

**问题**：`delivery_jobs` 里有全部历史结果，界面只显示「最近 40 条」。用户要判断「这条方案该不该继续投入」，得自己数：「交过 12 次，成功 9、失败 2、取消 1」——这本来是一条 SQL 就能给出的事实。

**做法**：`src/main/services/delivery-stats.ts` 的 `deliveryStats({ projectId, editPlanId?, target? })` → `{ total, byStatus, decided, successRate, medianPortMs }`，走 `GROUP BY status`；IPC `muxi:delivery:stats`（channel 面 22 → 23）；面板在标题栏显示 chip：`交付 12 次 · 成功 9 · 失败 2 · 取消 1 · 成功率 82%`。

**三条口径（刻意写死，避免各处各算一套）**：

1. **`cancelled` 不计入分母**。用户主动取消不是失败；否则「反复改一版就取消」会把一条正常方案压成低成功率，反而误导「该放弃它」。
2. **分母是 `succeeded + failed`，少于 3 次时 `successRate: null`**，界面写「样本不足（1 次判定）」。`1/1` 是 100%，但它说明的是运气，不是稳定性——把它显示成 100% 比不给数字更糟。
3. **一次判定都没有时**写「还没有判定过成败」，与「样本不足」区分：前者是全都取消/在跑，后者是数据不够。

**色调分档**：≥90% 绿、≥60% 黄、其余红、`null` 中性。中性不是「正常」，是「不下结论」。

**验收**：`tests/delivery-stats.test.ts` 6 例（样本不足、取消不进分母、进行中只进 total、按计划/目标过滤、中位数、空库）；`tests/delivery-stats-view.test.ts` 6 例（统计行措辞、样本不足、全取消、无任务不出行、零项不写噪音、色调分档）。全量 `npx vitest run` 通过；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**被自己的用例纠正过一次**：`planA` 上还有一个 `jianying` 目标的任务，我按「只算 mp4」写了断言，实际 `decided` 是 4 不是 3。过滤条件是显式传入的，测试里没传就不该假设——断言跟着实现事实改。

## 25.87 环境健康快照：把「没查过」和「一切正常」分开（2026-12-04，第八十七轮）

**问题**：预检是按钮，不是状态。用户点完看到一片绿，关掉面板、吃个饭、插拔一次移动硬盘，回来时那片绿已经不再代表任何东西——但界面还是绿的，因为面板只在打开时请求一次。反过来，一个从没点过预检的用户看到的也是同一个中性面板，他无法区分「没检查」与「检查通过」。

**做法**：`src/main/services/delivery-health.ts` 按项目缓存最近一次预检结论（进程内，不落库），`healthFor(projectId, { now?, staleMinutes? })` 派生四态：

| 状态 | 条件 | UI |
| --- | --- | --- |
| `unknown` | 本次会话没查过 | 「环境未检查」+ neutral |
| `blocked` | 有 `fail` | 「环境有问题（等 N 项）」+ danger，detail 摆第一条失败 |
| `stale` | 无 fail 但超过 30 分钟 | 「环境结论已过期」+ warning，detail 带「上次检查 N 小时前」 |
| `ready` | 无 fail 且在阈值内 | 「环境可用」+ mint，带提醒数与年龄 |

三条判定规则（都有对应用例）：

1. **`blocked` 优先于 `stale`**：坏消息不会随时间变好。过期只适用于「当时是好的」。
2. **`unknown` 绝不渲染成 `mint`**：沉默不是保证。面板首次打开就是 neutral 的「环境未检查」，点过预检才可能变绿。
3. **`ageMinutes` 是 `number | null` 而不是 `number`**：`checkedAt` 不可解析时给 `null`，让 UI 说「检查时间未知」，而不是编一个 0。时钟回拨同样夹到 0，不出现负数。

**接线**：`muxi:delivery:preflight` 处理器在算完快照后顺手 `rememberProjectPreflight()`——用户点过一次预检，就不该为了看环境状态再点第二次；新增 `muxi:delivery:health`（channel 面 23 → 24）供面板挂载时读取，`runPreflight()` 成功后立即 `loadHealth()` 刷新。渲染层 `src/renderer/src/lib/delivery-health-view.ts` 的 `healthChip()` 只负责措辞，`ageText()` 把分钟数说成人话（<1 分钟「刚刚」、<48 小时按小时、之后按天）。

**取舍**：刻意不落库。环境结论的价值在于「这次会话里，本机的草稿库/磁盘/CLI 此刻是什么样」；进程重启后磁盘可能已经变了，把旧结论持久化只会让下一次启动显示一个更旧的绿灯。要长期趋势有 `delivery_events`，不该靠这张快照。也刻意不把 `stale` 做成自动重新预检：预检会拉起 `capcut` CLI 并扫草稿库，不能在面板挂载时偷偷跑。

**验收**：`tests/delivery-health.test.ts` 8 例（unknown/ready/blocked/stale、阈值注入、`checkedAt` 不可解析、按项目隔离、时钟回拨）+ `tests/delivery-health-view.test.ts` 6 例（四态措辞、多失败计数、`ageText` 边界与非法值）。`muxi:delivery:health` 进 `tests/delivery-ipc.test.ts`（channel 面 24）、`ipc-input-lock`、`SPEC §15.1` 自动生成的入参表。全量 **158 文件 / 1085 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.88 队列头一句话：把 12 个失败归到同一个原因上（2026-12-04，第八十八轮）

**问题**：队列行回答「这一条为什么停」，但一次环境变化会让十几条同时失败。用户看到的是 12 行红字，每行都写着 `capcut_unsupported_library`，却没有任何地方告诉他「这些是同一件事」以及「修哪里」。更糟的是相反情形：环境已经修好了，队列里还留着昨天的失败，用户会以为环境仍然坏着，或者反过来，去修一个其实没坏的环境。

**做法**：`src/renderer/src/lib/delivery-queue-health.ts` 把失败件的错误码归到预检的检查 id 上，再与最近一次健康快照对齐：

| 错误码 | 归到检查 | 依据 |
| --- | --- | --- |
| `capcut_unsupported_library` | `draft_library` | 草稿库不满足适配器前置（5.9.x 种子、可读） |
| `capcut_spawn_failed` | `capcut_cli` | CLI 起不来 |
| `disk_full` | `disk_space` | 磁盘余量不足 |
| `source_missing` / `source_hash_mismatch` | `sources_present` | 素材不可读或指纹不符 |
| `io_transient` | `mp4_output_writable` | 输出目录写不进 |

`environmentFailures(jobs)` 按检查 id 分组计数并排序，`queueHealthLine({health, jobs})` 出四种话术：

1. **`blocked`** → danger：「环境有问题：N 项」+ 第一条失败详情 + 「队列里 M 个失败与它同源」；若同源为零，明确写「与队列里的失败没有直接对应」——**不硬套**。
2. **`unknown`** → warning 且只说「可能」：「环境未检查 · N 个失败可能与环境有关」，给「先跑一次预检再重试」。没有证据就不下结论。
3. **`stale`** → warning，带「上次检查 1 小时前」并要求重新预检；若队列里还有环境类失败，一并说清。
4. **`ready`** → 只在有历史失败时出现，且是**反向**结论：「当前环境检查通过——这些失败不是当前环境造成的，更像是当时的瞬时问题，可以直接重试」。避免用户去修没坏的东西。

**取舍**：没有对应检查 id 的码（`spec_invalid`、`ffmpeg_exit` 等）不参与归因。归因表是**白名单**而不是猜测：说错原因比不说原因更贵。整行在没有可说的话时返回 `null`（`ready` 且无环境类失败、`unknown` 且无环境类失败），队列不额外占高度。

**验收**：`tests/delivery-queue-health.test.ts` 9 例（分组排序、成功件不计、四态话术、blocked 同源/不同源、ready 反向结论、安静情形）。接线时队列组件接收 `health` 并在统计行上方渲染 chip + 一句 detail（`data-testid="queue-health"`）。全量 **159 文件 / 1094 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**顺带修掉的一处测试缺陷**：`tests/delivery-health.test.ts` 的「按项目分别缓存」用了默认 `now`（真实时钟）去比对固定的 `checkedAt`，白天跑绿、晚上跑红——它测的其实是「记录 8 小时后过期」，而不是「按项目隔离」。已改为显式传 `now`，并留下注释说明为什么必须传。

## 25.89 「哪个错误码属于哪个环境项」只写一次（2026-12-04，第八十九轮）

**问题**：上一轮我在渲染层写了一张「错误码 → 预检检查 id」的表，用来把队列里十几个失败归到同一原因上。但那其实是**领域知识**，不是展示细节：诊断包同样需要它（「本次失败的环境归因」），将来的统计/告警也需要它。抄两份的后果很具体——新增一个环境类错误码时只有一处知道，于是队列头说「这些失败与环境无关」，而诊断包说「环境：草稿库」，两边结论互相矛盾，用户只能更迷惑。

**做法**：`src/shared/delivery-environment.ts` 作为唯一来源，导出

- `EnvironmentCheckRef { id, label }`；
- `environmentCheckForCode(code): EnvironmentCheckRef | null`（白名单，未收录的码返回 `null`）；
- `codesForEnvironmentCheck(checkId): string[]`（反查：某个环境项坏了会怎么表现）。

映射 6 条：`capcut_unsupported_library → draft_library`、`capcut_spawn_failed → capcut_cli`、`disk_full → disk_space`、`source_missing`/`source_hash_mismatch → sources_present`、`io_transient → mp4_output_writable`。渲染层 `delivery-queue-health.ts` 删掉自己的两份常量改为引用；主进程诊断包新增 `environment`（本次任务的归因）与 `lastPreflight`（本项目最近一次预检结论与年龄，来自 `healthFor`）。

**为什么不把整张表塞进 `delivery-ipc.ts`**：那里是**线上契约**（IPC/DTO），表的一致性是产品判断而非传输格式。契约文件每加一个字段都要同步 preload 与 `global.d.ts`，而这张表只在两端内部使用；分开放，改归因不带契约变更，改契约不碰归因。

**测试里的两条硬约束**：

1. `codesForEnvironmentCheck("sources_present")` 必须返回 `["source_hash_mismatch", "source_missing"]`——反查要稳定顺序，否则 UI 上错别字级别的抖动会被当成回归；
2. `tests/delivery-environment-map.test.ts` 用 `DELIVERY_ERROR_CODES` 反向校验：表里出现的每个码都必须是真实错误码，且环境类码不少于 6 个。前者防重命名后表悄悄失效，后者防有人误删归因。

**验收**：`tests/delivery-environment-map.test.ts` 4 例 + `tests/delivery-diagnostics.test.ts` 新增 3 例（`ffmpeg_exit` 不归因 / 草稿库被拒归到 `draft_library` 且带出 `blocked` 与 `ageMinutes: 10` / 没查过预检时 `lastPreflight` 是 `unknown` 且 `ready: null`）。全量 **160 文件 / 1101 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.90 诊断摘要：先给四行结论，再给文件（2026-12-04，第九十轮）

**问题**：诊断包已经把环境归因、预检结论、数据自洽、历史基准、事件时间线一次带齐，但界面上只有一个「导出 JSON」。排障时第一个动作不该是「下载文件再翻」——那等于把我们的分析工作交给用户。反过来，直接把 JSON 平铺进面板也不对：五块结构、几十个字段，人眼读不动。

**做法**：`src/renderer/src/lib/delivery-diagnostic-summary.ts` 的 `diagnosticSummary(diagnostics)` 把诊断包压成固定四行，顺序即排查顺序：

| 行 | 回答 | 取值 |
| --- | --- | --- |
| 环境归因 | 这次怪哪个环境项 | 有归因 → `草稿库（draft_library）` + danger；无 → `与环境无关（ffmpeg_exit）` + neutral |
| 当前环境 | 现在还好吗 | `有问题 N 项 · 20 分钟前` / `结论已过期 · 2 小时前` / `可用 · 刚刚` / `未检查` |
| 数据自洽 | 数据本身对不对 | `没有发现问题` / `N 处不一致` |
| 耗时 | 这次比平时慢多少 | `60s · 平时 31s（1.9 倍）`；样本不足 → `还没有可比的历史` |

四条规则：

1. **非环境类失败必须写「与环境无关」**，而且带上错误码。只写「—」会让用户去翻环境，写清楚他能立刻转向。
2. **`未检查` 与 `正常` 分开**。没有预检快照就是 neutral 的「未检查」，不借用绿色。
3. **样本不足不给倍数**。`sufficient: false` 时只报绝对秒数 + 一句「还没有可比的历史」，宁可少说一个数字。
4. **缺起止时间不编 0 秒**。`startedAt`/`finishedAt` 不全或倒序（时钟回拨）时写「没有完整的起止时间」。

**接线**：新增 `DeliveryDiagnosticSummary` 组件（只排版，判断全在 lib 里，便于单测）。面板原「时间线」按钮共用一次 `muxi:delivery:diagnose` 调用，同时把结果存进 `diagnostics` state 并渲染摘要；收起摘要不影响已展开的时间线，反之亦然——两者回答的是不同问题（「怪什么」与「怎么走到这一步」）。

**取舍**：摘要不做成「自动展开」。失败卡片已经足够长（错误行、检查失败项、证据、重试按钮），再自动插四行会把真正要点的按钮挤出视口。摘要走「点一下才有」的路径，和「诊断包」并列。

**验收**：`tests/delivery-diagnostic-summary.test.ts` 8 例（环境归因两态、未检查、审计不一致、样本不足、1.9 倍与 tone、缺起止时间、四行顺序）+ `tests/delivery-diagnostic-summary.render.test.ts` 1 例（渲染出四行标签与收起入口）。全量 **162 文件 / 1110 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.91 按原因聚合失败：从「12 行红字」到「先修哪一个」（2026-12-04，第九十一轮）

**问题**：队列按时间排，同因失败会散落各处。20 条交付里 12 条挂了，用户要一行行读才能得出「其中 9 条是同一个草稿库问题」。而这恰好是最该一眼看到的结论——因为它意味着**修一次就能全好**。

**做法**：`src/renderer/src/lib/delivery-failure-breakdown.ts`

- `failureBreakdown(jobs)`：只为 `failed` 归组，键的优先级是「环境项 → 错误码 → `unknown`」。环境项来自上一轮的单一来源 `shared/delivery-environment.ts`，所以 `capcut_unsupported_library` 与 `source_hash_mismatch` 会分别落到草稿库、素材可读，而 `ffmpeg_exit` 单独成组。
- 排序：数量降序 → **可修的（环境类）优先** → 按分组键（不是本地化标签）升序。用键排是因为标签会随语言/ICU 版本变化，而排序结果必须是稳定的，否则每次升级界面顺序都跳。
- `breakdownLine(groups)`：一类时「2 个失败，全部是磁盘余量」；多类时「3 个失败，其中 2 个是磁盘余量，另有 1 个其它原因」——先说主因，再说其余。
- `toggleGroupFilter` / `filterByGroup`：点 chip 只看这一类，再点取消；筛选态下显示「显示全部（N）」。

**界面**：队列头上方多一行——一句话 + 可点击 chip（环境类用 warning 色、非环境类用 danger 色，`title` 说明「修一次就全好」还是「只能逐条排查」）；未选中的 chip 降到 0.55 透明度，让当前筛选一目了然。

**取舍**：`unknown`（失败但没有错误码）单独成组而不是并入「其它」。它能被数出来，就说明有路径没设置 `error_code`——这是要修的缺陷信号，不该被平均掉。

**验收**：`tests/delivery-failure-breakdown.test.ts` 6 例（归组与计数、`unknown` 不被吞、同数量排序、汇总一句话、toggle、筛选）+ `tests/delivery-queue.render.test.ts` 新增 3 例（chip 与一句话、筛选后只渲染该类并给「显示全部」、无失败不显示聚合行）。第一次跑红了两处，都是我写的期望与实现不一致——排序期望漏了「可修优先」，断言用 `groups[1]` 的位置写法也太脆，已改成按键查找。全量 **163 文件 / 1119 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.92 整批派生 CEP：一条坏掉不拖累其余（2026-12-04，第九十二轮）

**问题**：一个批次里 20 条方案，要逐条进面板、选批次、选方案、点「生成」20 次。这不是「操作繁琐」，而是**这活没人干**：人会在第 3 条就放弃，于是整批只有 3 条有 CEP，其余 17 条永远停在「未生成」。

**做法**：`createEditPlansFromBatch({ batchId, createdBy })` 遍历该批 `variants`，对 `status ∈ {ready, approved}` 的方案各调一次 `createEditPlanFromVariant`，返回 `{ created, skipped, failed }`。

**三个刻意选择**：

1. **不整体事务**。19 条好、1 条缺素材时，用户要的是那 19 条落库，而不是回滚成 0 条让他猜是哪条坏。每条 `createEditPlan` 自己仍是原子的，单条失败进 `failed` 并带 `code`/`message`，批次继续。
2. **幂等靠跳过，不靠覆盖**。该方案已有 `draft`/`validated`/`locked` 的版本时跳过，`detail` 里写清「已有可用版本 `plan_xxx`，如需改内容请在该版本上『重生成』」。否则批量点两次就多出 20 条没人交付的空版本，而 `plan_version` 又是项目级计数，链头会被撑爆。
3. **未就绪不是失败**。`draft`/`rejected` 等状态的方案进 `skipped` 且 `reason: \`variant_not_ready\``，措辞是「方案状态是 draft，只有 ready/approved 才批量派生」；把它们算成 `failed` 会让用户去修一个根本没错的东西。

**界面**：入口行加「整批生成」按钮（`Layers` 图标），结果一句话说清三件事——「生成 5 条；跳过 14 条（已有可用版本）；失败 1 条：source_missing 素材不可用」。成功时自动选中第一条新建的计划。

**证据**：`tests/edit-plan-batch.test.ts` 6 例（按创建顺序生成、已有版本被跳过并指路、未就绪不算失败、坏一条不拖累其余、素材不可用报 `source_missing`、批次不存在返回空结果）；`tests/delivery-ipc.test.ts` channel 面加 `muxi:editPlans:createFromBatch`（25 个契约 channel + 1 宿主扩展）；`tests/spec-ipc-fields.test.ts` 校验 §15.1 表行与 schema 一致。

**踩到的两个测试事实**：`variant_segments` 没有 `created_at` 列；`assets.source_path` 必须是绝对路径（否则 `relativeMediaPath` 判「素材不在项目目录内」→ `spec_invalid`）——测试 fixture 写相对路径时，症状是「派生永远失败」，而不是路径相关的报错。

### 25.93 `rejected` 要带理由：把 `plan.checks` 放到表格行里（2026-12-04，第九十三轮）

**问题**：状态 chip 只说「rejected」。用户看到它有三条路——点「校验」重跑一遍（对 `batch_duration_window` 这种「方案本来就超预算」的失败不会给出任何新信息，只是多一次往返）、换一条方案重来（把本来能修的片段丢掉）、或者干脆去翻诊断包。而真正的答案**已经随着计划一起返回**在 `plan.checks` 里，只是界面上没人展示。

**做法**：`planBlockers(plan)` 取 `status === 'fail'` 的检查（`warn` 不算阻断——素材尺寸被缩放过不该拦交付）；`blockerLine(plan)` 生成一行「`batch_duration_window`：90000ms 超出 [30000, 60000]（共 2 项）」，多项时带总数，避免用户以为只有一条；`planNeedsAttention(plan)` 只对 `rejected`/`draft` 返回真。表格的状态单元格在该函数为真时多渲染一行小字，`title` 里给出全部阻断项（`id [level] message` 逐行）。

**三个边界**：

1. `draft` 没有检查记录时不写「没有原因」，而写「尚未校验（点『校验』看原因）」——「没有阻断项」与「还没有人检查过」是两件事，混成一句会把未校验读成通过；
2. `validated`/`locked` 即使带 warn 也不显示这行小字：它们是正常可交付状态，再提示就是噪音；
3. `superseded` 不提示：历史版本的「为什么失败」不影响今天该做什么。

**证据**：`tests/plan-blockers.test.ts` 7 例（只挑 fail、无检查项、单项与多项措辞、四个状态是否需要提示）。全量 **165 文件 / 1132 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS（3.06s）。

### 25.94 片段来源表：交付成功后要能核对「这一段是哪条素材」（2026-12-04，第九十四轮）

**问题**：交付成功后卡片说 succeeded，用户想核对的是「成片第 2 段到底用了哪条素材的哪一段」。这个信息在 `plan.spec.segments`（`assetId`/`srcInMs`/`srcOutMs`/`continuity`/`audioMode`）与 `plan.spec.sources`（`assetId` → `relPath`）里齐备，界面却没有任何入口——只能回方案页用肉眼对照。

**做法**：`segmentRows(plan)` 把 spec 解析成行（序号、角色、素材文件名、源区间、连续性、是否静音），`segmentSummary(table)` 给一句话概况；面板在选中计划后、片段编辑器上方渲染只读表。

**四个刻意的取舍**：

1. **不信任 spec 形状**。DTO 里 `spec` 是 `Record<string, unknown>`，可能来自旧 schema 或手工写入。解析失败的行计入 `unparsed` 并在概况里说「N 段无法解析」——静默丢行会让人以为计划只有两段。
2. **引用不到的素材仍然出行**，标「（来源未知）」并用 id 前 12 位加省略号兜底。删掉这一行等于隐藏「这条计划引用了已不存在的素材」这个事实。
3. **缺省字段给保守值**（`body` / `hard_cut` / `source`）：宁可显示成「硬切 + 原声」，也不显示成空白让人以为数据坏了。
4. **概况为空时返回 `null` 而不是「0 段」**，界面上写「这个计划还没有片段」——`0 段` 读起来像解析失败。

**证据**：`tests/plan-segments.test.ts` 9 例（排序与文件名翻译、缺来源标记、非法区间计数、缺省值、spec 非对象不抛错、两种概况措辞）。全量首跑有 2 个 workflow 用例并行超时（`自动调度执行` 8441ms、`workflow stage invalidation` 5998ms），`--no-file-parallelism` 复跑分别 16/16 与 26/26 全 PASS——仍是既有的负载抖动，不是本轮改动。渲染层其余用例 **165 文件全过**；`tsc -b --noEmit` 0 error；`npm run build` PASS（3.03s）。

### 25.95 段级微调：挪 0.5 秒，而不是让人算毫秒（2026-12-04，第九十五轮）

**问题**：段级编辑器只能整条保存，「第 2 段多留 0.8 秒」要人肉算出新的 `srcOutMs` 再改数字。区间是毫秒，少打一位就是 8 秒——这类改动的失败方式（交付后才发现某段短了一截）比错误本身更贵。

**做法**：`nudgeOutPoint(segments, index, deltaMs)` 只改该段出点，步长固定 500ms；边界直接照抄服务端 `[MIN_SEGMENT_MS=500, MAX_SEGMENT_MS=480000]`，界面不会允许做出必然被 L2 拒掉的草稿。返回 `{segments, applied, reason}`：`applied` 是**实际**生效的偏移，夹取时与请求值不同；`reason ∈ ok|min_duration|max_duration|out_of_range`。

**三个刻意选择**：

1. **夹取而不是拒绝**。段长 700ms 时点「−0.5s」，正确结果是 500ms（`applied: -200`），而不是「操作无效」。只有已经贴在下限时才 `applied: 0` + `min_duration`——这两种情况在界面上含义不同：一种是「照做了但没做满」，一种是「已经到底了」。
2. **纯函数、不改入参**。编辑器拿返回值替换草稿，基线 spec 永远不动；测试可以直接断言传入数组没被修改。
3. **拆接要明说**。服务端按「同素材且 `prev.srcOutMs === cur.srcInMs`」推导 continuity，所以往后挪出点会把它和下一段的「接」拆掉。`breaksJoin(segments, index)` 用同一条规则预演，界面在该行标出「拆接」——不说的话用户以为还是连贯的，交付时才发现多了一处硬切。

**证据**：`tests/plan-segment-nudge.test.ts` 10 例（只改目标段、夹到下限/上限、越界原样返回、纯函数不改入参、`breaksJoin` 的正反例）。全量 **167 文件 / 1151 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS（3.11s）。

**一处断言修正**：第一版用例把「900ms 段点 −0.5s」写成 `applied: 0`，实际是夹到 500ms（`applied: -400`）。是断言错了，不是实现错了——如果按断言改实现，用户点两次就会以为按钮坏了。

### 25.96 批次窗口要在「改之前」出现（2026-12-04，第九十六轮）

**问题**：整条链路的失败方式是「保存成功、然后不能交付」。用户挪完出点、保存成新版本，后端 L2 的 `batch_duration_window` 判它超出窗口 → 计划变 `rejected` → 交付按钮不亮。真正的错因（总时长 64.0s 超出窗口 30–60s）藏在 `plan.checks` 里，而用户以为是自己操作失败。

**做法**：`batchWindow(row)` 把 `batches.list` 的 `duration_min_sec`/`duration_max_sec` 转成毫秒窗口（缺列、非数字、上下限倒置一律返回 `null`）；`windowState(totalMs, window)` 返回 `inside|below|above|unknown` 与一句可执行的结论（「超出窗口上限 4 秒：保存后会被拒为 rejected（batch_duration_window）」）；编辑器在片段表上方画一条以**上限为满刻度**的进度条并给出 `45.0 秒 / 30 秒–60 秒`。

**三个刻意选择**：

1. **以窗口上限为满刻度**，不以「理想中位」为刻度：用户关心的是「离被拒还有多远」，不是「离平均时长有多远」。
2. **差额必须是可操作的数**（「还差 6 秒」「超出 4 秒」），不写「时长不合法」——后者只描述状态，不给出下一步动作。
3. **拿不到窗口就说不知道**（`unknown`：「这条计划没有关联批次，无法判断时长窗口」），不默认「在窗口内」。默认放行会让超限的改版看起来合法。

**数据来源上的取舍**：面板已有 `batches.list`（入口选择器在用），所以窗口从那份列表里按 `plan.batchId` 取，**不新增 IPC**。代价是：计划若属于已被删除的批次，窗口为 `null`——这正是 `unknown` 分支存在的理由。

**证据**：`tests/plan-window.test.ts` 9 例（秒转毫秒、四类脏数据、三种结论与措辞、恰好等于上下限算在内、填充比例夹取、整秒不带小数点）。全量 **168 文件 / 1160 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS（3.13s）。

### 25.97 段改动暂存：只认「同一计划 + 同一基线版本」（2026-12-04，第九十七轮）

**问题**：面板切到别的计划、或页面刷新一下，正在改的段就回滚成基线，用户得重来。

**为什么不能「存下来就恢复」**：版本链在动。用户在别处「重生成」出新的一版，基线内容就变了；此时恢复旧草稿等于把旧改动**盖在另一份内容上**——比丢改动更糟，因为它看起来像一次成功的编辑。

**规则**：`loadDraft(store, {planId, planVersion})` 只在版本号**完全一致**时返回 `restored`；不一致返回 `stale` 并**删键**（留着只会误导下次），结构不合法返回 `corrupt` 并删键，没有暂存返回 `missing`。

**四个刻意选择**：

1. **空段清单不写键**（`saveDraft` 直接删除）：否则会留下「恢复出 0 段」的怪状态——计划看着空，但其实什么都没丢。
2. **结构校验在读取侧**：暂存可能来自旧版本应用或被人改过，所以逐段验 `assetId/srcIn/srcOut/role/audioMode`，不合法的整条丢弃而不是部分采用。
3. **回到基线就清除**（`sameAsPlan` 为真时 `clearDraft`）：否则「看着没改却提示可恢复」，用户会以为有东西没保存。
4. **没有 localStorage 就整体降级**（隐私模式/测试环境），编辑本身照常可用——暂存是便利，不是前提。

**证据**：`tests/segment-draft-store.test.ts` 9 例（同版本恢复、无暂存、版本变化丢弃并删键、坏 JSON、五类结构不合法、空清单不写键、多计划互不覆盖、清除只影响该计划、四种说明文案）。全量 **169 文件 / 1169 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS（3.12s）。

### 25.98 计划行要说清「这是哪条方案」（2026-12-04，第九十八轮）

**问题**：计划行只显示 `plan_…` 前 8 位和 `v2`。想改某一段，先得知道这一行对应哪条方案，而答案是猜的——`planId` 是随机 base32，`planVersion` 是**项目级**计数（不按方案归零），两个都不能用来认人。

**做法**：`planOriginLabel({batchId, variantId, batchName, variantTitle})` 拼出「都市逆袭 · 开场打脸」；缺一个就写另一个，只有批次时写「都市逆袭 · 未关联方案」，两个都没有时区分「方案标题未加载」（还在拉）与「不是从方案派生的计划」（本来就没有）——四句话对应四种真实状态，不留空白。

**IPC 成本上的取舍**：标题来自 `batches.variants({batchId})`，只按批次拉。`batchIdsToFetch(plans, loaded, limit=3)` 只返回**本页出现且未加载过**的批次，最多 3 个——既不会每次渲染都重拉，也不会给 20 行各拉一次。拉失败时**不标记为已加载**（下次渲染重试），界面退化成「方案标题未加载」。

**一个必须守住的细节**：`mergeVariantTitles` 不允许空标题覆盖已知标题。方案标题可以被用户清空，若用空串覆盖，标题会在一瞬间消失，看起来像数据丢了。

**证据**：`tests/plan-origin.test.ts` 10 例（四种状态措辞、空白标题按缺失处理、批次去重与上限、空标题不覆盖）。全量 **170 文件 / 1179 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS（3.11s）。

### 25.99 列表的链头标记：平铺视图里也要能看出「当前版本」（2026-12-04，第九十九轮）

**问题**：`edit_plans` 是平铺表，一个方案改过三次就有三行；`getPlanChain` 能画出链，但列表本身看不出哪一行是「现在的」，用户得点进每条的 `getPlanChain` 或者靠 `plan_version` 数值猜。`superseded` 状态只说明「被取代过」，链头是「没有人取代它」——两者不等价：`draft`/`validated`/`locked` 都可能是链头。

**做法**：`EditPlanView.isHead: boolean`，由 SQL 一次算出，不在前端拼。

```ts
function supersededIds(ids: string[]): Set<string> {
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDatabase()
    .prepare("SELECT DISTINCT supersedes_plan_id AS id FROM edit_plans WHERE supersedes_plan_id IN (" + placeholders + ")")
    .all(...ids) as unknown as Array<{ id: string }>;
  return new Set(rows.map((row) => row.id));
}
```

`listEditPlans` 与 `getEditPlan` 各调用一次；`toView(row, isHead)` 带默认值 `true`，创建/校验/改版/重生成路径返回的新版本天然是链头，不需要额外查询。

**为什么按页查而不是逐行 EXISTS**：50 行一页就变成 50 次子查询；一次 `IN (...)` 是常数级。**为什么只在本页 id 上查**：本页之外的行不可能被本页的行取代（取代是单向指针），所以判定边界与分页一致。

**取舍**：`EditPlanPage` 不返回「全项目链头数」。要统计就得扫全表，而列表的职责是「这一页里谁是当前版本」；总数已经在 `total` 里。

**界面**：版本格 `v2 链头`（mint）/ `v1 历史`（muted）。**没有把链头做成默认过滤**——用户排查问题时恰恰需要看到被取代的历史版本，默认藏起来会让人以为记录丢了。

**验收**：`tests/edit-plan-head.test.ts` 4 例（被取代后旧版 `isHead=false` 且 `status='superseded'`、单取历史版本也是 false、两条独立链各有一个链头、按方案过滤时字段仍是布尔）。全量 **171 文件 / 1183 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**一个被编译器抓住的改造事故**：给 `EditPlanView` 加必填字段后，`tests/delivery-jianying-mapping.test.ts` 的工厂对象同时有 `envelope.supersedesPlanId` 和顶层 `supersedesPlanId`，我的批量替换把 `isHead` 插进了 **envelope** 里（TS2353 直接报出「envelope 没有 isHead」）。结构性对象里同名字段重复时，按字符串替换必然出错——要么用行号，要么先看上下文再替换。

### 25.100 列表里的「比上一版改了什么」（2026-12-04，第一百轮）

**问题**：上一轮给了 `isHead`——能看出哪个是当前版本，但看不出**当前版本改了什么**。要回答这个，用户得点开「对比上一版」，而那条路径要一次 IPC、一次点击，最后看到的还是同一张表。列表既然已经在屏幕上，就该顺手回答。

**做法**：`src/renderer/src/lib/plan-chain-delta.ts` 的 `planChainDeltas(plans)`，给整页每个版本算出「相对它前驱」的一行摘要：

- 分链键：`variant:<id>` → 没有方案退到 `batch:<id>` → 两者都没有则 `solo:<planId>`（**自成一链**，拿别的计划当它的上一版是错的）；
- 链内按 `planVersion` 排序，每个对比它的前驱；
- `describePlanDelta(prev, cur)` 的判定顺序：没有前驱 → `首版`；`specSha256` 相同 → `与上一版完全相同`（**sha 优先**，形状不同也不必再说）；否则比较段数与总时长，都没有变化但 sha 变了 → `片段内容有调整`。

**为什么只比段数与时长**：列表的 `spec` 是 `Record<string, unknown>`，逐字段 diff 在这里做不到准确，做不到就不要编。`片段内容有调整` 是诚实的下界——它说的是「有变化，但列表里看不出是哪一处」，点进「对比上一版」才是看细节的地方。

**一处实现细节**：`formatSeconds` 直接复用 `plan-window.ts` 的，不另写一份。第一版我在新文件里又写了一个（还不带 `.0` 的剥离），等于让两个模块对同一格式给出两种输出——lib 内部也不该有第二份实现。

**接线**：面板在 `visiblePlans` 上算一次 `chainDeltas`，计划表第二列（来源行）下面多一行 muted 小字，`title` 给全量文案。**只在当前页内算**：跨页比较要把整条链取回来，那正是「对比上一版」按钮的职责。

**验收**：`tests/plan-chain-delta.test.ts` 9 例（形状提取、无前驱、sha 优先、段数变化、时长变化、只改内容、按链排序、跨链不串、无方案无批次各成一链）。全量 **172 文件 / 1192 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**被测试纠正的 fixture**：工厂里 `variantId: overrides.variantId ?? "v1"` 会把显式传入的 `null` 兜回 `"v1"`，于是「无方案无批次」的两个计划挤进了同一条链，断言「首版」失败。`??` 分不清「没传」与「传了 null」——构造器里必须用 `"key" in overrides`。

### 25.101 交付任务带着计划的版本（2026-12-04，第一百零一轮）

**问题**：队列是平铺的，计划是分版本的。一条计划改到 v3 之后，队列里还留着 v1 的失败、v2 的取消、v3 的成功，全都长得一样——用户读到的是「同一条计划时好时坏」，而事实是「三个不同的版本各自的结局」。上一轮给计划表加了 `isHead`，队列侧却完全没有版本信息。

**做法**：`DeliveryJobView` 增两个字段，都从计划表取，不由前端拼：

```sql
SELECT
  CASE WHEN p.id IS NULL THEN NULL
       WHEN EXISTS (SELECT 1 FROM edit_plans c WHERE c.supersedes_plan_id = p.id) THEN 0
       ELSE 1 END AS is_head
FROM delivery_jobs j LEFT JOIN edit_plans p ON p.id = j.edit_plan_id
WHERE j.id = ?
```

- `planVersion: number | null`（`LEFT JOIN` 取 `plan_version`）；
- `planIsHead: boolean | null`（**计划行不存在时是 `null` 而不是 `false`**：未知不等于「不是链头」）。

**为什么由后端算**：前端手里的 `plans` 只有当前页；队列里的任务很可能属于不在页内的版本。用页面数据拼「历史版本」标记，会在翻页后突然变化——那比不标更糟。

**界面**：队列行在目标 chip 之后多一个等宽小字 `v3` / `v3（历史）` / `版本未知`，历史版本的 `title` 是「这条任务属于已被取代的版本」。**没有做「隐藏历史任务」的开关**：失败发生在一版早已被取代的计划上，恰恰说明「问题可能已经随版本修复」，这个信息不能被默认过滤掉。

**一处自我纠正**：第一版把版本标签拼进 `detail`，导致既有两个断言（`（无耗时记录）`、`排队中，尚未开始`）变红。那不是测试过时，而是我混了两件事：`detail` 讲**状态语义**，版本是**身份**。改成独立的 `versionLabel` 字段后，旧断言原样成立，队列行也拿到了可渲染的标签。

**验收**：新增 `tests/delivery-plan-version.test.ts` 3 例（任务带版本且链头为真、计划被取代后旧任务仍记版本号但 `planIsHead=false`、两个版本的任务各带各的版本号不串）；`tests/delivery-queue-lines.test.ts` 增至 14 例（`planVersionLabel` 三态 + 队列行 `versionLabel`）。全量 **173 文件 / 1197 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.102 队列行直接打开产物，不依赖「当前选中哪一版」（2026-12-04，第一百零二轮）

**问题**：产物路径只存在于任务自己的 `facts` 里，而界面只在「选中计划」的卡片上给「打开成片/打开草稿」。于是出现一个别扭的情况：v2 交付成功、计划随后被 v3 取代，用户想看 v2 的成片，得先把 v2 选中——而列表默认选中链头，v2 已经不是了。历史任务的成功产物实际上被藏了起来。

**做法**：`artifactPathOf(job)` 从**这条任务自己**的 `facts` 取路径（mp4 读 `outputPath`，剪映读 `draftPath`），队列行在尾巴上给一个 `FolderOpen` 图标按钮。

四条边界，都有用例：

1. **只认 `succeeded`**：失败件即使 `facts` 里残留路径也不给——那个文件没有过一致性检查，打开它等于替它作证。
2. **空串、错类型（数字）、`facts` 为 `null`** 一律返回 `null`，不做字符串化兜底。
3. **目标决定读哪个键**：`mp4` 只读 `outputPath`，`jianying` 只读 `draftPath`。用「有哪个用哪个」会打开另一个目标的产物。
4. **按钮不嵌套在行按钮里**：行本身原来是一个 `<button>`，再塞按钮是非法 HTML（浏览器会重排 DOM，点击目标失真）。改成外层 `<div>` 包两个并列 `<button>`：左边负责选中（`min-w-0 flex-1`），右边负责打开（`shrink-0`）。

**为什么不做成「打开最近产物」**：产物属于任务，不属于项目。按项目取最近一条会把「别的版本刚导出成功」的成片当成这条任务的产物——用户点开看到的是别人家的片子。

**验收**：`tests/delivery-queue-lines.test.ts` 增至 15 例（`artifactPathOf` 六种输入：正常 mp4、正常剪映、失败件、纯空格、错类型、`facts: null`）。全量 **173 文件 / 1198 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.103 队列里看见「兄弟目标」的结局（2026-12-04，第一百零三轮）

**问题**：双交付的两个目标是两条独立任务，平铺在队列里往往相隔很远。于是「MP4 成功、剪映失败」看起来像两条不相干的记录，用户要自己把 `plan_xxx` 尾号对上才发现是同一个版本。而它恰恰是最重要的判断：**是这个版本有问题，还是只有一个目标有问题。**

**做法**：`siblingJob(jobs, job)` 取同 `editPlanId`、另一目标、`createdAt` 最新的那条；`siblingNote` 把它翻成 `剪映 失败` / `MP4 成功` 并给语气。队列行在标题后面多一个 chip。

三条规则：

1. **只取最近一条**：同一目标可能重试过多次，旧的那次失败已经不代表现状——把它挂上来会持续制造假警报。
2. **没有兄弟任务时返回 `null`，不写「未开始」**：没开始和「从未创建」是两件事，而后者不该被包装成前者。
3. **只看同一 `editPlanId`**：计划 id 是 26 位 base32，尾号相同不属于同一条计划的概率并不为零——按 id 前缀匹配等于制造串号。

**为什么不做成「按版本聚合成分组行」**：那会重排整个队列，把「最新发生了什么」变成「版本分组树」，而队列的首要职责是时间顺序。加一个 chip 拿到同样信息的 90%，且不改变已有的阅读顺序。

**验收**：`tests/delivery-queue-lines.test.ts` 增至 19 例（取最近一条而非最早、两个方向的标签与语气、无兄弟时不注记、不同计划不串）。全量 **173 文件 / 1202 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.104 心跳过期：进程还活着、子进程已死（2026-12-05，第一百零四轮）

**问题**。崩溃恢复（§12）只在启动时扫一次 `running`/`verifying`。可更常见的故障不是主进程崩溃，而是主进程活着、ffmpeg 或 capcut-cli 卡死、被系统杀掉、或者干脆不返回。这时任务行永远是 `running`，界面永远显示「rendering 42%」，队列头被它占着，用户既看不出卡住，也无从重试——因为「重试」只对 `failed` 有效。

`delivery_jobs.heartbeat_at` 从 v30 起就在写（认领、`progress`、`settle` 三处），但**没有任何人读它**。这一轮把这条已经存在的数据接上。

**做法**。`requeueStaleDeliveries({ now?, staleAfterMs? })`：心跳超过 `STALE_HEARTBEAT_MS = 15 * 60_000` 的 `running`/`verifying` 任务退回 `queued`（`started_at`/`heartbeat_at` 清空），次数用尽的直接收敛 `failed(attempts_exhausted)`，两种情况都写 `recovered_interrupted` 事件。调度器 `tick()` 在 `retryDueDeliveries()` 之前调用它，于是窗口从「下次启动」缩到「15 分钟」。

**四条边界**，每条都有用例：

1. **本进程正在跑的绝不退回**。它们有活的 `AbortController`，心跳由 `onProgress` 续着；误退回会让同一任务被两个执行者同时写同一份产物。判定就是 `runningControllers.has(row.id)`。
2. **心跳缺失时退到 `updated_at` / `started_at` 兜底**。老行、或没跑到 `progress` 就卡住的行，心跳是 `NULL`，只认 `heartbeat_at` 会让它们永远被忽略。
3. **时间戳全坏就跳过**。`Date.parse` 给出 `NaN` 时不敢断言「过期」——退回一个也许还在跑的任务，比让它多挂一轮危险得多。
4. **退回不消耗 `attempt`**。次数只由认领事务消耗（§10.2），否则一次环境抖动会把三次机会白白烧掉一半。

**取舍**：15 分钟是拍的，不是测出来的。它要大于任何正常单条交付，又要小于用户的耐心；真正的判据应当是「同一个阶段连续 N 轮 `progress` 没有推进」，但那需要给每个阶段存上一次推进时间，属于另一件事。这一轮先给出「能自愈」这一步，阈值留给实测再调。

**验收**：`tests/delivery-stale-heartbeat.test.ts` 6 例（退回并留原因、14 分钟不动、阈值可注入、次数用尽收敛、心跳缺失的兜底、坏时间戳跳过）。全量 **174 文件 / 1208 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**遗留**：`DeliveryJobView` 还不带 `heartbeatAt`，界面目前看不到「多久没心跳」。下一步应该在队列行显示「已 12 分钟没有心跳」，让用户在被自动退回之前就知道那条任务有问题。

## 25.105 队列行显示「多久没心跳」（2026-12-05，第一百零五轮）

**问题**。§25.104 让心跳过期的任务自动退回队列，但退回发生在 15 分钟之后。在那 15 分钟里，界面只有一句「rendering 42%」——正常的渲染和死掉的子进程长得一模一样，用户唯一能做的就是干等。

**做法**。`DeliveryJobView` 带出 `heartbeatAt`（v30 就在写，之前一直没人读），渲染层 `heartbeatNote(job, nowMs, quietAfterMs)` 把它翻成一行小字：「已 12 分钟没有心跳（执行进程可能已卡住）」，队列行在细节下方以 warning 色显示，`data-testid="queue-quiet"`。

**三条规矩**（各有对应用例）：

1. **只对 `running`/`verifying` 说话**。终态任务没有心跳可言；给它们挂一句「30 分钟没心跳」是噪音。
2. **没有心跳时间戳就沉默**。写「0 秒前」会让「没有证据」看起来像「证据正常」——这正是 §25.60 起反复要避免的那种谎。
3. **阈值内沉默**。`QUIET_HEARTBEAT_MS = 2 分钟`只是「值得提一句」的门槛，与 15 分钟的退回门槛刻意不同：一个是对用户说话，一个是替用户做决定。

另外两条防御：时钟回拨（心跳在将来）按阈值内处理，不报「-3 分钟」；`nowMs` 不可解析时沉默——算不出来就不要猜。

**取舍**。没有选「进度百分比长时间不动」作为判据：百分比来自 `progress` 事件，而某些阶段（如 `capcut projects` 扫库）本来就不产生百分比，用它判断会误报。心跳是执行者按固定点刷新的，与阶段无关，更接近「还活着」这件事本身。

**验收**：`tests/delivery-heartbeat-note.test.ts` 7 例；`tests/delivery-queue-lines.test.ts` 的 `DeliveryJobViewDto` 工厂补 `heartbeatAt`。全量 **175 文件 / 1215 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

## 25.106 列表的批量回查：让代价与行数脱钩（2026-12-05，第一百零六轮）

**问题**。`listDeliveryJobs` 每行调四次单行查询（`readProgress`、`readTimings`、`readPlanVersion`、`readPlanIsHead`）。面板每 3 秒轮询一次，40 行就是 160 次 `prepare`。单次都不慢，可数据没变，问的次数却随行数线性增长——这类开销在开发机上永远看不出来，在只有 20 个变体的项目里也只是「有点卡」，但它是**会随使用时间变坏**的那种成本：事件表越写越大，每行取最新一条的代价就越高。

**做法**。`readExtras(ids)` 用三条查询拿全一批：`ROW_NUMBER() OVER (PARTITION BY delivery_job_id ORDER BY rowid DESC)` 取每组最新一条进展、最新一条终态、以及计划版本与链头。`toView(row, extras?)` 接受预取结果，单条路径（`getDeliveryJob`、`claimNextDeliveryJob`、`executeDeliveryJob`）保持逐行回查——它们本来就只处理一行，批量没有意义。

**关键约束：口径必须一致**。批量版与单行版都按 `rowid` 倒序取最新，而不是 `created_at`。这条在 §25.78 已经踩过一次（`created_at` 来自可注入的 `now`，时钟回拨会取到旧进度），如果批量版改用时序字段，面板与详情页会给出两个不同的答案——那比慢更糟。用例里故意把两条 `progress` 事件的 `created_at` 写反，断言取到的是后写入的那条。

**验收**。`tests/delivery-list-extras.test.ts` 三例：

1. 8 行与 24 行的列表都只产生 **4 次** `prepare`（1 条列表 SQL + 3 条批量回查）——改动前分别是 33 与 97 次；
2. 批量结果与单行版口径一致（进度取最后写入、无终态事件时 `timings` 为 `null`、版本与链头仍正确）；
3. 空列表只花 1 次（`readExtras` 对空 id 列表直接返回，不拼 SQL）。

全量 **176 文件 / 1218 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**遗留**：`listDeliveryJobs` 仍是「先按 `limit` 取行，再批量回查」，这是对的；但 `projectId` 上没有复合索引覆盖 `status + created_at` 的排序，行数上万后排序会变成扫描。当前 `idx_delivery_jobs_status(project_id, status, updated_at)` 帮不上 `ORDER BY created_at DESC`，等有真实数据量再补 v31。

## 25.107 面板快照：一屏的数字必须来自同一时刻（2026-12-05，第一百零七轮）

**问题**。面板每 3 秒轮询四个接口：`aggregate`（选中计划的聚合）、`stats`（项目统计）、`list`（队列）、`health`（环境快照）。它们各自读库，读的时刻不同。于是用户可以合法地看到「MP4 还在渲染」而同一行的队列条目已经 `succeeded`，或者健康 chip 说「环境可用」而队列头明明挂着一条 `capcut_unsupported_library`。这不是渲染抖动，是**没有快照**——同一屏上的四个数字来自四个不同的时刻。

**做法**。`deliveryOverview({ projectId, editPlanId?, queueLimit? })` 一次读给出四块内容加一个 `at` 时间戳；IPC `muxi:delivery:overview`（channel 面 24 → 25）；面板的 3 秒轮询改成调它，`aggregate`/`stats`/`list`/`health` 四个接口保留给其他视图与动作后的即时刷新。

**三条规则**：

1. **一个坏 id 不该让整屏变错误**。选中计划被删时 `aggregateDelivery` 抛 `plan_not_found`，快照把它降级成 `aggregate: null`，队列与统计照常返回——用户还能看到别的版本发生了什么。
2. **统计跟着聚合收窄，而不是各说各的**。第一版把 `editPlanId` 无条件传给 `deliveryStats`，结果坏 id 时队列 2 条、统计 0 次，同一屏自相矛盾。现在只有 `aggregate` 成功时才按计划收窄，否则退回项目级。
3. **`queueLimit` 夹在 1..200**。轮询路径不能因为一个越界参数把整张表拖出来。

**取舍**：没有把旧接口一次性废掉。`aggregate`、`stats`、`list`、`health` 各自还在被动作路径使用（开始交付后立刻刷状态、审计面板单独读），删掉它们会把「一次动作 → 一次精确刷新」变成「动作 → 全量快照」，反而更慢。快照只服务轮询；两条路径的返回值必须一致，这一点由 `readExtras`（§25.106）与同一批 `read*` 函数保证。

**验收**：`tests/delivery-overview.test.ts` 4 例（四块同刻、坏 id 降级、未选中只给项目级、上限夹取）。三道守卫同时逼我同步：`tests/delivery-ipc.test.ts` 的 channel 面（24 → 25）、`tests/ipc-input-lock.test.ts` 的 channel→锁键映射、`tests/spec-ipc-fields.test.ts` 的 §15.1 表行。全量 **177 文件 / 1222 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**遗留**：快照里四块是**顺序读**（`aggregate` → `stats` → `health` → `queue`），没有包在同一个事务里。它们之间仍可能差几毫秒——对界面无感，但如果将来要拿快照做自动化断言（例如验收脚本比对四块的一致性），应该用 `inImmediateTransaction` 包起来，或者干脆在读时加 `PRAGMA read_uncommitted` 的取舍。现在不做，是因为写事务极短（都是单行 UPDATE），包事务只会增加锁竞争。

### 25.108 进度事件裁剪：遥测可以丢，「为什么」不能丢（2026-12-05，第一百零八轮）

**问题**：`delivery_events` 没有上限。一条长任务每几秒写一条 `progress`，十分钟就是几百条；一个项目跑上几十次，表会到百万行，而每次读进度、读时长、算基准都要扫它。生产环境里这类表最后都会变成「谁也不敢删、谁也不敢查」。

**做法**：`pruneProgressEvents({ keepPerJob = 200 })`，按 `delivery_job_id` 分区、按 `rowid` 倒序保留最新 N 条，**只删 `kind = 'progress'`**。`startDeliveryDriver()` 启动时调一次，删了多少记日志。

**四条判断**（各有对应用例）：

1. **只裁进度，不裁审计**。`created` / `succeeded` / `failed` / `recovered_interrupted` / `recreate_requested` 这些回答的是「为什么走到这一步」，删了就再也解释不了；`progress` 只回答「现在显示哪一步」，留最新一条即可用。
2. **按任务分区，不按项目也不按时间**。事件量分布极不均匀，一两条长任务能占九成；按时间裁会把短任务的完整现场一起削掉，按项目裁更是无差别砍。
3. **`keepPerJob` 夹到 ≥ 1**。传 0 是「清理」不是「清空」：一个把遥测删空的入口，迟早被误用。
4. **启动时裁，不放进 tick**。裁剪是维护动作，不该在每分钟的调度循环里反复扫表。

**为什么不是定时 + 增量**：这里的目标是「表不会无限长」，不是「精确的保留策略」。启动一次足够，且失败只记日志不阻断交付。

**验收**：`tests/delivery-event-retention.test.ts` 4 例（只留最新 N 条且最新那条仍在、六种审计事件一条不动、按任务分别计数、`keepPerJob: 0` 不删任何东西）。全量 **178 文件 / 1226 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.109 交付统计的时间窗口：总量会被历史稀释（2026-12-05，第一百零九轮）

**问题**：面板那块 chip 报的是**全部历史**的成功率。一条方案早期失败两次、后来稳定交付二十次，总量显示 91%——用户此刻想知道的却是「最近还稳不稳」。总量只增不减，越用越钝。

**做法**：`deliveryStats({ …, sinceDays })` → 结果多两个字段 `windowDays`、`window: { days, total, decided, successRate }`。窗口用一条条件聚合查询算出，不额外往返；界面 chip 仍显示全量，`title` 上挂窗口行，**两个数字同时在场**。

**四条判断**：

1. **窗口与全量同口径**：`cancelled` 仍不进分母，`decided < 3` 仍给 `null`。两套口径会让用户以为「最近变好了」，其实只是算法换了。
   - 这条是被测试纠正的：我第一版用例写「窗口内 2/2 → 成功率 1」，实际按 `MIN_DECIDED_SAMPLES = 3` 返回 `null`——**实现是对的，断言是错的**。
2. **按 `created_at` 划窗口，不按 `finished_at`**：排队三天的任务也是「这周交的」，按完成时间算会把它算成刚刚发生。
3. **没请求就不返回**（`windowDays: null`、`window: null`），旧调用方行为一个字都没变。
4. **窗口内没有任务时返回 `total: 0`** 而不是 `null`，界面的 `windowLine` 据此不出这一行——「近 7 天 0 次」是噪音。

**为什么不干脆只显示窗口**：全量回答「这条方案到底值不值得继续投入」，窗口回答「现在是不是坏了」。只留一个，另一个问题就没人回答。

**验收**：`tests/delivery-stats-window.test.ts` 5 例（无窗口时不返回、窗口内外对照、窗口样本不足给 null、窗口空、按 created_at 划窗口）+ `tests/delivery-stats-view.test.ts` 增 3 例窗口行文案。全量 **179 文件 / 1234 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.110 交付来源证据行：只有指纹能把成片钉到版本上（2026-12-05，第一百一十轮）

**问题**：`delivery_jobs.spec_sha256` 从第十轮起就在 DTO 里，界面一次都没显示过。于是「这条成片是用哪一版 CEP 渲的」只能去数据库里查，而用户在面板上选的是某个版本——**两者是否同一份内容，界面从不回答**。

**做法**：新增 `src/renderer/src/lib/delivery-provenance.ts`：`shortSha`、`shortPlanId`、`provenanceState(job, plan)`、`provenanceLine(job, plan?)`、`provenanceWarning(job, plan)`。任务卡在进度行之下显示 `v3（链头） · plan_0123456… · 指纹 aaaaaaaaaaaa`；与面板当前选中版本的指纹不一致时，追加「· 与当前选中版本不一致」并转成警示色。

**四条判断**：

1. **三个字段分工不同，不能只留一个**：`planVersion` 是人读坐标（同一项目内连续编号，跨方案不可比）、`planId` 是唯一身份、`specSha256` 才是内容。只显示版本号会让人误以为「v3 就是那版内容」——重排片段后版本号不变、指纹会变。
2. **缺一边是 `unknown`，不是 `mismatch`**。把「没读到」显示成「不一致」会让人去排查一个不存在的问题；反过来把「不一致」显示成「未知」则会放过真问题。
3. **链头标记只在确定时出现**：`planIsHead === null`（计划行已删或没读到）时只写 `v3`，不猜。沉默比猜更安全。
4. **不合法指纹不裁半截**：`shortSha("not-a-sha")` 返回 `null`，宁可少一段也不显示一个看起来像证据的假前缀。

**为什么不显示完整 64 位**：这一行是给人肉眼核对的，完整哈希会挤满卡片且无法比较。需要完整值的地方是诊断包（`specSha256` 原样在 JSON 里），不是界面。

**验收**：`tests/delivery-provenance.test.ts` 10 例（证据行格式、历史版本标注、链头未知、版本缺失、坏指纹、坏计划 id、一致/不一致/未知、警告文案、空任务）+ `tests/delivery-job-card.render.test.ts` 增 3 例渲染断言。全量 **180 文件 / 1247 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.111 计划行的交付足迹：选版本时先看它交过几次（2026-12-05，第一百一十一轮）

**问题**：面板的版本表只知道「这条计划存在」，不知道「交过几次、上次成没成」。选版本时这恰恰是最该看的：一个校验通过但三次全失败的版本，和一个一次没交过的版本，风险完全不同——前者该先看错误码，后者该先跑一次。

**做法**：`planDeliveryHistory({ projectId, editPlanIds? })` → `PlanDeliveryCount[]`，**一次查询**（`WITH agg AS (… GROUP BY edit_plan_id)` + `MAX(rowid)` 回连取最近一条），IPC `muxi:delivery:planHistory`（channel 面 25 → 26）；`src/renderer/src/lib/plan-delivery-badge.ts` 的 `planDeliveryBadge` / `indexDeliveryCounts`；计划行状态格下显示 `交过 3 次 · 上次失败`（danger）/ `上次成功`（mint）/ `上次取消`（neutral）/ `正在交付`（warning）。

**五条判断**：

1. **最近一次按 `rowid` 取，不按 `created_at`**：时间戳可由注入的 `now` 回拨，排序会给出错误结局。这是第 78 轮在事件表上踩过的同一个坑，这次直接按 `rowid` 写，并留了一条「后写入但时间更早」的用例。
2. **一次查询，不逐行查**：计划表一屏 30 行，逐行查就是 30 次往返——正是上一轮在队列里刚修掉的那类问题。
3. **一次都没交过时不出徽标**：满屏「未交付」是噪音，用户知道那是默认状态。
4. **结局未知只报次数**：`lastStatus` 不在词表里时写 `交过 3 次`，不猜「上次成功/失败」。
5. **`cancelled` 是中性事实**：用户主动取消不是失败，徽标用 neutral 而不是 danger。

**取不到足迹时静默降级**：这是加分项，请求失败就不显示徽标，不打扰主流程（主流程的失败已经有 toast 与错误码）。

**验收**：`tests/plan-delivery-history.test.ts` 5 例（聚合与最近结局、无记录不出现、按 id 收窄、按 rowid 取最近、跨项目隔离）+ `tests/plan-delivery-badge.test.ts` 6 例（次数与结局、进行中、取消、零次、结局未知、索引）。全量 **182 文件 / 1258 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.112 计划表排序：让「哪条最该先看」由数据决定（2026-12-05，第一百一十二轮）

**问题**：计划表能筛（§25.95）、能标交付足迹（§25.111），但**没有排序依据**——用户只能一行行读，自己找「反复失败的版本」。一屏 30 行、一个批次 20 个方案时，这是最贵的操作。

**做法**：`src/renderer/src/lib/plan-sort.ts` 提供三种显式序，按钮组在筛选行右端（`data-testid="plan-sort"`），状态 `planSort`，默认 `version`：

| 序 | 用途 | 排序键 | 归零位置 |
| --- | --- | --- | --- |
| `version` | 找最新那版 | `planVersion` 倒序 | — |
| `failures` | 找最不稳的方案 | 失败次数倒序 | 没有交付记录的排**最后** |
| `recent` | 找刚动过的版本 | 最近一次交付时间倒序 | 没有交付记录的排**最后** |

**四条判断**：

1. **「没交过」不是「零失败」**。`failures` 序里，`null`（无记录）恒排在数字之后，无论方向；把它排最前会让人以为这些方案最稳——恰好相反，它连一次都没跑通。
2. **先筛后排**。`sortPlans(filterPlans(plans, filter), counts, sort)`：排序不改变筛选结果，只改阅读顺序；反过来写会让人以为「换了排序就多了几条」。
3. **稳定排序 + `planVersion` 做 tie-break**。同一失败次数下新版本先看；同键多次点击顺序不变，否则无法对比。
4. **不改动入参数组**（`[...plans]`）。React 里就地 `sort` 会改到上一轮的数组，轮询刷新时状态与视图会错位。

**降级**：`counts` 为 `null`/`undefined`（足迹 IPC 未返回或失败）时，`failures`/`recent` 退化为 `version` 序——不显示错误，优先可用。

**验收**：`tests/plan-sort.test.ts` 8 例（默认序且不改入参、失败次数与版本 tie-break、无记录排最后、最近交付序、同键稳定性、空表与缺映射、`topPlanId`、选项与校验）。全量 **183 文件 / 1266 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.113 跨计划选择集与影响预检：批量之前先看清每条会怎样（2026-12-05，第一百一十三轮）

**问题**：计划表能筛、能排、能标足迹，但操作是「选中一条、处理一条」。二十个方案要重试时，用户只能点二十次。而**批量按钮真正的危险不是点错，是看不见**：三条选中项可能分别是「可交付」「待校验」「被拒」，同一个按钮在它们身上是三种结果。

**做法**：`src/renderer/src/lib/plan-selection.ts` 提供选择集与影响预检，本轮只做「看清」，不做批量执行：

- `togglePlan(selected, id)`、`toggleAll(selected, visibleIds)`、`selectionState(selected, visibleIds): "none"|"some"|"all"`；
- `selectionImpact(selected, counts): PlanImpact{total, deliverable, needsValidation, blocked, withFailures, retryableFailures, neverDelivered}`；
- `impactLine(impact)` 一句话，按严重程度排序：`已选 3 条 · 可交付 2 · 被拒 1（交付必然失败） · 有失败记录 2 · 其中可重试 1 · 从未交付 1`；
- `allDeliverable(impact)` 供批量按钮判活。

**五条判断**：

1. **`toggleAll` 只作用于可见集合**。筛选后「全选」不能把看不见的行也选上——批量操作的作用范围必须与用户眼前的东西一致，否则是隐形越权。反向也成立：再点一次只清可见的，隐藏的选中项保留。
2. **「被拒」要说后果，不只说状态**。`blocked` 的文案是「被拒 N（交付必然失败）」：状态词本身不吓人，后果才说明为什么不该选它。
3. **`neverDelivered` 单独计数**。从未交付的计划排进批量，多半是第一次真跑——它和「交过但失败」的风险完全不同，混在一起会让人低估首批任务。
4. **「可重试」是近似，闸门仍在服务端**。这里用「有失败且最近一次不是成功」判断，真正的 `attempt < max_attempts` 与错误码可重试性只有服务端知道；文档与注释都写清这一点，避免前端结论被当成承诺。
5. **本轮不提供批量执行**。按钮区明确写「批量交付尚未开放：先看清每条会怎样，再一条条开始」——先建立可信的影响视图，再谈批量，顺序反过来就是拿用户数据做实验。

**界面**：计划表首列复选框（表头支持全选/半选 `indeterminate`），行内复选框 `stopPropagation` 不触发行选中；筛选行下出现 `data-testid="plan-impact"` 汇总条，含「清除选择」。

**验收**：`tests/plan-selection.test.ts` 8 例（加入/移除、不可见行不被全选、空可见集不改选择、三态、状态分档、失败计数与可重试近似、影响行为空为 null、`allDeliverable` 判活）。全量 **184 文件 / 1274 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.114 并发预算：把「一起点」的代价先算出来（2026-12-05，第一百一十四轮）

**问题**：影响预检（§25.113）说清「每条会怎样」，但没说「一起点会怎样」。用户选 20 条时真正会翻车的是两份资源：**串行时间**（等多久）与**磁盘**（同一块盘上同时铺 20 份成品与草稿拷贝）。

**关键前提**：交付是**串行**的——调度器一次只认领一个任务，端口是单进程的。所以「N 条一起点」不是 N 条并行，而是 N 条时长之和。把这一点算错，预算就会给出乐观 10 倍的结论。

**做法**：`src/renderer/src/lib/delivery-budget.ts`

- `estimateBudget(plans, { freeBytes })` → `{jobs, totalDurationMs, estimatedBytes, serialMs, freeBytes, verdict: "ok"|"tight"|"over"|"unknown"}`；`serialMs = Σ时长 + jobs × JOB_OVERHEAD_MS(5s)`；`estimatedBytes = Σ时长(s) × NOMINAL_BYTES_PER_SECOND(400 KB/s ≈ 3.2 Mbps)`。
- `diskFreeFromPreflight(preflight)`：只认 `disk_space` 检查项 `evidence.free`，缺失（平台不支持 `statfs` 或还没跑预检）返回 `null`。
- `budgetLine(estimate)` 三种措辞：`超过当前空闲 X GB——分批交付` / `占当前空闲的一半以上——会挤占其它任务` / `余量充足`；`unknown` 时不猜，只报串行时长与粗估并指出「先对其中一条跑预检」。
- `formatDiskBytes` / `formatSpan`：`3.0 GB` / `5 MB` / `3 分 20 秒`。

**四条判断**：

1. **串行而不是并行**。这是本轮最容易写错的地方：`serialMs` 必须把每任务固定开销算进去，否则 20 条会少算 100 秒。
2. **字节数是粗估，不当承诺**。CEP 的 MP4 档位是 CRF 而非码率，同 CRF 下码率随画面复杂度浮动；文档、注释与 UI 都写明「粗估」，真值只有渲染完的产物大小。
3. **余量未知不给绿灯**。没有 `disk_space` 证据时 `verdict = "unknown"`，文案指明去做一次预检——**没有数据就说没有数据**，不能默认「应该够」。
4. **命名避让既有实现**。`formatBytes` 已在 `components/ui.tsx` 与页面里存在，本轮命名为 `formatDiskBytes`，`tests/implementation-uniqueness.test.ts` 因此保持绿灯（该守卫就是为阻止同名两份实现而设）。

**界面**：选择集汇总条里加 `data-testid="plan-budget"`，`over` 时用 `--color-danger`。磁盘余量在面板上直接可见后，「为什么这条一直失败：磁盘满了」不再需要翻诊断包。

**验收**：`tests/delivery-budget.test.ts` 9 例（串行含开销、字节折算、余量未知不猜、over/tight/ok 三档、坏时长不产生 NaN、空选择不出结论、只从 `disk_space` 取余量、格式化、三档措辞）。全量 **185 文件 / 1283 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.115 磁盘占用：把「越跑越满」量成三个数字（2026-12-05，第一百一十五轮）

**问题**：每次交付都在同一块盘上多写三样东西——成品 MP4、剪映草稿里的媒体拷贝、数据库行。用户唯一能察觉的方式是资源管理器变红。而交付失败里「磁盘满」是真实原因之一（错误码 `disk_full`），却没有任何地方能提前看到占用。

**做法**：`src/main/services/delivery-disk-usage.ts` 的 `measureDiskUsage({ projectId, now?, draftsRoot?, databasePath? })` → `DiskUsageReport{renders, drafts, databaseBytes, totalBytes, warnings, at}`：

- `renders`：`<project.root_path>/renders` 递归统计字节与文件数；
- `drafts`：**只统计 `MUXI-` 前缀的草稿目录**，用户的其它剪映工程不算我们的占用（`drafts` 计数 + 字节）；
- `databaseBytes`：`muxi.db` + `-wal` + `-shm` 三件套；
- 三种降级：目录不存在 → 该区 `missing: true` 且记 0；条目超 `MAX_SCAN_ENTRIES(5000)` → 报下限值并告警；符号链接**不跟随**（防止统计到项目外，也防止环）。

**五条判断**：

1. **只扫、不删**。清理是 §12 恢复流程与用户手动的事；测量服务一旦能删，就会在压力下被顺手用来「腾空间」，而删错草稿是不可逆的。
2. **有界扫描**。深度 `MAX_SCAN_DEPTH=4`、条目 `MAX_SCAN_ENTRIES=5000`：用户把素材堆在 `renders` 下层时，主进程不能因此卡死。
3. **只算 MUXI 自己的草稿**。把用户剪映里几十个工程算进来，会让「我们占了多少」这个数字失去意义，也会让人误删别人的东西。
4. **坏路径不致命**。读不到就记 0 + `warnings`，面板显示 `⚠` 并把原因挂在 `title` 上——占用是辅助信息，不该把主流程顶成错误态。
5. **UI 按需刷新，不进 3 秒轮询**。扫描是 IO 密集操作，跟着轮询跑等于每 3 秒遍历一次磁盘；只在挂载与点「刷新」时跑。

**接口**：`muxi:delivery:diskUsage`（`{projectId}`），channel 面 26 → **27**；`DiskUsageReportDto`、`DeliveryDiskUsageInput`、preload、`global.d.ts`、锁表、§15.1 生成表五处同步。

**验收**：`tests/delivery-disk-usage.test.ts` 5 例（成品/MUXI 草稿分别统计且忽略其它草稿、缺目录记 0 并告警、项目不存在报 `project_missing`、符号链接不跟随、条目超上限报下限值）。全量 **186 文件 / 1288 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.116 可清理清单：先把「无引用」证明出来（2026-12-05，第一百一十六轮）

**问题**：§25.115 量出了占用，但没有回收动作。清理是这个产品里最危险的操作——删错草稿不可逆——而「哪些能删」只有数据库知道。所以本轮**只产出清单，不实现删除**。

**判据只有一条**：磁盘上的路径没有任何数据库行指向它。

| 对象 | 引用来源 | 说明 |
| --- | --- | --- |
| 草稿目录 | `draft_exports.draft_path` | 且必须是我们自己的 `MUXI-` 前缀 |
| 成片文件 | `render_jobs.output_path` | 只扫 `<root>/renders/delivery` |

输出 `ReclaimReport{items[], totalBytes, referenced, warnings, at}`，`items` 按字节降序；`referenced` 记录「有引用因此没进清单」的项数——**清扫的可信度靠这个数字**：如果它恒为 0，要么没有产物，要么判据失效。

**五条判断**：

1. **只报不删**。删除动作必须配二次确认、默认不勾选、且要能回滚（草稿无法回滚，所以更要慢）。
2. **时间不是引用**。「旧了就能删」是最常见也最贵的错误假设；本轮不按 mtime 判。
3. **不跟进 workflow 关联**。`.muxi-workflow.json` 里的 `workflowRunId` 可能正在跑；只要数据库有行指向，就不算无引用。
4. **不把用户自己的工程当候选**。非 `MUXI-` 前缀一律不看，哪怕它确实没有数据库行——那不是我们建的。
5. **读不到目录要告警，不要沉默**。扫不到草稿库时给 `warnings`，因为「没有可清理项」和「没扫到」是两件事。

**接口与界面**：`muxi:delivery:reclaimables`（`{projectId}`），channel 面 27 → **28**；面板占用行旁显示 `可清理 N 项 · 1.2 GB`（`data-testid="reclaim-candidates"`，`title` 逐项列路径与原因），amber 提醒而非 danger——它只是提议，不是故障。

**验收**：`tests/delivery-reclaim.test.ts` 6 例（草稿有无引用、成片有无引用、按字节降序、忽略用户自己的工程、目录读不到给告警、项目不存在报 `project_missing`）。全量 **187 文件 / 1294 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.117 安全删除：让「用户确认的那份清单」成为唯一依据（2026-12-05，第一百一十七轮）

**问题**：§25.116 只报不删。要做删除，就得先回答一个竞态：用户看到的清单是 2 分钟前的，这 2 分钟里可能有新产物落盘、也可能有任务把某个草稿变成「有引用」。如果删除时按当前磁盘状态判，等于让用户在不知情的情况下删掉新东西。

**做法：清单指纹。** `findReclaimable` 返回的每一项都是 `kind:归一化路径:字节`，对这串排序后求 SHA-256 得到 `token`（`reclaimToken`）。`reclaimItems` 执行时**重算一遍清单**，指纹必须与调用方带回的一致，否则抛 `stale_reclaim_list` 且**一项都不删**。

三道闸门，任何一条不过都只拒绝、不删除：

1. **指纹一致**——用户确认的是他看过的那份清单；
2. **路径在当前清单内**——传进来的任意路径（哪怕在磁盘上真实存在）一律记 `refused`，不做二次判断；
3. **逐项删除**——单项失败只记 `refused`，不中断其它项，返回 `removed` / `removedBytes` / `refused`。

**为什么不是「按时间窗」或「按大小阈值」**：两者都只是概率判据。产物是否被引用是**确定事实**，能查就查，查不到才降级为拒绝——这比任何启发式都更接近「不删错」。

**为什么 token 绑字节**：只绑路径的话，「同一路径被新任务覆盖成新文件」这种情形会漏过去；绑字节能让任何内容变化都使指纹失效。代价是**目录内文件变动也会让指纹失效**，这在删除场景是可接受的保守。

**界面：两段式，没有自动超时。** 第一次点击只是「武装」（按钮变红、`label` 变成「确认删除 N 项」、`detail` 列出前三个路径并写明草稿无法恢复），第二次点击才真正执行；失焦立刻解除武装（`onBlur`），避免「点了别的按钮再回来点一下」的误删。清单超过三项只预览前三项并给出总数「…共 N 项」。

**验收**：`tests/delivery-reclaim-run.test.ts` 6 例（指纹一致删除并返回字节数、清单变了整批拒绝、只删清单内路径其余记 refused、有引用产物删不掉、扫描后被外部删掉同样指纹失效、空选择报 `invalid_input`）；`tests/reclaim-confirm.test.ts` 7 例（提示两段文案、预览裁剪、结果摘要的三种情形）。全量 **189 文件 / 1307 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**新增错误码**：`stale_reclaim_list`（不可重试）——同时补进了 `delivery-copy` 与 `delivery-troubleshooting` 两张表，靠的还是 §25.25 那个「`Record<DeliveryErrorCode, …>` 漏一条 tsc 直接报错」的机制。

### 25.118 清理审计：删了什么要能查得到（2026-12-05，第一百一十八轮）

**问题**：§25.117 的删除结果只落在界面一行提示里，重开面板就没了。清理是唯一不可回滚的动作，「谁在什么时候删了哪几项、多大、依据哪份清单」必须留痕——否则出了问题连复盘的材料都没有。

**做法**：migration **v31** 新增 `reclaim_records`（`project_id` FK CASCADE、`list_token`、`removed_count`、`removed_bytes`、`removed_json`、`refused_json`、`created_at`）+ `idx_reclaim_records_project(project_id, created_at DESC)`。`reclaimItems` 在**确有删除**时写一条，`listReclaimRecords(projectId, limit=20)` 用 `rowid DESC` 读回。

**四条判断**：

1. **只记结论，不记文件内容**。审计要能回答「删了几个、多少字节、路径是什么」，不需要把草稿内容拷一份——那既不合规也没用。
2. **空操作不写流水**。一项都没删时库里不留行：审计的价值在「发生过删除」，堆满「什么也没做」的记录反而稀释信号。
3. **`list_token` 必存**。事后能核对「当时删的是不是用户确认的那份清单」，这是 §25.117 指纹机制唯一的外部证据。
4. **坏 JSON 不让接口整体失败**。`removed_json` / `refused_json` 解析失败按空数组返回，条数仍能从 `removed_count` 看出——审计数据损坏是「部分信息丢失」，不是「没有发生」。

**界面**：面板占用行旁追加「上次清理 2 项 · 2 KB · 5 分钟前」（`data-testid="reclaim-history"`），有被拒项时补「（N 项被拒）」。相对时间只到分钟级——清理是低频动作，秒级精度没有信息量。

**验收**：`tests/delivery-reclaim-run.test.ts` 9 例（新增：成功后写审计且指纹/字节与结果一致；空操作不写；按时间倒序且遵守 `limit`）；`tests/reclaim-confirm.test.ts` 10 例（新增：无记录返回 null、条数/字节/相对时间、被拒项与不可解析时间）。全量 **189 文件 / 1313 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.119 删错了怎么办：删除前的只读快照（2026-12-05，第一百一十九轮）

**问题**：§25.117 的删除是不可逆的，§25.118 只留下「删了什么」的流水。用户真删错时，库里的记录能告诉他「你删了 `MUXI-xxx`」，却**无助于确认那条草稿长什么样**。加密的 `draft_content.json` 我们不能重建，能做的最低限度体面是：删之前把能读的复制一份。

**做法**：`src/main/services/delivery-reclaim-trash.ts`

| 函数 | 行为 |
| --- | --- |
| `snapshotBeforeDelete({projectId, items, trashRoot, now?})` | 把每个草稿目录里的 `draft_content.json` / `draft_meta_info.json` / `.muxi-workflow.json` 复制到 `<trashRoot>/<14 位时间戳>-<项目前 8 位>/<草稿名>/` |
| `pruneTrash({trashRoot, keep?})` | 只保留最近 `keep`（默认 `DEFAULT_TRASH_KEEP = 10`）份快照，更早的删；**目录名不是 `^\d{14}-` 的一律不动** |

`reclaimItems` 的删除顺序因此变成：校验指纹 → **快照** → 逐个删除 → 写审计。快照抛错时整批中止（`io_transient`），**一个文件都不删**。

**四条克制**：

1. **不复制媒体**。草稿目录里可能有几百 MB 素材副本，复制它们会把「清理」变成「占用翻倍」。快照只留结构文件——那才是有信息量的部分。
2. **不承诺恢复**。这是给人看的证据，不是可回写备份：11.x 的加密草稿我们写不回去，说能恢复就是撒谎。
3. **成片不进快照**。体积大，且能从 CEP 重渲；花两倍磁盘备份一个本就能再生的东西不值。
4. **快照失败即中止删除**。没有证据的删除比不删更糟；宁可这次清理失败，也不能留下「删了但不知道删了啥」。

**回收站自身也有上限**：`keep` 至少为 1（传 0 不会把回收站清空），清理回收站失败只记日志——回收站清理不该影响主流程。

**验收**：`tests/delivery-reclaim-trash.test.ts` 8 例（复制与字节统计、目录名格式、成片跳过、无结构文件跳过、白名单外的文件不复制、保留最近 N 份、外来目录不动、缺失目录安静返回、`keep: 0` 不会清空）；`tests/delivery-reclaim-run.test.ts` 新增 2 例（删除结果带快照摘要且文件可读；`trashRoot` 是文件时整批拒绝且草稿仍在）。全量 **190 文件 / 1323 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.120 幂等再往前一步：产物还在才复用（2026-12-05，第一百二十轮）

**问题**：`startDelivery` 的幂等只到「同一个 `deliveryKey` 不重复建行」。但「有一行 succeeded」不等于「东西还在」：用户可能手删了成片、清空了草稿库、换了机器，或者从备份恢复过数据库而没恢复磁盘。此时界面显示「已完成」，点开产物报文件不存在——**复用一条指向空气的任务，比重新渲染更糟**。

**做法**：复用前先验证据。`artifactStillThere(job)` 从 `checks_json.facts` 取 `outputPath`（mp4）或 `draftPath`（剪映）并 `existsSync`；读不出 `checks_json`、`facts` 缺失、路径为空串、文件不存在，一律按「不知道」处理——**宁可重做**。

`startDelivery` 的返回因此多了两个字段：

| 字段 | 含义 |
| --- | --- |
| `reused` | 产物仍在、直接复用的任务 id |
| `revived` | 产物已丢、被重新排队的任务 id（`mode='recreate'`、`attempt=0`、`checks_json` 清空、事件 `recreate_requested{reason:"artifact_missing"}`） |

**三条判断**：

1. **复用要有证据，不是要有行**。状态字段是历史结论，磁盘现状才是当前事实；两者冲突时以磁盘为准。
2. **重做时重置 attempt**。产物丢失不是执行失败，不该消耗重试预算——否则连丢两次文件，任务就再也跑不起来。
3. **`checks_json` 坏了不复用**。解析失败说明证据不可读，按「不知道」处理；把坏数据当成功，等于把不确定性转嫁成用户的惊讶。

**被这条规则改写的既有假设**：`tests/delivery-runtime.test.ts` 的假 mp4 端口原本返回 `C:/tmp/renders/...`（不存在的路径），测试却断言「再次 start 后仍是 succeeded」。新规则下它会正确地复活为 `queued`——**测试红了，是规则在纠正一个假证据**。修法不是放宽断言，而是让假端口真的写一个文件：假端口也得说真话，否则它验证的只是自己的谎。

**验收**：`tests/delivery-reuse.test.ts` 4 例（产物在→`reused`；产物被删→`revived` 且事件带 `artifact_missing`；`checks_json` 坏→重做；`facts` 无路径→重做）；`tests/delivery-runtime.test.ts` 6 例（假端口改写产物文件后全部转绿）。全量 **191 文件 / 1327 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.121 把「复用」和「重做」讲给用户听（2026-12-05，第一百二十一轮）

**问题**：§25.120 让后端区分了 `reused` / `revived`，但返回值只到 IPC ——界面上什么都没变。于是出现两种误解：点了「开始交付」，任务瞬间完成（其实复用），用户会怀疑按钮没生效；或者一条已完成的任务突然又排队（其实产物丢了），用户会觉得「明明成功过，怎么又来一遍」。

**做法**：`src/renderer/src/lib/delivery-reuse-note.ts`

| 函数 | 行为 |
| --- | --- |
| `reuseNote({reused, revived})` | 四种话术：全复用 →「复用 N 项已完成的产物，没有重新渲染」（neutral）；全重做 →「N 项产物已不在磁盘上，已重新排队（不是执行失败）」（warning）；混合 → 两句都说；**都为 0 → `null`** |
| `recreateMark({mode, status})` | `mode='recreate'` 且仍在 `queued/running/verifying` → 「重做」；终态返回 `null` |

`queueLine` 的进行中分支据此显示「MP4（重做） rendering 42%」，并把 detail 换成「产物已不在磁盘上，正在重做」——因为这时 `重做` 比 `第 1/3 次尝试` 更有信息量。

**三点克制**：

1. **什么都不发生就不说话**。每次点按钮都弹「已复用 0 项」是噪音，会把真正需要读的提示淹掉。
2. **重做要说清不是失败**。用户对「又跑一遍」的默认解读是「上次失败了」；不解释就等于让他去猜。
3. **终态不再标「重做」**。任务一旦成功或失败，它的身份是结果而不是过程；继续挂着「重做」会让队列里两条记录看起来像同一条。

**验收**：`tests/delivery-reuse-note.test.ts` 7 例（四种话术 + 三态标记 + ensure 不标）；`tests/delivery-queue-lines.test.ts` 既有 19 例仍绿。全量 **192 文件 / 1334 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.122 交付终态的「交接说明」：把按钮铺陈收束成一句话（2026-12-05，第一百二十二轮）

**问题**：到终态时面板把按钮铺满了——打开成片、打开草稿、复制检查报告、诊断包、时间线、重试。单看每个都清楚，合起来没人知道**先做哪件**；而真正的下游动作往往发生在面板之外：把成片交给剪辑、把草稿导入剪映、把失败件丢回队列。

**做法**：`src/renderer/src/lib/delivery-handoff.ts`，只读不写。

| 函数 | 行为 |
| --- | --- |
| `handoffSections(input)` | 三节：**产物**（成片路径 / 草稿路径 / 计划 id + 版本）、**检查**（每侧「N 项通过、N 项提醒」或「N 项未通过（前三条）」）、**下一步**（按 `overall` 分派） |
| `buildHandoffText(input)` | 纯文本、`【交付交接】` 开头、分节用 `-` 而非表格（粘进聊天窗口表格会散） |

`overall` 的六种分派：`succeeded` → 可进剪辑，并提醒「要改内容先锁新版本，别在旧版本上反复重试」；`partial` → 点名失败的那一侧；`failed` → 先看诊断包的环境归因；`cancelled` → 重开会重新排队、不复用取消的结果；`running`/`queued` → 只说在跑，不给结论。

**四点克制**：

1. **没有内容的节不输出**。空标题比没有标题更像故障。
2. **检查结论只列前三条失败项**。整段错误铺进交接说明，读的人只会跳过。
3. **运行中不给结论**。中途的 `overall` 是过程量，写进交接会变成「已经交付」的误读。
4. **不新增操作**。这一节只解释，不代替「开始交付 / 重试 / 诊断包」——按钮已经在那儿，缺的是导航。

**验收**：`tests/delivery-handoff.test.ts` 7 例（全成功、部分成功点名失败侧、全失败指向诊断包、失败项只列前三条、运行中不给结论、文本格式无表格、无内容返回空串）。全量 **193 文件 / 1341 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 25.123 让 CEP 带上字幕：从「没有字幕」到「有字幕但说清它不是烧录」（2026-12-05，第一百二十三轮）

**此前的状态**：`from-variant` 把 `spec.captions` 恒写成 `{ mode: "none", source: "manual", segments: [] }`。而转写证据一直在库里（`evidence.kind = 'transcript'`，由 `ocr` 阶段的 Whisper 转写写入），`subtitles_absolute` 产物也在。**数据齐备，只是没人把它接进 CEP**——于是这个产品在「字幕」这件事上与随便剪个片子没有区别。

**三段坐标变换**（`src/main/edit-plan/captions.ts`）：

1. **裁剪**：转写行是**素材绝对时间**，先按片段的 `[srcInMs, srcOutMs)` 裁剪，跨界的行被截断而不是丢弃；
2. **平移**：按片段顺序累加时长（`cursorMs`），把素材时间换成**时间线相对时间**；
3. **过滤**：空白文案不产生字幕（空白字幕在播放器上是一个黑条），零长度区间丢弃。

**模式只能是 `oversight_only`**。`jianying-adapter` 明确不写字幕轨（`buildCapcutTimelineSpec` 只产出视频轨），MP4 端口也只做拼接。若这里写 `burned_in`，就等于宣称画面里有字幕——**接口不诚实，等于撒谎**。所以 `from-variant` 在有字幕时写 `oversight_only` + `source: "ocr"`，界面上写「校对用，不烧录」。

**有音轨但没转写**：不编假字幕，只加一条警告「素材有音轨但没有可用的转写片段：字幕先留空（可在工作流里先跑对白转写）」。空字幕 + 明确原因，比一屏空白更像产品。

**越界字幕是映射错误，不是素材问题**。`captionsOutsideWindow` 只报事实；真正拦截在既有 L2 检查 `captions_bounds` 上——用例证明：把字幕写成 `0–999999ms` 的计划会被判 `rejected` 且该检查 `fail`。

**界面**：`captionNote(plan)` 输出「N 条字幕（校对用，不烧录 · 来自对白转写）」，挂在片段来源卡片头部。字幕为 0 或形状不认识时返回 `null`，**不写「0 条字幕」**——那是噪音。

**验收**：`tests/edit-plan-captions.test.ts` 10 例（平移、跨界裁剪、片段外丢弃、空白丢弃、缺证据、交错排序、概况、越界、重叠）+ `tests/edit-plan-from-variant.test.ts` +3 例（写入 `oversight_only`、无转写时告警、越界被 `captions_bounds` 拦成 rejected）+ `tests/plan-segments.test.ts` +3 例。全量 **194 文件 / 1357 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**已知边界（下一阶段）**：能带字幕，但还不能**烧录**字幕。要烧录需要：`mp4` 端口把 `captions.segments` 转成 SRT 并作为 `-vf subtitles=` 滤镜输入，剪映侧则要真正写一条字幕轨（当前适配器不支持）。两者都会改变「CEP → 产物」的字节级结果，应当单独一轮做，并同时补 A 类检查（字幕区域暗场/文字像素统计）。

### 25.124 把字幕真的烧进 MP4：单独一遍、路径转义靠实测（2026-12-05，第一百二十四轮）

**问题**：上一轮把转写接进了 CEP，但模式只能写 `oversight_only`——**能带字幕，不能有字幕画面**。要烧就得改产物字节，因此必须由 CEP 明确声明，而不是「看起来用户想要」。

**烧录条件**（`burnDecision`）：`captions.segments.length > 0` **且** `mode === "burned_in"`。三态都有用例：声明并烧（pass）、烧了没旁挂 SRT（warn）、声明 burned_in 却没烧（**fail**——接口承诺没兑现）、没声明则不生成这条检查（校对用字幕不是缺陷）。

**为什么单独一遍**：烧录必须在**拼接完成之后**做。并进 `ffmpegRenderSegments` 会按段各烧一次，跨界字幕被切成两半，且段内时间基不同。所以新增 `ffmpegBurnSubtitles({inputPath, srtPath, outputPath})`，写完再 `rename` 覆盖原成片，旁挂 `.srt` 留在同目录供人工复核。

**路径转义是这一轮最贵的经验**。`subtitles` 滤镜的 `filename` 参数里，冒号是参数分隔符，Windows 盘符必踩。手动实测四种写法：

| 写法 | 结果 |
| --- | --- |
| `subtitles=C:/x/y.srt` | Invalid argument |
| `subtitles='C:/x/y.srt'` | Invalid argument |
| `subtitles=C\:/x/y.srt` | Invalid argument |
| `subtitles='C\:/x/y.srt'` | **成功** |

即：**引号在内、转义冒号在外**都要有。`escapeSubtitlesPath` 按此实现（反斜杠转正斜杠 → `:` 转 `\:` → `'` 转 `\'` → 整体加单引号），并有纯函数用例锁住形状。

**验收**：

| 用例 | 证明了什么 |
| --- | --- |
| `tests/delivery-subtitle-burn.test.ts`（真 FFmpeg） | 纯色底 + SRT 烧录后：成片可解码、时长漂移 ≤40ms、**同一时刻缩略帧平均通道差 > 0.5**（像素真的变了，滤镜生效而不是静默跳过） |
| `tests/edit-plan-subtitles.test.ts` 11 例 | SRT 时间格式、换行压平、空白/零长度跳过、编号连续、空清单返回空串、烧录三态、旁挂路径、转义形状 |
| `tests/delivery-subtitle-qa.test.ts` 4 例 | `mp4_subtitles_burned` 四态 |

全量 **197 文件 / 1373 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**已知边界**：CEP 目前没有把 `mode` 改成 `burned_in` 的入口（`from-variant` 只写 `oversight_only`），所以烧录路径在真实交付里要等下一轮的面板开关；剪映侧仍然不写字幕轨——那边不是加个参数的事，是适配器不支持字幕轨，属于另一条线。

### 25.125 把「要烧字幕」变成一条可记忆的意图（2026-12-05，第一百二十五轮）

**问题**：上一轮烧录机械装好了，但没人能打开它——`from-variant` 永远写 `oversight_only`。更隐蔽的是：即使加了开关，如果每次生成都要重勾，用户第二次生成时字幕会**静默退回校对用**，看起来像功能失灵，而不是「设置丢了」。

**做法**：`createEditPlanFromVariant({ …, burnCaptions })` + 面板勾选框 + 按项目记忆。

1. **只在有字幕时改模式**。`burnCaptions: true` 但转写为空 → 保持原样。否则 CEP 会声明一件没发生的事，交付时 `mp4_subtitles_burned` 判 fail——**声明与事实必须一致**，这条在 §25.124 已经立过。
2. **默认不烧**。`readBurnChoice` 对「没存过 / 坏值 / 存储抛错」一律返回 `oversight`：这是唯一不影响产物字节的默认值。
3. **按项目隔离记忆**（`muxi.cep.burnCaptions.<projectId>`）。纪录片项目要烧、测试项目不要烧，用全局开关就会互相污染。
4. **提示语说后果而不复述控件**：「生成的 CEP 会把字幕烧进 MP4（需重新编码，耗时略增）；剪映草稿仍不含字幕轨」——最后半句是必要的，否则用户会以为剪映那边也有字幕。

**为什么写进 CEP 而不是渲染时传参**：烧录改变产物字节，属于「这个版本是什么」的一部分。写进 CEP 后，`specSha256` 会随模式变化，`deliveryKey` 也随之变化——烧录版与校对版是两个可区分的交付，而不是同一个 key 的两种渲染结果。

**验收**：`tests/caption-burn-choice.test.ts` 5 例（键隔离、默认保守、坏值/抛错降级、提示语）+ `tests/edit-plan-from-variant.test.ts` +2 例（有字幕→`burned_in`；无字幕→不改写）。全量 **198 文件 / 1380 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**边界**：勾选框只影响**新生成**的 CEP。已有 `oversight_only` 的计划要升级，走「重生成」（会生成新版本，而不是原地改历史）。

### 25.126 交付指纹核对：让「这条任务交付的是哪一版」可以被事后证伪（2026-12-05，第一百二十六轮）

**问题**：`delivery_jobs` 里存着 `spec_sha256`、`delivery_key`、`profile_version`，`edit_plans` 里存着那份 spec 本身。此前没有任何地方把两者对起来——于是「任务 A 交付的到底是计划 P 的第几版」只能靠相信日志。

**关键点**：这三者**都能从计划独立重算**。所以核对不需要信任任何一条记录：重算一遍再比。

| 核对项 | 怎么算 | 什么时候会不同 |
| --- | --- | --- |
| `spec_sha` | `job.spec_sha256` vs `plan.spec_sha256` | 任务跑的是旧版本，或计划被换过 |
| `spec_recompute` | `sha256(canonicalJson(plan.spec))` vs `plan.spec_sha256` | `spec_json` 被改过而指纹没重算（**真实的篡改会在这里露馅**） |
| `delivery_key` | `deliveryKeyOf(job.specSha256, target, profileDigestOf(plan.spec, target))` vs `job.delivery_key` | 同一份 spec 用了两套交付参数 |
| `profile_version` | `plan.spec.delivery.profileVersion` vs `job.profile_version` | 渲染/草稿参数代际不一致 |

**三态而不是两态**：`consistent` / `drifted` / `unknown`。形状不认识时给 `unknown` ——「不知道」和「没问题」是两件事，混在一起就等于撒谎。

**只报不修**。发现不一致就把 job 的指纹改成计划的值，只会让真正的漂移在同一秒里消失。核对结果是证据，不是修复指令。

**落点**：诊断包新增 `fingerprint` 字段（`DeliveryDiagnostics.fingerprint` + DTO `DeliveryFingerprintDto`）。这样导出诊断包时，**「我交付的是哪一版、有没有被改过」**和错误码、事件时间线在同一个文件里。

**验收**：`tests/delivery-fingerprint.test.ts` 6 例（全对、旧版本、spec 被改、参数不同、参数版本不同、形状不认识→unknown）。全量 **199 文件 / 1386 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**下一步**：把这个结论搬到界面上（队列行/诊断摘要各一行），并允许对 `drifted` 的任务做「用当前版本重做」——复用的是既有的 `mode: recreate` 通道。

### 25.127 把指纹核对摆到排障面上：先确定结论属于哪一版（2026-12-05，第一百二十七轮）

**问题**：上一轮的 `reconcileDeliveryFingerprint` 只活在诊断包的 JSON 里。排障时第一动作不该是「下载文件再翻字段」——四行摘要已经告诉人「怪哪个环境项 / 环境还好吗 / 数据对不对 / 比平时慢多少」，唯独没回答**「这些结论属于哪一版」**。

**做法**：`diagnosticSummary` 从四段变五段，`fingerprint` 插在 `audit` **之前**。

顺序是刻意的：先说「这是哪一版」，再说「这一版本身对不对」。反过来读会得出错误结论——「数据自洽」对一个交付了旧版本的任务来说毫无安慰价值。

四态话术：

| 情况 | 文案 | tone |
| --- | --- | --- |
| `consistent` | 「自洽（任务 = 计划）」 | mint |
| `drifted` | 「不一致：<第一项 fail 的原因>」 | danger |
| `unknown` | 「无法核对：<第一项 warn 的原因>」 | warning |
| 字段缺失 | 「没有可核对的字段」 | neutral |

**「自洽（任务 = 计划）」比「正常」更重要**：它说的是**两个东西对得上**，而不是「系统觉得没问题」。前者可以被重算验证，后者只是态度。

**组件不用改**：`DeliveryDiagnosticSummary` 是 `lines.map(...)`，新增一行自动出现——这也是当初写成「数据驱动的行数组」而不是四段 JSX 的回报。

**验收**：`tests/delivery-diagnostic-summary.test.ts` 12 例（原 8 例更新顺序断言 + 新增指纹四态）。全量 **199 文件 / 1390 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**下一步**：`drifted` 的任务允许「用当前版本重做」。通道已经存在（`startDelivery({mode:"recreate"})`），缺的是把「哪一条 drifted」变成可点的一行——面板此刻只能在诊断摘要里看到结论，不能就地重做。

### 25.128 失败件跑的是旧版本时，该给的是「用当前版本重做」（2026-12-05，第一百二十八轮）

**问题**：卡片上「重新生成」原本只对 `succeeded` / `cancelled` 出现。于是一个**失败且跑的是旧版本**的任务，用户能做的只有「重试」——而重试同一个旧版本，几乎必然再失败一次。这不是用户操作失误，是我们把错误的按钮给了他。

**判断拆成两件事**（`recreateAvailability({status, provenanceOff})`）：

| 状态 | 版本一致 | 版本漂移（跑的是旧版本） |
| --- | --- | --- |
| `succeeded` / `cancelled` | 重新生成（可点） | **用当前版本重做**（可点，说明「跑的是旧版本」） |
| `failed` | 不给（可点=false）：先看诊断与重试 | **用当前版本重做**（可点，说明「重试它没有意义」） |
| `queued`/`running`/`verifying` | 不给，说明「先取消再重做」 | 同左 |
| 其它未知 | 不给 | 不给 |

**为什么成功件也保留旧版本判断**：成功但跑的是旧版本，说明用户改过计划却没重新交付——他想要的不是「再跑一次旧版本」，而是「把新版跑出来」。同一个按钮，两个名字。

**标签即承诺**：「重新生成」= 再来一遍同样的东西；「用当前版本重做」= 换成当前版本再跑。名字不同，用户对结果的预期就不同。

**验收**：`tests/recreate-availability.test.ts` 7 例（含未知状态保守不给、进行中一律不给）。全量 **200 文件 / 1397 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**边界**：`provenanceOff` 仍只在「选中计划」上下文里成立（需要 `plan.specSha256` 在手）。队列里其它计划的行没有这个判断，所以那里只显示状态与指纹，不显示重做按钮——**宁可不给按钮，也不给一个会跑错版本的按钮**。

### 25.129 版本格要说清「这一版被交付过几次、其中几次跑的是它现在的内容」（2026-12-05，第一百二十九轮）

**问题**：计划表版本格只有 `v2 · 链头`，「交付过 3 次」在旁边的状态列里。可这两个数放在一起才有意义：一条 v2 交付了 3 次，如果其中 2 次是在它还叫 v1 的内容上跑的，那「交付过」与「当前内容是能交付的」是**两回事**。

**做法**：`planDeliveryHistory` 的聚合里多一个计数——`SUM(CASE WHEN j.spec_sha256 = p.spec_sha256 THEN 1 ELSE 0 END) AS currentVersion`（`delivery_jobs j LEFT JOIN edit_plans p`）。面板版本格显示：

| 情况 | 文案 | 颜色 |
| --- | --- | --- |
| 全是当前版本 | 交付 3 次（都是当前版本） | 中性 |
| 混合 | 交付 3 次（当前版本 2 次） | 中性 |
| 一次都不是 | 交付 3 次（都不是当前版本） | **警示** |
| 没交付过 | 不显示 | — |

「都不是当前版本」用警示色，因为它意味着**这一版一次都没被真正验过**——这正是决定「要不要重做」的那一刻。

**为什么用 `spec_sha256` 而不是版本号**：版本号会重排（同项目连续编号），标题会改，只有内容指纹不会变。同一个 `planId` 的内容在库里是冻结的，但用户心智里的「v2」可能指的是他刚刚改过的那版。

**脏数据夹取**：`currentVersion > total` 或负数按 `0..total` 夹，输出不会出现「当前版本 5 次（共 3 次）」。计数是给人判断用的，越界值应当被纠正而不是被展示。

**验收**：`tests/plan-version-view.test.ts` 5 例（不显示 0 次、都是/都不是/混合、越界夹取）+ `tests/plan-delivery-history.test.ts` 7 例（原 5 例 + 当前版本计数 2 例）。全量 **201 文件 / 1404 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**过程记录**：改 CTE 时一次写坏——追加了新 `SELECT` 行却没删旧行，SQLite 报 `near "SELECT": syntax error`，5 个既有用例同时红。既有测试在这里就是护栏：它不关心我怎么改，只要求「按计划聚合次数与结局」这件事仍然成立。

### 25.130 按钮叫对名字：交付过 ≠ 这一版交付过（2026-12-05，第一百三十轮）

**问题**：上一轮把「交付 3 次（都不是当前版本）」摆进了表格。可读到这行的时候，用户已经在看结果了；真正该改的时机是**点按钮之前**。一条计划交付过多次、却没一次跑的是它现在的内容，「开始交付」这个名字就是误导——它让人以为在跑一个验过的版本。

**做法**：`deliverButtonLabel(count)` 只在一种情况下改名：

| 情况 | 按钮文案 |
| --- | --- |
| 从没交付过 | 开始交付 |
| 交付过，当前版本有交付 | 开始交付 |
| 交付过，但一次都不是当前版本 | **交付当前版本** |

冷启动时不改名——「开始交付」是正常状态，改文案会让人以为出了问题。改名只服务于那一个具体的误判时刻。

**配套提示**：`currentVersionNotice(count)` 在同一个条件下返回一句话：「这一版交付过 3 次，但一次都不是当前内容：现在这份还没产出过成片。」面板在入口行上方渲染它（`data-testid="current-version-notice"`，警示色）。文案刻意说「没产出过成片」而不是「需要交付」——后者像催办，前者是事实。

**为什么改按钮而不是加一步确认**：多一步确认对**所有**交付都生效，代价摊到 99% 正常路径上；改文案只影响 1% 的迷路时刻，且不需要用户多点一次。同一类问题的处理原则在 §25.20（预检门禁）里是相反的：那里错一次会写坏用户的草稿库，值得加一道闸门；这里只是命名问题，改名字够了。

**验收**：`tests/plan-version-view.test.ts` 由 5 例增到 10 例（按钮三态 + 提醒两态）。全量 **201 文件 / 1409 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**一处实现细节**：提示条写成 IIFE 而不是三元表达式，是因为它需要「取 count → 判断 → 可能不渲染」三步；写成 `{note && <div>…</div>}` 需要在 JSX 外先算 `note`，而入口行是内联 JSX 区域。IIFE 让「取数、判断、渲染」在同一个作用域里，读起来更短。

### 25.131 「未验当前版」是版本维度，不是状态维度（2026-12-05，第一百三十一轮）

**问题**：上一轮把「交付过但都不是当前版本」做成了按钮文案和一句提示，但那仍然要求用户**先逐条选中**才能看到。20 个变体里，他真正要找的是「哪几条需要重新交付」，而现在的筛选条只有状态维度（可交付/待处理/已锁定/已被取代），筛不出来。

**做法**：筛选条新增第六个口径「未验当前版」，判据 `needsCurrentVersionDelivery(facts)`：

| 交付事实 | 是否待办 | 为什么 |
| --- | --- | --- |
| 没有记录（`total = 0`） | 否 | 从没交付过是冷启动，不是欠账——把它列进待办会让新项目一开始就是红的 |
| 交付过，`currentVersion > 0` | 否 | 现在这份内容验过了 |
| 交付过，`currentVersion = 0` | **是** | 交付记录全部属于旧内容 |

**为什么必须带交付事实**：状态与版本是两回事。一条计划可以 `validated`、能交付、预检全绿，但当前内容一次都没产出过成片。只靠 `status` 永远筛不出它，所以 `matchesPlanFilter` 多收一个可选的 `facts`。

**不给事实时宁可空，不可错**：`filterPlans(plans, "unverified")` 不带 `factsOf` 时返回空数组，而不是「全部」。筛选的意义是缩小集合，猜错方向会让用户以为「没有要重做的」——问题被藏起来比被误报更难发现。

**验收**：新建 `tests/plan-filter.test.ts` 7 例（三种 `needsCurrentVersionDelivery` 情形、筛选结果、无事实返回空、计数互不干扰、筛选条文案）。全量 **202 文件 / 1416 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**一处接口代价**：`matchesPlanFilter` / `filterPlans` / `planFilterCounts` 都多了一个可选参数 `factsOf`。可选而不是必填，是因为既有调用点（如渲染测试、其他口径的用例）不该被迫构造交付事实；但这也意味着**忘记传**时 `unverified` 静默为空——所以面板两处调用点（`visiblePlans`、`filterCounts`）都显式传 `deliveryFactsOf`，并由新用例守住「不给事实返回空」这一契约。

### 25.132 批量交付：局部成功，逐条核对「你看到的是哪一版」（2026-12-05，第一百三十二轮）

**问题**：上一轮加了「未验当前版」筛选，能找出「哪几条需要重新交付」，但用户仍要逐条点。20 个变体就是 20 次点击 + 20 次等待。批量入口是必须的。

**但批量会带来两个真问题**，不能只是把循环搬到服务层：

1. **整体回滚 vs 局部成功**：19 条能起、1 条被拒时，如果整批回滚，用户刚排好的 19 条排队状态全没了。→ 逐条 `startDelivery`，各自 try/catch，`{ started, failed }` 分开返回。
2. **指纹核对失效**：单条交付里，预检快照的 `specSha256` 必须等于计划指纹（防止「预检完又改了内容还继续交付」）。批量场景下一个环境级预检不可能同时等于多条计划的指纹——照搬就会**全部** `preflight_stale`。

**解法**：把「你看到的是哪一版」这件事从预检快照里剥出来，交给每条计划自己做。请求带 `expectedSpecSha256: Record<planId, sha>`（前端展示那一行时看到的指纹），服务端逐条比对，对不上的那条不启动并报 `preflight_stale`；预检快照只保留它本来擅长的部分（目标覆盖 / 未通过 / 需确认），`specSha256` 在传给单条 `startDelivery` 时**显式置空**。

这个改动没有削弱保护，反而更准：原来只有「最近一次预检对应的那一版」被保护，现在**每一条**都被保护。

**幂等与去重**：`editPlanIds` 先去重（同一交付键重复创建会撞唯一约束）；`startDelivery` 自身的幂等（§25.51）仍然生效——已有任务行就不再新建。

**空选择直接报错**（`invalid_input`），而不是返回 `{started: [], failed: []}`：静默成功会让「批量按钮没反应」变成最难查的那类 bug。

**验收**：`tests/delivery-start-many.test.ts` 6 例——两条都起、一条被拒不影响其他、指纹不符那条不启动且不建行、指纹相符照常启动、重复 id 只起一条、空选择报错。全量 **203 文件 / 1422 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**过程中的两个失误**（都是守卫抓的）：
- 测试里把计划对象当 id 传进 `editPlanIds`（`[good, bad]` 而非 `[good, bad.id]`）——TS 没报，因为数组元素类型宽；是断言把它顶出来的。
- 改 preload 时用「签名行替换」把 `start` 方法整个换成了 `startMany`，导致 `muxi:delivery:start` 没有暴露者。`tests/ipc-contract-consistency.test.ts` 的「主进程注册的 channel 都在 preload 里暴露」立刻变红——**这正是三处一致性守卫存在的理由**。

**IPC 面**：`muxi:delivery:startMany`（契约 channel 28 → 29，加宿主扩展共 30）。同步改了 `DELIVERY_CHANNEL_LOCK_KEYS`、`_ipcInputLocks`、`DeliveryStartManyInput`、`DeliveryStartManyResultDto`、preload、`global.d.ts` 与本表。

### 25.133 批量交付的版本指纹改成必填（2026-12-05，第一百三十三轮）

**问题**：上一轮的 `expectedSpecSha256` 是可选参数。UI 每次都传，但契约上它可省略——省略时整批退化成「无版本核对」，比单条交付还弱。这种「当前调用方恰好都传了」的安全是**假安全**：下一个调用方（脚本、测试、未来的其他界面）不会读注释。

**做法**：把它从可选改成**必填**，并在两处都拦：

1. **IPC schema**：`expectedSpecSha256: z.record(z.string(), z.string().min(8).max(128))`（去掉 `.optional()`）。
2. **服务层**：`startDeliveries` 自己再查一遍 `ids.filter((id) => !expectedMap[id])`，缺任一 → `invalid_input`，`details.missingSpecSha256For` 列出缺哪些。服务层不信任 IPC schema——schema 只挡「形状」，服务要挡「语义」。

**为什么整批拒绝而不是「缺的那条跳过」**：缺指纹意味着**调用方不知道自己看到的是哪一版**，这不只关乎那一条——它说明调用链拿不到版本信息，其余几条的指纹同样可疑。整批拒绝并报出缺哪些，让调用方补上再重来，比放一半过去更安全。

**多余的指纹不报错**：按 id 取，不按数量对。调用方多传一条（例如列表刷新后残留）不影响结果。

**单条交付为什么不用同样处理**：`start` 有预检快照的 `specSha256` 兜底（§25.11），语义等价且不由调用方决定。批量没有这个兜底，所以必须显式要求。

**验收**：`tests/delivery-start-many.test.ts` 6 → 8 例（新增「缺一条指纹整批拒绝」「多余指纹不影响」），既有 6 例改为用 `shasOf()` 从库里取真实指纹构造。全量 **203 文件 / 1424 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

**一处连带修正**：`StartDeliveriesInput.expectedSpecSha256` 之前是 `Record<string, string | undefined>`，必填后保留 `| undefined` 会让「键存在但值 undefined」通过类型检查；服务层因此改用 `expectedMap[editPlanId]!`（先查缺失，再断言非空），不靠类型系统兜住运行期漏洞。

### 25.134 重试与重做不是同一件事：计划改过之后，重试被拒（2026-12-05，第一百三十四轮）

**问题**：`retryDelivery` 的语义是「把同一条任务重新排队」。它落的还是那一行 `delivery_jobs`，`spec_sha256` 也是旧的。可用户的意图通常是「现在这份内容再跑一次」——如果计划改过版，重试只会把**过时内容**再验一遍：等 30 秒，拿到一份旧内容的成片，还以为是现在这份。界面上两个按钮挨着（「重试」「用当前版本重做」），语义却完全不同。

**判定**：

```
drifted ⟺ head(spec_sha256) ≠ job.spec_sha256
```

其中 `head` 是任务所属计划所在**版本链的链头**。这里有一个容易写错的坑：`reviseEditPlan` 不改行，它**新建一行**并让旧行变成 `superseded`（§8.2 的不可变版本管理）。所以「计划改过没有」必须顺着 `supersedes_plan_id` 往下走；只看任务自己那一行，指纹永远相等——检查等于没写。第一版实现就是这么错的，用例直接顶出「expected function to throw, but it didn't」。

**三条路径的行为**：

| 路径 | 计划改过 | 行为 |
| --- | --- | --- |
| 手动重试 `retryDelivery` | 是 | 抛 `job_version_drift`：「这条任务跑的是旧版本内容：重试只会把过时内容再验一遍，请用当前版本重做」 |
| 批量重试 `retryFailedDeliveries` | 是 | 进 `skipped`，`reason: "plan_changed"`（与「次数用尽」「不可重试」区分开，用户才知道该做什么） |
| 自动重试 `retryDueDeliveries` | 是 | **跳过**：后台不该悄悄重跑旧内容，把决定留给人 |

**为什么自动重试也拦**：可重试码 + 退避是给「环境抖动」设计的（`io_transient`、`ffmpeg_exit`）。内容变了不属于抖动——它需要重新派生、重新预检、重新决定交付目标。让驱动静默重跑，等于把一次内容变更伪装成一次重试。

**边界**：计划行读不到（被删）时不算漂移，交给后续正常路径报具体错误——诊断层不该替执行层下结论。链上出现环时按行数兜底跳出，不会因为一次误写把 IPC 打死。

**测试**：`tests/delivery-retry-drift.test.ts` 4 例（改版后重试被拒且状态仍是 failed、未改版重试照常、批量里漂移件标 `plan_changed` 其余照常、自动重试不碰漂移件）。另修了一处**夹具失真**：`tests/delivery-queue-query.test.ts` 直接 INSERT 任务时把 `spec_sha256` 写成 `"a".repeat(64)`，真实写入路径永远等于计划指纹——夹具必须照生产来，否则新规则一上线就把三个老用例打成红。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **204 文件 / 1428 用例 PASS**；`npm run build` PASS。

### 25.135 只说「不一致」等于把决定丢回去：顺带给出重做的代价（2026-12-05，第一百三十五轮）

**问题**：§25.134 会让卡片在漂移时说「这条用的是旧版本内容」。但用户的下一个问题必然是「那现在重做要多久、占多少盘」——而这两个数我们本来就有（§25.114 的预算估算），只是没在这条路径上说。把决定所需的信息拆成两处，等于让用户自己拼。

**做法**：`redoCostLine(durationMs)` 返回「重做会重新渲染 48 秒 · 粗估 18.8 MB」，卡片只在漂移时渲染它（`data-testid="redo-cost"`）。

**为什么必须复用同一套口径**：`NOMINAL_BYTES_PER_SECOND`（400 KB/s）与 `formatSpan`/`formatDiskBytes` 都来自 §25.114。同一个东西用两套经验值解释，早晚会在界面上互相矛盾——比如筛选条的批量估算说 19 MB、单卡说 22 MB，用户会不知道信哪个。

**只报渲染那一段**：`redoCostLine` 不把 `JOB_OVERHEAD_MS`（5 秒/任务的起进程与落库开销）算进去。批量预算是「串行总代价」，单条重做问的是「这一条要渲染多久」。两个数字口径不同是有意的，用例把它钉住（`line` 不能包含 `formatSpan(15000)`）。

**沉默的条件**：时长缺失、0、负数、NaN 都返回 `null`，卡片不渲染这一行。宁可少一句话，也不给一个凭空的「约 0 秒」。

**测试**：`tests/redo-cost.test.ts` 4 例（口径一致、与 `estimateBudget` 的字节数相同、不含固定开销、非法输入沉默）。**验收**：`tsc` 0 error；全量 **205 文件 / 1432 用例 PASS**；`npm run build` PASS。

### 25.136 审计只说「删了什么」是不够的：归因与一次性指纹（2026-12-05，第一百三十六轮）

**问题**：v31 的 `reclaim_records` 记了结论（删了哪些路径、多少字节、用了哪份清单指纹），但没记**谁**。一台机器上两个系统账户、或两个人先后用同一台机器时，事后没人能说清那次删除是按谁的判断执行的。没有归因的审计只能证明「发生过」，证明不了「谁决定的」。

同时还有一个更隐蔽的漏洞：同一份清单指纹（`token`）可以被重放。第二次调用会重新算清单——如果文件已经不在了，指纹对不上，会被拦；但只要有人在这两步之间把同名文件放回去，第二次删除就会成功，并写下**第二条看起来一样的审计**。那是一条假证据。

**做法**：

1. **归因**（v32：`ALTER TABLE reclaim_records ADD COLUMN requested_by TEXT NOT NULL DEFAULT 'unknown'`）。取值优先级：调用方显式传入（`requestedBy`）→ 主进程侧的 `operatorIdentity()`（`os.userInfo().username + "@" + os.hostname()`）→ `unknown`。空白字符串不算身份。
2. **一次性指纹**：`reclaim_records` 里已存在同一 `project_id + list_token` 的记录时，再来一次直接抛 `stale_reclaim_list`「这份清单已经执行过一次清理，请重新扫描后再确认」。索引 `idx_reclaim_records_token` 支撑这次查询。
3. **历史行带上人**：`lastReclaimLine` 末尾追加 ` · alice@design-box`；`unknown` 与空值不写——那串字只会让人以为系统坏了。

**为什么身份来自主进程而不是输入框**：本地桌面软件里，一个「操作人」输入框最终会变成永远没人改的默认值，审计价值归零。系统账户 + 主机名是这台机器上真实存在、且渲染层伪造不了的东西。渲染层仍可显式覆盖（`requestedBy`），那是给将来接多用户后端的口子，不是给用户手填的。

**为什么重放要拦在删除之前而不是依赖指纹**：指纹只保证「你确认过的那批文件没变」，它不保证「这次删除还没发生过」。两件事必须分别守。

**测试**：`tests/reclaim-attribution.test.ts` 4 例（显式身份落库、缺省补身份、空白串不算身份、重放被拒且只留一条审计）。另同步：`tests/migrations.test.ts` 与 `tests/migration-v30.test.ts` 的版本断言 31→32、`tests/spec-ipc-fields.test.ts` 的 §15.1 表行补 `requestedBy?`、`tests/reclaim-confirm.test.ts` 两处历史行断言跟随新格式。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **206 文件 / 1436 用例 PASS**；`npm run build` PASS。

### 25.137 「产物不见了」的第一嫌疑人，不是编码器（2026-12-05，第一百三十七轮）

**问题**：交付失败报障里最常见的因果链不是渲染出错，而是**有人刚清理过目录**——成片被当成孤儿删了、草稿目录被移走，下一次交付才发现文件不存在。而错误码（`ffmpeg_exit`、`io_transient`）会把人往编码器方向带。诊断包里原本完全不提清理这件事。

**做法**：

1. `buildDeliveryDiagnostics` 带 `reclaim: { records[], lastAt }`，取本项目最近 **5** 条（`RECLAIM_RECORDS_IN_DIAGNOSTICS`）。诊断包是给人看的，不是流水导出：够看清「最近一次」就够。
2. `reclaimHint(diagnostics, nowMs)`：24 小时内的清理才提示（`RECLAIM_HINT_WINDOW_MS`），文案带上时间、操作者、条数与字节，并直说「产物不见了先看这条」。
3. 摘要从五行变六行（`reclaim` 插在 `audit` 之后、`timing` 之前）——只在有 hint 时出现，其余情况不占位。

**为什么只在时间窗内说**：三个月前的一次清理与今天的失败无关。把无关的旧事摆在摘要里，就是稀释真信号。
**为什么时钟回拨当成「刚刚」**：时间戳异常时宁可多提一句，也不要因为算不出来而沉默——这正是最需要提示的场景。
**为什么身份取 `unknown` 时不写**：`unknown` 写进句子只会让人以为系统坏了；缺人就只说时间与数量。

**测试**：`tests/delivery-reclaim-hint.test.ts` 5 例（窗口内文案、窗口外沉默、无身份、无记录/坏时间、时钟回拨）、`tests/delivery-diagnostics.test.ts` +2 例（审计进诊断包、无清理时是空数组 + null）。
**验收**：`npx tsc -b --noEmit` 0 error；全量 **207 文件 / 1443 用例 PASS**；`npm run build` PASS。

### 25.138 一张失败卡片说不清该往哪修，两张就够了（2026-12-05，第一百三十八轮）

**问题**：失败卡片只讲「这次没跑通」。可真正决定下一步动作的，是**上一跳**：同一份内容上次成功过，那环境、端口、草稿库更可疑；内容在这之间改过，那先怀疑自己刚改的东西。这条信息一直躺在库里（同一计划的历史任务），只是从来没被摆到一起。

**做法**：`previousSuccess(jobs, job)` 在队列里找同 `editPlanId`、同 `target`、`createdAt` 更早、`status === 'succeeded'` 的最近一条；`comparisonNote` 把它压成一句话，挂在卡片上（`data-testid="job-comparison"`）。

**三种结论，三种动作**：

1. 指纹相同 →「v2 同一内容 上次成功用时 41s：这次失败更像环境或端口问题，不是内容问题」；
2. 指纹不同 →「v2 成功过（内容已改）：先确认这次的改动是不是改坏了」；
3. 指纹不全 →「v2 上次成功过，但两次的指纹不全，无法判断内容是否相同」——**不说结论**。

**取舍**：

- 队列只取最近一页（40 条），所以「上一次成功」可能不在窗口里。这时的行为是**不显示**，而不是拿更早的成功冒充最近；删掉一条历史就改变结论，比不说话更糟。
- 创建时间相同视为不可比（要求 `at < created`）：同毫秒的两条任务谁是上一次没有意义，猜一个只会误导。
- 时间不可解析时不编「用时」——半句话的空洞比一句完整的假话诚实。

**测试**：`tests/delivery-comparison.test.ts` 6 例（只认同计划同目标且更早、多次成功取最近、同内容指向环境、内容改过先看改动、指纹不全不下结论、无历史/时间坏掉不编用时）。
**验收**：`npx tsc -b --noEmit` 0 error；全量 **208 文件 / 1449 用例 PASS**；`npm run build` PASS。

### 25.139 同一个原因说三遍也只是一个原因（2026-12-05，第一百三十九轮）

**问题**：队列里三条 `disk_full` 失败，看起来是三条互不相关的错误。用户会分别点三次重试，得到三次同样的失败。等到他自己意识到「这是同一件事」时，已经浪费了三个回合。而真正需要的不是第三条错误说明，是一句量化的建议：腾多少、在哪腾。

**做法**：`src/renderer/src/lib/delivery-env-escalation.ts` 的 `escalateEnvironment(jobs, { disk })`，把同一环境项的重复失败升级成一个动作：

- `REPEAT_THRESHOLD = 3`——两次还能当偶发，三次就不能了；
- 只统计**环境类**错误码（`environmentCheckForCode` 有映射的六个码），内容类失败（`ffmpeg_exit` 等）再多也不升级；
- 只统计**最后一次成功之后**的失败：成功过说明环境已经恢复，此时继续喊会训练用户忽略提示；
- 多个环境项都超阈值时，报失败最多的那一个。

**量化**（`disk_space` 专用，`diskAction`）：

| 已知 | 输出 |
| --- | --- |
| 需要 3.0 GB、只剩 1.0 GB、可清理 4.0 GB | 「这次要写 3.0 GB，磁盘只剩 1.0 GB：至少腾出 2.0 GB（可清理清单里有 4.0 GB）」 |
| 需要 100 B、剩 1 MB | 「磁盘还剩 1.0 MB，够这次的 100 B：失败可能不是空间不足」 |
| 只有剩余空间 | 「磁盘只剩 1.0 GB：先腾出空间再重试」 |
| 什么都没测到 | 「磁盘空间不足：先腾出空间再重试」——**不编数字** |

「空间其实够」这条是刻意写的：重复失败会让用户去删文件，而删文件不解决问题时，删掉的代价是纯损失。

**界面**：提示条放在队列上方（`data-testid="env-escalation"`），一条标题（几次、哪一项）+ 一行动作。渲染拆成独立组件 `EnvEscalationStrip`——面板要 mock 一整套 IPC 才能渲染，而取值逻辑已经在 lib 里单独测过，剩下的只是摆放。

**测试**：`tests/delivery-env-escalation.test.ts` 8 例（两次不升级、内容类不升级、成功过不升级、量化腾空数字、空间够时反向提示、无数字不编数字、多项取最多、空队列/全成功不报）+ `tests/env-escalation-strip.render.test.ts` 1 例（`renderToStaticMarkup`）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **210 文件 / 1458 用例 PASS**；`npm run build` PASS。

**一条被测试纠正的判断**：我最初把「环境恢复过就不喊」实现成「按时间排序取最后一条」，结果是只要最新一条是失败就喊——而真正该比的是「最后一次成功」的时间点。写成 `latestSuccessMs` 之后，用例「失败之后成功过，就不再升级」才真的通过。

### 25.140 重试按钮该知道环境项还没解决（2026-12-05，第一百四十轮）

**问题**：上一轮让队列说出了「同一件事说了三遍」。但按钮还在原地：环境项没解决时点「重试可重试的失败件」，只会把同一个失败再走一遍。用户点三次，得到三次相同结果，然后开始怀疑按钮坏了——他怀疑的不是环境，是软件。

**做法**：`src/renderer/src/lib/delivery-retry-gate.ts` 的 `retryGate({ jobs, health, escalation })` 给出按钮此刻该是什么：

| 条件 | `kind` | 按钮文案 | 点击行为 |
| --- | --- | --- | --- |
| 无拦截 | `ready` | 「重试可重试的失败件（N）」 | 照常重试 |
| 预检点名某项，且确有失败卡在它上面 | `blocked_by_preflight` | 「先处理「磁盘余量」（2 条卡在这里）」 | 不出队，把预检那句话显示出来 |
| 预检过期/没跑，但有重复失败证据 | `blocked_by_environment` | 「先处理「磁盘余量」（3 条卡在这里）」 | 把上一轮的量化动作显示出来 |

三条边界是刻意的：

1. **只拦「确有失败卡在它上面」的环境项**。预检说草稿库有问题、而失败全是 `ffmpeg_exit` 时照常重试——拿别的结论当借口，是另一种撒谎；
2. **`state` 不是 `blocked` 就不算数**（`stale`/`unknown` 都不拦）。过期的结论只能参考，不能当闸门；
3. **次数用尽的失败不算「卡住」**：`attempt === maxAttempts` 的那些本来就不在可重试集合里，让它们撑起一个拦截提示等于骗人。

`environmentCheckLabel(checkId)` 放在 `src/shared/delivery-environment.ts`：错误码到检查项是正向映射，「检查项叫什么」需要反向查，界面不该自己维护第二份名字表。

**界面**：`DeliveryQueue` 现在自己算 gate（它已经有 `jobs` 与 `health`），新增可选 `escalation` 与 `onRetryBlocked`；被拦时按钮 `title` 就是那句说明，点击把说明交回面板的 notice 区。

**测试**：`tests/delivery-retry-gate.test.ts` 7 例（普通重试带条数、预检命中即拦并带 message、预检项与失败无关则放行、`stale` 不拦、无预检时用重复失败证据、次数用尽时不拦、空队列不产生说明）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **211 文件 / 1465 用例 PASS**；`npm run build` PASS。

### 25.141 「这次好了」需要留痕（2026-12-05，第一百四十一轮）

**问题**：一次成功和重试三次后成功，在库里、卡片上、诊断包里长得一模一样。等下次再坏，没人知道上次是哪个错误、失败几次后恢复的——而这恰恰是判断「这次该先查环境还是先查改动」的关键证据。

**做法**：`settle()` 的成功分支写 `facts.recoveredFrom = { attempt, errorCode, at }`：

- 事实源是 **`delivery_events`**，不是任务行。重试复用同一行（`attempt` 自增），行上只剩最后一次结果——第一版用 `WHERE delivery_key = ? AND id <> ?` 查「上一次失败」，永远查不到自己，测试立刻红了；
- `failJob` 的 `failed` 事件补了 `attempt`，否则事件里只有错误码、没有「第几次」；
- 跳过 `attempts_exhausted` 这种收尾事件，它不是一次真实失败；
- `attempt <= 1` 直接返回 `null`：第一次就成功没有「从什么恢复」可言，写一条 `attempt: 0` 的假记录会让「恢复过」这个事实贬值。

**界面**：`recoveryNote(job)` 在成功卡片上补一行「从第 1 次失败恢复（上次失败：ffmpeg_exit）」。失败中的任务不显示这句——还没恢复。旧事件没记原因时写「未记录」，不编错误码；事实字段坏掉时整句不出现，而不是显示半句话。

**测试**：`tests/delivery-recovery.test.ts` 3 例（首次成功无记录、重试后成功带 `{attempt:1,errorCode:'ffmpeg_exit'}`、两次失败的最后一次不带记录）+ `tests/delivery-recovery-note.test.ts` 5 例（文案、首次成功、失败中、未记录、字段坏掉）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **213 文件 / 1473 用例 PASS**；`npm run build` PASS。

### 25.142 「这个方案交过几次」是版本链的问题（2026-12-05，第一百四十二轮）

**问题**：计划粒度的足迹（§25.111）只回答「这一版交过几次」。但用户想知道的是「这个方案交出去过几次、哪一版成的」——v1 失败、v2 成功后，v1 的那些失败从界面上消失了，于是「上次为什么失败」永远没有答案。

**做法**：`src/main/services/delivery-chain.ts` 的 `deliveryChainHistory({ editPlanId, limit })` 按 `variant_id` 串起整条版本链，而不是按 `edit_plan_id`：

- `variantId` 为空（手工建的计划，不属于任何变体）时只回它自己，**不牵连同批次的其它计划**——同批次不等于同一个方案；
- `entries` 按 `rowid DESC` 给出（最近在前），每条形如 `{planId, planVersion, target, status, attempt, startedAt, finishedAt, errorCode}`；
- `versions` 取自**返回页**出现的版本号，升序。这一点写在类型注释里：`limit` 截断后 `versions` 只覆盖这一页，界面不该把它当成「全部版本」；
- `limit` 夹在 1–200。

**界面**：面板在引导条下方加一个 `<details data-testid="plan-history">`，标题就是一句话概括「交付史 5 条（v1–v3）· 最近 v2 mp4 成功（第 2 次）」，展开后逐条列 `v2 · mp4 · 成功 · 第 1 次 · 12-05 07:52`。三条口径：

1. 没交过时写「这个方案还没交过」，不是「交付史 0 条」；
2. 只有一版时不写 `（v3–v3）` 这种范围；
3. 未知状态原样显示，不猜成「成功」；时间坏掉写破折号。

展开才读（`onToggle`），选中计划变化时清空——把上一条计划的交付史挂在新计划下面，比不显示更糟。

**测试**：`tests/delivery-chain-history.test.ts` 5 例（跨版本保留 v1 失败、同版本两目标按写入倒序、无 variant 只回自己、limit 生效、无任务返回空）+ `tests/delivery-chain-view.test.ts` 6 例（未交过文案、跨版本范围、单版不写范围、逐条格式、limit 只截显示、未知状态与坏时间）。

**被自己的守卫拦下两次**：加 channel 后 `tests/delivery-ipc.test.ts` 的「注册 29 个契约 channel」与 `tests/spec-ipc-fields.test.ts` 的「每个注册的 channel 都有表行」同时报红——这正是它们该做的事；补上 SPEC §15.1 表行（channel 面 29 → 30）即恢复。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **215 文件 / 1484 用例 PASS**；`npm run build` PASS。

### 25.143 交付史的一行应该能带你回到那一版（2026-12-05，第一百四十三轮）

**问题**：§25.142 的交付史能回答「交过几次、哪版成的」，但它只是读。用户看到 v1 失败、v2 成功后想回到 v1 看内容，还得自己在计划表里翻——历史与那一版之间断了一截。

**做法**：`src/renderer/src/lib/delivery-chain-jump.ts` 三个纯函数：

- `chainJump(entry, plans)` → `{ planId, inList }`：该版本的计划行是否**当前**在表里；
- `chainJumpLabel(version, jump)` → 能跳说「查看 vN」，不能跳说「vN 不在当前列表」；
- `scrollPlanIntoView(planId, scope)` → 选中后找到 `[data-testid="plan-row-<id>"]`、`scrollIntoView({ block: "center" })` 并 `focus()`，返回是否找到。

每条历史行渲染成一个按钮；`inList === false` 时 **disabled** 并在行尾加「（不在当前列表）」，`title` 说明「换个筛选或换批次」。跳失败（行被筛选掉）时 `setNotice` 明确说「vN 不在当前列表里，换个筛选再找」，而不是点了没反应。

**为什么不直接 `document.querySelector` 到底**：行可能存在但 `scrollIntoView`/`focus` 在 jsdom 里不存在；两个方法都判空并返回布尔，调用方才知道该不该提示，测试也能覆盖「行存在但没法滚」这一态。

**测试**：`tests/delivery-chain-jump.test.ts` 7 例（能跳/不在列表文案、选择器与面板 `data-testid` 一致、找到行会滚动并聚焦、找不到返回 false、存在但无 API 不抛错）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **216 文件 / 1491 用例 PASS**；`npm run build` PASS。

### 25.144 队列要能按「计划」回答，而不是只能按「任务」（2026-12-05，第一百四十四轮）

**问题**：队列头只有任务级计数（进行中 / 失败 / 成功 / 取消）。但用户的单位是**计划**：一个计划的两个目标里 mp4 成了、剪映失败，任务级看是「1 成 1 败」，计划级看是「这个计划部分成功」——这两种说法对下一步动作完全不同。

**做法**：`src/renderer/src/lib/delivery-queue.ts` 加两个纯函数：

- `queuePlanRollup(jobs)` → `{ plans, allSucceeded, partial, failed, inFlight }`，按 `editPlanId` 分组后判档：任一任务 `queued/running/verifying` → 在跑；全部成功 → 全部成功；有成有败 → 部分成功；有败无成 → 失败；只剩取消的不计入任何档。
- `queuePlanLine(jobs)` → 一句话「3 个计划 · 1 个全部成功 · 1 个部分成功 · 1 个在跑」，只列非零项；**只有一个计划时返回 `null`**——那一行任务已经全列在下面了，再重复一遍是噪音。

`DeliveryQueue` 头部在「项目交付队列」之后渲染这条（`data-testid="queue-plan-rollup"`）。

**两个刻意的判断**：

1. `partial` 不并入 `failed`：一成一败时还有东西可看（成功那侧的产物在），而失败件的重复失败由 §25.139 的升级提示单独说，两条信息不重叠；
2. 在跑的优先级最高：有计划还在跑时，不提前把它算成成功或失败——那会让头部数字在几秒内反复跳。

**测试**：`tests/delivery-queue-rollup.test.ts` 5 例（两目标全成、一成一败算部分、全败才算失败且取消不占档、有在跑不提前定档、单计划不说话）。

**验收**：`npx tsc -b --noEmit` 0 error；全量首跑 4 例 5s 超时（`dependency-aware workflow dispatcher`、`workflow artifact store`、`workflow stage claiming`、`自动调度执行`），原样重跑 **217 文件 / 1496 用例 PASS**；`npm run build` PASS。超时仍是并行负载下的旧抖动，处理方式不变：串行复跑确认，不放宽阈值。

### 25.145 汇总行里的数字应该能点进去（2026-12-05，第一百四十五轮）

**问题**：§25.144 的计划级汇总回答「几个计划成了」，但没回答「**哪个**计划没成」。用户看到「1 个部分成功」，仍要在 40 行队列里找那一行。

**做法**：新增 `src/renderer/src/lib/delivery-plan-view.ts`，把分类口径收在一个地方：

- `planBuckets(jobs)` → `{ bucket, planIds }[]`，顺序固定（全部成功 → 部分 → 失败 → 在跑），空档不返回；
- `planViewJobs(jobs, view)`：`view` 是 `{kind:"bucket"}` 或 `{kind:"plan"}`，`null` 时原样返回（保持后端排序）；
- `planViewLabel(view, jobs)`：「只看部分成功（2 个计划）」「只看 1 个计划」。

`queuePlanRollup`（§25.144）改为从 `planBuckets` 派生，避免「头部数字」和「筛选结果」各判一次而给出不一致的结论。队列里每个非空档渲染成按钮，点一次筛到该档、再点取消；筛选中显示「只看… · 清除」。合计不超过 1 个计划时不渲染按钮——没有选择比一个只有一个选项的按钮好。

**两个边界**：

1. 计划还在跑时不放进「成功/失败」档，所以它不会在跑的中途被筛进某个结论里；
2. 只看某一档时，档内**所有**计划的任务都显示，而不是只显示第一个——「只看部分成功」若只给一个计划，用户会以为另一个已经好了。

**测试**：`tests/delivery-plan-view.test.ts` 5 例（顺序固定、按档筛、按计划筛、`null` 原样返回、文案计数）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **218 文件 / 1501 用例 PASS**；`npm run build` PASS。

### 25.146 「没交过」和「被筛掉了」要说清楚（2026-12-05，第一百四十六轮）

**问题**：队列只装交过的活，刚生成、还没点「开始交付」的计划不在里面。一旦按档筛选，这些计划不出现在任何一档里——用户点「只看失败」之后看不见某个计划，会以为它消失了。

**做法**：`src/renderer/src/lib/delivery-untracked.ts`：

- `untrackedPlans(plans, jobs, view)`：**只在筛选激活时**计数；`view === null` 恒为 0，因为那时计划表就在队列旁边，再提醒一遍是噪音；
- `untrackedNote(count)`：`count <= 0` 返回 `null`，不渲染空提示；否则「另有 N 个计划还没交过，不在上面任何一档里」。
- 队列接收可选 `plans` prop（面板传 `plans`），筛选按钮旁渲染 `data-testid="plan-untracked"`；不传 `plans` 就完全不提示，避免在别的调用点上假装知道计划总数。

**为什么数「从未进过队列」而不是「不在当前筛选结果里」**：后者会把「筛选掉了但交过」也算进来，句子就变成永远成立的废话。泡沫只有一种可靠的边界：队列里根本没有它的任务。

**测试**：`tests/delivery-untracked.test.ts` 4 例（无筛选不提醒、只数没交过的、全交过为 0、文案边界）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **219 文件 / 1505 用例 PASS**；`npm run build` PASS。

### 25.147 选中一个计划，队列里那几行要让路（2026-12-05，第一百四十七轮）

**问题**：点计划表的一行，上方卡片切过去了，但队列里属于它的行可能已经滚出视野。两处视线对不上，最坏的解释是「这个计划没有任务」——而它其实刚失败过。

**做法**：`src/renderer/src/lib/delivery-selection.ts`：

- `prioritizeSelected(jobs, selectedPlanId)`：**稳定置顶**，即把该计划的行整体前移、各自组内顺序不变；不是对整个队列排序——排序会打乱「最近写入在前」这个既有语义；
- `selectedRowCount` / `selectionNote`：`0` 条时返回 `null`，否则「选中的计划有 N 条任务，已置顶」。置顶必须说出来，否则用户以为队列顺序本来如此。

队列渲染顺序改为 `prioritizeSelected(filterByGroup(planViewJobs(jobs, planView), filter), selectedPlanId)`——筛选（§25.145/§25.146）与置顶是两个正交维度，置顶在筛选之后做，不会把被筛掉的行捞回来。

**边界**：没有选中（`""`）或选中的计划不在队列里时，原样返回**同一个数组引用**，不做无意义复制——这个函数会被每次渲染调用。

**测试**：`tests/delivery-selection.test.ts` 4 例（稳定置顶、空选中/不存在的计划、计数、文案）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **220 文件 / 1509 用例 PASS**；`npm run build` PASS。

### 25.148 记住上次看的计划，但绝不记住一个已经不存在的（2026-12-05，第一百四十八轮）

**问题**：面板切走再回来（或刷新窗口），选中态回到「第一个方案」，用户得重新找刚才那条——尤其在十几个变体里翻找时最恼人。

**做法**：`src/renderer/src/lib/delivery-selection-memory.ts`：

- `planMemoryKey(projectId)` = `muxi.cep.plan.<projectId>`：记忆**按项目**分开，切项目不会串；
- `parsePlanMemory(raw)`：空串 / 纯空白 / `null` 一律当作没有记忆（不是「记忆了一个空串」）；
- `pickRestoredPlanId(plans, memory)`：记忆里的 id 仍在这批计划里才用它，否则退回第一个可见计划；没有计划时返回空串，**不编 id**；
- `serializePlanMemory(id)`：写回原值，空串表示「回到未选」，让读侧只有一条判断路径。

面板在 `loadPlans` 里用记忆替换「一律取第一个」，并加一个 `useEffect([projectId, selectedPlanId])` 在选中变化时写回。

**为什么记忆要能被安全丢弃**：计划被取代（`superseded`）、被删、或换到别的项目后，旧 id 指的东西已经不存在。此时停在 `a` 上比停止记忆更糟——看起来像选了一个方案，实际什么都没加载。

**测试**：`tests/delivery-selection-memory.test.ts` 5 例（项目隔离、空白归一、命中、失效退化、无计划给空串）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **221 文件 / 1514 用例 PASS**；`npm run build` PASS。

**过程中被编译器纠正两处**：`EditPlanRowDto` 不存在（类型是 `EditPlanViewDto`）；import 追加位置靠 import 语句锚点，先写的裸字符串拼接因 `CRLF` 与既有 `import { ... }` 形状不同而 MISS。

### 25.149 选中计划与入口下拉不许各说各话（2026-12-05，第一百四十九轮）

**问题**：从队列点一条任务、或面板恢复上次的计划后，选中的是「某版计划」，而顶部的批次/方案下拉可能还停在别的地方。同一个界面上两处在说不同的话——用户以为「当前生成入口就是这条计划所属的批次」，一按生成却落到另一批。

**做法**：`src/renderer/src/lib/delivery-entry-sync.ts`：

- `entryFromPlan(plan)`：从计划反查 `{batchId, variantId}`；`batchId` 为空则返回 `null`（不搬数据）；`variantId` 为空时给 `""`，让下拉**至少指向同一批**；
- `syncEntry(current, incoming)`：一致时返回 `null`，避免每次渲染触发多余 `setState`；
- `clearVariantOnBatchChange(nextBatchId, current)`：换批次清掉上一批的方案 id，同一批则原样返回**同一引用**。

**关键的同步方向**：面板里用 `useEffect([plan])` + `lastSyncedPlan` ref，只在**选中计划换人**时对齐下拉。用户手动改下拉不会把计划弹回去——那是一次「浏览」，不是「切换在看哪条计划」。若用 `[plan, genBatch, genVariant]` 做依赖，手改下拉会被 effect 立刻纠正回计划所属批次，等于禁用下拉。

**测试**：`tests/delivery-entry-sync.test.ts` 5 例（反查、缺批次/无计划、方案为空、幂等、换批次清理）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **222 文件 / 1519 用例 PASS**；`npm run build` PASS。

### 25.150 不必进导出页才知道这个项目有没有交付要处理（2026-12-05，第一百五十轮）

**问题**：交付状态只活在导出页。用户在任务页/概览页看到「任务完成」，却不知道这个项目还有几条交付挂在失败上——要不要处理、去哪处理，都得先想起来导出页。

**做法**：

- `src/renderer/src/lib/delivery-project-summary.ts` 的 `summarizeProjectDelivery(jobs)`：只做读数与措辞，不发请求；
- `src/renderer/src/components/ProjectDeliverySummaryCard.tsx`：挂到 `TasksPage`，一次 `delivery.list({projectId, limit: 100})`，只读、只有「刷新」按钮；
- 摘要行形如「12 条交付 · 2 条在跑 · 9 条成功 · 1 条失败 · 其中 1 条可重试」。

**三条计数口径**（都有用例）：

1. **取消不算失败**。`cancelled` 是用户自己的决定，混进「失败」会让人以为系统出了问题；
2. **可重试 = 后端说可重试 且 还有次数**。`attempt >= maxAttempts` 的失败不再提示可重试——否则用户点下去只会得到「次数已用尽」；
3. **语气降档**：失败但无一可重试时用 `warning` 而不是 `danger`——喊「需要处理」却没有可点的动作，是把人往死胡同里引。

概览页只给只读摘要，不给「开始交付」按钮：交付入口只有导出页一处，两处入口会让流程分叉。

**测试**：`tests/delivery-project-summary.test.ts` 4 例（空态、在跑/成功分列、可重试口径、语气降档）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **223 文件 / 1523 用例 PASS**；`npm run build` PASS。

**过程记录**：初版把 `cancelled` 并进 `failed` 并留了一段空的 `partial` 累加，测试通过但那两个设计都是错的——是我读自己代码时发现并改掉的（`cancelled` 计入会让「1 条失败」变成「2 条失败」）。

### 25.151 「去处理」要落到那一条计划上，不是落到导出页（2026-12-05，第一百五十一轮）

**问题**：上一轮的任务页摘要只说「1 条失败」，用户点进去还得自己找是哪条计划、在哪一档。诊断的意义会在这里丢掉一半。

**做法**：

- `firstFailedPlanId(jobs)`：可重试的失败优先（那是能立刻动手的），否则退回第一个失败，两者都没有返回 `null`；
- 卡片把「去处理」变成链接 `/project/<id>/export?plan=<planId>`，只在 `failed > 0` 且拿得到 id 时出现；
- `ExportPage` 读 `?plan=`，传给 `DualDeliveryPanel` 的 `initialPlanId`；面板恢复选中时**这个参数优先于记忆**（`initialPlanId && plans.some(...) ? initialPlanId : memory`），并且仍然校验它还在计划表里——深链不能绕过「计划已被取代」的事实。

**为什么优先可重试而不是先失败的**：先失败的可能是 `disk_full`（要先去清盘）也可能是次数用尽的。跳到「能点重试的那条」让用户至少能立刻推进一件事；跳到一个只能干看的失败，等于把死路指给人。

**测试**：`tests/delivery-project-goto.test.ts` 4 例（可重试优先、次数用尽退化、无失败给 `null`、成功/取消不算）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **224 文件 / 1527 用例 PASS**；`npm run build` PASS。

**过程记录**：模板字符串写进 bash 的 `node -e "…"` 里被 shell 吃掉（`navigate()` 变成零参数，tsc 报 `Expected 1-2 arguments, but got 0`），改用 `edit` 工具写那一行——这是本轮第二次踩同一个坑（前一次在 §25.146 的 `sed`）。

### 25.152 从计划回到它的渲染任务，不靠眼睛找（2026-12-05，第一百五十二轮）

**问题**：上一轮打通了任务页 → 导出页；反向没有。选中一条计划后想知道「它的渲染任务跑成什么样」是自然的下一个问题，但任务页有几百条，翻找等于没有这一步。

**做法**：

- `src/renderer/src/lib/delivery-task-link.ts`：`tasksLinkForVariant(projectId, variantId)`（缺一个就返回 `null`，不指路）、`filterTasksByVariant`（空条件返回**同一引用**）、`variantFilterLabel(count)`；
- 面板标题栏加「看该方案的渲染任务」，跳到 `/project/<id>/tasks?variant=<variantId>`；
- `TasksPage` 读 `?variant=`，`visibleTasks` 先按方案过滤再走搜索词；顶部显示「只看该方案 · N 条 · 清除」，清除即恢复全量。

**为什么按 `variant_id` 而不是计划 id**：任务行没有 `edit_plan_id`（渲染任务先于 CEP 存在），而 `variant_id` 是两边的公共键。用计划 id 会得到一个永远为空的过滤。

**测试**：`tests/delivery-task-link.test.ts` 4 例（链接生成、过滤、引用不变、标签）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **225 文件 / 1531 用例 PASS**；`npm run build` PASS。

**过程记录（两处自伤，都被工具当场抓住）**：①用 `node -e` 做字符串替换时，模板字符串被 shell 吃掉，`navigate()` 变成零参；②替换的锚点文本包含 `</div>` 与它自己的文字，结果把「当前筛选载入 N 条 …」整句吞掉——读完文件发现后补回。**替换前先 `read` 目标行，锚点不要跨内容边界**。

### 25.153 交付足迹徽标直接筛到对应档（2026-12-05，第一百五十三轮）

**问题**：计划表里那列「交过 3 次 · 失败」只是文字。想知道这一档都有谁，得先读文字、再切到队列去选档——中间那一步是纯搬运。

**做法**：

- `bucketForCounts(counts)`（`src/renderer/src/lib/delivery-plan-view.ts`）：`failed > 0` → `failed`；全成功 → `allSucceeded`；有交过但没全成 → `partial`；没交过 → `null`；
- 计划表里徽标在 `bucket !== null` 时渲染成 `<button>`，点击 `setQueueFilter(bucket)`，`title` 说明「只看这一档：失败」；返回 `null` 时保持纯 `<Chip>`（没交付过的计划不该看起来可点）。

**为什么失败优先于「全部成功」**：一条计划既成功过也失败过时，用户关心的是「哪次挂了」，不是「成功了几次」。徽标文案本来也以最后一次状态呈现，但那是时间维度的信息，点击要落到**需要注意的那一档**。

**测试**：`tests/delivery-badge-bucket.test.ts` 4 例（失败优先、全成功、部分成功、没交过不产档）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **226 文件 / 1535 用例 PASS**（首次跑有 1 个 workflow 用例 5592ms 超时，原样重跑即全绿——沿用既有判断：并行负载下的超时抖动，不是回归）；`npm run build` PASS。

### 25.154 计划行尾的快捷交付，但不绕过任何一道门槛（2026-12-05，第一百五十四轮）

**问题**：顶部「开始交付」对准的是选中的计划。用户看到某一行想交，得先选中再点——第一步是纯搬运。

**做法**：`src/renderer/src/lib/delivery-row-action.ts` 的 `rowDeliveryAction(plan, counts)` 返回 `{kind:"start"|"blocked", label, reason}`：

| 计划状态 | 结果 |
| --- | --- |
| `draft` | blocked「先校验」——没通过校验的交付会被拒绝 |
| `rejected` | blocked「先改」 |
| `superseded` | blocked「已取代」——交旧版本没有意义 |
| `validated`/`locked` 且无在跑 | start，交过的标签变「再交一次」 |
| `lastStatus ∈ {queued,running,verifying}` | blocked「在跑」——那不是「再交一次」，是「等它跑完」 |

`startDeliveryFlow(mode, acknowledge, explicitPlanId?)` 加第三个参数，按钮传 `row.id` 并先 `setSelectedPlanId(row.id)`——避免按钮作用于「另一条计划」的错觉。

**失败过不算在跑**：`lastStatus='failed'` 允许重新交，这正是用户要的；用「最近状态是不是在跑」而不是「有没有过任何任务」作为门槛。

**测试**：`tests/delivery-row-action.test.ts` 5 例（新的可交、锁定可交、三态阻断各有原因、三种在跑、失败可再交）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **227 文件 / 1540 用例 PASS**；`npm run build` PASS。

### 25.155 从行尾交付前，先把预检补上（2026-12-05，第一百五十五轮）

**问题**：上一轮给了行尾「交付」按钮，但预检结论是**按选中计划**加载的。用户对另一行点交付，pipeline 会走到 `preflight_failed` 才告诉他环境不行——那是一次白跑。

**做法**：

- `needsPreflightFirst(preflight, nowMs, threshold)`（`src/renderer/src/lib/preflight-view.ts`）：没有结论、结论不可开始、结论过期（默认 10 分钟）、时间不可解析——四种都返回 `true`；
- 面板新增 `startFromRow(planId)`：先 `setSelectedPlanId(planId)`，再按上面的判断跑一次该计划的 `delivery.preflight`，失败就报错并停在这里（附「预检未通过」的提示），成功才继续 `startDeliveryFlow`。

**为什么先跑预检而不是先跑交付**：交付会写 `delivery_jobs` 行、拉渲染、可能占几分钟；预检只是读磁盘与 CLI 版本。代价差两个数量级，顺序应该按代价排。

**为什么该判定放在渲染层而不是服务层**：服务层**已经**在 `startDelivery` 里强制预检（§25.x 的 `preflight_gate`），这里做的是「别让用户点了才失败」的体验层前置，不是重复校验。两层各管一件事：服务层保证正确性，渲染层减少无谓往返。

**测试**：`tests/delivery-preflight-boundaries.test.ts` 追加 4 例（无结论、不可开始、过期/新鲜、时间不可解析）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **227 文件 / 1544 用例 PASS**；`npm run build` PASS。

### 25.156 批量交付要说清「哪几条没起来、为什么」（2026-12-05，第一百五十六轮）

**问题**：批量交付（`startMany`）是逐条处理的，界面却只报「3 条已排队，1 条没起来：<第一条错误>」。用户知道有失败，不知道还有几条、各自什么原因、下一步该干什么。

**做法**：`src/renderer/src/lib/delivery-batch-result.ts` 的 `summarizeBatchStart(result)`：

- 按 `code` 归组（同因合并，`count` 降序、同数按 code 排序，保证输出稳定）；每组带一句**动作**（`preflight_failed` → 「先处理预检列出的环境项」，`budget_exceeded` → 「超出批次时长预算，回去调片段」，未知码 → 「查看错误信息」，不编）；
- 三档文案：全成功「已为 N 条计划排队交付」；全失败「N 条都没起来：<第一组动作>」；局部「N 条已排队 · M 条没起来（2 条…、1 条…）」。

**为什么全失败时只给第一条动作**：此时用户要的是「先干什么」，不是一份清单。清单在 `groups` 里带着（`planIds` 可点），文案只负责指方向。

**测试**：`tests/delivery-batch-result.test.ts` 4 例（全成、局部归组、全败、未知码兜底）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **228 文件 / 1548 用例 PASS**；`npm run build` PASS。

**过程记录**：面板里原来的类型是手写的内联结构，缺 `editPlanId`，`tsc` 报 `TS2345` 当场指出来——改成 `IpcResult<DeliveryStartManyResultDto>` 后才对得上。**手写内联 DTO 是负债**：共享 DTO 改一处，手写版不会跟着变。

### 25.157 批量重试的跳过原因只有一个定义（2026-12-05，第一百五十七轮）

**问题**：`retryFailedDeliveries` 的跳过原因在服务端有三个值（`attempts_exhausted` / `not_retryable` / `plan_changed`），而渲染层与 `global.d.ts` 各自手写 `"attempts_exhausted" | "not_retryable"` 两份。于是 `plan_changed` 这一类跳过**在界面上根本不会出现**——三条里有一条被静默吞掉，用户看到「已重新排队 2 条」却不知道另外几条去哪了。

**改法（单一来源）**：

- `src/shared/schemas/delivery-ipc.ts` 新增 `DeliveryRetrySkipReason` 与 `DeliveryRetryFailedResultDto`；
- 服务端 `RetryFailedResult` 改为 `type RetryFailedResult = DeliveryRetryFailedResultDto`；
- `global.d.ts` 的 `retryFailed` 返回类型改为该 DTO（删掉手写内联结构）；
- 渲染层 `describeRetryOutcome(result: DeliveryRetryFailedResultDto)` 用 `Record<DeliveryRetrySkipReason, {note, action}>` 查表——**将来再加一个原因，编译器会直接报缺项**，而不是等用户发现某类失败凭空消失。

**文案带动作**，不再是「（次数已用尽）」这种只描述状态的说法：

| 原因 | 措辞 | 下一步 |
| --- | --- | --- |
| `attempts_exhausted` | 次数已用尽 | 先修根因，或用「重新生成」换一条新任务 |
| `not_retryable` | 重跑也不会变 | 按错误码处理环境或输入，再重建任务 |
| `plan_changed` | 计划内容已改 | 旧任务对应的是上一版内容，需要重新开始交付 |

**测试**：`tests/delivery-retry-outcome.test.ts` 4 例（三种原因的措辞与动作、`plan_changed` 单独成句、三因同现按字母序稳定、全空时明说）。既有 `tests/delivery-queue-lines.test.ts:202` 的断言随文案更新（原文断言「跳过 1 条（次数已用尽）」——它把一个**缺信息的说法**写成了期望值，这正是文案升级要改的地方）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **229 文件 / 1552 用例 PASS**；`npm run build` PASS。

### 25.158 渲染层的 IPC 类型不再手写一份结构（2026-12-05，第一百五十八轮）

**问题**：`src/renderer/src/types/global.d.ts` 里还有三处**匿名结构**直接写进返回类型：

| 方法 | 手写的内容 | 与服务端的差 |
| --- | --- | --- |
| `editPlans.createFromBatch` | `{ created; skipped[{variantId,reason:string,detail}]; failed[...] }` | 服务端 `reason` 是 `"already_planned" \| "variant_not_ready"` 的**联合**，界面侧放宽成 `string` |
| `delivery.start` | `{ jobs: DeliveryJobViewDto[] }` | 服务端还返回 `plan` / `reused` / `revived`，界面侧一个都看不到 |
| `delivery.exportDiagnostics` | `{ path: string }` | 一致，但同样是无名结构 |

第一条是真隐患：`reason` 被放宽成 `string` 之后，界面里 `reason === "already_plan"` 这种拼写错误不会被编译器拦住——它只会永远走不到那个分支。第二条则是「手上有的信息看不见」。

**改法**：共享 schema 增加三个命名 DTO（`DeliveryStartResultDto`、`EditPlanFromBatchResultDto` + `BatchPlanSkipDto`/`BatchPlanFailureDto`、`DeliveryExportResultDto`），`global.d.ts` 三处改为引用；再加一条**编译期断言**（`tests/global-ipc-dto-names.test.ts` 顶部）：`StartDeliveryResult`、`BatchPlanOutcome` 必须可赋给对应 DTO——多字段可以（服务端返回 superset），少字段或类型不兼容会直接编译失败。

**棘轮**：`expect(source).not.toContain("Envelope<{")`。匿名信封形状是漂移的入口：它和 zod 契约各写一份，谁也不报错。以后想再图省事内联一个结构，测试会先红。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **230 文件 / 1555 用例 PASS**；`npm run build` PASS（3.23s）。`Envelope<{` 在 `global.d.ts` 中出现次数 **0**。

### 25.159 项目类 IPC 也有入参契约，`plan: unknown` 不再糊过去（2026-12-05，第一百五十九轮）

**问题**：交付面早就有 `LockInput<入参DTO, z.input<typeof schema>>` 的编译期锁，项目面没有。`projects.applyRelocation` 在 `global.d.ts` 与 preload 里都写成 `plan: unknown`：界面把 `planRelocation` 的返回值原样塞回去，中间没有任何一步证明这个对象真的带着 `digest` / `entries` / `confirmation`。主进程的 `applyRelocationSchema` 会在运行时拦住，但用户看到的是「传了却失败」，而不是编译期就知道。

**改法**：

1. 新建 `src/preload/project-contracts.ts`（纯类型、无 import，理由与 `ipc-contracts.ts` 相同：preload 的 `rootDir` 是 `src/preload`，引用带依赖的模块会触发 TS6059）。六个形状：`ProjectCreateInput`、`ProjectIdInput`、`ProjectRenameInput`、`ProjectRelinkInput`、`ProjectRelocationPlanInput`、`ProjectApplyRelocationInput`（含 `RelocationPlanInput` 与 `RelocationEntryInput`）。
2. preload 与 `global.d.ts` 的十处内联形状改为引用它们。
3. `tests/ipc-input-projects.test.ts` 用 `Equal<X, Y>` **双向**比较 `z.input<typeof schema>`：多一个字段、少一个字段、把可选写成必填都会 `TS2344`。

**反证**（做了再撤回）：给 `ProjectRenameInput` 加一个 `newName2?: string`，`tsc` 立刻报 `tests/ipc-input-projects.test.ts(31,23): error TS2344: Type 'false' does not satisfy the constraint 'true'`；撤回后 0 error。说明这条断言不是装饰。

**顺带修掉的真实类型松动**：`ProjectsPage.tsx` 的 `RelocationPreview.plan` 从 `unknown` 变成 `RelocationPlanInput`，`setConfirm` 处补一次显式 `as RelocationPlanInput` 并注明「主进程 zod 会再校验一遍」——`unknown` 换成结构类型后，一旦服务端返回结构变化，`tsc` 会在界面处报错，而不是等运行时被 zod 拒。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **231 文件 / 1557 用例 PASS**；`npm run build` PASS（3.25s）。

**遗留**：`assets` / `batches` / `workflows` 三组入参仍是内联形状，契约化属于同类工作，按组逐批推进（下一轮从 `batches` 开始）。

### 25.160 批次类入参从匿名 `z.object` 提升为命名契约（2026-12-05，第一百六十轮）

**问题**：`batches.assignTemplates` / `assignOutros` / `packagingAssignments` / `savePlan` 的校验规则是**直接写在 handler 里的匿名 `z.object({...})`**。匿名意味着没有名字可以被引用、被导出、被比较——界面那边只能各自再写一份内联类型，两边不一致时编译器一声不响（§25.159 的项目面是同一类问题的前一半）。

**改法**：

1. 四个 schema 提到 `src/shared/schemas/ipc.ts` 具名导出（`assignTemplatesSchema` / `assignOutrosSchema` / `packagingAssignmentsSchema` / `savePlanSchema`），handler 改为 `validate(<named>, raw)`——校验规则一字未改，只是有了名字。
2. 新建 `src/preload/batch-contracts.ts`（纯类型、无 import）：`BatchAssignTemplatesInput`、`BatchAssignOutrosInput`、`BatchPackagingAssignmentsInput`、`BatchPlanSegmentInput`、`BatchSavePlanInput`，以及 `PackagingStrategy` 联合。
3. preload 与 `global.d.ts` 的八处内联形状改为引用。
4. `tests/ipc-input-batches.test.ts` 用 `Equal<>` 做**双向**比对（`z.input` vs 契约类型），另有三条运行期用例守住 schema 自己的边界：空 `templateIds` 被拒、101 个 outro 被拒、`candidateId` 必须显式给出（可为 `null`，但不能省略）。

**为什么不是「反正运行时 zod 会拦」**：zod 拦的是**值**，拦不住**调用形状**。界面少传 `candidateId`、把 `strategy` 拼成 `balancedRotation`，运行时才会失败，而失败发生在用户点了按钮之后。契约在编译期就把这类问题挡在按钮之前。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **232 文件 / 1560 用例 PASS**；`npm run build` PASS（3.52s）。

**遗留**：`assets`、`workflows`、`approvals`、`templates`、`outros`、`quality` 等组的入参仍是内联形状或 handler 内匿名 schema，按组继续收敛。

### 25.161 工作流类入参契约：作废阶段必须有令牌，GC 必须显式确认（2026-12-05，第一百六十一轮）

**问题**：`workflows` 的十一个方法里，七个 handler 用匿名 `z.object` 校验，界面另写一份内联类型。其中两个形状藏着不可省的安全语义，而内联类型把它们写成了普通字段：

1. `invalidateStage` 的 `previewToken`（`z.string().uuid()`）是「这次作废对应哪次预览」的凭据。界面上它只是一个 `string`，看起来和 `reason` 同级；缺了它服务端才拒——用户点按钮之后才知道作废不了。
2. `artifactGcRun` 的 `confirm: z.literal(true)`。`true` 是字面量，不是 `boolean`：写成 `confirm: someBoolean` 的代码永远不会通过，而内联类型里写的正是 `true` 之外还允许别的东西。

**改法**：

1. 七个 schema 提到 `src/shared/schemas/ipc.ts` 具名导出：`workflowCreateSchema`、`workflowDispatchSchema`、`workflowEventsSchema`、`workflowStageRefSchema`、`workflowInvalidateStageSchema`、`workflowGcRunSchema`，以及单字段的 `runIdOnlySchema`（`workflows.get` 用它，顺手把 handler 里那处内联替换掉）。
2. `src/preload/workflow-contracts.ts` 九个形状；preload 十一处、`global.d.ts` 整块改为引用（这个块是逐行重写的，避免字符串替换在别的命名空间误命中）。
3. `tests/ipc-input-workflows.test.ts`：九条 `Equal<>` 双向断言 + 三条运行期边界（作废缺令牌被拒、GC 缺 `confirm` 被拒、`confirm: false` 被拒）。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **233 文件 / 1563 用例 PASS**；`npm run build` PASS（3.45s）。

**遗留**：`assets`、`templates`、`outros`、`quality`、`approvals`、`exports`、`providers`、`ai` 等组仍是内联形状。下一轮做 `assets`（`import`/`probe`/`relink` 一族，参数含路径与批量选择，最容易传错）。

### 25.162 素材组补齐契约，匿名 schema 开始只减不增（2026-12-05，第一百六十二轮）

**素材组**：handler 一侧其实早已具名（`importAssetSchema` / `projectIdSchema` / `assetIdSchema`），缺的只是界面侧仍在 `preload` 与 `global.d.ts` 各写一份内联形状。新增 `src/preload/asset-contracts.ts`（`AssetImportInput` / `AssetProjectInput` / `AssetRefInput`），两处改为引用，`tests/ipc-input-assets.test.ts` 做三条双向断言 + 一条「空路径必须被拒」（空串到服务端只会变成「没有文件」这种无从下手的错误）。

**棘轮**：`register-ipc.ts` 里仍有 **76** 处 `validate(z.object({...}), raw)`。一次性全部具名是一次大改，风险与收益不匹配；但可以**冻结数量**。`tests/ipc-anonymous-schema-baseline.test.ts`：

1. 统计 `validate(z.object(` 的出现次数，要求**精确等于** 76——降了却不更新基线，说明有人绕过了这条记录；升了就是新写的匿名形状。
2. 对已契约化的五条主线（`assets:import`、`batches:savePlan`、`workflows:dispatch`、`projects:create`、`delivery:start`）逐个切片断言 handler 体内**不含** `validate(z.object(`，防止「新加一个方法又顺手写了个匿名的」。

**反证**（做了再撤回）：把基线从 76 改成 75，用例立刻红（`expected 76 to be 75`）；改回后绿。说明它是精确计数，不是装饰性的上限。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **235 文件 / 1567 用例 PASS**；`npm run build` PASS（3.14s）。

**口径变化**：从这一轮起，「匿名 schema」不再是可以随手新增的写法——新增就破基线。剩余 76 处按组逐轮命名，每轮把数字往下调。

### 25.163 批次剩余十二个入口契约化：挖出「界面传不进去」的真漂移（2026-12-05，第一百六十三轮）

第 160 轮只覆盖了 `batches` 组的四个入口（派发模板/片尾、打包分配、保存计划）。剩下十二个仍是匿名 `z.object`：创建批次、改预算、估算、生成计划、方案列表、片段列表、校验、相似度、版本列表、恢复版本、开始渲染。逐个具名之后，第一个被编译器逼出来的东西是这个：

> `batches.create` 的服务端 schema 一直有 `maxHookReuse`（钩子里最多复用几次）和 `maxEndingReuse`（结尾同理），但 `src/preload/index.ts` 的内联类型里**没有这两个字段**。界面传不进去 → zod 拿不到 → 批次只能落默认值。用户在编排页设的复用上限，从来没有到过服务端。

这不是「类型写得不好看」，是功能被静默截断。两个字段补进契约之后，界面的类型检查立刻能提示「这个参数存在」，而之前连提示的机会都没有。

**做法**

1. `src/shared/schemas/ipc.ts` 新增八个 schema：`renderWorkflowContextSchema`、`batchCreateSchema`、`batchUpdateBudgetSchema`、`batchEstimateSchema`、`batchIdOnlySchema`、`variantIdOnlySchema`、`batchRestoreVersionSchema`、`batchStartRenderSchema`（`workflow` 引用共享的渲染上下文 schema，不再抄一遍）。
2. `register-ipc.ts` 的十二处匿名替换成具名；匿名 `validate(z.object(` 计数 **76 → 63**，棘轮基线同步下调。
3. `src/preload/batch-contracts.ts` 追加七个输入形状（含被漏掉的两个复用上限），`index.ts` 的 `batches` 块改为引用它们。
4. `tests/batch-input-schemas.test.ts`：七个形状的**双向** `Equal`（键集合 + 可选性逐字相等），外加三条行为用例——服务端确实接受并保留 `maxHookReuse`/`maxEndingReuse`；越界（21）仍被拒；`startRender` 的 `workflow` 可省略、也可带幂等键。

**既能抓漂移、也不误报**

`Equal` 用的是「函数同构」比较而不是 `extends` 单向可赋值：单向可赋值放过「界面多一个字段」和「可选性写反」这两类最常见的漂移，而这正是本轮要防的。代价是契约文件与 schema 必须**逐字段**对齐，多写一个可选字段就红——对入参来说，这个严格度是对的。

**验收**：`tsc -b --noEmit` 0 error；全量 **236 文件 / 1571 用例 PASS**；`npm run build` PASS。反证：把 `BatchCreateInput.maxHookReuse` 删掉，`tests/batch-input-schemas.test.ts` 顶部七条断言之一 `TS2344`。

### 25.164 Provider 入参契约化：读角色的枚举把「拼错」和「没设」分开（2026-12-05，第一百六十四轮）

这一组有八个匿名 `z.object`，是全仓库风险最高的一组：`apiKey` 是密钥，`role` 决定哪家模型处理剧情分析还是开发者代码，`modelId` 决定测的是哪个模型。字段名或枚举值写错不会报错，只会把东西送到别的地方。

契约化过程中确认了一处真实的行为缺陷：

> `providers.setRole` 用九个角色名的严格枚举，`providers.getRole` 却用 `z.string().min(1)`。于是角色名打错一个字母（`stroy_analysis`）时，读角色不会报错，服务层查不到配置就返回 `null`，界面把它显示成「未配置」；用户以为没设过，其实只是拼错了。

现在读写共用一个 `agentModelRoleSchema`：拼错就是参数错误（`invalid_input` 带 `role` 字段），不再伪装成「没有配置」。界面侧的 `AgentModelRole` 联合类型与 schema 的取值集合用 `Equal` 锁死，新增角色必须两处同时改。

**做法**

1. `src/shared/schemas/ipc.ts` 新增 `agentModelRoleSchema` 与七个入参 schema（`providerCreateSchema`、`providerUpdateSchema`、`providerIdOnlySchema`、`providerModelsSchema`、`providerAddModelSchema`、`providerTestModelSchema`、`providerSetRoleSchema`、`providerGetRoleSchema`）。
2. `register-ipc.ts` 十处替换为具名；匿名 `validate(z.object(` 计数 **63 → 55**，棘轮基线下调。
3. 新增 `src/preload/provider-contracts.ts`（九个类型，含 `ProviderUpdateInput` 的「不改密钥就不传 `apiKey`」语义），`index.ts` 的 `providers` 块整体改为引用它。
4. `tests/provider-input-schemas.test.ts`：九个 `Equal` 断言 + 四条行为用例——拼错角色名被拒、`agent_developer_slow` 被拒、创建必须带密钥而改名不必、`testModel` 提示词 2001 字被拒。

**取舍**

`ProviderUpdateInput.apiKey` 保持可选且 `min(1)`：允许「不传」表示不换密钥，不允许传空串表示「清空密钥」。密钥清空没有语义（Provider 没密钥不可用），把空串留给「忘了填」的误操作更安全。

**验收**：`tsc -b --noEmit` 0 error；全量 **237 文件 / 1576 用例 PASS**；`npm run build` PASS。

### 25.165 两个聊天入口的历史上限对齐：1300 字的消息曾让其中一个入口整次失败（2026-12-05，第一百六十五轮）

`ai:agentChat` 的历史单条上限是 **1200**，`ai:portfolioChat` 是 **1600**。界面只有一种拼装方式——拿当前对话的最后 8 条直接发出去，单条内容**没有裁剪**。

于是同一个动作在两条路径上表现不同：模型回一段 1300 字的分析，用户接着提问——

- 在「作品集」入口：正常；
- 在「项目 Agent」入口：整次 `invalid_input`，界面上只会显示参数错误。

用户看到的是「聊天坏了」，而真实原因是上一句回复太长。这类缺陷不会在短对话里出现，只在真正用过一阵子之后出现。

**做法**

1. `src/shared/chat-limits.ts`：`CHAT_HISTORY_CONTENT_MAX = 1600`、`CHAT_HISTORY_LIMIT = 8`——主进程与界面共用一份，不把 zod 拖进渲染层包体。
2. `src/shared/schemas/ipc.ts` 的 `chatHistoryEntrySchema` 与两个 chat schema 都引用它；顺带把九个 AI 入参全部具名化（`aiAnalyzeSchema`、`aiRequestPreviewSchema`、`portfolioKnowledgeSearchSchema`、`portfolioChatSchema`、`agentChatSchema`、`agentRunStartSchema`、`agentRunIdSchema`、`agentRunListSchema`）。
3. `src/renderer/src/lib/chat-history.ts`：`trimChatHistory(lines, {limit, maxContent})`——只做两件事：取最近 N 条、把超长内容截到上限并补「…」。`role` 与顺序不动，入参数组不改。
4. 三处调用点（`AgentPage`、`AgentWorkbenchPage` 的两个入口）改为先裁剪再发。

**为什么在界面裁、而不是把服务端上限调大**

服务端上限是防护，不是容量声明。把 1200 调成 1600 只是把失败点往后挪，一旦模型输出更长又会重现。界面先裁是确定性的：发出去的内容永远在协议范围内，且截断在消息里可见（末尾「…」），用户能看出历史少了一截。

**取舍**：截的是**尾部**（保留开头）。历史消息是上下文而不是证据，开头通常带主题，尾部丢掉的代价最小；反过来截头会让模型以为对话从中间开始。

**验收**：`tsc -b --noEmit` 0 error；全量 **238 文件 / 1586 用例 PASS**；`npm run build` PASS。用例：`tests/ai-input-schemas.test.ts`（1300 字在两个入口都通过、1601 字都拒、第 9 条历史被拒、`approved` 只能是 true）、`tests/chat-history.test.ts`（条数、截断、角色、不可变、上限可注入）。

### 25.166 开发者对话的历史也是同一条上限（2026-12-05，第一百六十六轮）

上一轮把两个 AI 聊天入口的历史内容上限统一到 1600 并让界面先裁剪。开发者对话是**第三条**路径，上限 2000，界面同样只做 `slice(-8)`。

同一个「历史消息」概念在仓库里曾有三个数：1200、1600、2000。结局是一样的：只要界面按一种方式拼装，总有一个入口会在某条长回复之后整次失败。这轮把开发者对话也接到共享上限上：

- `developerChatSchema` 的 `message` 仍允许 4000（开发者描述问题确实更长），但 `history` 用 `chatHistoryEntrySchema` + `CHAT_HISTORY_LIMIT`；
- `AgentWorkbenchPage` 的开发者发送改用 `trimChatHistory(developerChat)`；
- 五个入口具名化（`developerChatSchema`、`developerPatchIdSchema`、`developerCheckSchema`），匿名计数 **44 → 39**。

**为什么消息上限保持 4000 而历史统一 1600**

消息是用户此刻要说的话，长度是用户意图；历史是模型给的上下文，长度由模型决定、用户无法控制。前者可以放宽（用户自己承担啰嗦的代价），后者必须有确定上限（否则一次长回复就毁掉后续对话）。

**验收**：`tsc -b --noEmit` 0 error；全量 **239 文件 / 1591 用例 PASS**；`npm run build` PASS。用例 `tests/developer-input-schemas.test.ts`：1600 通过 / 1601 拒、第 9 条历史拒、4000 字消息通过 / 4001 拒 / 空白拒、补丁 id 必须 uuid、验证命令只允许三种（`npm test` 这种字符串被拒——它必须走白名单枚举，不能被拼成 shell 命令）。

### 25.167 剧情知识图谱的入参：错位的代价是「挂错人」（2026-12-05，第一百六十七轮）

这一组和前面几组不同。批次、provider、聊天历史的字段写错，结果是参数被忽略或报错；图谱的字段写错**不会报错**——实体「张三」和「张二」是同一个 schema 的两个合法输入，把线索挂到另一个事件上也是合法输入。所以这组的契约值得逐字段钉死。

**发现的语义分叉**：审阅这件事有两个枚举，之前混在一起看：

- `reviewStatus`（写入用，四值）`inferred | needs_review | human_confirmed | rejected` —— AI 推断出来的东西初始是 `inferred`；
- 人审的目标状态（三值）`needs_review | human_confirmed | rejected` —— **不能把一条记录「审成 inferred」**。

两者如果共用一个 schema，界面上就会出现「把这个实体审阅为：inferred」这种无意义选项，而服务端会照单接受。现在拆成 `storyReviewStatusSchema` 与 `storyReviewTargetSchema`。

**八个 handler 具名化**：`storyReviewSchema`、`storyReviewImpactSchema`、`storyEntityCreateSchema`、`storyEventCreateSchema`、`storyRelationCreateSchema`、`storyEventLinkCreateSchema`、`storyThreadCreateSchema`、`storyCandidateLinkSchema`。匿名计数 **39 → 31**。

**`src/preload/story-contracts.ts`**：八个 Input 类型 + 四个枚举别名，注释写清「审阅目标不含 inferred」「事件关联只有六种因果」。`tests/story-input-schemas.test.ts` 用 `Equal<keyof …>` 双向比较八个形状，再逐条钉住边界：

- `name: "   "` 被 `trim().min(1)` 拒（空白不是名字）；
- `sourceEndMs: 0` 拒、`1` 通过（半开区间不能退化成空区间）；
- `aliases` 51 个拒、`participantIds` 101 个拒（上限是契约的一部分）；
- `linkType: "follows"`、`threadType: "mystery"`、`role: "outro"`、`itemType: "candidate"` 全部拒——拼错的枚举不该被当成新种类默默存下来；
- `subjectEntityId: "张三"` 拒（关系两端必须是 uuid，名字不是 id）。

**一个没改的发现，写在这里备查**：`createEntity` / `createEvent` 的 handler 里有 `if (!projectService.getProjectById(projectId)) throw new Error("项目不存在")`，而 `createRelation` / `createEventLink` / `createThread` / `linkCandidate` 没有这层检查。它不在这轮范围内（属于 handler 行为而非入参契约），但如果服务层没有隐式校验，跨项目挂接就是可能的——下一轮先核实服务层，再决定是否补。

**验收**：`tsc -b --noEmit` 0 error；`tests/story-input-schemas.test.ts` + 棘轮 10 例 PASS；全量 **240 文件 / 1599 用例 PASS**；`npm run build` PASS。

### 25.168 跨项目边界的审计结论：服务层兜住了，但先补证据（2026-12-05，第一百六十八轮）

上一轮结尾留了一个待核实的发现：`createEntity` / `createEvent` 的 handler 会先查「项目是否存在」，而 `createRelation` / `createEventLink` / `createThread` / `linkCandidate` 没有那层检查。这轮读完服务层，结论是**四者都已经在服务层校验**，handler 那层检查对前两者是冗余（无害）。

具体证据（`src/main/services/story-knowledge-service.ts`）：

- `createStoryRelation`：`assertProjectEntity(db, projectId, subjectEntityId)` 与 `objectEntityId` 各一次；
- `createStoryEventLink`：两端事件的查询都带 `WHERE id = ? AND project_id = ?`；
- `createStoryThread`：逐个 `events[].eventId` 同样带 `AND project_id = ?`，且 `previousTimelineKey` 校验沿原剧时间线递增；
- `linkCandidateToStoryEvent`：候选与事件都带 `AND project_id = ?`，另有两条更细的约束——`candidate.asset_id !== event.source_asset_id` 报「必须来自同一原视频」，时间段无重叠报「没有重叠，不能建立证据关联」；`threadId` 还会校验该事件确实属于该剧情线。

**但「我读过，所以安全」不是证据。** 这类错误是图谱里最贵的一种：把 A 剧的人物接进 B 剧，界面照常显示、导出照常成功，只有成片里两个人莫名其妙认识。所以补 `tests/story-cross-project.test.ts` 五条：

1. 甲剧人物 + 乙剧人物建立关系 → 拒「不属于当前项目」；
2. 甲剧事件与乙剧事件建立因果 → 拒；
3. 剧情线混入乙剧事件 → 拒，**并断言整条回滚**（`story_threads` 里 0 行）——半成功会留下一条只有两个事件之一的线；
4. 乙剧的高光候选挂到甲剧事件 → 拒；
5. 同项目但不同原视频的候选挂事件 → 拒「必须来自同一原视频」（同项目不等于同一集，跨集挂接会让证据时间码失去意义）。

**顺手记下的两个实现事实**：`candidates` 表没有 `title` 列（描述字段是 `reason`），列顺序是 `(id, asset_id, project_id, …)`——不是直觉上的 `(id, project_id, asset_id, …)`。写测试时我先按直觉写，`table candidates has no column named title` 与 `FOREIGN KEY constraint failed` 各报一次，都是这条顺序/命名差异造成的。

**验收**：`tsc -b --noEmit` 0 error；`tests/story-cross-project.test.ts` 5 例 PASS；全量 **241 文件 / 1604 用例 PASS**；`npm run build` PASS。

### 25.169 匿名的 IPC 入参清零：从「冻结基线」到「结构上不允许」（2026-12-05，第一百六十九轮）

从 §25.162 开始的棘轮一共走完七轮，把 `validate(z.object({ ... }), raw)` 从 **76 处降到 0**。这轮把最后 8 处收掉，并把「数量为 0」升级成结构约束。

**这轮具名化的 26 处**

- 扫描：`scanStartSchema`、`scanIdSchema`（`status` 与 `cancel` 共用）；
- 素材证据：`evidenceAssetSchema`（`ensure` / `transcribe` 共用——两处原本各写一遍，改一处忘另一处就是「重新转写却不重建分镜」这类错）；
- 候选审阅：`candidateReviewSchema`、`candidateEvidenceSchema`、`candidateIdSchema`；
- 模板与片尾：`templateListSchema`、`templateCreateSchema`、`templateUpdateSchema`、`outroListSchema`、`outroCreateSchema`、`outroUpdateSchema`。`update` 用 `create.omit(...).extend(...)` 派生——更新的字段集合是创建的子集加 id 与 `enabled`，派生比复制更不容易漂；
- 备份与诊断：`backupCreateSchema`、`backupPreviewSchema`、`backupRestoreSchema`、`diagnosticsExportSchema`；
- 其余：`packagingChooseAssetSchema`（只允许「选模板」「选片尾」两种用途）、`agentActivityLimitSchema`、`metricsDaysSchema`（三处 `{days}` 共用）、`agentActionListSchema`、`actionIdSchema`、`chatScopeSchema`（三条聊天入口共用）、`approvalCreateSchema`、`exportRenderSchema`、`updateSetTokenSchema`。

**两处刻意留在 `register-ipc.ts` 的局部常量**

`agentActionUndoSchema` 的 `confirm` 是 `z.literal(agentActionJournal.UNDO_CONFIRMATION_TEXT)`，`workflowAutoConfigSchema` 的上下限来自 `AUTO_DRIVER_LIMITS`。把它们搬进 `shared/schemas/ipc.ts` 就得把那两个运行时常量也搬到共享层，代价大于重复八行。它们仍然是**具名**的，因此满足棘轮的要求。

**棘轮从「计数」升级为「结构」**

新增第三条用例：扫 `src/main/ipc` 目录下所有 `.ts`，任何 `validate(z.` 都算违规（报文给 `文件:行号`）。这样以后新增文件、或者有人写 `validate(z.string())`，都会红——不只是 `z.object`。

**验收**：`tsc -b --noEmit` 0 error；`tests/ipc-anonymous-schema-baseline.test.ts` 3 例 PASS；全量 **241 文件 / 1605 用例 PASS**；`npm run build` PASS。

### 25.170 渲染层出参类型：从扫描分组开始具名（2026-12-05，第一百七十轮）

入参那条线走完之后（§25.169），`global.d.ts` 里还剩 **155 处 `Promise<unknown>`**。它们的意思是「界面自己断言返回值」——断错了编译器不说话，运行时才在某个字段上崩。

这轮从**扫描**分组开始（5 个方法），理由不是它最重要，而是它的错误形状最典型：

- `status` 与 `latest` 都可能返回 `null`（还没有扫描任务）；
- `start` 与 `cancel` 一定返回一行；
- `list` 返回数组。

四处都写成 `Promise<unknown>` 时，调用方要自己记得哪个能是 null。现在：

```ts
type ScanRunDto = import("../../../shared/dto/scan").ScanRunRow;
type ScanResult<T> = import("../../../shared/schemas/ipc").IpcResult<T>;

scan: {
  start:  (...) => Promise<ScanResult<ScanRunDto>>;
  status: (...) => Promise<ScanResult<ScanRunDto | null>>;
  latest: (...) => Promise<ScanResult<ScanRunDto | null>>;
  list:   (...) => Promise<ScanResult<ScanRunDto[]>>;
  cancel: (...) => Promise<ScanResult<ScanRunDto>>;
}
```

**两个编译边界，是这轮真正学到的东西。**

第一版把 `ScanRunDto` 指向 `main/services/scan-service` 的 `ScanRunRow`，`tsc -b --noEmit` 一声不响，`npm run build` 立刻报：

```
src/preload/index.ts(38,33): error TS6059: File 'src/main/services/scan-service.ts'
is not under 'rootDir' 'src/preload'.
```

原因是 preload 的 tsconfig 以 `src/preload` 为 rootDir——**类型 import 也受编译边界约束**，类型在运行时不存在，但边界是真的。所以把行定义搬到 `src/shared/dto/scan.ts`，`scan-service` 用 `import type` + `export type` 保持原有引用路径不变，preload 与界面都指向 shared。

第二版顺手给 preload 的 `invoke` 加泛型，结果 shared 也不在 preload 的 rootDir 里（同样的 TS6059）。结论：preload 是薄桥，**声明留在 `global.d.ts`，实现保持泛型透传**——两边各写一份类型时才有漂移风险，而这里只有一份声明。

**顺手清掉的一处环境垃圾**：`src/` 下躺着 23 个无主的编译产物（如 `src/main/services/scan-service.js`），每个都有 `.ts` 兄弟。vitest 解析测试里的相对 import 时会优先命中这些 `.js`，于是 `vi.mock("../src/main/database/connection")` 失效，报 `Cannot read properties of undefined (reading 'getPath')`——看起来像产品 bug，其实是陈旧产物遮蔽了源码。删除后（`npm run build` 复跑确认不会重新生成，产物在 `dist/`）测试恢复。

**棘轮**：`tests/renderer-dto-coverage.test.ts` 冻结 `Promise<unknown>` 数量为 **150**（155 − 5），并单独断言扫描块无 `unknown`、行类型只有一份定义（shared 提供 → main 转出 → 界面引用）。

**验收**：`tsc -b --noEmit` 0 error；`npm run build` PASS；该用例 3 例 PASS；全量 **242 文件 / 1608 用例 PASS**（首跑 4 例 10s 超时，串行复跑 32 例全绿后全量复跑全绿——仍是并行重用例的既有抖动）。

### 25.171 工程与素材的出参类型：把匿名行搬进 shared（2026-12-05，第一百七十一轮）

接着 §25.170 的扫描分组，这轮收 **工程 8 个 + 素材 4 个**返回值。这批比扫描更值得收，因为它们的行结构原本是**匿名内联类型**，散在 `project-service.ts` / `asset-service.ts` / `portability-service.ts` 里，写两遍（`get` 一份、`list` 一份）而不共享。

**搬完后有个细节值得单独说：素材的「列表行」不等于「单行」。**

```sql
-- listAssets：基础行 + 四个派生列
SELECT a.*,
       (SELECT ar.status FROM analysis_runs …)        AS analysis_status,
       (SELECT ar.error_message FROM analysis_runs …) AS analysis_error,
       (SELECT COUNT(*) FROM candidates … 'pending')  AS pending_candidates,
       (SELECT COUNT(*) FROM candidates … 'approved') AS approved_candidates
FROM assets a WHERE a.project_id = ?
```

界面在素材表里读 `pending_candidates` 决定要不要显示「待审 N 条」；这个列**单行查询里没有**。所以 shared 里是两个类型：`AssetRow`（表行）与 `AssetListRow extends AssetRow`（带派生列）。声明成同一个类型，要么让 `list` 的字段变成「可能 undefined」，要么让人在单行上误读 `pending_candidates` 得到 `undefined` —— 两种都是运行时才发现的错。

**迁移计划的 `digest`** 同理：`planRelocation` 返回的 `RelocationPlanRow` 带 `digest`，`applyRelocation` 靠它确认「用户看到的就是要执行的那份」。以前 d.ts 写 `Promise<unknown>`，`applyRelocation(input.plan)` 里的 plan 从哪来、要不要带 digest，全靠读实现才知道。

**做法**：`src/shared/dto/project.ts`（`ProjectRow` / `ProjectRootStatus` / `ProjectOverviewRow` / `RelocationStatus` / `RelocationEntryRow` / `RelocationPlanRow` / `RelocationResultRow` / `SampleProjectRow`）与 `src/shared/dto/asset.ts`（`AssetRow` / `AssetImportRow` / `AssetListRow`）。主进程服务改成 `import type` + `export type`，旧的导出名（`ProjectOverview`、`RelocationPlan`、`RelocationResult`）保留为别名，调用方不用全线改名。界面侧 `global.d.ts` 里 12 个 `Promise<unknown>`／`IpcResponse` 换成具体类型。

**验收**：`tsc -b --noEmit` 0 error；`npm run build` PASS（4.25s）；`tests/renderer-dto-coverage.test.ts` 6 例（新增 3 例：projects 块无 `=> Promise<unknown>`、assets 区分列表行与单行、行类型来自 shared 且服务层只剩转出）；全量 **242 文件 / 1611 用例 PASS**。棘轮 `Promise<unknown>` **150 → 138**。

**一个诚实的注记**：这轮的基线第一次写成 139，跑出来是 138 —— 因为 `grep -c "Promise<unknown>"` 会把注释里提到这个短语的那一行也算进去。改成按 `=>\s*Promise<unknown>` 计数后是 138，测试也改成同样的正则，注释不再影响计数。

**追加（同一轮，被一次复活的文件逼出来的）**：提交前 `src/shared/dto/scan.js` 又出现了（只有 `use strict` 的空壳，来源是某次 emit）。它在 vitest 里会遮蔽同名 `.ts` —— 默认 `resolve.extensions` 把 `.js` 排在 `.ts` 之前。删文件只能治这一次，所以给 `vitest.config.ts` 显式改成源码优先：

```ts
resolve: {
  extensions: [".mjs", ".mts", ".ts", ".tsx", ".jsx", ".js", ".json"],
}
```

改完全量复跑仍 **242 文件 / 1611 用例 PASS**（首跑 4 例 9–11s 超时，串行复跑 32 例全绿后全量复跑全绿 —— 仍是并行重用例的既有抖动）。

### 25.172 模板、片尾、备份、诊断：从 `unknown` 到共享结构，附一个写错就会静默的写入语义（2026-12-05，第一百七十二轮）

接着 §25.170/§25.171，这轮收 **11 处**：`templates` 3、`outros` 3、`backup` 3、`diagnostics` 2。棘轮 **127**。

**第一件值得写下来的事：写入返回的是 id，不是整行。**

```ts
export function createTemplate(input: {...}, db = getDatabase()) {
  const id = randomUUID();
  db.prepare(`INSERT INTO presentation_templates ...`).run(id, ...);
  return id;   // ← string
}
```

界面过去写 `Promise<unknown>`，于是「创建成功后要刷新列表」这件事只能靠猜：拿到的是新行（可以直接插进本地 state）还是 id（必须重新拉）？现在声明成 `IpcResult<string>`，调用方一看就知道要 `await list()`。

`updateTemplate` / `updateOutro` 返回 `undefined`（`changes === 0` 时抛错），所以是 `IpcResult<void>` —— 声明成行类型的库会让人以为能拿到更新后的对象。

**第二件事：`listTemplates` 原先完全没有返回类型。**

```ts
return db.prepare("SELECT * FROM presentation_templates WHERE enabled = 1 ORDER BY name").all();
```

`node:sqlite` 的 `.all()` 返回 `Record<string, SQLOutputValue>[]`，所以这个函数在类型层面「返回一堆 `SQLOutputValue`」——调用方取值全靠索引签名。现在标成 `PresentationTemplateRow[]`（`as unknown as`，因为驱动不知道表结构），列名与类型都在 `src/shared/dto/presentation.ts` 里写清楚了：`version` / `enabled` 是 SQLite INTEGER，读出来是 `number` 而不是 boolean，这类细节过去没人写下来。

**第三件事：备份与诊断返回的从来不是表行，而是服务层组装的结构。**

`createProjectBackup` 返回 `{ backupPath, manifest }`；`restoreProjectBackup` 返回 `{ projectId, projectName, rootPath, counts }`（界面拿 `projectId` 才能跳过去看恢复出来的工程）；`exportDiagnostics` 返回 `{ folderPath, info, files }`。这三个结构过去只存在于服务层的 `interface` 里，界面侧全是 `unknown`。

这些结构体留在服务层（`BackupManifest`、`BackupPreview`），共享 DTO 是**同一形状的另一份声明**吗？——是，但形状被 `Equal` 级别的断言盯着：`tests/renderer-dto-coverage.test.ts` 断言共享文件导出了全部六个结构、服务层保留自己的名字，字段差异会在下一次改动时由编译器或断言暴露。把服务层 `interface` 直接改成 `export type X = SharedX` 会更彻底，但那是 12 个文件的机械改动，与这轮「先让界面知道返回什么」混在一起会让 diff 看不出重点；留作下一轮。

**顺手统一的一个别名**：扫描块原本引入局部别名 `ScanResult<T>`，其余分组用 `IpcResult<T>`。同一个含义两个名字，读的人要多记一条。现在全文件统一 `IpcResult<T>`（20 处引用随之替换）。

**验收**：`tsc -b --noEmit` 0 error；`npm run build` PASS（3.54s）；`tests/renderer-dto-coverage.test.ts` 10 例；全量 **242 文件 / 1615 用例 PASS**。棘轮 `Promise<unknown>` **138 → 127**。

### 25.173 结构只留一份：服务层的 `interface` 改成别名（2026-12-05，第一百七十三轮）

上一轮把备份与诊断的出参搬进 `shared/dto/maintenance.ts` 时，我故意留下了服务层那份 `interface`，并写「下一轮单独做」。这轮就是那一轮。

```ts
// 之前：形状写两遍，字段靠人工对齐
export interface BackupManifest { formatVersion: number; … }

// 之后：一份定义，服务层只留名字
export type BackupManifest = BackupManifestRow;
export type BackupPreview = BackupPreviewRow;
```

**为什么值得单独一轮**：形状写两遍时，`tsc` 不会报错——两份都「自洽」，只有赋值点上字段不兼容才会红。而这轮之前，界面侧是 `unknown`、服务侧是 `interface`，**连赋值点都没有**，所以漂移可以存在很久。改成别名之后，改动共享 DTO 就等于改动服务层，`tsc` 立刻能看见所有使用点。

同样处理了诊断：`ToolDiagnostic` → `ToolDiagnosticRow`、`DiagnosticsInfo` → `DiagnosticsInfoRow`、`DiagnosticsExportResult` → `DiagnosticsExportRow`。

**两个刻意的取舍**：

1. **保留原名**（`BackupManifest` 而不是强制全员改叫 `BackupManifestRow`）。既有调用点很多，改名会把这一轮的 diff 变成改名 diff，重点被淹没。
2. **没有把共享 DTO 反过来定义在服务层**。原因还是编译边界：界面与 preload 不能 import `src/main/**`（§25.170 的 TS6059）。方向只能是 shared ← main。

**验证方式变了**：上一轮的断言是「共享文件里有这个名字 + 服务文件里还有 `interface`」，这一轮反过来——**断言服务层不再声明 `interface`**：

```ts
expect(service).toContain("export type BackupManifest = BackupManifestRow;");
expect(service).not.toContain("export interface BackupManifest {");
```

后者是这轮真正的守卫：如果哪天有人手滑把 `interface` 加回来，两份定义会再次并存，而这对 `tsc` 完全合法。

**验收**：`tsc -b --noEmit` 0 error；`npm run build` PASS（3.79s）；`tests/renderer-dto-coverage.test.ts` + `tests/backup.test.ts` 22 例；全量 **242 文件 / 1615 用例 PASS**。

### 25.174 批次分组：估算、校验、相似度、分配（2026-12-05，第一百七十四轮）

`batches` 是 `global.d.ts` 里最大的一块（18 个方法、20 处 `unknown`）。这轮收掉 9 处：`create` / `updateBudget` / `list` / `estimate` / `validate` / `similarities` / `assignTemplates` / `assignOutros` / `packagingAssignments`。

**为什么不一次收完**：剩下 9 处（`generatePlan` / `generateStoryPlan` / `variants` / `segments` / `savePlan` / `versions` / `restoreVersion` / `startRender`）的返回是**联表出来的复合行**，`SELECT v.*, r.planner_type AS …` 这种。要写准类型，得先把每张表的列核对一遍；猜出来的类型比 `unknown` 更危险，因为它看起来可信。所以分开做。

**这轮真正有价值的三处**：

1. **`list` 与 `create` 返回的不是批次行，是「批次行 + 预算状态」**。`batch-service.listBatches` 里是 `rows.map((row) => ({ ...row, budget: getBatchBudgetStatus(row.id) }))`。界面要同时显示名额与花费，两个字段组过去都藏在 `unknown` 里。
2. **`validate` 的 `ok` 与 `errors` 是两个独立维度**。`VariantValidation` 里 `ok: false` 时 `errors` 非空，但 `warnings` 可以在 `ok: true` 时也存在——界面如果把 `warnings` 当成「不通过」的提示，就会把可交付的方案拦住。
3. **`estimate` 的 `assumptions` 是给用户看的解释**，不是日志。它说明「为什么产能是 0」（没有已审候选 / 候选缺证据 / 时长都在区间外）。类型化之后界面才能稳定地把它渲染成一段话而不是 `[object Object]`。

**服务层同步收敛**：`BudgetStatus` → `BudgetStatusRow`、`BudgetSeverity` 从共享 DTO 转出、`VariantValidation` / `ValidatedSegment` → 对应的 `Row` 别名。过程里踩到一个真冲突：`budget-service.ts` 自己定义了 `export type BudgetSeverity = "unset" | …`，与我引入的共享同名类型正面相撞（TS2440 / TS2484）——删掉本地那份、只留转出，才是「一份定义」。

**一个差点改错的替换**：按 `list: (input: { projectId: string }) => Promise<unknown>;` 做全局替换时，第一处命中的是 **`clips.list`** 而不是 `batches.list`——`clips` 在文件里排得更靠前。测试立刻报「batches 块里没有 `IpcResult<BatchWithBudgetRow[]>`」，才发现 `clips.list` 被错改成了批次数组。教训：跨命名空间的同形签名不能用裸字符串替换，必须用块内锚点（这轮改成「以 `batches.create` 的完整签名作锚点，再找其后第一处 `list`」）。

**验收**：`tsc -b --noEmit` 0 error；`npm run build` PASS（4.30s）；`tests/renderer-dto-coverage.test.ts` 13 例；全量 **242 文件 / 1615 用例 PASS**。棘轮 `Promise<unknown>` **127 → 118**。

## 26 新版对齐旧版规格（2026-12-05）

**背景。** 旧版链路（`src/main/workflows/short-drama-batch/`：批次 → 方案 → 片段 → 剪映草稿）已经在真机上跑通过；新版是 v30 之后的 CEP + 双交付。本轮按「旧版规格」逐项比对，把旧版有、新版没有的能力补齐，把无法单方面决定的口径**留空**在这里等产品负责人裁定。

### 26.1 能力对照

| 旧版能力 | 旧版实现位置 | 新版状态 | 本轮处置 |
| --- | --- | --- | --- |
| 主轨片段（hook/body/ending） | `variant_segments` → `NativeTimelineSpecInput.segments` | 已对齐（`buildCepSpecFromVariant`） | 无改动 |
| 字幕（OCR 转写，时间线相对） | `captionsForPlan` → 草稿字幕轨 | 已对齐（`spec.captions`，`oversight_only`） | 无改动 |
| 片尾轨（独立轨，main 之后） | `executors.ts:700-745` → `outro` | **缺失** | 本轮补齐：`spec.outro` |
| 模板轨（常驻叠加，main 之上） | 同上 → `template` | **缺失** | 本轮补齐：`spec.template` |
| 纯文本片尾 → 跳过并告警 | `outroSkipped` 警告 | — | 照抄：跳过 + `warnings` |
| image 片尾固定 3 秒 | 硬编码 3000ms | — | 照抄：`IMAGE_OUTRO_DEFAULT_MS` |
| image 模板铺满整条主轨 | `{kind:"image"}` 无时长 | — | 照抄：`durationMs = 主轨总时长`、`loop: true` |
| 片尾/模板路径不可用 → 失败 | `fs.existsSync` 断言 | — | 照抄：抛 `source_missing` |
| 一组多方案、各自一条时间线 | `multi-timeline-assembler` | 已对齐（每方案一份 CEP，独立交付任务） | 无改动 |
| 草稿库 5.9 种子守卫 | `jianying-adapter` | 已对齐（预检 `draft_library`） | 无改动 |

### 26.2 留空项（等产品口径，未擅自改契约）

| 事项 | 代码现在的口径（2026-12-06 MVP 已定案） | 一旦改要动哪里 | 影响面 | 详见 |
| --- | --- | --- | --- | --- |
| 片尾/模板素材没登记为项目素材 | 项目内图片库素材按 `kind: "library"` 实时算 SHA-256 写入 CEP；缺探测时长的未登记视频仍跳过并告警 | `src/main/edit-plan/from-variant.ts` 的 `resolveOverlay` | 图片片尾/模板不再静默丢轨；未探测视频不盲猜时长 | 下文第 1 条 |
| 批次时长预算算不算片尾 | 已定案：预算只约束主轨；片尾独立追加计入 `expectedDurationMs`，含片尾超窗只给警告不拒绝 | `src/main/services/edit-plan-service.ts` 的窗口检查 + `from-variant.ts` 的预算告警 | 与旧版策划口径一致，同时提前提示平台总时长上限风险 | 下文第 2 条 |
| 视频模板的 `loop` 字段口径 | 已定案：适配器按自身时长重复铺满，CEP 对图片与视频模板统一写入 `overlay.loop = true` | `from-variant.ts` 与 `overlaySchema` | 契约字段与适配器真实行为完全一致 | 下文第 3 条 |
| 一条草稿多时间线 vs 一方案一草稿 | 已定案（两者并存）：保留单方案一草稿，同时提供批次级多时间线草稿装配交付 | `delivery-ports.ts` / `delivery-service.ts` / 批次多时间线导出入口 | 既支持单方案快速交付，也保留同批次横向对比能力 | §26.5 |

1. **`overlay.assetId` 必填 vs 素材库资产未必登记（2026-12-06 已定案）。** CEP 的 `overlaySchema` 要求 `assetId`（1–64 字符）与 `assetSha256`。现已落地：若 `outro_library` / `presentation_templates` 的图片素材位于项目目录内但未在 `assets` 表登记，不再静默丢轨，而是按 `kind: "library"`（`assetId: "lib:<id>"`）实时分块计算文件 SHA-256 写入 CEP；未登记且缺探测时长的视频素材或项目外素材仍告警跳过，不编造时长。
2. **`expectedDurationMs` 含片尾 vs 批次时长预算只看主轨（2026-12-06 已定案）。** 批次时长窗口硬约束仅针对主轨（`mainDurationMs`），片尾作为独立轨追加计入 `expectedDurationMs`；含片尾总时长超过批次上限时输出 `batch_total_with_outro` 警告而不拒绝，兼顾策划一致性与平台总时长风险提醒。
3. **video 模板是否循环（2026-12-06 已定案）。** 实测（`src/main/workflows/short-drama-batch/jianying-adapter.ts:169-181`）：**适配器确实把视频模板按自身时长重复铺满整条时间线**，末条裁到时间线结束；image 模板写一条覆盖全时长。现已落地口径 (a)：CEP 对图片与视频模板统一写入 `overlay.loop = true`，使契约与适配器行为完全一致。

### 26.3 验证

`tests/edit-plan-overlays.test.ts` 7 例：纯文本片尾跳过、image 片尾 3000ms、video 模板取探测时长且不循环、image 模板用主轨时长且 `loop`、未登记素材跳过、项目外素材跳过（CEP 禁绝对路径）、文件不存在抛 `source_missing`。全量 **243 文件 / 1625 用例 PASS**，`tsc -b --noEmit` 0 error，`npm run build` PASS。

### 26.4 片尾进 MP4（同一轮补齐的连带项）

旧版只产出剪映草稿，片尾只存在于草稿的第二条轨；新版多了一条 MP4 交付，因此必须自己回答「片尾进不进成片」。处置：

- **视频片尾**：拼在最后一帧之后（`delivery-ports.ts` 的 mp4 端口把它作为额外一段追加），成片时长 = 主轨 + 片尾，`mp4_duration` 按该期望值核对。
- **图片片尾**：不是视频流，`ffmpeg` 的 concat 拼不进去。**不假装成功**——`outroSkipped: "image"` 回传，QA 记 `mp4_outro_skipped`（A 类 warn，文案「MP4 只渲染了主轨：图片片尾需要单独编码后再拼接」），并且 `mp4_duration` 的期望值扣除片尾（否则一张图片片尾会让每条交付都误报时长漂移）。
- 段序与画面来源比对仍只覆盖主轨：片尾是追加在末尾的，主轨各段在时间线上的偏移不变。

**验证**：`tests/delivery-mp4-outro.test.ts` 2 例（真 FFmpeg）——视频片尾成片 3500ms 且无 `mp4_outro_skipped`；图片片尾记 warn 且时长按 2000ms 主轨核对通过。全量 **244 文件 / 1627 用例 PASS**。

### 26.5 一组多方案：一条草稿多条时间线 vs 一方案一草稿

**差距（本轮的核对结论，未改实现）。**

旧版交付物是**一条草稿里的多条时间线**：`multi-timeline-assembler` 把同一批次的多个方案装配进同一个 `drafts/<name>` 目录，剪映里打开一次能看到 N 条时间线，用户在同一条草稿里比对、微调。

新版是**一方案一计划、一计划一草稿**：`createNativeJianyingDrafts` 每次只收到 `variants: [buildNativeDraftVariant(plan, root)]` 一个变体，所以交付一个 10 方案的批次会在剪映里出现 10 个工程。

这不是 bug，是交付物组织方式的差异，但它确实丢了旧版的一个能力：**同一批次可以在同一条草稿里横向比较**。

**为什么不直接改：** 「一草稿多时间线」要求交付任务从「计划级」上提到「批次级」——而 `delivery_jobs.edit_plan_id` 是计划级外键、`delivery_key` 也是计划级幂等键，改动会牵动状态机、幂等、恢复与验收口径（第 4 条硬约束：不改 workflow 状态机）。所以先记在这里等决定。

**三种走向：**

| 方案 | 做法 | 代价 / 风险 |
| --- | --- | --- |
| (a) 保持一方案一草稿 | 不改；UI 提供「交付本批次全部已校验方案」的批量入口 | 剪映里仍是 N 个工程；批量入口只是省点击 |
| (b) 增加批次级交付目标 | 新增 `target: "jianying_batch"`，一次装配同批次全部方案为一条草稿的多条时间线 | 要动 `delivery_jobs`（批次级键）、聚合状态与恢复规则；收益是真正恢复旧版横向比较能力 |
| (c) 两者并存 | (a) 做默认，(b) 作为可选目标 | 契约与口径最复杂，但兼容两类用户习惯 |

**本轮已落地的部分（(a) 的前提）：** 批次级挑选规则 `src/renderer/src/lib/delivery-batch-select.ts` —— `batchDeliverablePlans(plans)` 只取 `validated|locked`，且同一 `variantId` 只留版本号最大的那份（同一方案的 v1/v2 都还 `validated` 时一起交出去会得到两条重复草稿）；`batchDeliverableNote(...)` 给出「可交付 3 条（覆盖 3 条方案），跳过 2 条（未校验 / 已被取代 / 旧版本）」。4 例单测。

批量启动本身不需要新服务：`muxi:delivery:startMany` 已经接受 `editPlanIds` 列表、只做一次环境预检、逐条核对版本指纹。

### 26.6 旧版十个阶段 → 新版能力对照（2026-12-05，第一百七十八轮）

旧版是一条十阶段的 workflow（`src/main/workflows/short-drama-batch/workflow.ts`），新版没有阶段概念，能力散在「CEP 派生 + 交付服务 + 界面」。逐条对照，避免「看着像有」：

| 旧版阶段 | 新版落点 | 状态 |
| --- | --- | --- |
| `inventory`（素材盘点与探测） | `assets` 表 + 导入探测（`scan-service`） | 已有，语义一致 |
| `ocr`（对白时间轴） | `src/main/edit-plan/captions.ts`（`captionsForPlan`：转写证据→时间线字幕）+ 交付端口 `burnDecision`/`ffmpegBurnSubtitles` | **已有**（第一百八十二轮更正：旧版这一阶段实际产出的是本地转写的时间轴，不是画面 OCR；新版早已具备，默认 `oversight_only`，用户在导出页选择烧录） |
| `audio-index`（静音区间索引） | `src/main/media/silence-probe.ts`（§26.7） | **本轮补齐**（只做探测，不落库） |
| `story-understanding`（剧情理解） | `story_*` 表 + AI 分析（`analysis-service`） | 已有，但产物未进入 CEP（CEP 只需要结果段） |
| `duration-solver`（时长求解） | 批次 `duration_min_sec/duration_max_sec` + CEP I13 | 已有，语义一致 |
| `audio-snap`（切点吸到静音） | `src/main/edit-plan/audio-snap.ts` + `edit-plan-silence.ts`（§26.7） | **本轮补齐**（只建议，不自动应用） |
| `validate-iterate`（校验与迭代） | `validateCepDocument`（L1–L4）+ 预检 | 已有，且比旧版更严（四层校验） |
| `draft-build`（草稿构建） | `createNativeJianyingDrafts`（交付端口） | 已有 |
| `jianying-export`（剪映原生导出） | 同上的 `capcut-cli` 调用 + `draft_exports` | 已有 |
| `human-review`（人审） | `approvals` + 人审门（`docs/product/MUXI_DUAL_MODE_UX_SPEC.md`） | 已有，走的是审批表而不是 workflow 阶段 |

结论：**十项全部已有等价落点**（第一百八十二轮逐条核对后更正；此前把 `ocr` 写成缺口是误判）。`audio-index` / `audio-snap` 只做到「建议」，**刻意不自动应用**（见下节）。本表由 `tests/spec-stage-table.test.ts` 守着：路径必须存在、`ocr` 行必须点名 `captionsForPlan` 与 `burnDecision`、结论行不许再声称还有缺口。

### 26.7 音频落点吸附：只产出建议，不自动应用（2026-12-05）

**为什么补**：旧版在写草稿前会把每个切点挪进静音区间（`short-drama-batch/executors.ts` 的 `audio-snap` 阶段），新版此前直接用方案原始时间码——等于把「切点别切在半个字上」这层能力丢了。

**做法**（三个文件，职责不混）：

1. `src/main/media/silence-probe.ts`：`detectSilence(filePath, { noiseDb, minDurationSec, signal })` 跑 `ffmpeg silencedetect`（默认 `-35dB` / `0.25s`，与旧版 `audio-index` 默认一致），`parseSilenceOutput(text, durationMs)` 把 stderr 解析成区间；素材以静音收尾时只有 `silence_start`，给了总时长才补到尾部，**没给就不猜**。
2. `src/main/edit-plan/audio-snap.ts`：纯函数 `snapSpecToSilence(spec, silencesByAsset, { toleranceMs = 300, minSegmentMs = 500 })`。规则四条：已经在静音里的切点**不动**（挪只会制造偏移）；距离超过容差不动，且不记「跳过」（那不是失败）；吸附后短于 `minSegmentMs` 不吸并记 `skipped`；返回新对象，不写入参 `spec`。
3. `src/main/services/edit-plan-silence.ts`：`snapEditPlanToSilence({ editPlanId, toleranceMs?, minSegmentMs?, signal?, detect? })` 只探测**被段引用且 `hasAudio`** 的素材（否则空转），返回 `{ spec, changes, skipped, expectedDurationMs, probedAssets }`。

**为什么不写库**：吸附会改段时长，而批次有 2–8 分钟的预算窗口（`batches.duration_min_sec/duration_max_sec`）。自动应用等于让一个「优化音画对齐」的动作把一条合法计划变成超预算——这正是 §25.8 记过的坑。所以服务只给「如果按这个吸，会变成什么样」，由调用方（界面或用户）决定是否重建计划。

**为什么 `expectedDurationMs` 在服务里重算**：`deriveExpectedDurationMs` 算的是「段之和 + 片尾」，吸附后的段长变了，直接沿用计划里的 `expectedDurationMs` 会立刻被 L2 判 `expected_duration_match` 失败。

**已覆盖的用例**（`tests/edit-plan-audio-snap.test.ts` 6 例 + `tests/edit-plan-silence.test.ts` 7 例）：

| 用例 | 守的是什么 |
| --- | --- |
| 切点在静音后 80ms → 挪进静音内部 | 主路径真的会动，且 `changes` 记下 from/to |
| 切点本来就在静音里 → 不动 | 「想优化」不能变成「制造偏移」 |
| 超出容差 → 不动且不记 skipped | 没有可吸之处不是失败 |
| 吸附后短于 500ms → 记 skipped | 段下限（`MIN_SEGMENT_MS`）优先于吸附 |
| 多段各自吸附，无静音数据的段原样 | 吸附是逐段的，不连带 |
| 返回值是新对象 | 调用方手里的原 spec 不被改 |
| 无音轨素材不计入 `probedAssets` | 「没探头」不能被显示成「没有可吸之处」 |
| 已被取代的计划拒绝吸附 | 它代表的是上一版内容 |
| `parseSilenceOutput` 三态 | 结尾单个 `silence_start` 的处理边界 |

**已接线**：`muxi:editPlans:snap` 已加（§15.1 表行同步），入参 `{ editPlanId, toleranceMs?, minSegmentMs? }`，
返回 `SnapEditPlanResultDto`；计划表每行一个「吸附建议」按钮，结果写成一句人话（`snapSummary`：
可挪几处、最大多少毫秒、时长变长还是变短、有几处不吸以及为什么）。界面**没有**「应用」按钮——
应用等于改段长重建计划，那是走 `revise`/`createFromVariant` 的动作，不该藏在建议按钮后面。

接线时被四道守卫逼着同步：channel 集合（`tests/delivery-ipc.test.ts`）、`_ipcInputLocks` +
`DELIVERY_CHANNEL_LOCK_KEYS`（少一条 `tsc` 就报）、preload 与 `global.d.ts`（渲染层拿不到方法）、
以及 §15.1 表行（缺行 `tests/spec-ipc-fields.test.ts` 直接红）。

### 26.8 `validate-iterate` 对齐：逐段规则与上限容差（2026-12-05，第一百八十轮）

旧版在写草稿前跑一个 `validate-iterate` 阶段（`short-drama-batch/executors.ts:452`），逐方案比对「落盘方案 vs 计划」，逐段检查时间码、候选审批状态、证据、可用性，另外还有两条**新版此前没有**的规则：

| 旧版规则 | 原代码 | 新版此前 |
| --- | --- | --- |
| 同一素材重叠 > 500ms 判为「剪重了」 | `executors.ts:501`（`Math.min(endA,endB) - Math.max(startA,startB) > 500`） | 只查区间合法，**没有**跨段重叠检查 |
| 同一候选在方案里重复出现 | `executors.ts:500` | CEP 没有 `candidateId`，等价规则也缺 |

**本轮补上两条 L2 检查**（`src/main/edit-plan/validate.ts`）：

- `seg_overlap`：同一 `assetId` 上任意两段重叠超过 500ms → `fail`，`message` 指明段号与重叠毫秒数；≤500ms 视为交界抖动，`pass`；不同素材的相同时间码不算重叠（不同机位叠同一段是合法剪辑）。
- `seg_duplicate`：同素材、同入出点出现两次 → `fail`。CEP 里没有候选 ID，所以这里用「区间完全相同」作为「同一段被放了两遍」的等价判据；入点不同不算重复（那是刻意的重复使用）。

**上限容差**（`src/main/services/edit-plan-service.ts` 的 `batchDurationWindowCheck`）：

旧版的上限是 `duration_max_sec + duration_tolerance_sec`，下限严格。新版此前一律严格比较上限——**比旧版更严**，超出容忍带一点点的方案会被判超限。本轮按旧版口径改为 `hiMs = (max + tolerance) * 1000`，`message` 与 `evidence` 都写明「含 Ns 上限容差」，避免用户看到「60s 上限却是 75s 通过」时以为是 bug。

> **这是一次契约宽松化**，按「新版完全实现旧版规格」的指示做出，记录在此以便回退：把 `hiMs` 改回 `row.hi * 1000` 即恢复严格口径，`tests/edit-plan-window-tolerance.test.ts` 的「上限内 + 容差内」用例会立刻变红。

**没做的部分**：旧版其余逐段检查（候选 `review_status === "approved"`、`evidence_status` 可自动渲染、素材 `availability_status`）在新版属于 L3（`source_material` / `source_hash` / `source_duration`）的职责范围，只是判据来源不同（CEP 走 `assets` 表而不是 `candidates`）。这部分不重复实现，避免同一件事两个判据。

**验证**：

| 用例文件 | 例数 | 守什么 |
| --- | --- | --- |
| `tests/edit-plan-segment-rules.test.ts` | 5 | 重叠 >500ms 判 fail 并指出段号；≤500ms pass；跨素材不算；完全重复 fail；入点不同 pass |
| `tests/edit-plan-window-tolerance.test.ts` | 3 | 75s 对 60s+30s 容差 → pass 且文案含容差；105s → fail 且计划 `rejected`；下限不给容差 |

全量 **249 文件 / 1654 用例**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.9 两条路径之一是死路：批次页看到方案，却回不到它的交付（2026-12-05，第一百八十一轮）

**问题**：双交付面板只在导出页。用户在批次页看方案列表时，每行只有「渲染」；想交付必须换页、再在计划表里按标题认人。方案名相近（同一批次里「三分钟反转」×5）时，认错一条就白跑一次渲染。

**做法**：URL 就是接口，不新增 IPC。

- `src/renderer/src/lib/delivery-deep-link.ts` 的 `exportRoute(projectId, { planId?, variantId? })`：有具体计划用 `?plan=`，只有方案用 `?variant=`；两者都给时 plan 优先（plan 更具体，一个方案可能有多版计划）。
- 批次页每行加「交付」按钮（`data-testid="variant-deliver-<id>"`）跳到该路由。
- 导出页用 `readDeliveryEntry(searchParams)` 解析，把 `initialPlanId` / `initialVariantId` 交给面板。

**面板侧的优先级**（`DualDeliveryPanel`）：

1. URL 的 `plan` 且确实在计划表里；
2. 否则 `variant` 对应的**最新**计划（`planVersion` 降序取第一条）；
3. 否则上次记忆；
4. 否则列表第一条。

第 2 条是这次的关键：从方案页过来的人手里只有方案 ID，他要的是「这条方案现在能交的那一版」，而不是某一版的具体 ID。

**没有计划时说什么**：`variantEntryNotice()` 给一句话——「已定位到该方案：还没有可交付的 CEP，点『从方案生成 CEP』即可创建后再交付」。落点是正确的地方、少了第一步，不能显示成错误，也不能让面板空着让人以为页面坏了。

**取舍**：没有做成「从方案页直接触发创建 CEP」。跳页只是导航，创建是写操作；写操作应当发生在用户看得见 CEP 的地方（导出页），否则用户在批次页点一下，后台就多出一条计划、版本号还前进了一位。

**验收**：`tests/delivery-deep-link.test.ts` 6 例（plan 优先、无参数不塞空查询串、读回时去空白、提示指向下一步而非报错）。全量 **251 文件 / 1663 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.10 对照表自己成了缺陷来源：`ocr` 从来不是缺口（2026-12-05，第一百八十二轮）

**问题**：上一轮我在报告里说「`§26.6` 只剩 `ocr` 是真实缺口」，用户按这句话的意思去等一个 OCR 选型方案。实际核对代码后，这个判断是错的：

- 旧版的 `ocr` 阶段（`src/main/workflows/short-drama-batch/executors.ts:226-253`，`executeSubtitleEvidence`）**不是画面文字识别**。它跑的是 `ensureSceneEvidence` + `ensureTranscriptEvidence`，把 Whisper 转写切成 `subtitles_absolute`（`asset_id / relative_path / start_ms / end_ms / text`）。阶段名叫 `ocr` 是历史命名，产物是**本地对白时间轴**。
- 新版早就有等价物：`src/main/edit-plan/captions.ts` 的 `captionsForPlan` 把转写证据按片段裁剪、平移到时间线坐标（§25.123 起就在用，`from-variant.ts:315-327` 调用它），默认 `oversight_only`（`from-variant.ts:387`），用户在导出页选择烧录后由 `edit-plan-service.ts:599` 置 `burned_in`，端口侧 `burnDecision` + `ffmpegBurnSubtitles` 真正烧进成片（有 `tests/delivery-subtitle-burn.test.ts`、`tests/edit-plan-captions.test.ts`、`tests/caption-burn-choice.test.ts` 共 16 例守着）。

**为什么会错**：我读表没读代码。表是上一轮自己写的，写的是「需要 OCR 引擎选型」——一句听起来合理、且当时没人能证伪的话。这正是文档最危险的形态：它比代码更容易被当成事实。

**改法**：

1. `§26.6` 的 `ocr` 行改成点名真正的落点（`captionsForPlan` + `burnDecision`/`ffmpegBurnSubtitles`），状态写「已有」，并把「旧版这一阶段实际是对白时间轴而非画面 OCR」写进该行，避免下一个人再误判；
2. 结论行从「九项已有、`ocr` 仍缺」改为「十项全部已有等价落点」，注明这是更正；
3. 新增守卫 `tests/spec-stage-table.test.ts`（4 例）——把这张表当数据结构检查：
   - 必须十行、每行三列非空；
   - 表里点到的每个 `src` 文件必须真实存在（裸文件名按 `src` 下同名解析）；
   - `ocr` 行必须同时点名 `captionsForPlan` 与 `burnDecision`，且不得再出现「缺」的字样；
   - 结论行不得再声称还有缺口，且必须出现「十项」。

**这次守卫自己也被抓了两次**：第一次断言「不得包含『仍是真实缺口』」，而我在结论句里为了说明「以后不许这么写」把这六个字原样写了进去——测试红了，是真红；第二次是表里裸写 `edit-plan-silence.ts`，解析器只认带目录的路径。两处都改成结构判断（点名符号、文件存在），而不是比对某句文案。

**取舍**：没有为了让表好看而删掉 `audio-index` / `audio-snap` 的「只做建议」备注——那是真实的行为差异（自动吸附会改段长、撞批次预算），删掉就等于把谨慎说成完备。

**验收**：`tests/spec-stage-table.test.ts` 4 例；`tests/edit-plan-captions.test.ts` + `tests/delivery-subtitle-burn.test.ts` + `tests/caption-burn-choice.test.ts` 16 例；全量 **252 文件 / 1667 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.11 把「一方案一草稿」的代价算出来，而不是各自表述（2026-12-05，第一百八十三轮）

**背景**：`§26.5` 列出了 (a) 保持一方案一草稿、(b) 批次级单草稿多时间线、(c) 并存三条路，但一直停在「听起来 (b) 更省」。省多少、省不省，取决于**同一批次里有多少素材被多条方案共享**——这在真实项目里是数据问题，不是判断问题。

**做法**：只测量，不改架构。

- `src/shared/plan-footprint.ts` 的 `footprintModel({ plans, unionMediaBytes, unionMediaFiles })`：
  - `currentDrafts = 方案数`（现状每个方案一个草稿目录）；
  - `mergedDrafts = 有方案时 1`；
  - `currentMediaBytes = Σ 每条方案自身素材`（方案内按 sha 去重）；
  - `mergedMediaBytes = 全批次并集`；
  - `savedBytes / savedRatio = 差值`；`sharingRatio = 1 - 并集/逐条之和`（单方案时定义 0，没有可比对象）。
- `footprintLine(model, formatBytes)` 只陈述数字与前提：单方案说「没有差别」、零共享说「省不到空间」、有共享才给百分比。**不给推荐**——取舍在 §26.2 的产品口径。
- `src/main/services/draft-footprint-service.ts` 的 `batchDraftFootprint(batchId)` 从库里取数：口径与 `delivery-batch-select` 一致（只算 `validated|locked`，同方案只取最高 `planVersion`），素材字节只认 `assets.file_size_bytes`，缺失大小的**不估**、单独计 `missingSizeAssets`；`spec_json` 解析失败视为没有素材并置 `empty`，宁可少算不瞎算。
- IPC `muxi:delivery:draftFootprint`（`{ batchId }` → `DraftFootprintDto`），面板在「交付本批次 N 条」旁显示一行实测结论。

**为什么放在 `src/shared`**：主进程要算、渲染层要拼文案，两处各写一份必然漂移。函数只有一份，渲染层用 `formatBytes` 注入展示格式。

**踩到的两处真事实**：
1. `edit_plans.variant_id` 有外键指向 `variants`，`batch_id` 指向 `batches`——测试夹具必须先建批次与方案行，否则 `FOREIGN KEY constraint failed`（我第一版就撞上了）。
2. 我一开始把期望值写成「两方案各用 a1+a2，合计 600 MB」，实际夹具里第二条只用了 a1，正确合计是 400 MB。**是测试纠正了我的心算**，实现没问题。

**验收**：`tests/plan-footprint.test.ts` 5 例（共用素材省 2/3、零共享、单方案、空批次、脏数据不给负值）+ `tests/draft-footprint-service.test.ts` 4 例（只取最高版本、缺大小报数、被取代/未校验不计、坏 spec 标 `empty`）。全量 **254 文件 / 1676 用例 PASS**；`tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.12 被取代的版本没有可利用的入口——查证与上锁（2026-12-05，第一百八十四轮）

**我怀疑的缺陷**：`superseded` 的计划如果还能「校验 / 锁定 / 改版 / 从方案重生成 / 开始交付」，用户就可能拿到一份**指向旧内容**的新交付，而新版的唯一承诺是「交付的就是你看的那一版」。

**查证结果是：五条入口都已拦住**。不是修 bug，是确认这件事已经成立，并把它钉住。

| 入口 | 位置 | 拒绝方式 |
| --- | --- | --- |
| 开始交付 | `delivery-service.ts` 的 `startDelivery` | 计划状态必须是 `validated` / `locked`，否则 `invalid_state` |
| 重新校验 | `edit-plan-service.ts` 的 `validateEditPlan` | `invalid_state`「已被取代的 CEP 不再重新校验」，且写在 `requireRow` 之后、解析素材之前 |
| 锁定 | `lockEditPlan` | `invalid_state`「已被取代的 CEP 不能锁定」 |
| 改版 | `reviseEditPlan` | `invalid_state`「请基于最新版本改版」 |
| 从方案重生成 | `regenerateEditPlanFromPlan` | `invalid_state`「请在链尾版本上重生成」 |

界面侧也一致：`src/renderer/src/lib/delivery-row-action.ts:29` 把 superseded 渲染成 `{kind:"blocked", label:"已取代", reason:"有更新版本，交付旧版本没有意义"}`（按钮 `disabled`），表头的「校验 / 开始交付」都显式排除 superseded。

**上锁方式**：`tests/edit-plan-superseded-guards.test.ts` 六例。前五例逐条断言拒绝信息，第六例做总账——依次点五个入口后，`edit_plans` 行数不变、`delivery_jobs` 仍为 0、列表里只有那张旧计划。

其中「校验」那例传了一个**会抛异常的解析器**：`validateEditPlan` 越过状态检查就会去读素材，测试会以「resolver 不应该被调用」失败，而不是悄悄通过。这比断言错误字符串更能证明守卫的位置。

**写测试时撞到的三件事**（都不是猜的，是编译器与用例当场纠正的）：
1. `seedProject(db, rootPath)` 的默认 id 是 `p1`，而我的计划用的是 UUID —— `batches` 插入直接 `FOREIGN KEY constraint failed`。
2. `validateEditPlan` 是 **async**（要流式哈希素材），`expect(() => …).toThrow` 永远失败，得用 `rejects`。第五例因此把五次尝试统一走 `Promise.resolve().then(fn)`，同步抛与异步拒绝都能接住。
3. `listEditPlans` 返回 `{ plans, total }` 而不是数组；`ReviseSegmentInput` 是 `{ assetId, srcInMs, srcOutMs, role?, audioMode? }`，没有 `sourceSegmentIndex`。

**顺带的一处界面收敛**：行内「吸附建议」对 superseded 计划原本仍可点（它只读、不改计划，所以服务端不会拒）。但给一个已被取代的版本算静音吸附没有意义，选中它的按钮已禁用并写明「吸附建议只对最新版本有意义」。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **255 文件 / 1682 用例 PASS**；`npm run build` PASS。

### 26.13 复用上限的第二次执行：在新版也拦住「同一开头用太多次」（2026-12-05，第一百八十五轮）

**旧版怎么做的**：`story-batch-planner` 在策划时就算复用账——`loadProjectReuseCounts` 按 `candidate_id` 统计**项目内所有批次**的 `hook` / `ending` 片段，配到上限就跳过该组合，最后再兜一次 `if (hookCount > hookLimit || endingCount > endingLimit) throw`。上限来自 `batches.max_hook_reuse` / `max_ending_reuse`（默认 3，1–20）。

**为什么新版还要再做一次**：那条账只在策划器自己产方案的路径上成立。现在同一个 `variants` 表还有别的写入者——手动建、导入、以及 `reviseEditPlan` 改出来的段。这些方案进 CEP 时，没有任何一步回头看「这个开头在项目里已经被用了几次」。结果是新版可以交出一批「同一开头出现五次」的方案，而旧版明确不允许。

**做法**：`src/main/services/edit-plan-service.ts` 的 `batchReuseChecks({ projectId, variantId, batchId })`，在 `createEditPlan` 里与 I13（批次时长窗口）并列执行，产出两条 L4 检查：

| checkId | 触发 | 结果 |
| --- | --- | --- |
| `batch_hook_reuse` | 本方案第一个 `role='hook'`（无则取首段）的候选在项目内被用的次数 > `max_hook_reuse` | `fail` → 计划 `rejected` |
| `batch_ending_reuse` | 本方案最后一个 `role='ending'`（无则取末段）同理 > `max_ending_reuse` | `fail` → 计划 `rejected` |

三条判定纪律：

1. **计数口径与策划器逐字一致**（按 `candidate_id`、跨整个项目、role 限定 hook/ending）。口径不同就会两边各说各话——那比没有检查更糟。
2. **没有候选指纹时给 `warn` 不给 `fail`**。手动改出来的段可能没有 `candidate_id`，「没法核对」不等于「违规」，但必须让人看见这一项**没核过**。
3. **没有批次或没有方案时不出这两项检查**。不凭空拦人：`createEditPlan` 允许只带 `projectId`，那种计划不属于任何批次规则。

**验证**：`tests/edit-plan-reuse-limits.test.ts` 五例——用满 4 次（上限 3）→ `rejected` 且消息带「已用 4 次」；刚好 3 次 → `validated` 且消息带「3/3」；结尾超限时只有 `batch_ending_reuse` 红、`batch_hook_reuse` 绿（两条各算各的）；空候选 → `warn` 且计划仍 `validated`；不带批次 → 两条检查都不出现。

写这套用例撞到两件事，都是夹具层面的真事实：`variant_segments.candidate_id` 有外键指向 `candidates`，所以要复用计数就必须真的建候选行（连带建 `assets`）；以及本机 bash 里含模板字面量的脚本仍会被吃掉——继续按老规矩用 `write` 写 `.cjs` 再跑。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **256 文件 / 1687 用例 PASS**；`npm run build` PASS。

### 26.14 复用账与「改过的这一版」对不上时，说出来（2026-12-05，第一百八十六轮）

`§26.13` 的复用计数按 `variant_segments` 算——那是**方案原始片段**的事实。但用户眼前这份 CEP 可能已经被 `reviseEditPlan` 改过：删了一段、换了素材、改了区间。这时候计数仍然能算出来，**它对应的却不是这一版内容**。

上一轮把这件事留在暗处：改过的计划照样拿到「开头 2/3 次」这样的绿灯，读者会以为核过的是他看到的版本。这一轮补上：

- `batchReuseChecks` 多接一个 `assetIds`（本计划 spec 里的素材序列），与 `variant_segments` 的 `asset_id` 序列逐位比较；
- 不一致（段数变了，或某一段换了素材）→ 追加一条 L4 `batch_reuse_unverified`，`warn`：「本计划改过片段：复用计数按方案原始片段核对，改后版本的复用次数未单独统计」，`evidence` 同时给出两侧段数；
- 一致 → 不出现这条检查（不能对没改过的计划刷提醒，否则提醒会变成噪音、被无视）。

**为什么不直接按改后的段重算**：`reviseEditPlan` 的入参只有 `assetId` 与区间，没有候选身份；按素材重算会得到「不同方案共用同一素材即算复用」的口径，与策划器按 `candidate_id` 的规则不是一回事。口径必须一致，否则两边各说各话。这条缺口留在 `§26.2` 的待定项里（要真正支持，得让改版带上候选，或让复用账改按素材记）。

**验证**：`tests/edit-plan-reuse-limits.test.ts` 第六例——把 spec 裁成两段（方案原始三段），`batch_reuse_unverified` 出现且为 `warn`；同时在「刚好用满上限」那例补了一条反面断言（段与方案一致时**不得**出现该提醒），防止这条检查变成永远亮着的灯。

写用例时又撞到外键：片段的 `asset_id` 也指向 `assets`，`buildCepSpec` 用的素材 id 是 `a1`，夹具必须真的建这行资产，否则 `FOREIGN KEY constraint failed`。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **256 文件 / 1688 用例 PASS**；`npm run build` PASS。

### 26.15 候选资格：旧版拦下的方案，新版不能放行（2026-12-05，第一百八十七轮）

**缺口是真的**。旧版 `validateVariant`（`src/main/services/variant-validator.ts:38`）在成片前强制三条「哪段能进成片」的规则：

1. 候选必须 `review_status === 'approved'`——未过审的片段不能进成片；
2. 证据必须 `isAutoRenderEligible(evidence_status)`——模型推断不能直接出片；
3. 同一候选不得在同一条方案里出现两次。

新版从 `variant_segments` 派生 CEP，这三条一条都没有重放。也就是说：**旧版会拦下的方案，在新版可以一路绿灯交付出去**。这与「新版完全实现旧版规格」直接冲突，而它不在 `§26.6` 的十项对照里——对照表按「阶段」列，这几条是校验内部的硬规则，被阶段边界挡在了视野外。

**做法**：`src/main/services/edit-plan-service.ts` 新增 `variantSourceChecks({ variantId, assetIds })`，在 `createEditPlan` 里与时长窗口、复用上限并列执行，产出三条 L3 检查：

| checkId | 触发 | 结果 |
| --- | --- | --- |
| `source_candidate_review` | 任一片段的候选 `review_status !== 'approved'` | `fail` → `rejected`，消息带段号与当前状态 |
| `source_candidate_evidence` | 任一片段的候选证据不可自动渲染 | `fail` → `rejected`，消息说明「缺少可追溯证据」 |
| `source_candidate_unique` | 同一候选在方案内出现 ≥2 次 | `fail` → `rejected`，`evidence` 列出候选与次数 |

判定顺序与判定对象都刻意贴近旧版：逐段判、点名段号（`片段 3` 而不是「有片段不合格」），因为用户要回编排里改的是**那一段**。

**一条边界**：计划改过段（`assetIds` 与方案原始片段不一致）时**不做**候选判定。改后的段可能已经把那个候选换掉了，按方案身份判会误伤——这与 `§26.14` 的处理同源：判定对象必须是你眼前这一版。

**验证**：`tests/edit-plan-candidate-eligibility.test.ts` 五例——未过审 → `rejected`；证据 `inferred` → `rejected`；同候选用两次 → `rejected` 且 `source_candidate_unique` 点名；三条都满足 → `validated` 且三项都不为 `fail`；改过段 → 三项检查都不出现。

**顺带暴露夹具问题**：`tests/edit-plan-reuse-limits.test.ts` 里「刚好用满上限 → validated」那例原来插的候选是默认 `pending` / 未验证据的——按新规则它现在应该被拒。这不是回归，是**夹具一直在描述一个旧版也不允许的状态**。已把该夹具的候选补成 `approved` + `verified`，让它测的是复用上限本身。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **257 文件 / 1693 用例 PASS**；`npm run build` PASS。

**仍未重放的一条**：`checkContinuousSegments`（SPEC-09 连续性：成片必须是原片的一段连续区间，中间不许剪掉内容）。它依赖 `loadProjectSeries` 的整剧集序列，属于「计划级判断需要项目级上下文」，本轮没有强行塞进来——已记入 `§26.2` 待办。

### 26.16 SPEC-09 连续性：旧版可以硬拦，新版只能提示（2026-12-05，第一百八十八轮）

**旧版规则**：`validateVariant`（`src/main/services/variant-validator.ts:116-120`）调用 `checkContinuousSegments`（`src/main/services/continuous-range.ts:137`），把方案片段与整剧集序列比对，任一条不满足就 `failed`：

- 片段不许超出素材时长；
- 相邻片段必须落在相邻剧集（`currentAsset.index === previousAsset.index + 1`）；
- 前一段必须播到该集结尾（容差 `EDGE_TOLERANCE_MS = 150`）；
- 后一段必须从该集开头开始；
- 同一素材不许在一方案里出现两次。

**为什么新版不能照抄成 fail**：旧版所有方案都由连续生成器（`expandToDuration` / `expandContinuousRange`）产出，「中间不许剪掉内容」是生成器的必然结果，所以校验可以硬拦而不会误伤。新版允许**高光混剪**——一条方案故意跳过中间内容是完全合法的编辑选择。把这条规则照搬成 `fail`，会把新版最正常的用法判死。

**做法**：`src/main/services/edit-plan-service.ts` 新增 `sourceContinuityCheck(projectId, spec)`，产出 L2 `seg_source_continuity`，**状态恒为 `warn`**，消息写明「这条方案不是 SPEC-09 连续成片」并列出前三条违规，`evidence` 带完整列表（最多 10 条）。不参与 `rejected` 判定。

**关键实现选择：复用而不是重写**。直接 import 旧版的 `checkContinuousSegments` 与 `loadProjectSeries`，把 CEP 的 `srcInMs/srcOutMs` 映射成它们的 `startMs/endMs`。理由和 `§26.12` 的 `isAutoRenderEligible` 一样——同一规则两处实现，等谁先改就分叉。`tests/implementation-uniqueness.test.ts` 这类守卫也是为这个。

**验证**：`tests/edit-plan-continuity.test.ts` 四例——同集 `0 → 片尾` 不出现该检查且 `validated`；集内跳一块 → `warn` 且消息含「没有播到该集结尾」，计划仍 `validated`；跨集跳集（e1 → e3）→ `warn` 且提到「跳过」；warn 不进 `rejected` 判定。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **258 文件 / 1697 用例 PASS**；`npm run build` PASS。

**过程留痕**：全量首跑时 `tests/delivery-mp4-outro.test.ts` 两例（7.4s / 6.5s）与两个 workflow 用例（5.9–6.2s）报超时，单跑与紧随其后的全量复跑均全绿——仍是并行负载下重用例撞 5s 默认阈值的既有抖动，不放宽阈值。

**至此 `§26.6` 十项之外的三条校验规则（候选资格、复用上限、连续性）在 `§26.13`–`§26.16` 全部有了落点**：前两条可硬拦，第三条只提示，理由是「旧版没有高光混剪，新版有」。

### 26.17 批次时长窗口只管主轨：把旧版口径还回来（2026-12-05，第一百八十九轮）

**这是一处「新版比旧版更严」的偏差，不是松弛**。旧版策划器按 `segments` 铺满的区间判 `min/max`：

```ts
// src/main/services/story-batch-planner.ts:227-229, 149
const minMs = batch.duration_min_sec * 1000;
const maxMs = (batch.duration_max_sec + batch.duration_tolerance_sec) * 1000;
...
if (expanded.totalMs < minMs || expanded.totalMs > maxMs) continue;
```

`expanded.totalMs` 是**主轨跨度**——片尾是 `draft-build` 阶段才从 `variant_outro_assignments` 挂上去的，策划器根本看不到它。

新版此前把 `expectedDurationMs`（`Σ段 + outro.durationMs`，见 `deriveExpectedDurationMs`）交给 `batch_duration_window`。后果：同一条方案，旧版通过、新版被判超预算。在 `§26.2` 里它被我列成「待用户拍板」，但那其实是**口径错误**而不是产品选择——「新版完全实现旧版规格」已经给出了答案，不需要再问。

**做法**：

| 改动 | 位置 |
| --- | --- |
| 新增 `mainDurationMs = deriveExpectedDurationMs({ segments, outro: null })` | `createEditPlan` |
| `batch_duration_window` 改用 `mainDurationMs` | 同上 |
| 新增 `batch_total_with_outro`（L2 `warn`） | `batchOutroWindowCheck` |

`batch_total_with_outro` 只在「有片尾且含片尾总时长超上限」时出现，消息把口径写明：「含片尾总时长 120000ms 超出批次窗口上限 90000ms，但批次预算只统计主轨 90000ms（旧版口径），因此不判超预算；如平台对成片总时长有硬性上限，请注意片尾的 30000ms」。

**为什么不是直接 fail**：旧版不判，而「平台侧对总时长有硬上限」是平台事实、不是本产品能定的规则。把不确定的东西做成 `warn` + 说清数字，用户两秒钟能自己判断；做成 `fail` 就是拿别人的规则替用户否决方案。

**验证**：`tests/edit-plan-window-main-track.test.ts` 三例——主轨 90s 落在 30–60s+30s 容差内、加 30s 片尾后 120s 超上限 → 窗口 `pass`、备注 `warn`、计划仍 `validated`；主轨本身越界 → `fail` + `rejected`（与片尾无关）；无片尾 → 不出现备注。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **259 文件 / 1700 用例 PASS**；`npm run build` 通过。

**`§26.2` 剩三项仍等用户拍板**（都由外部约束或结构性取舍决定，代码猜不出来）：

1. **片尾/模板素材未在 `assets` 表登记**——现在跳过并告警。可选：放宽 `overlaySchema.assetId` 为可空、或在导入时就把库素材登记成资产；
2. **视频模板是否循环**——旧版 `durationMs = probe.duration` 且无 loop，短于时间线时尾部留空。保持旧版行为还是循环铺满，属编辑口径；
3. **一条草稿多时间线**（A 保持一方案一草稿 / B 批次级单草稿多时间线 / C 并存）——`§26.11` 的 `draftFootprint` 已能量化收益，但选哪种是产品结构决策。

### 26.18 计划级检查此前没人看得见（2026-12-05，第一百九十轮）

**查证结果：确实没显示**。渲染层只渲染了两类检查——交付任务的 `job.checks`（`DeliveryJobCard.tsx:69`）与预检的 `preflight.checks`（`DeliveryPreflightPanel.tsx:24`）。计划自己的 `checks`（`edit_plans.validation_json` → `EditPlanViewDto.checks`）**一行都没渲染**，`grep` 全仓只有 DTO 定义与 IPC 透传。

所以 `§26.13`–`§26.17` 新增的 `source_candidate_*`、`batch_hook_reuse`、`seg_source_continuity`、`batch_total_with_outro` 这些检查里，凡是**不阻断**的（`warn`）——连续性、含片尾总时长——都等于写进了一个没人打开的抽屉。改完 `§26.16`／`§26.17` 之后如果不查这一步，我那两条「已具备提示能力」的说法就站不住。

**做法**：`src/renderer/src/lib/delivery-plan-checks.ts` + 计划表行内一行小字。

| 函数 | 语义 |
| --- | --- |
| `planCheckCounts(checks)` | `{pass, warn, fail}`，未知状态不计入任何一档 |
| `planCheckNote(checks)` | 行内提示：**失败压过提示**（一条 fail 比三条 warn 更该先被看见），全 pass 返回 `null` |
| `planCheckSummary(checks)` | `检查 通过 12 · 提示 2`，全通过时不提失败档 |

三条措辞决策：
1. **失败优先**——`rejected` 的计划如果只显示「3 条提示」，用户会去调连续性而真正的拦路虎是时长越界；
2. **只给数量、详情进 `title`**——表格行宽 200px，塞消息会截断成半句，反而误导；
3. **全 pass 不出现**——常亮的「检查通过」会让人习惯性忽略这一列，等于把提示区变成装饰。

**验证**：`tests/delivery-plan-checks.test.ts` 五例——全 pass → `null`；只有 warn → `{tone:"warning", label:"1 条提示"}`；有 fail → `danger` + 只数失败 + `title` 不含 warn 的消息；超三条 → `title` 追加「另有 N 条」；计数与摘要在缺档时不提该档。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **260 文件 / 1705 用例 PASS**；`npm run build` PASS。

**没做的一件事**：没有把「提示」做成可点击展开的详情面板。行内 `title` 够用一次；要长期看详情应该走「复制检查报告」（`§25.39`）或诊断包，这两条路已经存在，再加一个展开层就是第三种看法。

### 26.19 死字段与假绿：一次字段使用率审计（2026-12-05，第一百九十一轮）

**上一轮的教训可以推广**：`EditPlanViewDto.checks` 穿过 IPC 到了渲染层却没人渲染，靠肉眼撞见是运气。这一轮把审计做成守卫，并在过程中抓到自己的**假绿**。

**审计结果**（`EditPlanViewDto` 17 字段 / `DeliveryJobViewDto` 25 / `DeliveryAggregateDto` 5）：

| 字段 | 之前 | 处理 |
| --- | --- | --- |
| `checks` | 未渲染 | 上一轮已接进计划行（§26.18） |
| `lockedAt` | 未引用 | 版本单元格加「锁」标记 + title 说明「内容已锁定于 …，只能通过新版本改」 |
| `supersedesPlanId` | 未引用 | 版本单元格 title 写「取代 plan_xxxxx…」 |
| `profileVersion` | 未引用 | 任务卡目标名的 title：`交付档位 v1` |
| `draftExportId` | 未引用 | **保留未用**，白名单写明理由：内部外键，界面用 `draftPath` 更直接 |

**守卫**：`tests/dto-field-usage.test.ts` 五例——三个 DTO 各自「没有白名单外的未引用字段」；白名单字段若被引用则报错要求删除；白名单字段若已从 DTO 移除也报错。

**假绿与修正**：第一版守卫只看「字段是否出现在渲染层代码里」。我删掉组件对 `planVersionTitle(row)` 的调用，测试**依然全绿**——因为字段名出现在 `delivery-plan-view.ts` 的实现里，而那个文件也在渲染层。也就是说：**把字段塞进一个没人调用的 helper，就能骗过这条守卫**。

补上第二条判据后才真正起效：渲染层每个导出函数都必须有其它文件引用它，且**引用不能只是 `import` 语句**（第二版仍然漏在这里——`import { planVersionTitle }` 这行本身就包含该名字，删掉调用仍算「被引用」）。第三版剥掉所有 `import` 行后，删调用立刻变红：

```
× 计划视图的导出函数都有界面在调用（helper 死了，字段就跟着死）
  → 这些导出没有任何界面文件引用：planVersionTitle: expected [ 'planVersionTitle' ] to deeply equal []
```

恢复调用后 5 例全绿。三种写法、两次假绿，这条守卫才算真的能挡住东西。

**验收**：`npx tsc -b --noEmit` 0 error；全量 **261 文件 / 1710 用例 PASS**；`npm run build` PASS。

**过程留痕**：全量首跑 3 例超时（7.7s / 24s / 14.5s，均为真 fs/sqlite 的 workflow 重用例），紧随其后的全量复跑 261/1710 全绿——仍是并行负载撞默认阈值的既有抖动。

**没做的事**：没有按「字段未用 → 删掉 DTO 字段」处理。DTO 是对外契约（诊断包、导出、未来的批次级视图都要用），界面上不显示不等于数据没价值；真正的界限是「能说清为什么不用」，说不清才该删。

### 26.20 锁定这一步在界面上不存在（2026-12-05，第一百九十二轮）

**根因**：`muxi:editPlans:lock` → `lockEditPlan` 从 v30 起就在 IPC 与 preload 里可用，`locked` 也是 `startDelivery` 允许的两种状态之一（`validated | locked`）。但渲染层从来没有调用过它——`grep lockEditPlan src/renderer` 为空。也就是说：**`locked` 是一个只能由别的代码路径产生的状态**，普通用户在导出页走不到「把这一版批准为基线」这一步。

这类缺口的特点是不会报错。`lockEditPlan` 有测试、有 SPEC 行、有 preload 方法，全都「绿」；缺的是那一颗按钮。前几轮修 `checks` 没人渲染（§26.18）、`lockedAt` 没人用（§26.19）是同一族问题的另外两个面。

**本轮做法**（`src/renderer/src/components/DualDeliveryPanel.tsx`）：

| 位置 | 改动 | 为什么 |
| --- | --- | --- |
| 行内操作列 | 新增「锁定」，`data-testid="plan-row-lock"` | 与「校验 / 交付 / 吸附建议 / 重新派生」放在同一处，用户处理一版计划时动作在一行里 |
| 出现条件 | 仅 `row.status === "validated"` | `draft` 没校验过、`rejected` 有硬伤、`locked` 已锁、`superseded` 已过期——这四种出现「锁定」都是误导 |
| 执行方式 | `useConfirmRequest` 的 `confirm({...})` | 锁定不可撤销（只能另存新版本），需要一次明确确认；仓库约定禁用原生 `window.confirm`（会冻结渲染进程，`src/renderer/src/components/ui.tsx:760`） |
| 成功反馈 | 提示「已锁定 v3：内容不再变，后续修改请另存新版本」+ 刷新该行 | 说清后果，而不是只说「成功」 |

**为什么不是「一键锁定」**：锁定的语义是「这一版定稿」，之后吸附建议、改段、重新派生都不会再写进它。一次误点就把一版内容冻住，代价远大于多一次确认。

**守卫**：`tests/plan-lock-entry.test.ts` 三条源码断言——按钮与 `editPlans.lock` 调用在、走 `useConfirmRequest` 且不出现 `window.confirm(`、`validated` 守卫在按钮上方 400 字内。它们钉的是「入口存在」这件事，而不是某段 JSX 的写法：按钮可以被重排，但删掉就会红。

**顺带记录一个被放弃的守卫**：本轮先尝试用脚本扫「IPC 收下但服务层从不读」的字段（按 `parseInput(X, raw)` → `ok(fn({` 配对，再到 `src/main/services/*.ts` 里查字段是否出现在函数体）。结果是连片假阳性——`const X = z.object({...})` 的单行写法与多行嵌套对象让 schema 与字段解析错位（报出 `editPlans:diff 未读 targets, mode, acknowledgeWarnings` 这种明显串行的结论）。**会乱报的守卫比没有守卫更糟**：它会把「读代码」这件事替换成「相信一个不做准的脚本」。已删除脚本，改为逐处人工核对（`acknowledgeWarnings`/`mode`/`targets`/`limit`/`statuses`/`createdBy` 在 `delivery-service.ts`、`edit-plan-service.ts`、`edit-plan-silence.ts` 中的出现次数均非零）。

**验证**：`npx tsc -b --noEmit` 0 error；新增 3 例、全量 **262 文件 / 1713 用例 PASS**；`npm run build` PASS。

### 26.21 自检只查了任务的内部一致性，没查素材还在不在（2026-12-05，第一百九十三轮）

**缺口**：`auditDeliveryJobs` 查三件事——已取消却挂产物、已完成却没产物、子行 id 悬空。这三条都是**行与行之间**的矛盾。计划引用的素材文件是否还在磁盘上，没人查。

而 `source_material` / `source_hash` 只在两个时刻跑过：`createEditPlan` 与 `validateEditPlan`。此后不管发生什么，计划都保持「校验通过」：

| 发生的事 | 计划状态 | 用户看到 | 实际 |
| --- | --- | --- | --- |
| 素材被挪走 / 清盘 / 换机器 | `validated` | 绿色「可交付」 | 点「开始交付」才在端口里失败 |
| 计划验完之后才丢的文件 | `locked` | 版本格显示「锁」 | 同上，且不会自动重验 |

任务级审计看不见这类问题，因为**任务还没创建**。用户点自检得到「没有发现不一致」，而实际上一交付就会挂。

**做法**（`src/main/services/delivery-consistency.ts`）：

- 新增 `planSources()`：查 `status IN ('validated','locked')` 的计划，JOIN `projects` 拿 `root_path`，从 `spec_json` 读 `sources[].relPath`，逐个 `existsSync`。
- 产出新 kind `plan_source_missing`，字段 `jobId: ""`、`target: ""`、`editPlanId` 填计划 id，`detail` 形如「计划 v1 引用的素材已不在磁盘上：media/a1.mp4」。
- `DeliveryAuditResult` 新增 `plansChecked`（参与检查的计划数），`checked` 仍是任务数——两件事分开报，因为「查了 12 个任务」和「查了 3 份计划的素材」不是同一个动作。

**三个刻意的取舍**：

1. **只查存在性，不查哈希**。自检是用户随手点的按钮；对整个项目的素材重算 SHA-256 会让它从「顺手看一眼」变成「去泡杯茶」。哈希对不上由交付时的 `source_hash` 拦——那里本来就要读一遍。
2. **`draft` / `rejected` / `superseded` 不查**。它们不是可交付状态，素材丢了也不影响任何正在进行的交付；把它们算进来会让清单一夜之间变长，用户就不看了。
3. **`spec_json` 解析失败按「全部缺失」报**，`detail` 写「规格无法解析」。存了却读不出来，比素材丢失更该被看见。

**展示**（`src/renderer/src/lib/delivery-audit-view.ts`）：新增 `plan_source_missing` 的措辞——标签「素材已不在磁盘上」，提示「这份计划校验时素材还在……把素材放回原处，或从方案重新生成计划」。排序放在第 2 位（仅次于「说完成却没产物」）。`auditIssueLine` 对 `jobId === ""` 走另一条格式：`素材已不在磁盘上·计划 plan_q7fk3m2：…`——硬套「剪映/MP4」会把计划级问题说成某个任务的问题。`auditSummary` 在有 `plansChecked` 时把两边的检查范围都说出来。

**验证**：`tests/delivery-audit-plan-sources.test.ts` 5 例（在→不出；删→出且带计划 id；非可交付状态不查；规格坏→按缺失报；多素材只报缺的那个）+ `tests/delivery-audit-panel.test.ts` 3 例（只有计划级问题时的结论、计划级单行格式、专属措辞）。`tests/delivery-consistency-audit.test.ts` 与 `tests/helpers/cep-fixture.ts` 同步：夹具的项目根改成真实临时目录并落一个 `source.mp4`（`MEDIA_REL_PATH`），否则新的检查会把旧夹具的每个计划都报成缺素材——这正是它该报的，只是旧夹具从没打算让文件存在。

`npx tsc -b --noEmit` 0 error；全量 **263 文件 / 1721 用例 PASS**；`npm run build` PASS。

### 26.22 「重新生成」失败时，卡片说的是「重试」的话（2026-12-05，第一百九十四轮）

**语义差**：`delivery_jobs.mode` 有两个值，`ensure` 与 `recreate`。前者是「确保有任务」，后者是「重建一条」——清空尝试次数、沿用同一份规格与档位，从第 1 次重新开始。两者失败的含义不同：

| 场景 | 意味着 | 正确的第一步 |
| --- | --- | --- |
| `ensure` 任务失败 | 可能是偶发（解码器抖动、磁盘瞬时满） | 看错误码，必要时重试 |
| `recreate` 任务**第 1 次**就失败 | 同一份规格、同一个环境刚刚试过一次 | 先看预检与环境项；再重建一次只会再拿一次同样的错误 |

而卡片此前只有 `job.error.code` 的文案。`recreate` 失败与普通失败长得一模一样，用户看到「失败」就去点重试——而重试对重建任务的意义更小（它本来就刚刚是新的）。

**做法**（`src/renderer/src/lib/delivery-mode-note.ts`）：

| 状态 | tone | 文案指向 |
| --- | --- | --- |
| `recreate` + `failed` | danger | 「第 1 次尝试就失败，通常不是偶发——先看预检与环境项，再决定要不要重建一次。」 |
| `recreate` + `queued`/`running`/`verifying` | info | 「重建任务（第 N/M 次尝试）：规格与档位与原任务相同，尝试次数从头计。」 |
| `recreate` + `succeeded`/`cancelled` | — | 不出现：结果本身已经说明一切，再贴「这是重建的」只是噪音 |
| 非 `recreate` | — | 不出现 |

卡片在「恢复自第几次失败」那行之后插入 `data-testid="job-mode-note"`，danger 用警示色、其余用弱化色，与既有几行小字的样式一致。

**为什么放在渲染层而不是文案表**：`delivery-copy.ts` 是按错误码查表，而这里的分叉条件是 `mode` + `status` + `attempt` 三者组合——错误码同一个（`ffmpeg_exit`），含义却因「是不是重建的」而不同。硬塞进错误码表会让那张表开始承载与错误码无关的语义。

**验收**：`tests/delivery-mode-note.test.ts` 6 例（普通任务无注记、重建失败指向环境而非重试、重建在跑显示 `1/3` 与「从头计」、排队中显示 `0/3`、成功/取消后不解释来历、卡片源码里确有该 testid 且取自本模块）。`npx tsc -b --noEmit` 0 error；全量 **264 文件 / 1727 用例 PASS**；`npm run build` PASS。

### 26.23 批量里没有「重建」：全挂了只能一条条点（2026-12-05，第一百九十五轮）

**缺口**：`muxi:delivery:startMany` 的入参一直有 `mode: "ensure" | "recreate"`，但面板的批量入口只有「交付这 N 条当前版本」与「交付本批次 N 条」，两处都发 `ensure`。想给一批失败任务换新任务，只能逐个点单卡的「重新生成」。

这不是罕见场景：一个批次里 20 条方案，环境项出问题时往往**整批一起挂**，次数用尽之后 `ensure` 只会把已耗尽的任务原样返回（`attempts_exhausted`），真正的出路是「换新任务」。

**做法**（`src/renderer/src/lib/delivery-batch-recreate.ts`）：

- `recreateCandidates(plans, jobs)`：按计划取**最近一次**交付（`createdAt` 最大）——同一计划可能交过很多次，早先失败后来成功过的不该被推倒重来；只收 `validated` / `locked` 且最近一次 `failed` 的计划；标出 `exhausted`（`attempt >= maxAttempts`），因为那正是重建最有价值的情形。
- `recreateNote(candidates)`：「重建 N 条失败任务，其中 M 条次数已用尽：换新任务、尝试次数从头计，规格与档位不变。」
- 面板：`startManyPlans(list, busyTag, mode?)` 透传 `mode`；新增按钮 `data-testid="recreate-failed-batch"`「重建失败的 N 条」，`title` 用上面那句文案，与「交付本批次」并排。

**为什么不复用「重试」**：重试是在**同一行**上把 `failed` 退回 `queued`，`attempt` 继续累加；次数用尽时它直接被拒（`attempts_exhausted`）。重建是**换一行新任务**、`attempt` 从 0 计。两者的差别在界面上必须能看见，否则用户会一直点那个注定被拒的按钮。

**为什么候选只看最近一次交付**：`deliveryKey` 保证同一份规格同档位只有一条任务；但计划改过（新版本）或重建过，就会有**多条**任务属于同一计划。用「最近一条」判断当前状态，比「曾经失败过」更诚实——后者会把修好之后又失败的历史也算进来。

**验收**：`tests/delivery-batch-recreate.test.ts` 5 例（只挑最近失败的、早败后成不挑、不可交付不挑、次数用尽被标出、文案含「换新任务」与用尽条数）。`npx tsc -b --noEmit` 0 error；全量首跑 4 例超时（两例真 FFmpeg 的片尾用例 6s、两例 workflow 重用例 8–10s），原样复跑 **265 文件 / 1732 用例全 PASS**——并行 + 真编码/真 fs 的既有抖动，不放宽阈值。

### 26.24 验收脚本只跑了单条：批量入口没有机器可跑的证据（2026-12-05，第一百九十六轮）

**缺口**：`npm run acceptance` 覆盖的是「一条方案 → CEP → 预检 → 交付 → QA → 聚合 → 自检 → 诊断包」这条主路径。而 §26.23 之后，面板上的主要动作变成了**批量**：交付整批、再造一次、整批重建。这三件事只有单测（各自断言函数），没有一条命令能把它们连同真 FFmpeg 一起跑一遍并打印结论。

对「验收」来说这是要命的：单测证明函数对，`npm run acceptance` 才证明**串起来也对**。

**做法**（`tests/acceptance-run.test.ts`，新增 5 行结论）：

| 环节 | 断言 |
| --- | --- |
| 批量交付 | 两条计划一起 `startDeliveries` → `started 2 / failed 0` |
| 批量执行 | 跑调度直到队列空 → 方案 B 的任务 `succeeded` |
| 批量幂等 | 成功后再发一次 → 任务数 `1 → 1`，不换新任务 |
| 批量重建 | `mode: "recreate"` → **同一行**、`mode=recreate`、`attempt=0`、回到 `queued` |
| 复用账 | 方案 B 的 `batch_hook_reuse` 检查存在（本机 `warn`：片段没有候选指纹） |

**两个被脚本纠正的判断**（都是我写断言时想当然了）：

1. 第一版断言「重建产生一行新任务」→ 实测**复用同一行**。`deliveryKey` 唯一，重建的语义是「把这一行的尝试次数与结果清空」而不是「再插一行」；两条计划同规格时之所以不撞键，是 `startDelivery` 在跨计划命中时把 planId 混进了 key（§25.124）。断言改回「同一 id + `mode=recreate` + `attempt=0`」。
2. 第二版仍有问题：方案 B 的任务此时还是 `queued`（批量只排队、没跑），而重建只重置**终态**行，于是 `mode` 原样返回 `ensure`。这不是 bug，是我把「重建」当成了「随时可重置」。脚本因此补了一步「批量执行」——先把队列跑空，再谈重建。

**证据落盘**：`docs/acceptance/2026-12-04-spec-10/evidence/acceptance-run-2026-12-05.txt`（头部记 HEAD `daaa89e`、node、capcut-cli，正文 17 行结论，末行 `exit=0`）。`ACCEPTANCE_REPORT.md` 的 AC-3 机器侧与命令表改指这份新证据，行数 10/10 → 17/17。

**为什么仍放在 vitest 里**：服务层经连接层依赖 `app.getPath("userData")`，mock 由测试文件装；独立进程要复刻这套环境只会得到另一套不可信的脚手架。取舍的一直是「一份能贴进报告的干净输出 + 退出码」，不是「脱离测试运行器」（§25.32）。

**验收**：`npm run acceptance` 17 行全 PASS、`exit=0`；`npx tsc -b --noEmit` 0 error；全量 **265 文件 / 1732 用例 PASS**；`npm run build` PASS。

### 26.25 验收只跑成功路径：失败时的证据链没人验过（2026-12-05，第一百九十七轮）

**缺口**：`npm run acceptance` 到 §26.24 为止有 17 行，全是成功路径。而真实的报障是这样来的：「它失败了」——然后用户要点「诊断包」，把 `error.code`、卡住的段、事件时间线一起带走。这条链上每一环都有单测，但它们**从没在同一次运行里被串起来看过**。

**做法**（`tests/acceptance-run.test.ts` 新增第二个用例，4 行结论）：

| 环节 | 做法 | 断言 |
| --- | --- | --- |
| 坏素材 | 前两段真编码，第三段写 5.5KB 垃圾字节当作 `.mp4` | 文件确实存在（失败要发生在渲染，而不是建库） |
| 失败路径 | 三段硬切、真端口渲染 | 任务 `failed`，`code=ffmpeg_exit` |
| 失败可重试 | — | `retryable=true`（`ffmpeg_exit` 属可重试，界面上才会出现重试按钮） |
| 失败指到段 | 读 `job.error.message` | 含「第 3 段」与 `c.mp4` |
| 诊断包段号 | 读诊断包里 `failed` 事件的 `payload` | `code=ffmpeg_exit`、`details.segmentIndex=2` |

**为什么这条比再加一个成功用例值钱**：成功路径坏了会立刻被发现（用户交付不出来），失败路径坏了是**沉默的**——任务照旧失败，只是错误信息变成「渲染失败」，用户拿着诊断包也定位不到是哪一段、哪个文件。§25.142 的 `SegmentRenderError` 就是为了这件事，验收脚本是它唯一的端到端证据。

**一个刻意的构造**：坏素材也是**素材行**（有真 SHA-256、`availability_status='available'`、`duration_ms=2000`）。如果把坏文件当成「素材不存在」，失败会发生在 `source_material` 预检，测不到渲染层的段号定位。要验的是「素材看着没问题、渲染时才炸」这条现实路径。

**证据**：`docs/acceptance/2026-12-04-spec-10/evidence/acceptance-run-2026-12-05.txt` 重跑为 **22 行**（主路径 17 + 失败路径 5），`exit=0`；`ACCEPTANCE_REPORT.md` 同步。

**验收**：`npm run acceptance` 22/22 PASS；`npx tsc -b --noEmit` 0 error；全量 **265 文件 / 1733 用例 PASS**。

### 26.26 失败之后「改这一段」：段号从证据走到编辑器（2026-12-05，第一百九十八轮）

**先纠正我上一轮说错的话**：我说「`reviseEditPlan` 只有 IPC，没有入口」。核对后发现入口一直在——`src/renderer/src/components/EditPlanSegmentEditor.tsx` 与面板的 `saveRevision()`（§25.12 就做完了）。真实缺口是另一件事：**失败卡片不说坏在第几段**，编辑器也不会滚到那一段，用户得自己拿段号数表格。

**三段改动**：

1. `src/main/services/delivery-service.ts` 的 `failJob()`：失败详情除了写进 `failed` 事件（诊断包读），现在同时合并进 `checks_json.facts.errorDetails`（界面读）。理由很直接——卡片上要能立刻说「就是第 3 段坏了」，不该为了一个段号再跑一次诊断包。
2. `src/renderer/src/lib/delivery-failure-focus.ts`：`failureSegmentIndex(job)` 只认 `facts.errorDetails.segmentIndex` 的**非负整数**（`-1`、`1.5`、`"3"` 一律当没有——宁可不说，也不要说错段）；`failureFocusText(index)` 把 0 起下标翻成「第 N 段」并给出下一步。
3. `DeliveryJobCard` 在失败时渲染 `data-testid="job-fix-segment"` 一行带「去改这一段」按钮；`EditPlanSegmentEditor` 新增 `focusIndex` prop，高亮该行（`data-focused="true"`）并 `scrollIntoView`，`useEffect` 只依赖 `focusIndex`——**滚一下不该触发编辑**。面板把 `scrollIntoView` 绑到 `#plan-segment-editor`。

**一条边界**：只有 `status === "failed"` 且段号合法时才出现提示。`cancelled`、`succeeded`、`ffmpeg_exit` 之外的失败（例如 `qc_failed`）没有段号，就不显示——空提示比错提示更糟。

**验收**：`tests/delivery-failure-focus.test.ts` 5 例（读数、非失败任务、五种坏段号、卡片出现入口、无段号时不出现）+ `tests/delivery-render-segment-error.test.ts` 追加 1 条断言（`job.facts.errorDetails.segmentIndex === 2`）。`npx tsc -b --noEmit` 0 error；全量 **266 文件 / 1738 用例 PASS**。

### 26.27 改版保存后，交付要能一键接上（2026-12-05，第一百九十九轮）

**缺口**：改版成功后面板只弹一句「已保存 v3，可以点开始交付」。用户刚在编辑器里改完，光标还在表格里，得自己滚回卡片、确认选中的确实是 v3、再点「开始交付」。保存与交付本来是同一个意图的两半，界面却把它拆成两次寻找。

**做法**：

1. `src/renderer/src/lib/delivery-revision-handoff.ts`：`revisionHandoffText(handoff)` 三档文案（`validated|locked` → 「已保存 v3：用这一版交付，旧版本会在交付时被标记为已取代」；`rejected` → 「校验没通过：先按上面的原因改，改完再交付」；其它 → 「确认状态后再交付」）+ `revisionCanDeliver(handoff)`（只有前两种给按钮）。
2. 面板 `saveRevision()` 成功后 `setRevisionHandoff({planId, planVersion, status})`，在编辑器上方渲染条带 `data-testid="revision-handoff"`：「用新版交付」（`deliver-revision`）+「知道了」（`dismiss-revision`）。
3. **交付调用带显式 id**：`startDeliveryFlow("ensure", false, revisionHandoff.planId)`，不依赖 `selectedPlanId` 的异步更新——否则用户手快时可能交付的是上一条计划。

**为什么不给 `rejected` 也放一个按钮让用户「试试看」**：服务端一定拒（`startDelivery` 只收 `validated|locked`），按下去只会让用户学会不信按钮。

**验收**：`tests/delivery-revision-handoff.test.ts` 5 例（三档文案 + `canDeliver` + 面板源码断言「带显式 planId」与「只在当前计划是本条时显示」）。`npx tsc -b --noEmit` 0 error；全量 **267 文件 / 1743 用例 PASS**；`npm run build` PASS。

### 26.28 批量失败要知道「是哪几条」（2026-12-05，第二百轮）

**缺口**：批量交付后界面只有一行汇总：「3 条没起来：先处理预检列出的环境项」。用户知道有三条、知道该干什么，**但不知道是哪三条**——二十条计划里逐条点开去找，是把我们自己的工作量推给用户。

**做法**：`src/renderer/src/lib/delivery-batch-failures.ts` 的 `batchFailureItems(result, plans)` 逐条产出 `{editPlanId, planVersion, code, message, action}`；面板在汇总行下方渲染清单 `data-testid="batch-failures"`，每条一行：`v3 · preflight_failed · 草稿库没有 5.9.x 模板 → 先处理预检列出的环境项`，末尾「看这条」按钮把该计划选中并收起清单。

**三条口径**：

1. **版本从计划列表取，取不到就写「版本未知」**——计划可能已被删除或换了库，不猜版本号；
2. **消息保留服务端原文**，动作另给一列：原文用于贴进对话与搜日志，动作是我们的判断，两者混在一起就没法区分「系统说了什么」与「我们建议什么」；
3. **未知错误码不编动作**，统一「查看错误信息」——编一句像样的假动作比不编更糟。

**验收**：`tests/delivery-batch-failures.test.ts` 4 例（版本/动作映射、缺失计划写 null、未知码、空失败）。`npx tsc -b --noEmit` 0 error；全量 **268 文件 / 1747 用例 PASS**；`npm run build` PASS。

### 26.29 失败清单要说「是环境坏了，还是这一条坏了」（2026-12-05，第二百零一轮）

**缺口**：§26.28 的清单能点到具体计划，但每条只给「错误码 + 动作」。用户点进去之后仍要自己判断：这是**环境**把整批挡住了，还是**这一条内容**本身有问题？两种情况的处理方式完全相反——前者别去改内容，后者改环境没用。

**判定规则**（`failureScopeText`，只有两个条件同时成立才敢说「环境」）：

| 情况 | 结论 |
| --- | --- |
| 环境类错误码（`preflight_failed` / `preflight_needs_ack` / `disk_full`）**且**同码打中多条 | 「多条同时坏：先修环境，不必逐条改内容」 |
| 环境类错误码但只打中一条 | 「环境类问题：先看这条的预检，再看要不要改内容」 |
| 内容类错误码（`budget_exceeded` / `spec_invalid` / `invalid_state` / `plan_not_found`）多条同时出现 | 「多条都栽在同一处：逐条看，改动会各不相同」 |
| 内容类错误码单条 | 「这一条自己的问题」 |

**为什么内容码即使多条也不说成环境**：两条都超预算，是各自超各自的；把它们归因到环境，用户会去清磁盘、换草稿库，而真正要改的是片段时长。

**实现**：`batchFailureItems()` 顺带给出 `shared`（同码是否也打中别的计划，一次遍历统计）与 `scope`，清单行在动作后面补一句 `data-testid="batch-failure-scope"` 的判断。

**验收**：`tests/delivery-batch-failures.test.ts` 6 例（新增两例：环境码多/单条的分叉、内容码多条仍逐条）。`npx tsc -b --noEmit` 0 error；全量 **268 文件 / 1749 用例 PASS**；`npm run build` PASS。

### 26.30 重试要绕开被环境挡住的那些（2026-12-05，第二百零二轮）

**缺口**：队列头的「重试可重试的失败件」把**所有**可重试失败一起排回队列。草稿库没有 5.9 模板时，`capcut_lint_failed` 重跑必然还是同一个错：白耗三次尝试、把新任务挤到后面，用户还会以为「重试过了还是不行，是软件坏了」。

**做法**：

1. `retryFailedDeliveries` 接受 `skipCodes?: string[]`：命中的失败不进队列，直接进 `skipped`，原因 `blocked_by_environment`（新的跳过原因，写进共享联合类型，界面文案表随之编译失败提醒补齐）。
2. 界面不重复定义「什么算环境」：`environmentSkipCodes(jobs, escalation)` 复用 §25.139 的升级信号——只有某个环境项**反复失败到被升级**时，才把它对应的错误码交出去跳过。没有升级信号就一条都不跳。
3. 按钮把代价写在脸上：`重试 2 条（跳过 1 条环境类）`；全被挡住时改文案 `先修环境（2 条被挡住，重试无效）`——比让按钮看起来可用要诚实。

**为什么不把 `capcut_lint_failed` 直接标成不可重试**：它是可重试的（CLI 偶发失败确实能重试成功）。只有**环境项持续报警**时才该跳过——判定依据是这个「此刻的状态」，不是错误码的固有属性。

**顺带修掉的类型漂移**：`retryAllFailed()` 里的返回类型是手写的 `{retried, skipped: Array<{…}>}`，漏了 `plan_changed` 与新的跳过原因 → 改用 `DeliveryRetryFailedResultDto`。

**验收**：`tests/delivery-queue-query.test.ts` 追加 1 例（跳过环境码、attempt 不被消耗）+ `tests/delivery-retry-env.test.ts` 4 例（挑码、无升级信号不跳、次数用尽/不可重试不算 blocked、按钮文案四态）。`npx tsc -b --noEmit` 0 error；全量 **269 文件 / 1754 用例 PASS**；`npm run build` PASS。

### 26.34 取消与崩溃恢复也要有端到端证据（2026-12-05，第二百零六轮）

**缺口**：`npm run acceptance` 的 22 行里没有一条验证「取消」和「崩溃恢复」。这两条路都不进渲染，却是把任务卡死在 `queued`/`running` 的最常见原因——单测各自绿，链路里从没一起走过。

**做法**：在失败路径之后追加两行（同一个 `:memory:` 库、真服务、真状态机）：

1. **取消**：`mode: "recreate"` 重新起一条 → `claimNextDeliveryJob()` 认领（`attempt: 1`）→ `cancelDelivery` → 断言 `status === "cancelled"` 且再读一次仍是 `cancelled`。
2. **崩溃恢复**：再起一条 → 认领 → `recoverInterruptedDeliveries(now + 60s)` → 断言 `status === "queued"` 且该 job 出现在 `recovery.requeued` 里。

**两条必须如实的细节**：

- `startDelivery` 需要预检快照（§25.17），验收里显式传 `{ready: true, targets: ["mp4"], specSha256: plan.specSha256}`，而不是让服务层自己去猜。
- 恢复后 `attempt` **保持 1**（认领时已自增，恢复不退还）。「恢复」不等于「重来一次」，次数照旧算——否则一个反复崩溃的任务可以无限重试。

**验收**：`npm run acceptance` **24/24 PASS，`exit=0`**（主路径 17 + 失败路径 5 + 取消/崩溃恢复 2），证据 `evidence/acceptance-run-2026-12-05.txt` 已重写，`ACCEPTANCE_REPORT.md` 22/22 → 24/24。顺带更正：上一轮报告里写的「26 行」是估算，实际当时是 22 行，本文件已按实跑行数记录。

### 26.35 反复取消：次数只增不减，拒绝要有理由（2026-12-05，第二百零七轮）

**要证的事**：同一条任务被「认领 → 取消 → 重排」反复折腾时，`attempt` 是否单调、达到上限时是否**明确拒绝**而不是悄悄回到队列。后者是最坏的一种 bug：用户看到任务在跑，其实每次都在同一个上限处打转。

**做法**：验收再加一行（真服务、真状态机），循环三次「认领 → 取消 → 重排」：

- 每次认领把 `attempt` 推进一次，断言序列严格递增；
- 第三次重排必须抛 `attempts_exhausted`，且抛错后任务**留在 `cancelled`**、队列为空；
- 诊断包事件序号严格递增（同一毫秒内也不乱序）。

**实跑暴露的两个真相（都不是 bug，但都值得写下来）**：

1. `attempt` 从 **2** 起算，不是 1。上一行「崩溃恢复」留下的任务状态是 `queued`，而 `recreate` 只重置**终态**行——非终态行原样复用，所以计数是延续的。断言因此写成「严格递增且首值 ≥ 1」，而不是硬编码 1。
2. 拒绝原因一次给两个：`attempts_exhausted` 与「第 3 轮队列已空」并存。两者是同因同果（次数用尽 → 不再排队），验收把两者都打出来，比只报一个更接近实际观察。

**为什么不把上限改成 5 让它「跑满三轮」**：`max_attempts` 是产品契约（默认 3），为了让测试好看去动契约，等于把验证对象改掉。

**验收**：`npm run acceptance` **25/25 PASS，`exit=0`**；`evidence/acceptance-run-2026-12-05.txt` 已重写（末行即本行）；`ACCEPTANCE_REPORT.md` 24/24 → 25/25。

### 26.36 被取代的计划，旧任务不许再排队（2026-12-05，第二百零八轮）

**验收写出来才发现的真 defect**：`retryDelivery` 只拦「内容漂移」（`headPlanOf().specSha256 !== row.spec_sha256`）。如果新版内容**逐字相同**（同一方案的 v2 只是重新生成过），指纹一样 → 不判漂移 → 只要 `attempt` 还没用尽，**已取代计划上的旧任务仍会被排回队列**。用户看到「重试成功排上了」，跑的是退休版本的内容。

**修法**：`retryDelivery` 在漂移检查之前加一条硬规则——`planStatusOf(row.edit_plan_id) === "superseded"` → `job_version_drift`，消息「旧版本内容：这条任务所属的计划已被新版本取代，请用当前版本重做」。判断依据是**计划的状态**，不是内容指纹：退休就是退休。

**一个必须解释的取舍**：这条守卫放在 `attempts_exhausted` 之前。原来的顺序是「先报次数用尽」——那会给出「过阵子再试」的错觉；版本被取代是**永久性**结论，先说它，用户才不会白等。

**为什么消息沿用「旧版本内容」**：既有用例按这句话断言（§25.134）。把新原因写成同一族措辞，语义更准，也不必为了换个说法去改旧断言——改断言容易掩盖真问题。

**验收**：`npm run acceptance` **26/26 PASS，`exit=0`**（新增「跨版本」行：v1 被取代 → 旧任务重试被拒 `job_version_drift` → 历史链只含 v1 交付记录）；`tests/delivery-retry-drift.test.ts` 追加 1 例（内容逐字相同、仅状态被取代，重试仍拒），全量 **269 文件 / 1755 用例 PASS**；`npm run build` PASS。

### 26.37 新版本的交付也要被历史链认出来（2026-12-05，第二百零九轮）

**补的最后一环**：上一轮只证明了「旧任务不许再排队」。还缺一条——**新版本自己交付之后，历史链能不能把它和旧版并列认出来**。

**做法**：改版（`reviseEditPlan`，去掉在失败路径里被写成垃圾字节的第 3 段）→ 新版本交付 → 读 `deliveryChainHistory`，断言版本列表里同时有首版与新版、且两条记录各属于一版。

**实跑的两个事实**：

1. **`versions` 只包含「真有交付记录」的版本**：本行输出 `历史版本 [1, 3]`——v2 生成过但没有交付过，所以不在列表里。这不是缺陷，是口径（历史链描述的是交付史，不是计划史）；但它必须被写下来，否则下次有人会以为是漏算。
2. **夹具的坏素材会一路影响后续行**：v2 从同一方案派生，仍然带着被写坏的 `c.mp4`，直接交付必然 `ffmpeg_exit`。所以这一行用「改版去掉坏段」的方式造 v3——顺带也验证了「改过的版本能落库、能交付」。

**验收**：`npm run acceptance` **27/27 PASS，`exit=0`**（末行 `v3 succeeded · 历史版本 [1, 3] · 记录 2 条`）；`ACCEPTANCE_REPORT.md` 26/26 → 27/27。全量 **269 文件 / 1755 用例 PASS**；`npm run build` PASS。

### 26.38 验收输出要能翻，不只是能贴（2026-12-05，第二百一十轮）

**问题**：`npm run acceptance` 的 27 行只能贴进对话或报告。验收的人想要的是一张能扫、能对、能翻的表格，而「我每次手工誊写一遍」既慢又会抄错——两份东西各自维护，迟早对不上。

**做法**：新增 `scripts/acceptance-report.mjs` 的 `buildAcceptanceTable(lines, meta)`，`npm run acceptance` 跑完顺手写 `docs/acceptance/2026-12-04-spec-10/evidence/acceptance-table.md`（生成时间 +0800、HEAD、node/ffmpeg、`27/27 PASS` 结论、四列表格）。表格**由同一份输出生成**，不是另写摘要。

**三个必须处理的细节**：

1. **去重**：验收文件同时向 `stdout` 和 `stderr` 写同一份结论（`vitest --silent` 只吞前者），不去重会得到 44 行、序号从第 2 条起全部错位。第一次跑就是 44/44，被这条抓出来。
2. **转义**：说明里出现 `|`（例如 `overall=succeeded | note`）会把表格撑错列 → 写入时 `\|`，内部数据保持原样。
3. **不编造**：没有任何 `PASS/FAIL` 行时写 `0/0 PASS`，而不是「全部通过」。空输入被当成成功是最容易蒙混过关的一种错误。

**时区**：生成时间用 `+0800` 显式标注（此前直接 `toISOString()` 写的是 UTC，17:26 会显示成 09:26，读报告的人会以为跑错时间）。

**验收**：`npm run acceptance` **27/27 PASS，`exit=0`**，表格首行 `生成时间：2026-12-05 17:26 +0800 / HEAD：d414b00`；`tests/acceptance-report.test.ts` 5 例（去重、失败计数与 `**FAIL**`、竖线转义、表头 meta、空输入不编造）。全量 **270 文件 / 1760 用例 PASS**；`npm run build` PASS。

### 26.39 验收快照要能对比，不只是一张全绿的表（2026-12-05，第二百一十一轮）

**动机**：`acceptance-table.md` 只描述「这一次」。验收的人真正要问的是「这版比上版好了还是坏了」——单次全绿看不出 Regression，也看不出「上版有、这版没了」。

**做法**：

1. `npm run acceptance` 每次写 `acceptance-table.json`（本次快照：`generatedAt/head/node/ffmpeg/passed/total/rows`），覆盖前把旧的改名 `acceptance-table.prev.json`。
2. `diffAcceptanceTables(previous, current)` 按 `阶段` 配对，分四类：**由绿转红 / 新增 / 消失 / 由红转绿**。
3. `renderAcceptanceDiff` 渲染成「## 与上次相比」小节，附上次的时间与 HEAD；没有任何变化时写「与上次相同：没有新增、消失或结论变化的检查项」，第一次跑写「这是第一份快照，没有可比的基线」。

**两个刻意的口径**：

- **只比结论，不比说明文字**。说明本来就随版本漂移（这次把 `attempt=2 → 3` 的措辞改过），逐字比对会淹没真信号——有用例钉住「说明变了但结论没变不算差异」。
- **「消失」必须单独报**。悄悄少一行检查最容易糊弄过去：27 行变 26 行、全绿、没人发现少的是「自检」。所以 removed 自成一类并计入输出。

**排序**：由绿转红排最前——这是唯一需要立刻停手的一类。

**验收**：`npm run acceptance` 连跑两次，第二次末节输出「上次：2026-12-05 17:33 +0800 · HEAD 55a8feb（27/27 PASS）／与上次相同」；`tests/acceptance-diff.test.ts` 5 例（无变化、转红排在新增前、消失必报、转绿单列、说明变化不算差异）。全量 **271 文件 / 1765 用例 PASS**；`npm run build` PASS。

### 26.40 一条命令回答「这台机器能不能跑真机剪映」（2026-12-05，第二百一十二轮）

**问题**：能不能跑真机交付，一直写在验收文档 §2.0 的表格里，靠人读。表格会过期；换机器、装好 5.9.x、清掉加密工程之后，都得重新人工判断一次。

**做法**：`npm run env:check`（`scripts/env-check.mjs`）打印结论 + 三项明细 + 每项的下一步；判定逻辑在 `src/shared/env-check.ts`（纯函数，7 例单测），探测在脚本里。

**为什么脚本复用 `dist/` 而不是另写一套探测**：草稿库体检本身就是适配器启动时的那套守卫（`probeDraftLibrary` + `createDraftCliRunner`）。另写一份会在下一次适配器改动时悄悄分叉——自检说能跑、交付却停。脚本因此读 `dist/main/services/draft-library-probe.js`，缺 `dist` 时明确要求先 `npm run build`（退出码 3），而不是给一个猜出来的结论。

**三项与判定**：

| 项 | ready | blocked |
| --- | --- | --- |
| `capcut-cli` | 版本等于适配器钉死的 `0.36.0` | 没装，或版本不一致（适配器启动即停） |
| 草稿库 | 目录在 + `probeDraftLibrary.ok` | 目录不存在 / 有加密工程 / 有非 5.9.x / `write_guard=refuse` / 没有 5.9.x 种子 |
| FFmpeg | 拿到版本行 | 拿不到（渲染与 QA 都要它） |

`blocked` 优先于 `unknown`；任一 `unknown`（如目录在但 CLII 调用失败）也不报好消息。退出码：`0` = ready 或 unknown，`1` = blocked，`3` = 缺 build 产物。

**本机实测（2026-12-05）**：

```
草稿库路径：C:\Users\Administrator\AppData\Local\JianyingPro\User Data\Projects\com.lveditor.draft
结论：这台机器现在跑不了真机剪映交付：草稿库 不合格

OK    capcut-cli：版本 0.36.0
BLOCK 草稿库：不可用：3 个加密或不可读；3 个不是 5.9.x；CLI 拒绝写入这个库（write_guard=refuse）；没有 5.9.x 种子
      下一步：用剪映 5.9.x 打开一个工程生成模板，或换一个只含 5.9.x 的草稿库
OK    FFmpeg：ffmpeg version 9.0.1-essentials_build-www.gyan.dev ...
```

这与 §2.0 的记录一致（3 成功 / 3 失败，全部 `11.8.0` + `refuse`，0 个 5.9.x 种子），但现在是命令的输出，不再是人抄的结论。

**常量对齐**：`EXPECTED_CAPCUT_CLI_VERSION` 在共享层声明，与 `jianying-adapter.ts` 的 `CAPCUT_CLI_VERSION` 是两处硬编码，`tests/env-check-constants.test.ts` 读源码断言二者相等——否则自检会用一个过期数字去判「版本对不对」。

**验收**：`tests/env-check.test.ts` 7 例（全合格才 ready、版本不一致挡、无种子时动作是「造种子/换库」而非笼统整理、目录缺 vs 体检失败是两档、unknown 不报好消息、blocked 优先、输出里合格项后面不跟「下一步」）+ `tests/env-check-constants.test.ts` 1 例；本机实跑退出码 1。全量 **272 文件 / 1773 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.41 从责任源生成一页纸现状，而不是再抄一份（2026-12-05，第二百一十三轮）

**问题**：SPEC 已 4700+ 行、§26 有 41 个小节。要回答「现在能做什么、还差什么、怎么验、失败怎么查」，没人会去翻它。可手写一份「现状说明」就是再造一个会过期的平行责任源——AGENTS.md §2 明令禁止。

**做法**：`npm run status`（`scripts/status.mjs`）从三处**机器可读**的来源抽取，写到 `docs/STATUS_ONE_PAGER.md`：

| 内容 | 来源 |
| --- | --- |
| 待拍板问题 | SPEC §26.2 的编号项（取加粗标题） |
| 旧版十阶段覆盖 | SPEC §26.6 的表格行（状态列取加粗结论，剥掉括号补充） |
| 规模 | `register-delivery-ipc.ts` / `register-ipc.ts` 里实际注册的 channel |
| 验收状态 | `acceptance-table.json`（上一轮的快照） |

文件头写明「自动生成，勿手改 · 改事实请改责任源，然后重跑 `npm run status`」。

**三个刻意的口径**：

- **抽不到就说抽不到**：§26.2 或 §26.6 不见了，输出「没从 SPEC §26.2 抽到留空项——先去检查那一节还在不在」，不写「暂无」。前者指向一个要修的问题，后者听起来像「确实没有」。
- **channel 分两栏**：交付面 37 个、整个应用 195 个。只报一个数会让人以为交付面就是全部 IPC 面。
- **不写「下一步计划」**：计划在对话和 goal 里，写进页面就又变成会过期的东西。一页纸只描述「现在」。

**本机实跑（HEAD 7707d5f）**：三条待拍板（`overlay.assetId`、片尾算不算预算、video 模板是否循环）、十项阶段「已有 8 + 本轮补齐 2」、验收 27/27、channel 37/195。

**验收**：`tests/status-one-pager.test.ts` 6 例（留空项不把子项算成问题、状态剥括号、抽不到不写暂无、channel 分栏、快照只数 PASS、页面自证来源）。全量 **273 文件 / 1779 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.42 `npm run verify`：把「能编译 / 全绿 / 文档没过期」做成一条命令（2026-12-05，第二百一十四轮）

**问题**：交付前的三件事一直靠人按顺序手跑——`tsc`、`vitest`、以及「一页纸是不是过期了」。漏任何一步，就会带着红测试或过期文档去汇报。而漏第二步最危险：`vitest run` 的退出码藏在滚动日志里，人容易只看最后几行。

**做法**：`npm run verify`（`scripts/verify.mjs`）依次跑三步，每步打印 `PASS/FAIL` 与耗时，**第一步失败就停**并只打印最后 40 行：

| 步骤 | 命令 | 通过判据 |
| --- | --- | --- |
| 类型检查 | `node node_modules/typescript/bin/tsc -b --noEmit` | 退出码 0 |
| 单元与集成测试 | `node node_modules/vitest/vitest.mjs run --reporter=dot` | 退出码 0，并解析出「N 个用例通过」 |
| 文档未过期 | `node scripts/status.mjs --check` | 渲染结果与已提交文件一致（忽略「生成于」那一行） |

`npm run verify:full` 追加第四步 `npm run acceptance`（真渲染），用于权威验收。

**为什么直接跑包内 JS 入口而不 `npx`**：Windows 上 `spawn` 一个 `.cmd` 必须 `shell:true`，而 `shell:true` 传参触发 `DEP0190`（参数未转义）——路径里带空格时还会散架。指到 `typescript/bin/tsc` 与 `vitest/vitest.mjs` 就绕开了批处理层。

**顺手修掉一个会让守卫失信的问题（EBUSY）**：首次 `npm run verify` 在测试步骤红了，报

```
Error: EBUSY: resource busy or locked, unlink '…\muxi-service-x3G3kw\data\muxi.db-shm'
```

但原样重跑 **274 文件 / 1779 用例全 PASS**。根因是 Windows 上 SQLite 关闭后 `-shm`/`-wal` 句柄偶尔未释放，`rmSync(dir,{recursive:true,force:true})` 抛 `EBUSY`，与被测逻辑无关。这类抖动会让人不信守卫，而「不被信任的守卫等于没有守卫」。

修法：`tests/setup-fs-retry.ts`（`vitest.config.ts` 里的 setupFiles 选项）只对 `EBUSY`/`EPERM`/`ENOTEMPTY` 做三次短重试（10/30/60ms），其它错误（含 `ENOENT`）原样抛出，`force` 语义不变；`tests/fs-retry-setup.test.ts` 2 例钉住「仍然能删」与「不吞 ENOENT」。

**本机实测（2026-12-05 18:04，HEAD a11b7c9）**：

```
PASS 类型检查（12.9s）
PASS 单元与集成测试（33.2s）
PASS 文档未过期（0.1s）

全部通过：类型检查 12.9s · 单元与集成测试 33.2s · 文档未过期 0.1s
  单元与集成测试：1784 个用例通过
  文档未过期：PASS 一页纸与责任源一致（HEAD a11b7c9）
```

**验收**：`tests/status-freshness.test.ts` 3 例（时间戳/HEAD 变不算过期、事实变了要红并指出第一处、少了内容也要红）+ `tests/fs-retry-setup.test.ts` 2 例；`npm run verify` 三步全 PASS。

### 26.43 验收清单的错误码表由代码生成；以及一次迟到的决定：放宽测试超时（2026-12-05，第二百一十五轮）

**问题**：`ACCEPTANCE_CHECKLIST.md` §4「看到这个码先做什么」是验收时唯一的对照物，但它是手写的。本轮比对后发现 **29 个错误码里表里只有 24 行**——`capcut_unsupported_library`、`job_version_drift`、`blocked_by_environment`、`invalid_input`、`cover_frame_missing` 这些后来加的码，验收的人根本查不到。一张漏行的对照表比没有表更糟：人会以为「没有这一行 = 不该出现这个错」。

**做法**：表改成**由代码生成**。`ERROR_COPY` 在 `src/renderer/src/lib/delivery-copy.ts` 里导出为 `DELIVERY_ERROR_COPY`（`Record<DeliveryErrorCode, …>`，漏文案 `tsc` 就报错），清单 §4 的表格夹在两条标记之间：

```
<!-- BEGIN ERROR TABLE (generated by tests/checklist-error-table.test.ts) -->
…
<!-- END ERROR TABLE -->
```

`tests/checklist-error-table.test.ts` 三件事：①表里的码序列必须 `toEqual(DELIVERY_ERROR_CODES)`（顺序也管，顺序乱说明有人手改）；②表内容与「用代码渲染出来的表」逐字相等；③每个码的 `title`/`hint` 非空话。改了文案要跑 `UPDATE_CHECKLIST=1 npx vitest run tests/checklist-error-table.test.ts` 重写——**重写动作本身是显式的**，不会悄悄跟着代码漂。

**为什么不用独立脚本生成**：脚本要读 `delivery-copy.ts`，就得绕 `dist` 或 esbuild 打包；而 vitest 本来就能直接 import TS。把「生成 + 校验」放进测试，等于用 `npm run verify` 这条既有通道守住它，不需要新工具链。

**第二个决定：把 `testTimeout` 从 5s 放宽到 20s。** 我此前一直写「不放宽阈值」，理由是怕掩盖性能回归。但本轮 `npm run verify` 连续两次因为**同一个** workflow 用例超时而红，紧接着原样重跑 277 文件 / 1787 用例全绿——那些用例跑的是真 fs + 真 sqlite，并行负载下 5s 本来就不够。一个随机变红的门禁，会训练人「红了就重跑」，那比阈值松更危险。所以：

- vitest 默认超时改为 20s（`testTimeout`/`hookTimeout`，`vitest.config.ts` 里写明理由）；
- 性能回归改由 `acceptance-table.md` 里的**单条耗时**盯（`交付 (mp4)` 那行的 `port 620ms`），那是真渲染路径的实测数字，比超时阈值敏感。

这是对既有判断的修正，不是遗忘：SPEC 里保留这条记录，避免以后有人以为是随手放宽的。

**本机实测（2026-12-05 18:12–18:15，HEAD c46b60d）**：`npm run verify` 连跑两次全绿（1787 用例，45–55s）；`npm run build` PASS。

**验收**：`tests/checklist-error-table.test.ts` 3 例（码序一致、逐字一致、文案非空）。全量 **277 文件 / 1787 用例 PASS**。

### 26.44 channel 数三处同源比对（2026-12-05，第二百一十六轮）

**问题**：交付面有几个 channel，三处各有说法——`register-delivery-ipc.ts` 的注册、SPEC §15.1 的表、`src/preload/index.ts` 的契约。上一轮做一页纸时报「37 个」，而 §15.1 的标题写着「21 个契约 channel + 1 个宿主扩展」——一个两周前的数字。外部只要把三个数放在一起，就能质疑「你们到底有几个接口」。

**做法**：`tests/channel-sources.test.ts` 三个断言，各自只认「真正的注册/表行/契约」，不认正文里的提及：

| 源 | 抽取规则 | 结果 |
| --- | --- | --- |
| 注册源 | 只认 `handle("muxi:…")` / `withTrustedSender("muxi:…")` 调用 | 37 |
| SPEC §15.1 | 只认以 `\| \`muxi:` 开头的**表行** | 36 → 补齐后 37 |
| preload | `"muxi:(editPlans\|delivery):…"` 字符串 | 36（无宿主扩展） |

**比对出的真实不一致（已修）**：`muxi:delivery:executeNext` 注册了、preload 里没有（这是设计——§25.5 第 5 条要求渲染层看不见宿主内部通道），但 **§15.1 的表里也没有它**。于是「37 个 channel」在任何文档里都数不出来。处置：表里补一行并标注「**宿主内部**，界面不可调」，白名单常量 `HOST_ONLY` 只允许这一个；§15.1 标题改为「36 契约 + 1 宿主扩展 = 37」，并写明「数量由本测试守着，别处不再写死」。

**为什么不用「总数断言」**：写 `expect(reg.length).toBe(37)` 会在下次加 channel 时红一次、然后被人改成 38——变成记账，不是守卫。真正要守的是**三处一致**与**宿主扩展必须显式登记**，这两条都不随数量变化。

**坑**：第一版把新行插在 §15.1 标题之后（表格之前），`awk` 统计仍是 36——表行必须落在表内。教训：往表格追加行要锚定一个**已知表行**（本轮用 `retryFailed` 那行），不要锚标题。

**验收**：`tests/channel-sources.test.ts` 3 例（注册源与表行逐名相等、preload 等于除白名单外全部、多出来的必须正是 `HOST_ONLY`）。全量 **278 文件 / 1790 用例 PASS**；`npm run verify` 三步全绿。

### 26.45 把「待拍板口径」放到产品里，而不是只写在 SPEC（2026-12-05，第二百一十七轮）

**问题**：§26.2 的三条口径分歧（片尾算不算预算、片尾/模板素材没登记怎么办、视频模板要不要循环）只在**具体某个方案**上才显形——有片尾的方案卡在窗口上界、库里素材没登记导致少一条轨、视频模板只出现一次。让用户读三段论证再自己联想「这跟我这一版有没有关系」，等于把判断成本推给最没有上下文的人。

**做法**：

1. `src/shared/policy-notes.ts`：`OPEN_POLICY_QUESTIONS` 三条，每条只写三样东西——**问题**、**代码当前的处置**、**这条分歧会影响什么**。刻意不写「建议」：建议由人拍板后再改契约，写进产品会变成软性默认。
2. `src/renderer/src/components/PolicyNotesPanel.tsx`：导出页面板底部的折叠条（`data-testid="policy-notes"`），摘要写「待拍板口径 3 条（当前按旧版口径处理，点开看影响）」。**默认收起**——它是参考信息，不该和交付按钮抢注意力。

**口径落点**：三处都写成「当前按旧版口径」，因为本轮的目标就是对齐旧版（§26.1）；等用户拍板后改的是契约与这三行文案，而不是散落在各处的实现。

**验收**：`tests/policy-notes.test.ts` 4 例（三条都非空话、id 唯一且可按 id 取回并拒绝未知 id、默认收起且摘要含条数与「当前按旧版口径处理」、展开后每条都能看到「当前」「影响」）。全量 **279 文件 / 1794 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run build` PASS。

### 26.46 口径只在「真受影响的方案行」上显形（2026-12-05，第二百一十八轮）

**问题**：§26.45 把三条待拍板口径放到了面板底部——但那是通用说明。有片尾、且含片尾总长超出窗口的方案，会在列表里看起来完全正常：`batch_duration_window` 是 pass（预算只看主轨），只有一条 `batch_total_with_outro` 的 warn 藏在 `title` 里。用户要读到「预算按主轨算」这句话，得先知道去翻哪一行的悬停提示。

**做法**：`policyRowNote(checks)`（`src/renderer/src/lib/delivery-plan-checks.ts`）只在「存在 `batch_total_with_outro` 且状态为 warn」时返回「预算按主轨算，含片尾超窗」，渲染在**计划列**内（`data-testid="policy-row-note-<id>"`，与 `plan-check-note` 同格，不新增列）。

三条边界：

1. **同名的 fail 不喊**——`fail` 已由检查摘要的红字表达，再喊一遍是噪音；
2. **pass 不喊**——超窗警告没触发就说明这一版没受影响；
3. **不新增表格列**——第一版把提示放进了独立 `<td>`，`<thead>` 的列数与 tbody 立刻对不上；改成并回计划列后不破坏表格结构。

**验收**：`tests/plan-policy-note.test.ts` 3 例。`npx tsc -b --noEmit` 0 error；`npm run build` PASS；全量 **280 文件 / 1797 用例 PASS**；`npm run verify` 三步全绿。

### 26.47 改版必须重算字幕，否则烧录字幕整体错位（2026-12-05，第二百一十九轮）

**发现的真缺陷**：`reviseEditPlan` 只替换 `segments`，`captions` 原样沿用基线。而 CEP 的字幕坐标是**时间线相对时间**（`captionsForPlan` 按片段顺序累加 `cursorMs` 算出来的）。只要改版让任何一段变长或变短，后续所有字幕的坐标就整体错位——`oversight_only` 模式下用户看到的是错位的字幕提示，`burned_in` 模式下会真烧进成片。

**修法**：

1. `src/main/edit-plan/from-variant.ts` 抽出 `transcriptsForAssets(assetIds)`（原先这段加载逻辑写在 `buildCepSpecFromVariant` 里），生成与改版共用一份；
2. `reviseEditPlan` 在算完新片段后重算 `captions.segments = captionsForPlan({ segments, transcriptsByAsset })`，`mode`/`source` 沿用基线（重算的是坐标，不是用户的选择）；
3. 没有转写证据时字幕清空，而不是留着旧坐标——旧坐标比空更糟，它会让人以为字幕是对的。

**边界**：重算只影响 `segments` 字段；`mode`/`source` 不动（`oversight_only` 被打成 `burned_in` 是另一条路径的责任，§25.123）。

**验收**：`tests/edit-plan-revise-captions.test.ts` 3 例（第一段 30000→10000ms 后，第二段内的字幕从 40000ms 前移到 20000ms 且文本不变；`mode`/`source` 沿用；无转写时清空）。全量 **281 文件 / 1800 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.48 改版保存后说清「字幕动了几条」（2026-12-05，第二百二十轮）

**问题**：§26.47 让服务端在改版时重算字幕，但用户看不到重算的结果。他改的是片段，字幕是被动跟着变的——不告诉他，就得等到下次烧录才发现整块字幕挪了位置，而那时已经在成片里了。

**做法**：`src/renderer/src/lib/caption-diff.ts` 的 `captionDiff(before, after)` 与 `captionDiffNote(diff)`，面板在 `saveRevision` 成功后把提示拼成「已保存 v3，可以点「开始交付」。字幕 4 → 4 条：3 条坐标跟着变了（烧录前确认一次）」。

**判定规则**（每条都有用例）：

1. **按文本配对**：文本相同 → 比坐标，相同算没动、不同算「挪位」；
2. **文本变了算「改字」**：同一条字幕换了文字，比「删一条加一条」更接近事实；
3. **重复文本按出现次数配对**：两条「嗯」不会并成一条；
4. **增减单独计数**：「少了一条」和「挪了一条」是两种问题，不能合并成一个数字；
5. **零变化返回 `null`**：不占提示位——「什么都没变」不值得一行字。

**边界**：spec 结构不是预期形状（`captions.segments` 不是数组）时静默跳过，不猜也不崩；条数从 0 到 0 也不提示。

**验收**：`tests/caption-diff.test.ts` 6 例 + `tests/caption-diff-note-wiring.test.ts` 2 例（面板确实拼上了，且结构异常时跳过）。全量 **283 文件 / 1808 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.49 「孤儿草稿」：已取代版本的草稿目录还占着磁盘（2026-12-05，第二百二十一轮）

**问题**：同一方案重新生成之后，旧版本的草稿目录不会自动消失。`draft_exports` 只记路径，没人回收——目录占着磁盘，而且会让剪映里出现两份名字相近的草稿。`§26.21` 的自检只管「计划引用的素材还在不在」，不看产物侧。

**做法**：`orphanDrafts(projectId?)`（`src/main/services/delivery-consistency.ts`）查 `draft_exports JOIN edit_plans WHERE status = 'superseded'`，**只保留目录仍存在**的行，`auditDeliveryJobs` 把它作为 `plan_draft_orphan` 并入同一张清单，`DeliveryAuditResult` 增加 `draftsChecked`。

三条边界：

1. **只报不删**——删目录是破坏性动作，必须由人确认（与 `§26.21` 同一原则）；
2. **目录不在就不报**——那不叫孤儿，叫已经清理过；
3. **当前版本（`locked`/`validated`）不算孤儿**——它还能用，删了就是事故。

**展示**：`delivery-audit-view.ts` 加「草稿目录属于旧版本」，排序放在最后（`4`）——它不影响交付正确性，只是磁盘卫生。

**验收**：`tests/delivery-orphan-drafts.test.ts` 4 例（报一条并指明版本与时间线数 / 目录已删不报 / 当前版本不报 / 按项目过滤）。全量 **284 文件 / 1812 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.50 成片文件不在了：`succeeded` 不等于文件还在（2026-12-05，第二百二十二轮）

**问题**：`delivery_jobs.status = 'succeeded'` 只说明**当时**渲染成功、`render_jobs.output_path` 有值。文件被清理、被挪走、换了机器之后，界面照常显示「已完成」，点开却是空的。`§26.21` 查上游素材、`§26.49` 查旧版本草稿，产物侧这条一直是空白。

**做法**：`auditDeliveryJobs` 在「已完成任务」的分支里多查一步——`render_jobs.output_path` 存在与否，缺失则报 `mp4_output_missing`（`detail` 给出绝对路径），`DeliveryAuditResult` 增加 `rendersChecked`。

三条边界：

1. **只查 `succeeded`**——`failed`/`cancelled` 本来就没有成片，查它只会制造噪音；
2. **只查被交付任务引用的 `render_jobs`**——历史上每次试渲染都会留行，把它们全报出来等于把清单灌满；
3. **只报不删、不自动重建**——文件不在可能是用户主动清理，也可能是磁盘故障，两种处置不同。

**展示**：`delivery-audit-view.ts` 加「成片文件不在了」，排序 `2`（与「已取消却有产物」同级，都在「说完成却没东西」这一层附近）。

**验收**：`tests/delivery-missing-mp4.test.ts` 3 例（缺失报一条并给路径 / 文件在不报 / 未完成不查）。全量 **285 文件 / 1815 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.51 自检结果可复制成一段文本（2026-12-05，第二百二十三轮）

**问题**：自检清单是给人看的界面元素，不是能转述的东西。验收时要说清「现在有什么不对」，只能截屏或口头描述条目——而内容其实是一段结构化事实，本该能直接贴出来。

**做法**：`buildAuditReport(audit, now)`（`src/renderer/src/lib/delivery-audit-view.ts`）输出固定格式：

```
[CEP 自检报告] 2026-12-05T10:00:00.000Z
范围：检查 3 条交付任务、2 份可交付计划
发现 2 项不一致

成片文件不在了（1 条）
  处置：任务显示已完成，但成片文件不在磁盘上…
  1) 成片文件不在了·MP4·job_12345678：成片文件不在磁盘上：/a.mp4
素材已不在磁盘上（1 条）
  处置：这份计划校验时素材还在…
  1) 素材已不在磁盘上·计划 plan_x：素材丢了
```

面板在**存在不一致时**显示「复制自检报告」按钮（`data-testid="audit-copy"`），复制成功 2 秒后复原，失败显示「复制失败」——静默成功与静默失败一样坏。

**三条取舍**：

1. **按类型分组而非按严重程度平铺**：同类问题连着读才能核对；界面上的排序（严重程度优先）适合扫，不适合读全文；
2. **组内带处置说明**：贴给别人时不必再解释「这条该做什么」；
3. **空清单只输出两行结论**：空段落看起来像没跑过。

**验收**：`tests/audit-report.test.ts` 4 例（无问题只两行 / 分组与处置与逐条 / 同类编号连续且计划级不说成 MP4 / 头部时间与范围）+ `tests/audit-copy-wiring.test.ts` 2 例（按钮仅在有问题时出现、失败要说出）。全量 **287 文件 / 1821 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.52 概览页发现不一致，能一步到自检结果（2026-12-05，第二百二十四轮）

**问题**：`ProjectDeliverySummaryCard`（概览页/任务页）会显示「失败 N 条」并给「去处理」——那是去改方案。但「数据说不通」（已完成却没产物、成片文件不在、素材丢失）不是改方案能解决的，用户得自己想到去导出页点「自检」。

**做法**：

1. `DeliveryEntry` 增加 `audit: boolean`，`exportRoute` 在需要时输出 `audit=1`，`readDeliveryEntry` 读回；
2. `ExportPage` 透传 `initialAudit` 给面板；面板用 `initialAuditRun` ref 保证**只在首次落地跑一次**（刷新不重复跑，避免每次进页面都读一遍全项目）；
3. 概览卡加「去自检」（`data-testid="project-delivery-audit"`），指向 `/project/<id>/export?audit=1`。

**边界**：`plan` 与 `audit` 可同时出现（`plan` 优先于 `variant`）；不要求自检时不带任何多余参数，URL 保持可读。

**验收**：`tests/audit-deeplink.test.ts` 5 例（导出/读回、默认不带参数、plan 与 audit 共存且 `variant` 被忽略、面板只跑一次、概览卡指向带 `audit=1`）。全量 **288 文件 / 1826 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.53 交付链路的回去入口（2026-12-05，第二百二十五轮）

**问题**：`§26.9`（批次页 → 导出页）与 `§26.52`（概览页 → 自检）都是「过去」，回来只能靠浏览器后退。后退会丢掉选中状态，也退不到「另一个页面」——用户看完自检要回任务页处理，后退给不了。

**做法**：`src/renderer/src/lib/delivery-return-link.ts`

- `returnLinks(projectId)` → 三个稳定目标：项目流程 / 任务 / 批次，路径用 `encodeURIComponent` 拼，**没有 projectId 就返回空数组**（不指向不存在的页面）；
- `returnNote(entry)` 说明「你是从哪儿过来的」：自检进来的提示「问题清单在上方，处理完回任务或批次继续」，批次页进来的提示「这一版没生成时可以在这里生成」，从计划列表进来的提示「可以直接对这一版发起交付」，平进（无参数）不打扰；
- 面板标题上方一行 `data-testid="delivery-return"`，三个按钮 `return-workflow` / `return-tasks` / `return-batches`。

**边界**：目标地址是固定的三个页面，不读 `history.back()`——后退在 SPA 里会退到上一个选中态，用户要的是「回去继续处理」。说明文字按入口类型分三档，而不是一句通用的「返回」。

**验收**：`tests/delivery-return-link.test.ts` 7 例（三目标同项目、`encodeURIComponent`、空 projectId 返回空、三种提示、面板渲染返回条）。全量 **289 文件 / 1833 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.54 同一页面两套数字的边界（2026-12-05，第二百二十六轮）

**问题**：任务页顶部三张卡（进行中 / 失败·取消 / 已完成）数的是 **渲染任务**（编码成片），紧接着的交付摘要数的是 **交付任务**（CEP → MP4 / 剪映草稿）。两者互不包含：渲染成功但草稿交付失败是常态，渲染失败时也可能根本没有交付任务。两个数字挨着放而不说明范围，用户会当成同一件事的两种说法。

**做法**：`src/renderer/src/lib/delivery-scope-note.ts`

- `deliveryScopeLabel(summary)`：0 条时写「还没有交付任务」，否则「交付任务 N 条」；
- `crossScopeNote(renderFailed, deliveryFailed)`：两类都有失败 → 「渲染失败 2 条 · 交付失败 1 条：前者是编码，后者是草稿或成片交付，互不包含」；只有一边 → 「…（上面另一项为空是正常的：两类任务互不包含）」；都没失败 → `null`（不多说一句）；
- `ProjectDeliverySummaryCard` 新增可选 `renderFailed`，渲染 `data-testid="cross-scope-note"`；`TasksPage` 把顶部的 `taskSummary.failed` 传下去。

**不做的**：不合并两个数字、不改渲染任务的定义。合并会掩盖「编码没问题但草稿交付挂了」这种最需要看清的状态；要的是让用户知道自己在看哪一层。

**验收**：`tests/delivery-scope-note.test.ts` 6 例（0 条措辞、数量与范围、两类都失败、单边解释、无失败不多说、卡片与页面接线）。全量 **290 文件 / 1839 用例 PASS**；`npx tsc -b --noEmit` 0 error；`npm run verify` 三步全绿。

### 26.55 从「有几条失败」跳到「那一条」（2026-12-05，第二百二十七轮）

**问题**：`§26.54` 让「渲染失败 2 条」不再被读成交付失败，但用户看完全还得自己在列表里找是哪两条。列表按更新时间排，失败的任务可能已在第二屏。

**做法**：`src/renderer/src/lib/render-failure-focus.ts`

- `RENDER_FAILURE_STATUSES = ["failed", "qa_failed"]`，与任务页顶部「失败 / 取消」的 `retryStatuses` 保持同一口径（顶部含 `cancelled`，这里不含——见下）；
- `firstFailedRender(tasks)` 取**最近失败**的那一条（`updated_at || created_at`，同时间戳保持原顺序，不靠 id 排序）；
- `renderFocusText(task)`：`qa_failed` → 「跳到最近一条 QA 未通过的渲染任务」，`failed` → 「跳到最近一条渲染失败的任务」；
- `TasksPage` 卡片下方一行按钮 `data-testid="focus-render-failure"`，点击 `setFilter("failed")` + `setSelectedId(focusTask.id)`——筛选与选中一起给，避免用户看到「选了但列表里没有」。

**为什么取消不算**：取消是用户的决定，不是需要修的失败；把它算进「跳到失败的那条」会让按钮把人带到一条本来就没打算跑完的任务。

**验收**：`tests/render-failure-focus.test.ts` 7 例（最近一条而非第一条、取消不算、`qa_failed` 算、无失败不出按钮、时间戳相同保持原序、文案区分、页面接线）。全量 **291 文件 / 1845 用例 PASS**；`npx tsc -b --noEmit` 0 error。

### 26.56 渲染失败的自由文本该做什么（2026-12-05，第二百二十八轮）

**查证**：渲染任务的失败信息是自由文本，不是码表——`src/main/services/render-service.ts:451,629` 一律写 `error_code: "RENDER_ERROR"`，`error_message` 是 `message.slice(0, 500)`，内容来自 `src/main/media/ffmpeg.ts` 的 `第 N 段渲染失败（…）：FFmpeg 退出码 …: <stderr 尾>` / `FFmpeg 拼接退出码 …` / `FFmpeg 字幕烧录退出码 …`，以及少数领域错误（`方案没有片段`、`没有可渲染片段`）。**没有稳定的错误分类**，与交付侧的 `DeliveryErrorCode` 不是一回事。

**做法**：`src/renderer/src/lib/render-error-advice.ts` —— 只按**我们自己发出的**消息特征匹配，七条规则：

| 特征 | 处置 |
| --- | --- |
| `第 N 段渲染失败` | 改那一段再重跑，其余段不必动 |
| `拼接退出码` | 分段文件可能缺失/损坏，整条重跑（别只重试拼接） |
| `字幕烧录退出码` | 先把字幕改成「不烧录」确认成片能出来 |
| `No space left` / `ENOSPC` | 清空间后重跑，已渲完的分段会复用 |
| `No such file` / `素材不存在` | 确认素材没被移动删除 |
| `没有可渲染片段` / `方案没有片段` | 回批次/组合编排加片段 |
| `超时` / `timed out` | 降并发再重跑 |

**关键取舍**：认不出来就**什么都不说**（`renderErrorAdvice` 返回 `null`），并在建议后标「（按错误文本推断）」——这类建议是启发式，不能冒充官方结论；猜错方向比不给建议更费时间。任务详情面板在错误原文下方渲染 `data-testid="render-error-advice"`。

**验收**：`tests/render-error-advice.test.ts` 7 例（分段/拼接/字幕/磁盘/素材/空方案、未知不给建议、标明推断、详情面板接线）。全量 **292 文件 / 1853 用例 PASS**；`npx tsc -b --noEmit` 0 error。

### 26.57 草稿是用哪些文件拼出来的（2026-12-05，第二百二十九轮）

**查证**：旧版 `draft-build` 把每个变体的素材清单写进 workflow manifest（`executors.ts:660,676`）。新版草稿侧的 facts 只有 `draftPath` / `draftName` / `durationMs` / `sequence`（段序的 assetId），另有侧车（sha、指纹、CLI 版本、时间线 id）。**没有**「这些 assetId 对应磁盘上哪个文件、哪一段源码」——剪映里发现某条轨不对时，凭 id 查不回文件名。

**做法**：`src/main/edit-plan/draft-manifest.ts`

- `draftManifest(spec)` → `segments[{index, assetId, relPath, srcInMs, srcOutMs, role}]` + `overlays[{kind: outro|template, displayName, relPath, durationMs}]` + `captions{mode, count}`；
- `relPath` 从 `spec.sources` 按 `assetId` 解析，查不到写 `null`（不编路径）；
- 端口 `JianyingPortResult.manifest` 作为可选字段返回，`finishJianying` 的 `facts` 记 `manifest: result.manifest ?? null`。

**不新增表**：清单描述的是**那一次交付**，不是计划的属性——计划改了清单就该跟着变，写进 `delivery_jobs.facts`（JSON）与其它交付事实放一起。字幕只记模式与条数，不重复存文本。

**验收**：`tests/edit-plan-draft-manifest.test.ts` 5 例（逐段带出、sources 缺失写 null、片尾/模板进清单、字幕只记模式与条数、端口与 facts 接线）。全量 **293 文件 / 1858 用例 PASS**；`npx tsc -b --noEmit` 0 error。

### 26.58 卡片上能看到那条草稿用了哪些文件（2026-12-05，第二百三十轮）

**问题**：`§26.57` 把素材清单记进 `delivery_jobs.facts.manifest`，但只有数据库和诊断包里能翻到。剪映里发现某条轨不对时，用户需要当场对上「这条草稿是用哪几个文件拼的」。

**做法**：`src/renderer/src/lib/draft-manifest-view.ts`

- `readManifest(facts)` 只读 JSON，字段缺失给占位（`（素材未登记路径）`、`（未命名）`），**不写 undefined**；没有清单返回 `null`，卡片不因此空掉；
- `manifestSummary(view)`：按**文件数**而不是段数概括——同一素材切两段时，用户关心「用了 2 个文件、3 段、1 条覆盖层」；
- `manifestLines(view)`：逐段 `#1 a.mp4 0.00→2.00s（hook）`，覆盖层单列；
- `DeliveryJobCard` 只在 `target === "jianying"` 时渲染 `<details data-testid="draft-manifest">`，默认收起。

**为什么 MP4 侧不渲染**：MP4 的 segments 就是成片本身，清单没有额外信息；剪映侧才有「草稿里的轨 ↔ 磁盘文件」这层对应。

**验收**：`tests/draft-manifest-view.test.ts` 6 例（按文件数概括、逐段区间与角色、无清单返回 null、缺失字段占位、空段说明白、卡片只对剪映侧渲染）。全量 **294 文件 / 1864 用例 PASS**；`npx tsc -b --noEmit` 0 error。

### 26.59 草稿里该有几条轨，以及一条写错的口径（2026-12-05，第二百三十一轮）

**补的**：`draftTracks(spec)`（`src/main/edit-plan/draft-manifest.ts`）按 CEP 算出**应有**轨结构：

- `main`：`startMs 0`、`durationMs` = 各段 `srcOutMs - srcInMs` 之和、`itemCount` = 段数；
- `outro`：从主轨末尾开始，`itemCount 1`；
- `template`：`startMs 0`、`durationMs` = 主轨 + 片尾；图片模板 `itemCount 1`，视频模板 `ceil(总长 / 模板时长)`（与适配器 `jianying-adapter.ts:127-140` 的铺满 + 裁尾一致）。

端口返回 `tracks`，`finishJianying` 写进 `facts.tracks`。**它是期望值，不是从草稿读回的**——交付侧只看得到时间线数量，看不到每条轨放了什么；文档里也这么写，免得被当成实测。

**顺手修的真错**：`src/shared/policy-notes.ts` 的 `video-template-loop` 原写「按「不循环」写入（只有图片模板标循环）」，与代码相反——适配器对视频模板是**重复铺满、末条裁齐**。这条文案会让用户基于错误前提拍板，改成如实描述，并把问题重述为「契约里的 `overlay.loop` 要不要如实反映实际行为」：字段现在只作登记，换人改实现时照它理解就会把铺满改成只出现一次。

**验收**：`tests/edit-plan-draft-manifest.test.ts` 8 例（原 5 + 主轨/片尾轨/图片与视频模板轨 3 例）；`tests/policy-notes.test.ts` 6 例（原 4 + 口径不得写「不循环」2 例，其中一条直接断言适配器源码里有铺满循环）。全量 **294 文件 / 1869 用例 PASS**；`npx tsc -b --noEmit` 0 error。

### 26.60 轨结构从「算出来的」变成「读回来的」（2026-12-05，第二百三十二轮）

**查证**：`capcut tracks <draft>` 直接返回 JSON（`index` / `type` / `name` / `segments` / `duration_us`），capcut-cli 自己解密 11.x 草稿——**不需要我们碰 `draft_content.json`**。本机拿真实草稿实测过：

```json
[{"index":0,"id":"…","type":"video","name":"MUXI 探针主轨","segments":2,"duration_us":4000000,…}]
```

**做法**：

- `src/main/edit-plan/draft-tracks.ts`：`parseTracksOutput(stdout)`（空输出/坏 JSON/非数组一律 `null`，不伪装成 0 条轨）、`compareTracks(expected, actual)`——只比**轨数**与**每条轨的条目数**；
- 交付端口在草稿生成后跑 `capcut tracks`，失败或解析不出就 `undefined`/`null`，经 `JianyingPortResult.actualTracks` 传给 QA；
- `buildJianyingChecks` 新增 B 类 `draft_tracks`：一致 → pass「轨 2 条，与期望一致」；不同 → warn 指出「轨数 1 ≠ 期望 2」或「第 1 条轨条目 1 ≠ 期望 2」；读不到 → warn「读不到草稿的轨信息」；没有期望轨（旧计划）→ 不出这条检查。

**为什么只比轨数与条目数**：名字由适配器按 `displayName` 生成，改名不算错；时长侧车 `sumDurationUs` 已经单独校过一次，这里再校会把同一个漂移报两遍。

**为什么判 warn 不判 fail**：轨信息是附加证据，读不到不该让一次真交付失败；但也不能判 pass——「没核到」与「核过且一致」必须分开。

**验收**：`tests/draft-tracks.test.ts` 6 例 + `tests/draft-tracks-check.test.ts` 4 例。全量 **296 文件 / 1879 用例 PASS**；`npx tsc -b --noEmit` 0 error。



## 26.61 草稿已落盘但检查没过时，把那份草稿的轨结构记进失败详情

`jianying-adapter.ts` 的失败点（lint 退出码 ≥2、读不到版本、版本不是 5.9.x、多时间线自查不过、没有 draft_content.json）都发生在**草稿目录已经写出来之后**。以前这些位置抛裸 `Error`，端口只能看到一句字符串，失败详情里没有任何指向现场的线索——而那一刻最有用的正是那份草稿的轨结构。

改法：适配器新增 `NativeDraftError extends Error`，字段 `draftPath` 与 `stage`（`lint` / `version` / `structure` / `content`），上述五处改抛它；端口 `jianying` 的 catch 认出它后先 `readActualTracks(draftPath)` 把实测轨读回来，再抛 `DeliveryError(classifyCapcutFailure(message), message, { draftPath, stage, tracks })`。`failJob` 已把 `details` 写进 `facts.errorDetails`，卡片、诊断包、复制报告因此都能看到「失败时那份草稿怎么分轨」。

两个取舍：只记**失败现场**不改判定（轨读不出来就记 `tracks: null`，错误码与可重试性一字不动）；错误码仍走 `classifyCapcutFailure`（结构自查失败归 `capcut_lint_failed`，版本不匹配归 `capcut_unsupported_library`），不因为错误类换了就多出一个码。

守卫 `tests/native-draft-error.test.ts`（3 例）钉住错误类型、`stage` 与两条错误码映射。

## 26.62 失败详情里的草稿现场回到卡片上

§26.61 把「失败时那份草稿的轨结构」记进了 `facts.errorDetails`，但界面没读它——诊断包和复制报告能看到，正在盯队列的人看不到。补一行：`src/renderer/src/lib/delivery-failure-draft.ts` 的 `failureDraft(job)` 从失败详情取 `draftPath`/`stage`/`tracks`，`failureDraftText` 拼成「失败时草稿 3 轨（停在 structure 检查）：main 2 条 · outro 1 条」，`DeliveryJobCard` 在失败清单下方渲染（`data-testid="failed-draft"`，悬停显示目录）。

三条口径：

- **读不到条目数不当 0**：`entries: null` 的轨单列「N 轨条目数未知」，空轨才是「0 条」。
- **只有路径没有轨**：说「失败时草稿保留在磁盘上（轨结构没读出来）」，不假装轨数已知。
- **非草稿失败整段不出现**：`ffmpeg_exit` 之类没有 `draftPath` 也没有轨，一行都不渲染。

脏数据一律丢掉（非数组、空 id、负数条目），不让一条坏记录把整行变成 `undefined 轨`。守卫 `tests/delivery-failure-draft.test.ts` 5 例。

## 26.63 复制的检查报告里也带上草稿现场

卡片（§26.62）与复制报告是两条出口，前者给人扫一眼，后者要贴进问题单。上一轮只补了卡片，`buildCheckReport` 里仍然只有错误码与失败项，于是「贴给别人看」的那份少了最关键的一行——失败时那份草稿怎么分轨。

改法：`delivery-report.ts` 在「错误」之后、统计之前插入一行，内容直接复用 `failureDraftText(failureDraft(job))`，前缀「失败时草稿: 」。理由与卡片同一条：这行只在 `facts.errorDetails` 真有草稿现场时出现，`ffmpeg_exit` 之类不写空行。

守卫扩到 `tests/delivery-report.test.ts` 11 例（新增「错误详情里有草稿现场时，报告写明几轨与条目分布」）。

## 26.64 把「结构不合法」翻译成「少了哪条轨」

结构自查失败时，适配器给的是「多时间线结构自查未通过：<若干条检查详情>」——对能读代码的人够用，对正要交付的人不够：他要的是「我该改哪一项」。计划要求的轨（`draftTracks(spec)`：有片尾就有 outro 轨、有模板就有 template 轨）与实测轨（`readActualTracks`）本来都在手上，差集是免费的。

改动两处：端口把 `expected: draftTracks(spec)` 一起放进失败详情；渲染层 `failureDraftGap(facts)` 给出「少了 template 轨」/「多出 audio 轨」，`failureDraftText` 把它接在行尾括号里。

口径：`expected` 为空（旧任务、非草稿失败）时返回 null，不猜；轨顺序不参与比较，只比 id 集合——顺序不对是另一类问题，混进来会让这句话变模糊。守卫 `tests/delivery-failure-draft.test.ts` 9 例。

## 26.65 结构自查失败不该给「重试」

`capcut_lint_failed` 的文案写着「重试会重新生成」，可结构自查失败（轨数/时间线与计划不符、或目录里没有 `draft_content.json`）是**确定性**的：同一份 spec、同一个 capcut-cli，再跑一次只会再失败一次。把它混在 lint 类里，等于让用户白白消耗一次重试额度，还会在重试次数用尽后得到「次数用尽」的错误结论。

改法：新增错误码 `capcut_structure_failed`（不可重试）。`classifyCapcutFailure` 在 lint 分支之前先认两条确定性的消息（`多时间线结构自查`、`没有剪映原生时间线文件`）；`delivery-copy.ts` 与 `delivery-troubleshooting.ts` 各补一条（动作都是「看差集→查绑定→导诊断包」，不写「重试」）。

这同时**推翻了 §26.61 的一处判断**：那里说「结构自查失败归 `capcut_lint_failed`（动作是看结构）」。当时只考虑了「别多出一个码」，没考虑可重试性——码是对了语义、错了动作。守卫 `tests/native-draft-error.test.ts` 的断言随之改为 `capcut_structure_failed`。


## 26.66 草稿现场那一行本来永远不会出现（自查出的缺陷）

§26.62 把「失败时草稿几轨」渲染在失败清单里，而失败清单只在 `failureLines.length > 0` 时渲染。偏偏这类失败的 checks 是空的：`failJob` 保留的是上一轮 QA 的检查，而端口在 QA 之前就抛了 `NativeDraftError`。结果这行信息**一行也不会显示**——测试没发现，是因为当时只测了纯函数，没测卡片在「端口失败、无检查项」时的渲染。

改法：把该行从失败清单里提出来，作为独立的 `data-testid="failed-draft"` 段落渲染；条件只剩「有没有草稿现场」。新增两条渲染用例：端口失败且 `checks: []` 时必须出现（并含差集「少了 outro 轨」）；`ffmpeg_exit` 这类没有草稿现场时不出现。

教训写成规矩：**信息挂在哪个区块，就要想清楚那个区块在目标场景下是否渲染**——纯函数测试覆盖不到这一点，渲染测试才覆盖得到。


## 26.67 草稿现场进诊断包正文，判据只留一份

到 §26.66 为止，「失败时草稿几轨、差哪条」只有两处读者：卡片和复制出来的检查报告，两者都跑在渲染层。诊断包（要发给别人、要留档的那份）只有事件的原始 `payload`——结论得自己从 JSON 里推。这三处如果各写一遍判据，迟早分叉（§25.142 就是这么分叉的）。

改法两步：

1. 判据搬到 `src/shared/draft-failure.ts`（`failureDraft(facts)` / `failureDraftText` / `failureDraftGap`），`src/renderer/src/lib/delivery-failure-draft.ts` 改成纯转出，调用方签名不变（`tests/delivery-failure-draft.test.ts` 9 例原样通过）。
2. 诊断包新增顶层 `failureDraft: (FailureDraftFacts & { gap }) | null`，服务端用同一份判据算好 `gap`。没有草稿现场时是 `null` 而不是空对象——「没有」与「有但为空」在报障时是两回事。

守卫：`tests/delivery-diagnostics.test.ts` 加两例（有现场时 `gap === "少了 outro 轨"`；无现场时为 `null`）。


## 26.68 诊断包第一屏：一句话说清「失败在哪、下一步做什么」

诊断包是发给别人看的：事件流说明「发生过什么」，但收到包的人第一眼要的是结论与动作。以前只有事件流 + 一堆结构字段，读包的人得自己把错误码、环境项、草稿现场、清理记录拼起来——而拼接规则只存在于界面代码里。

三步：

1. 文案表从渲染层搬到 `src/shared/delivery-copy.ts`（`DELIVERY_ERROR_COPY` / `deliveryErrorCopy` / `deliveryStageCopy` / `canRetry`），渲染层 `src/renderer/src/lib/delivery-copy.ts` 改成纯转出——界面与诊断包从此用同一份说法，`tests/delivery-copy-parity.test.ts` 原样通过。
2. 新增 `src/shared/diagnostics-summary.ts`：`diagnosticsSummary(input)` → `{ headline, next, facts }`。`headline` 是「交付失败：<文案标题>」或「交付成功」；`next` 是文案里的动作 + 环境项名（环境类失败先修环境，别反复重试）；`facts` 收草稿现场（几轨、差哪条）、「本项目最近清理过产物」、「预检结论已过期」、「预检当时就判为不可交付」。
3. 诊断包新增顶层 `summary`，服务端把 `environment` / `reclaim` / `lastPreflight` 提到局部变量后用同一份值算摘要（而不是各算一遍）。

不认识的错误码也给一句人话并把码带上（`交付以「failed」结束（some_new_code）`），`next` 留空而不是编一个动作。守卫：`tests/diagnostics-summary.test.ts` 6 例 + `tests/delivery-diagnostics.test.ts` 加了 headline/facts 断言。


## 26.69 失败草稿还在磁盘上，就带用户去现场

结构自查失败时草稿目录是**留着**的（适配器只在检查通过后才标记为原生草稿，失败时只写侧车 `status: "lint_failed"`）。以前卡片能显示「失败时草稿 3 轨…」，却没有一处能直接打开那个目录——用户得自己去 `%LOCALAPPDATA%\JianyingPro\User Data\...` 里翻。

改法：`DeliveryJobCard` 在 `job.status === "failed"` 且 `draftFacts.draftPath` 存在时渲染「打开失败草稿」（`data-testid="failed-draft-open"`），点击走已有的 `muxi:shell:showItemInFolder`。

三条边界：只在失败时出现（成功的「打开草稿」已有独立按钮，不重复）；没有路径就不出现（`ffmpeg_exit` 这类没有草稿现场）；不做任何删除/清理——那是用户自己的目录。


## 26.70 自检把「失败时留下的草稿目录」也列出来

结构自查失败时草稿目录是留着的（§26.61）。这些目录占空间，还会让剪映草稿库里多一份打不开的草稿——但自检只查过成功的 `draft_exports`（`plan_draft_orphan` 管的是「旧版本还有草稿」），失败留下的那份没有任何一处会提到。

改法：`auditDeliveryJobs` 对 `target = "jianying"` 且 `status = "failed"` 的任务读 `checks_json → facts.errorDetails.draftPath`，目录仍存在就产 `draft_failed_orphan`（detail 带路径）。渲染层补文案与排序（与 `plan_draft_orphan` 同级）。

四条边界：
1. **只报不删**——那是剪映的草稿库，删目录是用户的动作；
2. 目录已被用户删掉就不再报（自检不是记账员）；
3. 失败的 `mp4` 任务没有草稿现场，不报；
4. `checks_json` 坏掉或没有 `errorDetails` 时安静跳过，不抛（自检本身绝不能因为脏数据挂掉）。

顺带修了一个真 bug：`auditDeliveryJobs` 的 `projectId` 分支 SQL 没选 `checks_json`（另一分支选了），导致「按项目自检」时这一项永远不出现——两条分支选同一组列才对。用例正是按项目过滤写的，一跑就红。


## 26.71 残留草稿占多少空间，量出来再说要不要清

§26.70 只说「目录还在」。用户要判断的是「值不值得清」，所以体量必须量。

新增 `src/main/services/directory-size.ts`：`directorySize(dirPath, { maxFiles = 5000, maxDirs = 500 })` → `{ bytes, files, truncated }`。有上限是必须的——草稿目录里有成百上千个 json 缓存，几万文件时同步遍历会让整个自检卡住。超上限就 `truncated: true`，让文案说「至少这么多」，而不是给一个假装完整的数字。读不到大小的文件按 0 计（宁可低估，不编数字）。

`formatBytes` 放进 `src/shared/bytes.ts`：主进程的审计 detail 与渲染层的汇总都用它，同一句话不能有两个说法。

`auditDeliveryJobs` 的 detail 变成「失败时留下的草稿目录还在：<路径>（12.3 MB，37 个文件）」，并在 `DeliveryAuditResult` 上汇总 `failedDraftBytes` / `failedDraftTruncated`；`DeliveryAuditDto` 同名可选字段（旧调用方看不到即当作 0）。`auditSummary` 在有残留时给「…发现 3 项不一致（失败草稿残留 12.3 MB）」，截断时写「以上」。

边界：没有残留就不提体量（0 B 不是信息）；目录已被删掉不回退成 0 而是一条都不报（§26.70 的口径不变）；`truncated` 绝不被抹平成完整值。


## 26.72 自检的每一条都能「去看一眼」

§26.70–§26.71 让残留被看见、被量出体量，但条目只有一个路径字符串，点不动。用户要的判断（删不删）发生在文件管理器里，所以这一步必须能到达。

改法：`DeliveryInconsistency`（与 DTO）加可选 `path`，只在**确实有磁盘位置**时给出——`draft_failed_orphan` 是草稿目录、`plan_draft_orphan` 是旧版草稿目录、`mp4_output_missing` 是成片所在目录（文件已经不在了，定位目录才是可行的动作）。自检面板明细里对带 `path` 的条目渲染「在文件夹中打开」（`data-testid="audit-open-<jobId|planId>"`），走已有的 `muxi:shell:showItemInFolder`。

边界：**仍然只报不删**；行状态矛盾类（`dangling_reference`/`cancelled_with_artifact`/`succeeded_without_artifact`）没有可指的位置，不出现按钮；`path` 是可选字段，旧调用方读到 `undefined` 就当作「指不了」。


## 26.73 把「可清理的东西」整理成一份能带走的清单

§26.70–§26.72 让残留可看、可量、可打开，但清理仍然只能一条一条手动翻。用户要的是能拿去执行的清单。

新增 `src/shared/cleanup-list.ts` 的 `buildCleanupList(audit, now)`：只取**有路径**的 `draft_failed_orphan` / `plan_draft_orphan`，按类型分组、组内按路径排序，逐行给「路径（体量，文件数）」，抬头给总数与合计体量、大小未知的条数，并明确写「MUXI 不会替你删除」。没有可清条目返回 `null`——不打印一份「没什么可清」的空清单。

为了这份清单，`DeliveryInconsistency` 加可选 `bytes` / `files`（`draft_failed_orphan` 与 `plan_draft_orphan` 都填），`DeliveryAuditResult` 加 `orphanDraftBytes`（旧版草稿合计），DTO 同步。计划级残留以前只写「N 条时间线」，现在也能量出体量。

面板在有可清条目时多一个「复制清理清单」（`data-testid="audit-copy-cleanup"`），与「复制自检报告」并列；只有状态矛盾（`dangling_reference` 等）时不出现——没有可清的东西。

边界：**MUXI 仍然不执行删除**；没有路径的条目不进清单（指不到就没法让人手动处理）；体量未知时写「大小未知」而不是 0。


## 26.74 删完之后，下一步写在原地

§26.73 的清单是给人拿去执行的，但删完目录之后**自检还是旧结论**——自检只读、不会自己重跑，用户得猜「是不是要再点一下」。

两处把下一步写在原地：

1. 清单末尾加一行「删完之后回到面板点「重新自检」——自检不会自己重跑，旧结论会一直摆在那里」。
2. 面板上的按钮在**已有问题时**改叫「重新自检」（`title` 也换成「删过残留目录之后点这里刷新结论」），干净时仍是「自检」。

取舍：不改按钮的行为（都只是重跑一次自检），只改措辞——行为的语义没变，但用户第一次看到「重新自检」就知道自己处在「结论已经过期」的状态里。没有问题的面板上不出现「重新自检」，避免暗示「刚才那次不算」。


## 26.75 旧版本的成片也是残留

§26.50 只查「任务说成功但成片没了」。反过来的情况一直没人管：**计划已被新版本取代，旧版本渲染出的成片还躺在磁盘上**——界面里它没有入口（旧计划不可交付），文件却占着几百 MB。

改法：`succeeded` 任务若 `render_jobs.output_path` 存在、且所属计划 `status = 'superseded'`，产 `mp4_orphan`（detail 带版本号与体量，`path` 指向文件本身）。体量走 `fs.statSync().size`，读不到按 0 计。同时 `DeliveryAuditResult` 加 `orphanMp4Bytes` 汇总，DTO 同步。

进清理清单：`CLEANABLE_KINDS` 加 `mp4_orphan`，分组标题「被取代版本渲染出的成片（谁都点不到）」。

边界：计划仍有效时**不报**（那是正常产物，用户还要点它）；文件已不在时不报成 `mp4_orphan`（那会与 `mp4_output_missing` 重复）；只报不删。


## 26.76 删完之后，要能看见自己删对了

§26.73–§26.75 让残留可列、可量、可清，但用户删完再点「重新自检」，看到的是一个新的清单——**刚才那些到底少没少，没人告诉他**。

新增 `src/shared/audit-delta.ts`：
- `auditDelta(previous, current)` 按**路径**取差集——上次有这次没有 = `cleared`（已清掉），上次没有这次有 = `appeared`（新产生），各自累加字节。
- `auditDeltaText(delta)` 一句话：「自上次自检以来：清掉 2 个残留（释放 1.2 GB）」；同时有新出现的就并列「新出现 1 个（412.0 MB）」。

三条口径：
1. **只比有路径的残留**——状态矛盾类（`dangling_reference` 等）消失不代表被清理，混进来会把「修好了」冒充成「删掉了」；
2. 没有变化返回 `null`，不打印「没有变化」（那只是一句噪音）；
3. 新出现与清掉必须一起说：只报清掉等于把「刚又多了两个」藏起来。

面板记住上一次的审计结果（`useRef`，只在组件内，不落库），每次拿到新结果算一次差异，用 mint 色的 `InlineNote` 显示（`data-testid="audit-delta"`）。


## 26.77 自检结论必须跟着项目走

面板只有一个 `audit` 状态位，而自检是按项目跑的。切到另一个项目后旧结论**不会失效**——A 项目的残留路径、体量、清理清单会原样显示在 B 项目上。用户照着一份错的清单去删文件，是这一轮里最危险的缺口。

新增 `src/renderer/src/lib/delivery-audit-scope.ts`：
- `ScopedAudit { projectId, audit }`——结论与项目一起存；
- `auditFor(scope, projectId)` 只有同一项目才返回结论，否则 `null`；
- `auditScopeNote(scope, projectId)` 在「有上一份结论、但已换项目」时给一句「自检结论属于上一个项目，已隐藏：在新项目上重新自检」。

面板把 `const [audit, setAudit]` 换成 `scopedAudit`，用 `auditFor` 派生 `audit`（下游 `DeliveryAuditPanel` 的入参不变）。四条边界：同项目照常显示；换项目一律隐藏（不是标灰）；从未自检过两处都静默；隐藏时解释原因，避免用户以为是按钮坏了。


## 26.78 自检不会自己刷新，那就标出它有多旧

自检结果留在面板上，不会随删文件、改计划、换素材自己更新。用户看到一份清单，无法判断它是刚才跑的还是上午跑的——**旧结论看着和新结论一模一样**，这是这类「手动刷新」界面的通病。

`ScopedAudit` 增 `ranAt`（本地时钟 ISO，跑自检时写入）；新增 `auditAgeNote(scope, projectId, nowMs)`：
- 小于 1 分钟「自检于刚刚」（不写「0 分钟前」）；
- 小于 60 分钟按分钟，小于 24 小时按小时，再往上按天；
- 换项目、无结论、`ranAt` 不可解析一律 `null`（不猜）。

面板在自检明细上方以 `data-testid="audit-ran-note"` 显示。刻意**不做自动刷新**：自检会读磁盘、算目录体量，跟着时钟跑等于给主进程加一份定时 IO；让用户看见时间、自己决定要不要再点一次更诚实。


## 26.79 任务 `facts` 只留一个读取口

`delivery_jobs.facts` 是服务端按目标写的自由对象：mp4 写 `outputPath`，jianying 写 `draftPath` 与 `manifest`，失败时写 `errorDetails`。界面里原先是这样读的：

```ts
(job.facts as { outputPath?: unknown } | null)?.outputPath
(job.facts as { errorDetails?: unknown } | null | undefined)?.errorDetails
```

同一份形状在卡片、失败定位、草稿清单三处各描述一遍——**改一个字段名，五处编译期一无所知，只在运行时悄悄变成「没这个按钮」**。

新增 `src/shared/job-facts.ts`：`mp4OutputPath`、`draftDirPath`、`errorDetailsOf`、`manifestOf`。四条口径：只认非空字符串（空串会让「打开成片」按钮出现却打不开）；`facts` 非对象或为数组时按没有处理；`errorDetails` 必须是对象（字符串段号不被误读）；`manifestOf` 原样交出，解析仍归 `readManifest`。

`DeliveryJobCard.tsx`、`delivery-failure-focus.ts`、`draft-manifest-view.ts` 全部改用它，界面层不再出现 `facts as { … }`。


## 26.80 让「又一个 facts 强转」进不了代码库

§26.79 把读取口收到 `src/shared/job-facts.ts`，但收拾干净不等于不会再脏：任何人写卡片时顺手敲一句 `(job.facts as { outputPath?: unknown }).outputPath`，类型检查一样过，运行时一样只是某个按钮不见。

新增 `tests/job-facts-guard.test.ts`：
1. 扫 `src/renderer/**` 全部 `.ts/.tsx`，命中 `facts as {` 一律失败（现在 0 处）；
2. 卡片与失败定位必须从 `shared/job-facts` 取（防「删了读取口但没人用」）；
3. 自己去挖 `.outputPath/.draftPath/.errorDetails` 的文件不超过 3 个——界面可以展示这些值，但不该自己认字段名。

第 3 条刻意留了余量而不是精确等于某个数：它挡的是「数据库形状的外泄」，不是文档洁癖；真需要新增一处时应该先问是不是又该收进 `job-facts`。


## 26.81 验收补「残留」两行

`npm run acceptance` 到 §26.52 是 26 行，§26.70–§26.79 的残留能力（失败草稿目录、体量、删除后不再报）一直没有可执行证据。

新增两行：
- **自检找残留**：把一条 jianying 任务直接置为 `failed`，`checks_json` 写 `{checks, facts:{draftPath, errorDetails}}`，真实建出那个目录 → `auditDeliveryJobs` 报 `draft_failed_orphan` 且 `bytes > 0`；
- **删掉不再报**：删掉目录后再自检，同一路径不再出现在残留里。

写法上的两点：直接改库而不是跑剪映，因为本机没有 5.9.x 种子（R11），这里要验的是自检读不读得到现场；`checks_json` 的形状是 `{checks, facts}` 两段，写成裸数组会让 `facts` 读成 `undefined`（第一次就这么错的）。


## 26.82 把两条待定口径的代价算成数字

§26.2 里有两条口径在等产品拍板：批次预算算不算片尾、视频模板要不要循环。争的是形容词，决定的却是数字——所以先算出来。

新增 `src/shared/policy-bench.ts`：
- `planBench(spec)` → `{mainMs, outroMs, outroRatio, templateGapMs}`；`templateGapMs` 只在模板**短于**主轨时为正（模板更长时不循环也不缺画面，不该报缺口）。
- `policyBench(specs)` → 带片尾的方案数与片尾合计、这些方案的主轨合计（用来算占比）、模板短于主轨的方案数与缺口合计；主轨为 0 的方案不参与（它不是「小片尾」，是坏数据）。
- `policyBenchText(bench)` → 「带片尾 2/3 条，片尾合计 12.0 秒（主轨的 7%）；模板短于主轨 1 条，缺口合计 40.0 秒——循环与否就差这么多」。

自检结果新增 `policy` 字段（`auditDeliveryJobs` 直接读 `edit_plans.spec_json`），面板以 `data-testid="policy-bench"` 显示一行。三条口径：只读 `validated|locked`（与交付口径一致）；解析失败的 spec 跳过而不是当 0；没有片尾也没有模板时明说「暂时不影响结果」，不给空话。


## 26.83 「素材没登记就跳过」到底会漏掉多少

§26.3 定了口径：片尾/模板绑定的素材若没在 `assets` 登记，生成 CEP 时跳过并告警。这句告警一直是文字，没人知道它影响几条方案——于是把它数出来。

新增 `src/shared/overlay-bench.ts`：
- `overlayBindingBench(db, projectId?)`：片尾绑定数 / 模板绑定数 / 各自「素材没登记」的条数。`outro_library.asset_path IS NOT NULL`（纯文本片尾不参与，它本来就不需要素材）；模板绑定全部参与（`asset_path` 非空是表约束）。
- 登记判定与 `from-variant.ts` 的 `findOverlayAsset` 同口径：与某条 `assets.source_path` 逐字相等。审计不做正反斜杠互换的猜测——猜错了会把「会跳过」说成「不会跳过」，比不说更糟。
- `overlayBindingText(bench)`：「片尾/模板绑定 5 条，其中 2 条的素材没登记进项目，生成 CEP 时会被跳过并告警」；全登记时明说「不会跳过」（否则用户读不出沉默的含义）。

自检结果新增 `overlays` 字段，面板 `data-testid="overlay-bench"` 显示。至此 §26.2 四条待定事项里，三条都有了数字：片尾占比、模板缺口、未登记素材的绑定数。


## 26.84 被跳过的绑定要指名道姓

§26.83 说了「其中 2 条会被跳过」，但用户拿这条信息做不了事：他得知道是**哪两个**片尾/模板，才能去登记素材。

新增 `unregisteredOverlays(db, projectId?, limit = 20)`：返回 `{kind: "outro" | "template", name, path}`，按 kind 分组、组内按名称排序，最多 20 条。自检结果带 `overlayIssues`，面板以 `data-testid="overlay-issues"` 逐条列出「片尾「片尾A」的素材没登记：D:\x\lost.mp4」。

三条口径：**上限 20**（这是行动指引，不是导出工具；上百条时先解决「为什么这么多没登记」）；只列没登记的，已登记的不占位；名称取自库表（`outro_library.name` / `presentation_templates.name`），不用路径冒充身份。


## 26.85 合并草稿的时间线代价

`draftFootprint` 只说磁盘（§26.11），可「一草稿多时间线」真正的代价是人：每条时间线是一条独立成片，剪的时候要在它们之间切。光有 MB 数，A/B/C 还选不下来。

新增 `src/shared/draft-timelines.ts`：`mergedTimelines(plans)` 由各方案的成片时长（`planBench(spec).mainMs + outroMs`）算出 `{timelines, totalMs, longestMs, shortestMs}`；`timelineCostText` 一话说清——「合并后 1 条草稿会有 3 条时间线，合计 95 秒（30 秒–35 秒）——剪的时候要在它们之间切换」。`batchDraftFootprint` 的返回值加 `timelines`，面板在足迹旁以 `data-testid="draft-timelines"` 显示。

三条口径：**只有一条方案时明说「没有区别」**（否则用户以为合并是免费升级）；**spec 解析不出来的方案不计入**（少算一条时间线，好过编一个时长）；合计为 0 时不写跨度（`0 秒–0 秒` 是无意义精确）。


## 26.86 未通过的检查要能就地读

`planCheckNote` 从 §26.18 起只给「2 条未通过」，详情塞在 `title` 里——鼠标不悬停就看不见。可用户判断「这一版能不能交」靠的正是那两句话，悬停不是阅读方式（触屏上更没有悬停）。

`planCheckIssues(checks)` 把它们摊开：只取 `fail` 与 `warn`、丢掉空消息、失败在前、同类按 `id` 排序（刷新后顺序不跳）。面板把行内提示改成按钮，点开在下方逐条列出（`data-testid="plan-check-detail-<planId>-<checkId>"`），一次只展开一行。

三条取舍：**一次只展开一行**（整屏红字比折叠更难看）；**`pass` 不进列表**（要读的是问题，不是成绩单）；**空消息不占位**（`·` 后面什么都没有等于噪音）。


## 26.87 静音段：MP4 会做，草稿做不到，就得说出来

`audioMode` 从 v30 起就在契约里（`schemas.ts:65`，`source | mute`），MP4 端口也确实按它渲染（`delivery-ports.ts:143`，`hasAudio: source.hasAudio && segment.audioMode === "source"`）。但剪映适配器的 `NativeTimelineSegment`（`jianying-adapter.ts:35`）只有 `sourcePath` / `startMs` / `endMs` / `durationMs` / `captions`——**没有音量或静音字段**。

于是同一个方案走到两条交付上会得到不同结果：MP4 静音了，草稿里那段还在响。这属于「两条交付不一致」，而且用户不会自己发现——他信任的是草稿。

`buildJianyingChecks` 新增 `draft_audio_mute`（A 类 warn）：「方案里有 2 段标成静音：MP4 已按要求静音，剪映草稿没有逐段静音字段，导入后需手动处理」，evidence 给段数。**只在 `muteSegments > 0` 时出现**：没有静音段就不该多一条检查。

不选「把静音段拆成独立音频轨」：那要改适配器与 capcut-cli 的入参契约，而且在真机验证不了（本机草稿库是 11.8.x，写 5.9 草稿被守卫拦下，§26.36 R11）。先如实说明差异，比悄悄做一半好。


## 26.88 「旧版本会被取代」发生在保存时，不是交付时

§26.27 的条带文案写的是「已保存 v3：用这一版交付，旧版本会在交付时被标记为已取代」。读代码后发现是错的：`reviseEditPlan` → `createEditPlan` 在**插入新版本的同一条事务里**就把旧行改成 `superseded`（`edit-plan-service.ts:311`，`WHERE status IN ('draft','validated','rejected','locked')`）。交付动作不参与。

这处错话的代价是具体的：用户以为「先交付旧版本也来得及」，而实际上那条计划从保存那一刻起就再也交不出去（`startDelivery` 只收 `validated|locked`，§26.12）——他会对着一个必然失败的按钮点两次才反应过来。

文案改为「已保存 v3：用这一版交付。旧版本在保存时就已标为已取代，交付它会被服务端拒绝。」，并补一条回归用例（`tests/edit-plan-superseded-guards.test.ts`）钉住代码事实：改版一成功、**未做任何交付**，旧版本状态已是 `superseded`。


## 26.89 「上次预检还能不能用」只能有一个答案

同一个问题在两个地方各有一份答案：渲染层 `PREFLIGHT_STALE_MINUTES = 10`（超过就不许从行内直接交付，§26.155），主进程健康快照 `DEFAULT_STALE_MINUTES = 30`（超过才算 `stale`）。于是 20 分钟前查过的机器会同时显示「环境可用」和「先做一次预检再交付」——用户只能认为其中一个是错的。

新增 `src/shared/preflight-window.ts` 的 `PREFLIGHT_STALE_MINUTES = 10`：`preflight-view.ts` 转出它（保持 `export const` 的字面形态，`tests/spec-drift.test.ts` 依赖这行存在），`delivery-health.ts` 的 `DEFAULT_STALE_MINUTES` 直接取它。`tests/preflight-window-consistency.test.ts` 断言三处相等。

取 10 分钟而不是 30：紧的那个已经决定了用户能不能从行内开始交付，松的那个只决定界面标不标「过期」。**一个约束应当只有一个数**——两处不一致时，用户看到的是「系统自相矛盾」，比多一次预检贵得多。


## 26.90 取代关系只剩一半，要报出来

`superseded` 有两个来源：写入时落库的状态（`reviseEditPlan` 里那条 `UPDATE … SET status='superseded'`）与读取时的派生判断（`supersededIds()` → `isHead`）。正常流程里两半由同一条事务写入，所以永远一致；一旦只剩一半，界面会出现「已取代」但 `isHead` 为真的自相矛盾。

自检新增 `plan_superseded_broken`，两种破法都报：

- **有后继却没标取代**：交付入口（只收 `validated|locked`）会把它当成可用版本，用户可能交付一份早已过期的内容；
- **标了取代却找不到后继**：版本链断了，谁也说不清是被哪一版取代的。

补一条用例：正常改版之后不报；把后继行删掉（`PRAGMA foreign_keys = OFF` 才造得出来）立刻报出「找不到取代它的新版本」。面板文案明确「别手动改状态，从方案重新生成一版即可重建链条」——自检只报不修，这条原则从 §25.x 起没变过。

顺带如实记录一处**既有用例的期望需要收窄**：`tests/delivery-audit-plan-sources.test.ts` 里人造的 `superseded` 计划本就没有后继，它现在会以「取代关系断裂」被报出——那条用例只该断言「素材缺失不报」，于是把断言收窄到 `plan_source_missing`。


## 26.91 「多少字节」只有一种写法

同一块面板上，「磁盘占用」用 `delivery-budget.formatDiskBytes`（GB 一位小数）、「检查报告里的体量」用 `shared/bytes.formatBytes`（一位）、而通用组件 `ui.formatBytes` 自己又写了一份（GB **两位**小数）。同一个 2.83 GB 的草稿目录，在页面两处会显示成 `2.8 GB` 与 `2.83 GB`。

现在 `ui.formatBytes` 与 `formatDiskBytes` 都只做一件事：非空/非负判断后转给 `shared/bytes`。`null` 仍单独处理——那是「不知道」，不是 0 字节。

连带影响（已一并更新断言）：`formatDiskBytes(5 MB)` 过去是 `5 MB`、`2048` 是 `2 KB`，统一后是 `5.0 MB` / `2.0 KB`；`reclaim-confirm` 与 `delivery-reclaim-hint` 里的「清理 2 项（1 KB）」变成「（1.0 KB）」，`ops@muxi-box` 因位数变化被截成 `ops@muxi-…`——截断本身是对的（它按宽度截），只是宽度变了。

`tests/bytes-format-consistency.test.ts` 用同一组样本断言三处输出逐字相等，并单独钉住 `null → "—"`。


## 26.92 片尾/模板素材也要在 L3 被检查

片尾与模板是独立轨，它们的素材**不在** `spec.sources` 里。而 L3 的循环只走 `sources`——于是「片尾文件被人挪走」这件事在 L3 全绿，一直到交付那一刻才失败，而且失败发生在草稿已经写出去之后（草稿里留下一条指不到文件的轨，见 §26.61 的失败现场）。

现在 L3 在 sources 循环之后补一段：`spec.outro` 与 `spec.template` 里带 `relPath` 且不在 `sources` 内的（library 形态没有路径，跳过）：

- 文件不在 → `overlay_material` **fail**（消息写明「片尾素材不存在：outro.mp4」），计划退回 `draft`；
- 文件在且 `assetSha256` 有值 → `overlay_hash` **fail/pass**，证据给 `{expected, actual}`；
- 只补存在性与哈希，**不重复查时长与分辨率**——片尾是独立轨，主轨那套恒定帧率假设不适用。

`tests/edit-plan-overlay-material.test.ts` 4 例（在、不在、内容变了、library 形态不出检查）。第一条用例的断言把 `status` 放宽成 `not.toBe("validated")`：夹具本身还有 L2 问题，`rejected` 优先于 `draft`，这里只关心 L3 有没有拦住它。


## 26.93 拷贝估算把片尾/模板算进去

`budget_media_copy` 的循环只走 `spec.sources`，而片尾与模板的素材不在 `sources` 里（它们是独立轨）。这些文件同样要进草稿目录，体量一样要拷贝——估算偏小。

这不是好看不好看的问题：预检里「磁盘还够不够」（`disk_space`）用的正是这个数，一条 300MB 的片尾漏算，就是一次渲染跑到一半才因空间不足失败。

现在 L4 在 sources 之后补一段：`spec.outro` / `spec.template` 带 `relPath` 且不在 `sources` 内、且解析得到的，体量累加进 `estimatedCopyBytes`；解析不到的不编造（L3 的 `overlay_material` 已经会拦），路径与主轨相同时不重复计。

`tests/edit-plan-overlay-copy-budget.test.ts` 4 例：无片尾只数主轨、带片尾多算 40MB、路径重合不重复计、解析不到不编造。


## 26.94 MP4 不含模板轨，要说出来

MP4 端口只拼「主轨 + 视频片尾」：模板是常驻叠加轨，`ffmpeg` 的 concat 拼不进去。用户拿到 MP4 打开一看没有模板，要么以为模板没生效（去翻绑定），要么以为这就是最终成片（拿去发布）。

现在 `Mp4Facts` 多一个 `templateInPlan`，`finishMp4` 传 `plan.spec.template !== null`；为真时出 A 类 `mp4_template_absent` **warn**：「方案带模板轨，MP4 不含模板：模板只在剪映草稿里生效」。

三条口径：方案没有模板时不出这条（常亮警告等于没警告）；它是 warn 不是 fail（成片本身可用）；不改变其它检查的结论。

`tests/delivery-mp4-template-note.test.ts` 3 例，第三条用「去掉本条后两份结论逐项相等」来钉「它不连带别的东西」。顺带记下 `RationalFps` 的字段是 `{fpsNum, fpsDen}`（`src/main/edit-plan/time.ts:11`），不是 `{num, den}`。


## 26.95 预检的「素材可读」也要看片尾/模板

`preflightDelivery` 的 `sources_present` 只走 `plan.spec.sources`——片尾与模板是独立轨，素材不在里面。于是片尾文件丢了，预检照样全绿，用户点下交付，`from-variant` 在写草稿之前才抛 `source_missing`（或更糟：草稿里留下一条指不到文件的轨，到剪映里才发现）。

现在 `sourcesPresent` 先拼出「主轨 + 片尾 + 模板」的去重路径表（路径与主轨重合的不重复计），再逐个 `accessSync`；通过时文案写「N 个素材（含片尾/模板）全部可读」，失败时点名缺的那个路径。

`tests/delivery-preflight-overlays.test.ts` 3 例（都在、片尾缺、路径重合不重复计），直接测导出的 `sourcesPresent(plan, root)`——整条 `preflightDelivery` 要连着数据库与草稿库探针，为这一条判断搭那套脚手架不划算。


## 26.96 自检也要查片尾/模板文件

同一个盲区（片尾/模板的素材不在 `spec.sources` 里）在「自检」里也存在：`readSourcePaths` 只读 `sources`，于是片尾文件丢了，自检说「素材都在」，交付却在写草稿前失败。

现在它把 `sources` + `spec.outro.relPath` + `spec.template.relPath` 一起收进来并去重；规格解析失败仍按「全部缺失」处理（那比「素材丢了」更该说）。

`tests/delivery-audit-overlay-sources.test.ts` 2 例（片尾缺 → 报 `plan_source_missing` 且点名 `outro.mp4`；片尾在 → 不报）。

至此「片尾/模板」这条独立轨在三处都补上了：校验（§26.92）、拷贝估算（§26.93）、预检（§26.95）、自检（§26.96）——同一件事在四个地方各说一次，是因为它们各自是不同时刻的唯一防线。


## 26.97 创建期的提示要留下来

`createEditPlanFromVariant` 返回 `warnings`（片尾是纯文本、素材未登记、不在项目目录内、视频没有探测时长……），界面上把**第一条**拼进一次性提示条。对话框一关，这条信息就没了：此后用户只看到「这条计划没有片尾轨」，没有任何地方解释为什么。

现在 `CreateEditPlanInput` 多一个 `notes?: string[]`，落库时每条转成 `plan_note` 检查（L2 / warn / severity warning）；`createEditPlanFromVariant` 把 `derived.warnings` 传进去。返回值照旧返回 `warnings`（对话框那一刻要立刻说），但库里也留一份，计划行、检查报告、诊断包都能读到。

三条口径：`notes` 不影响 `status`（它是提示不是否决）；空数组不出检查项（常亮提示等于没提示）；`plan_note` 只有一个 id、多条时各占一行（按消息区分，不编号——编号会在重新校验后错位）。

`tests/edit-plan-overlay-note.test.ts` 3 例（落库后读回还在、不影响状态、没有 notes 就不出现）。


## 26.98 改版要把创建期的提示带着走

`reviseEditPlan` 只换段清单，`sources`/`outro`/`template`/`delivery` 全部沿用基线；但基线里那些 `plan_note`（「片尾素材未登记，暂未写入 CEP」）不会被带到新版本。结果：v1 看得见「为什么没有片尾」，v2 反而看不见——而 v2 沿用的正是同一个没有片尾的 spec。

现在改版把 `base.checks` 里 `id === "plan_note"` 的消息原文带进新版本的 `notes`。三条口径：只带 `plan_note`（其它检查由新版本自己重算，带过来会和当前事实打架）；原文不改字（它是历史说明，不是当下判断）；v1 没有就不凭空造。

`tests/edit-plan-note-carried.test.ts` 2 例。


## 26.99 草稿足迹要算上片尾与模板

`batchDraftFootprint` 的素材字节只从 `spec.sources` 取，而片尾/模板是独立轨、素材不在 `sources` 里——但它们在交付时**一样被复制进草稿目录**。于是「合并成一条草稿能省多少」这个数字一直偏小，而它正是 §26.5 (A)/(B)/(C) 三个方案的判据。

现在 `readAssetIds` 除了 `sources[].assetId` 还收 `outro.assetId` 与 `template.assetId`（`null` 与缺字段都跳过），并按 id 去重——同一素材既作主轨又作片尾时只算一次、也在 `union` 里只占一份。

`tests/draft-footprint-overlays.test.ts` 2 例：片尾+模板的体量进 `currentMediaBytes`；同一素材只算一次。断言直接比 `model.currentMediaBytes`/`mergedMediaBytes`——`FootprintModel.plans` 是**条数**不是数组，第一版写成 `model.plans[0]` 被 tsc 拦下（`TS7053`）。


## 26.100 重新校验不该抹掉创建期的提示

`validateEditPlan` 把 `validation_json` 整份替换成新一轮 `checks`——于是「片尾素材未登记，暂未写入 CEP」这类 `plan_note` 在用户点一次「重新校验」之后就消失了，而它说的仍是同一个 spec 的同一个事实。用户看到的效果是：计划本来解释得清，校验一次就变得「什么都没说」。

现在重新校验把旧 `validation_json` 里的 `plan_note` 原样留在末尾（其余检查全部用新结果，旧的「通过/失败」不保留——那是当次判断）。`notes` 不参与 `status` 计算。

`tests/edit-plan-note-survives-revalidate.test.ts` 2 例：带 note 的重校验后还在（返回值与库里都还在）、没有 note 不会凭空多一条。第一版写了个 `carried.some(...) ? result.status : result.status` 的恒等表达式，删掉了——提示本来就不该影响状态。


## 26.101 超窗口要说清「差多少」

`batch_duration_window` 的失败文案只说「超出批次窗口 [20000, 40000]ms」，用户得自己做减法才知道该剪 5.5 秒还是 55 秒。而这件事正是用户此刻唯一要决定的事（剪片段，或调高批次上限）。

失败文案现在分两种：低于下限说「比窗口下限少 8.0 秒」，高于上限说「超出窗口上限 5.5 秒」；`evidence` 同时给 `shortfallMs` / `excessMs`（另一端恒为 0），界面或诊断包不必再解析中文。

`tests/edit-plan-window-delta.test.ts` 2 例。


## 26.102 崩溃恢复要记下「崩在哪一步」

`recoverInterruptedDeliveries` 把 `running`/`verifying` 的任务重排回 `queued`，事件里只写 `{ from: row.status }`。于是恢复后界面上只剩「已重新排队」，而崩溃那一刻卡在哪一步、到几成——最能解释「为什么这次又慢又热」的事实——随进程一起消失了。

恢复事件现在带 `{ from, stage, percent }`：`stage`/`percent` 取自该任务最后一条 `progress` 事件；没有进度事件时两者都是 `null`，不编造 `"rendering"` 或 `0`。

`tests/delivery-recovery-progress.test.ts` 2 例（有进度 → `rendering/87`；没有 → 双 `null`）。


## 26.103 时间线上把「崩在哪」读成人话

§26.102 让恢复事件带上了 `stage`/`percent`，但时间线的 `describeDiagnosticEvent` 对 `recovered_interrupted` 只输出「启动时恢复中断任务」——数据有了，话没说。

现在有 `stage` 时输出「启动时恢复中断任务（崩在 rendering 87%）」；`stage` 为 `null` 时保持原句，不编「渲染到 0%」——没测到和测到 0 是两件事。

`tests/delivery-timeline.test.ts` 追加 2 例。


## 26.104 检查摘要的计数要真的露出来

`planCheckSummary`（「检查 通过 12 · 提示 2」）早就写好、也有单测，面板却从没调用过——行内按钮只说「1 条提示」，用户看不到「这条计划大体上是干净的」这个比例。

现在按钮的 `title` 是 `<摘要>｜展开明细`：悬停即得 `检查 通过 12 · 提示 1｜展开明细`。没有失败或提示时按钮不出现，摘要自然也不出现（没有可展开的东西）。

`tests/plan-check-summary-used.test.ts` 1 例：断言面板确实引入 `planCheckSummary` 且把它拼进 `title`——这类「写了没接」的回归，光靠单测发现不了。


## 26.105 渲染层纯函数库没有孤儿导出

`src/renderer/src/lib` 是纯函数层，导出就是承诺。扫一遍发现六处「导出但没人用」：

- `captionKey`（`caption-diff.ts`）——真正的死代码，连自己文件里都没用，删掉；
- `TIGHT_RATIO`、`quietDuration`、`isKnownHelpRoute`、`DEFAULT_IPC_SLOW_MS`、`RENDER_FAILURE_STATUSES`——只在自家文件内部使用，去掉 `export`。导出以后编译器就再也不帮你发现它变成孤儿了。

守卫 `tests/renderer-lib-exports-used.test.ts`：扫每个 `export function` / `export const`，在同文件以外的 `src/` 与 `tests/` 里找一次引用；找不到就报 `文件: 名字`。注入 `ZzOrphanProbe` 反证会红，撤回后转绿——**先确认守卫真的会红**，再让它转绿。

同类问题上一轮已经出现过一次（`planCheckSummary` 写了没接，§26.104）：那一次是人肉眼发现的，这一条让它以后能被机器发现。


## 26.106 主进程/shared 的孤儿导出先冻结，再只许减

渲染层那条守卫（§26.105）能直接清零，主进程做不到：那里有 19 个「导出但没人调」的函数，混着历史包袱与「先留个 API」的意图，一次清完风险不对等。

所以这一层用**基线棘轮**：`tests/main-exports-used.test.ts` 记录当前 19 条孤儿，断言集合与基线**完全相等**。新增孤儿立刻红；修掉一条就该把基线也减一条——基线不跟着减，说明有人在绕过它，而不是「历史遗留」。

顺手修掉的三条（同一文件、零风险）：`settings-service` 的 读/写设置的内部函数 只被同文件的 `readJsonSetting`/`writeJsonSetting` 调用，去掉 `export`；一个没有任何调用方的删除设置函数（键名集中登记，删键从未被需要）随之删除。

两个实现细节值得记下：① 守卫必须**排除自己这个测试文件**——基线表里写着全部孤儿名字，否则它们会被「自己引用」成已使用（第一次就是这么假绿的）；② 注入一个临时探针函数反证会红，撤回后转绿。


## 26.107 孤儿基线归零：19 条逐个定性

上一轮把 19 条孤儿导出冻结成基线，这一轮把基线清空——做法不是「都删掉」，而是逐个分清性质：

**删掉 6 条**（没有任何调用方，也没有文档引用）：一个「按内容算哈希」的工具、一个「按方案列出素材」的查询、一个「总时长」的别名、一个「手工切候选」的写入口、一个「探测路径」的说明函数、一个「按项目列证据」的查询。其中手工切候选那条最值得说：它实现的是「手工切一个候选」，`candidates` 表也留着 `source='manual'`，但**界面上从来没有这个入口**——一条完整的写入路径没有人能触发。删掉这条路径并不等于放弃这个功能，而是把它从「看起来有」变成「明确没有」；真要做手工候选，应当连 IPC 与界面一起做（§26.2 的待办里记这个）。

**去掉 `export` 的 13 条**（只在自家文件内部用）：`isSafeRelativePath`、`getLatestQaReport`、`getProjectAiSpend`、`indexSeries`、`reclaimToken`、`aggregateDeliveryStatus`、`retryBackoffMs`、`getRoleConfig`、`thumbnailDirectory`、`loadVariantComposition`、`ffmpegState`、`isRegistered`、`frameUs`。导出是承诺：这些函数没有第二个调用方，多一个导出只会在重构时误导人「它在别处用过」。

`tests/main-exports-used.test.ts` 的基线随之变成空数组——**这条用例现在等于「主进程与 shared 没有孤儿导出」硬约束**，新增一条立刻红。

删函数时踩到的两处：① 那个被删函数的参数列表跨了多行，按「函数名起、数花括号止」切会留下半个签名（`TS1128`），必须重看上下文补齐边界；② 删掉一个函数后它的 import 可能变成孤儿（`node:os`、`getAssetById`），`tsc` 不会报未使用 import，要靠 `npm run build` 与人工确认。


## 26.108 自检范围要说全：查过什么、没查什么

`auditSummary` 一直只写「N 条交付任务、M 份可交付计划」。但 `auditDeliveryJobs` 早就多查了两类东西——`draftsChecked`（草稿导出目录还在不在）与 `rendersChecked`（成功任务的成片文件还在不在）。数字取到了，摘要没写，于是用户看到的范围比实际小：**说少了会让人以为没查，等于白查**。

现在摘要按实际范围拼：任务数、可交付计划数、草稿导出数、成片数，为 0 的项不写（不查的东西不该出现在「检查了」这句话里）。

顺手删掉一处不可达代码：`auditSummary` 末尾有一行重复的 `return`，从它上面那行带 `size` 的 `return` 之后永远走不到——复制粘贴时留下的。不可达代码不会报错，只会让后来读的人以为还有一条分支。

`tests/delivery-audit-panel.test.ts` 加 2 例（四项齐全时的完整句子、三项为 0 时只写任务数）。


## 26.109 残留体量要把三类都算进来

自检给出三种「占地方的残留」：失败草稿（`draft_failed_orphan`）、旧版本草稿（`plan_draft_orphan`）、旧版本成片（`plan_mp4_orphan`）。DTO 里三个字节数一直都在（`failedDraftBytes` / `orphanDraftBytes` / `orphanMp4Bytes`），但摘要只报了第一个。

用户看摘要问的是「值不值得清」。旧版本成片往往比失败草稿大一个量级——**恰好被漏掉的那类最可能是决定性的**。现在摘要给合计与明细：

- 只一类有残留：`（残留 2.0 KB）`——不写「残留 2.0 KB：失败草稿 2.0 KB」这种自我重复；
- 多类：`（残留合计 14.0 KB：失败草稿 2.0 KB · 旧版本草稿 8.0 KB · 旧版本成片 4.0 KB）`；
- 一类都没有：不出现括号（`残留` 这个词都不出现，避免「（残留 0 B）」）；
- 失败草稿被上限截断时保留「以上」，因为它只是下界。

实现放在 `residueNote`（内部函数，不导出——导出会立刻被 `tests/renderer-lib-exports-used.test.ts` 判成孤儿）。`tests/delivery-audit-panel.test.ts` 加 3 例。


## 26.110 验收补「片尾素材在交付前被挪走」

§26.92 让 L3 检查片尾/模板素材，但验收脚本里没有这一条 ——— 一条守卫没有验收行，等于只在单测里成立。现在第三段验收走完整链路：

1. 一段主轨素材 + 一段视频片尾（都真编码、真哈希），片尾绑定进方案；
2. `createEditPlanFromVariant` 产出带 `outro` 的 CEP（`outro=片尾：订阅`）；
3. **把片尾文件删掉**；
4. `validateEditPlan` → `overlay_material: fail`「片尾素材不存在：media/outro.mp4」→ 状态退回 `draft`；
5. `startDelivery` → 抛「CEP 状态 draft 不允许交付（需 validated 或 locked）」——**任务进不了队列**。

这四行一起才说明「盲区被堵上」：校验能发现、状态会退回、排队被拒绝、错误话能看懂。验收 29 → **33 行**，`npm run acceptance` 写 `evidence/acceptance-table.md` 33/33 PASS。


## 26.111 自检报告写清残留口径

自检摘要早就算出了三类残留（失败草稿 / 旧版本草稿 / 旧版本成片，§26.108–§26.109），但**可复制报告**里只有一行摘要，而且「零不一致」时直接返回——恰好这时最可能躺着几百 MB 旧成片。

改法（`src/renderer/src/lib/delivery-audit-view.ts`）：

1. 新增内部 `residueLines(audit)`：逐类给明细（`失败草稿 2.0 KB · 旧版本成片 300.0 MB`，截断的带「以上」）；
2. 每个类给处置：草稿类「可用清理清单删」，成片「不在清理清单里，需要自己删」——清理清单本身只扫草稿目录；
3. `buildAuditReport` 在「范围」之后、空清单早返回之前插入这两行，所以**零问题也报残留**。

为什么值得单独一轮：用户读完摘要会去点「清理清单」，然后发现磁盘没变小——那时他不会再回来读一遍报告。报告必须在动手之前说明「哪一类它管不到」。

`tests/delivery-audit-panel.test.ts` +3 例（零问题但有成片、两类并存、无残留不提）。


## 26.112 清理按钮写明它管不到成片

服务端 `findReclaimable` 只扫草稿库目录（`src/main/services/delivery-reclaim.ts:121-131`，`draftsRoot` 下逐个目录判断是否被 `draft_exports` 引用），成片文件根本不在扫描范围里。但按钮文案与悬停清单只写「这些路径没有任何任务或产物引用」——用户读完会以为「清一下就能腾出那 300 MB」，点完发现磁盘没变，也不会再回来读一遍。

改法（`src/renderer/src/lib/reclaim-confirm.ts`）：内部常量 `SCOPE_NOTE = "清理只覆盖草稿库目录；成片文件（含旧版本成片）不在范围内。"`，拼进两段式按钮的 `detail`（确认那一步也带），没有可清理项时不显示。

选择把这个口径写在悬停清单里而不是按钮文案：按钮只有一行字，塞进「不覆盖成片」会盖掉真正要看的「几项、多少字节」；悬停清单本来就是这个动作的唯一详情页。

`tests/reclaim-confirm.test.ts` +3 例（第一段带范围说明、确认态仍带、无可清理项不显示）。


## 26.113 报告先说「哪些能一键清」

「清理清单」（§26.73）只列**有路径可指**的残留（`draft_failed_orphan` / `plan_draft_orphan` / `mp4_orphan`），而自检报告按类型平铺所有不一致。两者数的是不同的东西，用户读报告时无法判断「点一下清理能不能解决大半」。

改法：

1. `src/shared/cleanup-list.ts` 导出 `cleanableIssues(audit)`（原来这段筛选是 `buildCleanupList` 内部私有逻辑），清单与报告从此共用一个口径；
2. `buildAuditReport` 在「范围/残留」之后插入一行：
   - 有可清理项 → `可清理：2 项（草稿目录 1 项、旧成片 1 项）——「清理清单」会把它们的路径列全。`，若还有不可清的，再补 `其余 1 项需要逐条处理。`；
   - 一条都清不了 → `可清理：没有——以下各项都需要逐条处理。`

不做的事：不在这里给「预计能腾 N MB」——体量已经写在残留行里，重复一次会让两个数字在日志里各说各话的可能变大。

`tests/delivery-audit-panel.test.ts` +3 例（分类计数、全可清时不写「其余」、全不可清时直接说「没有」）。


## 26.114 交付史的条数上限要说出来

面板读交付史时传 `limit: 20`（`DualDeliveryPanel.tsx` 的 `chainHistory({ editPlanId, limit: 20 })`），服务端就按 20 条截断；标题却写「交付史 20 条（v1–v5）」。**读回正好 20 条时，可能还有更早的记录没读**，标题会被读成「一共 20 条」。同理，展开后只显示 10 条（`chainLines(history, 10)`）也不说还有几条。

改法（`src/renderer/src/lib/delivery-chain-view.ts`）：

- `chainSummary(history, limit?)`：`entries.length >= limit` 时在标题里加「（只读最近 20 条）」——只有「正好读满」才可能被截断，所以这是唯一需要提示的情形；
- `chainLines(history, limit)`：截断时末行 `…还有 N 条未显示`（它是说明，不是一条交付记录）；
- 面板传 `chainSummary(chainHistory, 20)`。

同文件既有断言随之更新（`limit 只截显示` 那条原来断言长度 2，现在应为 2 条记录 + 1 行说明）。

`tests/delivery-chain-view.test.ts` +4 例。


## 26.115 队列读满时说清「还有更早的没读」

面板拉队列是 `window.muxi.delivery.list({ projectId, limit: 40 })`，表头写「项目交付队列」+ 各状态计数。**条数正好 40 时，可能还有更早的记录没读到**，计数会被读成「总计」。交付史刚补过同类提示（§26.114），队列这一处同样是「查到的数」与「一共的数」混在一起。

改法：

- `DeliveryQueue` 新增可选 `readLimit?: number`：`jobs.length >= readLimit` 时，在「项目交付队列」后补一句 `只读最近 40 条，更早的没读`（`data-testid="queue-truncated"`，`title` 说明更早记录不在这里）；
- 面板把 `40` 提成常量 `JOB_PAGE_LIMIT`，同时用于 `delivery.list` 与 `readLimit` 传参——两处必须同源，否则表头说的是 40、实际读的是别的数。

不传 `readLimit` 就不提示：调用方没声明限制，界面不该凭空说「可能有更多」。

`tests/delivery-queue.render.test.ts` +3 例（读满提示、未满不提示、不传不提示）。


## 26.116 统计是「全量」，队列是「最近一批」

面板标题栏的统计 chip（`交付 12 次 · 成功 9 · …`）来自 `muxi:delivery:stats`，服务端按**全部交付记录**聚合；而队列列表只读 `JOB_PAGE_LIMIT`（40）条（§26.115 刚在队列头写了这件事）。两个数字天然对不上，界面却只解释了「取消不计入分母」——用户很容易把差异当成统计错。

改法（`src/renderer/src/lib/delivery-stats-view.ts`）：新增 `statsScopeNote()` 返回「按全部交付记录统计，不受队列读取条数影响」，拼进统计 chip 外层 `title`（与「取消不计入分母」「判定少于 3 次时不给成功率」并列）。

`tests/delivery-stats-view.test.ts` +1 例。


## 26.117 静音段在草稿里也要真的静音

`audioMode: "mute"` 一直只对 MP4 生效：`delivery-ports.ts:143` 的 `hasAudio: source.hasAudio && segment.audioMode === "source"`。剪映侧 `delivery-jianying-input.ts` 从头到尾没碰过音频（`grep audio delivery-jianying-input.ts` 为空），草稿里每段都按素材原声播放——**同一份 CEP，MP4 是静音的，剪映草稿会出声**，这正是双交付最容易翻车的地方：用户在剪映里微调后导出，成片和预览不一致。

capcut-cli 的 compile spec 支持逐条 `volume`（`node_modules/capcut-cli/dist/compile.js:985-986`，`item.volume !== undefined` 时写入 `segment.volume`），所以不需要新依赖：

- `NativeTimelineSegment` 增 `muted?: boolean`（注释写明「计划里这段是静音的」）；
- `buildCapcutTimelineSpec` 只在 `muted` 时写 `volume: 0`，其它段**不写**（保留 capcut-cli 的默认 1，避免把「本来有声音」也当成显式配置）；
- `delivery-jianying-input.ts` 的 `nativeSegmentsForPlan` 把 `segment.audioMode === "mute"` 映射成 `muted`。

`tests/delivery-jianying-mapping.test.ts` +2 例（静音段 `volume === 0` 且非静音段没有 `volume` 键、`audioMode: "mute"` 映射成 `muted`）。


## 26.118 素材帧率与画布不一致时要如实说

剪映按**素材自己的帧率**解释 `startMs/endMs`。25fps 的素材放进 30fps 的画布，剪映会补帧或丢帧，草稿里的实际时长与 CEP 写的时间码就差几帧——用户按 CEP 的时间轴校对字幕或卡点，会发现对不上，却没有任何地方提示过这件事。

我们的立场：**只报告，不换算**。换算等于改内容（用户拍板的切点会被悄悄挪动），而且换算后 CEP 与成片又不一致了。

- `jianying-adapter.ts` 新增 `fpsDiffersFromCanvas(segmentFps, canvasFps)`：两个都是正数才比较，容差 0.05（29.97/23.976 与整数帧率在剪映里是一回事，差 0.024–0.03；25 与 30 差 5，远在容差外）。
- `validate.ts` 的 L2 新增 `canvas_fps`：全部一致 → pass（`素材帧率与画布 30fps 一致`）；有任何一个不一致 → **warn**（`N 个素材帧率与画布 30fps 不一致：剪映会按素材帧率换算，草稿时长与时间码可能差几帧`，证据带 `assetIds` 与 `canvasFps`）。不 fail：素材本身没问题，是双交付的固有差异。
- 测试 `tests/edit-plan-fps.test.ts` 6 例（25 vs 30 不一致、29.97 vs 30 一致、0/NaN 不判、警告文案与证据、一致时 pass）。用 `validateSemanticsOnly` 而非 `validateCepDocument`：L2 不碰磁盘，不必为一条提示搭素材解析器。


## 26.119 字幕在两条交付上的差异要说清

MP4 端口按 `captions.mode` 决定烧不烧（`burnDecision` + `ffmpegBurnSubtitles`，§26.55），而适配器**从不写字幕轨**（`jianying-adapter.ts` 的既定产品阶段，`nativeSegmentsForPlan` 里也注明了「这里仍然透传证据，等字幕轨打开时不用再改映射」）。结果是：选 `burned_in` 的用户打开剪映草稿，一条字幕都看不到，会以为交付漏了；选 `oversight_only` 的用户更微妙——两条交付**都**没有字幕，界面上却没有任何地方说这件事。

新增 A 类检查 `draft_captions`（`src/main/services/delivery-qa.ts`），事实来自 CEP 本身（`delivery-service.ts` 填 `captionsMode` 与 `captionSegments`）：

- `burned_in` → warn：`方案选了烧录字幕（N 条）：MP4 里已烧进画面，剪映草稿没有字幕轨，导入后要自己补文本轨`；
- `oversight_only` → warn：`方案的字幕只作校对（N 条）：两条交付都不带字幕，需要时在剪映里自己加`；
- `none` → 不出这条检查（没有字幕可谈）。

`tests/draft-tracks-check.test.ts` +3 例（烧录、只校对、none 不出）。


## 26.120 A 类差异提示在卡片上要看得见

`draft_audio_mute`（§26.87）、`canvas_fps`（§26.118）、`draft_captions`（§26.119）都是 A 类 warn——「交付成立，但两条链路不一样」。它们此前在卡片上**完全隐形**：证据 chip 只认 `mp4_frame_source_match`/`draft_sidecar_present`/`draft_lint`/`delivery_parity_duration`，而失败清单只列 `fail`。用户看到三条绿灯，以为什么都不用管，`draft_captions` 的「剪映草稿没有字幕轨」就躺在 checks 里没人读。

`delivery-evidence.ts` 在剪映分支末尾补一条汇总 chip：`notes`，标签 `${n} 条交付差异`，tone 固定 `warning`，`detail` 把所有 A 类 warn 的消息用「；」连起来（悬停能读全）。判定按 `level === "A" && status === "warn"`——B 类 warn（例如「侧车未记录时长」）是「这条证据弱」，不是「两条交付不一样」，不并进这条 chip。

`tests/delivery-evidence.test.ts` +3 例（静音+字幕汇总成一条、无 A 类 warn 不出、B 类 warn 不算）。


## 26.121 MP4 侧的 A 类差异也要看得见

§26.120 只补了剪映分支。MP4 侧同样有两条「成立但不一样」的 A 类 warn：`mp4_outro_skipped`（§26.4，方案带图片片尾、MP4 只渲染主轨）与 `mp4_template_absent`（§26.96，方案带模板轨、MP4 不含模板）。它们此前也只躺在 checks 里——卡片上三条绿灯，用户在导出页看不到「这条成片少了片尾」。

把 §26.120 的内联汇总提成 `notesChip(checks)`，两个分支都调用：MP4 分支在 `sequence` 之后、`return` 之前推入，剪映分支替换原内联代码。

`tests/delivery-evidence.test.ts` +3 例（图片片尾跳过、模板缺席、无 A 类 warn 不出）。


## 26.122 更正 §26.87 的静音文案

§26.117 之后，草稿侧**已经**按段写 `volume: 0`（`buildCapcutTimelineSpec` 里 `...(segment.muted ? { volume: 0 } : {})`）。但 `draft_audio_mute`（§26.87）的文案还写着「剪映草稿没有逐段静音字段，导入后需手动处理」——这是自相矛盾：界面上一边说「写不进去」，代码里已经写进去了。同一天里前后两轮打架，比不写更糟。

改法：`draft_audio_mute` 的注释与消息都改成当前事实——`MP4 已按要求静音，草稿里这些段的音量也按 0 写入，但草稿侧无法回读校验，导入后请确认`。`capcut-cli tracks` 不返回音量，所以这条仍然是 A 类 **warn** 而不是 pass：「写进去了但没能核到」与「核过了」不是一回事。

`tests/draft-tracks-check.test.ts` 的断言同步（`§26.87` 那一例）。


## 26.123 静音段在成片里要能从产物证明

§26.117 让草稿侧写了 `volume: 0`，但 MP4 侧此前只有「端口按 `audioMode` 决定要不要那条音轨」（`delivery-ports.ts:143`），**没有任何检查回读成片**。于是「静音生效了吗」只能靠读代码相信，产物本身不说话——而这正是 §26.87 那条 warn 一直存在的原因。

事实链：`ffprobeMedia(outputPath)` 本来就返回 `hasAudio`（`delivery-ports.ts:204` 已经调过，只是为了拿时长），把它带出来即可：

- `Mp4PortResult.audioPresent: boolean | null`（null = 没读到，不能当通过）；
- `Mp4Facts.audioPresent` + `muteSegments` + `totalSegments`，由 `finishMp4` 从 CEP 与端口结果填；
- 新检查 `mp4_audio_mute`（A 类）：全段静音 + 无音轨 → **pass**；全段静音 + 仍有音轨 → **fail**（说明 audioMode 没生效）；混有静音 + 有音轨 → pass（`1/2 段静音，成片保留音轨`）；混有静音却没有音轨 → warn（配音也丢了）；没有静音段或没读到音轨信息 → 不出这条检查。

`tests/mp4-audio-mute.test.ts` 6 例。


## 26.124 更正 §26.123 的「全段静音」判定

§26.123 刚上线就有一个假阳性：`allMuted` 只看主轨段数，而片尾是**独立轨**、视频片尾本身会带声音。方案「主轨全静音 + 视频片尾」时成片有音轨是**正确**的，旧判定会判 `fail`（「方案全段静音，但成片里仍有音轨」）——把自己写对的交付判成错，比不检查更糟。

改法：

- `Mp4Facts.outroHasAudio?: boolean`，`finishMp4` 填 `plan.spec.outro !== null && result.outroSkipped !== "image"`（图片片尾进不了 MP4，也就没有声音）；
- 判定分三档：主轨全静音 **且** 片尾有声 → pass「主轨全段静音，成片里的声音来自片尾」；主轨全静音且片尾无声 → 无音轨 pass / 有音轨 fail；混有静音 → 原逻辑。

`tests/mp4-audio-mute.test.ts` +2 例（视频片尾、图片片尾），共 8 例。


## 26.125 验收脚本支持只跑子集

`npm run acceptance` 一次跑 33 行、约 8 秒（含两次真 FFmpeg 编码）。改一行验收、只想看那一条时，只能整跑；整跑的代价不只是时间——它会**覆盖** `acceptance-table.json` 快照，接着 `acceptance-table.md` 的「与上次相比」小节里，其余 30 行全变成「消失」。一次子集运行就能把基线冲掉，这是比慢更严重的问题。

`npm run acceptance -- --only 取消`（或 `--only=取消`）：

- `scripts/acceptance-report.mjs` 新增 `parseAcceptanceArgs(argv)` 与 `filterAcceptanceLines(lines, only)`（纯函数，可测）；
- `scripts/acceptance.mjs` 按**行**筛（`§26.125 更正`）：三条 `it` 各自打印很多行，vitest 的 `-t` 只筛「用例名」，实测 `-t 取消` 把三条全 skipped、结果 0/0 PASS——看起来像全过，实际一条没跑。改成先跑完再按行挑，命中 `PASS | …` 里任意位置（阶段名或说明）即可；
- 一条都没匹配上**退出码 2** 并打印「没有匹配…的验收行」：`0/0 PASS` 不能被读成「都过了」；
- 输出写到 `evidence/acceptance-partial.md`，**不读也不写** `acceptance-table.json` / `.prev.json`，结尾多打一行「子集运行（--only …）」——让人一眼看出这份结果不是全量基线。

`tests/acceptance-args.test.ts` 4 例（`--only X`、`--only=X`、无参数、空值当没给）。

## 26.128 草稿里缺一条轨不是「细节差异」

- **原来的判定**：`draft_tracks` 只比「轨数」与「每条轨的条目数」，任一不同都判 **warn**。于是「模板轨整条没写进草稿」和「第 2 条轨的条目差 1 个」在界面上长得一模一样——前者是用户拿到的东西与方案不符（片尾/模板没了），后者多半是分段边界差一条，属于可接受的漂移。
- **改法**：`compareTracks` 的结果加 `missingTracks`（`expected.length - actual.length` 的差值，按位置对齐，缺的算最后几条）；`buildJianyingChecks` 里 `missingTracks > 0` → **fail**（`草稿少了 N 条轨：…`），其余不一致仍 `warn`。
- **一处必须区分的边界**：`actualTracks === null`（`capcut tracks` 读不到）时 `missingTracks = 0`——读失败是**证据缺失**，只能说「没核到」，不能据此断言片尾/模板没进草稿。守卫用例 `tests/draft-tracks-check.test.ts` 的「读不到轨信息给 warn 而不是 pass」当场把我第一版（`null` 时把每条期望轨都算缺失）判红，这是对的：那会把「读不到」升级成「确认丢失」，是最容易被误信的假结论。
- **验证**：`tests/draft-tracks.test.ts` 8 例（新增「轨数少于期望 → missingTracks 记缺口」「条目数不同但轨数对得上 → missingTracks 为 0」）、`tests/draft-tracks-check.test.ts` 10 例（新增「整条轨缺失判 fail，条目数不同仍只 warn」）。

## 26.129 同位置的轨角色：数量都对得上，也可能放反了

- **留下的缝**：`draft_tracks` 上一轮只看「轨数」与「每条轨的条目数」。片尾轨与模板轨**互换位置**时（各 1 条、条目都是 1），两个数完全一致 → 判 pass。但堆叠顺序决定谁压住谁：模板铺满主轨 + 片尾，被放到片尾下面就成了「片尾被模板盖住」。
- **做法**：`roleOfTrackName(name)` 按适配器给轨加的固定前缀认角色（`jianying-adapter.ts:139` 主视频轨 / `:150` 片尾 / `:184` 模板）；`compareTracks` 逐位置比对角色，不一致记「第 2 条轨是模板，期望是片尾」。**名字读不出来（返回 `null`）时跳过**——认不出身份就不猜，避免把适配器改名误报成结构错误。
- **严重度**：仍走 warn（位置错但内容都在，属于可修不致命），与「缺轨判 fail」区分开：缺轨是内容少了，错位是摆放错了。
- 验证：`tests/draft-tracks.test.ts` 11 例（新增「按轨名分工角色」「互换位置要报出来」「名字读不出来不误报」）。

## 26.130 静音段在成片里「有音轨但无声」——判据改成量音量

- **验收行暴露的真问题**：为了把 §26.123 的「静音能从产物证明」落进 33 行验收，我加了一行「静音」（全部素材 `has_audio=0` 的方案 → 交付 → 读 `facts`）。第一次跑就红：
  `方案全段静音，但成片里仍有音轨`。
- **根因不在 QA，在判据的假设**：静音段的渲染方式是**插入一条 anullsrc 静音音轨**（`src/main/media/ffmpeg.ts:141-150`），拼片时每条分段都要有统一的流，所以「全段静音」的成片**一定**有音频流，只是内容无声。§26.123 写「应当彻底没有音轨」时没核对这条实现。
- **改法**：`src/main/media/qa.ts` 新增 `measureMaxVolumeDb(outputPath)`（`volumedetect`，复用既有 `parseVolumeDetect`）；端口在 ffprobe 之后量一次，`Mp4PortResult.maxVolumeDb` → `Mp4Facts.maxVolumeDb`，QA 判定改为：
  - 全段静音、没有音频流 → pass（仍允许）；
  - 有音频流但**没量到** → **warn**（「没核到」不能写成通过）；
  - 有音频流且 `max_volume <= SILENT_MAX_DB (-50dB)` → pass（「成片音轨无声（最大 -91.0dB）」）；
  - 有音频流且有声 → **fail**（「成片音轨有声（最大 -12.4dB）」）。
- **顺带补的事实**：`facts` 里此前只有 `outputPath/sizeBytes/durationMs/sequence`，音轨相关全在 checks 的 evidence 里——卡片、诊断包、验收都得翻 evidence 才能说「有没有声音」。现在 `audioPresent`/`maxVolumeDb`/`outroSkipped` 直接进 `facts`。
- **实测**：验收新增第 34 行 `PASS | 静音 | succeeded · 方案全段静音，成片音轨无声（最大 -91.0dB）`（`npm run acceptance` 34/34、`exit=0`）；`tests/mp4-audio-mute.test.ts` 10 例（新增「音轨有声 → fail 带 dB」「音轨无声 → pass」「没量到 → warn」，并改掉两条按「有没有音轨」判定的旧断言）。全量 **329 文件 / 2067 用例**。

## 26.131 小节编号乱序：文档自己长出来的问题，用一条源码级守卫钉住

- **怎么发现的**：为 §26.130 补守卫时顺手加了 `tests/spec-section-order.test.ts`（编号唯一 / 编号递增 / §26.61 起统一 `##`），第一次跑就报 `26.5 → 26.4` —— SPEC 里 §26.4「片尾进 MP4」写在 §26.5 之后。
- **修的过程比报错本身更值钱**：把两块对调后又报 `26.4 → 26.3`，再对调一次才单调。说明乱序不是一处笔误，而是「小节按写作时间追加、编号按主题分配」这种习惯的自然产物：一次追加两节、编号又跨了主题时就会错位。
- **为什么现在才管**：以前没人按编号遍历（我核对「§26.61–§26.129 在不在」时用的是 `grep '^### 26\.'`，而新增的几节写成了 `###` 与 `##` 混用），错位与级别不一致一起把「按标题过滤」这件事变成了不可信的检查手段。
- **守卫**（`tests/spec-section-order.test.ts`，3 例，纯源码断言）：
  1. 编号唯一——同一节号出现两次是复制粘贴的典型后果；
  2. 编号递增——后出现的小节号必须更大（这一条抓出了上面两处乱序）；
  3. §26.61 起必须用 `##`——同级标题两种写法，任何按标题级过滤的检查都会漏节。
- **代价**：调整顺序会动到正文的位置（本节写完后 `git diff` 里就出现了 40 行的搬移），所以只在守卫红时做、且只搬整块（从本节标题到下一节标题），不改块内文字。
- **实测**：`grep -n '^#\{2,4\} 26\.\(3\|4\|5\|6\)'` 显示 26.3 → 26.4 → 26.5 → 26.6 单调；`npx vitest run tests/spec-section-order.test.ts` 3/3 PASS；全量 **330 文件 / 2070 用例**、`npm run build` PASS。

## 26.132 静音到底写进草稿没有：从 `draft_content.json` 回读主轨音量

- **原来的说法撑不住**：`draft_audio_mute` 从 §26.87 起一直是 `warn`，理由是「草稿侧无法回读校验」。但 §26.130 已经把 MP4 侧做到了「量音量、按 dB 判」，草稿侧还停在「我尽力了」——同一件事两条交付证据强度差一档，且用户看到 warn 时并不知道该去看什么。
- **判据其实就在文件里**：我们的草稿是 `capcut-cli` 刚写出的**明文** `draft_content.json`（`jianying-adapter.ts:502` 也在读同一份文件），主轨分段上的 `volume` 就是我们通过 `compile` 传进去的 0（`node_modules/capcut-cli/dist/compile.js:985-986` 的 `segment.volume = item.volume`）。
- **新增** `src/main/edit-plan/draft-volume.ts`：
  - `mainTrackVolumes(contentText)` —— 优先按轨名（`主视频轨`）找主轨，名字不可靠时退回第一个 `type === "video"` 的轨；缺 `volume` 字段按剪映默认 **1**（不是 0：缺字段不等于静音）；不是 JSON / 没有 `tracks` / 没有视频轨一律 `null`。
  - `readDraftVolumes(draftPath)` —— 读磁盘，读不到（11.x 加密、权限、格式变化）返回 `null`，**不抛**。
- **接线**：jianying 端口在草稿落盘后回读，`JianyingPortResult.mainVolumes` / `mainTrackName` → `JianyingFacts.muteVolumes` / `totalSegments`；`draftMuteCheck(facts)` 四档：
  - 读到且全为 0 → **pass**（「从草稿回读确认：主轨 N 段音量全为 0」）；
  - 读到但仍有段 `volume > 0` → **fail**（「草稿里还有 1/2 段有音量：静音要求没写进草稿」）——写入没生效是缺陷，不是提示；
  - 草稿分段数与方案段数对不上 → **warn**（不猜对应关系，只说没核到）；
  - 读不到 → **warn**（沿用旧文案的意思，措辞改为「没能从草稿回读校验」）。
- **边界（本次明确的）**：`volume` 缺省按 1、段数不匹配不下结论、加密草稿退回 warn。这三条都写成了用例，因为它们正是「把没核到写成通过」的三种典型路径。
- **实测与限制**：`tests/draft-volume.test.ts` 6 例（按名/退回第一个视频轨/非 JSON/无 tracks/明文草稿/二进制内容）、`tests/draft-tracks-check.test.ts` 扩到 12 例（四档判定 + 无静音段不出检查）。**真机剪映交付在本机仍是 BLOCKED**（§26.2① 与 R11：库里没有 5.9.x 种子），所以 `pass` 分支只有单测覆盖，端到端待环境具备后补一行验收；这一点不写成「已验证」。
- 全量 **331 文件 / 2079 用例 PASS**、`npm run build` PASS（4.35s）。

## 26.133 缺一半输入的比较等于没比较：`totalSegments` 没接线的那段

- **上一轮留下的洞**（自己发现的，当场修）：`draftMuteCheck` 里写的是
  `volumes.length !== (facts.totalSegments ?? volumes.length)`。
  于是在 `totalSegments` 没传的情况下，右边等于左边，条件**恒为假**——「草稿分段与方案段对不对得上」这项核对等于不存在，而检查仍然可能报 pass。
- **根因是接线漏了一个字段**：`finishJianying` 传了 `muteSegments` 与 `muteVolumes`，没有传 `totalSegments`（`plan.spec.segments.length`）。
- **改法（两侧都改，不只补一个字段）**：
  1. `finishJianying` 补 `totalSegments: plan.spec.segments.length`；
  2. `draftMuteCheck` 把「缺输入」显式化成结论——`totalSegments === undefined` → **warn**「回读到草稿主轨 N 段音量，但没拿到方案段数，静音是否落实没核到」，不再靠 `??` 兜底让比较自洽。
- **为什么不能只补字段**：只补字段，下一个人再加一条读回路径时还会踩同一类坑（`a ?? b` 让断言退化成恒真）。把「缺输入」变成一条可读的结论，才能让守卫在缺输入时红。
- **用例**：`tests/draft-tracks-check.test.ts` 新增「有音量但没拿到方案段数时不给通过」，并把既有 pass/fail 用例改为显式传 `totalSegments`（14 例）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **331 文件 / 2080 用例 PASS**、`npm run build` PASS（4.24s）。

## 26.134 片尾/模板落在哪一段：轨对了、位置也可能错

- **空档在哪**：`draft_tracks` 核对「有几条轨、每条几段、角色对不对」，`draft_audio_mute` 核对音量。两者都不管覆盖层**落在时间轴的什么位置**——片尾被放到开头、视频模板只铺了前 3 秒，轨数、段数、角色、音量全都对得上，用户看到的画面依旧错。
- **期望值不是猜的**：适配器排轨就是两条规则（`jianying-adapter.ts:143-190`）——片尾的 `start` 等于主轨累计时长（`cursorMs / 1000`）；模板从 0 铺到「主轨 + 片尾」末尾（图片一段、视频按自然长度循环、最后一段裁剪）。所以期望位置可以由 CEP 直接算：`mainMs = deriveExpectedDurationMs({segments, outro: null})`。
- **新增** `src/main/edit-plan/draft-overlay-range.ts`：`overlayRanges(contentText)` 只取角色为 `outro`/`template` 的轨（角色判定复用 `roleOfTrackName`），每轨取「最早起点 → 最晚末尾」的覆盖范围（模板多段平铺时这就是整体覆盖），微秒转毫秒；`readOverlayRanges(draftPath)` 读磁盘，读不到返回 `null`。
- **判定**（`draft_overlay_range`，A 类，容差 `OVERLAY_RANGE_TOLERANCE_MS = 100`，约两帧）：
  - 位置与时长都在容差内 → **pass**（「片尾、模板落在预期位置」）；
  - 任一超容差 → **fail**（「片尾位置不对：期望 4000ms 起 3000ms，实际 0ms 起 3000ms」）；
  - 读不到时间范围 → **warn**（没核到，不写成通过）；
  - 读到轨但没有期望的那条 → **warn**「找不到期望的覆盖层轨」——整条轨缺失由 `draft_tracks` 判 fail，这里不重复定罪。
- **用例**：`tests/draft-overlay-range.test.ts` 6 例（片尾+模板、多段平铺、主轨与陌生轨不计入、无效 timerange 跳过、非 JSON/无 tracks、磁盘读不到）；`tests/draft-overlay-range-check.test.ts` 7 例（pass、容差内、片尾错位 fail、模板铺短 fail、读不到 warn、轨不存在不重复定罪、无覆盖层不出检查）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **333 文件 / 2093 用例 PASS**、`npm run build` PASS（4.26s）。真机剪映交付仍 BLOCKED（无 5.9.x 种子），所以 pass 分支同样只有单测覆盖——这一点写下来，不当作端到端已验证。

## 26.135 三处草稿结论从此读同一份文件

- **问题**：`draft_audio_mute`（§26.132）与 `draft_overlay_range`（§26.134）各自打开一次 `draft_content.json`，`draft_tracks` 又通过 `capcut tracks` 读一次。同一份草稿被读三次：最坏情况下读到的是不同时刻的版本（交付过程中草稿目录会被改名隔离），两条结论之间就不再可比，排查时也无法判断「到底哪次读到了什么」。
- **改法**：新增 `src/main/edit-plan/draft-readback.ts`：
  - `draftFactsFromContent(content)` → `{ content, volumes, overlays }`，一次解析给出两处结论；
  - `readDraftFacts(draftPath)` → 一次读盘；读不到返回 `{ content: null, volumes: null, overlays: null }`，上层据此把两处检查都写成「没核到」。
  - 端口从「两次读盘」改为「一次读盘」，`mainVolumes` / `overlayRanges` 都取自同一个 `facts`。
- **守卫**（`tests/draft-readback.test.ts` 5 例）：
  1. 同一份内容同时给出音量与覆盖层；
  2. 内容读不懂时**两样都是 null**（不允许一边猜出来）；
  3. 磁盘无草稿时三项全 null；
  4. 明文草稿时 content 与两处结论成对出现；
  5. **源码断言**：`delivery-ports.ts` 里必须出现 `readDraftFacts`、且不得再出现 `readDraftVolumes` / `readOverlayRanges`——以后有人只改一处读取路径，这条会红。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **334 文件 / 2098 用例 PASS**、`npm run build` PASS。

## 26.136 队列按方案分组：看得出「这几条是一伙的」

- **问题**：多版本并行时队列是扁平的。v2 与 v3 的两条任务上下相邻、各自写着版本标签，看上去像四条互不相干的任务——用户点其中一个「重试」时，并不知道它和旁边那条是同一方案的两次尝试。
- **改法**：`src/renderer/src/lib/delivery-queue.ts` 新增 `planQueueGroups(rows)` → `QueueGroup[]`（`{planId, rows, label}`）。
  - **只收拢、不排序**：组按首次出现的顺序，组内顺序与传入顺序一致——顺序本身承载「选中的在前、其余按写入倒序」，重排会让人找不到刚点的那条；
  - `label` = 版本标签按出现顺序去重后并列 + 条数（`v3 / v2（历史） · 3 条`）；版本未知就写「版本未知」，不猜；
  - 单行组照样返回，**由组件决定画不画组头**——只有一行的组画组头只会多一行噪音。
- `DeliveryQueue` 改为按组渲染，组内多于一行时画 `data-testid="queue-group"`：`方案 …a4xb6t · v3 · 2 条`。
- **测试**：`tests/delivery-queue-groups.test.ts` 4 例（收拢顺序、版本标签去重与并列、版本未知不猜、单行组与空输入）+ `tests/delivery-queue.render.test.ts` 2 例（有重复方案时出现且只出现一个组头；全是单条时一个都不画）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **335 文件 / 2104 用例 PASS**、`npm run build` PASS。

## 26.137 组头带上状态分布：一眼看出是哪一组卡住

- **问题**：§26.136 的组头只说「v3 · 2 条」。多版本并行、每个方案各有两条任务时，五个组头长得一模一样——看不出哪一组在跑、哪一组卡住，还是得逐行读。
- **改法**：`src/renderer/src/lib/delivery-queue.ts` 新增 `groupStatusCounts(rows)`，组内多于一行时把分布拼进组头：
  - 只列**出现过的**档（全绿的一组不写「0 失败」）；
  - 顺序按「最需要看」排：**进行中 → 失败 → 排队 → 成功 → 已取消**；
  - `verifying` 归「进行中」、`queued` 归「排队」——用户关心的是「在动」还是「在等」，不是状态机名字；
  - 单行组不写分布（条数已经说完了）。
- 效果：`方案 …a4xb6t · v3 · 2 条（1 进行中 · 1 失败）`。
- **测试**：`tests/delivery-queue-groups.test.ts` 4 例（排序、`verifying`/`queued` 归类、单行组不写、组头整体形态），原两条断言随标签更新。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **335 文件 / 2108 用例 PASS**、`npm run build` PASS。

## 26.138 点组头只看这一组

- **问题**：§26.136/§26.137 之后组头能看出「哪一组卡住」，但接着还得在别组之间翻着找那两条失败——组是视觉分组，不是可用的筛选。
- **改法**：`src/renderer/src/lib/delivery-queue.ts` 新增 `filterByPlan(rows, planId)`（空串视为不过滤；计划不在队列里返回空数组，不退回全部——否则会显示成「筛了但没筛」）；组头改成按钮，点一下只看这一组（再点取消），激活时文字变主题色并追加「只看这一组」，工具条出现 `plan-only-clear` 清除按钮。
- 与既有筛选的关系：先按计划档（`planView`）与失败归组（`filter`）筛，再按组筛；只看组时**不改顺序**，选中的那条仍在最前。
- **测试**：`tests/delivery-queue-groups.test.ts` 3 例（过滤与顺序、空串不过滤、组外计划返回空）。渲染层不做点击模拟（本仓库没有 `@testing-library/react`），筛选逻辑因此放在纯函数里。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **335 文件 / 2111 用例 PASS**、`npm run build` PASS。

## 26.139 筛选栈：三种筛选收成一句话

- **问题**：队列现在有三种筛选——计划档（`planView`）、失败归组（`filter`）、只看某一组（`planOnly`）。三个各自带清除按钮：同时开着时用户不知道「到底筛了几层、都在筛什么」，只清一层也看不出还剩几层。
- **改法**：新增 `src/renderer/src/lib/queue-filter-stack.ts` 的 `filterStack({plan, group, planGroup})` → `{count, text, layers}`：
  - 层顺序固定「计划档 → 失败归组 → 只看组」，不随传入顺序变化；
  - **一层时不写「筛选 1 项」**——那只是把原文又说了一遍；多层才写「筛选 3 项：…」；
  - 空白字符串算没筛（界面传空串不该出现一个空层）。
  - 组件把两个旧清除按钮（`plan-only-clear`、`plan-view-clear`）换成一行 `data-testid="filter-stack"` + 一次清除 `data-testid="filter-clear-all"`（同一次点击把三层都清掉）。
- **测试**：`tests/queue-filter-stack.test.ts` 5 例（空、单层、多层固定顺序、空白算没筛、null/空串混传）；`tests/delivery-queue.render.test.ts` 2 例（有筛选时出现且含「筛选：」与清除按钮；无筛选时不出现）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **336 文件 / 2118 用例 PASS**、`npm run build` PASS。

## 26.140 筛选栈补上「显示几条 / 共几条」

- **问题**：§26.139 的筛选栈只说「筛了什么」，不说「筛掉了多少」。筛选之后最常被问的就是「我是不是漏看了」——而现在只能靠数行、或先清除再数。
- **改法**：`filterStack(layers, totals?)` 增加可选 `{shown, total}`，**只在真的筛掉了一部分时**补一句「（队列 9 条中 2 条在显示）」：
  - 一条都没筛掉不补（说了等于没说）；
  - 没筛时即使给了总数也不出现任何文字；
  - 总数缺失 / NaN / 负数一律不写，小数向下取整（`1.6/4.8` → 「队列 4 条中 1 条」）——不写出 `队列 4.8 条` 这种句子。
  - 组件传入 `{shown: visible.length, total: jobs.length}`。
- **测试**：`tests/queue-filter-stack.test.ts` 4 例（补一句、不补、没筛、异常数字）；`tests/delivery-queue.render.test.ts` 1 例（真实渲染里出现「队列 2 条中 1 条在显示」）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **336 文件 / 2123 用例 PASS**、`npm run build` PASS。

## 26.141 三层筛选按项目记住

- **问题**：`planView` / `filter` / `planOnly` 都是组件内 state。多版本排查的动线是「筛好 → 去批次页看那条 → 回来接着筛」，而一离开导出页三层全清空，回来要重新点三下。
- **改法**：新增 `src/renderer/src/lib/queue-filter-memory.ts`（`filterMemoryKey(projectId)` / `parseFilterMemory` / `serializeFilterMemory`，键前缀 `muxi.cep.queueFilters.<projectId>`，与 §25.148 的计划选择记忆同一套策略）；`DeliveryQueue` 新增可选 `projectId`：
  - **惰性初始化**：首帧就是上次的样子，不闪一下「全部」再跳回筛选态；
  - 失败归组由父组件持有，只在挂载时回写一次「没在筛但存了筛」的情况，避免覆盖用户刚点的选择；
  - 三层全空时**删键**而不是存一个空对象；
  - 读不到 / 坏 JSON / 认不出的档位一律退回「没有筛选」——旧版本残留不该被解释成「筛出空结果的筛选」；
  - 存储异常（隐私模式、配额满）吞掉：记不住只是下次要重点，不是错误。
- **测试**：`tests/queue-filter-memory.test.ts` 6 例（键隔离、往返、三空不写、坏 JSON/非对象、认不出的档位、超长 planId 截断）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **337 文件 / 2129 用例 PASS**、`npm run build` PASS。

## 26.142 归组计数与列表同源

- **问题（真 bug）**：失败归组（`failureBreakdown`）一直按**全部任务**统计，而列表已经是「计划档 → 只看这一组 → 失败归组」筛过的。筛到某一组之后，旁边那排「环境类 2」仍是全队列的数字：看着像这一组有两条环境类失败，点进去却是零条。
- **改法**：`src/renderer/src/lib/delivery-queue.ts` 新增 `scopedJobs(rows, {planView, planOnly})`（先按计划档、再按组，顺序不动）；组件里归组与列表都从同一个 `scoped` 派生——**计数必须与「点下去会看到什么」同源**。
- 队列总览（进行中/失败/成功/共）仍按全部任务算：那是「队列有多少」，不是「筛出多少」，两者混在一起反而更容易误读。
- **测试**：`tests/delivery-queue-groups.test.ts` 4 例（只看组的作用域、无作用域原样、档与组叠加、**计数只数作用域内的失败**——筛到 plan_a 后不出现 plan_b 那条）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **337 文件 / 2133 用例 PASS**、`npm run build` PASS。

## 26.143 选档即收起更窄的组

- **问题**：计划档按钮上的数字是 `planBuckets(jobs)` 按**全队列**算的，而「只看这一组」（`planOnly`）是更窄的一层。两层同时开着时点档得到的是**交集**——常常是空的：按钮写着「已取代 3」，点下去一条也不显示，看起来像这一档坏了。
- **改法**：`src/renderer/src/lib/delivery-plan-view.ts` 新增 `toggleBucketView(current, bucket)`：同一档再点取消，换档切过去，原先的「只看某个计划」视图被直接替换（不留两种作用域叠加）；组件在选档时同时 `setPlanOnly(null)`——档比组宽，选档就是「换一层看」，不是「再加一层」。
- 没有把 `planBuckets` 改成按 `planOnly` 算：那样档按钮会跟着组变，用户会失去「这一档一共有几份计划」这个全局量。
- **测试**：`tests/delivery-plan-view.test.ts` 2 例（换档/取消、从「只看计划」切到档视图）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **337 文件 / 2135 用例 PASS**、`npm run build` PASS。

## 26.144 计划维度只留一个来源：「只看某一组」并入 `planView`

- **问题**：同一件事有两个字段——`planOnly: string`（§26.138 的组筛选）与 `planView.kind:"plan"`（§25.145 的视图类型）。界面上只产出前一个，后一个只能靠记忆文件里残存：`parseFilterMemory` 会把它读回来，`planViewLabel` 会为它写「只看 1 个计划」，但用户**没有任何入口**能让它出现。这正是「以为有、其实没有」的坑，紧挨着 §26.141 的记忆恢复。
- **改法**：
  - `delivery-plan-view.ts`：新增 `togglePlanView(current, planId)`（同一组再点取消）；`planViewLabel` 的 `kind:"plan"` 文案从「只看 1 个计划」改成「只看 …a4xb6t」——说不出是哪一组的话，这条筛选等于没写。
  - `delivery-queue.ts`：`scopedJobs(rows, planView)` 只吃一个视图参数；删除 `filterByPlan`（两个字段并存时才需要）。
  - 组件：删掉 `planOnly` state，组头改用 `togglePlanView`；「全部清除」只清 `planView` 与 `filter` 两处。
  - `queue-filter-stack.ts`：层数从 3 降到 2（计划维度 → 失败归组），第三层那个字段随之删除。
  - `queue-filter-memory.ts`：`QueueFilterMemory` 只剩 `{planView, filter}`；**旧版本存下的 `planOnly` 读到时忽略**，不迁移、不解释成筛选。
- **测试**：新增/改写 5 例——`parseFilterMemory` 忽略旧 `planOnly`、「只看某一组」存在 `planView` 里且超长 id 截断、`scopedJobs` 单一作用域（档与组不再叠加）、`planViewLabel` 说出组号、筛选栈两层。既有 3 处断言随契约更新。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **337 文件 / 2136 用例 PASS**、`npm run build` PASS。

## 26.145 失效的「只看某一组」要说出来

- **问题**：队列是快照数据。重试/重建会换行（`deliveryKey` 唯一，重置同一行），切换项目会整批换掉。此时「只看 …a4xb6t」还在、列表却是空的——用户看到一条筛选和一片空白，会以为队列坏了，而界面上唯一的相关信号是那个**没有任何说明**的空列表。
- **改法**：`delivery-plan-view.ts` 新增 `stalePlanView(view, jobs)`——`kind:"plan"` 且没有任何任务属于它时返回这个视图，否则 `null`；档视图没有「失效」概念（档是计数，不是某个具体计划）。界面在筛选条上方给一行 `data-testid="stale-plan-view"`：「只看 …a4xb6t」的方案已不在队列（重试换了行或换了项目）——这一条筛选已经空了，并给「清除这一条」。
- **为什么不自动清掉**：自动清掉会让人不知道刚才发生了什么（列表突然从空变满），而这正是「状态跳跃」类抱怨的来源。说一句、给一个按钮，用户自己决定。
- **测试**：`tests/stale-plan-view.test.ts` 5 例（组还在 / 组不在 / 档视图 / 没筛 / 队列为空）。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **338 文件 / 2141 用例 PASS**、`npm run build` PASS。

## 26.146 待拍板的口径：界面说法与 SPEC 正文对不上

- **发现**：`src/shared/policy-notes.ts` 的第三条说「适配器按视频模板自身时长重复铺满（`jianying-adapter.ts:127-140`）」，而 SPEC §26.2 的第 3 条说「本轮按『不循环』写入（`loop` 仅 image 模板为 true），若实际是铺满应改为 `loop: true`」。同一件事两种说法，而且行号是错的——适配器的铺满逻辑在 `:169-181`。
- **实测**：`src/main/workflows/short-drama-batch/jianying-adapter.ts:169-181` 确实把视频模板按自身时长循环铺，末条裁到时间线结束；image 模板写一条覆盖全时长。所以「铺满」是**已发生的行为**，CEP 的 `overlay.loop`（只有 image 模板为 true）是登记字段、与行为不一致。
- **改法**：
  - SPEC §26.2 第 3 条按实测重写，给出三条可选口径（(a) video 也写 `loop: true`、(b) 删掉字段、(c) 改名并注明「交付端不读」），并写明**这是等拍板的项，不是已修的缺陷**。
  - 界面文案的行号更正为 `:169-181`。
  - 新增 `tests/policy-notes-drift.test.ts` 3 例：每条口径的关键词必须出现在 §26.2 里；§26.2 必须按实测说「重复铺满整条时间线」且不得再出现「不循环」；界面文案里的行号必须落在适配器文件行数内（行号漂了就等于指错地方）。
- **为什么不直接改行为**：`loop` 是契约字段，改它等于替产品拍板；本轮只让文档与界面说同一句真话。
- **实测**：`npx tsc -b --noEmit` 0 error、全量 **339 文件 / 2144 用例 PASS**、`npm run build` PASS。

## 26.147 待决清单的用法（收口，不新增代码路径）

§26.2 那张表是**索引**，正文仍在下文第 1–3 条与 §26.5——同一件事只有一处正文，表里只放指针，避免两处各写一遍再互相漂移（§26.146 就是那么漂的）。

- **谁改**：产品拍板后，由实现者一次改到位：契约（`overlaySchema` / `delivery_jobs` 键）＋服务层＋界面文案＋SPEC 正文，四处同一轮改完。
- **改完要连带改什么**：`src/shared/policy-notes.ts` 里对应条目必须同步（它出现在面板底部与受影响方案行上），否则 `tests/policy-notes-drift.test.ts` 会红。
- **不改的时候**：这条口径问题一直是「已记录、未拍板」，不是缺陷——SPEC 与界面都这么写，验收报告里按「待决策」列，不记为 FAIL。
- **一旦拍板改口径**：验收要补一行到 `tests/acceptance-run.test.ts`（现有 34 行），证据重跑后 `ACCEPTANCE_REPORT.md` 计数同步；`npm run status` 会顺带刷新一页纸。

**验证**：`tests/policy-notes-drift.test.ts` 4 例——每条口径的关键词在 §26.2 正文里、§26.2 按实测描述铺满行为且不再写「不循环」、界面文案行号落在适配器文件内、决策清单表恰好 4 行且每行都指到存在的正文（`下文第 N 条` 或 `§26.x`）。

## 26.148 2026-12-06 MVP 口径定案与责任源对齐

产品负责人于 2026-12-06 批准全量 MVP 落地，§26.2 四条口径与 Q-02 双一等交付边界正式定案并同步落盘：

1. **责任源对齐**：`AGENTS.md` §1、`docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`、`docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`、`src/main/workflows/short-drama-batch/workflow.ts` 统一为主交付 = 剪映草稿、校验过关的 MP4 同为一等交付物。
2. **覆盖层库素材**：`from-variant.ts` 对项目内未登记的图片片尾/模板改用 `kind: "library"` + 实时 SHA-256 写入 CEP，不再静默丢轨；缺探测时长的未登记视频仍告警跳过。
3. **视频模板循环**：`from-variant.ts` 对图片与视频模板统一写 `loop: true`，与 `jianying-adapter.ts` 重复铺满行为一致。
4. **批次预算**：维持主轨硬约束 + 含片尾超上限给 `batch_total_with_outro` 提示不拒单。

## 26.149 批次级「一草稿多时间线」与剪映 5.9.0 内置兼容骨架交付

- **问题**：本机剪映 11.x 加密草稿库（`write_guard=refuse` / 无 5.9.x 种子）让真机草稿交付长期阻塞；同时单方案一草稿丢掉了同批次多条时间线横向对比能力（§26.5）。
- **改法**：
  - `jianying-adapter.ts` 的 `createNativeJianyingDrafts` 新增可选 `draftsDir` 与 `allowBundledSeed`（默认 `false` 保持原系统库严格守卫不变），并落地写前备份 `root_meta_info.json`；显式开启时可用经 `capcut-cli` 0.36.0 实测 `write_guard=ok` 的内置剪映 5.9.0 最小骨架生成草稿，绝不触碰系统高版本加密草稿库。
  - 新增 `src/main/services/batch-draft-delivery.ts` 的 `exportBatchJianyingDraft` 及 IPC `muxi:delivery:exportBatchDraft`：将同批次多个已校验 CEP 一次性装配成一条含多时间线的原生剪映草稿；若系统草稿库体检不通过，自动安全降级输出到 `<projectRoot>/exports/jianying-drafts` 独立多时间线草稿包，并如实回传 `deliveryMode` 与 `modeNote`。



