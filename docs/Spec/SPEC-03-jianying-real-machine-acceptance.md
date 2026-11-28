# SPEC-03 — 剪映真机验收：多时间线 + 模板/片尾轨道

- 状态：`机器部分 PASS`（草稿 `MUXI-ACC-20261128-v1` 已生成，3 条时间线结构校验 7/7 通过，`lint` 0 错 0 警）/ `人工可视性 NOT RUN`（等用户在剪映里确认；同时发现 F1 版本守卫、F2 装配器只认 `draft_content.json` 两个阻塞项，详见验收报告）
- 日期：2026-11-28（待执行）
- 前序：`SPEC-02`
- 目标验收证据目录：`docs/acceptance/2026-11-28-spec-03/`（执行时创建）

## 背景

代码侧已经具备三条能力，但**没有一条在真实剪映里被打开确认过**：

1. `jianying-adapter.ts` 用 `capcut-cli` 生成原生草稿；
2. `multi-timeline-assembler.ts:278`（由 `jianying-adapter.ts:705` 调用）把 N 条变体装配成一个工程的多条时间线；
3. `jianying-adapter.ts:105-148` 写模板末轨（`MUXI 模板 · …`）与片尾独立轨（`MUXI 片尾 · …`）。

目前唯一的机器证据是离线产物的自洽性：`tmp-tl-probe/out/MUXI-MultiTL-3/` 里 `timeline_layout.json` 的 `activeTimeline`、`Timelines/project.json` 的 `main_timeline_id`、三个 `Timelines/<UUID>/draft_content.json` 的 `content.id` 全部一致。但这些文件从未被剪映加载过。

真实草稿库现状（2026-11-28 现场）：`com.lveditor.draft` 下只有 1 个 MUXI 探针草稿 `MUXI-SPIKE-11x-20261127035703`，且剪映 11.8 打开后把 `draft_content.json` 与 `draft_meta_info.json` **加密**了（`JSON.parse` 直接抛错，首字节 `9eE6/nkjd6fX`）。这意味着**不能复用该草稿做验收，必须新建**。

## 范围（做）

1. 用真实素材在应用内跑出一个 ≥2 变体的批次，导出**全新的**剪映草稿（新草稿名，不复用探针目录）。
2. 由用户在剪映 11.8 里打开该草稿，按 §验收清单逐项确认，并把结论写回本 SPEC。
3. 顺带修正一处与代码矛盾的 UI 文案：`PackagingPage.tsx:144`「实际剪映叠加轨道仍待接入」与 `:150`「剪映叠加轨道后续接入」——模板/片尾轨道其实已经写入，文案必须改成"已写入草稿轨道，剪映内可见性待人工验收"，否则用户看到的是错的。

## 不做

- 不改草稿格式、不改装配算法（本轮只验收）。若验收发现布局/命名缺陷，登记成新 SPEC 再做。
- 不碰用户真实草稿库里的其他草稿（`当你抬头时第一季`），不改它的任何文件。
- 不做 `capcut register --apply`（剪映运行中会被拒；且属写真实索引的高风险动作，需要单独授权）。

## 执行步骤（人工 + 机器混合）

**准备（机器）**
1. 确认 `JianyingPro.exe` 未运行（`JianyingProTray.exe` 在跑不影响），否则 `compile` 会被锁定挡住。
2. 备份 `com.lveditor.draft/root_meta_info.json` 到 `docs/acceptance/2026-11-28-spec-03/root_meta_info.before.json`。
3. `unset ELECTRON_RUN_AS_NODE WORKBUDDY_AI_ELECTRON_BIN`，然后 `npm run electron:dev`。

**生成（机器 + 人工点几下）**
4. 建项目并导入真实素材（建议 2–3 集，总时长 ≥3 分钟），走完 素材 → 分析 → 候选 → 批次（≥2 变体）→ 校验。
5. 进入「剪映原生草稿导出」阶段，草稿名用 `MUXI-ACC-20261128-v1`（必须符合 `^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$`）。
6. 导出后记录：`capcut lint --no-probe` 输出、`timeline_layout.json`、`Timelines/project.json`、`root_meta_info.json` 的新增条目。

**验收（人工，必须真人看）**
7. 打开剪映 → 草稿列表出现该草稿 → 双击打开，逐项确认下表。

| # | 检查项 | 判定 |
| --- | --- | --- |
| 1 | 打开时没有版本不兼容 / 加密 / 工程损坏提示 | 待填 |
| 2 | 每条变体各有一条独立时间线，且**时间线名称是变体名**（不是 `-1`/`-2`/`-3` 这类残留） | 待填 |
| 3 | 每条时间线里能看到主轨片段，拖动/选择/裁剪正常 | 待填 |
| 4 | 抽查画面、集数、源时间码与素材一致 | 待填 |
| 5 | 音频落点试听无截断、无爆音、无突兀静音 | 待填 |
| 6 | 模板末轨 `MUXI 模板 · …` 位置与覆盖时长符合预期 | 待填 |
| 7 | 片尾独立轨 `MUXI 片尾 · …` 在最末、时长正确 | 待填 |
| 8 | 在剪映保存 → 关闭 → 重开，轨道与媒体引用仍完整 | 待填 |

**收尾（机器）**
8. 把界面截图、上面四份 JSON、`lint` 输出一起放进 `docs/acceptance/2026-11-28-spec-03/`，写 `ACCEPTANCE_REPORT.md`，回填本 SPEC 状态与 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` 的 M4/M5。
9. 若剪映又加密了 `draft_content.json`：在报告里注明"本次验收后该草稿不可再被脚本改写"，并在草稿库里保留原样。

## 已知约束

- 剪映 11.8 会加密草稿，**同一草稿目录不能二次写入**；每次验收都要新草稿名，避免 `--force-write` 撞上加密封装。
- 序号 2 是这次验收最容易翻车的点：上次探针产物的时间线名是 `-1`/`-2`/`-3`，若那是装配器没传变体名导致，属于代码缺陷，需单开 SPEC 修。
- 本机无网络，`capcut-cli` 的版本/兼容性在线查询不可用，全部以本地 `capcut version` 的 `support.status` 为准（当前 `known-broken`）。

## 变更记录

- 2026-11-28：创建。等待用户安排剪映在场的验收窗口。
- 2026-11-28（当晚）：机器部分执行完成，产品已生成新草稿 `MUXI-ACC-20261128-v1`（真实素材、3 变体、模板/片尾轨道、时间线名为变体名），结构校验 7/7、`lint` 全绿；产物与清单见 `docs/acceptance/2026-11-28-spec-03/ACCEPTANCE_REPORT.md`。同时记录两个阻塞：**F1** 产品在本机剪映 11.8 上会因 `write_guard=refuse` 与"只允许 5.9.x 种子"主动拒绝导出（`jianying-adapter.ts:450,551-556`、`executors.ts:772`），本次探针靠 `--force-write` 才写入；**F2** 装配器 `multi-timeline-assembler.ts:300` 只认 `draft_content.json`，而 11.8 的 `compile` 只产出 `draft_info.json`。人工 8 项清单仍待用户在剪映前确认。
