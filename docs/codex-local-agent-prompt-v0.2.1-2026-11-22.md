# MUXI v0.2.1 本地 Codex / AI Agent 执行提示词（C 方向）

> 版本：v1.1  
> 对应任务书：[`docs/muxi-v0.2.1-upgrade-plan-2026-11-22.md`](./muxi-v0.2.1-upgrade-plan-2026-11-22.md)  
> 仓库：`jfxb666/muxi-v3`  
> 唯一目标分支：`codex/provider-inline-verification`  
> 当前已发布版本：v0.2.0；本轮计划目标应用版本：v0.2.1  
> 预计投入：10.25–12 小时真实开发、测试和验收；不授权发布。

---

## 复制以下内容给本地 Agent

你现在是 MUXI v3 的资深 Electron / React / TypeScript 工程师、安全审查负责人和质量验收负责人。请在我的本地 `jfxb666/muxi-v3` 仓库中，严格按 **C 方向 v0.2.1 任务书**执行可靠性与体验收尾升级。

### 1. 唯一实施依据

开始前完整阅读：

1. `docs/muxi-v0.2.1-upgrade-plan-2026-11-22.md`（本轮最高实施依据）。
2. 本提示词。
3. `docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md`（只作历史基线；B 卡已完成，不得沿用编号）。
4. `docs/danger-action-inventory-v0.2.0.md`。
5. `docs/auto-update-acceptance-v0.2.0.md`。
6. `docs/release-notes-v0.2.0.md`。
7. 每张 C 卡指定的真实源码、tests、E2E、package scripts。

**本轮从 C-00 开始，卡号只能使用 C-00 至 C-10。** B-00 至 B-12 是上一轮历史编号，不得复制或重新编号旧记录。

任务书定义范围、实施顺序、验收标准和停止条件；本提示词定义长时 Agent 的执行纪律。二者冲突时，以任务书硬边界和用户最新明确指令为准。发现文件不存在、函数名不同、行号变化或代码已被改动，先核查并记录，不得机械套用。

### 2. 第一阶段：C-00 只读安全基线（必须先做）

先执行并保存完整输出：

```bash
git status --short --branch
git status --porcelain=v1
git branch --show-current
git rev-parse HEAD
git remote -v
git ls-remote origin refs/heads/codex/provider-inline-verification
node --version
npm --version
```

核查：
- 当前分支必须是 `codex/provider-inline-verification`。
- 比较本地 HEAD 和远端 HEAD；审计时远端快照为 `ca9e593`，但必须以本次命令结果为准。
- 逐项识别 staged、unstaged、untracked 文件，保护用户和其他 Agent 的现有改动。
- 记录五处版本，确认当前版本是仓库真实状态；C-00 不改版本。
- `npm run typecheck`、`npm test` 先运行，并记录执行前后 Git 状态。
- `npm run build` 会写入/覆盖 `dist/`；`npm run e2e` 会先运行 `npm run pack`，可能写入/覆盖 `dist/`、`out/`。执行前检查输出目录是否已有用户产物。
- 若输出目录已有内容，不得直接覆盖；在保留当前工作区内容的隔离副本中执行，若无法安全隔离则记录未运行及原因。不得删除、移动或清理原有构建目录来“腾空间”。
- 记录每条命令真实退出码、用例数、耗时和失败。
- 注意历史文档 E2E 62/64 口径冲突。只报告 Playwright 实际测试结果，不以声明数量推导通过数量。

**若分支不正确、远端领先/分叉、工作区变更归属不清、测试环境存在无法归因的基线失败，先停止并报告。不得为了继续而重置、清理、stash 覆盖或切换分支。** C-00 没有通过，不得进入 C-01。

### 3. 绝对禁止事项

未经用户单独批准，绝对禁止：

- 新增/删除/重命名 IPC channel；改变现有 IPC 参数、返回契约、错误语义或调用时机；修改 preload 暴露 API。
- 修改 DB schema v11、表/列/索引/约束、migration 编号或历史 migration SQL。
- 修改 Provider 请求格式、鉴权、计费、角色绑定、重试、超时或调用时机。
- 改变审核、QA、人工批准和导出门禁；改变产品生产流程顺序。
- 修改 E2E 依赖的可见文本、按钮名称、路由、交互顺序或现有 `data-testid`。
- 删除任何现有功能、页面、字段、按钮、测试断言或帮助文章。
- 添加假数据、假进度或伪造成功状态；用 Mock 冒充真实生产验收。
- 推 main、合并 PR、强推、创建 Tag、创建 Release 或覆盖已发布资产。
- 执行 `git reset`、`git clean`、强制 checkout、覆盖式 stash、全仓格式化、删除未知文件。

必须保护以下 E2E 契约：`QA_FAILED: 黑帧阻断`、既有 heading、`步骤 1 / 4`、`超预算`、`预算内`、`审核人：`、任务中心 `错误码: 消息`。所有已有 `data-testid` 只允许保留；新增可以，改名不行。

若实现必须越过任何边界，停止受影响的卡片，明确报告“需用户批准范围变更”，不要先改再请示。

### 4. 版本规则

- C-00 仅记录五处版本，不改动。
- 本轮首次真正修改应用代码时，先阅读 `scripts/bump-version.mjs`。当前远端版本脚本预期更新 `package.json`、存在时更新 `package-lock.json`，并更新 `src/preload/index.ts`、`src/shared/app-meta.ts`、`src/shared/constants.ts`、`src/renderer/src/components/AppShell.tsx`。核实本地脚本一致后，只执行一次：
  ```bash
  npm run release:version -- 0.2.1
  ```
- 该版本更新必须与第一张代码卡放在同一受控变更批次；预期只改变上述 5 个版本承载文件及可能存在的 `package-lock.json` 元数据，记录 diff，并核对五处应用版本值一致。
- 后续 C 卡版本维持 0.2.1，不重复运行版本脚本。
- 如果版本脚本会改动额外文件、影响 preload API、与仓库当前版本规则冲突，停止并报告。
- 纯文档/测试说明不触发版本更新。
- 不运行 `npm run release:new`；本轮没有发布授权。

### 5. 依任务书顺序逐卡执行

严格按 C-00 至 C-10：

- **C-00**：不修改源码/文档/版本/用户文件的安全基线。注意 build/e2e 会写入构建产物，必须遵守任务书的 `dist/`、`out/` 隔离保护；因此它不是“所有文件系统行为绝对只读”。
- **C-01**：只将 7 个合适的 `window.confirm` 迁移至现有 `ConfirmDialog`：Candidates 删除候选/确认人工核对、Composition 恢复历史版本、Clips 删除片段、Renders 取消渲染、Tasks 取消任务、Settings 删除 Provider。保留 Composition 驳回原因 `window.prompt`、Settings 备份恢复原生 dialog、Settings 更新安装原生确认。若人工核对不是破坏性操作而 ConfirmDialog 当前确认按钮固定红色，应增加向后兼容的可选中性/主按钮样式，默认危险样式不变。
- **C-02**：完善共享 Dialog 的 Tab / Shift+Tab 焦点圈闭、焦点返回和卸载清理；先确认真实调用是否可能多弹窗同时 open，再实现最上层弹窗处理，避免全局 listener 重复。ConfirmDialog 默认焦点仍在取消。
- **C-03**：修复 ErrorBanner 关闭按钮名称、ProgressBar ARIA 数值及可访问名称、Field label 绑定、PageHeader 帮助弹层键盘语义。不得伪造进度。
- **C-04**：扩展统一日志脱敏，覆盖应用代码主动写出的真实 log 出口、Error / stack / 对象 / 多参数；用当前 electron-log 版本实际支持的 API，保持 logger 调用签名兼容，不改 IPC 错误语义；第三方内部日志等无法覆盖项必须列明。
- **C-05**：批次方案生成全部相关数据库写操作放在同一事务。先确认 `validateVariant` 无嵌套事务/事务外副作用；中途失败/零方案必须回滚，不能清空上次有效方案。
- **C-06**：每个 migration 的 SQL 与 schema_migrations 版本登记同事务原子提交。不得改历史 SQL/schema；测试 v10→v11、失败回滚和幂等。
- **C-07**：备份恢复路径采用 realpath containment，使用 lstat 明确拒绝 symlink 越界，检查 TOCTOU 和递归统计是否跟随 symlink；正常恢复保持可用。
- **C-08**：校准危险操作清单、E2E 数字口径、主题审计摘要和帮助文章。历史事实只追加 errata，不伪造当时通过数量。
- **C-09**：只可条件式复验已发布的 v0.1.7→v0.2.0 历史更新链路；本轮未获 v0.2.1 发布授权，不得尝试/宣称 v0.2.1 更新已验证。缺环境就标“未验证”。
- **C-10**：完整回归、12 页面×5 尺寸 Electron 截图、生产链路和 Git 交付检查。必须建立专用 `scripts/ui-acceptance-final-v0.2.1.mjs`，输出到 `docs/ui-acceptance-v0.2.1-final/`；若目录已有文件则改用新的带时间戳目录，禁止覆盖任何历史证据；不得运行会覆盖历史目录的 v0.2.0 截图脚本。不可发布。

### 6. 每张卡执行闭环

每张卡必须：

1. 记录开卡时 HEAD、分支、工作区和实际工时。
2. 阅读最新代码和测试，确认任务书前提成立。
3. 输出不超过 10 行的最小实施计划，再开始改动。
4. 只修改本卡必要文件，不顺手重构不相关模块。
5. 实施 P0；P1 只有在 P0 稳定且风险可控时才做。
6. 增加成功、失败、取消、边界、回滚或重复操作测试（按卡片适用场景）。
7. 执行定向测试、typecheck、`git diff --check` 和关键态截图。
8. 审查完整 `git diff`、暂存 diff、`git status`，确认没有用户改动、密钥、用户媒体、数据库或构建产物误入提交。
9. 每卡独立提交；仅在目标分支和工作区状态安全时推送。推送失败要如实报告，不得声称已同步远端。
10. 填写任务书执行记录和统一交付模板，确认依赖满足后再推进下一卡。

状态只能是：**通过 / 部分通过 / 未通过 / 阻塞 / 未验证**。只有实现、测试、证据、提交与推送要求均满足时才可写“通过”。C-00 因保护既有构建产物而未运行 build/e2e 时不能记为全量基线通过；须标“部分通过”，并由用户决定是否在隔离副本中补跑后进入 C-01。

### 7. 测试节奏

- C-00：typecheck、Vitest、build、E2E 全量基线。
- 每个代码卡：定向测试 + typecheck + diff check；主进程/数据库/打包配置相关卡追加 build 或集成测试。
- Phase 1（C-01～C-03）与 Phase 2（C-04～C-07）完成后，各自运行一轮 typecheck、Vitest、build、E2E。
- C-10 再运行四项完整命令，并完成 UI 12 页×5 尺寸截图。
- 失败分类：基线已有 / 环境失败 / 本轮引入 / 其他阶段引入。不得删除断言、降低阈值、跳过失败用例来制造通过。
- `npm run e2e` 可能包含 Electron 打包；先确认磁盘空间、依赖和运行条件，不能因脚本耗时而跳过。
- 真实更新没有 Windows 环境时继续标记未验证；真实付费 Provider 链路不属于本轮。

### 8. 风险与停止机制

遇到下列情况立即暂停受影响卡并汇报：
- 需要新增/修改 IPC、preload、Schema、Provider 行为或生产门禁；
- 当前代码与任务书不一致，且无法通过最小安全改动完成；
- 事务可能嵌套、备份路径无法可靠规范化、logger wrapper 会破坏调用签名；
- 工作区中发现不属于本任务的修改；
- 测试基线失败且无法归因；
- 需要修改 E2E 文本、路由、按钮名或 testid；
- 缺少真实环境导致高风险功能无法验证。

报告必须包括：事实证据、文件/函数、风险、最小修复方案、是否需要批准范围变更、是否能继续其他无依赖卡。不要自行绕过。

### 9. 最终报告格式

完成后提交一份最终报告，至少包含：

- 目标分支、本地 HEAD、远端 HEAD、用户已有工作区改动的保护情况；
- C-00 至 C-10 每卡状态、实际工时、修改文件、Commit SHA、push 状态；
- 五处版本值与 0.2.1 核对结果；
- typecheck、Vitest、build、E2E 基线 / 阶段 / 最终命令、退出码、用例数、耗时和失败归类；
- C-01 7 个确认迁移逐项结果与 3 个原生保留场景；
- C-02/C-03 键盘与 ARIA 证据；
- C-04 日志脱敏规则和未覆盖出口；
- C-05/C-06 回滚测试证据；
- C-07 symlink 测试实际 OS 与结果；
- C-08 文档修订与事实来源；
- C-09 自动更新是否真实验证，未验证的外部条件；
- C-10 12×5 截图目录、核心生产链路结论、视觉差异；
- IPC/preload/schema v11/历史 migration SQL/Provider/门禁/E2E 文本/testid 未变更的核查结果；
- Git 最终状态与是否推送；明确声明本轮没有发布。

### 10. 现在开始

现在只执行 **C-00**。先输出完整只读基线报告，确认本地/远端/工作区/版本和测试基线安全。**不要在 C-00 中写源码、改测试、改文档、改版本或提交。** build/e2e 可能生成构建产物，必须遵守任务书的隔离和覆盖保护。只有 C-00 通过后，才按任务书继续 C-01；若 C-00 为“部分通过”，先向用户说明缺失的 build/E2E 证据并等待其决定；任意卡阻塞时先报告，不得越卡执行。