# MUXI 本地 Agent 完整验收报告

- 验收日期：2026-11-24
- 工作分支：`feat/muxi-product-alignment-v1`
- 起始提交：`87dafbbc5fe324e6c39782190f9d7964d5244b31`
- 实现、测试与精选证据提交：`03026159ae8ac33fe87b652cd7f6aa9d97e10c14`
- 验收范围：主题切换、Liquid Glass、快速生产/专业策划双模式、全产品 UI 与交互、核心业务自动化、Electron 真实本地功能、剪映草稿与版本管理安全边界
- 操作约束：未修改 `main`，未合并 PR #4，未 push，未删除或覆盖用户项目、素材、历史导出文件，未产生真实 API 费用。

## A. 代码改动

### A1. 双引擎工作台与全产品交互

- 保留已批准的方向三“双引擎智能工作台”，继续采用首页默认路由与现有项目路由。
- 快速模式呈现四个用户阶段：
  1. 项目准备
  2. AI 智能选片
  3. 成片策划
  4. 包装与交付
- 工作流继续使用五个真实数据检查点：素材准备、内容理解、高光审核、组合编排、交付导出。
- 快速模式与专业模式共享项目和路由；分析页与批次页通过 `WorkflowModeDetail` 渐进披露证据和高级设置。
- 快速/专业模式分别记住详情展开状态；模式切换保持分析输入、批次名称、高级输出选择和当前路由。
- 四阶段导航覆盖 workflow、analysis、batches、packaging 及各关联页面。

主要文件：

- `src/renderer/src/components/AppShell.tsx`
- `src/renderer/src/components/WorkflowModeDetail.tsx`
- `src/renderer/src/components/WorkflowStageFrame.tsx`
- `src/renderer/src/pages/HomePage.tsx`
- `src/renderer/src/pages/WorkflowPage.tsx`
- `src/renderer/src/pages/AnalysisPage.tsx`
- `src/renderer/src/pages/CandidatesPage.tsx`
- `src/renderer/src/pages/BatchesPage.tsx`
- `src/renderer/src/pages/AgentPage.tsx`
- `src/renderer/src/pages/AssetsPage.tsx`
- `src/renderer/src/pages/CompositionPage.tsx`
- `src/renderer/src/pages/ExportPage.tsx`
- `src/renderer/src/pages/HelpCenterPage.tsx`
- `src/renderer/src/pages/ProjectsPage.tsx`

### A2. 配色、主题与 Liquid Glass

- 冷色中性画布承载工作区，琥珀色表达确定性生产，紫/蓝色表达 AI 能力。
- 深浅主题统一由 `data-resolved-theme` 与双引擎工作区规则控制，删除显式浅色与系统浅色的旧样式分叉。
- `system` 主题实时跟随系统外观变化；`light` 与 `dark` 显式选择可持久化。
- React 渲染前应用已保存的主题和模式，避免首屏闪烁。
- 普通内容层改用语义主题令牌；通知表面改为不透明语义色，确保渐变背景上的文字对比度可验证。
- Liquid Glass 仅用于导航、浮层与功能覆盖层：
  - sidebar 模糊半径 26px；
  - topbar 24px；
  - assistant panel/backdrop 最大 28px；
  - 真实 Electron 审计中可见 backdrop-filter 层数最大为 3。
- localStorage 读写失败不再阻断外观、模式或项目管理页面。

主要文件：

- `src/renderer/src/styles/theme.css`
- `src/renderer/index.html`
- `src/renderer/src/components/AppShell.tsx`
- `src/renderer/src/components/FirstRunGuide.tsx`
- `src/renderer/src/pages/ProjectsPage.tsx`

### A3. 无障碍与共享 UI 语义

- ErrorBanner 使用 `role="alert"`。
- NoticeBanner 按 tone 使用 `alert` 或 `status`。
- Segmented 暴露 `role="group"` 与 `aria-pressed`。
- Toggle 将 label 与 switch 分离，文本点击不会造成双重切换。
- 主导航提供“主导航”可访问名称，首页链接提供稳定标签。
- 浅色 error/warning/mint 通知验证前景和背景 alpha 均为 1，并达到至少 4.5:1 对比度。
- 保持对话框焦点陷阱、ESC、焦点恢复、640px 窄窗可用性及 reduced-motion 支持。

主要文件：

- `src/renderer/src/components/ui.tsx`
- `src/renderer/src/components/AppShell.tsx`
- `e2e/ui-semantics.spec.ts`
- `e2e/appshell-mode-theme.spec.ts`
- `e2e/ux00-inventory.spec.ts`

### A4. 服务稳定性与真实渲染链路

- 故事知识服务以安全 `flatMap` 替代不安全断言。
- 故事批次规划失败结果统一为 `variantCount: 0`。
- 故事图统计允许合法 `null` 输入。
- 修正批次服务时长容差测试 fixture。
- 强化 workflow → render jobs → task center → UI 测试：
  - 为两个项目生成真实 MP4 与 AAC 音频；
  - 从真实 SQLite 读取 render job、QA report 与 clip 最终状态；
  - 并发等待两个任务终态后重新读取结果，避免 `rendering` 竞态；
  - 断言两个任务均 `completed`、QA 均 `passed`、clip 均 `rendered`；
  - 对两个输出执行 FFmpeg 完整解码。

主要文件：

- `src/main/services/story-knowledge-service.ts`
- `src/main/services/story-batch-planner.ts`
- `src/main/workflows/short-drama-batch/executors.ts`
- `tests/batch-service-plan.test.ts`
- `e2e/workflow-render-link.spec.ts`

### A5. 自动化测试文件

新增：

- `e2e/appshell-mode-theme.spec.ts`
- `e2e/ui-semantics.spec.ts`

修改：

- `e2e/asset-import.spec.ts`
- `e2e/backup.spec.ts`
- `e2e/budget.spec.ts`
- `e2e/danger-confirm.spec.ts`
- `e2e/dialog-focus-trap.spec.ts`
- `e2e/first-run-guide.spec.ts`
- `e2e/local-asr.spec.ts`
- `e2e/onboarding-skip.spec.ts`
- `e2e/onboarding.spec.ts`
- `e2e/p0-business.spec.ts`
- `e2e/p0b-visual.spec.ts`
- `e2e/packaged-ipc.spec.ts`
- `e2e/project-relink.spec.ts`
- `e2e/project-rename.spec.ts`
- `e2e/task-center.spec.ts`
- `e2e/update-settings.spec.ts`
- `e2e/ux00-inventory.spec.ts`
- `e2e/workflow-render-link.spec.ts`

## B. 测试结果

| 验收项 | 状态 | 实际结果与证据 |
|---|---|---|
| `npm run typecheck` | PASS | TypeScript 全量检查通过，退出码 0 |
| `npm test` | PASS | 66 个测试文件通过，397 项测试通过 |
| `npm run build` | PASS | 构建成功；CSS 157.66 kB（gzip 30.94 kB），JS 674.94 kB（gzip 188.70 kB） |
| 全新临时目录 `npm run pack` | PASS | 避免工作区文件锁后，Windows unpacked 包成功生成 |
| packaged Electron E2E | PASS | 105 项测试全部通过，耗时 4.7 分钟 |
| P0-B 视觉/UI 审计 | PASS | `UI_AUDIT_SUMMARY.total = 0`，info 60；弱化文字对比度 4.7 |
| Liquid Glass 层级审计 | PASS | 1440x900、1280x800、1024x768、768x900、640x800 最大可见模糊层均为 3 |
| UX08 findings | PASS | 空数组；1120x720 无横向溢出 |
| reduced motion | PASS | skeleton/spinner 动画时长降至 `1e-05s` |
| UX00 18 区域 × 2 桌面尺寸 | PASS | 深色主题截图和结构检查通过；projects/agent/tasks 的 `no-active-nav` 为全局页面信息项，不影响断言 |
| 显式浅色/系统浅色等价 | PASS | workflow 与 agent 样式一致 |
| 首屏主题/模式初始化 | PASS | body 出现前根节点属性已正确设置 |
| 剪映隔离草稿生成/碰撞保留 | BLOCKED | 缺少安全、隔离的剪映 `lv` 5.9.x fixture draft store |
| 真实剪映打开生成草稿 | NOT RUN | 未在真实剪映应用中打开任何生成草稿 |
| 签名发布 | NOT RUN | 本次仅做本地构建与打包验收，未签名、未发布 |

### B1. 基线到最终结果

- 初始 Electron E2E：18 failed、61 passed、22 did not run。
- 最终全新 packaged E2E：105 passed，无 failed、无 did not run。
- 最终单测：397 passed，无失败。
- 最终 typecheck：通过。
- 最终 build：通过；仅有主 chunk 超过 500 kB 的非失败警告。

### B2. 红灯到绿灯证据

- 主题等价测试：先捕获旧浅色/系统浅色样式分叉，再统一样式来源，最终通过。
- 首屏初始化测试：先观察到 body 出现时记录为 `undefined`，再增加 React 前 bootstrap，最终通过。
- 通知对比度测试：先观察到通知背景 alpha 为 `0.12`，再改为不透明语义表面，最终通过。
- 主导航语义测试：先因旧“项目总览”导航断言失效而失败，再按 Home-first 真实结构验证“主导航”和“首页”，最终通过。
- 真实渲染链路测试：无媒体 fixture 时正确得到 `Expected completed / Received failed`；生成真实媒体并补强终态、QA、解码断言后通过。

### B3. 证据索引

精选日志：

- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-final-typecheck.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-final-unit.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-final-build.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-final-pack.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-final-pack-e2e.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-theme-parity-red.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-theme-parity-green.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-theme-bootstrap-red.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-theme-bootstrap-green.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-render-link-red.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/acceptance-render-link-green.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/unit-related-final.txt`
- `docs/acceptance/2026-11-24-local-agent/final/logs/native-empty-store-guard-final.txt`

精选截图：

- `docs/acceptance/2026-11-24-local-agent/final/screenshots/home-dark.png`
- `docs/acceptance/2026-11-24-local-agent/final/screenshots/home-light.png`
- `docs/acceptance/2026-11-24-local-agent/final/screenshots/analysis-light.png`
- `docs/acceptance/2026-11-24-local-agent/final/screenshots/agent-dark.png`
- `docs/acceptance/2026-11-24-local-agent/final/screenshots/story-light.png`
- `docs/acceptance/2026-11-24-local-agent/final/screenshots/assistant-drawer-1120.png`

## C. UI 验收

- 首页、工作流、素材、AI 识别、剧情知识校正、高光审核、批次、组合编排、导出、Agent、任务中心、设置、帮助等区域均已纳入真实 Electron 截图和结构检查。
- 深色主题与浅色主题均覆盖全部产品区域。
- 冷色画布与生产/AI 强调色职责分离。
- 快速模式四阶段导航与专业模式高级详情共存。
- 1440x900 与 1280x800 桌面尺寸无横向溢出。
- 1120x720 最小支持尺寸无横向溢出。
- 640x800 下对话框、素材工具栏、高光快捷键提示、任务详情和帮助中心保持可用。
- assistant 在窄窗变为抽屉，支持键盘、焦点陷阱和 ESC。
- 所有可见 backdrop-filter 层数不超过 3，最大模糊半径不超过 28px。
- 未将半透明普通内容层当作 Liquid Glass 覆盖层使用。

## D. 真实本地业务闭环

以下项目均通过真实 Electron、SQLite、文件系统、FFmpeg/FFprobe 或本地 mock provider 验证，而非仅靠静态页面或 mock 数据：

- 项目创建、目录递归扫描与重启恢复。
- 真实媒体导入、重复文件与缺失文件检测。
- 本地中文 ASR、时间码证据生成与持久化。
- 本地 mock provider 的模型发现、连接测试与真实推理。
- 已批准片段真实 MP4 渲染、QA 与导出记录。
- workflow stage 与真实 render jobs 关联，Task Center 与 UI 可追踪，项目间计数与任务隔离正确。
- 默认位置备份、校验与恢复为新项目。
- 预算超限在生产主流程拦截，真实预算编辑后恢复。
- 项目删除、批量素材移除、单素材移除、任务取消、渲染取消、provider 删除、版本恢复使用统一确认框。
- 对话框 Tab/Shift+Tab 焦点循环、ESC 关闭、焦点恢复与默认取消焦点。
- 项目根目录重关联保留历史素材。
- 项目重命名持久化，空名称与真实 IPC 错误保持对话框和用户输入。
- packaged renderer 信任校验、外部页面导航阻止、加密 provider key 与模型角色跨重启持久化。

## E. 未完成事项与风险

### E1. 剪映原生草稿

当前产品行为：

- `ExportPage` 导出 MP4，不直接导出剪映草稿。
- 原生草稿入口为 `WorkflowPage`/Agent → workflow IPC → dispatcher → `executeJianyingExport` → `createNativeJianyingDrafts` → 锁定的 `capcut-cli` → 剪映草稿目录、workflow artifact 与 SQLite。
- 安全前置包括 Windows/macOS、剪映 draft 路径、packaged `capcut-cli` 恰好 0.36.0、非空可读的 `lv` 5.9.x store、无 `write_guard: refuse`、FFprobe 媒体/时间码/画布/fps 校验与 exact-stage 用户批准。
- 命名规则为 `MUXI-{project8}-{run8}-{variant8}-{contentHash8}`；新运行或新内容创建新目录，不删除旧草稿。
- 已通过 23 项相关单测与 8 项 `native-confirm-migration` E2E；空临时 native store 会在写入前安全拒绝，生成 0 个草稿。

未完成：

- **BLOCKED**：隔离草稿生成与碰撞保留验证。缺少安全的 `lv` 5.9.x fixture draft store，未对用户真实剪映数据写入。
- **NOT RUN**：在真实剪映应用中打开生成草稿。
- 不能据此声称剪映真机兼容通过。

### E2. 已知产品风险

1. 剪映原生兼容与真实打开未验证。
2. compile 后失败可能留下可重试复用的草稿。
3. MP4 crash recovery 尚未完全协调所有 `exporting`、`partial`、`backup` 状态。
4. 候选 QA 时间戳相同时，查询顺序可能不同。
5. 主 JS chunk 仍超过 500 kB；build 给出体积警告但构建成功。

### E3. 打包环境

- 工作区 `out-acceptance` 复打包曾因 Qoder 文件索引锁导致 `app.asar` `EBUSY`。
- 未终止任何 Qoder 或无关 Electron 进程。
- 使用全新临时目录完成最终 pack，并通过 `MUXI_PACKAGED_DIR` 运行 packaged IPC 与全量 E2E。
- `out-acceptance/` 已加入 `.gitignore`，避免误提交大型本地产物。

### E4. 工作区保留项

- 本次只提交精选截图、日志和代码。
- E2E 自动刷新的旧 tracked 截图仍保留在工作区，未删除、未覆盖回退、未纳入本次提交。
- `docs/p0b-screenshots/` 下新增的重复/中间截图、根目录临时打包目录文件及未精选验收材料仍保留在工作区，未纳入提交。
- 这些保留项不影响本次代码和测试提交，但意味着工作区不是完全干净状态；这是为避免破坏既有证据和用户文件而有意保留。

## F. Git 信息

- 分支：`feat/muxi-product-alignment-v1`
- 起始 HEAD：`87dafbbc5fe324e6c39782190f9d7964d5244b31`
- 实现、测试与精选证据提交：`03026159ae8ac33fe87b652cd7f6aa9d97e10c14`
- 本报告作为独立后续提交；报告提交 SHA 见最终交付回复与 Git 提交记录。
- 未 push。
- 未修改 `main`。
- 未合并 PR #4。

## 最终结论

自动化和真实本地业务验收已完成：TypeScript、397 项单测、build、全新临时目录 pack、105 项 packaged Electron E2E 全部通过；UI 配色、主题、双模式、Liquid Glass、无障碍与核心业务闭环均有实测证据。剪映原生草稿真实生成/打开仍分别为 BLOCKED / NOT RUN，不能表述为剪映真机兼容通过；本次也不是签名发布。
