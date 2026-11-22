# MUXI v0.2.1 发行说明

> 版本：v0.2.1（可靠性与体验收尾 · C 方向）
> 日期：2026-11-22
> 分支：`codex/provider-inline-verification`
> 基线：v0.2.0（typecheck 0 / Vitest 42 文件 239 用例 / E2E 64 用例）
> 执行记录：`docs/muxi-v0.2.1-execution-log-2026-11-22.md`（C-00 至 C-10）
> 保持不变：IPC channel、preload API、数据库 schema（v11）、历史 migration SQL、Provider 请求与计费行为、核心生产门禁（项目→扫描→分析→审核→编排→渲染→QA→批准→导出）、E2E 文本契约与 data-testid。

## 新增与修复

### 交互一致性与可访问性
- **危险操作统一确认（C-01）**：剩余 7 个 `window.confirm` 全部迁移到共享 ConfirmDialog（删除候选、记录人工核实、恢复历史版本、删除片段、取消渲染、取消任务、删除 Provider）。取消 / ESC / 遮罩点击均无副作用；异步操作期间双按钮禁用防重复触发。非破坏性的"记录人工核实"使用主色确认按钮（`tone="primary"`），不再伪装成删除。保留 3 处原生对话框：驳回原因输入（需等价输入控件）、备份恢复（E2E 契约）、安装更新（真实更新链路）。
- **弹窗键盘焦点圈闭（C-02）**：共享 Dialog 打开后 Tab / Shift+Tab 在弹窗内双向循环，焦点无法再通过键盘逃逸；禁用按钮与隐藏元素不纳入循环；多弹窗场景仅最上层响应按键；关闭后焦点回到打开者，StrictMode 下无监听残留。
- **基础可访问性语义（C-03）**：ErrorBanner 关闭按钮获得可访问名称；ProgressBar 提供 `role="progressbar"` 与 clamp 后的数值语义（indeterminate 状态不伪造进度值）并接入全部 5 个调用点；Field 的 label 与单个输入控件自动建立 `htmlFor` 关联；页面帮助弹层复用共享 Dialog（获得标题关联、ESC 关闭、焦点圈闭与焦点返回）。

### 数据与安全边界
- **日志统一脱敏（C-04）**：electron-log 全局出口 hook（任意等级、任意参数形态），覆盖 sk- / GitHub Token（fine-grained 与 classic）/ Bearer / api_key / access_token / refresh_token / authorization / client_secret / password 等敏感模式；Error 保持实例形态（message/stack 脱敏、name 保留、栈可诊断）；对象/数组经保结构脱敏。更新状态的 error 信息在写入数据库与回传 UI 前脱敏。第三方依赖内部日志无法由此拦截，属已知未覆盖出口。
- **批次方案事务保护（C-05）**：方案自动生成（删除旧方案 → 写入新方案/片段 → 校验 → 批次状态更新）包进单一 SQLite 事务；中途失败或生成零条时整体回滚——修复了"旧方案已被删除却留下半成品/空批次"的数据完整性缺陷，失败时上一次有效方案原样保留。
- **migration 原子化（C-06）**：每个 migration 的 SQL 执行与版本登记在同一事务中完成，失败时一起回滚（不再出现"DDL 已应用但版本未登记"的半应用状态）；事务内重读版本登记防并发重复应用。schema v11 与历史迁移 SQL 内容未变。
- **备份路径越界防护（C-07）**：恢复时对媒体路径逐级 lstat 拒绝符号链接并用 realpath 验证真实路径在备份根目录内——恶意备份包无法再通过 symlink 指向备份目录之外读取文件；备份统计不再跟随符号链接；备份根目录本身使用符号链接的合法用法不受影响。

### 文档校准（C-08，追加式 Errata）
- v0.2.0 发行说明 E2E 计数勘误（62 → 64，依据执行记录）；theme.css 审计 reduced-motion 块数更正（7）；危险操作清单补充 C-01 迁移后状态（字面调用剩 3 处）。

## 质量门禁

- typecheck：退出码 0。
- Vitest：**44 文件 / 265 用例**全通过（基线 42/239；新增 logger 14、批次事务 3、migration 2、备份 3、更新状态脱敏 1 等专项测试，全部使用合成样本）。
- E2E：**82 用例**全通过（基线 64；新增确认迁移 8、焦点圈闭 6、可访问性语义 4），含真实 FFmpeg 渲染 + QA + 导出、预算阻断、打包 IPC、备份恢复、12 页 × 5 尺寸审计。
- Electron 实机截图：`docs/ui-acceptance-v0.2.1-final/` 62 张（12 页 × 5 尺寸 + 引导页 + 助手面板），与 v0.2.0 基线无视觉漂移。

## 已知限制 / 未验证项

- **自动更新真实旧版→新版安装：未验证**——协议与资产齐备（`docs/auto-update-acceptance-v0.2.0.md`），缺少隔离 Windows 验收机与只读 Token；本轮未做任何更新验证，也未以任何方式声称已验证。
- 真实云端 Provider 计费链路：仅 E2E 级验证，未消耗真实付费调用。
- theme.css 深层收敛：延期（见 `docs/theme-css-audit-v0.2.0.md`）；3 处原生对话框保留（理由见 `docs/danger-action-inventory-v0.2.0.md` §四）。
- 安装包无代码签名（NotSigned），仅限内部使用。
- 日志脱敏不覆盖第三方依赖内部的原生日志出口。
