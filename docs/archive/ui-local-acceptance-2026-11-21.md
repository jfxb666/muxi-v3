# MUXI v3 UI 六轮升级本地验收报告

日期：2026-11-21

分支：`feature/muxi-commercial-upgrade-2026-11-21`

验收基线：`aabbe79`（远端 UI 第六轮收尾提交）

## 1. 承接情况

本轮没有重新设计 UI，而是在前六轮视觉升级之上做真实运行验收和收口：

- 第一轮：毛玻璃设计系统。
- 第二轮：排版、导航和控件精修。
- 第三轮：项目总览、素材、AI 识别、高光审核、组合编排。
- 第四轮：设置、任务、报告和交付页面。
- 第五、六轮：剪辑、渲染、首次启动向导和结构选择器清理。

本轮承接六页核心创作链路（项目总览、素材管理、AI 识别、高光审核、组合编排、导出成片），并覆盖批量生产、任务中心、批次报告、剪辑片段、渲染任务、设置六个配套页面。所有页面均在真实 Electron 运行时中渲染，不使用静态 HTML 冒充应用，不使用 Mock 进度或假数据。

约束遵守情况：

- 未切换 `main`，未推送 `main`。
- 未合并 PR #1 / PR #2。
- 未删除既有测试或 `data-testid`。
- 未修改 IPC 接口、数据库结构、Provider 请求/计费逻辑、素材扫描/识别/审核/渲染/导出流程。
- 仅调整样式、可访问性属性和明确的组件 class。

## 2. Windows 实际运行环境

| 项目 | 实际值 |
|---|---|
| 操作系统 | Windows 10 19045 |
| Node.js | v26.3.0 |
| npm | 11.16.0 |
| Electron | 35.7.5 |
| Playwright | 1.65.1 |
| 应用版本 | 0.1.3 |
| 打包产物 | `out/win-unpacked/MUXI.exe` |
| 媒体工具 | 本机 FFmpeg / FFprobe 可用 |

## 3. 验收方法

使用项目现有 Playwright + Electron E2E 启动真实应用，在以下窗口尺寸逐页切换路由：

| 尺寸 | 用途 |
|---|---|
| 1440 x 900 | 标准桌面布局 |
| 1280 x 800 | 常见笔记本 |
| 1024 x 768 | 侧栏折叠与多列布局 |
| 768 x 900 | 窄窗口多栏调整 |
| 640 x 800 | 最窄窗口控件与表格 |

每个页面、每个尺寸都执行 DOM 审计：

- 文档、`.mui-content`、`.mui-page` 是否横向溢出。
- 可见按钮/链接是否超出视口。
- 按钮/链接是否有可访问名称。
- 是否存在重复 `id`。
- `img` 是否带 `alt` 属性。
- 文字是否被裁切。
- `backdrop-filter` 元素数量和最大模糊半径。
- `--color-text-dim` 在面板背景上的对比度。

第 13 个 E2E 用例 `audits all twelve workspaces across five desktop sizes` 负责 12 页 x 5 尺寸验收，并在 1440 / 1024 / 640 三档保存截图。

## 4. 页面视觉验收结果

| 页面 | 实际检查内容 | 结果 |
|---|---|---|
| 项目总览 | 欢迎区比例、统计卡片、项目卡片、首次启动向导、空状态 | 通过；hero 文案区改为显式 `mui-hero-copy`，窄屏不再依赖首个子元素选择器 |
| 素材管理 | 缩略图、网格/列表、选中态、右侧详情、长文件名、滚动 | 通过；`img` 均带 `alt`，640px 下网格和详情未横向溢出 |
| AI 识别 | 左右分栏比例、批量状态、本地 ASR/云端状态、请求确认、日志 | 通过；3 个 Toggle 补齐 `aria-label`，云端确认流程未改动 |
| 高光审核 | 预览比例、时间轴、候选选中态、证据/推断/人工核实、批量审核 | 通过；无控件越界，无重复 ID |
| 组合编排 | 批次/方案选择、时间轴、片段排序、校验提示、保存/渲染优先级 | 通过；删除图标按钮补齐 `aria-label`，无横向溢出 |
| 批量生产 | 批次列表、创建表单、平台/画幅/分辨率/帧率/预算控件、估算提示 | 通过；根容器改为 `mui-standalone-page`，保留真实预算/产能状态 |
| 任务中心 | 列表/详情平衡、状态徽章、进度、长路径、自动刷新稳定性 | 通过；长路径使用 `break-all`，任务行/详情改为显式 class |
| 批次报告 | 漏斗、数据卡片、成本/Token、窄屏表格、失败信息 | 通过；表格在横向滚动容器内，640px 无页面级溢出 |
| 剪辑片段 | 表头/内容对齐、编辑表单、起止时间、720px 纵向排列、表格滚动 | 通过；起止字段在 720px 以下改为显式 `mui-clip-editor-field` 纵向排列 |
| 渲染任务 | 任务卡片、进度、错误信息、暂停/继续/取消/重试/打开位置 | 通过；任务头、进度条、进度填充改为显式 class |
| 导出成片 | 成片选择、导出设置、QA/人工批准/导出状态、目录/文件名、记录表 | 通过；无控件越界，导出按钮禁用原因保留真实状态 |
| 设置 | 系统/AI/数据标签、Provider 卡片、模型绑定、单价、备份/诊断、密钥输入 | 通过；预算行在 1000px / 640px 下正确折行，API Key 与 GitHub Token 仍为密码输入 |

## 5. 五档窗口尺寸验收结果

| 尺寸 | 12 页横向溢出 | 控件越界 | 可访问名称 | 模糊元素 | 结果 |
|---|---:|---:|---:|---:|---|
| 1440 x 900 | 0 | 0 | 全部具备 | 每页 2 个 | 通过 |
| 1280 x 800 | 0 | 0 | 全部具备 | 每页 2 个 | 通过 |
| 1024 x 768 | 0 | 0 | 全部具备 | 每页 2 个 | 通过 |
| 768 x 900 | 0 | 0 | 全部具备 | 每页 2 个 | 通过 |
| 640 x 800 | 0 | 0 | 全部具备 | 每页 2 个 | 通过 |

补充说明：

- 720px 以下侧栏收窄为 64px 图标栏，主内容仍可完整操作。
- 表格在窄窗口内通过横向滚动容器浏览，不产生页面级横向溢出。
- 小幕助手在 1200px 以下变为抽屉；E2E 验证了打开、关闭、Escape 关闭和焦点返回触发按钮。
- 1440 / 1024 / 640 三档共生成 36 张页面截图。

## 6. 视觉专项检查与修复

| 问题 | 级别 | 修复 | 验证结果 |
|---|---|---|---|
| 卡片、面板、统计卡、项目卡、hero、chip、badge、状态栏全部叠加 `backdrop-filter` | P1 | 只保留侧栏、顶栏、助手面板、弹窗和遮罩的模糊；卡片改用半透明渐变 + 边框 + 克制阴影 | 每页模糊元素从整改前最多 31 个降到 2 个，审计门槛为每页 <= 3 个、半径 <= 28px |
| `--color-text-dim` 在 `#11112a` 面板上对比度不足 | P1 | 从 `#736d9e` / `#8b85b2` 统一提升为 `#948ec0` | 实测对比度 6.06:1，达到 WCAG AA 4.5:1 |
| 依赖 `.mui-hero > div:first-child`、`.grid-cols-[...] > :first-child`、`.mui-onboarding > div`、`.mui-clip-editor > .flex > div` 等位置选择器 | P2 | 增加 `mui-hero-copy`、`mui-settings-budget-row`、`mui-settings-budget-label`、`mui-utility-head`、`mui-render-job-head`、`mui-onboarding-panel`、`mui-clip-editor-fields`、`mui-clip-editor-field` 等显式 class | 关键页面样式不再依赖子元素顺序 |
| 使用 `[data-testid="task-list"] > button` 和 `[data-testid="task-detail"]` 作为样式钩子 | P2 | 增加 `mui-task-row`、`mui-task-detail`、`mui-task-resources`，保留原 `data-testid` 供测试使用 | E2E 选择器未变，样式钩子与测试钩子分离 |
| 侧栏依赖 `.px-3.pb-1` 等 Tailwind 工具类定位 | P2 | 增加 `mui-sidebar-section` | 折叠侧栏 padding 规则不再依赖 Tailwind class 组合 |
| 状态栏依赖 `:nth-last-child(-n+2)` 隐藏最后两项 | P2 | 增加 `mui-status-secondary-optional` | 1360px 以下按语义隐藏 |
| 渲染进度条依赖 `[style*="width:"]` / `[style*="height: 1.5px"]` | P2 | 增加 `mui-render-progress` / `mui-render-progress-fill` | 进度条样式不再匹配内联属性 |
| 两处重复的 `@supports (backdrop-filter)` 规则 | P2 | 删除旧的重复块，保留一份带 `-webkit-` 前缀的规则 | CSS 体积从 74.21 kB 降到 72.52 kB |
| `prefers-reduced-transparency` 未覆盖 chip / badge / 遮罩 | P2 | 补充 chip、badge、`.mui-scrim` 的 `backdrop-filter: none` 和不透明背景 | 规则已覆盖；运行时仿真受 Playwright 能力限制，见遗留事项 |
| Toggle 和删除图标按钮缺少可访问名称 | P1 | `Toggle` 增加 `ariaLabel`；分析页 3 个 Toggle；素材/编排删除按钮补 `title` 与 `aria-label` | 当前 12 页审计 `missingNames: []` |
| `img` 审计只检查 `alt` 内容，空 `alt` 被误判 | P2 | 改为 `hasAttribute("alt")` | 审计无 `image-without-alt` 记录 |

## 7. 测试结果

| 检查项 | 执行结果 | 真实证据 |
|---|---|---|
| TypeScript | 通过 | `npm run typecheck`，退出码 0 |
| 单元测试 | 通过 | 36 个测试文件 / 189 个测试全部通过，最后一次耗时 5.01s |
| 构建 | 通过 | `npm run build`，2162 modules，CSS 72.52 kB（gzip 15.91 kB），JS 445.64 kB（gzip 123.79 kB） |
| E2E | 通过 | `npm run e2e`，20/20 通过，耗时 2.4 分钟 |
| Electron 实际运行 | 通过 | E2E 启动真实 Electron 35.7.5；`packaged-ipc` 用例针对 `out/win-unpacked` 打包产物验证来源校验、导航拦截和密钥持久化 |
| 12 页 x 5 尺寸 DOM 审计 | 通过 | 可执行问题 0；60 条 INFO 为 12 页 x 5 尺寸的模糊指标记录 |
| 多尺寸截图 | 完成 | 1440 / 1024 / 640 共 36 张，另有 1440 / 640 对照总图 |
| 文本对比度 | 通过 | `UI_CONTRAST {"textDimOnPanel":6.06}` |
| 毛玻璃用量 | 通过 | 每页最多 2 个 `backdrop-filter` 元素；侧栏 26px、顶栏 24px、助手面板 28px、弹窗 22px |

E2E 覆盖的关键链路：

- 真实媒体导入、重复检测、缺失文件标记。
- 备份创建与恢复。
- 预算阻断与真实预算编辑后恢复。
- 本地中文语音转写并持久化时间证据。
- 首次启动向导与跳过/重新打开。
- 项目创建、自动扫描、重启后状态恢复。
- 模型发现、连接测试和推理请求（本机 OpenAI-compatible HTTP 测试服务）。
- 已批准渲染导出到指定目录并生成导出记录。
- 12 页 x 5 尺寸视觉与可访问性审计。
- 打包环境下 IPC 来源校验、外部导航拦截、Provider 密钥与模型角色跨重启持久化。
- 任务中心单片段/批量任务、QA、事件详情和真实渲染。
- 更新设置页在开发模式下的真实状态与离线行为。

## 8. 修改文件

| 文件 | 修改内容 |
|---|---|
| `src/renderer/src/styles/theme.css` | 收敛毛玻璃到侧栏/顶栏/助手/弹窗/遮罩；提升 dim 文本对比度；删除重复 `@supports`；用显式 class 替换位置选择器和 testid 样式钩子；补 reduced-transparency 覆盖 |
| `src/renderer/src/components/AppShell.tsx` | 侧栏 section 增加 `mui-sidebar-section`；状态栏可选项增加 `mui-status-secondary-optional` |
| `src/renderer/src/components/OnboardingWizard.tsx` | 向导面板和步骤标签增加显式 class |
| `src/renderer/src/components/ui.tsx` | `Toggle` 增加 `ariaLabel` 并输出 `aria-label` |
| `src/renderer/src/pages/AnalysisPage.tsx` | 3 个 Toggle 补充 `ariaLabel` |
| `src/renderer/src/pages/AssetsPage.tsx` | 删除引用图标按钮补 `title` / `aria-label` |
| `src/renderer/src/pages/CompositionPage.tsx` | 删除片段图标按钮补 `title` / `aria-label` |
| `src/renderer/src/pages/ProjectsPage.tsx` | hero 文案区增加 `mui-hero-copy` |
| `src/renderer/src/pages/ClipsPage.tsx` | 页头、编辑字段增加显式 class |
| `src/renderer/src/pages/RendersPage.tsx` | 页头、任务头、进度条增加显式 class |
| `src/renderer/src/pages/TasksPage.tsx` | 根容器、任务行、详情、资源块增加显式 class |
| `src/renderer/src/pages/BatchesPage.tsx` | 根容器增加 `mui-standalone-page` |
| `src/renderer/src/pages/ReportsPage.tsx` | 根容器增加 `mui-standalone-page` |
| `src/renderer/src/pages/SettingsPage.tsx` | 模型角色预算行和标签增加显式 class |
| `e2e/p0b-visual.spec.ts` | 新增 12 页 x 5 尺寸审计、对比度检查、模糊用量门槛、截图保存；摘要区分可执行问题与 INFO |
| `docs/ui-acceptance-2026-11-21/` | 新增 36 张页面截图和 2 张对照总图 |
| `docs/p0b-screenshots/`、`docs/p0-budget-*.png` | E2E 刷新后的真实页面截图 |

## 9. 遗留事项

1. **外部真实 Provider 未执行线上调用。** 当前环境没有可用的外部厂商 API Key。Provider 相关代码路径由 26 个单元测试（`provider-adapter-security` 13、`provider-adapter` 4、`provider-service-security` 3、`secret-store` 6）和本机 OpenAI-compatible HTTP 测试服务覆盖；这证明协议、密钥存储、模型发现和请求链路可用，但不能替代对外部厂商线上可用性的声明。
2. **`prefers-reduced-transparency` 未做运行时仿真。** CSS 规则已补充 chip、badge、遮罩和主要玻璃容器，但 Playwright 当前不提供 reduced-transparency 媒体仿真；本轮只做代码审查和规则核对，未声称已完成运行时验证。
3. **仍有两处非关键属性/列选择器。** `.mui-page-tight .mui-table-wrap td:first-child` 用于表格首列强调，`.mui-page.max-w-4xl section [style*="surface-raised"]` 用于设置页抬升面板边框；它们不影响当前 12 页审计，但后续可继续收敛为显式 class。
4. **未配置代码签名。** `electron-builder` 输出 “no code signing certificate configured”，打包产物可本地运行，但正式分发和自动更新仍需签名证书与 Release 流程。
5. **60 条 INFO 不是缺陷。** 它们是 12 页 x 5 尺寸每页 2 个模糊元素的指标记录；可执行问题为 0。

## 10. 截图位置

- 单页截图：`docs/ui-acceptance-2026-11-21/{slug}-{width}x{height}.jpg`
- 1440 对照总图：`docs/ui-acceptance-2026-11-21/contact-1440.jpg`
- 640 对照总图：`docs/ui-acceptance-2026-11-21/contact-640.jpg`
- 六页 P0-B 主截图：`docs/p0b-screenshots/`
- 预算阻断/通过截图：`docs/p0-budget-blocked.png`、`docs/p0-budget-within.png`

## 11. Git 与推送

- 本轮只操作 `feature/muxi-commercial-upgrade-2026-11-21`。
- 本轮提交信息和最终 SHA 见交付回复；未推送 `main`，未合并 PR。
- 若远端推送失败，本地提交会保留，并在交付回复中给出完整 SHA 和失败原因。
