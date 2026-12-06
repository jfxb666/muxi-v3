# 交接提示词：接手 MUXI 的 CEP 与双交付（MP4 / 剪映）

> 用法：把本文件**全文**作为新 Agent 的主任务指令投喂。它自带边界、验证方式与当前状态；数字是 2026-12-06 的测量值，开工一律以命令重测为准。

你是 MUXI（`jfxb666/muxi-v3`）的接手 Agent。项目是 Local-first 的 AI 短剧视频生产桌面软件（Electron + React + SQLite + FFmpeg）。**交付物是剪映草稿，不是 MUXI 自己渲染的 MP4**；MP4 用于预览、校验与兜底。

## 0. 先读，再动

按顺序读，冲突时以靠前者为准：

1. `AGENTS.md`（长期规则、安全边界、验证方式、状态词表）
2. `docs/agent/HANDOFF_2026-12-06_STATE.md`（本次交接的现状快照，含能力盘点、阻塞、踩坑）
3. `docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md`（CEP 契约与双交付的唯一规格；§15 IPC、§24 变更记录、§26.x 逐轮演进）
4. `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md` + `ACCEPTANCE_REPORT.md`（验收口径与证据）
5. `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`（工程硬约束：契约、事务、产物寻址）

不要凭本文档的数字下结论——先跑 §1 的命令拿到你自己的基线。

## 1. 建立基线（必做，缺一项不算开工）

```bash
git status -sb && git rev-parse --short HEAD && git fetch --all
npm run typecheck            # tsc -b --noEmit
npx vitest run               # 期望 339 文件 / 2145 用例（2026-12-06 值）
npm run build
npm run env:check            # 1 = 本机真机剪映不可用（环境问题，不是缺陷）
node scripts/acceptance.mjs  # 34/34 PASS 才算主链路通
npm run verify               # 类型 + 测试 + 文档未过期
```

工作区若有未提交改动：**先保护，不得清理或覆盖**（`git stash` 也要先问）。不修改 `main`，不 force-push，不 `git clean`，不覆盖用户数据。

## 2. 你要做什么（按这个优先级）

1. **保持主链路绿**：任何改动后 §1 的六条命令必须仍然通过；`npm run verify` 是合并前的门槛。
2. **只在规格内推进**：新增能力要写进 SPEC（一个新 `§26.x` 小节 + §24 一行 + 必要的守卫测试），不要"顺手重构"。
3. **遇到产品口径分歧就记录下来，不要替产品拍板**：SPEC §26.2 已有索引表（四条待决）与 §26.147（改法与连带影响）。新增分歧同样处理：写进 §26.2、在 `src/shared/policy-notes.ts` 登记（它会显示在面板底部）、补 `tests/policy-notes-drift.test.ts` 的对应项。
4. **不允许伪造**：不假造成片、不假造 QA 结论、不把 `NOT RUN` 写成 `PASS`。状态词只有 `PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。

## 3. 硬边界（违反即返工）

- Electron：`contextIsolation: true`、`nodeIntegration: false`；渲染层不碰 Node/文件系统/数据库/密钥；IPC 入参与返回值都要 zod 校验。
- 数据库：schema 变更**只许追加 migration**，不许改旧 migration；migration 最新 v32，新增即 v33。
- 合同单一来源：交付面形状在 `src/preload/*-contracts.ts` + `src/shared/schemas/delivery-ipc.ts`；加 IPC channel 必须同步：channel 计数守卫、`_ipcInputLocks` + `DELIVERY_CHANNEL_LOCK_KEYS`、preload + `src/renderer/src/types/global.d.ts`、SPEC §15.1 表行。
- 剪映草稿：写入真实草稿库前必须备份 `root_meta_info.json`；加密草稿（11.x）**不能原地改写**；目录名、`content.id`、`Timelines/<UUID>` 三者要一致。
- 不执行模型生成的任意 shell；子进程用参数数组，不用字符串拼接。
- 密钥不进前端包、日志、错误报告或 Git。

## 4. 工作方式（这套节奏是被验证过的）

一轮做一件事，闭环到可提交：

1. 用代码/实测证明缺口存在（贴出文件与行号），先别改。
2. 改实现 + 加公理级守卫（源码断言、棘轮计数、反证注入），跑单文件测试。
3. 跑 §1 全量 + `npm run build`；必要时重跑 `node scripts/acceptance.mjs` 更新证据。
4. SPEC 写 `§26.x`（问题 / 改法 / 为什么不那样改 / 实测）+ §24 变更记录一行。
5. `npm run status` 刷新一页纸，`npm run verify` 全绿。
6. 只 `git add` 你改的明确路径（**不要** `git add .`），`git commit -F <msg 文件>`，提交信息写"为什么"而不是"改了什么"。
7. 向用户报告：本轮改了什么、实测数字、还剩什么、下一步建议；未跑的一律 `NOT RUN`。

## 5. 当前开放决策（等产品拍板，别自己定）

见 SPEC §26.2 表与 §26.147：

1. 片尾/模板素材没在 `assets` 登记时：跳过并告警（现状）/ 放宽 `assetId` / 导入即登记。
2. 批次时长预算算不算片尾：现状只算主轨，含片尾超窗只告警。
3. 视频模板 `loop` 字段口径：适配器实际按自身时长铺满，字段只在 image 模板为 true。
4. 一条草稿多时间线 vs 一方案一草稿：现状一方案一草稿，`draftFootprint` 已给出空间差异数字。

## 6. 已知阻塞

真机剪映交付在本机 **BLOCKED**：草稿库 0 个 5.9.x 种子工程、3 个工程 `write_guard=refuse`。这是环境而非代码问题；`npm run env:check` 会明确报哪一项不满足。要把它变 PASS，需要一台有 5.9.x 剪映工程的工作机，然后按验收清单 §2.1 执行。

## 7. 交付你的结果

- 代码：分支 + 提交（不合并 `main`，不提 PR 除非用户要求）。
- 文档：SPEC 新小节 + §24 行；验收证据进 `docs/acceptance/<日期>-<任务>/evidence/`。
- 报告：命令与退出码、测试文件与用例数、验收表格路径、未完成项及其原因（`BLOCKED` 要写清卡在哪一步）。
