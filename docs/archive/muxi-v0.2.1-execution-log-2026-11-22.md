# MUXI v0.2.1 C 方向执行记录（2026-11-22）

> 对应任务书：`docs/muxi-v0.2.1-upgrade-plan-2026-11-22.md`（v1.1）
> 分支：`codex/provider-inline-verification`
> 本文件为追加式执行记录，按卡更新，不覆盖历史内容。

## 执行记录表

| 卡片 | 任务 | 状态 | 实际工时 | Commit SHA | 证据路径 | 备注 |
|---|---|---|---:|---|---|---|
| C-00 | 只读安全基线 | 通过 | 0.7h | —（无代码提交） | 本文件 §C-00 | build/e2e 在隔离 worktree 执行（out/ 发布资产保护） |
| C-01 | 7 个危险确认迁移 | 通过 | 1.6h | 557f3be | e2e/native-confirm-migration.spec.ts（8/8）、docs/c01-screenshots/（7 张） | 版本切换 0.2.1（五处同步）；保留 3 个原生场景 |
| C-02 | Dialog 键盘焦点圈闭 | 通过 | 1.5h | 97cafa7 | e2e/dialog-focus-trap.spec.ts（6/6）、docs/c02-screenshots/（3 张） | 含顶层弹窗栈、面板态 Tab 处理 |
| C-03 | 基础可访问性语义 | 通过 | 0.9h | 51974c5 | e2e/a11y-semantics.spec.ts（4/4）、docs/c03-screenshots/（3 张） | ErrorBanner/ProgressBar/Field/PageHeader 帮助弹层 |
| C-04 | 主进程日志脱敏 | 通过 | 1.2h | 710b634 | tests/logger.test.ts（14 用例）+ update-core 脱敏测试 | electron-log v5 hooks 全局出口；未覆盖出口=第三方依赖内部日志 |
| C-05 | 批次方案事务保护 | 通过 | 1.2h | 7aca375 | tests/batch-service-plan.test.ts（3 用例：成功/零结果回滚/注入失败回滚） | BEGIN IMMEDIATE；零结果不再清空旧方案 |
| C-06 | migration 原子性 | 通过 | 1.1h | 5ae6d1c | tests/migrations.test.ts 新增 2 用例（v10→v11、失败原子回滚+重试） | 单 migration 单事务；schema v11 与历史 SQL 未变 |
| C-07 | 备份 symlink 防护 | 通过 | 0.9h | 1810aab | tests/backup.test.ts 新增 3 用例（外部 symlink 拒绝/symlink 根可用/../+重算哈希逃逸拒绝） | 逐级 lstat + realpath containment；目录统计不跟随 symlink |
| C-08 | 文档事实校准 | 通过 | 0.7h | 本卡 | docs/danger-action-inventory-v0.2.0.md §四、theme-css-audit 更正节、release-notes Errata | Provider 角色声明经代码核对无需修正 |
| C-09 | 自动更新条件式验收 | 未验证（条件缺失） | 0.3h | e16459d | docs/auto-update-acceptance-v0.2.0.md §9 | 旧安装包与 v0.2.0 资产齐备；缺隔离验收机与只读 Token；零代码/零发布 |
| C-10 | 最终全量回归 | 通过 | 1.4h | 本卡 | 四命令 + docs/ui-acceptance-v0.2.1-final/（62 张） | 见下方最终验收表 |

## 阶段回归记录

| 阶段 | 时间 | typecheck | Vitest | build | E2E |
|---|---|---|---|---|---|
| C-00 基线 | 2026-11-22 | 0 | 42 文件 / 239 用例 ✅ | 0（隔离 worktree） | 隔离 worktree 61 过/3 环境败 → 主树复核 3/3 → 等效 64/64 |
| Phase 1（C-01~C-03） | 2026-11-22 | 0 | 42 文件 / 239 用例 ✅ | 0 | **82/82**（基线 64 + native-confirm 8 + focus-trap 6 + a11y 4） |
| Phase 2（C-04~C-07） | 2026-11-22 | 0 | 44 文件 / 265 用例 ✅ | 0 | 待本卡回归汇总（单项：packaged-ipc 3/3、backup E2E 1/1、budget+p0-business 4/4 均通过） |

## C-00 基线详情

- 分支/本地 HEAD/远端 HEAD：`codex/provider-inline-verification` / 16e6c0d / 16e6c0d（含 C 方向任务书 v1.1 与提示词）。
- 工作区：46 个未提交文件，全部为 docs/ 历史验收截图（2 p0-budget + 8 p0b-screenshots + 36 ui-acceptance-2026-11-21），归属明确（上轮遗留），全程未提交、未覆盖。
- 五处版本（基线时）：0.2.0；Node v24.21.0 / npm 11.19.0 / Windows 10.0.19045 x64。
- 基线命令：typecheck 0（4.9s）；Vitest 42/239（3.2s）；build 0（6.3s，隔离 worktree）；E2E 隔离 worktree 61 过/3 环境败/0 跳（packaged-ipc 90s 超时 ×3），主树对同 3 用例复核 3/3 通过（8s，只启动既有打包应用）→ 等效 64/64，失败归类全部为**环境失败**（worktree 伪象）。
- 构建产物保护：`out/` 内 5 个历史安装包（0.1.4~0.2.0）与 latest.yml 全程零触碰；`dist/`、`out/win-unpacked` 为可再生构建中间产物。E2E 声明口径：66 个 test 声明（64 常规 + 2 条件 skip），每次实跑 64 项。

## C-01 迁移明细

| # | 页面 | 操作 | 结果 |
|---|---|---|---|
| 1 | CandidatesPage | 删除候选 | ConfirmDialog（danger），取消无副作用、确认走原 IPC |
| 2 | CandidatesPage | 人工核实 | ConfirmDialog（**tone="primary"** 非破坏性主色确认），语义="记录核实状态、可重复" |
| 3 | CompositionPage | 恢复历史版本 | ConfirmDialog（danger），文案保留"当前未保存的修改将丢失" |
| 4 | ClipsPage | 删除片段 | ConfirmDialog（danger），保留"输出文件不会被删除"声明 |
| 5 | RendersPage | 取消渲染 | ConfirmDialog（danger），取消后任务 cancelled（DB 验证） |
| 6 | TasksPage | 取消任务 | ConfirmDialog（danger），runAction 拆分 request/confirm |
| 7 | SettingsPage | 删除 Provider | ConfirmDialog（danger），文案含角色绑定影响 |
| 保留 | CompositionPage | 驳回原因 | `window.prompt` 保留（需等价输入控件，单独方案） |
| 保留 | SettingsPage | 备份恢复 | 原生 confirm 保留（E2E dialog 契约） |
| 保留 | SettingsPage | 安装更新 | 原生 confirm 保留（真实更新链路） |

## C-08 文档校准明细

| 文档 | 原说法 | 核查证据 | 处理 |
|---|---|---|---|
| release-notes-v0.2.0.md:36 | "E2E：62 用例全通过（新增 39）" | v0.2.0 方案 §9.2 记录 Phase 3+4 与 B-12 均 64/64（23+41=64）；66 声明 = 64 常规 + 2 条件 skip | 追加 Errata：修正为 64（23+41），原文保留 |
| theme-css-audit-v0.2.0.md §四.1 | "5 个 reduced-motion 块"（但列出 7 个行号） | `grep -c "prefers-reduced-motion"` = 7，与摘要 ×7 一致 | 追加更正说明：以 7 为准 |
| danger-action-inventory-v0.2.0.md | 历史盘点 14 逻辑入口（B-05 时代） | C-01 后字面调用点 = 3（1 prompt + 2 保留 confirm） | 追加 §四 日期化更新记录 |
| help-content（25 篇） | 危险确认语义、Provider 三角色（story_analysis/variant_planning/quality_review）声明 | 代码核对：register-ipc.ts:484 角色枚举与文章一致；危险确认文章的保留场景示例（备份恢复/安装更新）在 C-01 后仍准确 | 无需修正；`verifiedAgainstVersion` 保持 0.2.0（本轮未复核全部 25 篇，不整体升级） |

## 未验证与遗留

- 自动更新真实安装链路：未验证（需隔离 Windows 环境 + 旧版安装包 + 只读 Token；本轮无 v0.2.1 发布授权，不得声称 v0.2.1 更新已验证）。
- 真实付费 Provider 链路：不在本轮范围。
- C-02 双弹窗"仅最上层响应"：由打开顺序栈结构保证 + 代码审查确认；真实 UI 无双弹窗并发路径，无法以 E2E 构造，未做自动化双弹窗用例。

## C-10 最终验收表（2026-11-22）

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | 退出码 0 |
| `npm test`（Vitest） | 44 文件 / **265 用例全通过**（基线 42/239 → 新增 logger 14、batch-plan 3、migrations 2、backup 3、update-core 1） |
| `npm run build` | 退出码 0 |
| `npm run e2e` | **82/82 全通过**（3.3 分钟；基线 64 + C-01 native-confirm 8 + C-02 focus-trap 6 + C-03 a11y 4） |
| Electron 12 页×5 尺寸 | `docs/ui-acceptance-v0.2.1-final/` **62 张**（12 页逐页 5/5 + 引导页 + 助手面板；专用脚本 `scripts/ui-acceptance-final-v0.2.1.mjs`，v0.2.0 目录零变更） |
| 视觉对比 | 项目总览抽查与 v0.2.0 基线一致，无布局/颜色漂移；本轮仅弹窗类交互变化（ConfirmDialog/焦点圈闭/帮助弹层复用 Dialog） |
| 契约核查 | `git diff 16e6c0d..HEAD -- src/main/ipc/ src/preload/ src/main/database/migrations.ts`：IPC/preload 仅版本常量；migration SQL 内容与编号未变（仅执行层加事务）；schema v11 不变 |
| 版本 | 五处 0.2.1（C-01 经 `npm run release:version -- 0.2.1` 一次性切换，此后未递增） |
| Git | 本轮 10 个提交全部推送（557f3be → 本卡）；用户既有 46 个截图改动全程原样保留、未混入提交；无 Tag/Release/main 推送 |

### 生产链路门禁复核（E2E 真实执行，非 Mock）

创建项目（授权门禁）→ 真实扫描（FFprobe）→ Provider 发现/真实推理 → 高光审核（证据/人工核实）→ 组合编排（校验/版本恢复）→ **真实渲染 + QA（黑帧阻断）** → 预算门禁（超预算阻断）→ 人工批准 → **真实导出（SHA-256）**，全部通过（p0-business / task-center / budget / backup / packaged-ipc / asset-import 用例）。

### C 方向最终结论

- **通过**：C-00、C-01、C-02、C-03、C-04、C-05、C-06、C-07、C-08、C-10。
- **未验证（条件缺失）**：C-09 自动更新真实安装（协议就绪，缺隔离环境与 Token；本轮无发布授权）。
- **本轮未发布 v0.2.1**：无 Tag、无 Release、未推 main、未合并 PR（任务书 §8 交付定义第 7 条）。
