# SPEC-02 验收报告 — 文档治理

- 日期：2026-11-28
- 分支：`fix/muxi-review-remediations-v1`，基线 HEAD `6d8af50e517ab69deee07aa7b583b80eb84df74c`（全部改动未提交）
- 结论：**PASS**（主体完成；批量归档与提示词合并转 SPEC-06 / SPEC-07，待用户批准）

## 1. 改了什么

| 文件 | 动作 | 关键点 |
| --- | --- | --- |
| `AGENTS.md` | 整篇重写（66 → 约 150 行） | 删除 4 个不存在的 `05_/06_/07_/08_` 目录引用；删掉"本交付包是产品文档包"的错误定位；核心链路改为以**剪映草稿交付**结尾；新增文档责任源表、本地验证命令（含 `unset ELECTRON_RUN_AS_NODE`）、四态词表（`PASS/FAIL/BLOCKED/NOT RUN`） |
| `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` | 新建 | 唯一状态台账：快照（带测量日期）＋ M0–M7 里程碑表（每条挂证据）＋ SPEC 队列＋治理规则＋待决策项 |
| `docs/product/MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md` | 加横幅 | 声明已降级为历史归档，指向现行台账；正文未删 |
| `docs/Spec/` | 新建目录 | `README.md`（约定 + 索引）＋ `SPEC-01`、`SPEC-01b`、`SPEC-02`、`SPEC-03` 四个任务文件 |
| `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` | 勘误 | `register-ipc.ts` ~1018 → ~1528 行；`migrations.ts` ~587 → ~940 行（schema v25）；测试基线 55/332 → 76/476；分支说明改为"以 `git status -sb` 实测为准"并附当日值；核心链路对齐剪映草稿边界；PR #3/#4 增加"远端 head 只能 fetch 核对，无网络时标 BLOCKED" |
| `docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md` | 勘误 | 写死的 HEAD `8ef16e3…` 与分支 `feat/muxi-product-alignment-v1` 改为"以实测为准"，并记录 2026-11-28 实测值 |

未做（需批准）：`docs/` 118 项与根目录 `acceptance-*.log` 的归档移动；三份本地 Agent 提示词合并。

## 2. 验证（全部可复跑）

| # | 检查 | 命令 / 方式 | 结果 |
| --- | --- | --- | --- |
| 1 | 文档内路径引用完整性 | `node docs/acceptance/2026-11-28-spec-02/check-doc-links.mjs` | **exit 0**：`checked=46 missing=0`，1 条 `FUTURE`（SPEC-03 执行时才生成的文件）— `logs-doc-links.log` |
| 2 | `AGENTS.md` 不再把不存在的目录当决策源 | 人工 + 上述脚本 | `PASS`（唯一出现处是文件开头的勘误说明，明确标注"不存在"） |
| 3 | 台账每条状态都挂证据 | 人工核对 §2/§3 表格 | `PASS`（每条指向 `docs/acceptance/…` 下的报告或日志） |
| 4 | 历史文件未被移动或删除 | `git status --porcelain` | `PASS`（无 `D`/`R` 条目） |
| 5 | 数字均为当日实测并带日期 | 逐条比对 `wc -l`、`npm test` 输出 | `PASS`（1528 / 940 / 76 文件 476 用例，均来自 2026-11-28 实测） |

## 3. 残留（登记，不在本 SPEC 修）

- 2 个历史文档仍引用已不存在的 `05_/06_/07_/08_` 目录：`docs/release-readiness-2026-11-20.md`（另一处文件名含历史编码）。它们是 2026-11-20 的归档记录，按"历史文档保留原貌"的规则不动，已在台账登记为 `SPEC-06` 的归档对象。
- `docs/` 顶层 118 项、仓库根几十个 `acceptance-*.log` 仍未分级——归档动作会移动大量文件，必须单独批准。

## 4. 结论

文档层现在满足"一个事实一个责任源"：规则在 `AGENTS.md`、范围在 GAP 文档、状态在本台账、任务在 `docs/Spec/`、证据在 `docs/acceptance/`。下一步是否清历史，交用户决定。
