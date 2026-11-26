# MUXI v0.2.3 Release Notes

> 版本：0.2.3 · 分支：`feat/muxi-product-alignment-v1` · 打包日期：2026-11-25
> 性质：双引擎工作台产品对齐、主题系统升级与全量本地验收。核心业务流程、数据结构与 IPC/Preload/DB 契约保持不变。

## 新增 / 改进

- **双引擎工作台（快速生产 / 专业策划）**：快速模式呈现四个用户阶段（项目准备 → AI 智能选片 → 成片策划 → 包装与交付），工作流保留五个真实数据检查点（素材准备、内容理解、高光审核、组合编排、交付导出）。快速/专业模式共享项目与路由；分析页与批次页通过 `WorkflowModeDetail` 渐进披露证据与高级设置；模式切换保持分析输入、批次名称、高级输出选择与当前路由，并分别记住详情展开状态。
- **主题系统**：支持显式 `light` / `dark` / `system` 三种外观，`system` 实时跟随系统变化；选择可持久化，React 渲染前应用已保存主题，避免首屏闪烁。深浅主题统一由 `data-resolved-theme` 与双引擎工作区规则控制，删除旧的浅色/系统浅色样式分叉。
- **Liquid Glass 视觉**：玻璃拟态仅用于导航、浮层与功能覆盖层（sidebar 26px / topbar 24px / assistant 面板最大 28px），真实 Electron 审计中可见 backdrop-filter 层数 ≤ 3；普通内容层使用语义主题令牌。
- **配色体系**：冷色中性画布承载工作区，琥珀色表达确定性生产，紫/蓝色表达 AI 能力。
- **无障碍与 UI 语义**：ErrorBanner 使用 `role="alert"`；NoticeBanner 按 tone 使用 `alert`/`status`；Segmented 暴露 `role="group"` 与 `aria-pressed`；Toggle 将 label 与 switch 分离；主导航提供「主导航」可访问名称。
- **服务稳定性**：故事知识服务以安全 `flatMap` 替代不安全断言；故事批次规划失败结果统一为 `variantCount: 0`；故事图统计允许合法 `null` 输入。

## 修复

- 通知表面使用半透明背景（alpha 0.12）导致浅色主题对比度不足的问题——改为不透明语义色，error/warning/mint 前景/背景 alpha 均为 1 且对比度 ≥ 4.5:1。
- 主导航语义断言与旧「项目总览」结构不匹配的问题——按 Home-first 真实结构验证「主导航」与「首页」。
- 首屏主题/模式初始化时机问题——body 出现前根节点属性已正确设置，消除闪烁。
- 批次服务时长容差测试 fixture 修正。

## 测试与验收（真实执行）

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | 通过（退出码 0） |
| `npm test` | 66 文件 / 397 项测试全部通过 |
| `npm run build` | 通过（CSS 157.66 kB / JS 674.94 kB，仅主 chunk >500 kB 警告） |
| 全新临时目录 `npm run pack` | 通过（Windows unpacked 包生成成功） |
| packaged Electron E2E | **105/105 通过**（约 4.7 分钟，无 failed / did not run） |
| P0-B 视觉/UI 审计 | `UI_AUDIT_SUMMARY.total = 0`，弱化文字对比度 4.7 |
| UX00 18 区域 × 2 桌面尺寸 | 深浅主题截图与结构检查通过，无横向溢出 |
| Liquid Glass 层级审计 | 5 种桌面尺寸最大可见模糊层均为 3 |
| `npm run release:smoke` | 通过（打包应用启动正常，schema v21 / migrationCount 21 / integrity ok / whisper 内置，3.1 s 完成迁移） |

- 新增 `e2e/appshell-mode-theme.spec.ts`、`e2e/ui-semantics.spec.ts`；适配修改 18 个既有 E2E 用例。
- 强化 workflow → render jobs → task center → UI 真实链路测试：真实生成 MP4 与 AAC 音频、从 SQLite 读取任务/QA/clip 终态、FFmpeg 完整解码。
- 发布冒烟脚本加固（`scripts/release-smoke.mjs`）：启动打包应用前剥离托管环境注入的 `ELECTRON_RUN_AS_NODE`（否则应用退化为 Node 模式，报 `bad option` 并以退出码 9 提前退出）；预期 schema 版本改为从 `src/main/database/migrations.ts` 自动推导（原硬编码 11 已过期，当前最新迁移为 21）。
- 完整验收报告见 `docs/acceptance/2026-11-24-local-agent/ACCEPTANCE_REPORT.md`。

## 已知限制

1. **剪映原生草稿真机兼容未验证**：隔离草稿生成/碰撞保留验证 BLOCKED（缺安全 `lv` 5.9.x fixture）；未在真实剪映应用中打开生成草稿。
2. **安装包未签名**（Authenticode `NotSigned`）：仅适合内部使用；公开分发前需先满足签名策略。
3. 主 JS chunk 仍超过 500 kB（构建成功，仅体积警告）。
4. MP4 crash recovery 尚未完全协调所有 `exporting` / `partial` / `backup` 状态。
5. 自动更新未做上一版本 → 本版本的端到端验证。

## 发布产物

| 文件 | 大小 | SHA-256 |
|---|---|---|
| `MUXI-Setup-0.2.3.exe` | 222.6 MB（233,431,873 B） | `f73136a9f8c56f1805f4a895658087f8997526f8190cb65d66d97336bbf79aec` |
| `MUXI-Setup-0.2.3.exe.blockmap` | 239.4 KB（245,107 B） | `2756cd1d318d7b2f9a00dd1ddf13ed128a015b40f449a9ed6a38d0601ea8cf83` |
| `latest.yml` | 337 B | `155dce46694da633ad7bb9268d8fe22a98d64842131d2a0e60ab97d194e605c6` |

- 产物目录：`out/`（NSIS 安装包 + blockmap + latest.yml，Electron 35.7.5 / electron-builder 26.18.0，win32 x64，未签名）。
