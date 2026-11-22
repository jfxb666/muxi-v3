# MUXI v0.2.0 之后下一版本方案规划请求（交给 ChatGPT 编制）

> **文档性质：** 这是一份**规划请求**，不是实施方案。请 ChatGPT 读完本文后，为 MUXI 编制下一版本（建议 **v0.2.1**，若范围评估为"大版本"可提 v0.3.0 并说明理由）的完整升级方案任务书——格式参照 `docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md`（B 方向任务书 v1.1，B-00 至 B-12 已全部完成）。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（唯一开发分支，已推送远端）
> **当前版本：** v0.2.0（已发布 Release https://github.com/jfxb666/muxi-v3/releases/tag/v0.2.0 ，含 NSIS 安装包 / blockmap / latest.yml）
> **HEAD 核对规则：** `git rev-parse HEAD` 必须等于 `git ls-remote origin refs/heads/codex/provider-inline-verification` 的值（编制时为 18c43b7）；以命令输出为准，不要以本文档中的 SHA 为准。
> **编制完成后：** 本地 Agent 会像执行 B 方向一样逐卡实施你编制的方案。
> **配套交互提示词：** `docs/chatgpt-interactive-prompt-v0.2.1-2026-11-22.md`（逐卡交互协作模式用）

---

## 1. 编制方案前必须读的仓库文件

1. `docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md` —— B 方向任务书 v1.1 与执行记录（§9：B-00 至 B-12 全部完成，含质量门禁数据）
2. `docs/chatgpt-interactive-prompt-v0.2.1-2026-11-22.md` —— 当前硬性约束、基线、遗留清单（本文的浓缩版）
3. `docs/danger-action-inventory-v0.2.0.md` —— 全仓 14 处 `window.confirm/prompt` 盘点与迁移结论（**下一轮最直接的素材**）
4. `docs/theme-css-audit-v0.2.0.md` —— theme.css 审计（2838 行 / 382 规则 / 72 重复选择器 / 0 等价块）与延期建议
5. `docs/auto-update-acceptance-v0.2.0.md` —— 自动更新真实验收协议（未验证，可补验）
6. `docs/user-workflow-and-ux-review-2026-11-21.md`、`docs/ui-ux-page-by-page-review-2026-11-21.md` —— 历史评审（P0/P1/P2）
7. `src/renderer/src/pages/`、`src/renderer/src/components/ui.tsx`（含 `ConfirmDialog`）、`src/renderer/src/lib/` —— 真实代码
8. `docs/ui-acceptance-v0.2.0-final/` —— 当前形态截图（12 页 × 5 尺寸 62 张）

**边界提醒：** 你没有终端权限，不要假设本地状态；本地执行由用户/本地 Agent 完成并把证据贴回。方案中的文件路径编制时给出即可，本地 Agent 开工前会按真实代码重新核查。

---

## 2. MUXI 当前已完成（截至 v0.2.0，全部已验收，勿当作待办）

### 2.1 生产主链路（v0.1.0 起具备，未变）
项目创建（授权确认）→ 递归扫描（FFprobe）→ 场景切分 + 关键帧 → 本地 ASR（可选）→ 可选云端剧情分析（请求预览 + 成本 + 逐次确认）→ 高光审核（证据/风险/区间/批量）→ 组合编排（校验/版本）→ 批量生产（预算门禁）→ FFmpeg 渲染（暂停/恢复/取消/重试）→ 自动 QA → 人工批准 → 导出（流复制 + SHA-256）。审核、QA、批准是三个独立门禁。

### 2.2 v0.1.6 + v0.1.7（A 方向）
12 页设计系统统一；帮助中心（6 分类 / 22→25 篇文章、搜索、深链）；12 页上下文帮助；首次制作引导；next-step.ts 单一推导；7 页错误帮助链接。

### 2.3 v0.2.0（B 方向，B-00 至 B-12，14 个提交）
- **B-01 项目重命名 UI**：项目卡铅笔入口 + 弹窗（Enter/ESC、失败保留输入）；复用既有 `muxi:projects:rename`，只改显示名不动目录。
- **B-02 高光审核快捷键**：←/→ 筛选内导航、Space 播放/暂停；输入框/播放器/按钮/弹窗场景不拦截（`lib/candidate-shortcuts.ts` 纯逻辑 + 9 单测）；刻意无快捷键审核。
- **B-03 真实运行任务数**：顶栏「任务 · N」（queued/running/qa_checking/paused 口径 = `lib/task-status.ts`）；12s 节流 + 隐藏暂停 + 任务中心页停轮询；失败保留真实值不用假 0。
- **B-04 任务中心刷新稳定**：请求序号防竞态 + 卸载保护 + 无变化跳过重渲染；输入草稿/选中/滚动/深链全保留。
- **B-05 危险操作统一确认**：`ConfirmDialog`（ui.tsx，默认焦点取消、busy 防重复）；迁移删除项目 + 素材移除 3 入口；**其余 11 处延期**（见 §3）。
- **B-06 错误帮助第二批**：candidates/composition/batches/clips/reports/backup 6 处错误横幅 → 真实帮助文章；防死链守卫测试；ClipsPage 列表错误不再静默吞掉。
- **B-07 素材筛选范围显式化**：「全选筛选结果（N）」+ 筛选摘要（状态/搜索/数量/已选中）+ 一键清空。
- **B-08 帮助同步**：重命名与目录区别、快捷键适用范围、任务计数口径、危险确认语义、OCR/视觉边界声明；全部文章 `verifiedAgainstVersion` → 0.2.0。
- **B-09 theme.css 审计**：**零代码改动**（0 个等价重复块）；延期建议见审计文档。
- **B-10 窄屏悬浮层**：批量审核提示移左下角（原与小幕 FAB 完全重叠）；640×800 几何断言 E2E。
- **B-11 自动更新验收协议**：9 步手册 + Token 安全 + 日志脱敏；**未验证**（无隔离环境与测试 Release）。
- **B-12 最终验收**：typecheck 0 / Vitest 42 文件 239 用例 / E2E 64/64 / 12 页×5 尺寸 62 张截图 / NSIS 打包 + 双冒烟 / Release v0.2.0。

### 2.4 v0.2.0 质量基线（下一轮的"不得回归"底线）
- typecheck 退出码 0；vitest **42 文件 / 239 用例**；Playwright Electron E2E **64 用例**（含真实 FFmpeg 渲染 + QA + 导出、预算阻断、12 页×5 尺寸审计、打包 IPC、真实 ASR）。
- Electron 实机截图累计 8 个验收目录；当前形态 = `docs/ui-acceptance-v0.2.0-final/`。
- 数据库 schema v11（11 个迁移）；Electron 35.7.5 + React 18 + TS 5.6 + Vite 6 + Tailwind 4 + zustand。

---

## 3. 下一轮候选素材（遗留与延期项，按价值排序）

### 3.1 B-05 延期：11 处原生 confirm/prompt 迁移（最高优先级候选）
清单与逐项结论在 `docs/danger-action-inventory-v0.2.0.md`。未迁移项：
1. ClipsPage 删除片段（不可逆，输出保留）
2. CandidatesPage 删除候选（不可逆）
3. CandidatesPage 确认人工核实（可重做，低风险）
4. RendersPage 取消渲染（可重试）
5. TasksPage 取消任务（可重试）
6. SettingsPage 删除 Provider（可重新配置）
7. SettingsPage 备份恢复（**保留原生**：E2E `page.on("dialog")` 契约依赖，迁移需同步改 E2E——注意契约规则）
8. SettingsPage 安装更新（真实更新链路，谨慎）
9. CompositionPage 恢复历史版本
10. CompositionPage `window.prompt` 驳回原因（需等价输入体验验证）
注意：`ConfirmDialog` 组件已就绪，迁移模式已验证（danger-confirm.spec.ts 5 用例可作模板）。

### 3.2 B-09 延期：theme.css 收敛（需先出可证明等价的验收方法）
- 7 个 `prefers-reduced-motion` 块、4 处 `@media (max-width: 1200px)` 等同断点合并（低成本候选）
- `.mui-btn` 等 5 层渐进定义重构（需要 getComputedStyle 全状态 diff + 五尺寸截图作门禁；工作量大，建议单独方案）
- 审计脚本 `scripts/theme-css-audit.mjs` 可复用复测。

### 3.3 真实环境补验（不算开发量，算验收量）
- 自动更新真实 0.1.7→0.2.0 安装（协议已就绪，需隔离环境 + 只读 Token + 用户授权）
- 真实付费 Provider 计费链路（需用户提供 Key 并单独授权）

### 3.4 更大范围项（需用户批准范围变更才可纳入）
批量审核 IPC、批次报告更新时间字段、多成片 ZIP 导出、OCR/视觉理解、任务偏好持久化。这些在 v0.2.0 任务书 §1.1 明确"不做"，纳入需单独立项。

---

## 4. 硬性约束（编制方案时必须原样写入任务书）

1. 不删除现有功能、字段、按钮、页面能力或既有 `data-testid`。
2. 不改 IPC channel/参数/返回契约/preload API；不改 DB schema v11 与迁移历史；不改 Provider 请求格式/鉴权/计费/重试/调用时机。
3. 不改核心生产门禁顺序：项目→扫描→分析→审核→编排→渲染→QA→批准→导出；帮助/引导不得绕过门禁。
4. 不改 E2E 依赖的可见文本/按钮名/路由/testid/交互顺序，包括但不限于：`QA_FAILED: 黑帧阻断`、heading 名、`步骤 1 / 4`、`超预算/预算内`、`审核人：`、任务中心 `错误码: 消息`。
5. 不加假数据/假进度/Mock 状态；统计由真实数据推导，分母为 0 不显示百分比。
6. 关键组件不依赖 `:nth-child` / `:first-child`，使用显式 class。
7. 版本号只在每轮首次应用代码变更时统一升一次（`npm run release:version -- x.y.z`，五处同步），此后逐卡不重复递增；纯文档/纯测试提交不触发版本变更。
8. 每轮发布用新 tag 新 Release，不覆盖旧资产；不推 main、不合并 PR。
9. 帮助文章只写已实现并验收的能力，维护 `verifiedAgainstVersion`；不得描述不存在的能力（OCR/视觉理解明确标注未启用）。

---

## 5. 要求 ChatGPT 产出的格式

1. **方案任务书**（放 `docs/`，命名 `muxi-v0.2.1-upgrade-plan-YYYY-MM-DD.md`）：
   - 最高优先级指令 + Git/工作区安全规则（参照 B 方向 §0）
   - 当前基线核查表 + 明确不做清单
   - 分阶段路线图 + 任务卡分解（建议 8–12 张，每卡含目标/P0/P1/改动范围/测试与验收/截图/交付回报模板）
   - 分层质量门禁（基线全量 → 每卡定向 → 每阶段回归 → 最终全量）+ 风险清单 + 执行记录表
2. **配套本地 Agent 执行提示词**（参照 `docs/codex-local-agent-prompt-v0.2.0-2026-11-22.md` 模式）
3. 若方案涉及新增 IPC / schema / Provider 行为 / E2E 文本契约变更：单独立项标注"需用户批准范围变更"，不得混入常规卡。
4. 工时按真实工作量估算（建议 8–14 小时），不填时、不凑数。
