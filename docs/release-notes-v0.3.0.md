# MUXI v0.3.0 Release Notes

> 版本：0.3.0 · 分支：`fix/muxi-review-remediations-v1` · 打包日期：2026-12-07
> 性质：整体 UI 视觉体系升级（MUXI Atelier）、双主题 WCAG AA 对齐、全站业务页精修与项目管理页样例创建刷新修复。核心业务流程、IPC/Preload/DB 契约保持不变。

## 新增 / 改进

- **MUXI Atelier 视觉体系**：将原先约 6,100 行的单文件 `theme.css` 拆分为职责清晰的样式层——`base.css`（排版、重置、无障碍基线与焦点可见性）、`shell.css`（应用外壳、开屏动画、侧栏、顶栏、状态栏）、`components.css`（按钮、卡片、表单、对话框、徽章等可复用组件）、`pages.css`（首页、项目、工作流、素材、候选、编排、导出、设置与双智能体工作台的页面签名），`theme.css` 收敛为唯一权威设计令牌层（约 4,300 行 CSS，共 5 个模块）。
- **双主题令牌**：深/浅两套主题共用一套语义变量（画布、表面、边框、文字层级、强调色、通知色），所有页面统一消费语义令牌，移除散落的硬编码颜色与浅色/系统浅色样式分叉。
- **双引擎配色**：快速生产与专业策划两种工作流模式继续共享路由与数据，但在工作区语义色、阶段状态与信息密度上保持各自的视觉签名；AI 能力与确定性生产使用不同强调色区分。
- **全站业务页精修**：首页、项目管理、工作流、素材、候选、编排、分析、导出、智能体工作台与设置页统一页面容器、标题层级、卡片、表格、空状态与操作反馈；导航、浮层与覆盖层保留克制的玻璃质感，内容层使用不透明语义表面。
- **无障碍**：双主题前景/背景对比度按 WCAG AA（正文 ≥ 4.5:1）对齐；补充 `:focus-visible` 焦点环、`prefers-reduced-motion` 降级、语义角色与可访问名称，保持键盘操作可见性。

## 修复

- **项目管理页样例创建后不刷新**：创建样例项目成功后立即重新加载项目列表并跳转素材页；此前仅在未返回项目 ID 时才刷新，导致返回首页时列表可能仍显示创建前的旧数据。
- 项目管理页空态与首次制作引导的显示顺序调整：仅在确实没有项目时展示创建引导 hero，首次制作引导移至页面底部，避免与「建议下一步」行动卡重复占用首屏。
- 通知横幅、阶段状态标签与项目缩略图占位统一改用语义令牌，修复浅色主题下低对比度与硬编码暗色导致的不可读问题。

## 测试与验收（真实执行）

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | PASS（退出码 0） |
| `npm test` | PASS（341 个测试文件 / 2,149 项测试全部通过，60.68 s） |
| `npm run build` | PASS（CSS 107.51 kB；最大 chunk `ExportPage` 184.21 kB，无 >500 kB 警告） |
| `npm run dist` | PASS（生成 `MUXI-Setup-0.3.0.exe` / `.blockmap` / `latest.yml`，`latest.yml` version = 0.3.0） |
| `npm run release:smoke` | PASS（schema v32 / migrationCount 32 / integrity ok / whisper 内置，13.1 s） |
| `npm run release:install-smoke -- out/MUXI-Setup-0.3.0.exe` | PASS（安装与卸载退出码均为 0，安装版 whisper 资源齐全） |
| `MUXI_PACKAGED_DIR=out-ci` packaged-ipc E2E | PASS（6/6 通过，40.7 s） |

## 已知限制

1. 安装包未签名（Authenticode `NotSigned`）：仅适合内部使用；公开分发前需先满足签名策略。
2. 主 JS chunk 已按路由拆分，本轮最大 chunk 为 `ExportPage` 184.21 kB，未触发 >500 kB 体积警告。
3. 剪映原生草稿真机兼容与自动更新跨版本升级未在本版本单独验证。

## 发布产物

| 文件 | 大小 | SHA-256 |
|---|---|---|
| `MUXI-Setup-0.3.0.exe` | 233,635,528 B（约 222.8 MiB） | `7204a3daf1a90a24783bde34f7a3bc2fce29323478044e8e9e54914e1bc4a13c` |
| `MUXI-Setup-0.3.0.exe.blockmap` | 245,110 B | `6730399ad4660d317b72173a7505967d85deb253ac9fb3e22d63f5eaf510811c` |
| `latest.yml` | 337 B | `2450b04aba9eaaf203b4a5e95e7b92d6d6cbbce8eafbc6bb63f6e908ff38da65` |

- 产物目录：`out/`（NSIS 安装包 + blockmap + latest.yml，Electron 35.7.5 / electron-builder 26.18.0，win32 x64，未签名）。
- `latest.yml` 记录的 `version` 为 `0.3.0`，`path` / `files[0].url` 为 `MUXI-Setup-0.3.0.exe`。
