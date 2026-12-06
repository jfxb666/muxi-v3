# MUXI 代码审核 + 下一步方向 + 详细方案请求（交给 ChatGPT 编制）

> **文档性质：** 这是一份**审核请求 + 规划请求**，不是实施方案。请 ChatGPT 按三阶段工作：**① 审核代码（只读）→ ② 与用户确定下一步方向 → ③ 输出可直接执行的详细方案任务书**。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（唯一开发分支，已推送远端）
> **当前版本：** v0.2.0（已发布 Release https://github.com/jfxb666/muxi-v3/releases/tag/v0.2.0 ，含 NSIS 安装包 / blockmap / latest.yml）
> **HEAD 核对规则：** `git rev-parse HEAD` 必须等于 `git ls-remote origin refs/heads/codex/provider-inline-verification` 的值（编制时为 5e94585）；以命令输出为准，不要以本文档中的 SHA 为准。
> **产出落点：** 方案任务书放 `docs/muxi-v0.2.1-upgrade-plan-YYYY-MM-DD.md`，配套本地 Agent 提示词放 `docs/`；本地 Agent 会像执行 B 方向一样逐卡实施。

---

## 1. 三阶段工作流（ChatGPT 按此顺序推进）

### 阶段一：代码审核（只读，不改任何文件）
按 §2 的审核维度逐项审核仓库真实代码，每个发现给 **file:line 证据** 和严重级别（P0 阻塞 / P1 应修 / P2 建议 / P3 记录）。审核完先输出【审核报告】：发现汇总表（编号 / 维度 / 级别 / 证据 / 修复建议）+ 一段总体健康度结论。只报告事实，不开方案。

### 阶段二：方向确定（交互）
基于审核发现 + §3 的遗留项，给出 **3 个候选开发方向**，每个方向包含：一句话定位、包含的工作块、预估工时、价值、风险、推荐理由。明确标注推荐项，**等用户确认后才进入阶段三**（用户回复"按推荐"或选编号）。

### 阶段三：详细方案（可执行）
按 `docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md`（B 方向任务书 v1.1）的格式输出完整任务书，要求见 §5。

---

## 2. 审核维度与仓库文件地图（阶段一用）

| # | 维度 | 主要看什么 | 关键文件 |
|---|---|---|---|
| 1 | 架构与进程边界 | IPC 面是否过度暴露、preload 最小化原则、渲染进程越权 | `src/main/ipc/register-ipc.ts`、`src/preload/index.ts`、`src/main/index.ts` |
| 2 | 安全 | 路径拼接/遍历、密钥存储、`muxi-media://` 协议处理器、URL/导航校验、日志脱敏 | `src/main/services/`（asset/export/scan/secret-store/logger）、`src/main/protocols/` |
| 3 | 数据层 | schema v11 迁移质量、索引、事务、并发写 | `src/main/database/migrations.ts`、`src/main/services/*-service.ts` |
| 4 | 代码质量 | 重复逻辑、超长组件、`any`/类型断言缺口、死代码 | `src/renderer/src/pages/*.tsx`（12 页）、`src/renderer/src/lib/`、`theme.css`（对照 `docs/theme-css-audit-v0.2.0.md`） |
| 5 | 性能 | 轮询叠加（AppShell 12s + TasksPage 2.5s）、大列表渲染、启动时长、安装包体积构成（232MB） | `AppShell.tsx`、`TasksPage.tsx`、`electron-builder` 配置（package.json build 段） |
| 6 | 测试缺口 | 42 文件/239 单测 + 64 E2E 中未覆盖的核心路径（错误恢复/并发/边界值） | `tests/`、`e2e/` |
| 7 | UX / 可访问性 | 12 页逐页对照截图找缺口（键盘、对比度、触控、空态文案） | `docs/ui-acceptance-v0.2.0-final/`、`docs/user-workflow-and-ux-review-2026-11-21.md` |
| 8 | 文档一致性 | 25 篇帮助文章 `verifiedAgainstVersion: 0.2.0` 的声明是否仍与代码一致 | `src/renderer/src/lib/help-content.ts` |
| 9 | 技术债务清单核对 | 11 处未迁移 `window.confirm`、theme.css 72 个重复选择器、自动更新未验证 | `docs/danger-action-inventory-v0.2.0.md`、`docs/auto-update-acceptance-v0.2.0.md` |

审核参考基线（v0.2.0，全部真实执行）：typecheck 0；Vitest 42 文件 / 239 用例；E2E 64/64（真实 FFmpeg 渲染 + QA + 导出、预算阻断、12 页×5 尺寸审计、打包 IPC、真实 ASR）；NSIS 打包 + 双冒烟通过。

---

## 3. 遗留项与更大范围候选（阶段二的方向素材）

### 3.1 已知遗留（上轮明确延期，有文档依据）
1. **11 处原生 confirm/prompt 迁移**（`docs/danger-action-inventory-v0.2.0.md`）：ClipsPage 删除片段、CandidatesPage 删除候选/人工核实、RendersPage 取消渲染、TasksPage 取消任务、SettingsPage 删除 Provider、CompositionPage 恢复版本/驳回 prompt 等；备份恢复与安装更新两处因 E2E 契约/真实更新链路建议保留原生。`ConfirmDialog` 组件已就绪（ui.tsx），迁移模式已验证。
2. **theme.css 收敛**（`docs/theme-css-audit-v0.2.0.md`）：7 个 reduced-motion 块、同断点 media 合并（低成本）；`.mui-btn` 等 5 层渐进定义重构（需 getComputedStyle 全状态 diff 门禁，建议单独方案）。
3. **自动更新真实验证**（`docs/auto-update-acceptance-v0.2.0.md`）：协议就绪，缺隔离环境 + 只读 Token + 用户授权，属验收量不算开发量。
4. **真实付费 Provider 链路验证**：需用户提供 Key 并单独授权。

### 3.2 更大范围项（纳入必须单独立项"需用户批准范围变更"）
批量审核 IPC、批次报告更新时间字段、多成片 ZIP 导出、OCR/视觉理解、任务偏好持久化、桌面通知、系统托盘。

---

## 4. 硬性约束（审核和方案都必须原样遵守）

1. 不删除现有功能、字段、按钮、页面能力或既有 `data-testid`；新增 testid 只增不改名。
2. 不改 IPC channel/参数/返回契约/preload API；不改 DB schema v11 与迁移历史；不改 Provider 请求格式/鉴权/计费/重试/调用时机。
3. 不改核心生产门禁顺序：项目→扫描→分析→审核→编排→渲染→QA→批准→导出；审核、QA、批准三条独立门禁不可合并；帮助/引导不得绕过门禁。
4. 不改 E2E 依赖的可见文本/按钮名/路由/testid/交互顺序，包括：`QA_FAILED: 黑帧阻断`、heading 名、`步骤 1 / 4`、`超预算/预算内`、`审核人：`、任务中心 `错误码: 消息`。
5. 不加假数据/假进度/Mock 状态；统计由真实数据推导，分母为 0 不显示百分比；帮助文章只写已实现能力并维护 `verifiedAgainstVersion`。
6. 关键组件不依赖 `:nth-child` / `:first-child`，使用显式 class。
7. 版本号只在每轮首次应用代码变更时统一升一次（`npm run release:version -- x.y.z`，五处同步）；纯文档/纯测试提交不触发。
8. 发新版本用新 tag 新 Release，不覆盖旧资产；不推 main、不合并 PR。
9. Git 安全：严禁 `reset`/`clean`/强推/覆盖式 stash；保护用户未提交改动；每卡独立提交推送 `codex/provider-inline-verification`。

---

## 5. 阶段三输出的详细方案要求

1. **方案任务书**（`docs/muxi-v0.2.1-upgrade-plan-YYYY-MM-DD.md`）必须包含：
   - 最高优先级指令 + Git/工作区安全规则（参照 B 方向 §0）
   - 当前基线核查表 + 明确不做清单
   - 分阶段路线图（Phase 0 基线 → 若干阶段 → 最终验收）
   - **8–12 张任务卡**：每卡含目标 / 开始前核查项 / P0+P1 功能范围 / 建议改动文件 / 测试与验收（含定向测试命令）/ 截图要求 / 交付回报模板 / 预计工时
   - 分层质量门禁：基线全量（typecheck 0 / Vitest 42 文件 239 用例 / build / E2E 64）→ 每卡定向 → 每阶段回归 → 最终全量
   - 风险与防回归清单 + 执行记录表（初始状态）
2. **配套本地 Agent 执行提示词**（参照 `docs/codex-local-agent-prompt-v0.2.0-2026-11-22.md` 模式）。
3. 涉及新增 IPC / schema / Provider 行为 / E2E 文本契约变更的卡，单独标注"需用户批准范围变更"。
4. 工时按真实工作量估算，不填时不凑数；每卡独立提交推送。

---

## 6. 审核时的边界提醒

- 你没有终端权限，不要假设本地状态；本地执行由用户/本地 Agent 完成并把证据贴回。
- 方案中的文件路径编制时给出即可，本地 Agent 开工前会按真实代码重新核查。
- 不要把建议说成已完成；审核报告与方案里的每个结论都要能对应到仓库里的真实文件或提交。
