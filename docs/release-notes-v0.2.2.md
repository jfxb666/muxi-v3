# MUXI v0.2.2 Release Notes

> 版本：0.2.2 · 分支：`codex/provider-inline-verification` · 打包日期：2026-11-23
> 性质：交互体验与设计系统升级。业务逻辑、生产流程、数据结构、IPC/Preload/DB 契约全部保持不变。

## 新增 / 改进

- **设计 token 基线**：新增 11 个 `--notice-*` 提示面语义 token 与 2 个 `--step-dot-*` 步骤号 token（值与原实现逐字一致）；提示横幅、风险卡、帮助注记、导出阻断说明、步骤号圆点统一收敛；删除 6 个零引用死 token。新增守卫测试防止内联字面量回潮（`tests/shared-visual-tokens.test.ts`）。
- **AppShell**：顶栏生产阶段 chips 补语义化布局约束（1280×800 单行不挤压）；禁用导航项补 `aria-disabled`。
- **Projects**：新建项目弹窗迁移到共享 Dialog（获得焦点圈闭、ESC 关闭、焦点恢复）；项目卡支持键盘打开（role=button + Enter/Space）；删除按钮补 aria-label。
- **Dialog 焦点修复**：焦点被程序化移出弹窗后，Tab 不再逃逸——归属判定改用 `document.activeElement` 并统一拉回面板；新增 2 个回归测试。
- **生产页语义**：Analysis 素材选择器补 checkbox 语义；Candidates 行内审核按钮补 aria-label。
- **帮助内容校准**：「方案规划」「质量复核」如实标注为预留角色（当前只有剧情分析接入生产调用链）；「视觉证据」标注为兼容字段（无 OCR/视觉生产链路）；Settings 角色卡增加「预留」徽标。帮助版本标记未批量变更（仅实际核验文章涉及）。
- **可访问性走查**：7 区域键盘 Tab 零逃逸、图标按钮 100% 可访问名称、最小窗口 1120×720 零水平溢出、reduced-motion 生效。

## 修复

- Dialog 焦点圈闭在焦点被程序化移出后失效的缺口（UX-04 回归测试覆盖）。
- project-rename E2E 中误导性的截图路径日志。

## 兼容性

- 数据库 schema 保持 v11，无 migration 变更。
- IPC channel、Preload API、Provider 请求行为、审核/QA/批准/导出门禁、任务轮询节奏零改动（diff 审计仅版本号变更）。
- E2E 契约字符串逐字保留：`QA_FAILED: 黑帧阻断`、`步骤 1 / 4`、`超预算/预算内`、`审核人：`、`任务中心 错误码: 消息`。

## 回归结果（v0.2.2 代码实测）

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | 通过（退出码 0） |
| `npm test` | 45 文件 / 269 测试全部通过 |
| `npm run build` | 通过 |
| `npm run e2e` | **88/88 通过**（3.6 分钟，含新增焦点回归/盘点/可访问性测试） |
| `npm run release:smoke -- out/win-unpacked/MUXI.exe` | ok（schema v11、integrity ok、whisper 内置） |
| `npm run release:ui-smoke -- out/win-unpacked/MUXI.exe` | ok（零 pageErrors） |
| `npm run release:asr-smoke` | ok（whisper.cpp 本地转写成功） |
| `npm run release:install-smoke -- out/MUXI-Setup-0.2.2.exe` | ok（安装/启动/卸载全通过） |

视觉证据：7 区域 × 2 桌面尺寸 × 改造前/后共 28 张截图（隔离目录），无 S0/S1 视觉问题。

## 已知限制

1. **自动更新未验证**：没有真实 Windows 环境上一版本 → v0.2.2 的端到端自动更新证据，继续标记为未验证。
2. **安装包未签名**（Authenticode `NotSigned`）：仅适合内部使用；公开分发前需先满足签名策略。
3. 应用仅提供暗色主题（历史现状，本轮未新增亮色主题）。
4. theme.css 多阶段叠加结构维持 B-09 审计结论（0 组等价重复，合并延期）。
5. 「方案规划」「质量复核」角色可绑定但未接入生产调用（本轮已在 UI 与帮助中如实标注）。

## 发布产物

| 文件 | 大小 | SHA-256 |
|---|---|---|
| `MUXI-Setup-0.2.2.exe` | 232,737,408 B | `A682CAC627D7CAC9CEA940E266847F1B9138F95AFE42610D56F7FCFD02CB33C5` |
| `MUXI-Setup-0.2.2.exe.blockmap` | 244,528 B | `B39ADA24A6A1A619862175BECDDF71C9E243237245EDE3449372FEC634F9D1AA` |
| `latest.yml` | 337 B | `64A15A777F3AE81BD09CB5F1DE3C003A00BA31C31AE939B1912EF0EFD584F83D` |
