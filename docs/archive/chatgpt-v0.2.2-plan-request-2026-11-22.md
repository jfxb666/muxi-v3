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

## 3.5 v0.2.0 → v0.2.1 本地 Agent 已完成的工作（C 方向，ChatGPT 必读——勿当作待办、勿重复建设）

> 详细逐卡记录（工时/Commit/证据）：`docs/muxi-v0.2.1-execution-log-2026-11-22.md`；此处为面向方案编制的摘要。10 个提交：`557f3be`（C-01）→ `97cafa7`（C-02）→ `51974c5`（C-03）→ `710b634`（C-04）→ `7aca375`（C-05）→ `5ae6d1c`（C-06）→ `1810aab`（C-07）→ `abada27`（C-08）→ `e16459d`（C-09）→ `9c2b8b3`（C-10）。

| 卡 | 本地 Agent 做了什么 | 落点（可复用资产） |
|---|---|---|
| C-01 | 把剩余 7 个 `window.confirm`（候选删除/人工核实、恢复版本、删片段、取消渲染、取消任务、删 Provider）迁移到共享 ConfirmDialog；取消/ESC/遮罩无副作用、busy 防重复；ConfirmDialog 新增 `tone="primary"`（人工核实为非破坏性主色确认）；版本一次性切 0.2.1 | `src/renderer/src/components/ui.tsx`（tone prop）、6 个页面、`e2e/native-confirm-migration.spec.ts`（8 用例） |
| C-02 | 共享 Dialog 键盘焦点圈闭：Tab/Shift+Tab 双向循环、面板态 Tab 处理、禁用/隐藏元素排除、打开顺序栈（多弹窗仅最上层响应）、关闭焦点返回、StrictMode 安全清理 | `ui.tsx` Dialog effect、`e2e/dialog-focus-trap.spec.ts`（6 用例） |
| C-03 | ErrorBanner 关闭按钮 aria-label；ProgressBar `role=progressbar` + clamp 的 valuenow（indeterminate 无假值）+ `ariaLabel` prop 接入 5 个调用点；Field 单输入自动 htmlFor 绑定；PageHeader 帮助弹层改用共享 Dialog（获得焦点圈闭/ESC/焦点返回），保留 testid | `ui.tsx`、5 个页面调用点、`e2e/a11y-semantics.spec.ts`（4 用例） |
| C-04 | 主进程日志统一脱敏：electron-log v5 hooks 全局出口（幂等安装），10 类敏感模式（sk-/github_pat_/gh[pousr]_/Bearer/api_key/access_token/refresh_token/authorization/client_secret/password），Error 保形脱敏、JSON replacer 保结构、BigInt 降级；update-core 的 errorMessage 入库/回 UI 前脱敏；Bearer 头语义保留（diagnostics 兼容） | `src/main/services/logger.ts`（sanitizeLogMessage/Value/Args + hook）、`update-core.ts`、`tests/logger.test.ts`（14 用例） |
| C-05 | generateBatchPlan 全部写操作（删旧方案/插新方案/segments/校验/批次状态）包进 BEGIN IMMEDIATE 事务；中途失败整体回滚；零结果路径先回滚再返回失败——修复了"先删旧方案再失败=丢失历史方案"的数据完整性缺陷 | `src/main/services/batch-service.ts`、`tests/batch-service-plan.test.ts`（3 用例含触发器注入失败） |
| C-06 | runMigrations 每个 migration 用 BEGIN IMMEDIATE：SQL 与 schema_migrations 登记同事务原子提交；事务内重读版本防 stale 重复应用；失败回滚无半应用状态（schema v11 与历史 SQL 未变，仅执行层） | `src/main/database/migrations.ts`、`tests/migrations.test.ts`（+2 用例） |
| C-07 | 备份恢复路径防护：resolveInside 逐级 lstat 拒绝 symlink + realpath containment（备份根自身的 symlink 合法）；directoryBytes 不跟随 symlink；缺失文件交还调用方"备份不完整"语义 | `src/main/services/backup-service.ts`、`tests/backup.test.ts`（+3 用例，含重算哈希的恶意备份模拟） |
| C-08 | 文档事实校准（追加式，不覆盖历史）：危险操作清单加 C-01 后状态（字面调用剩 3 处）、theme-audit 更正（reduced-motion 7 块）、release-notes v0.2.0 Errata（E2E 62→64）；25 篇帮助文章经代码核对无需修正，`verifiedAgainstVersion` 保持 0.2.0 | 3 份 docs 追加 + `docs/muxi-v0.2.1-execution-log-2026-11-22.md` |
| C-09 | 自动更新条件核对：旧安装包与 v0.2.0 资产齐备，缺隔离验收机与只读 Token → 状态保持"未验证"，审计记录入协议 §9；零代码/零发布 | `docs/auto-update-acceptance-v0.2.0.md` §9 |
| C-10 | 最终门禁：typecheck 0 / Vitest 44 文件 265 用例 / build 0 / E2E 82/82；专用脚本 `scripts/ui-acceptance-final-v0.2.1.mjs` → `docs/ui-acceptance-v0.2.1-final/` 62 张（12 页×5 尺寸逐页 5/5 + 引导页 + 助手面板），v0.2.0 目录零变更 | 本卡提交 `9c2b8b3` |

**对方案编制的直接含义：**
1. ConfirmDialog（含 tone）、焦点圈闭 Dialog、logger 脱敏出口已是基础设施——新方案直接复用，不要重复造。
2. C-01 后危险确认文章的"保留场景示例"仍准确，但**确认交互语义的描述（默认焦点/ESC/防重复）可以核对后补充**——这是文档一致性维度的现成素材。
3. plan-service 的 saveVariantPlan/restorePlanVersion 尚未做事务保护（C-05 只覆盖自动生成路径）——数据层维度的现成审核点。
4. E2E 从 64 → 82（+18：native-confirm 8、focus-trap 6、a11y 4），单测从 239 → 265（+26）——新方案的基线必须用这套数字。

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
