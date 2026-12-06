# MUXI 阶段 2：全局 UI 与毛玻璃设计系统报告

日期：2026-11-21  
分支：`feature/muxi-commercial-upgrade-2026-11-21`  
应用版本：`0.1.2`

## 1. 结论

阶段 2 完成。现有玻璃 Token 已扩展为可维护的桌面设计系统，AppShell、基础组件、首次启动、视频预览和项目加载态已完成统一；六个核心页面的 1440×900 截图与 1120×720 无横向溢出检查均通过。

本轮没有修改数据库、IPC、主进程业务服务或 E2E 业务选择器，也没有引入 Mock。

## 2. 设计系统

### 2.1 Token

新增并统一：

- 字体族、字号阶梯 `2xs → 2xl`；
- 4/8/12/16/20/24/32 间距阶梯；
- 控件高度 `28/34/40`；
- 圆角、玻璃层级、阴影、焦点环；
- 动效时长 `120ms / 180ms`；
- 抽屉、模态和 Toast 的 z-index 层级；
- 语义文本色与成功/警告/错误底色。

提高 `--color-text-muted` 与 `--color-text-dim` 的亮度，修复小字号文本对比度不足风险。`color-scheme: dark` 让原生表单控件保持一致的暗色行为。

### 2.2 基础组件

`components/ui.tsx` 新增：

- `Button`：default / primary / ghost / danger，sm / md / lg，loading、前后图标；
- `IconButton`：强制 accessible name；
- `Dialog`：Portal、`role="dialog"`、`aria-modal`、标题关联、Escape、焦点恢复、点击遮罩关闭；
- `Skeleton`：真实加载态骨架屏；
- 既有 `Chip`、`Panel`、`Table`、`Tabs`、`EmptyState`、`InlineNote`、`Toggle` 等继续复用；
- CSS 补齐 Tooltip、Badge、Toast、Spinner、表单错误、表格滚动和长文本工具类。

### 2.3 AppShell

- 新增“跳到主要内容”键盘入口，焦点移动到主内容区且不改变 HashRouter 路由。
- 折叠侧栏中的导航链接增加 `aria-label` 与 `title`，图标模式仍有可读名称。
- 小幕助手在 1200px 以下改为右侧抽屉，带遮罩、`aria-expanded`、`aria-controls`、Escape 关闭。
- 顶部栏上下文、项目路径、模式 Chip 和操作区增加收缩规则。
- 状态栏在窄窗口隐藏次要计数，避免挤压版本号和关键本地状态。

### 2.4 页面接入

- 首次启动向导全部按钮改为统一 `Button`，loading/disabled 状态由组件统一处理。
- 视频预览改为统一 `Dialog`，补上对话框语义、关闭按钮名称和焦点恢复。
- 项目总览初次加载改为骨架屏，不再只显示单行文字。

## 3. 真实验证

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | 通过，36 个测试文件 / 188 个测试 |
| `npm run build` | 通过，Vite 2162 modules |
| `npm run e2e` | 通过，**19/19**，5.3 分钟 |

新增 E2E：

- 1120×720 下 AppShell 文档宽度不溢出；
- 折叠导航仍有可访问名称；
- 跳到主内容后焦点落在 `#mui-main-content`；
- 小幕助手打开后形成 ≤360px 的右侧抽屉；
- Escape 关闭抽屉；
- 六页截图重新生成，视觉基准继续通过。

## 4. 截图

- 六页总览：`docs/p0b-screenshots/00-reference-vs-app-2026-11-21.png`
- 项目总览：`docs/p0b-screenshots/01-projects.png`
- 素材管理：`docs/p0b-screenshots/02-assets.png`
- AI 识别：`docs/p0b-screenshots/03-analysis.png`
- 高光审核：`docs/p0b-screenshots/04-candidates.png`
- 组合编排：`docs/p0b-screenshots/05-composition.png`
- 导出成片：`docs/p0b-screenshots/06-export.png`
- 窄窗助手抽屉：`docs/p0b-screenshots/07-assistant-drawer-1120.png`

## 5. 未完成 / 风险

- 尚未做正式 WCAG 2.1 AA 自动化审计；当前只有键盘入口、语义角色、焦点与无溢出的行为测试。
- 尚未覆盖 125%/150%/200% Windows 缩放和超宽屏。
- Toast 组件样式已建立，但尚未接入全局通知中心；现有页面仍使用内联成功/错误提示。
- 阶段 2 不改变阶段 3 的业务体验细节，下一阶段仍需逐页核对加载、错误、空状态和操作反馈。
- 本轮代码尚未发布为新版本；下一次打包前必须通过 `npm run release:version` 升级，不能覆盖 `v0.1.2`。

## 6. 下一阶段

进入阶段 3：逐页审计项目总览、素材管理、AI 识别、高光审核、组合编排、导出成片的状态呈现、错误恢复、空状态和操作反馈。保持真实 IPC、SQLite、FFmpeg、ASR 与既有 E2E 选择器不变。
