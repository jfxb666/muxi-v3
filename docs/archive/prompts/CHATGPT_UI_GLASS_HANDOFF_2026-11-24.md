# ChatGPT 交接提示词：UI 毛玻璃化 + 排版优化（2026-11-24）

> 用途：让 ChatGPT 在现有「放映室暖色主题」基础上，把 MUXI 的 UI 升级为毛玻璃质感，并优化整体排版逻辑。
> 仓库状态：`feat/agent-workbench-v0.3` @ `6bf8a10`（已推送）。
> 建议：发送本提示词时，附上当前各页面截图（首页/素材库/工作流/任务中心/批量生产/组合编排），ChatGPT 有图会改得更准。

---

## 提示词正文

你是 MUXI 的 UI 工程师。MUXI（`jfxb666/muxi-v3`）是本地优先的 Electron + React 18 + TypeScript + Tailwind v4 短剧智能生产工作台。上一轮已完成「放映室」暖色主题换肤（暖炭底 + 琥珀主色），现在需要你完成两件事：**①把整体质感升级为毛玻璃（glassmorphism）；②优化全局排版与信息层级**。

### 0. 先读

1. `docs/MUXI_AGENT_WORKFLOW_HANDOFF_2026-11-23.md`（§10 记录了当前主题与下一阶段候选工作）。
2. `src/renderer/src/styles/theme.css` —— 全部设计 token 与 `.mui-*` 组件类都在这里。
3. 本提示词。

### 1. 当前状态（不要推翻，只做升级）

- 分支 `feat/agent-workbench-v0.3`（PR #3 保持 Open + Draft），最新提交 `6bf8a10`，工作树干净。
- 验证基线：`npm run typecheck` exit 0；`npm run test`（vitest）60 文件/362 用例全过；`npm run build` exit 0。
- 现有主题 token（`:root`，源文件尾部 Screening Room 段为最终生效层）：
  - 背景 `--app-bg`、面板 `--panel-bg:#1C1812`、抬升 `--panel-raised:#241F16`、悬停 `--panel-hover:#2A241A`
  - 边框 `--color-border:#3A3226`、`--color-border-strong:#4A4030`
  - 主色 `--color-primary:#F0A63C`（琥珀）、`--color-primary-strong:#C77E1E`、`--color-primary-soft:#F5CE8E`
  - 语义色：成功 `--color-mint:#A3C255`、警告 `--color-warning:#D9B25E`、错误 `--color-error:#E4604E`、AI/银蓝 `--color-pink:#B8C0CC`
  - 文字 `--color-text:#F0E9DB`、`--color-text-muted:#B0A48D`
  - 圆角 `--radius-sm:4px / md:6px / lg:8px`；阴影 `--shadow-panel`、`--shadow-primary`
- 组件类：`.mui-sidebar` `.mui-topbar` `.mui-card` `.mui-card-flat` `.mui-card-head/body` `.mui-panel` `.mui-panel-flat` `.mui-btn`(+`-primary/-ghost/-danger/-sm/-lg`) `.mui-input` `.mui-chip`(+`-primary/-mint/-warning/-danger`)。
- 页面（`src/renderer/src/pages/`）：HomePage、AssetsPage、AnalysisPage、CandidatesPage、CompositionPage、WorkflowPage、TasksPage、BatchesPage、ExportPage、ProjectsPage、AgentPage、HelpCenterPage 等；壳层为 `components/AppShell.tsx`（左侧固定 sidebar + 顶栏 topbar + 内容区）。
- ⚠️ `theme.css` 有 3375 行、含 **7 个 `:root` 块**（约第 3/795/984/1441/1723/2864/3344 行）——是历次设计迭代的堆叠，靠后面的块覆盖前面的生效。已存在 14 处零散的 `backdrop-filter` 与遗留 `--shadow-glass` token。

### 2. 任务 A：毛玻璃质感（glassmorphism）

目标气质：**放映室的暖黑玻璃**——像暗房里磨砂玻璃上的暖光，不是冷蓝 SaaS 玻璃。

1. **建立统一的玻璃 token**（加到 theme.css 末尾 Screening Room 段，作为唯一真源）：
   ```
   --glass-bg:        rgba(30, 25, 18, 0.62);   /* 常规面板 */
   --glass-bg-strong: rgba(24, 20, 14, 0.78);   /* sidebar / topbar 等常驻 chrome */
   --glass-bg-soft:   rgba(42, 36, 26, 0.45);   /* 悬浮层/弹窗/下拉 */
   --glass-border:    rgba(240, 233, 219, 0.09);
   --glass-highlight: rgba(255, 244, 224, 0.06); /* 顶部内高光 */
   --glass-blur:      16px;
   --glass-blur-strong: 22px;
   ```
2. **分层规则**（玻璃感来自层次对比，不要所有东西都模糊）：
   - 常驻 chrome（sidebar、topbar）→ `--glass-bg-strong` + `--glass-blur-strong`，内容从其下滚过时透出暖光。
   - 内容区卡片（`.mui-card`/`.mui-panel`）→ `--glass-bg` + `--glass-blur`，叠在带暖色 radial 光斑的 body 背景上（现有 body 背景保留，可增强 1-2 处琥珀光斑让玻璃"有东西可透"）。
   - 弹窗/下拉/浮层 → `--glass-bg-soft` + 最强模糊 + 更明显的边框与投影。
   - 玻璃面板统一配方：`background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(1.15); -webkit-backdrop-filter: …; border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 var(--glass-highlight), 0 16px 44px rgba(10,8,4,.4);`
   - 页面背景本身也要有可被透出的内容：给 body/内容容器加 2-3 个大面积暖色 radial-gradient 光斑（琥珀/橄榄低饱和），位置固定，随滚动不动。
3. **克制原则**：纯色小元件（按钮、chip、input）保持实色或轻透明，不要全部玻璃化；同一视口内模糊层数量控制在 2-3 层（性能：backdrop-filter 很贵，禁止嵌套模糊、禁止对长列表每一项使用 backdrop-filter——列表项用半透明底色模拟玻璃即可）。
4. **降级**：为不支持 backdrop-filter 的环境提供 `@supports not (backdrop-filter: blur(1px))` 回退（用不透明的暖炭实色）。
5. **可读性红线**：玻璃底上的正文对比度不得低于原状；状态色（排队/进行中/失败/完成）必须保持一目了然，不得为了质感牺牲语义。

### 3. 任务 B：排版与信息层级优化

1. **theme.css 分层清理**：把 7 个 `:root` 块收敛——旧层中被最终层完全覆盖的声明可以保留（避免大爆炸式删除引入回归），但要在文件头部加一段注释说明"生效层为末尾 Screening Room 段"，并把玻璃 token、语义色、圆角、阴影全部收拢到该段；删除确认已死的选择器时须先 grep 引用。
2. **AppShell 骨架**：sidebar 宽度与分区（工作空间/五阶段生产链/辅助工具）间距节奏统一（建议 8pt 网格：4/8/12/16/24）；topbar 的上下文信息（项目名+状态 chip 群）与右侧动作区分层明确；内容区统一最大宽度与左右 padding（所有页面一致）。
3. **页面级排版**：
   - TasksPage：左列表右详情双栏比例与间距、列表项密度（行高/分隔线）、详情面板分节标题层级。
   - WorkflowPage：阶段卡片网格、阶段状态 chip 与按钮的视觉权重、产物/事件子区块的缩进。
   - HomePage：hero 区、最近项目卡片网格、"继续项目"入口的层级。
   - 各页标题区（页头 + 说明文字 + 动作按钮）对齐方式统一。
4. **只动表现层**：允许改 className、theme.css、组件的 JSX 结构性包装（div 层级、栅格容器）；**禁止**改动业务逻辑、IPC 调用、状态管理、路由、数据流；所有 `data-testid` 必须原样保留。

### 4. 验证要求（每次改动后必须真实执行）

```
npm run typecheck   # 必须 exit 0
npm run test        # vitest 60 文件/362 用例基线，不得减少
npm run build       # 必须成功
```

并逐页目检：首页 / 素材库 / 工作流 / 任务中心 / 批量生产 / 组合编排（Electron 启动需去掉 `ELECTRON_RUN_AS_NODE` 环境变量：`env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --disable-gpu --disable-crashpad-reporter dist/main/index.js`，可用 CDP 连 `http://127.0.0.1:9333` 截图；`_electron.launch` 在受限环境可能无法启动，属环境限制）。

### 5. 汇报与提交

- 汇报：commit SHA、改动文件、每页 before/after 截图说明、测试证据（真实命令+退出码）、遗留风险。
- 提交信息用 conventional commits（如 `style(ui): frosted glass surfaces`、`style(ui): layout rhythm pass`）。
- 分支纪律：只提交到 `feat/agent-workbench-v0.3`；PR #3 保持 Draft；不动后端文件、不动 `docs/` 之外的接口。

### 6. 第一步

先输出：①玻璃 token 定稿表；②各表面（sidebar/topbar/卡片/浮层/列表项）的处理配方；③排版优化的分页清单与改动点；④你计划拆分的提交序列。等确认后再动代码。
