# MUXI 接手快照（2026-12-06）

本文件是**一次测量**，不是长期规则：所有数字都带测量时间，开工请用命令重测（§4）。
长期规则在 `AGENTS.md`；产品范围在 `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`；工程硬约束在 `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md`；单一任务规格在 `docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md`。

## 1. 仓库与基线（2026-12-06 07:10 实测）

- 仓库 `jfxb666/muxi-v3`，分支 `fix/muxi-review-remediations-v1`，HEAD `a71797a`（提交总数 1393）。
- `npx tsc -b --noEmit` → 0 error；`npx vitest run` → **339 文件 / 2145 用例 PASS**；`npm run build` → PASS。
- `node scripts/acceptance.mjs` → **34/34 PASS**（真 FFmpeg 渲染、真 SHA-256）。
- `npm run verify` → 全部通过（类型 + 测试 + 文档未过期三步）。
- 数据库 migration 最新 **v32**（`edit_plans` / `delivery_jobs` / `delivery_events` 等，v30 起）。
- 交付面 **49 个 `muxi:delivery:*` handler**（含 1 个宿主扩展 `muxi:delivery:executeNext`），preload 与渲染层形状由 `src/preload/*-contracts.ts` + `src/shared/schemas/delivery-ipc.ts` 单一来源约束。
- SPEC 现有 **142 个小节**、7380 行；变更记录在 §24（到第三百二十五轮）。

## 2. 能力盘点（能做什么、边界在哪）

| 环节 | 现状 | 证据 |
| --- | --- | --- |
| 素材导入 / 探测 / 分析 | 已有；素材表 `assets`（`source_path` 唯一、`file_size_bytes`、`duration_ms`、`has_audio`） | `src/main/services/*`，验收主路径 |
| 剧情知识图谱 | 已有（实体/事件/关系/线索），跨项目边界在服务层校验 | `tests/story-cross-project.test.ts` |
| 批次 → 方案 → CEP | 已有；`createEditPlanFromVariant` 派生 CEP，含片尾/模板覆盖层 | `tests/edit-plan-overlays.test.ts` |
| 校验（L1–L5） | 已有：schema、语义（时长/段重/复用/帧率/配乐终点）、素材存在性与 SHA、拷贝预算、上限 | `src/main/edit-plan/validate.ts` |
| MP4 交付 | 已有：真渲染、逐段画面来源比对、时长、段序、音轨/静音（`volumedetect`）、片尾入片 | `tests/delivery-*`、验收 34 行 |
| 剪映草稿交付 | 代码路径完整（草稿/轨/字幕/音量/覆盖层回读），**本机无法真机验证** | 见 §3 |
| 一致性自检 | 已有：任务内部一致性、素材缺失、孤儿草稿、成片缺失、残留体量 | `delivery-consistency.ts`、`DeliveryAuditPanel` |
| 环境自检 | `npm run env:check`：CLI 版本、草稿库可否写、ffmpeg | `src/shared/env-check.ts` |

## 3. 已知阻塞与开放决策（不要当成缺陷去"修"）

- **真机剪映 BLOCKED**：本机草稿库 0 个 5.9.x 种子工程、3 个工程 `write_guard=refuse`（加密）。适配器要求全部可读 + `app_source=lv` + 模板 5.9.x，故真机交付必然被守卫拦下。详见 `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md` §2.0 与 SPEC 风险 R11 / Q-15。
- **四条待产品拍板**（SPEC §26.2 索引表 + §26.147 用法）：①片尾/模板素材没在 `assets` 登记怎么办；②批次时长预算算不算片尾；③视频模板 `loop` 字段口径（适配器实际铺满）；④一条草稿多时间线 vs 一方案一草稿。
  这三条不拍板也能继续开发，但**不要擅自改契约**（改 `overlaySchema` / `delivery_jobs` 键会牵动状态机、幂等、恢复、验收）。

## 4. 开工前必跑

```bash
git status -sb && git rev-parse --short HEAD && git fetch --all
npm run typecheck
npx vitest run
npm run build
npm run env:check      # 退出码 1 = 本机真机剪映不可用（这是环境，不是代码）
node scripts/acceptance.mjs   # 34 行 PASS 才算主链路通
npm run verify         # 类型 + 测试 + 文档未过期
```

## 5. 这一路踩过的坑（省你几小时）

- **bash 里的 `node -e` 不可靠**：反引号、`${}`、中文引号会被 shell 吃掉或产生 `SyntaxError`。写 `.cjs` 文件再 `node` 跑，字符串用数组 `join("\n")`，反引号用 `String.fromCharCode(96)`。
- **CRLF**：`src/main/**` 多个文件是 CRLF；脚本读时归一 LF、写回前恢复，否则 `includes` 全部 MISS 而脚本仍报成功。
- **加 IPC channel 要同步四处**：channel 计数守卫、`_ipcInputLocks` + `DELIVERY_CHANNEL_LOCK_KEYS`、preload + `src/renderer/src/types/global.d.ts`、SPEC §15.1 表行（有生成式守卫）。
- **SPEC 会被逐字核对**：`tests/spec-identifiers.test.ts` 要求 SPEC 里点到的标识符真的存在——删了函数就别在 SPEC 里点名它。
- **验收表格是证据**：`acceptance-table.md`/`.json` 由脚本生成，不要手改；只跑子集用 `--only X`，它不覆盖全量表格。
- **测试用临时库**：一律 `mkdtemp` + 临时 userData；`assert`/`seedProject` 等夹具会建真实临时目录，别指向用户数据。

## 6. 下一步的合理候选（按性价比）

1. 等产品拍板四条口径后，按 §26.147 的"改哪里"一次改到位（契约 + 服务 + 界面 + SPEC 同轮）。
2. 若拿到 5.9.x 草稿库环境，按验收清单 §2.1 跑真机剪映交付，把 AC-2 从 BLOCKED 变 PASS。
3. 继续收 `Promise<unknown>` 基线（现 150 处）与孤儿导出基线（现为空数组，是硬约束）。
4. 批量重试/重建的失败归组还能再细分"环境类 vs 内容类"的动作文案。
