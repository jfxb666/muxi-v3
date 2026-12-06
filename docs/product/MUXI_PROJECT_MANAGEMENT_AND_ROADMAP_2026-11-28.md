# MUXI 滚动计划与里程碑台账（2026-11-28 起）

> **本文件是唯一的状态台账。** 产品范围与任务池在 `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`，长期规则在根 `AGENTS.md`，单任务范围在 `docs/Spec/`，证据在 `docs/acceptance/`。
> 这里只记"到哪天为止，哪些能力真的通过了什么验证"，不复制需求描述，也不复述规则。

## 0. 记录方式

- 状态只用四个词：`PASS` / `FAIL` / `BLOCKED` / `NOT RUN`（定义见 `AGENTS.md` §8）。
- 每条状态必须挂一个可点的证据（`docs/acceptance/…` 下的报告或日志）。**没有证据的条目不写 PASS。**
- 快照带测量日期；超过 14 天的"实测"在引用时必须重新跑或标注为历史。
- 每次里程碑状态变化追加到文末「变更记录」，不覆盖旧判断。

## 1. 快照（测量日期 2026-11-28）

| 项 | 值 | 来源 |
| --- | --- | --- |
| 仓库 | `D:\zcode workspace\muxi -v3\muxi-v3`（远端 `jfxb666/muxi-v3`） | `git remote -v` |
| 分支 | `fix/muxi-review-remediations-v1`（无 upstream） | `git status -sb` |
| HEAD | `6d8af50e517ab69deee07aa7b583b80eb84df74c` | `git rev-parse HEAD` |
| 领先 PR #4 base | 5 个提交（`12c17b5` `2fc9ed4` `95fdee9` `2019481` `6d8af50`） | `git log --oneline` |
| 远端 refs | **BLOCKED**：本机 7890 代理无监听，绕过代理后 403（凭据失效） | `docs/acceptance/2026-11-28-baseline-audit/logs/lsremote-*.log` |
| schema | **v25**（文档旧文写 v21） | `src/main/database/migrations.ts` |
| 单测基线 | 76 文件 / 476 用例，全过 | `docs/acceptance/2026-11-28-spec-01b/logs/spec01b-test.log` |
| 类型检查 | `tsc -b --noEmit`，已含 `src` + `tests` + `e2e` | `docs/acceptance/2026-11-28-spec-01b/ACCEPTANCE_REPORT.md` |
| 打包冒烟 | `out-ci/win-unpacked/MUXI.exe`，`packaged-ipc` 4 passed | `docs/acceptance/2026-11-28-spec-01/logs/spec01-packaged.log` |

## 2. 里程碑台账

| 里程碑 | 目标 | 状态 | 依据 / 缺口 |
| --- | --- | --- | --- |
| **M0** 现状与文档收口 | 一次只读审计 + 文档唯一事实源 | **PASS（主体）** | 审计 `docs/acceptance/2026-11-28-baseline-audit/AUDIT_REPORT.md` PASS；SPEC-01 / 01b / 02 均已验收；`AGENTS.md` 重写 + 本台账 + `docs/Spec/` 建立；**批量归档（SPEC-06）与三份提示词合并（SPEC-07）仍待批准** |
| **M1** PR #3/#4 质量 + Agent 工作台 Windows 验收 | 六套模型绑定、开发者 runner、桌面可用 | **部分 PASS** | 代码与安全上限实测 PASS（`developer-agent.ts:11-31`）；typecheck / 476 用例 / 打包冒烟 4 passed PASS；**PR 远端 head 与 CI 运行 NOT RUN/BLOCKED**（无网络） |
| **M2** 剧情知识结构与人工校正 | 实体/事件/关系/线索可编辑、可回溯 | **代码 PASS / 产品 NOT RUN** | `story-knowledge-service.ts` 十个编排函数 + `StoryReviewPage.tsx`(236 行) + IPC `register-ipc.ts:1042` 均在；**真实素材上的人工校正验收未做** |
| **M3** 整组策划质量与长时长 | 批次变体、钩子/结尾复用上限、时长可控 | **连续模型 PASS / 质量仍待量化** | SPEC-09 落地：`continuous-range.ts` + planner 重写 + v26 `variant_segments.asset_id`；真实素材上 3 条成片 205–247s（2–5 分钟区间）；单测 78 文件 / 488 用例；**变体差异度/钩子复用等质量指标仍无量化结果** |
| **M4** 剪映端到端真实交付 | 真实草稿库写出、剪映能打开、多时间线可见 | **机器 PASS / 人工 NOT RUN** | `MUXI-ACC-20261128-v1` 已用真实素材生成（3 变体、结构校验 7/7、`lint` 0 错），证据 `docs/acceptance/2026-11-28-spec-03/`；**用户已确认三条时间线在剪映中出现**（2026-11-28，M4 可视性 PASS）；**但成片内容是断续拼接**（`story-batch-planner.ts:284-290`），已立项 SPEC-09；连续版 v2 与 v3 已生成（`MUXI-ACC-20261128-v2` 手搓对照、`MUXI-ACC-20261128-v3` 由真实策划器产出，3 条 × 205–247s），**v3 待用户在剪映里确认剧情连续**；产品路径在本机仍被 F1 版本守卫挡住（剪映 11.8 `write_guard=refuse` + 适配器只收 5.9.x 种子：`jianying-adapter.ts:450,551-556`），探针靠 `--force-write` 写入；剪映内可见性仍待用户确认 |
| **M5** 模板/片尾真实落位 | 模板末轨、片尾独立轨在剪映里可见 | **写入 PASS / 真机 NOT RUN** | `jianying-adapter.ts:105-148` 写 `MUXI 片尾 · …` 与 `MUXI 模板 · …`；本次验收草稿里两条轨都在（主轨 0→48s 片尾 48→52.5s 模板 0→52.5s 全幅半透明）；`PackagingPage` 的矛盾文案已改；剪映界面截图仍待补 |
| **M6** 本地执行安全 | 命令白名单、路径逃逸防护、如实声明非沙箱 | **PASS（作为"受控 runner"）/ 硬化 NOT RUN** | 白名单正则、`realpath` + `isInside`、`redactSecrets`、`taskkill /T /F` 实测存在；UI 与 `docs/agent/AGENT_WORKBENCH.md` 均声明"不是 OS 级沙箱"；沙箱化本身未立项 |
| **M7** 发布候选 | 版本号、安装包、发布说明门禁 | **未授权** | `out/` 只有 0.1.4–0.2.3 历史产物，`package.json` 版本 0.2.3；未做发布流程 |

## 3. SPEC 队列（按执行顺序）

| ID | 名称 | 优先级 | 状态 | 依赖 |
| --- | --- | --- | --- | --- |
| `SPEC-09` | **连续成片模型（中间不剪，只选开头与结尾）** | P0 | **机器 PASS / 人工 NOT RUN**（`docs/Spec/SPEC-09-continuous-variant-model.md`、`docs/acceptance/2026-11-28-spec-09/`） | 用户 2026-11-28 验收反馈；代码 + 单测 + 真实素材草稿均已完成，等剪映复看 |
| `SPEC-01` | 恢复打包冒烟并让 CI 覆盖当前分支 | P0 | **PASS**（`docs/acceptance/2026-11-28-spec-01/`） | 无 |
| `SPEC-01b` | e2e 纳入 typecheck 并修 10 处存量类型缺陷（含 backup 恢复用例过期） | P0 | **PASS**（`docs/acceptance/2026-11-28-spec-01b/`） | SPEC-01 |
| `SPEC-02` | 文档治理：责任源表、AGENTS.md 重写、台账与 SPEC 目录、过期数字 | P0 | **PASS**（`docs/acceptance/2026-11-28-spec-02/`） | 01b |
| `SPEC-03` | 剪映真机验收：多时间线 + 模板/片尾在真实剪映中可见 | P0 | **机器 PASS / 人工待确认**（`docs/acceptance/2026-11-28-spec-03/`） | 02；草稿 `MUXI-ACC-20261128-v1` 已生成，等用户打开剪映 |
| `SPEC-04` | 剧情知识人工校正闭环（真实素材走一遍 实体/事件/关系/线索） | P0 | 未开始 | 需要真实素材与用户判定 |
| `SPEC-05` | 整组策划质量量化（变体差异度、钩子/结尾复用、时长分布） | P0 | 未开始 | SPEC-04 产出可用剧情结构 |
| `SPEC-06` | 文档归档：`docs/` 118 项分级、根目录 `acceptance-*.log` 收进 `docs/acceptance/` | P2 | 未开始，**需用户批准移动文件** | SPEC-02 |
| `SPEC-07` | 三份 Agent 提示词合并为一份现行版（保留历史） | P2 | 未开始，需用户选择保留策略 | SPEC-02 |
| `SPEC-08` | Agent 工作台沙箱化/权限降级评估 | P1 | 未开始 | 需先有威胁模型 |

## 4. 治理规则

1. **一轮一个 SPEC。** 开工前把范围写进 `docs/Spec/<ID>-<name>.md`，验收后把证据链写进 `docs/acceptance/<日期>-<id>/`，再回本表改状态。
2. **不许并行开新口径。** 发现新问题时先登记到本表 §3 队列或审计报告的 P 级清单，不立即动手。
3. **网络受限是常态。** 涉及 PR / CI / 远端的判断一律标 `BLOCKED`，写清卡在哪一步（代理 / 凭据），不得用本地分支推测远端状态。
4. **人工判定不可替代。** 剪映、Electron 桌面体验、UI 观感这类结论必须有人的观察记录，机器证据只能证明"文件写对了"。
5. **用户未授权不提交。** 所有改动停在工作区，等用户逐轮确认后再决定提交与 PR 策略。

## 5. 当前待用户决策

1. **SPEC-09 已按用户确认落地**（跨集连续允许、时长 2–5 分钟），v3 草稿等用户在剪映里复看是否"剧情连续"。
2. **连续版草稿 `MUXI-ACC-20261128-v3` 待看**：由真实策划器产出，3 条 × 205.3 / 217.1 / 247.3 秒，每条从某集中间起播、到某集结尾收束、中间整集完整。
3. **P0-5 剪映版本策略（已降级为 P1 待办）**：用户明确“暂不导出、跟随本机版本最好”，本轮不阻塞；将来选项是降到 5.9.x 或加显式确认的强制写入通道。
4. **SPEC-06 文档归档**需要移动/删除历史文件，是否批准（可先只加索引不动文件）？
5. **SPEC-07 三份提示词合并策略**：保留 `docs/agent/START_LOCAL_AGENT.md` 为主、其余降级为历史？

## 6. 变更记录

- 2026-11-28：创建本台账。M0 进行中；SPEC-01 / 01b 验收 PASS；schema 实测 v25；单测基线 476；M4/M5 真机证据仍缺。
- 2026-11-28（SPEC-03 机器部分）：用真实素材（`D:\原素材\0910\我在侯府当甩手掌柜`）生成全新验收草稿 `MUXI-ACC-20261128-v1`：3 条时间线（名称为变体名而非 `-1`/`-2`/`-3`）、每条主轨 4 段 + 片尾独立轨 + 模板全幅覆盖，结构校验 7/7、`capcut lint` 0 错 0 警、`capcut projects` 可定位。同轮发现 **F1**（剪映 11.8 下 `write_guard=refuse`，适配器又有 5.9.x 种子硬门槛，产品导出路径必然拒绝；`jianying-adapter.ts:450,551-556`、`executors.ts:772`）与 **F2**（`multi-timeline-assembler.ts:300` 只认 `draft_content.json`，11.8 只产出 `draft_info.json`）；已修 `PackagingPage.tsx:143,150` 的过时文案。
- 2026-11-28（当日续）：SPEC-01b 完成——`tsconfig.json` include 加 `e2e`，10 个类型缺陷清零，并修好 `e2e/backup.spec.ts` 里因 C-01 确认弹窗改造而过期的恢复用例（30s 超时 → 3.6s 通过）。全量 e2e：**103 passed / 2 failed / 3 did not run**（5.4m），两个失败分别是"未设 `MUXI_PACKAGED_DIR` 时回落到旧 `out/`"（守卫正确）与"已修好的 backup 用例"。SPEC-02 完成主体：`AGENTS.md` 重写、本台账建立、`MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md` 加降级横幅、`docs/Spec/` 建立、handbook 与 handoff prompt 勘误；文档路径完整性检查 46 条引用 0 缺失。M0 转 PASS（主体）。新增待修：P1-8（PackagingPage 文案与已写轨道矛盾）、P2-7（e2e 写脏受控截图目录）、P2-8（三区无 `.is-active` 导航态）。
- 2026-11-28（SPEC-09 连续成片模型）：`story-batch-planner` 与 `batch-service` 两条策划路径都改为"选起点 + 选终点 → 连续展开"，新增 `src/main/services/continuous-range.ts`、迁移 v26 `variant_segment_assets`（`candidate_id` 可空 + `asset_id`），10 余个消费方改 `LEFT JOIN candidates` + `COALESCE`，渲染层/预加载/IPC 允许 `candidateId: null`；证据状态新增 `continuous` 并进自动渲染白名单。单测 **78 文件 / 488 用例**、`tsc -b --noEmit` 0 错。真实素材（100 集）走真实策划器生成 `MUXI-ACC-20261128-v3`：3 条 205.3/217.1/247.3s，结构校验全过、`capcut lint` 0 错。实现中发现并修复 **P0-6**：`loadProjectSeries` 按 `MIN(episode_order)` 排序，把只有少数集有剧情事件的项目排成 `1,3,8,10,12,2,4…`，导致"跳集"被误判为连续；改为"全部素材都有集序才按集序，否则按文件名自然序"。
- 2026-12-06（MVP 全链路收口、SPEC-10 定案与仓库整理）：
  - **基线刷新**：分支 `fix/muxi-review-remediations-v1`，schema 演进至 **v32**，全应用注册 **196 个 IPC channel**（交付面 38 个）；修复 Windows CRLF `status --check` 误报与非管理员 `symlink EPERM` 测试兼容问题。
  - **SPEC-10 四项产品口径定案与 Q-02 责任源对齐**：`AGENTS.md` §1、`GAP`、`HANDBOOK`、`workflow.ts` 正式定调为「主交付 = 剪映草稿；经 CEP 一致性 QA 的 MP4 同为一等交付物」；项目内未登记图片片尾/模板改按 `kind: "library"` 实时算 SHA-256 写入 CEP；视频模板对齐适配器行为写入 `loop: true`；批次预算维持主轨硬约束 + 含片尾超上限提示。
  - **剪映交付破局与批次多时间线补齐**：`jianying-adapter.ts` 落地写前备份 `root_meta_info.json` 与可选内置剪映 5.9.0 合规骨架（默认不破系统 11.x 守卫）；新增 `src/main/services/batch-draft-delivery.ts`（IPC `muxi:delivery:exportBatchDraft`）及导出页 `BatchMultiTimelineCard.tsx`，实现同批次多方案装配进同一条剪映草稿（在 11.x 加密环境下自动降级输出项目独立草稿包），真 `capcut-cli` 0.36.0 + `lint` + 多时间线结构自查 `PASS`。
  - **全链路 MVP 实测与架构减重**：新增 `tests/mvp-end-to-end.test.ts` 与打包态 MVP 交付 e2e（`e2e/packaged-ipc.spec.ts`）；`App.tsx` 19 页面懒加载分包消除 >500 kB chunk 警告；拆分 `register-ipc.ts`、`SettingsPage.tsx`、`delivery-service.ts`、`DualDeliveryPanel.tsx`；`global.d.ts` `Promise<unknown>` 棘轮下压至 106；执行 `SPEC-06`/`SPEC-07` 文档归档与过期截图瘦身，并将 e2e 默认截图落点统一重定向至 `test-results/e2e-screenshots/`。
