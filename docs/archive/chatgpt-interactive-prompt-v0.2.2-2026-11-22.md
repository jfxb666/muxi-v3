# MUXI v0.2.1 已完成：ChatGPT 交互式开发提示词（含打包发布授权）

> **用途：** 把本文件全文（或文末第 10 节开场消息）交给**浏览器版 ChatGPT**（已连接 GitHub 仓库 `jfxb666/muxi-v3`）。ChatGPT 按三阶段工作：**① 审核代码（只读）→ ② 与用户确定方向 → ③ 输出详细任务书**；之后本地 Agent 逐卡实施，最后一卡**打包并发布 GitHub Release**（用户已授权）。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `codex/provider-inline-verification`（唯一开发分支）
> **HEAD 核对：** `git rev-parse HEAD` = `git ls-remote origin refs/heads/codex/provider-inline-verification`（编制时 9c2b8b3，以命令输出为准）。
> **当前版本：** 0.2.1（五处一致；**未打包未发布**，无 v0.2.1 Tag）
> **最新已发布 Release：** https://github.com/jfxb666/muxi-v3/releases/tag/v0.2.0
> **本轮执行记录：** `docs/muxi-v0.2.1-execution-log-2026-11-22.md`（C-00~C-10 全记录）
> **规划请求：** `docs/chatgpt-v0.2.2-plan-request-2026-11-22.md`
> **发布说明惯例：** `docs/release-notes-v0.2.0.md`（含 Errata 节）

## 交互方式（三阶段 + 落地循环）

1. **阶段一 · 代码审核**：按 §2 的 9 个维度审核真实代码 → 输出【审核报告】（发现表 + Top 问题 + 健康度结论），只报事实。
2. **阶段二 · 方向确定**：给 3 个候选方向（定位/工作块/工时/价值/风险）+ 推荐，**等用户确认**。
3. **阶段三 · 任务书**：按 C 方向任务书格式输出完整方案（8–12 张卡 + **发布卡**），落到 `docs/`。
4. **落地循环**：ChatGPT 一次只发一张卡；本地执行后把命令/退出码/用例数/截图路径贴回；证据不足写"未验证"。**发布卡执行前，本地 Agent 会把发布内容摘要（版本、资产、SHA、发行说明）展示给用户做最终核对，确认后才打 Tag/发布。**

> 判断标准：任何"通过"必须能对应仓库提交、命令输出或截图；否则是计划不是完成。

## 当前状态卡素材（ChatGPT 开场陈述用，须以实际命令复核）

- 分支 `codex/provider-inline-verification`，HEAD 9c2b8b3（本地=远端）
- 版本 0.2.1（五处：package.json / package-lock / preload appVersion / app-meta / constants / AppShell 状态栏）；无 v0.2.1 Tag、无 Release
- 最新 Release v0.2.0（exe + blockmap + latest.yml）
- 质量基线：typecheck 0；Vitest **44 文件/265 用例**；E2E **82/82**；截图 `docs/ui-acceptance-v0.2.1-final/` 62 张
- 遗留：3 处原生对话框保留、theme.css 收敛、自动更新真实验证（协议就绪）、plan-service saveVariantPlan 事务边界待审核
- 工作区：~78 个未提交 docs/ 截图改动（历史验收产物），不得混入提交

## 本地 Agent 已完成的工作（C 方向 v0.2.1，逐卡摘要——完整版见规划请求 §3.5 与执行记录）

> 提交链：`557f3be`(C-01) → `97cafa7`(C-02) → `51974c5`(C-03) → `710b634`(C-04) → `7aca375`(C-05) → `5ae6d1c`(C-06) → `1810aab`(C-07) → `abada27`(C-08) → `e16459d`(C-09) → `9c2b8b3`(C-10)。ChatGPT 审核与编制方案时**以这些为已成立的事实，勿当作待办、勿重复建设**。

| 卡 | 做了什么 | 落点 |
|---|---|---|
| C-01 | 7 个 `window.confirm` 迁移到共享 ConfirmDialog（候选删除/人工核实、恢复版本、删片段、取消渲染、取消任务、删 Provider）；ConfirmDialog 新增 `tone="primary"` 非破坏性确认；版本切 0.2.1 | `ui.tsx` tone prop + 6 页面 + `e2e/native-confirm-migration.spec.ts` |
| C-02 | Dialog 键盘焦点圈闭：Tab/Shift+Tab 双向循环、面板态处理、禁用/隐藏元素排除、打开顺序栈（多弹窗仅最上层响应）、焦点返回、StrictMode 清理 | `ui.tsx` Dialog effect + `e2e/dialog-focus-trap.spec.ts` |
| C-03 | ErrorBanner 关闭按钮 aria-label；progressbar ARIA（clamp、indeterminate 无假值）+ `ariaLabel` 接 5 个调用点；Field 自动 htmlFor；帮助弹层复用共享 Dialog | `ui.tsx` + 5 页面 + `e2e/a11y-semantics.spec.ts` |
| C-04 | 主进程日志统一脱敏：electron-log v5 全局 hook（幂等）、10 类敏感模式、Error 保形/JSON 保结构/BigInt 降级；update-core errorMessage 入库前脱敏；Bearer 头语义保留 | `services/logger.ts` + `update-core.ts` + `tests/logger.test.ts` |
| C-05 | generateBatchPlan 全部写操作包进 BEGIN IMMEDIATE；失败/零结果整体回滚——修复"先删旧方案再失败丢数据"缺陷 | `services/batch-service.ts` + `tests/batch-service-plan.test.ts` |
| C-06 | 每个 migration 单事务原子提交（SQL+版本登记同事务）；事务内重读版本防 stale；schema v11 与历史 SQL 未变 | `database/migrations.ts` + `tests/migrations.test.ts` |
| C-07 | 备份恢复路径：逐级 lstat 拒 symlink + realpath containment（根自身 symlink 合法）；directoryBytes 不跟随；缺失交还"备份不完整"语义 | `services/backup-service.ts` + `tests/backup.test.ts` |
| C-08 | 文档校准（追加式）：危险清单加 C-01 后状态（字面剩 3 处）、theme-audit 更正（7 块）、release-notes v0.2.0 Errata（E2E 62→64）；帮助文章核对后无需修正 | 3 份 docs + `docs/muxi-v0.2.1-execution-log-2026-11-22.md` |
| C-09 | 自动更新条件核对：缺隔离环境与 Token → 保持"未验证"；零代码/零发布 | `docs/auto-update-acceptance-v0.2.0.md` §9 |
| C-10 | 最终门禁：typecheck 0 / Vitest 44/265 / build 0 / E2E 82/82；专用脚本 → `docs/ui-acceptance-v0.2.1-final/` 62 张（v0.2.0 目录零变更） | 本卡 + `scripts/ui-acceptance-final-v0.2.1.mjs` |

**可直接复用的基建**：ConfirmDialog（含 tone）、焦点圈闭 Dialog、logger 脱敏出口、vi.mock connection 测试模式、node:sqlite 种子 + `_electron.launch` E2E 模式、`scripts/ui-acceptance-final-*.mjs` 截图脚本模板。
**现成审核点**：plan-service saveVariantPlan/restorePlanVersion 事务缺口（C-05 只覆盖自动生成路径）；帮助文章"危险操作确认"语义描述可在核对后补充。

## 硬性约束（每张卡自检）

1. 不删除功能/字段/按钮/测试断言/帮助文章；testid 只增不改名。
2. 不改 IPC/preload API、DB schema v11、历史 migration SQL、Provider 行为、生产门禁与三条独立门禁。
3. 不改 E2E 契约文本：`QA_FAILED: 黑帧阻断`、heading、`步骤 1 / 4`、`超预算/预算内`、`审核人：`、`错误码: 消息`。
4. 不加假数据/假进度；帮助文章维护 `verifiedAgainstVersion`。
5. 版本号每轮首次代码变更一次性升（`npm run release:version -- x.y.z`）。
6. Git 安全：禁 reset/clean/强推/覆盖 stash；不混入用户 docs/ 截图改动；每卡独立提交推送。
7. **发布仅按发布卡执行一次**；不覆盖旧 Release 资产、不 force push、不推 main。

## 发布卡执行要点（本地 Agent 按任务书发布卡执行）

```bash
npm run dist                                        # NSIS → out/MUXI-Setup-x.y.z.exe
npm run release:smoke                               # 打包冒烟（integrity/whisper/签名状态）
npm run release:install-smoke -- out/MUXI-Setup-x.y.z.exe  # 真实安装+卸载验证（schema/迁移/卸载器）
node -e "..."                                       # SHA-256 计算并写入发行说明
# 发布内容摘要展示给用户 → 用户确认 → 打 Tag（指向发布 HEAD）→ Release 创建（凭据仅环境变量）
# 资产上传：exe + blockmap + latest.yml → 发布后核验（tag 指向/资产大小/SHA/页面可见）
```

- 发行说明模板参照 `docs/release-notes-v0.2.0.md`：新增/修复/质量门禁/已知限制（自动更新未验证要如实写）/Errata。
- 双冒烟失败 → 停止发布并报告，不得降门槛后强行发布。
- `out/` 内旧版本安装包（0.1.4~0.2.1 打包产物）不得删除。

## 逐卡执行闭环（本地 Agent）

1. 记录开卡 HEAD/分支/工作区；核对分支与远端。
2. 复核真实代码（不机械套用任务书文件名/行号）。
3. 最小实施计划（≤10 行）→ P0 → 定向测试 → typecheck → `git diff --check` → 关键态截图。
4. 阶段末全量回归（typecheck/test/build/e2e）。
5. 独立提交 + 推送；推送失败重试并如实报告。
6. 填写任务书交付模板；证据不足写"未验证"。

## 判断标准

任何"通过"= 功能实现 + 定向测试通过 + 证据（SHA/退出码/截图）齐备 + 推送成功。发布完成 = Tag 指向发布 HEAD + Release 页面可见 + 三资产齐全 + SHA 与本地一致。缺任一项写"部分通过/未验证"。

---

## 10. 开场消息（整段复制给浏览器 ChatGPT）

```text
你是 MUXI（Electron 35.7.5 + React 18 + TypeScript 5.6 的本地优先短剧生产桌面应用）的资深代码评审架构师与发布负责人。仓库 jfxb666/muxi-v3，开发分支 codex/provider-inline-verification，当前版本 0.2.1（代码就绪但未打包未发布），最新已发布 Release 为 v0.2.0。用户已预先授权：本轮方案完成后，本地 Agent 将执行一次打包与 GitHub Release 发布。

背景——本地 Agent 刚完成 C 方向（v0.2.1）全部 11 张卡，这些是既成事实，审核与方案编制必须以其为基础，勿当作待办、勿重复建设：
- C-01：剩余 7 个 window.confirm（候选删除/人工核实、恢复版本、删片段、取消渲染、取消任务、删 Provider）迁移到共享 ConfirmDialog；ConfirmDialog 新增 tone="primary" 非破坏性确认；版本切 0.2.1。
- C-02：共享 Dialog 键盘焦点圈闭（Tab/Shift+Tab 双向循环、面板态处理、禁用/隐藏元素排除、打开顺序栈、焦点返回、StrictMode 清理）。
- C-03：ErrorBanner 关闭按钮 aria-label；progressbar ARIA（clamp、indeterminate 无假值）+ ariaLabel 接 5 个调用点；Field 自动 htmlFor；PageHeader 帮助弹层改用共享 Dialog。
- C-04：主进程日志统一脱敏——electron-log v5 全局 hook（幂等安装）+ 10 类敏感模式；Error 保形/JSON 保结构/BigInt 降级；update-core errorMessage 入库前脱敏；Bearer 头语义保留（diagnostics 兼容）。
- C-05：generateBatchPlan 全部写操作包进 BEGIN IMMEDIATE 事务，失败/零结果整体回滚（修复先删旧方案再失败丢数据的缺陷）。
- C-06：每个 migration 单事务原子提交（SQL+版本登记同事务），事务内重读版本；schema v11 与历史 SQL 未变。
- C-07：备份恢复路径逐级 lstat 拒 symlink + realpath containment；directoryBytes 不跟随 symlink。
- C-08：文档校准（追加式 Errata）：危险清单 C-01 后状态、theme-audit 更正（7 块）、release-notes v0.2.0 Errata（E2E 62→64）。
- C-09：自动更新条件核对——缺隔离环境与 Token，保持"未验证"；本轮无发布授权未验证。
- C-10：最终门禁 typecheck 0 / Vitest 44 文件 265 用例 / build 0 / E2E 82/82；12 页×5 尺寸 62 张截图（docs/ui-acceptance-v0.2.1-final/）。
提交链：557f3be → 97cafa7 → 51974c5 → 710b634 → 7aca375 → 5ae6d1c → 1810aab → abada27 → e16459d → 9c2b8b3；详细逐卡证据见 docs/muxi-v0.2.1-execution-log-2026-11-22.md。

请先完整阅读该分支上的 docs/chatgpt-interactive-prompt-v0.2.2-2026-11-22.md 和 docs/chatgpt-v0.2.2-plan-request-2026-11-22.md（含全部引用文档），然后严格按三阶段工作。你没有终端权限：审核只读仓库真实代码，所有本地执行由我完成并把证据贴回；任何结论必须对应仓库里的真实文件（给出 file:line）或提交，没有证据就写"未验证"。

【第一阶段：代码审核（只读，不改任何文件）】
系统审核以下 9 个维度，每个发现给 file:line 证据和严重级别（P0 阻塞 / P1 应修 / P2 建议 / P3 记录）：
1. 本轮改动质量：审查 557f3be..9c2b8b3（C 方向 10 个提交）的 diff——ConfirmDialog tone 分支、Dialog 焦点圈闭与弹窗栈、electron-log 全局 hook 的调用签名兼容性、批次事务的回滚路径、migration 事务对隐式提交的处理、backup realpath 的 fail-closed 分支，找出回归风险与遗漏。
2. 架构与进程边界：register-ipc.ts 的 IPC 面与参数校验、preload 最小暴露、渲染进程越权。
3. 安全：路径遍历（asset/export/scan）、密钥存储（secret-store/safeStorage）、muxi-media:// 协议、日志脱敏覆盖与遗漏出口。
4. 数据层：plan-service 的 saveVariantPlan/restorePlanVersion 是否存在与 C-05 同类的事务缺口；索引与并发写。
5. 代码质量：重复逻辑、超长文件（CompositionPage/SettingsPage）、any 与类型断言缺口、死代码。
6. 性能与体积：AppShell 12s + TasksPage 2.5s 轮询叠加、大列表渲染、232MB 安装包构成与可裁剪项（resources/whisper 是否双份）。
7. 测试缺口：44 文件/265 单测 + 82 E2E 未覆盖的核心路径（并发迁移、恢复中断、错误分支）与脆弱测试。
8. 文档一致性：25 篇帮助文章（verifiedAgainstVersion 0.2.0）逐条与当前代码核对——特别检查 C-01 迁移后"危险操作确认"文章的保留场景示例与确认语义描述是否需要更新。
9. 发布与运维：electron-builder 配置、双冒烟脚本覆盖度、latest.yml/签名状态、自动更新链路（v0.2.0 协议未验证）的风险点。
审核完成后输出【审核报告】：① 发现汇总表（编号/维度/级别/证据/修复建议）；② P0→P3 Top 问题清单；③ 总体健康度结论（哪些可直接叠加功能，哪些先还债）。只报告事实，不开方案。审核时牢记：ConfirmDialog（含 tone）、焦点圈闭 Dialog、logger 脱敏出口、vi.mock connection 测试模式、截图脚本模板都是现成基建，方案应复用而非重建；plan-service 的 saveVariantPlan/restorePlanVersion 事务缺口是现成的数据层审核点。

【第二阶段：方向确定（交互，等我确认）】
基于审核发现 + 已知遗留（3 处原生对话框保留、theme.css 收敛、自动更新真实验证补验、plan-service 事务边界、更大范围项：批量审核 IPC/ZIP 导出/OCR——纳入需我批准范围变更），给我 3 个候选开发方向。每个方向必须包含：一句话定位、工作块列表、预估工时（真实估算，8–14 小时 + 发布约 1 小时）、价值、风险、推荐理由。明确标注推荐项，然后停下等我确认（我回复"按推荐"或选编号）。我不确认前不得进入第三阶段。

【第三阶段：详细任务书（可执行）】
按 docs/muxi-v0.2.1-upgrade-plan-2026-11-22.md（C 方向任务书 v1.1）的格式输出完整任务书，必须包含：
1. 最高优先级指令与 Git/工作区安全规则（禁 reset/clean/强推/覆盖式 stash；保护未提交的 docs/ 截图改动；每卡独立提交推送当前分支）。
2. 当前基线核查表 + 明确不做清单。
3. 分阶段路线图（Phase 0 安全基线 → 若干阶段 → 最终验收 → 发布）。
4. 8–12 张任务卡，每卡包含：目标、开始前必做核查项、P0/P1 功能范围、明确"不做什么"、建议改动文件、测试与验收（含定向测试命令）、截图要求、交付回报模板、预计工时。
5. 分层质量门禁：基线全量（typecheck 0 / Vitest 44 文件 265 用例 / build / E2E 82）→ 每卡定向 → 每阶段回归 → 最终全量；失败归类规则（既有失败/环境失败/本轮引入）。
6. 风险与防回归清单：必须列入 E2E 契约文本（QA_FAILED: 黑帧阻断、步骤 1 / 4、超预算/预算内、审核人：、任务中心 错误码: 消息）、data-testid 只增不改名、IPC/Schema/Provider 不可改。
7. 版本策略：npm run release:version -- x.y.z 五处同步且每轮只升一次；目标版本号由你在方案中建议（0.2.2 或 0.3.0，说明理由）。
8. 【发布卡（用户已授权，必须包含）】：前置条件（最终门禁全绿 + 五处版本一致）；npm run dist → release:smoke → release:install-smoke 双冒烟（失败即停止发布并报告，不得降门槛）；SHA-256 计算；发行说明 docs/release-notes-x.y.z.md（含新增/修复/质量门禁/已知限制——自动更新未验证要如实写/Errata）；打 Tag 指向发布 HEAD；GitHub Release 创建（凭据仅环境变量，不写入文件/日志）；资产上传 exe + blockmap + latest.yml；发布后核验（tag 指向/资产大小/SHA/页面可见）。明确禁止覆盖旧 Release 资产、force push、推 main。发布前本地 Agent 会把发布摘要展示给我做最终核对。
9. 条件式自动更新验收卡：仅当用户届时提供隔离环境与只读 Token 才执行，且只能验证上一发布版本→新版本的真实链路；否则保持"未验证"。
10. 执行记录表（初始状态）+ 统一交付回报模板。

【全程硬性规则】
- 不可违反：不改 IPC channel/参数/返回契约/preload API；不改 DB schema v11 与历史 migration SQL；不改 Provider 请求/鉴权/计费/重试/调用时机；不改审核/QA/批准三条独立门禁与导出门禁；不改 E2E 依赖的文本/路由/testid；不加假数据/假进度/Mock；帮助文章不得描述不存在的能力；关键组件不用 :nth-child。
- 需要新增 IPC/schema/Provider 行为/E2E 文本契约变更的卡，必须单独标注"需用户批准范围变更"。
- 一次只推进一个阶段；方案经我确认前不要写具体实现代码；不要把建议说成已完成。
- 发布是唯一一次对外动作：Tag 与 Release 只在发布卡内、且我最终核对发布摘要后才执行。
```
