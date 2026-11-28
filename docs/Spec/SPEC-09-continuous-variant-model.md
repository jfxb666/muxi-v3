# SPEC-09 — 连续成片模型（中间不剪，只选开头与结尾）

- 状态：**已实现 · 机器 PASS**（2026-11-28）；剪映人工验收 **NOT RUN**（待用户复看 `MUXI-ACC-20261128-v3`）
- 优先级：**P0**（产品正确性；当前模型产出的成片与用户要求的"原片连续"相反）
- 来源：用户 2026-11-28 首轮剪映人工验收反馈（`docs/acceptance/2026-11-28-spec-03/ACCEPTANCE_REPORT.md` §7）
- 关联：SPEC-03（验收发现）、M3（整组策划）、M4（剪映交付）

## 1. 问题（用户原话）

> 是存在了三个时间线，但是就是剪的不行，原片剧情断断续续，你裁剪了原片的内容，我都说了中间是不要剪辑的，原片多长就原来那样，你只要找出好看的开头结尾，帮我组成我想要时长和数量的成片就行。

这不是探针的随意发挥，而是**产品当前的真实模型**：

| 位置 | 现状 | 后果 |
| --- | --- | --- |
| `src/main/services/story-batch-planner.ts:284-290` | `segments = [hook, ...body, ending]` | 一条变体 = 3 段以上独立短片拼接 |
| `src/main/services/story-batch-planner.ts:86-103` | `combinationsForThread` 按"钩子 + 连续 body + 结尾"组合 | 中间内容只取被标为 body 的候选，其余全部丢弃 |
| `src/main/services/sample-service.ts:52-57` | 自动把每集三等分成"开场/中段/收尾"三个 clip | 从采样阶段就把一集切成三块，鼓励拼接 |
| `src/main/services/variant-validator.ts:82-140` | 只校验时长、重叠、素材边界 | **没有任何连续性约束**，拼接是合法的 |

验收草稿 `MUXI-ACC-20261128-v1` 正是照这个模型造的（每变体 4 段×12s），所以用户在剪映里看到的就是断续。

## 2. 目标模型

**一条成片 = 一段连续的源素材区间**，语义等同于"把原片从 A 点连续播到 B 点"：

1. 集内**不剪**：一旦进入某一集，该集从进入点播到离开点，中间不得跳过任何内容。
2. **可跨集**：允许按集序号顺序连续跨集（第 1 集尾 → 第 2 集头），跨集时中间各集必须**整集完整**播放。
3. **只裁首尾**：只有第一个区间的起点、最后一个区间的终点可以落在集中间。
4. 排序恒定：区间按集序号严格递增，不允许重排、闪回、倒叙（现有 `followsStoryOrder` 的排序约束保留）。
5. 时长与条数由批次参数决定：`batches.duration_min_sec` / `duration_max_sec` / `duration_tolerance_sec` / `target_count`。

一句话：**策划只决定"从哪开始、到哪结束"，不再决定"从中间挑哪几段"**。

## 3. 变更清单

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `src/main/services/story-batch-planner.ts` | `combinationsForThread(thread, minMs, maxMs, series)` 已改为"起点候选 × 终点候选 → `expandContinuousRange` → 按总时长过滤"；`followsStoryOrder` 与 body 滑窗整块删除；去重签名改为 `assetId:start-end` 串 |
| 2 | `src/main/services/story-batch-planner.ts` 落库段 | 已按 `plan.segments` 逐段落库：首段 `hook`、末段 `ending`、中间 `body`；中间整集段 `candidate_id = NULL`、只写 `asset_id`（schema v26 起 `candidate_id` 可空） |
| 3 | `src/main/services/variant-validator.ts` | 已接入 `checkContinuousSegments()`（`src/main/services/continuous-range.ts`）：跳集、未播到集尾、非从 0 开始、素材重复使用都报中文原因；候选审核/证据/复用检查对无候选段跳过，片段上限由 8 放宽到 40 |
| 4 | `src/main/services/variant-similarity.ts` | 相似度按区间重叠计算（已按 segment 区间算，确认 `dedupe_threshold` 语义仍成立） |
| 5 | `src/main/ai/*` 策划提示词 | **未改**：故事批次策划是确定性算法（`story-batch-planner`），不经过模型提示词；模型只产出候选高光 |
| 6 | `src/renderer/src/pages/CompositionPage.tsx` | 片段 `candidateId` 改为可空并携带 `assetId`；无候选段显示"片段 #N · 连续整集"，预览用素材本身 |

## 4. 验收标准

- [x] 单元测试：`tests/continuous-range.test.ts`（9 例，覆盖同集/跨集/倒序/铺满/断裂/跳集/重复）+ `tests/batch-continuous-plan.test.ts`（3 例，含真实 sqlite 走 `generateBatchPlan`）+ 重写后的 `tests/story-batch-planner.test.ts`（8 例）
- [x] `npx tsc -b --noEmit` exit 0（2026-11-28 18:0x 实测）
- [x] `npx vitest run` 全绿：**78 文件 / 488 用例**（2026-11-28 实测，10.7s）
- [x] 真实素材（`D:/原素材/0910/我在侯府当甩手掌柜` 100 集）走真实 `generateStoryBatchPlan` → 3 条连续成片（205.3s / 217.1s / 247.3s），装配后 `capcut lint --no-probe` = 0 错
- [ ] 生成新验收草稿（`MUXI-ACC-20261128-v3`，已生成）→ **等待用户在剪映里确认"剧情连续、没有跳"**

## 5. 已确认的设计前提（m00843）

1. **跨集连续**：允许（用户原话"肯定允许啊"），按集序、中间集完整。
2. 首批目标：用户给出"一般时长 2–5 分钟"，条数按批次 `target_count`；本次验收取 3 条 × 205–247s。

## 6. 实现记录（2026-11-28）

| 文件 | 作用 |
| --- | --- |
| `src/main/services/continuous-range.ts` | `loadProjectSeries` / `indexSeries` / `expandContinuousRange` / `expandToDuration` / `checkContinuousSegments`，`EDGE_TOLERANCE_MS = 150` |
| `src/main/database/migrations.ts` v26 `variant_segment_assets` | `variant_segments.candidate_id` 改可空、新增 `asset_id`，旧行用子查询回填 |
| `src/main/services/batch-service.ts` | `buildComposition(seed, usable, batch, series)` 改为 `expandToDuration` 连续铺满；`listVariantSegments` / prior 组合身份统一为 `asset:<id>` |
| `src/main/services/plan-service.ts` | 片段 `candidateId` 可空 + `assetId`；上限 8 → 40 |
| `src/main/services/render-service.ts` / `report-service.ts` / `task-service.ts` / `backup-service.ts` | 全部改 `LEFT JOIN candidates` + `COALESCE(vs.asset_id, c.asset_id)` |
| `src/main/ai/evidence-logic.ts` | 证据状态新增 `continuous`（中间整集段不需要高光证据）并加入自动渲染白名单 |
| `src/main/workflows/short-drama-batch/executors.ts` | 无候选段只校验素材可用性与边界；交付包对中间素材不可用给出明确报错 |
| `src/renderer/src/pages/CompositionPage.tsx` + `preload` + `register-ipc.ts` | 保存/校验支持 `candidateId: null` + `assetId` |

## 7. 实现中发现并修复的缺陷

**P0-6 集序错乱导致"跳集"被误判为连续**：`loadProjectSeries` 原按 `(SELECT MIN(episode_order) ...)` 排序，把有剧情事件的集排在前面、没有事件的集全部挤到末尾。真实素材上只有 6 集有事件，于是顺序变成 `1, 3, 8, 10, 12, 2, 4, 5…`，`第 1 集 → 第 3 集` 被当成相邻，中间第 2 集整集被当成"跳过"却不报错。

修复：只有**全部**素材都有 `episode_order` 时才按它排序，否则整体退回文件名自然排序（`naturalCompare`）。回归测试见 `tests/batch-continuous-plan.test.ts` 的 `describe("series order")` 两个用例。
