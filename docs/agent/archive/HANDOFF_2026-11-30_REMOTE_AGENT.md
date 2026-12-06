# MUXI v3 交接说明（给另一台电脑的 Agent）

- 生成时间：2026-11-30
- 生成机器：`D:\zcode workspace\muxi -v3\muxi-v3`（Windows，剪映 11.8 真机）
- 目标读者：另一台电脑上的本地 Agent（以及给它下达任务的人）
- 配套提示词：`docs/agent/PROMPT_2026-11-30_REMOTE_AGENT.md`（可直接整段粘贴给 Agent）

---

## 1. 你要接手的是什么

MUXI 是一个 Electron 桌面应用，输入是短剧原素材（每集一个 mp4），输出是**剪映草稿**（不是 MUXI 自己渲染的 MP4）。核心链路：

```
素材扫描 → 转写/剧情事件 → 变体策划（连续区间） → 人工校正 → 剪映草稿装配 → 交付
```

本次交接包含两块东西：

1. **分支上的 14 个提交**（代码 + 文档 + 验收证据）；
2. **一份 `git bundle`**（`muxi-handoff-2026-11-30.bundle`），不需要网络即可完整取到这些提交。

---

## 2. 代码从哪来（三种方式，任选）

前提：本地已经有一个能读到提交 `a6da4939ad22bd289f52bf567bbdde8746083c12`（PR #4 head）的仓库。

### 方式 A：bundle（推荐，无需任何网络与凭据）

```bash
git fetch "D:/path/to/muxi-handoff-2026-11-30.bundle" fix/muxi-review-remediations-v1:fix/muxi-review-remediations-v1
git switch fix/muxi-review-remediations-v1
git log --oneline -14
```

bundle 的 prerequisite 就是 `a6da493`。如果本地没有这个提交，先 `git fetch origin` 拉一次（远端 `origin` 是 `https://github.com/jfxb666/muxi-v3.git`，**私有仓库**）。

### 方式 B：等原机器推送后直接 fetch

原机器已完成提交但**尚未推送成功**（原因见 §9）。推送成功后：

```bash
git fetch origin fix/muxi-review-remediations-v1
git switch --track origin/fix/muxi-review-remediations-v1
```

### 方式 C：原机器导出 patch

```bash
git format-patch a6da493..fix/muxi-review-remediations-v1 -o patches/
# 目标机：git am patches/*.patch
```

---

## 3. 分支现状（2026-11-30 实测）

| 项 | 值 |
| --- | --- |
| 当前分支 | `fix/muxi-review-remediations-v1`（**无 upstream**） |
| HEAD | 交接时 `ed78e6ab…`（14 个提交）；本交接文档自身追加为第 15 个提交，实际哈希以 `git log -1` 为准 |
| 上游基线 | `a6da4939ad22bd289f52bf567bbdde8746083c12`（PR #4 head，base `feat/agent-workbench-v0.3`） |
| 领先提交数 | 15（含本交接文档） |
| 工作区 | 干净 |

14 个提交（从旧到新）：

| 提交 | 内容 |
| --- | --- |
| `12c17b5` | 关闭上一轮 v3 handoff review 的 P0–P2 问题 |
| `2fc9ed4` | 一个批次装配成一个剪映工程，每个变体一条时间线 |
| `95fdee9` | 记录多时间线布局验证结果与桌面端剩余门禁 |
| `2019481` | 清理 P3 遗留（用量保留、capcut-cli 上限、renderer 分包、剪映 11.x 评估） |
| `6d8af50` | 记录历史验收证据的勘误 |
| `02f1e1c` | `.gitignore` 忽略本地构建产物与探针临时目录 |
| `ad20f7d` | e2e 纳入 typecheck 并修掉 10 处存量类型错误、重写过期的 backup 用例 |
| `187e253` | CI 触发分支扩展到 `main` / `feat/**` / `fix/**` / `codex/**` |
| `ab21b9a` | `AGENTS.md` 重写、建立项目台账与 `docs/Spec/`、旧路线图降级 |
| `00a931c` | 审计报告与 SPEC-01/01b/02/03/09 的验收证据 |
| `9f10c4f` | 打包页不再宣称"剪映叠加轨道仍未接入" |
| `3063bdc` | **连续成片模型**（本轮最大的功能改动，见 §5） |
| `ff69ea6` | 记录 v4 验收草稿（去掉伪造片尾） |
| `ed78e6a` | 记录用户 2026-11-27 的剪映 11.x 真机投放笔记 |

---

## 4. 环境准备（Windows）

原机器实测环境：

| 组件 | 版本 / 路径 |
| --- | --- |
| Node.js | v24.21.0（CI 使用 Node 22，两者都能跑） |
| npm | 11.19.0 |
| Git | 2.56.0.windows.2（`core.autocrlf = true`，提交时会有 LF→CRLF 警告，属正常） |
| ffmpeg / ffprobe | `C:/Users/Administrator/Downloads/ffmpeg-install/ffmpeg-9.0.1-essentials_build/bin`（不加入 PATH 时，`MUXI` 会用默认的 `ffprobe`；探针脚本直接写死该路径） |
| capcut-cli | `node_modules/capcut-cli` 0.36.0（`bin: capcut → dist/index.js`） |
| 剪映 | 11.8.0（专业版），草稿库 `C:/Users/Administrator/AppData/Local/JianyingPro/User Data/Projects/com.lveditor.draft` |
| 素材 | `D:/原素材/0910/我在侯府当甩手掌柜`（100 集 `1.mp4 … 100.mp4`，1080×1920，带音轨） |

安装依赖：

```bash
npm ci
```

> 注意：本仓库某些脚本依赖 ESM 动态 import `.ts`，Node 24 会打印 `MODULE_TYPELESS_PACKAGE_JSON` 警告，属正常。

---

## 5. 这一轮已经做完的事（勿重复做）

### 5.1 连续成片模型（SPEC-09，核心功能）

**问题**：旧的策划器把成片当成"钩子片段 + 若干高光片段 + 结尾片段"来拼，中间会被剪断，剧情断断续续。

**现在的模型**：一个变体 = **一段连续的源素材区间**。给定起点（某集某毫秒）与终点（另一集某毫秒），中间整集原样播完，只在头尾裁切。

关键文件：

- `src/main/services/continuous-range.ts`（新）
  - `loadProjectSeries(db, projectId)`：项目素材按集序排好（只有**全部**素材都有 `story_events.episode_order` 时才按集序，否则退回文件名自然序——这条规则来自 P0-6）
  - `expandContinuousRange(series, start, end)`：起点→终点展开成段序列
  - `expandToDuration(series, start, targetMs)`：从起点向后铺满目标时长
  - `checkContinuousSegments(segments, series)`：连续性硬校验（跳集、中间截断、重复素材）
- `src/main/services/story-batch-planner.ts`：剧情线策划改走 `expandContinuousRange`
- `src/main/services/batch-service.ts`：`buildComposition(...)` 改走 `expandToDuration`
- `src/main/database/migrations.ts`：**schema v26** `variant_segment_assets` —— `variant_segments.candidate_id` 改为可空、新增 `asset_id`（中间整集段不属于任何高光候选）
- 读取方统一改为 `LEFT JOIN candidates` + `COALESCE(vs.asset_id, c.asset_id)`：`plan-service.ts`、`render-service.ts`、`report-service.ts`、`task-service.ts`、`variant-validator.ts`、`backup-service.ts`
- `src/main/ai/evidence-logic.ts`：新增证据状态 `"continuous"`（中间整集段来自原片，不需要模型证据）
- 渲染层 `src/renderer/src/pages/CompositionPage.tsx` 与 IPC `register-ipc.ts` 支持"无候选段"（`candidateId: null` + `assetId`）

### 5.2 文档治理（SPEC-02）

- `AGENTS.md` 重写：删掉 4 个不存在的 `05_/06_/07_/08_` 目录引用；修正"这是文档包不是代码库"的错误定位；核心链路以**剪映草稿交付**结尾
- 新建 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`：**唯一状态台账**（里程碑 M0–M7、SPEC 队列、待决策项）
- 旧 `MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md` 顶部加"已降级为历史归档"横幅
- 新建 `docs/Spec/`：`README.md` + `SPEC-01`、`SPEC-01b`、`SPEC-02`、`SPEC-03`、`SPEC-09`
- `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` 与 `docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md` 去掉写死的 HEAD / 分支 / 测试数，改为"开工时实测"

### 5.3 CI 与 e2e（SPEC-01 / 01b）

- `tsconfig.json` 的 `include` 加上 `e2e`，e2e 现在参与 typecheck
- CI 触发分支扩为 `main` / `feat/**` / `fix/**` / `codex/**`
- 重写 `e2e/backup.spec.ts`（旧用例还在等 `window.confirm`，C-01 改成应用内弹窗后必超时）
- `e2e/packaged-ipc.spec.ts` 的角色徽章断言改为按 tab 统计的 `0/3 已配置`

### 5.4 剪映真机验收（SPEC-03 / 09）

在真实草稿库里产出过 4 个草稿：`MUXI-ACC-20261128-v1`（断续，4 段拼接）、`v2`、`v3`（真实策划器产物，连续）、`v4`（去掉伪造片尾 + 角标式模板轨）。

v4 是当前应当复看的版本：

| 时间线 | 时长 | 轨道 |
| --- | --- | --- |
| 第8集身份线推进 → 第10集结尾 · 1 | 205.275 s | 主轨 3 段 + 模板 1 段 |
| 第3集反转切入 → 第5集结尾 · 2 | 217.072 s | 主轨 3 段 + 模板 1 段 |
| 第1集开场爆点 → 第3集结尾 · 3 | 247.325 s | 主轨 3 段 + 模板 1 段 |

证据：`docs/acceptance/2026-11-28-spec-09/ACCEPTANCE_REPORT.md`、`docs/acceptance/2026-11-28-spec-03/`。

---

## 6. 验证命令（原机器实测结果，2026-11-28）

```bash
unset ELECTRON_RUN_AS_NODE WORKBUDDY_AI_ELECTRON_BIN   # 见 §9 的坑

npx tsc -b --noEmit          # exit 0
npx vitest run               # 78 文件 / 488 用例全过（约 10–12 s）
npm run build                # 通过，entry 约 489 kB
npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs
MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts   # 4 passed
npx playwright test          # 全量 32 spec：约 103 passed / 2 failed（失败原因见下）
```

全量 e2e 的两处失败都不要"改产品"去迁就：

1. `e2e/packaged-ipc.spec.ts` 在不设 `MUXI_PACKAGED_DIR` 时会回落到仓库根的 `out/`，那里是 0.1.4–0.2.3 的旧安装产物，守卫会报"打包产物早于 dist/main"。**守卫是对的**，设 `MUXI_PACKAGED_DIR=out-ci` 即可。
2. e2e 会把截图直接写进受版本控制的 `docs/*-screenshots/` 与 `docs/p0-*.png`，跑完记得复原：

```bash
git status --porcelain | awk '$1=="M" && ($2 ~ /\.png$/ || $2 ~ /\.jpg$/) {print $2}' | xargs -0 git checkout --
```

---

## 7. 已知问题与优先级（接手时不要重新发现一遍）

| 编号 | 级别 | 状态 | 说明 |
| --- | --- | --- | --- |
| P0-5 | P0（阻塞"应用内导出"） | OPEN | 本机剪映 11.8 被 capcut-cli 判为 `known-broken`，应用内导出会在选模板阶段被 `version-boundary` 拒绝（`jianying-adapter.ts:450,551-556`）。用户已明确"暂不导出、能跟随本机版本最好"，故未强改 |
| P0-6 | P0 | 已修（2026-11-28） | 集序排序把"跳集"伪装成连续：只有 6 集有剧情事件时，`episode_order` 排序把 `1,3,8,10,12,2,…` 当成序列 |
| P1-10 | P1 | OPEN | 变体标题尾部带 `· 1/2/3` 分数序号，界面上显得吵 |
| P1-8 | P1 | 已修 | 打包页文案曾称"剪映叠加轨道仍待接入"，与适配器实际行为矛盾 |
| P2-7 | P2 | OPEN | e2e 写脏受控截图目录（见 §6 复原命令） |
| P2-9 | P2 | OPEN | `docs/release-readiness-2026-11-20.md` 与 `docs/design-reference/muxi-v3/…原理说明.md` 仍引用不存在的 `05_/06_/07_/08_` 目录 |

完整清单：`docs/acceptance/2026-11-28-baseline-audit/AUDIT_REPORT.md`（§7 与 §12）。

---

## 8. 下一步该做什么（按优先级）

**首选：SPEC-05 策划质量量化**——现在"连续性"已经成立，但"好看"没有度量。要做的是：

1. 定义可量化的指标：开场 3 秒是否有强冲突/悬念、结尾是否留钩子、变体之间差异度、单位时长信息密度；
2. 用现有 `variants` / `variant_segments` / `story_events` 数据算出基线分布；
3. 把指标接进策划器打分（`story-batch-planner.ts` 的排序与 `variant-similarity.ts`）；
4. 产出"同一批素材、加指标前后"的对比证据。

**次选：SPEC-04 剧情知识人工校正**——如果用户愿意手动标"哪一集哪个时间点收得住"，把标注入口做扎实，策划器就能用真人判定替代启发式。

**待批准：SPEC-06 文档归档 / SPEC-07 提示词合并**——涉及移动大量历史文档，必须用户点头。

**不要做**：发布候选（M7）、剪映 `register --apply`（会改用户草稿索引）、任何真实付费模型调用（除非用户明确授权）。

---

## 9. 坑（原机器踩过的，别再踩）

1. **`ELECTRON_RUN_AS_NODE=1`**：某些环境（WorkBuddy 之类）会注入这个变量，导致 `MUXI.exe` 以纯 Node 运行，打包冒烟全红（`bad option: --remote-debugging-port=0`）。跑 Electron / 打包 e2e 前必须 `unset`。
2. **不要用 `MUXI.exe --version` 探测版本**：Electron 会忽略未知参数并真的启动应用，命令会挂住。
3. **剪映打开过的草稿会被加密**：`draft_content.json` / `draft_meta_info.json` 变成非 JSON（首字节 `9eE6/…`）。要再生成，必须**新建草稿名**，不能原地改写。
4. **crash 后的 `Timelines/` 空目录**：`assembleMultiTimelineDraft` 之前失败会留下空 `Timelines/`，重跑前先删干净。
5. **ESM 动态 import 绝对路径**：报 `Received protocol 'd:'`，要用 `pathToFileURL(...).href`。
6. **本机没有 `python`**：批量文本改写用 `node -e` 或写 `.mjs` 脚本。
7. **仓库 `.ts` 文件是 CRLF**：用 `node` 做锚点替换时先把 `\r\n` 归一成 `\n`，写回时再转回来。
8. **`git ls-remote` 在这台机器上会挂**：仓库私有，凭据走 Windows 凭据管理器（GCM 会弹窗）；非交互场景请 `GIT_TERMINAL_PROMPT=0 git -c credential.helper= ...` 让它快速失败，而不是等 3 分钟。

---

## 10. 硬约束（必须遵守）

- **不要**修改 `main`、**不要**合并 PR、**不要** force-push、**不要** `git clean` / `git reset --hard`。
- **不要**覆盖他人未提交的修改；如果工作区有别人的改动，先问再动。
- 每轮只做一个工作包（一个 SPEC），做完给证据，不要顺手重构。
- 状态词只用四种：`PASS` / `FAIL` / `BLOCKED` / `NOT RUN`；**"CI 绿了"不等于"本机验收通过"**。
- 没有真机证据时写 `NOT RUN`，不要用"Moc/代码存在/Spike 可行"冒充交付完成。
- 生成的验收草稿放真实草稿库时，**不要**执行 `capcut register --apply`（会改用户索引），等剪映启动自行扫描。

---

## 11. 相关文档索引

| 文档 | 用途 |
| --- | --- |
| `AGENTS.md` | 入口与长期规则（含本地验证命令、状态词表、禁止事项） |
| `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` | **唯一状态台账**，里程碑与 SPEC 队列 |
| `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md` | 产品范围与缺口清单 |
| `docs/product/MUXI_DUAL_MODE_UX_SPEC.md` | 双模式 UX 规格 |
| `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` | 硬约束与工程纪律 |
| `docs/Spec/README.md` | 单任务 SPEC 的命名与填写约定 |
| `docs/Spec/SPEC-09-continuous-variant-model.md` | 连续成片模型的设计与验收 |
| `docs/acceptance/2026-11-28-baseline-audit/AUDIT_REPORT.md` | 完整审计报告（P0/P1/P2 全量） |
| `docs/agent/PROMPT_2026-11-30_REMOTE_AGENT.md` | 可直接粘贴给 Agent 的提示词 |
