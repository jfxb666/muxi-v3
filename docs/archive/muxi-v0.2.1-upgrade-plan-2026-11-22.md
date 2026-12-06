# MUXI v0.2.1 可靠性与体验收尾升级任务书（C 方向）

> 文档版本：v1.1  
> 编制日期：2026-11-22  
> 仓库：`jfxb666/muxi-v3`  
> 唯一目标分支：`codex/provider-inline-verification`  
> 审核时远端 HEAD：`ca9e593`（仅是本次只读审计快照；执行时必须重新读取远端）  
> 当前已发布版本：`0.2.0`  
> 目标应用版本：`0.2.1`（本轮首次实际应用代码变更时只统一升级一次；不代表授权发布）  
> 规划工时：**10.25–12 小时**，C-00 至 C-10 共 11 张卡；不含外部 Windows 更新环境等待、Token 申请和用户验收等待。  
> 方案方向：**方向 1——产品可靠性与体验收尾**。  
> 配套本地 Agent 提示词：[`docs/codex-local-agent-prompt-v0.2.1-2026-11-22.md`](./codex-local-agent-prompt-v0.2.1-2026-11-22.md)。
> 本版：v1.1（2026-11-22 最终校准版）。在 v1.0 基础上补齐构建产物保护、历史截图目录保护、版本脚本文件清单、事务回滚语义与 v0.2.1 未发布边界。

---

## 版本与编号说明

- v0.2.0 的历史任务编号为 `B-00` 至 `B-12`，其任务书和执行记录作为历史基线保留。
- 本轮是新的 C 方向工作，**必须从 `C-00` 开始**，依次使用 `C-00` 至 `C-10`；不得沿用 B 编号，也不得重写历史 B 卡记录。
- `C-00` 是只读安全基线卡，不产生业务代码改动；之后才进入 C-01 至 C-09；C-10 为最终验收。
- 任何文档中出现的历史 B 编号，只用于说明 v0.2.0 已完成事项，不代表本轮卡号。

## 0. 给执行 Agent 的最高优先级指令

你正在维护一款已经发布 v0.2.0、拥有真实生产链路、SQLite 持久化数据、Electron 主/渲染进程边界和 E2E 文本契约的桌面应用。本轮是**增量可靠性修复**，不是重写、全仓重构、UI 大改版或功能扩张。只允许完成本任务书明确列出的范围。

如任务书与当前真实代码、用户工作区或更高优先级用户要求冲突，以真实代码和用户明确要求为准；先报告差异，不得自行扩大范围。每张卡开始前必须重新阅读相关代码、测试和当前工作区状态。

### 0.1 开工前必须阅读

1. 本文件：`docs/muxi-v0.2.1-upgrade-plan-2026-11-22.md`。
2. 本轮本地 Agent 提示词：`docs/codex-local-agent-prompt-v0.2.1-2026-11-22.md`。
3. 历史任务书：`docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md`（仅作 v0.2.0 历史记录，不覆盖本轮 C 卡）。
4. 危险操作历史清单：`docs/danger-action-inventory-v0.2.0.md`。
5. 自动更新验收协议：`docs/auto-update-acceptance-v0.2.0.md`。
6. 发布说明：`docs/release-notes-v0.2.0.md`。
7. 本任务卡涉及的真实源代码、单测、E2E 与 `package.json` 脚本。

### 0.2 Git 与工作区保护规则

只允许在 `codex/provider-inline-verification` 分支开展本轮工作。C-00 首先执行只读检查：

```bash
git status --short --branch
git branch --show-current
git rev-parse HEAD
git remote -v
git ls-remote origin refs/heads/codex/provider-inline-verification
```

硬性规则：

- **严禁** `git reset`、`git clean`、`git checkout -f`、强制切换分支、强制推送、覆盖式 stash、删除未知文件、全仓批量格式化。
- 不覆盖、丢弃、重写、暂存后删除或回滚用户/其他 Agent 已有改动；不把无关文件混入本轮提交。
- 不自动 rebase、merge、cherry-pick，不切换 main，不推 main，不合并 PR，不创建 Tag，不发布 Release。
- 每张卡独立审查 diff、独立提交；仅在工作区状态允许且没有混入用户改动时推送目标分支；不得 force push。
- 若工作区已有未提交改动，逐项记录归属。只允许在确认属于本任务的文件上进行精确修改；不能确认归属时暂停相关文件。
- 分支不符、本地与远端分叉、远端领先、冲突、权限失败、未跟踪文件归属不明时立即停止并报告；不得用 reset/rebase/覆盖手段自行“修复”。
- 不把 GitHub 远端写入动作包装成“本地提交成功”；分别记录 commit SHA 和 push 结果。

### 0.3 本轮不可突破的硬性边界

1. **IPC**：不新增、不删除、不改名 IPC channel；不改变现有 channel 参数、返回结构、错误契约或调用时机；不改变 preload 暴露 API。仅版本号元数据按版本脚本更新不视为 API 变更。
2. **数据库**：保持 schema v11；不新增/删除/修改表、列、索引、约束和迁移编号；不修改历史 migration SQL；允许在既有表上修正事务边界与测试。
3. **Provider**：不改变请求格式、鉴权、模型角色、计费、重试、超时或调用时机；不执行真实付费 Provider 请求。
4. **生产门禁**：不改变“项目→扫描→分析→审核→编排→渲染→QA→批准→导出”顺序；审核、QA、人工批准三条门禁保持独立；导出校验门禁不弱化。
5. **E2E 契约**：不修改 E2E 依赖的可见文本、按钮名称、路由、交互顺序和既有 `data-testid`。尤其保护：`QA_FAILED: 黑帧阻断`、既有 heading 名称、`步骤 1 / 4`、`超预算`、`预算内`、`审核人：`、任务中心 `错误码: 消息`。
6. **数据真实性**：不新增假数据、假进度、伪造成功状态；日志脱敏只改变敏感片段，不改变 UI 错误语义；统计仍由真实数据计算。
7. **功能保留**：不删除现有页面、按钮、字段、测试、帮助文章或 `data-testid`。新增测试标识只能新增，不得改名既有标识。
8. **样式边界**：本轮不做全局 theme.css 清理或视觉重设计；如修复可访问性，必须保持当前布局/颜色/尺寸语义并通过截图证明无非预期变化；关键组件不得依赖 `:nth-child` / `:first-child`。
9. **备份边界**：只修复备份输入路径的真实路径 containment / symlink 校验；不改变备份文件格式、字段映射或用户恢复流程。
10. **发布边界**：本轮不发布、不打 Tag、不覆盖 v0.2.0 资产。完成代码开发不等于可以对外发布 v0.2.1。

任何目标若必须突破以上边界，立即停止该卡并标注：**需用户批准范围变更**。不得自行实施。

### 0.4 版本策略

- 当前发布版本为 `0.2.0`。C-00 只记录版本值，不修改版本文件。
- **首次实际应用代码变更所在卡**，先核对 `scripts/bump-version.mjs` 的真实行为，再执行仓库现有脚本：
  ```bash
  npm run release:version -- 0.2.1
  ```
- 当前分支 `scripts/bump-version.mjs` 的已核查行为：更新 `package.json`、存在时更新 `package-lock.json`，并更新 `src/preload/index.ts`、`src/shared/app-meta.ts`、`src/shared/constants.ts`、`src/renderer/src/components/AppShell.tsx` 中的版本字符串。即“五处应用版本展示/常量 + package-lock 元数据（若存在）”，不是只改五个文件。执行前仍须核对本地脚本是否变化。
- 预期 diff 仅限上述版本元数据文件；若 lockfile 缺失则不创建，若出现其他文件变化或 preload API 结构变化，立即停止。记录脚本 diff 并逐项核对五处应用版本值一致。
- 本轮后续代码卡都保持 `0.2.1`；不得逐卡递增、不得重复运行版本脚本。
- 若脚本行为与预期不符、同步范围发生变化或需要手动改 IPC 契约，停止并报告。
- 纯文档/测试说明提交不触发版本更新；C-10 再次检查五处版本与构建元信息。
- 不运行 `npm run release:new`，不创建 Tag，不生成或上传 Release，不推 main。

### 0.5 统一质量门禁

先读取 `package.json`，只执行仓库当前真实存在的命令。当前仓库脚本基线包括 `npm run typecheck`、`npm test`、`npm run build`、`npm run e2e`；`npm run e2e` 会先执行打包步骤。若脚本在本地不同，以实际 `package.json` 为准并记录。

**A. C-00 全量基线**

- 记录分支、HEAD、远端 HEAD、工作区、未跟踪文件、版本值、Node/npm 版本、依赖安装状态。
- `npm run typecheck` 与 `npm test` 通常不覆盖发行目录，但仍须记录运行前后 `git status`。
- `npm run build` 会写入/覆盖 `dist/`；`npm run e2e` 会先执行 `npm run pack`，可能写入/覆盖 `dist/` 与 `out/` 下的 Electron 打包产物。运行前必须检查这些路径是否已存在、是否被 Git 忽略、是否包含用户需要保留的产物。
- 若 `dist/`、`out/` 或脚本会触碰的输出目录已有文件，**不得直接覆盖**。优先在保留当前工作区内容（包括需验证的用户改动）的临时副本/隔离工作目录中执行；无法安全创建隔离副本时，将相应基线标记为“因保护既有构建产物而未运行”，报告用户，不得删除、移动或覆盖原目录。
- 运行可安全运行的 typecheck、Vitest、build、E2E。测试基线必须记录真实退出码、实际文件数/用例数、耗时和失败列表；未运行的命令必须注明原因。
- 不可将文档历史数字当成刚刚执行的结果。仓库文件存在数量口径差异：`docs/release-notes-v0.2.0.md` 写 E2E 62 项，而 v0.2.0 方案记录 64 项；本次代码审计观察到 66 个 `test()` 声明，其中 2 个条件性 skip，理论上最多 64 项可运行。**这不是本地测试已通过的证明**。C-00 以 Playwright 实际报告为准，并在 C-08 校正文档口径。
- Vitest 文档记录基线为 42 文件 / 239 用例；必须重新运行确认当前实际值。

**B. 每卡定向门禁**

- 所有代码卡：相关定向测试、`npm run typecheck`、`git diff --check`。
- renderer 共用组件/键盘/焦点改动：相关组件测试与 E2E，必要时执行 `npm run build`。
- 主进程 logger、数据库事务、备份路径：相关 Vitest；必要时执行 build 与 packaged IPC/backup E2E。
- 每卡截图只截取本卡影响的页面/关键态；不要求每卡生成完整 12×5。

**C. 阶段门禁**

- Phase 1（C-01～C-03）、Phase 2（C-04～C-07）结束后，运行 typecheck、Vitest、build、E2E 完整套件。
- 阶段失败先归因并修复本阶段引入项；无法归因则暂停下一阶段。

**D. C-10 最终门禁**

- 再次完整运行 typecheck、Vitest、build、E2E。
- 按仓库已有脚本执行完整 Electron UI 验收，覆盖 12 个页面 × 5 个既定尺寸；核查所有本轮改动的键盘、弹窗、错误、日志、批次和备份场景。
- 若现有截图脚本与本地分支路径不同，先检查脚本，不得盲目运行覆盖历史证据目录。
- 真实自动更新若缺少独立 Windows 环境 / 旧版安装包 / 只读 Release 权限，结论保持“未验证”。

**共同规则**：不删除断言、不降低 timeout/阈值来制造通过、不屏蔽失败、不以 Mock 替代真实生产链路、不伪造截图。每次失败分类为“基线已有 / 环境问题 / 本轮引入 / 其他阶段引入”。构建/截图产生的临时产物必须落在明确的隔离路径或本轮专属输出目录；禁止覆盖历史截图和用户构建产物。

---

## 1. 当前基线与审核证据

以下内容是本轮只读远端审计记录，不替代 C-00 本地核对。文件行号以审核时的远端分支快照为参考；本地 Agent 开工时应重新定位函数和代码，不得仅按行号机械修改。

| 编号 | 当前观察 | 证据锚点 | C 方向处理 |
|---|---|---|---|
| AUD-C01 | 目前仍有 7 个适合迁移的 `window.confirm` 操作；另有 1 个 `window.prompt` 和 2 个应谨慎保留的原生确认场景 | `CandidatesPage.tsx:260,285`；`CompositionPage.tsx:371,418`；`ClipsPage.tsx:101`；`RendersPage.tsx:63`；`TasksPage.tsx:193`；`SettingsPage.tsx:360,430,505` | C-01 仅迁移 7 个 confirm；保留驳回原因 prompt、备份恢复原生对话框和更新安装原生确认 |
| AUD-C02 | 共享 Dialog 有 `role=dialog`、`aria-modal`、ESC 和焦点返回，但没有 Tab 焦点圈闭 | `src/renderer/src/components/ui.tsx:535-603` | C-02 补充键盘焦点约束和回归测试 |
| AUD-C03 | ErrorBanner 关闭按钮无明确 aria-label；ProgressBar 缺少标准 progressbar 数值语义；Field label 与输入元素未绑定 | `ui.tsx:411-435`、`307-334`、`Field` 定义附近 | C-03 小范围补充语义，不改变可见文本 |
| AUD-C04 | `logger.ts` 导出原始 electronLog；sanitizeLogMessage 仅处理少数令牌格式，并非统一输出边界 | `src/main/services/logger.ts:1-12`；`src/main/index.ts:62-68`；`src/main/services/update-service.ts:13-19`；`src/main/services/update-core.ts:183-220` | C-04 统一安全日志输出，避免敏感字段进入文件日志/更新状态 |
| AUD-C05 | 批次生成先删除旧 variants，再逐条写 variants/segments；缺少统一事务边界 | `src/main/services/batch-service.ts:249-360` | C-05 保证失败回滚并保留上一次有效方案 |
| AUD-C06 | migration 执行 migration SQL 与 schema_migrations 版本登记没有处于同一显式事务；`_migration_lock` 目前没有形成有效互斥 | `src/main/database/migrations.ts:417-447` | C-06 在 schema 不变前提下用 SQLite 事务保障单个 migration 与版本登记原子性 |
| AUD-C07 | 备份 `resolveInside` 仅做 `path.resolve` 字符串 containment，不解析 symlink 的真实目标 | `src/main/services/backup-service.ts:174-180`；恢复媒体读取位置约 `584-596` | C-07 拒绝 symlink 越界路径并补充测试 |
| AUD-C08 | Dialog/表单与帮助弹层有可访问性语义缺口；部分帮助声明与实际操作范围容易产生歧义 | `ui.tsx`；`src/renderer/src/lib/help-content.ts` | C-02/C-03/C-08 修复最小且能证明的问题 |
| AUD-C09 | 危险操作清单与代码现状的口径可能过期；release notes E2E 62 与方案文档 64 不一致；主题审计文档摘要 5/7 存在自相矛盾 | `docs/danger-action-inventory-v0.2.0.md`；`docs/release-notes-v0.2.0.md:32-44`；`docs/theme-css-audit-v0.2.0.md:12-16,46-49` | C-08 建立带日期的事实更正，不悄悄改写历史测试结果 |
| AUD-C10 | v0.2.0 自动更新旧版→新版安装验证明确未完成 | `docs/auto-update-acceptance-v0.2.0.md:1-13` | C-09 仅按条件补验；缺少环境则继续标记未验证 |

### 1.1 关键边界澄清

- 危险操作清单中的 14 行是历史逻辑操作/入口项，不等同于当前源代码 `window.confirm/prompt` 的字面调用数量。
- 当前审核对 renderer 指定页面检查到 10 个原生对话框调用点：7 个 confirm 适合迁移，1 个 prompt 需要输入能力，另 2 个 confirm 分别与备份恢复 E2E 契约、更新安装链路关联，应保留。
- 本轮不做 Provider 真实付费请求，不做全局 CSS 收敛，不新增批量导出/OCR/报告字段/任务偏好等功能。
- 安装包 232,734,160 bytes 是已发布资产大小，不作为本轮功能目标；本轮不做包体裁剪。

### 1.2 现有能力优先复用

- `ConfirmDialog` 已存在于 `src/renderer/src/components/ui.tsx`；本轮优先调用，不新建第二套确认框。
- `sanitizeLogMessage` 已存在；应在其基础上扩大覆盖范围，不另建平行日志系统。
- 数据库使用 `node:sqlite` `DatabaseSync`；可用同步 SQLite 事务，不引入 ORM 或依赖。
- 备份恢复已经使用数据库事务；C-07 只强化文件路径验证，不重构备份格式。
- 既有 UI / E2E 测试基建继续复用。

---

## 2. 明确不做清单

以下项目全部延期，不得夹带进本轮：

- 新增 IPC channel、preload API、参数/返回类型或新的任务计数查询。
- 数据库 schema 变更、migration 新增/重排/修改历史 SQL、添加索引/列/表。
- Provider 请求、角色绑定、计费、重试和自动调用逻辑修改；真实付费 Provider 验证。
- 批量审核 IPC、批次报告更新时间字段、ZIP/多成片导出、OCR、视觉理解、自动发布。
- 系统托盘、桌面通知、任务偏好持久化、遥测、云端同步。
- 全局 Dialog 重写、整个 UI 设计系统重构、theme.css 全量合并、视觉风格重做。
- 把 `window.prompt` 改成输入弹窗；该项需要单独的交互设计和语义验收。
- 迁移备份恢复与安装更新的原生确认；现有 E2E 和真实更新链路先保持不变。
- 发布 v0.2.1、创建 Tag、修改 GitHub Release 资产、推 main、合并任何 PR。

---

## 3. 分阶段路线图

| 阶段 | 任务卡 | 目标 | 阶段验收重点 |
|---|---|---|---|
| Phase 0：安全基线 | C-00 | 只读核对分支、工作区、版本、测试和真实文件结构 | 工作区安全；本地/远端关系明确；基线命令完成并分类 |
| Phase 1：交互可靠性与可访问性 | C-01～C-03 | 迁移 7 个适宜 confirm；Dialog 焦点管理；补齐控件语义 | 确认/取消语义不变；键盘操作可达；已有文本和 testid 不变 |
| Phase 2：数据与安全边界 | C-04～C-07 | 日志脱敏、批次事务、迁移事务、备份 symlink containment | 敏感信息不落日志；失败回滚；schema v11 不变；备份不能越界读取 |
| Phase 3：文档与发布验收准备 | C-08～C-09 | 校准技术债务/测试计数/帮助内容；自动更新条件式验收 | 文档与真实代码一致；真实更新无条件则明确未验证 |
| Phase 4：最终验收 | C-10 | 全量回归、12×5 UI 证据、真实工作流与 Git 交付核对 | 全量命令、截图、差异与未验证清单齐备 |

---

## 4. 任务卡（C-00 至 C-10）

> 所有卡片都必须按“核查 → 最小实施 → 定向测试 → diff 审核 → 证据 → 独立提交/推送（允许时）→ 报告”闭环。代码卡开始前先确认 C-00 没有阻塞项。

### C-00｜只读安全基线与质量门禁建立

**预计工时：0.5–0.75 小时**  
**性质：只读前置卡，不修改源码、测试、文档、版本或用户数据。** `build/e2e` 可能生成构建产物，必须遵守 §0.5 的隔离/保护规则，因此“只读”指不改项目源文件与用户既有内容，不代表构建命令没有文件系统写入。

**目标**：确认本地 Agent 所在工作区、分支、远端、版本、依赖与测试基线安全；将审计时的远端快照与实际本地状态对齐。

**开始前必做核查**
1. 执行 §0.2 的 Git 命令，记录原始输出。
2. 确认当前分支为 `codex/provider-inline-verification`；比较本地 HEAD 与远端 HEAD，不能只看历史文档里的 SHA。
3. `git status --porcelain=v1` 检查 staged / unstaged / untracked 文件，逐项注明归属；不明确即阻塞。
4. 读取 `package.json`、`scripts/bump-version.mjs`，检查五处版本值；C-00 不修改版本。
5. 检查本轮源文件、测试文件、E2E 文件是否与任务书锚点一致。
6. 记录 Node、npm、操作系统、依赖目录状态。

**P0 范围**
- 先运行 `npm run typecheck`、`npm test`，并记录运行前后 Git 状态。
- `build` / `e2e` 按 §0.5 的构建产物保护规则执行：只有确认不会覆盖用户已有 `dist/`、`out/` 等文件，或已在隔离副本中运行，才可执行。
- 记录每条命令退出码、实际测试数、耗时、失败详情；若因环境不可运行，写清具体原因，不得把“未运行”记为通过。
- 归类基线失败：历史/当前基线已有、环境导致、与本轮无关；不得修复或改动不属于本卡的代码。

**P1 范围**
- 输出基线报告并核对 B 历史任务文档与当前分支的 SHA 差异。
- 记录 E2E 的真实用例数，指出 62/64 文档口径差异，暂不改文档。

**明确不做**：不修改源码、测试、版本、文档或用户数据；不执行依赖升级、格式化、安装包发布或 Git 写操作。允许的 build/e2e 输出必须按 §0.5 落在安全隔离位置，不能覆盖现有产物。

**建议检查文件**：`package.json`、`scripts/bump-version.mjs`、五处版本源文件、`docs/*v0.2.0*`、`src/`、`tests/`、`e2e/`。

**测试与验收**：本卡没有代码测试；四条基线命令必须有真实结果。若 E2E 由于环境限制无法运行，明确阻塞 C-10 完整验收，但可由用户决定是否先做无依赖卡。

**截图要求**：无。

**完成定义**：工作区归属明确、分支正确、远端关系明确、版本核对有记录；四条基线命令均有真实执行结果，或明确记录因保护既有构建产物/环境限制而未执行的命令及原因。若分支/工作区安全性不清楚则“阻塞”；若仅 build/E2E 缺少安全运行条件则“部分通过”，C-01 是否继续须由用户明确决定。

**交付回报模板**：
```text
C-00 状态：通过/阻塞
分支 / 本地 HEAD / 远端 HEAD：
工作区状态与用户既有改动：
五处版本：
Node/npm/OS：
typecheck：退出码 / 耗时
Vitest：退出码 / 文件数 / 用例数 / 耗时
build：退出码 / 耗时
E2E：退出码 / 实际 passed/failed/skipped / 耗时
基线失败分类：
阻塞与风险：
是否允许进入 C-01：是/否
```

### C-01｜剩余 7 个危险确认操作迁移

**预计工时：1.5–1.75 小时**  
**优先级：P1**

**目标**：将当前仍使用 `window.confirm` 的 7 个适宜操作迁移到现有 `ConfirmDialog`，减少系统原生弹窗不一致，同时保留确认/取消的原有业务语义。

**开始前必做核查**
1. 对全仓 `window.confirm`、`window.prompt`、`confirm(` 做精确搜索，保存搜索结果；区分字面调用、封装调用、注释和测试。
2. 逐一核实以下 7 个 confirm 仍存在且未被其他提交修改：
   - `CandidatesPage`：删除候选；确认人工核对。
   - `CompositionPage`：恢复历史版本。
   - `ClipsPage`：删除片段。
   - `RendersPage`：取消渲染。
   - `TasksPage`：取消任务。
   - `SettingsPage`：删除 Provider。
3. 核实三类保留项：`CompositionPage` 的 `window.prompt` 驳回原因；Settings 备份恢复原生对话框（E2E 接收 dialog）；Settings 更新安装确认（保持现有真实更新链路）。若当前代码已有变化，以现状重新盘点。
4. 读取各操作 IPC 调用、状态更新、busy/loading 与成功/失败提示；不得在迁移时改动它们。
5. 检查 `ConfirmDialog` API 与既有测试模式。

**P0 功能范围**
- 对上述 7 个操作使用现有 `ConfirmDialog`；每个弹窗准确说明对象与动作，不编造影响范围或可恢复性。
- `ConfirmDialog` 当前确认按钮若固定使用危险色，先核实并为非破坏性“确认人工核对”提供语义正确的中性/主按钮样式；默认仍保持现有危险操作样式，新增 prop 必须有默认值且不得改变其他调用点。
- 确认后仍执行原先同一个业务函数、同一 IPC 调用和同一状态变更；取消、ESC、遮罩关闭不得执行操作。
- 异步执行时使用现有/局部 busy 状态防止重复触发；完成/失败的现有反馈保留。
- 若“确认人工核对”本质为可逆状态确认，按钮文案必须描述真实动作，不得伪装成破坏性删除。

**P1 功能范围**
- 确认后对话框关闭时焦点回到原操作入口；默认焦点落在取消按钮。
- 在现有 E2E 测试旁增加确认、取消、ESC、重复点击和错误分支覆盖；能共用 fixture 时优先复用。

**明确不做**
- 不迁移 `window.prompt`；不迁移备份恢复与更新安装两个原生确认。
- 不改业务函数、IPC/preload、返回契约、生产门禁或确认前校验。
- 不改既有可见文案契约和现有 `data-testid`；新增 testid 只增不改名。

**建议改动文件**：`CandidatesPage.tsx`、`CompositionPage.tsx`、`ClipsPage.tsx`、`RendersPage.tsx`、`TasksPage.tsx`、`SettingsPage.tsx`、相关 `e2e/danger-confirm*.spec.ts` / page spec、`tests/`。

**测试与验收**
- 每个操作至少覆盖一次确认成功和一次取消无副作用；高风险异步操作覆盖 busy 防重复。
- `npm run typecheck`、`npm test`、相关 Playwright spec（先从 `npx playwright test --list` 查到精确路径，再执行）。
- 全仓字面调用搜索结果应剩下明确的 3 个保留场景（或按当前实际代码重新说明）；不得为了达到数量删掉合法调用。
- 验证 IPC channel / 参数 / 返回值 diff 为零。

**截图要求**：Candidates、Composition、Clips、Renders、Tasks、Settings 的确认态至少各一张；取消/确认后状态至少覆盖代表性高风险场景；1440×900 与 640×800 检查弹窗不溢出。

**交付回报模板**：按 §5 通用模板，并附 7 个操作逐项核对表、剩余原生 dialog 的理由、搜索结果文件路径。

### C-02｜共享 Dialog 键盘焦点圈闭与恢复

**预计工时：1.5–1.75 小时**  
**优先级：P1**

**目标**：完善共享 `Dialog` 的键盘操作，使打开弹窗后 Tab / Shift+Tab 无法把焦点移出当前活动弹窗，同时保留 Escape 和关闭后的焦点恢复。

**开始前必做核查**
1. 阅读 `src/renderer/src/components/ui.tsx` 中 `Dialog`、`ConfirmDialog` 的实现和所有调用点。
2. 搜索项目中是否存在 Dialog 嵌套、Portal、额外自定义 modal 或输入控件 autofocus。
3. 核实 `onClose` 的生命周期、多个 Dialog 同时 open 时的事件监听行为、默认焦点规则。
4. 检查现有焦点相关 E2E 与 `data-testid`，不得改变测试契约。

**P0 功能范围**
- 打开 Dialog 后，焦点保持在当前最上层弹窗的可聚焦元素中。
- Tab 到最后一个可聚焦元素时循环到第一个；Shift+Tab 从第一个循环到最后一个。
- 弹窗内没有可聚焦子元素时，焦点保留在 dialog panel 本身。
- Escape 关闭语义不变；关闭后把焦点恢复到打开弹窗前的有效元素。
- 关闭/卸载时清除事件监听和 requestAnimationFrame；React StrictMode 下不得重复监听或残留。

**P1 功能范围**
- 处理禁用按钮、隐藏元素、`tabIndex=-1`、可编辑元素和动态内容；只将可见、可用、可 Tab 的元素纳入循环。
- 若仓库存在嵌套弹窗，只有最上层弹窗处理 Tab/Escape；若不存在，仍须测试同时 open 时不会双重响应。
- ConfirmDialog 默认焦点仍落在取消按钮，不因焦点圈闭改成确认按钮。

**明确不做**：不新增 UI 依赖；不重写 Portal；不改 Dialog 视觉；不改现有弹窗可见文案、按钮顺序和 testid；不对页面全局做快捷键重构。

**建议改动文件**：`src/renderer/src/components/ui.tsx`、相关 UI 单测（若已有）和 Dialog/ConfirmDialog E2E spec。

**测试与验收**
- 覆盖第一/最后焦点循环、Shift+Tab 反向循环、无焦点项、取消/确认按钮禁用、ESC、遮罩关闭、焦点恢复、组件卸载、StrictMode。
- `npm run typecheck`、相关 Vitest、Dialog/ConfirmDialog E2E。
- 全量 E2E 文本与既有测试 ID 不变。

**截图要求**：通用 Dialog 首焦点态、ConfirmDialog 取消默认焦点态、窄屏弹窗态；截图是辅助证据，键盘实测与自动化测试才是焦点行为验收依据。

**交付回报模板**：按 §5，并附 Tab 顺序说明与每个焦点场景测试结果。

### C-03｜基础可访问性语义补齐

**预计工时：0.75 小时**  
**优先级：P2**

**目标**：修复共享 UI 组件中可明确证明的 ARIA / label 语义缺口，不改变可见文本和布局。

**开始前必做核查**
1. 核实 `ErrorBanner`、`ProgressBar`、`Field`、`PageHeader` 帮助弹层当前实现及所有调用点。
2. 检查 ProgressBar 的 `value` 与 `indeterminate` 传入值是否真实；不把忙碌状态误显示为百分比。
3. 检查 Field children 的使用方式，避免改动影响已有复杂布局。
4. 检查 `PageHeader` 帮助弹层是否能安全复用 Dialog，若复用会改变交互契约则采用最小补丁。

**P0 功能范围**
- ErrorBanner 的关闭按钮有明确且稳定的可访问名称（例如“关闭错误提示”），可通过 `aria-label` 提供，不改变可见内容。
- determinate ProgressBar 使用 `role="progressbar"`、`aria-valuemin="0"`、`aria-valuemax="100"`、经过 clamp 的 `aria-valuenow`，并确保有可访问名称（优先复用上下文标题，必要时增加可选 `aria-label`）；indeterminate 状态不提供虚假的 `aria-valuenow`，用适当的 indeterminate 语义。
- Field 将 label 与输入控件建立真实关联：优先使用显式 id/htmlFor；若 children 可能包含多个控件，必须检查所有调用点，禁止错误地把一个 label 绑定到多个输入。

**P1 功能范围**
- PageHeader 帮助弹层提供可访问标题关联、Escape 关闭、焦点进入和焦点返回；可复用共享 Dialog 时优先复用。
- 为修改增加语义测试，且确保屏幕阅读器语义不改变原有视觉文本。

**明确不做**：不对全站每个按钮做无差别 ARIA 改造；不改变 ProgressBar 数值来源；不增加进度假值；不改错误消息字符串和 `data-testid`。

**建议改动文件**：`src/renderer/src/components/ui.tsx`、Field 的实际调用页（仅当需要传入 id）、对应 component/page tests。

**测试与验收**
- ProgressBar 的 0、100、中间值、超界 clamp、indeterminate 语义和可访问名称均有测试。
- ErrorBanner 关闭按钮可通过 role/name 定位。
- Field label 点击聚焦正确输入；没有 id 冲突。
- 帮助弹层键盘关闭、焦点返回通过 E2E。
- 执行 typecheck、相关 Vitest、相关 Playwright spec。

**截图要求**：至少一张 ErrorBanner、determinate/indeterminate ProgressBar、Field 表单与 PageHeader 帮助弹层截图；对照基线确认布局无漂移。

**交付回报模板**：按 §5，并附语义属性逐项核验表。

### C-04｜主进程日志出口统一脱敏

**预计工时：1 小时**  
**优先级：P1**

**目标**：减少 API Key、Bearer token、GitHub Token 等敏感信息进入 electron-log 文件或更新状态；保持现有调用点的 logger 使用方式和业务行为。

**开始前必做核查**
1. 阅读 `src/main/services/logger.ts`、`src/main/index.ts` 全局异常处理、`src/main/services/update-service.ts`、`update-core.ts`。
2. 全仓搜索 `log.`、`electronLog`、`console.`、`sanitizeLogMessage`，确认调用方法、参数形态、日志 transport 配置和是否存在绕过 logger 的输出。
3. 阅读安装的 `electron-log` 类型/官方本地包文档，确认可用 hook / transport / format API；不得猜测 API。
4. 检查 Error、嵌套对象、数组、字符串模板和格式化参数在现有日志中的形态。

**P0 功能范围**
- 建立统一脱敏入口，至少覆盖当前已有格式：`sk-...`、`github_pat_...`、`gh[pousr]_...`、`Bearer ...`、`api_key=...`。
- 结合真实代码增加常见敏感键值脱敏：`apiKey`、`access_token`、`refresh_token`、`authorization`、`password`、`secret` 等；只对明确敏感字段名/模式处理，避免把正常业务文本过度抹除。
- 保证 logger 所有常用等级/方法的调用签名兼容；不允许为了脱敏导致参数丢失、错误对象栈丢失或日志格式损坏。优先采用经当前 `electron-log` 版本文档/类型验证的 formatter/transport 或兼容适配层；禁止凭猜测 monkey-patch logger 内部属性。
- 全仓调用点审计后，所有由应用代码主动写出的日志必须经过安全出口；第三方依赖内部日志等无法可靠拦截的范围必须列入“未覆盖出口”，不可承诺绝对零泄漏。
- 更新状态中的 `errorMessage` 若来源于异常，保存/展示前对敏感片段脱敏；普通诊断信息保留，IPC 返回结构和错误码不变。

**P1 功能范围**
- 补充字符串、嵌套对象、Error.message、Error.stack、数组和多参数日志测试。
- 对全局 `uncaughtException` / `unhandledRejection` 输出点核验脱敏是否生效。

**明确不做**：不修改 IPC 错误返回契约；不改变 UI 错误提示结构；不更改 Provider 调用或密钥存储；不清空日志；不声称对所有第三方原生日志都完全脱敏，需列出已覆盖和未覆盖出口。

**建议改动文件**：`src/main/services/logger.ts`、`src/main/index.ts`、`src/main/services/update-service.ts` / `update-core.ts`、`tests/logger.test.ts`（若已有则更新现有文件）。

**测试与验收**
- 用不具备真实凭据的合成 token 样本验证输出中只存在 redacted 标记；测试样本不得使用真实用户密钥。
- 验证调用 `log.info/warn/error` 与当前仓库使用的其他等级不抛异常，Error stack 仍有可诊断信息且敏感片段被替换。
- 验证更新状态 `errorMessage` 不含测试 token。
- `npm run typecheck`、logger/update 相关 Vitest、`npm run build`。

**截图要求**：无；使用测试输出/脱敏日志样例作为证据。日志样例不得包含真实密钥、真实本机路径或用户数据。

**交付回报模板**：按 §5，并附 logger 调用点审计表、脱敏规则、覆盖范围和未覆盖出口。

### C-05｜批次方案生成事务保护

**预计工时：1.25 小时**  
**优先级：P1（数据完整性）**

**目标**：批次重新生成方案时，如果写入中途失败或最终无法生成有效方案，不得先删除用户已有方案再留下半成品；在现有数据库 schema 与函数/IPC 返回契约内完成原子性保护。

**开始前必做核查**
1. 阅读 `src/main/services/batch-service.ts` 的 `generateBatchPlan`、`validateVariant` 与相关数据库调用。
2. 搜索 `db.exec("BEGIN")`、`BEGIN IMMEDIATE`、事务 helper，确认是否存在外层事务或嵌套事务。
3. 核查 variants / variant_segments 的外键级联关系、批次状态更新与现有失败语义。
4. 阅读 `tests/batch-service.test.ts` 或对应 batch 测试，确认 fixture 和故障注入方法。

**P0 功能范围**
- 将删除旧 variants、插入新 variants、插入 segments、`validateVariant` 和更新 batches 状态放入同一个 SQLite 事务；开工前确认 `validateVariant` 没有自行开启/提交事务或产生事务外副作用。
- 事务在所有写入/校验成功且至少生成一条有效 variant 后提交。
- 若中途 SQL/校验异常，回滚整个事务，确保旧 variants、旧 segments、batch 状态均保持事务前状态；异常继续按现有上层错误处理语义传播。
- 若生成结果为 0 条且函数原本返回 `ok: false`，必须先回滚整个事务，再返回既有兼容的失败结果结构；不得提交“删除旧方案 + 更新成可渲染状态”的部分结果。
- 事务实现必须符合当前 `DatabaseSync` 用法，不引入 schema 变更。

**P1 功能范围**
- 加入故障注入测试：模拟插入 variant_segment 失败、validateVariant 失败、生成 0 条；断言旧方案与批次状态完整保留。
- 正常生成测试断言新方案及 segments 正确落库、旧方案按原有成功语义替换。

**明确不做**：不新增批次状态、列、索引或 IPC；不改变候选筛选/去重算法、生成数量或 Provider 行为；不重写整个 batch service。

**建议改动文件**：`src/main/services/batch-service.ts`、对应 `tests/batch-service.test.ts`。

**测试与验收**
- 成功、异常中断、零结果、重复执行四类场景通过。
- 对比事务前后 variants、variant_segments、batches 对应记录；失败时应逐字段不变。
- `npm run typecheck`、批次服务定向 Vitest、相关 batch E2E、`npm run build`。

**截图要求**：批次生成成功态与生成失败提示态各一张；截图只证明 UI 呈现，数据库回滚必须由测试断言证明。

**交付回报模板**：按 §5，并附事务边界说明与 rollback 测试证据。

### C-06｜数据库 migration 与版本登记原子化

**预计工时：1–1.25 小时**  
**优先级：P1（升级可靠性）**

**目标**：确保单个 migration 的 SQL 执行与 `schema_migrations` 版本登记在同一事务中完成；失败时两者一起回滚，不改变 schema v11 与历史 migration 内容。

**开始前必做核查**
1. 阅读 `src/main/database/migrations.ts` 全部 `MIGRATIONS` 与 `runMigrations`。
2. 确认 SQLite DDL 在当前 node:sqlite/SQLite 版本中的事务行为；确认 PRAGMA 的执行时机。
3. 核查 `_migration_lock` 当前创建和使用情况；不因“锁表未使用”直接删除表或加列。
4. 阅读 `tests/migrations.test.ts` 的建库、版本、幂等测试，建立 v10 旧库 fixture 的最小方案。

**P0 功能范围**
- `PRAGMA journal_mode`、`foreign_keys` 等需要在事务外执行的配置保持在正确位置。
- 每个未应用 migration 使用 SQLite 写事务（如 `BEGIN IMMEDIATE`）；进入事务后重新读取该版本是否已应用，避免使用事务外 stale Set 做最终判断。
- migration SQL 与 `schema_migrations` 对应版本 INSERT 在同一事务中执行；全部成功 commit，任意失败 rollback 并向上抛出。
- 不变更 migration SQL 字符串、编号、名称、历史顺序或 schema v11 最终结构。
- 不新增表/列/索引；现有 `_migration_lock` 的处理只能按不改 schema 的方式做最小兼容，不能借机移除或增加结构。

**P1 功能范围**
- 增加 v10→v11 成功升级 fixture，验证 v11 列/索引和 backfill。
- 注入版本记录失败（例如对 `schema_migrations` 设置测试触发器使版本 INSERT 失败），断言 v11 DDL 一并回滚且版本未登记。
- 对同一 DB 重复调用 `runMigrations`，确认幂等；若可构建安全的双连接/锁等待测试，覆盖并发；无法真实并发时不得声称并发测试已完成。

**明确不做**：不添加 schema migration；不变更数据库数据语义；不“修复”历史迁移 SQL；不新增锁表/锁字段；不修改数据库文件格式或用户数据。

**建议改动文件**：`src/main/database/migrations.ts`、`tests/migrations.test.ts`。

**测试与验收**
- fresh DB、v10→v11、重复运行、版本写入失败回滚场景通过。
- 迁移后 `PRAGMA table_info`、索引查询和 schema_migrations version 与原 schema v11 契约一致。
- `npm run typecheck`、migration 定向 Vitest、相关数据库集成测试、`npm run build`。

**截图要求**：无；提供测试数据库结构断言与测试结果。

**交付回报模板**：按 §5，并附 migration 事务流程、失败回滚前后结构证据。

### C-07｜备份恢复 symlink 路径越界防护

**预计工时：0.75 小时**  
**优先级：P1（本地恶意备份防护）**

**目标**：备份恢复读取媒体文件时，不仅检查字符串路径在备份目录之下，还必须验证真实文件系统路径没有通过 symlink 指向备份目录外。

**开始前必做核查**
1. 阅读 `src/main/services/backup-service.ts` 的 `resolveInside`、`directoryBytes`、备份校验和恢复媒体复制调用。
2. 搜索所有使用 `resolveInside` 的调用点，确认输入是相对路径还是允许绝对路径。
3. 检查备份目录由应用选择/解压/用户提供的边界，确认路径分隔符、Windows 盘符和符号链接行为。
4. 阅读 `tests/backup.test.ts` 的临时目录、备份 fixture、restore rollback 测试。

**P0 功能范围**
- 对被读取的备份媒体路径执行规范化和真实路径验证：分别解析真实备份根目录与真实文件目标，并确认目标严格位于根目录内（根目录本身不算文件目标）。
- 默认拒绝路径链上的 symlink；若要允许备份根目录内部 symlink，必须证明其不会逃逸且有对应测试。对文件打开/复制时考虑检查与使用之间的竞态（TOCTOU）；优先采用当前 Node/平台支持的安全打开方式，无法可靠约束时 fail closed。
- 对必须存在的媒体文件，验证最终目标是普通文件而非目录/设备；错误信息保持可理解，不泄露不必要的外部绝对路径。
- 在 `directoryBytes` 等递归遍历备份目录的路径上，使用 `lstat`/Dirent 明确识别 symlink，禁止跟随 symlink 统计或读取根外数据。

**P1 功能范围**
- 测试正常嵌套媒体文件、`../` 路径、绝对路径、内部 symlink、指向外部文件的 symlink、缺失文件。
- Windows 不具备创建 symlink 权限时，记录测试 skip 原因；仍需通过可运行的平台验证核心 `realpath` containment，不能用普通字符串测试替代。

**明确不做**：不改变备份 JSON 格式和 SHA256 规则；不改备份/恢复 IPC；不变更目录布局；不新增依赖；不对整个文件系统做通用沙箱重构。

**建议改动文件**：`src/main/services/backup-service.ts`、`tests/backup.test.ts`。

**测试与验收**
- 外部 symlink 恢复必须失败，且不得复制/读取外部目标内容；正常备份恢复仍成功。
- 恢复事务发生失败时原有 rollback 行为不退化。
- `npm run typecheck`、backup 定向 Vitest、backup restore E2E（若当前仓库存在）、`npm run build`。

**截图要求**：成功/拒绝恢复提示可各一张；symlink 证明以测试结果为主。

**交付回报模板**：按 §5，并附 symlink 测试在实际 OS 上运行/skip 的说明。

### C-08｜文档事实校准与遗留清单更新

**预计工时：0.5–0.75 小时**  
**优先级：P2**

**目标**：将 v0.2.0 技术债务清单和产品帮助说明校准到 C-01～C-07 的真实代码状态，修正文档计数冲突，但保留历史事实和审计轨迹。

**开始前必做核查**
1. 重新搜索原生 `window.confirm/prompt` 调用点，将字面调用点与逻辑入口数量分开计数。
2. 检查 `docs/danger-action-inventory-v0.2.0.md` 的历史 B-05 结果与当前代码是否一致。
3. 对照 `docs/release-notes-v0.2.0.md`、`docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md` 的 E2E 数字，提取当时真实 Playwright 报告（若仓库中无可核验证据则记录“来源未找到”）。
4. 检查 `docs/theme-css-audit-v0.2.0.md` 摘要的数字与后续列举是否一致。
5. 只更新经代码/测试/历史报告证明的帮助文章；Provider 角色使用说明不得根据 UI 上有下拉框就推断生产链路已使用。

**P0 功能范围**
- 在危险操作文档增加日期化 C-01 更新记录：当前字面调用点数量、迁移的 7 项、保留的 3 项及理由；保留 B-05 历史迁移记录，不覆盖过去事实。
- 更正 v0.2.0 E2E 62/64 差异：只有找到测试报告或 CI 证据时才能确认准确值；否则把冲突和证据缺口如实写入 errata，不将“66 个声明减 2 个 skip”包装为已通过 64 项。
- 修正文档内部 5/7 主题审计计数不一致，保留原审计结论与日期化更正说明。
- 核查帮助文章中危险确认、Provider 角色、导出进度等声明，只修正证据确凿的错误表述；`verifiedAgainstVersion` 只在实际完成相应文章核对后更新：若它是全局常量，必须完整复核全部 25 篇帮助文章才能统一升级为 0.2.1；若只能核对部分文章，不得整体标成 0.2.1，也不得批量替换制造“已验证”假象。

**P1 功能范围**
- 建立 C-08 文档核对表，记录文件、原说法、证据、修正后说法、核查人/日期。
- 若无法核实某个文档陈述，标为“尚未验证”而不是改写成肯定结论。

**明确不做**：不重写 v0.2.0 历史发行说明；不删历史测试结果；不把当前声明数当成当时通过数；不扩写产品宣传或不存在的功能。

**建议改动文件**：`docs/danger-action-inventory-v0.2.0.md`、`docs/release-notes-v0.2.0.md`（仅必要时增加 Errata，不覆盖原记录）、`docs/theme-css-audit-v0.2.0.md`（仅添加更正说明）、`src/renderer/src/lib/help-content.ts`、新增/更新 C 执行记录文档。

**测试与验收**
- 如修改 help-content，运行对应 help-link / help-content tests 与 `npm run typecheck`。
- 检查内部链接有效、帮助文章 verified version 与本轮真实核查状态一致。
- 文档数字必须可追溯到测试报告、代码搜索或明确的审计记录。

**截图要求**：如帮助界面可见文案有变化，提供相应帮助文章截图；纯 errata 文档无需截图。

**交付回报模板**：按 §5，并附文档差异清单和每项证据来源。

### C-09｜自动更新验收条件核对（条件式，不改更新机制）

**预计工时：0.25–0.5 小时**（不含外部 Windows 环境搭建和用户等待）  
**优先级：P2 / 条件式人工验收**

**目标**：确认既有 `docs/auto-update-acceptance-v0.2.0.md` 是否足以支持一次真实旧版→新版更新验收；只有满足外部条件时才执行，不满足时将未验证状态保留并说明缺项。

**开始前必做核查**
1. 阅读自动更新验收文档、`electron-updater` 配置、现有 update service 和 Release 资产说明。
2. 核对本地测试环境是否为隔离 Windows 10/11 x64 VM/设备，是否有可回滚快照、旧版安装包（v0.1.7）和对应 v0.2.0 Release 资产。
3. 确认只读 GitHub Token 通过本地安全凭据方式提供，不粘贴到 ChatGPT 对话、终端命令历史、源码、日志或任务书执行记录。

**P0 功能范围**
- 更新验收协议明确更新前版本、目标版本、资产来源、SHA256、安装目录、用户数据保留、日志采集和失败回滚步骤。
- 本轮没有 v0.2.1 发布授权，因此**不得尝试验证或宣称 v0.2.1 自动更新**。若旧版安装包、隔离 Windows 环境和只读 Release 权限齐备，只能按既有协议复验已发布的 v0.1.7→v0.2.0 历史更新链路；这只证明该历史 Release 路径，不证明 v0.2.1。
- 记录截图、版本、资产哈希和实际结果；未完成的步骤逐条列出。

**P1 功能范围**
- 条件不具备时，只更新协议的审计记录和缺失前提，状态保持“未验证”。v0.2.1 的自动更新验收须等到用户另行授权发布、产生正式 Release 后，再单独安排。
- 对错误日志进行脱敏检查，不在记录中写入 Token 或用户数据。

**明确不做**：不修改 updater IPC、更新源、安装参数、重启行为或发布配置；不创建新 Release / Tag；不声称已有协议就等于真实更新成功。

**建议改动文件**：`docs/auto-update-acceptance-v0.2.0.md`；若只核对且无需修改，则本卡可以零代码/零文档变更完成。

**测试与验收**
- 有外部环境：记录每一步成功/失败及证据；更新成功必须以安装后的真实应用版本和数据保留为准。
- 无外部环境：C-09 状态写“未验证（环境/权限缺失）”，列出需要用户自行提供的资源，不阻塞不相关代码卡。

**截图要求**：有真实更新才提供更新前/安装中/更新后截图；没有真实更新则不生成替代截图。

**交付回报模板**：按 §5，附“是否具备真实更新环境 / Token 是否以安全方式可用（只回答是/否，不记录 Token）/ 实际步骤 / 未验证原因”。

### C-10｜最终全量回归、产品链路验收与交付归档

**预计工时：1.25–1.5 小时**  
**性质：最终门禁，不得跳过。**

**目标**：证明 C-01 至 C-09 的实际改动没有破坏 MUXI 已发布的核心生产链路、IPC/schema/Provider 契约和 E2E 测试。

**开始前必做核查**
1. 阅读所有 C 卡回报与提交 diff，确认没有未处理的 P0/P1 失败。
2. 检查 `scripts/ui-acceptance-final-v0.2.0.mjs`：当前脚本硬编码输出到 `docs/ui-acceptance-v0.2.0-final/`，不得直接运行该脚本覆盖历史 B 轮证据。
3. 核对 `git status`、分支、HEAD、远端 HEAD、五处版本值。
4. 列出本轮所有源代码改动与测试改动；确认 IPC/preload API/schema migration SQL/Provider 相关业务代码无越界差异。
5. 检查基线失败清单，确保最终失败逐项归因。

**P0 验收范围**
- 完整执行 `npm run typecheck`、`npm test`、`npm run build`、`npm run e2e`。
- 检查全部 E2E 文本契约、route、data-testid；C-01 的确认流程、C-02/C-03 键盘语义、C-04 日志脱敏、C-05 批次失败回滚、C-06 migration 原子性、C-07 备份路径边界均有可追溯证据。
- 新增本轮专用脚本 `scripts/ui-acceptance-final-v0.2.1.mjs`（从现有脚本复制，仅调整脚本说明、输出目录和必要的清理保护），输出至 `docs/ui-acceptance-v0.2.1-final/`。运行前确认该目录不存在或为空；若已有证据，禁止覆盖，使用新的带时间戳目录并同步记录路径。不得直接运行旧脚本，不得覆盖 `docs/ui-acceptance-v0.2.0-final/`。
- 新脚本应使用独立临时 userData 目录；正常结束和异常退出都应尽可能清理本轮创建的临时目录，但不得删除任何非本轮创建路径。
- 对关键页面截图做人工对比，标注任何视觉变化；除弹窗必要的焦点态外，不接受无关布局漂移。
- 复核真实工作流顺序与三条独立门禁：审核、QA、人工批准、导出门禁均有效。

**P1 验收范围**
- 如 Windows 安装环境可用，执行现有 release smoke / installer smoke；如环境不具备，写明未运行原因，不得伪报。
- 自动更新若 C-09 条件不具备，仍保留未验证状态。
- 生成最终执行摘要：实际工时、测试数量、提交 SHA、推送状态、截图路径、未验证项。

**明确不做**：不创建 Release、不创建 Tag、不推 main、不合并 PR；不为通过最终门禁而删除测试或更改断言。

**建议改动文件**：`scripts/ui-acceptance-final-v0.2.1.mjs`、`docs/ui-acceptance-v0.2.1-final/`、测试和证据目录；`docs/muxi-v0.2.1-execution-log-2026-11-22.md`（执行记录）；必要时仅补充验收报告，不做新的功能改动。

**测试与验收**
- 四条完整命令的真实退出码和实际数量必须记录。
- 版本脚本结果、五处版本值和 package/build 元信息一致。
- Git 工作区状态清楚；所有本轮提交和推送有 SHA；不包含用户原有改动。

**截图要求**：12 页 × 5 尺寸完整集合，另附 C-01～C-03 关键弹窗和焦点状态、C-05 批次状态、C-07 备份恢复提示；截图必须由真实 Electron 应用生成。

**交付回报模板**：按 §5，并额外附完整最终验收表。

---

## 5. 统一交付回报模板

每张卡结束后必须以此格式报告；不得只写“完成”。

```text
任务卡：C-XX｜名称
状态：通过 / 部分通过 / 未通过 / 阻塞
开始 HEAD：
结束 HEAD / Commit SHA：
目标分支：
实际工时：
修改文件：
未修改但检查的关键边界：
实现内容（逐项对应 P0/P1）：
定向测试命令与退出码：
全量门禁（如本卡要求）：
测试数量 / 耗时 / 失败分类：
截图或其他证据路径：
IPC / preload / Schema / Provider / 文本契约核查：
剩余风险与未验证项：
是否已提交：
是否已推送：
下一卡是否具备前置条件：是 / 否
```

## 6. 风险与防回归清单

| 风险 | 可能后果 | 防护要求 | 验收证据 |
|---|---|---|---|
| 原生确认迁移遗漏/重复执行 | 用户误删除、误取消或重复触发 | 只迁移 7 个指定 confirm；确认/取消/busy/ESC 逐项测试 | C-01 操作矩阵 + E2E |
| 焦点圈闭影响输入/弹窗 | 用户键盘无法退出或误将焦点移出 | 只限制最上层 Dialog；处理 disabled/隐藏元素/卸载 | C-02 键盘 E2E |
| ARIA 数值伪造 | 屏幕阅读器播报错误进度 | indeterminate 不提供虚假数值；value clamp | C-03 单测 |
| 日志脱敏不完整 | Key / Token 落盘 | 覆盖所有实际 log 出口和 Error/对象格式 | C-04 logger 测试 + 输出样例 |
| 批次生成部分提交 | 丢失旧方案或留下半成品 | 删除、插入、校验、batch 状态更新同事务 | C-05 故障注入回滚测试 |
| migration SQL 部分应用 | DB 结构和版本登记不一致 | 一个 migration 一个事务，版本行同事务提交 | C-06 中断测试 |
| 备份 symlink 跳出根目录 | 读取备份目录外文件 | realpath containment + symlink 拒绝 | C-07 外部 symlink 测试 |
| 文档旧数字误导 | 错误宣称测试通过或产品具备能力 | 事实来源可追溯；无证据标未验证 | C-08 核对表 |
| 自动更新验证条件不足 | 把下载/检查冒充安装成功 | 必须真实旧版安装→新版启动→数据保留 | C-09 实测证据或未验证原因 |
| E2E 契约变更 | 自动化与用户工作流破坏 | 保护文本、路由、按钮名和 testid | C-10 contract diff |

**必须保持不变的 E2E 契约**（如发现必须改变，停止并请求用户批准）：
- `QA_FAILED: 黑帧阻断`
- 已有 heading 名称与页面路由
- `步骤 1 / 4`
- `超预算`、`预算内`
- `审核人：`
- 任务中心 `错误码: 消息`
- 所有现有 `data-testid`（只增不改名）

## 7. 执行记录表（初始状态）

| 卡片 | 任务 | 初始状态 | 预计工时 | 实际工时 | Commit SHA | 证据路径 | 备注 |
|---|---|---|---:|---:|---|---|---|
| C-00 | 只读安全基线 | 待执行 | 0.5–0.75h | — | — | — | 不改源文件；构建输出隔离保护 |
| C-01 | 7 个危险确认迁移 | 待执行 | 1.5–1.75h | — | — | — | 保留 3 个原生场景 |
| C-02 | Dialog 焦点圈闭 | 待执行 | 1.5–1.75h | — | — | — | 键盘 E2E |
| C-03 | ARIA / Field 语义 | 待执行 | 0.75h | — | — | — | 无可见文案变化 |
| C-04 | 日志出口脱敏 | 待执行 | 1h | — | — | — | 不改 IPC 错误契约 |
| C-05 | 批次事务保护 | 待执行 | 1.25h | — | — | — | 不改 Schema |
| C-06 | migration 原子性 | 待执行 | 1–1.25h | — | — | — | 不改历史 SQL/schema |
| C-07 | 备份 symlink 防护 | 待执行 | 0.75h | — | — | — | 本地文件系统测试 |
| C-08 | 文档事实校准 | 待执行 | 0.5–0.75h | — | — | — | 保留历史记录 |
| C-09 | 自动更新条件式验收 | 待执行 | 0.25–0.5h | — | — | — | 可继续标未验证 |
| C-10 | 最终全量回归 | 待执行 | 1.25–1.5h | — | — | — | 不发布 |

**预计总工时：10.25–12 小时（按各卡区间逐项相加）。** 外部更新环境搭建、凭据等待、Release 操作及用户验收不计入。实际工时应记录在真实执行后，不为了凑时长重复无意义检查。

## 8. 最终交付定义

本轮完成必须同时满足：

1. C-00 至 C-10 每卡状态与证据齐全；如外部自动更新未执行，C-09 可标“未验证”，但必须写清原因。
2. C-01～C-07 的代码和测试均通过各自定向门禁；Phase 1/2 和 C-10 全量门禁完成，或明确记录环境阻塞。
3. 既有 IPC/preload API、schema v11、migration 历史 SQL、Provider 行为、生产门禁、E2E 文本和既有 testid 未被修改。
4. 批次生成失败和 migration 失败场景均有自动化 rollback 证据；备份 symlink 外部目标拒绝有实际测试证据；日志测试没有使用真实密钥。
5. 五处版本值统一为 0.2.1（仅在 C-01 首次实际代码改动后执行版本脚本的情况下）；没有 Tag/Release/main 推送。
6. Git 最终工作区状态、commit SHA、远端 push 结果、截图目录和未验证事项全部可追溯。
7. 本轮不发布 v0.2.1；C-09 如有真实更新结果，只能证明 v0.1.7→v0.2.0 历史 Release 更新链路，不得写成 v0.2.1 更新验证。

**状态用词严格限定：** 通过 / 部分通过 / 未通过 / 阻塞 / 未验证。实现代码但缺少测试、截图或证据时，不得写“通过”。