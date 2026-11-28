# SPEC-02 — 文档治理：唯一事实源、AGENTS.md 重写、台账与 SPEC 目录

- 状态：`PASS`（批量归档与提示词合并待批准，见"不做"）
- 日期：2026-11-28
- 证据：`docs/acceptance/2026-11-28-baseline-audit/AUDIT_REPORT.md` §3（文档债 D1–D9）
- 前序：`SPEC-01`、`SPEC-01b`

## 背景

只读审计发现文档层的四类问题：

1. **指引失效**：根 `AGENTS.md` 让 Agent 去读 `05_产品与技术PRD`、`06_第一性原理评审与产品补全`、`07_全流程补齐与UI线框`、`08_从零开发启动计划`——四个目录在仓库里都不存在；同一文件又自称"本交付包是产品文档包，不是应用源代码仓库"，并把核心链路写成"本地渲染 → QA → 导出"。
2. **平行台账**：`MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`（519 行，任务框 104 个全未勾）与 `MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md`（608 行，10 个全未勾）都在，谁都不是状态源。
3. **数字过期**：handbook 写"55 文件 / 332 用例"（实测 76 / 476）、`register-ipc.ts ~1018 行`（实测 1528）、`migrations.ts ~587 行`（实测 940）、"本手册所在分支 `feat/agent-workbench-v0.3`"（实测不是）；handoff prompt 写死 HEAD `8ef16e3…`（实测 `6d8af50…`）。
4. **目录缺失**：计划要求的 `docs/Spec/` 与 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` 都不存在。

## 范围（做）

1. 重写根 `AGENTS.md`：纠正定位与交付边界（剪映草稿，不是 MUXI 渲染的 MP4）、删除不存在的目录引用、新增文档责任源表、本地验证命令（含 `unset ELECTRON_RUN_AS_NODE`）、四态状态词表。
2. 新建 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md`：唯一状态台账（M0–M7 里程碑 + SPEC 队列 + 治理规则 + 待决策项）。
3. 给 `MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md` 加降级横幅（明确它已归档、不再更新、现行台账在哪），保留正文不删。
4. 新建 `docs/Spec/`：`README.md` 约定 + SPEC-01 / 01b / 02 / 03 四个任务文件。
5. 修正 handbook：核心链路、行数、测试基线、分支说明（改为"以 `git status -sb` 实测为准"并附当日实测值）。
6. 修正 `docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md` 的写死 HEAD 与分支。

## 不做（需用户批准后才做）

- **不移动、不删除** `docs/` 下任何历史文件（`docs/` 顶层 118 项、根目录几十个 `acceptance-*.log`）。归档属 `SPEC-06`，涉及大批文件移动，必须单独批准。
- **不合并**三份本地 Agent 提示词（`docs/agent/START_LOCAL_AGENT.md`、`MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md`、仓库外那份 2026-11-28 说明）。合并属 `SPEC-07`，需要先确定保留策略。
- 不改任何代码、不改验收报告的历史结论（只在必要处追加勘误）。

## 验收标准

| # | 标准 | 结果 |
| --- | --- | --- |
| 1 | `AGENTS.md` 不再引用仓库中不存在的目录，且交付边界与产品一致 | `PASS` |
| 2 | 存在唯一状态台账，且每个状态都挂证据链接 | `PASS` |
| 3 | 两份重叠路线图有明确主从关系（一份归档横幅、一份责任源） | `PASS` |
| 4 | 新文档里的分支 / HEAD / 测试数量 / 行数均为 2026-11-28 实测值并标注日期 | `PASS` |
| 5 | `docs/Spec/` 约定与索引可用 | `PASS` |
| 6 | 历史文件未被移动或删除 | `PASS`（`git status` 中无删除项） |
| 7 | 归档移动与提示词合并完成 | `NOT RUN`（待批准） |

## 变更记录

- 2026-11-28：创建并完成主体；归档与合并两项转 SPEC-06 / SPEC-07，等用户决策。
