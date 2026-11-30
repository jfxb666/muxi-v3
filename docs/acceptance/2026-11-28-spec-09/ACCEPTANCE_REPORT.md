# SPEC-09 验收报告 — 连续成片模型（中间不剪，只选开头与结尾）

- 日期：2026-11-28
- 规格：`docs/Spec/SPEC-09-continuous-variant-model.md`
- 用户反馈来源：`docs/acceptance/2026-11-28-spec-03/ACCEPTANCE_REPORT.md` §7（"原片剧情断断续续……中间是不要剪辑的"）
- 结论：**机器部分 PASS**；**剪映人工验收 NOT RUN**（等待用户复看 `MUXI-ACC-20261128-v3`）

## 1. 本轮要解决的问题

第一版验收草稿 `MUXI-ACC-20261128-v1` 的每个变体是 4 段 × 12 秒拼接，用户在剪映里看到剧情跳。根因不在探针，而在产品模型：`story-batch-planner.ts` 的 `segments = [hook, ...body, ending]` 与 `batch-service.ts` 的 anchor+companion 拼接都允许从中间抽段。

本轮把两条策划路径都改成**连续区间模型**：一条成片 = 从某个起点连续播到某个终点，集内不剪、跨集时中间整集完整、只有首尾可以落在集中间。

## 2. 代码改动

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `src/main/services/continuous-range.ts`（新增） | `loadProjectSeries` / `indexSeries` / `expandContinuousRange` / `expandToDuration` / `checkContinuousSegments`；`EDGE_TOLERANCE_MS = 150` |
| 2 | `src/main/database/migrations.ts` | v26 `variant_segment_assets`：`variant_segments.candidate_id` 改可空、新增 `asset_id`，旧行用子查询回填 |
| 3 | `src/main/services/story-batch-planner.ts` | `combinationsForThread(thread, minMs, maxMs, series)` 改为起点×终点 → 连续展开；删 `followsStoryOrder` 与 body 滑窗；去重签名改 `assetId:start-end` |
| 4 | `src/main/services/batch-service.ts` | `buildComposition(seed, usable, batch, series)` 用 `expandToDuration` 铺满目标时长；`listVariantSegments` / prior 组合身份统一 `asset:<id>` |
| 5 | `src/main/services/plan-service.ts` | 片段 `candidateId` 可空 + `assetId`；上限 8 → 40 |
| 6 | `render-service.ts` / `report-service.ts` / `task-service.ts` / `backup-service.ts` / `variant-validator.ts` | 全部 `LEFT JOIN candidates` + `COALESCE(vs.asset_id, c.asset_id)`；校验器接入连续性硬校验 |
| 7 | `src/main/ai/evidence-logic.ts` | 证据状态新增 `continuous`，并进自动渲染白名单 |
| 8 | `src/main/workflows/short-drama-batch/executors.ts` | 无候选段只校验素材可用性与边界；交付包对中间素材不可用明确报错 |
| 9 | `CompositionPage.tsx` / `preload/index.ts` / `register-ipc.ts` | 保存与校验支持 `candidateId: null` + `assetId` |

## 3. 实现中发现并修复的缺陷（P0-6）

`loadProjectSeries` 原按 `(SELECT MIN(e.episode_order) FROM story_events …)` 排序：有剧情事件的集排在前面，没有事件的集全部挤到末尾。真实素材上只有 6 集有事件，序列变成 `1, 3, 8, 10, 12, 2, 4, 5 …`，于是「第 1 集 → 第 3 集」被当成相邻，中间第 2 集整集被当成"跳过"却不报错——**连续性校验会被这个错序骗过**。

修复：只有全部素材都有 `episode_order` 时才按它排序，否则整体退回文件名自然排序。回归用例：`tests/batch-continuous-plan.test.ts` 的 `describe("series order")`。

## 4. 验证

| 项 | 命令 / 方法 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx tsc -b --noEmit` | **exit 0** |
| 单元测试 | `npx vitest run` | **78 文件 / 488 用例全过（10.7s）** |
| 新增用例 | `tests/continuous-range.test.ts`（9）、`tests/batch-continuous-plan.test.ts`（3）、`tests/story-batch-planner.test.ts`（重写 8） | 全绿 |
| 真实素材策划 | `tmp-spec-09/plan.cjs`（esbuild 打包真实 `generateStoryBatchPlan`，`node:sqlite` + electron 替身） | 3 条方案，`ok: true` |
| 草稿装配 | `tmp-spec-09/build.mjs`（capcut-cli 0.36.0 + `assembleMultiTimelineDraft`） | 结构校验全过，`capcut lint --no-probe` 0 错 |

## 5. 真实素材跑出来的三条成片

素材：`D:/原素材/0910/我在侯府当甩手掌柜`（100 集，每集 60–100 秒）。
批次参数：3 条、120–300 秒、容差 0、复用上限 3。

| 时间线 | 时长 | 内容（源集 → 源区间） |
| --- | --- | --- |
| 第1集开场爆点 → 第3集结尾 · 3 | **247.3s（4.1 分钟）** | 1.mp4 6.0s→91.45s（播到集尾）＋ 2.mp4 0→97.03s（整集）＋ 3.mp4 0→64.84s（从集头播到集尾） |
| 第3集反转切入 → 第5集结尾 · 2 | **217.1s（3.6 分钟）** | 3.mp4 5.0s→64.84s ＋ 4.mp4 0→92.76s ＋ 5.mp4 0→64.47s |
| 第8集身份线推进 → 第10集结尾 · 1 | **205.3s（3.4 分钟）** | 8.mp4 5.0s→66.33s ＋ 9.mp4 0→84.02s ＋ 10.mp4 0→59.92s |

三条都落在用户说的 2–5 分钟区间；每条都是"进哪一集就播到离开点"，中间没有抽段。轨道结构：主视频轨 3 段 + `MUXI 片尾 · …`（末尾 4.5s 独立轨）+ `MUXI 模板 · …`（覆盖全片）。

每条时间线比策划值短 0.45 秒：装配时每段末尾留 150ms 安全余量，避免取到编码尾帧。

## 6. 草稿与证据

- 草稿名：`MUXI-ACC-20261128-v3`
- 路径：`C:/Users/Administrator/AppData/Local/JianyingPro/User Data/Projects/com.lveditor.draft/MUXI-ACC-20261128-v3`
- 体积：33 个文件 / 301.4 MB；`mediaCopyBytes = 315,977,111`
- 主时间线：`5E1BB1A9-DEC8-4404-96DE-6F59AA22353A`；另两条 `930F927E-…`、`7AA4FC21-…`
- 证据：`evidence/result.json`、`evidence/plan.json`、`evidence/timeline_layout.json`、`evidence/project.json`、`evidence/timeline-{1,2,3}-tracks.json`

草稿索引 `root_meta_info.json`：验收前 141 条 → 现在 142 条，新增的是 `MUXI-ACC-20261128-v1`（用户打开 v1 时剪映自行注册）；**v3 尚未注册**，与上次 spike 草稿一样，预期剪映启动扫描时会自动进列表。

## 7. 待用户人工确认（在剪映里）

1. 列表里能看到 `MUXI-ACC-20261128-v3`（若没有，先完全退出剪映含托盘再重开）。
2. 三条时间线名称分别是 `第1集开场爆点 → 第3集结尾 · 3`、`第3集反转切入 → 第5集结尾 · 2`、`第8集身份线推进 → 第10集结尾 · 1`。
3. **剧情是否连续**：每条从头播到尾，集与集之间应该是"上一集演完直接接下一集开头"，中间没有任何抽段、没有闪回。
4. 片尾 `MUXI 片尾 · …` 在每条最后 4.5 秒；模板 `MUXI 模板 · …` 覆盖全片且在最上层。
5. 音频是否连续无爆音；保存关闭重开后是否仍完整。

## 8. 仍未解决 / 不在本轮范围

- **P0-5 剪映版本守卫（F1）**：产品内导出在本机剪映 11.8 上仍会被 `capcut-cli` 的 `version-boundary` 拒绝（`jianying-adapter.ts:450,551-556`），本轮草稿是探针加 `--force-write` 写出的。用户已明确"暂不导出、能跟随本机版本最好"，故不阻塞。
- 时间线标题里的 `· 1/2/3` 是策划器的变体序号（按分数排序），与时间线名本身不冲突；若觉得吵，可在 SPEC-05 里统一成"变体 01/02/03"。
- 质量（开场是否好看、结尾是否悬念）本轮没有量化，属 SPEC-05。

## 9. v4 修订：去掉伪造片尾，模板轨改为角落角标（2026-11-28）

用户复看 v3 后反馈（原文）：「这里没有十一集而且也没有很好的结尾，不连贯」。截图显示某条时间线尾部 `10.mp4 00:00:59:28` 之后紧跟一个 `12.mp4` 小片段。

**归因**：那个 `12.mp4 70–74.5s` 是探针自己伪造的「片尾」占位（从第 12 集截 4.5 秒），并非产品能力——产品的片尾轨道应当放用户提供的片尾素材。它接在第 10 集尾部，视觉上就像「第 11 集被跳过、直接跳到第 12 集」，而且没有任何叙事收束作用。

**v4 的改动（仅探针层，未动产品代码）**：

1. 删除伪造的 `MUXI 片尾 · …` 轨道，每条时间线只保留「连续主轨 + 模板轨」两条。
2. 模板素材从「整幅半透明底栏」换成「整幅全透明 + 右下角角标」（`tmp-spec-09/template-corner.png`，ffmpeg drawtext 生成），不再压暗画面。

**v4 实测**（`MUXI-ACC-20261128-v4`）：

| 时间线 | 时长 | 轨道 | 段结构 |
| --- | --- | --- | --- |
| 第8集身份线推进 → 第10集结尾 · 1 | 205.275 s | 主轨 3 段 + 模板 1 段 | 0 → 61.33 → 145.354 → 205.275（首尾相接） |
| 第3集反转切入 → 第5集结尾 · 2 | 217.072 s | 主轨 3 段 + 模板 1 段 | 同上结构 |
| 第1集开场爆点 → 第3集结尾 · 3 | 247.325 s | 主轨 3 段 + 模板 1 段 | 同上结构 |

- 两条轨的起点都是 0、终点都等于时间线时长（模板轨与主轨严格同长，尾部不再有多出来的占位片段）。
- `capcut lint` → `{"ok":true,"summary":{"errors":0,"warnings":0,"info":0,"total":0}}`；`capcut projects` 可唯一定位。
- 19 个文件 / 233.1 MB（比 v3 少掉 12.mp4 那 4.5 s 片段与整幅底图）。

**仍属「结尾质量」而非「连续性」的问题**：现在的结尾点仍然只由时长决定（播到某集结尾为止），没有「这一集结尾是不是悬念」的判断。要选「好看的结尾」需要剧情知识——见 SPEC-05（策划质量量化）与 SPEC-04（剧情人工校正）。
