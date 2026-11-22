# MUXI 代码审核 + 下一版本方案 + 打包发布请求（交给 ChatGPT）

> **文档性质：** 审核请求 + 规划请求。请 ChatGPT 按三阶段工作：**① 审核代码（只读）→ ② 与用户确定下一版本方向 → ③ 输出详细任务书**。本轮与上一轮的关键区别：**任务书必须包含发布卡**——经用户预先授权，方案完成后本地 Agent 将执行打包与 GitHub Release 发布（Tag + Release + 资产上传）。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（唯一开发分支，已推送远端）
> **HEAD 核对规则：** `git rev-parse HEAD` 必须等于 `git ls-remote origin refs/heads/codex/provider-inline-verification` 的值（编制时为 9c2b8b3）；以命令输出为准，不要以本文档 SHA 为准。
> **当前版本：** 0.2.1（代码与五处版本已就绪；**未打包、未打 Tag、未发布**）
> **已发布最新 Release：** https://github.com/jfxb666/muxi-v3/releases/tag/v0.2.0
> **产出落点：** 任务书放 `docs/muxi-v0.2.2-upgrade-plan-YYYY-MM-DD.md`（版本号可按你的范围评估调整，小版本 0.2.2 或大版本 0.3.0，说明理由）；本地 Agent 按任务书逐卡实施，最后一卡执行打包发布。

---

## 1. 三阶段工作流

### 阶段一：代码审核（只读）
按 §2 的 9 个维度审核仓库真实代码，每个发现给 **file:line 证据** 和严重级别（P0/P1/P2/P3）。输出【审核报告】：发现汇总表 + Top 问题清单 + 总体健康度结论。只报告事实，不开方案。

### 阶段二：方向确定（交互）
基于审核发现 + §3 遗留项，给 **3 个候选方向**（定位 / 工作块 / 工时 / 价值 / 风险），标注推荐项；**等用户确认后才进入阶段三**。

### 阶段三：详细任务书（可执行）
按 `docs/muxi-v0.2.1-upgrade-plan-2026-11-22.md`（C 方向 v1.1）的格式输出，额外要求见 §5——特别是**发布卡**的写法。

---

## 2. 审核维度与文件地图（阶段一用）

| # | 维度 | 主要看什么 | 关键文件 |
|---|---|---|---|
| 1 | 本轮改动质量 | C 方向 10 个提交的回归面：ConfirmDialog tone、焦点圈闭栈、electron-log hook、批次事务、migration 事务、backup realpath | `557f3be..9c2b8b3` 的 diff、`src/renderer/src/components/ui.tsx`、`src/main/services/logger.ts / batch-service.ts / backup-service.ts`、`src/main/database/migrations.ts` |
| 2 | 架构与 IPC 边界 | IPC 面暴露、preload 最小化、参数校验 | `src/main/ipc/register-ipc.ts`、`src/preload/index.ts` |
| 3 | 安全 | 路径遍历、密钥存储、media 协议、日志脱敏覆盖 | `src/main/services/`（secret-store/asset/export）、`src/main/protocols/` |
| 4 | 数据层 | 事务边界残留（plan-service saveVariantPlan 是否也该入事务）、索引、并发 | `src/main/services/plan-service.ts`、其他 *-service.ts |
| 5 | 代码质量 | 重复逻辑、超长文件（CompositionPage 800+ 行、SettingsPage 1200+ 行）、any 缺口 | `src/renderer/src/pages/*.tsx` |
| 6 | 性能与体积 | 轮询（AppShell 12s + TasksPage 2.5s）、232MB 安装包构成（whisper 双份？） | `package.json` build 段、`resources/whisper/` |
| 7 | 测试缺口 | 44 文件/265 单测 + 82 E2E 未覆盖路径（并发迁移、恢复中断、错误分支） | `tests/`、`e2e/` |
| 8 | UX/文档一致性 | 25 篇帮助文章 verifiedAgainstVersion=0.2.0 是否仍准确（C-01 后确认弹窗语义变化未入文）、危险确认文章保留场景示例 | `src/renderer/src/lib/help-content.ts` |
| 9 | 发布与运维 | electron-builder 配置、自动更新链路（v0.2.0 协议未验证）、签名状态、latest.yml 生成 | `package.json` build 段、`docs/auto-update-acceptance-v0.2.0.md` |

当前质量基线（全部真实执行）：typecheck 0；Vitest **44 文件 / 265 用例**；E2E **82/82**；12 页×5 尺寸 62 张截图（`docs/ui-acceptance-v0.2.1-final/`）。

---

## 3. 遗留项与候选方向素材

### 3.1 已知遗留
1. **3 处原生对话框保留**：CompositionPage 驳回原因 `window.prompt`（需等价输入控件方案）、SettingsPage 备份恢复（E2E dialog 契约）、安装更新（真实更新链路）——见 `docs/danger-action-inventory-v0.2.0.md` §四。
2. **theme.css 收敛**：7 个 reduced-motion 块、同断点 media 合并（低成本）；5 层渐进定义重构（需计算样式 diff 门禁）——见 `docs/theme-css-audit-v0.2.0.md`。
3. **自动更新真实验证**：v0.2.0 协议就绪（`docs/auto-update-acceptance-v0.2.0.md` §9 记录缺隔离环境+Token）；**本轮若发布 v0.2.1+，用户可提供环境后补验，任务书应含条件式验收卡**。
4. **plan-service saveVariantPlan 事务边界**：C-05 只保护了 generateBatchPlan；手动保存/恢复版本路径是否需要同样保护，请审核后定论。

### 3.2 更大范围项（纳入必须标"需用户批准范围变更"）
批量审核 IPC、批次报告时间字段、ZIP 导出、OCR/视觉、托盘/通知、导入导出工程文件。

---

## 4. 硬性约束（审核与方案都必须原样遵守）

1. 不删除现有功能、字段、按钮、页面能力或既有 `data-testid`；新增只增不改名。
2. 不改 IPC channel/参数/返回契约/preload API；不改 DB schema v11 与历史 migration SQL；不改 Provider 请求/鉴权/计费/重试/调用时机。
3. 不改生产门禁顺序与审核/QA/批准三条独立门禁。
4. 不改 E2E 依赖文本/路由/按钮名/交互顺序：`QA_FAILED: 黑帧阻断`、heading、`步骤 1 / 4`、`超预算`、`预算内`、`审核人：`、任务中心 `错误码: 消息`。
5. 不加假数据/假进度；帮助文章只写已实现能力并维护 `verifiedAgainstVersion`（全部 25 篇复核后才可整体升级版本号）。
6. 版本号在每轮首次应用代码变更时经 `npm run release:version -- x.y.z` 一次性升级（五处同步）；此后逐卡不递增。
7. Git 安全：禁 reset/clean/强推/覆盖式 stash；保护用户未提交改动（当前工作区有 ~78 个历史截图改动文件，全部属 docs/，不得混入提交）；每卡独立提交推送。
8. **发布边界（本轮特例）**：方案完成后按发布卡执行打包与发布是**用户已授权**的操作；除此之外不推 main、不合并 PR、不覆盖旧 Release 资产。

---

## 5. 阶段三任务书要求（含发布卡）

1. **格式**：参照 C 方向任务书 v1.1（最高指令/基线表/不做清单/路线图/任务卡/分层门禁/风险清单/执行记录表）。
2. **任务卡 8–12 张**：每卡含目标/开始前核查/P0+P1 范围/不做清单/建议文件/测试与验收/截图要求/工时。
3. **分层门禁**：基线全量（typecheck 0 / Vitest 44/265 / build / E2E 82）→ 每卡定向 → 每阶段回归 → 最终全量。
4. **发布卡（必须包含，用户已授权）**，写明：
   - 前置：最终门禁全绿 + 五处版本一致 + C-09 式条件核对完成
   - `npm run dist`（NSIS）→ `npm run release:smoke` + `npm run release:install-smoke -- out/MUXI-Setup-x.y.z.exe` 双冒烟
   - SHA-256 计算 → 发行说明（`docs/release-notes-x.y.z.md`，含新增/修复/质量门禁/已知限制/Errata 惯例）
   - 打 Tag（`v x.y.z`，指向发布 HEAD）→ GitHub Release 创建（API 或 gh，凭据仅环境变量）→ 资产上传（exe + blockmap + latest.yml）→ 发布后核验（tag/资产/SHA/页面）
   - 明确禁止：覆盖旧 Release 资产、force push、推 main
   - 发布后：更新执行记录与发行说明 Errata 惯例
5. **条件式自动更新验收卡**（若用户届时提供环境）：只能验证上一发布版本→新版本的真实链路。
6. 涉及新增 IPC/schema/Provider/E2E 文本契约的卡单独标注"需用户批准范围变更"。
7. 工时真实估算（建议 8–14 小时 + 发布 1 小时），不凑数。
