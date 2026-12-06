# 危险操作确认清单（B-05 · v0.2.0）

> 依据：`docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md` B-05 卡。
> 本轮完成定义：全仓风险盘点 + 迁移 2–3 个高风险操作；不要求全仓清零。
> 迁移组件：`src/renderer/src/components/ui.tsx` 中的 `ConfirmDialog`（ESC 取消、默认焦点在取消、焦点返回、busy 期间防重复确认）。

## 一、全仓 `window.confirm` / `window.prompt` 盘点（2026-11-22 实测）

| # | 位置 | 操作 | 影响对象与数量 | 可恢复性 | 测试覆盖 | 迁移结论 |
|---|---|---|---|---|---|---|
| 1 | ProjectsPage（删除项目按钮） | 删除项目 | 该项目全部素材引用+片段记录；源文件保留 | 不可逆 | e2e/danger-confirm.spec.ts | ✅ 本轮迁移 |
| 2 | AssetsPage（网格/列表行移除按钮） | 移除单个素材引用 | 1 个素材引用+识别记录；源文件保留 | 不可逆 | e2e/danger-confirm.spec.ts | ✅ 本轮迁移 |
| 3 | AssetsPage（详情侧栏移除按钮） | 同上 | 同上 | 不可逆 | 同一对话框流程 | ✅ 本轮迁移（同一操作第三入口） |
| 4 | AssetsPage（批量浮条「移除引用」） | 批量移除选中素材 | N（显示真实选中数）；源文件保留 | 不可逆 | e2e/danger-confirm.spec.ts | ✅ 本轮迁移 |
| 5 | ClipsPage | 删除片段 | 片段记录；已渲染输出文件保留 | 不可逆 | 未迁移 | 延期（P1）：文案契约清晰，可在下轮统一迁移 |
| 6 | CandidatesPage | 删除候选 | 候选+证据关联 | 不可逆 | 未迁移 | 延期（P1） |
| 7 | CandidatesPage | 确认人工核对 | 候选状态变更（仍需保留才能进组合） | 可重做 | 未迁移 | 延期（低风险，非删除类） |
| 8 | RendersPage | 取消渲染任务 | 任务停止+临时文件清理；可重新渲染 | 部分可恢复（重试） | 未迁移 | 延期（P1） |
| 9 | TasksPage | 取消任务 | 同上 | 部分可恢复 | 未迁移 | 延期（P1） |
| 10 | SettingsPage | 删除 Provider | Provider 配置（可重新添加）；密钥清除 | 重新配置即可 | 未迁移 | 延期（P1） |
| 11 | SettingsPage | 备份恢复为新项目 | 新建项目，不覆盖现有数据 | 无破坏 | backup.spec.ts 依赖原生 dialog accept | 保留原实现：该确认语义为"非破坏性操作提醒"，且 E2E 已有 `page.on("dialog")` 契约 |
| 12 | SettingsPage | 安装更新（关闭应用并启动安装程序） | 应用进程 | 可重启 | 未迁移 | 保留原实现：真实更新链路，避免本轮改变更新行为 |
| 13 | CompositionPage | 恢复历史版本（生成新版本记录） | 未保存的当前修改丢失 | 版本历史仍在 | 未迁移 | 延期（P1） |
| 14 | CompositionPage | `window.prompt` 驳回原因 | 需输入值 | - | 未迁移 | 保留原实现：等价输入体验需单独验证后迁移（任务书要求） |

## 二、本轮迁移验证结果

- 迁移范围：删除项目（1）、移除素材引用（2/3/4 三个入口）。
- 逐项验证：取消（按钮/ESC）无副作用；确认只执行一次；默认焦点在「取消」、ESC/焦点返回由 Dialog 统一处理；busy 期间两按钮禁用防止重复确认；原有 data-testid 全部保留（新增 `project-delete`、`asset-remove`、`asset-remove-selected`、`confirm-cancel`、`confirm-accept` 均为新增不替换）。
- 文案：均说明对象名称/数量、源文件是否保留、是否可撤销；未编造无法取得的数量。
- 截图证据：`docs/b05-screenshots/`（1440×900 与 640×800 弹层、删除后状态）。
- E2E：`e2e/danger-confirm.spec.ts` 5 项全部通过（取消、ESC、焦点、批量计数、确认执行、窄屏）。

## 三、延期项补验条件

未迁移项（5–10、13）保留原 `window.confirm`，不改变行为；下轮迁移时需按本清单逐项核对文案与测试契约，特别是 SettingsPage 备份恢复（E2E 依赖原生 dialog 事件）与 CompositionPage 驳回原因（prompt 需等价输入控件）。

---

## 四、C-01 迁移后状态更新（2026-11-22，C 方向 v0.2.1）

> 本节为事实追加，不覆盖第一节的历史盘点。

- 当前字面调用点：全仓 renderer 中 `window.confirm` 剩 **2** 处（SettingsPage 备份恢复、SettingsPage 安装更新），`window.prompt` 剩 **1** 处（CompositionPage 驳回原因）。迁移前的字面调用点为 **10** 处（7 confirm + 1 prompt + 2 confirm 保留场景），与历史"14 行逻辑入口项"口径不同（历史条目含入口计数与子场景）。
- 本轮迁移（对应第一节表格条目）：
  1. ProjectsPage 删除项目（条目 1）
  2. AssetsPage 行/侧栏/批量移除（条目 2/3/4）——注：该三项在 v0.2.0 B-05 已迁移，本轮仅复核
  3. CandidatesPage 删除候选（原延期 P1）
  4. CandidatesPage 确认人工核实（原延期低风险；ConfirmDialog 新增 `tone="primary"` 非破坏性主色确认）
  5. CompositionPage 恢复历史版本（原延期 P1）
  6. ClipsPage 删除片段（原延期 P1）
  7. RendersPage 取消渲染（原延期 P1）
  8. TasksPage 取消任务（原延期 P1）
  9. SettingsPage 删除 Provider（原延期 P1）
- 保留并维持原判定的 3 处：备份恢复（E2E `page.on("dialog")` 契约）、安装更新（真实更新链路）、驳回原因 prompt（需等价输入控件，单独方案）。
- 回归证据：`e2e/native-confirm-migration.spec.ts` 8 用例（取消/确认/ESC/主色语义/640px）+ `e2e/danger-confirm.spec.ts` 5 用例全通过。
