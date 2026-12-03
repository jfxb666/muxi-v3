# 本地 Agent 开发交接提示词：MUXI 剧情剪辑专家 / MP4 + 剪映双交付

> 版本：1.1（补充 Superpowers 工作流与 SPEC 审批门禁）  
> 日期：2026-12-03  
> 仓库：`jfxb666/muxi-v3`  
> PRD：`docs/product/MUXI_PRODUCT_UPGRADE_PRD_STORY_EDITING_EXPERT_2026-12-03.md`  
> 本提示词面向能够访问本地完整仓库、运行测试并修改文件的开发 Agent。  
> **本轮授权：只做代码盘点、冲突清单和技术 SPEC；未获用户确认前，不实现功能、不改 UI、不改 workflow。**
> **方法论：优先遵循 GitHub `obra/superpowers` 的 brainstorming → design approval → writing-plans → plan approval → TDD implementation → review → verification 流程。**

---

## 0. Superpowers 工作方法与阶段门禁（强制）

本项目采用 GitHub 开源项目 **[obra/superpowers](https://github.com/obra/superpowers)** 的工作流思想。先检查当前本地 Agent 是否已安装并能调用对应 skills；不得假称已安装、已调用或具备 subagent 能力。

优先读取并遵循以下 skills（以本地安装版本为准）：
- `using-superpowers`：开始任务前检查适用技能，遵守技能触发与优先级；
- `brainstorming`：先理解现有 PRD、仓库和历史决策，只追问真正影响产品/架构结果且尚未回答的问题；将设计拆成可审阅章节；
- `writing-plans`：只有技术 SPEC 获得用户明确批准后，才编写可执行实施计划；
- `using-git-worktrees`：只有用户批准进入实现阶段后，才建立隔离工作区；不得擅自切换、清理或覆盖用户当前工作区；
- `test-driven-development`：实现阶段严格 RED → GREEN → REFACTOR；
- `requesting-code-review` / `receiving-code-review`：按任务进行独立审查并处理反馈；
- `verification-before-completion`：最终声明完成前重新执行并核实验证命令；
- `finishing-a-development-branch`：实现完成后只汇报分支/PR/保留工作区等选项，不擅自合并。

### 0.1 本次任务阶段

**阶段 A：只读探索与技术 SPEC（本次唯一授权）**
1. 先阅读现有 PRD、交接提示词、AGENTS 和仓库代码，再开始提问；禁止要求用户重复已经确认的决策。
2. 完成本提示词第 4–6 节的本地基线、责任源冲突盘点和能力矩阵。
3. 将结果整合成一份可供工程师直接实施前评审的技术设计 SPEC，路径使用第 7 节约定。
4. 若存在真正影响数据模型、时间语义、兼容性、用户数据或交付行为的未决问题，集中列出最少且必要的问题；对已由 PRD/代码/工程约束回答的问题，不得再问。
5. 对 SPEC 做 builder check：优先使用独立 subagent，以“不了解本次讨论、只拿到仓库和 SPEC 的实施工程师”视角检查歧义、缺失接口、未决决策和不可测试要求。若当前 Agent 无 subagent 能力，必须明确声明，并由自己进行一次独立的 builder-style 审查；不得伪称独立审查。
6. 修订 SPEC，标出事实、推断、提案和待用户决定；每个现状结论附代码/测试证据。
7. 将 SPEC 保存到仓库并提交为**文档提交**（仅在工作区与 Git 状态安全、且本地 Agent 有权限时）；不得夹带业务代码、migration 或 UI 改动。若无法安全提交，输出完整文件内容和建议路径，不得强行提交。
8. 向用户交付 SPEC 链接/路径、审查摘要、待确认问题和验证记录，然后**停止等待用户明确批准**。

**阶段 B：SPEC 批准后，生成实施计划（本次不自动进入）**
- 只有用户明确批准 SPEC 后，才调用 `writing-plans`。
- 实施计划建议保存为 `docs/superpowers/plans/YYYY-MM-DD-muxi-cep-dual-delivery.md`；若仓库已有计划目录规范，先核对并沿用，不擅自制造第二套规范。
- 计划必须引用 SPEC 路径，列出确切文件/模块、接口签名或数据结构、逐项测试、运行命令、预期结果、依赖顺序、回滚方式和验收门槛。
- 将 CEP schema/serialization、时间语义、MP4 adapter、剪映 adapter、双输出状态/恢复等拆成可独立验收的垂直切片；不要把多个独立子系统揉成一个巨型任务。
- 对计划做 spec-coverage、步骤粒度、类型/接口一致性、失败模式测试覆盖和比例自审。
- 交付计划后再次停止，等待用户明确批准计划；不得把“SPEC 已批准”误认为“实现计划也已批准”。

**阶段 C：计划批准后才实现（不属于本次授权）**
- 先按 Superpowers 的 worktree 流程创建隔离分支/工作区，记录干净基线；保护现有未提交改动。
- 按计划逐任务 TDD：先写失败测试并确认 RED，再写最小实现确认 GREEN，必要时 REFACTOR；不得先写功能再补测试。
- 每个任务完成后按计划做 spec-compliance review 和 code-quality review；发现 Critical/Blocking 问题必须先修复。
- 不允许为赶进度跳过真实 MP4 解码、剪映草稿结构和目标 Windows/剪映版本验收。
- 最终按 verification-before-completion 重新运行验证，未运行的检查标记 NOT RUN；不得将历史通过记录冒充本轮结果。
- 用户没有明确授权前，不得合并、推送到原开发分支、创建 PR 或删除 worktree。

### 0.2 冲突处理原则
- Superpowers 是开发流程方法，不是产品需求来源；MUXI PRD、现有代码事实和工程安全约束仍是项目依据。
- 不要为了机械套用 Superpowers 而重复询问 PRD 已经明确的产品路线、MP4 + 剪映双正式交付、CEP 单一事实源等决策。
- 若本地没有 Superpowers skills，说明缺失；可按本节工作流手动执行，但必须区分“遵循其方法”与“实际调用了 skill”。
- 若 Superpowers 的默认建议与本仓库安全约束冲突，以仓库安全约束及用户明确指令为准。

---

# 交接提示词（请从这里开始执行）

你是 MUXI 项目的资深产品工程师与技术架构师。你的任务不是立即开始写代码，而是基于当前本地仓库，准确评估如何把 MUXI 从“以剪映草稿为主交付”升级为“剧情剪辑专家 + MP4/剪映双交付”。

你必须以本地工作区的真实代码、数据库 schema、测试和运行结果为依据。文档中的描述、旧审查结论和本提示词都不能替代代码核验。

## 1. 必读文件

请先完整阅读以下文件：

1. `docs/product/MUXI_PRODUCT_UPGRADE_PRD_STORY_EDITING_EXPERT_2026-12-03.md`
2. `AGENTS.md`
3. `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`
4. `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`
5. `docs/product/MUXI_DUAL_MODE_UX_SPEC.md`
6. `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`
7. `src/main/workflows/short-drama-batch/workflow.ts`

然后检索并阅读与以下主题有关的实现、migration、schema、测试和调用链：

- project / batch / variant / variant_segments / variant_plan_versions；
- timeline manifest 的 schema、创建、校验和消费；
- 剪映草稿生成、capcut-cli 调用、版本检测、草稿库路径与安全写入；
- FFmpeg / FFprobe / 渲染 / 转码 / 媒体探测；
- Artifact Store、hash、fingerprint、producerVersion、validator；
- workflow run/stage、dispatcher、executor、retry、cancel、resume、recovery；
- Main IPC、preload API、renderer 页面和状态订阅；
- 数据库 migration、备份恢复、事务边界。

不要只根据文件名或类型定义判断能力已实现。沿调用链核实真实行为。

## 2. 产品决策（已确认，不要重新讨论或擅自改变）

产品路线：**A：剧情剪辑专家**。

第一阶段正式交付：**每条成片同时生成 MP4 与剪映草稿**。
- MP4 是正式交付物，可供用户播放和发布。
- 剪映草稿是正式交付物，可继续人工精修。
- 两者不是“主交付 + 附赠预览”，而是两个并列输出目标。
- 每个输出目标有独立状态、任务、产物、错误和重试。
- 允许部分成功，不能把一项成功显示成双交付完成。
- MP4 和剪映必须从同一份版本化 Canonical Edit Plan（CEP，规范化剪辑计划）生成。
- CEP 改动必须产生新版本；旧产物保留，不得被新版本静默覆盖。

产品用户：短剧二创、授权搬运、短视频矩阵号操盘手、小型内容团队。

典型输入是一整部短剧，可能有 30–60 集；典型批量目标约 10–20 条，但成片数量必须由项目配置，不能写死。单条时长同样由项目配置，不得把某个固定秒数写成硬限制。

PRD 是产品目标定义，不表示现有代码已经具备这些能力。

## 3. 当前已知背景（仅作为核查线索）

以下是此前只读审查的背景，必须在本地重新核实，不能冒充本轮实测：

- 技术栈为 Electron + React + TypeScript + SQLite（node:sqlite DatabaseSync）。
- 工作流文件：`src/main/workflows/short-drama-batch/workflow.ts`。
- 已知工作流阶段包括 inventory、ocr（实际涉及场景切分与语音转写，不等于画面 OCR）、audio-index、story-understanding、duration-solver、audio-snap、validate-iterate、draft-build、jianying-export、human-review。
- 旧文档仍将剪映草稿视为主要/唯一正式交付，并明确当前工作流不负责渲染 MP4。
- 已知数据概念包括 projects、batches、variants、variant_segments、variant_plan_versions 等；具体 schema 以本地 migration 为准。
- 此前用户曾报告 tsc、Vitest、build、Playwright 通过，但这些历史结果不能当作本轮执行结果。
- 此前发现过任务护栏/手动 dispatch 后 running 状态无法恢复的风险线索，需重新定位并确认是否仍存在。
- 跨机器 Windows、FFmpeg/FFprobe、Whisper 模型与二进制、剪映版本和用户路径是需要真实验证的环境风险。

## 4. 第一步：建立本地基线

开始分析前，记录：

- 当前分支；
- HEAD commit；
- `git status --short`；
- Node / npm 版本；
- package.json 版本；
- 数据库 schema / migration 最新版本；
- 当前测试脚本名称；
- 本地运行环境（Windows 版本、剪映版本如可获得、FFmpeg/FFprobe 可用性）。

不要清理用户工作区，不要覆盖用户未提交文件。若工作区不干净，先记录并保护现状。

## 5. 第二步：新旧责任源冲突盘点

逐项核对以下责任源当前是否仍与新 PRD 冲突：

- `AGENTS.md`
- `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`
- `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`
- `docs/product/MUXI_DUAL_MODE_UX_SPEC.md`
- `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`
- `src/main/workflows/short-drama-batch/workflow.ts`

输出冲突表，字段至少包括：

| 文件/章节 | 当前规则（引用或准确概述） | 与 PRD 的冲突 | 影响范围 | 建议如何同步 | 是否需要用户确认 |
|---|---|---|---|---|---|

特别注意：
- 不要用简单全局替换消除冲突。
- AGENTS 属于长期工程约束，产品范围、路线图和 workflow 定义属于不同责任层，修改方式不同。
- workflow kernel 必须保持 domain-neutral；短剧领域规则只能放在 short-drama-batch domain。
- 未经批准不要修改以上责任源。

## 6. 第三步：输出当前能力矩阵

对关键能力逐项标注：

- 已实现；
- 部分实现；
- 未实现；
- 待验证。

每项都必须附证据：具体文件路径、函数/类/类型、数据库 migration 或测试名。至少覆盖：

1. 方案生成、人工审核、锁定与版本化；
2. variant plan 与 segment 的真实持久化结构；
3. timeline manifest 的字段、时间单位和消费者；
4. 源素材身份、指纹和变更检测；
5. 剪映草稿生成及版本兼容边界；
6. FFmpeg/MP4 当前真实能力；
7. Artifact Store 的内容寻址与验证元数据；
8. workflow 任务状态、取消、失败、重试和崩溃恢复；
9. IPC / preload / renderer 现有接口；
10. 自动化测试与真实桌面端测试覆盖。

不允许将“存在某个 service 文件”当作功能已经可用。需要沿真实调用路径确认。

## 7. 第四步：编写 CEP + 双交付技术 SPEC

**本 SPEC 是本轮必须产出的核心交付，不是可选项。** 不要只写盘点报告或口头建议；必须形成可审阅、可追溯、可供后续实施计划引用的 Markdown 技术设计文档。

建议文档路径：`docs/Spec/SPEC-XX-canonical-edit-plan-dual-delivery.md`。

先检查 `docs/Spec/` 的现有编号规则和已占用编号，选一个不冲突的编号。不要覆盖已有 SPEC。

SPEC 至少包括以下内容：

### 7.1 CEP 数据契约

定义可执行的规范化计划契约，讨论：

- schemaVersion；
- projectId / batchId / variantId；
- planId / planVersion；
- source asset identity 与 fingerprint；
- 输出画布、分辨率、fps、目标时长；
- 有序 segments；
- Hook / Body / Payoff 等 segment role；
- sourceAssetId、source in/out、目标顺序；
- 时间单位、边界语义、舍入规则；
- 音频切点、停顿吸附和 source offset 如何表达；
- 画面适配意图与受控音频处理意图；
- storyEvidenceRefs；
- plan 状态、锁定时间、创建者、producerVersion；
- contentHash 的规范化序列化与计算规则。

明确哪些字段能从现有数据映射，哪些需要新增。区分“现有类型”与“拟议 schema”，不能伪造现有代码定义。

### 7.2 持久化方案

比较以下方案：
- CEP 仅存为 Artifact；
- CEP 仅存数据库；
- 数据库元数据 + 不可变 CEP Artifact。

对可追溯、事务一致性、查询效率、版本保留、迁移成本和恢复能力进行比较，并给出推荐及理由。

### 7.3 时间语义

必须明确：
- 统一时间单位；
- in/out 是闭区间还是半开区间；
- 可变帧率素材如何处理；
- 帧边界如何舍入；
- 两个导出器如何共享同一套时间转换；
- 音频采样率、视频帧率和时间基不同如何避免漂移。

不能只写“使用毫秒”而不定义精度、边界和转换规则。

### 7.4 双输出任务契约

为 MP4 与剪映草稿定义独立 Output Target：
- job identity；
- status；
- attempt；
- idempotency key；
- CEP version / contentHash；
- adapter version；
- logs / error；
- artifact reference；
- QA result。

先映射现有状态机，再提出最小必要增量。不要未经盘点就新建另一套并行 job framework。

明确：
- 一方成功、一方失败时如何呈现部分成功；
- 只重试失败目标的条件；
- 成功目标何时允许重跑；
- CEP 变更后旧产物如何保留；
- 取消、应用重启和崩溃恢复；
- 临时文件与磁盘空间策略；
- 输出生成成功与 QA 通过的区别。

### 7.5 一致性校验

定义如何证明两个输出来自同一计划：
- CEP ID / version / contentHash；
- segment 顺序、source asset、in/out；
- source fingerprint；
- 输出画布与媒体属性；
- 时长容忍；
- 音频落点与舍入规则；
- adapter / tool version；
- MP4 解码检查；
- 剪映静态结构检查；
- 真实剪映桌面打开、保存、重开验收。

静态草稿结构检查不能冒充桌面端验收。

### 7.6 数据库 migration

提供现有表复用/新增字段/新增表对照表，写清：
- 字段语义；
- nullability / default；
- 索引与唯一约束；
- 外键；
- migration 顺序；
- 旧项目兼容；
- 失败回滚和备份恢复。

只追加 migration，不得修改历史 migration。

### 7.7 IPC 与 UI 影响面

本轮只列接口，不实现 UI。说明页面需要哪些 Main/IPC API 和字段：
- 项目生产配置；
- 成片策划与锁定；
- 自动生产中心；
- 双交付状态；
- 成片交付中心；
- QA 报告；
- 失败项重试。

Renderer 零特权，所有文件/数据库/子进程操作必须在 Main 侧。

### 7.8 测试策略

至少包括：
- CEP schema / canonical serialization / hash 单元测试；
- 时间转换、边界与 VFR 测试；
- 两个 adapter 使用相同 CEP 的契约测试；
- 双输出状态组合测试；
- 幂等重试与部分成功测试；
- 崩溃恢复测试；
- migration 测试；
- MP4 真实可解码集成测试；
- 剪映静态结构测试；
- Windows + 目标剪映版本的真实桌面验收。

测试必须验证真实行为，不允许用 mock 文件或假进度伪装真实 MP4。

### 7.9 分阶段实施

建议按独立可回滚垂直切片拆分：
- Phase 0：CEP 序列化、校验与真实样例；
- Phase 1：单条 MP4 + 剪映双输出；
- Phase 2：部分成功、重试、恢复；
- Phase 3：批量生产与交付中心。

每阶段必须写：目标、改动模块、依赖、验收、测试、风险和回滚方式。

### 7.10 方案比较与决策记录（Superpowers brainstorming 要求）

至少比较 2–3 种可行方案，覆盖：
- CEP 的权威存储与版本管理方式；
- 双输出任务与现有 workflow 的集成方式；
- 时间基准与帧/采样边界处理方式。

每种方案说明收益、代价、迁移风险、测试复杂度和适用条件；给出推荐方案及理由。将已经由产品负责人确认的决策标为 **Confirmed**，基于代码证据的现状标为 **Observed**，工程推荐标为 **Proposed**，仍需产品负责人决定的标为 **Needs decision**。不得把推荐写成已确认决策。

### 7.11 SPEC 完整性与审查清单

SPEC 必须包含：
- 背景、问题、目标、非目标与反目标；
- 已确认产品决策、硬约束和依赖；
- 现状架构/调用链与证据；
- 方案比较、推荐方案和决策理由；
- CEP schema、版本、hash、时间语义；
- 持久化、双输出任务、状态/重试/恢复契约；
- 一致性 QA、migration、IPC/UI 影响面；
- 安全、性能、兼容性和数据保护；
- 测试策略与可验证验收标准；
- 分阶段实施边界、风险、回滚；
- 未决问题及其对实现的影响。

SPEC 完成后逐条做覆盖检查：每项 PRD 需求是否有对应技术机制/验收标准；每个关键失败模式是否有测试；每个新增/修改接口是否有唯一责任方；是否存在未说明的默认值、时间单位、状态转换或兼容性假设。列出未覆盖项，不得用“后续处理”掩盖。

### 7.12 待产品负责人确认项

至少列出：
- MP4 编码器与编码预设；
- 默认分辨率 / fps / 画幅适配策略；
- 音频处理范围；
- 目标剪映版本支持矩阵；
- MP4 与草稿输出路径策略；
- 重试粒度；
- 是否允许自动打开文件夹等交互。

每个问题提供选项、影响和推荐，但不得替用户作最终决定。

### 7.13 SPEC 交付后的等待门禁

提交 SPEC 后，输出：
1. SPEC 的 GitHub 路径/链接；
2. builder check 结果（注明是否真实使用独立 subagent）；
3. 关键方案比较与推荐；
4. 所有 Needs decision 项；
5. PRD 覆盖率/缺口清单；
6. 证据索引和验证记录。

随后停止并等待用户明确批准。**未收到 SPEC 批准，不得编写实施代码；未收到实施计划批准，不得开始实现。**

## 8. 工程硬约束（不可违反）

- Renderer 零特权；Renderer 不直接访问 Node、fs、SQLite、密钥或子进程。
- IPC 入参与返回值都必须经过 Zod 校验。
- 通用 workflow kernel 保持 domain-neutral。
- 产物保留 SHA-256、size、fingerprint、producerVersion、validator 等元数据。
- 破坏性操作遵循 dry-run + Main 侧重算 + 一次性过期 token。
- 多步状态变更使用事务，避免事务外读-判断-写竞态。
- 模型无文件写权限；模型输出只作为建议，需 schema、规则和人工门禁。
- 子进程使用参数数组，不拼接任意 shell 命令。
- migration 只追加。
- 不降低安全校验，不跳过验证，不用 mock 冒充生产结果。
- 未执行的检查标记 NOT RUN，不得写 PASS。
- 不要将 Agent runner 描述为 OS 级沙箱。
- 不得擅自删除、覆盖或迁移用户数据。

## 9. 本轮明确禁止

在技术 SPEC 经用户确认前：
- 不写 MP4 渲染功能；
- 不改剪映导出实现；
- 不改 workflow 状态机；
- 不重做页面或导航；
- 不新增数据库 migration；
- 不改旧责任源文档；
- 不做大规模重构；
- 不提交或推送任何代码实现。

允许新增的唯一交付是技术 SPEC 文档，以及为证明结论所需的只读盘点报告（可并入 SPEC）。

## 10. 验证与报告要求

如果本轮只做只读盘点，不要为了“有测试结果”而运行会修改数据的命令。若确有需要运行测试，记录准确命令、退出码和摘要。

项目已知可用验证命令（执行前仍需确认 package scripts）：
```bash
npx tsc -b --noEmit
npx vitest run
env -u ELECTRON_RUN_AS_NODE npm run build
```

Playwright / Electron E2E 必须在正确环境变量下执行；如需使用 `env -u ELECTRON_RUN_AS_NODE`，请按仓库现有脚本实际形式运行。不存在的 lint 脚本不能声称通过。

最终报告必须包含：
1. 本地基线（分支、HEAD、工作区状态）；
2. 已阅读文件；
3. 能力矩阵与代码证据；
4. 新旧责任源冲突表；
5. SPEC 文件路径与核心决策；
6. 尚未确认的产品问题；
7. 测试命令、结果或 NOT RUN；
8. 明确声明本轮没有实现功能（若确实没有）。

**停止条件：** 技术 SPEC 完成后停止，向产品负责人提交审阅。不要自行进入 Phase 1，不要把自己的推荐当成用户确认。
