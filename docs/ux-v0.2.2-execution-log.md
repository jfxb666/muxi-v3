# MUXI v0.2.2 交互体验与设计系统升级 · 执行日志

> 本轮唯一任务序列：UX-00 → UX-01 → … → UX-09 → REL-00（REL-00 发布动作等待用户明确回复“确认发布”）。
> C-00 至 C-10 已在此前全部完成，本轮不重做、不重排、不纳入工时。
> 历史截图目录 `docs/c02-screenshots` 只读保护；本轮所有测试产物输出到仓库外隔离目录。

## 证据目录（仓库外）

- 隔离根目录：`D:\zcode workspace\muxi -v3\muxi-ux-v022-e2e-artifacts\`
- UX-00 基线：`ux00-baseline\`（E2E 产物按 spec 分目录 + 14 张基线截图 `ux00-inventory\` + E2E 运行日志 `ux00-baseline-e2e-run.log`）

---

## UX-00｜工作区保护、基线复核与视觉盘点

- 执行时间：2026-11-22 17:45 – 23:20（本地）
- 分支：`codex/provider-inline-verification`
- 卡片起始 HEAD：`7e7ab93b2a4530ce5e60bf2f1fee723275fb4d5f`（同步远端后）
- 卡片完成 commit：`ba2c181`（E2E 产物隔离）+ 本卡文档提交
- 远端核验：`git ls-remote` 返回 `ba2c181…`（推送后一致）

### 1. 仓库与分支核验

| 检查项 | 结果 |
|---|---|
| 仓库路径 | `D:\zcode workspace\muxi -v3\muxi-v3`（注意：工作区外层目录不是 git 仓库，真实仓库在 `muxi-v3/` 子目录） |
| 当前分支 | `codex/provider-inline-verification` |
| 启动时本地 HEAD | `cec5220`（落后远端 6 个提交，全部为本轮 docs 文档，无本地独有提交） |
| 同步方式 | `git fetch` + `git merge --ff-only FETCH_HEAD`（远端新提交只涉及 4 个 docs md 文件，与脏文件零重叠） |
| 同步后 HEAD | `7e7ab93` = 远端 HEAD（`git ls-remote` 核验） |
| upstream | 未配置（`@{u}` 报 fatal: no upstream），推送使用显式 `git push origin codex/provider-inline-verification` |
| remote URL | 含嵌入 token，已脱敏记录（`https://x-access-token:***@github.com/jfxb666/muxi-v3.git`） |

### 2. 用户工作区保护清单

`git status --porcelain=v1` 共 88 条，**全部为 ` M`（未暂存修改）的二进制截图文件，0 个文本文件改动，0 个未跟踪文件，0 个已暂存文件**。分布：

- `docs/b01…b10-screenshots/`：34 个 PNG
- `docs/c01-screenshots/`：4 个 PNG；`docs/c02-screenshots/`：1 个 PNG（`03-focus-640x800.png`）
- `docs/c03-screenshots/`：3 个 PNG
- `docs/ui-acceptance-2026-11-21/`：38 个 JPG
- `docs/p0-budget-*.png`：2 个；`docs/p0b-screenshots/`：6 个 PNG

性质判定：这些文件的 mtime 均为 2026-11-22 21:39（本会话启动之前），是历史 E2E 运行覆盖产生的二进制差异（Git 记录 `Bin … -> … bytes`）。**全部列入保护清单：不 restore、不提交、不清理；本轮所有 E2E 已通过隔离机制避免再次覆盖。** 与本轮计划修改文件（e2e/、src/renderer）零重叠。

### 3. E2E 文件系统副作用审计与隔离

扫描范围：全部 26 个 `e2e/*.spec.ts` + `playwright.config.ts` + `package.json` 脚本。

| 写入点 | 原始目标 | 隔离后 | 默认行为 |
|---|---|---|---|
| 15 个 spec 的 `screenshotDir` | `docs/b01…b10/c01/c02/c03/p0b-screenshots`、`docs/`（budget）、`docs/ui-acceptance-2026-11-21` | `$MUXI_E2E_ARTIFACTS_DIR/<spec-name>/` | 不变 |
| p0b-visual 的 `acceptanceDir` | `docs/ui-acceptance-2026-11-21` | `$MUXI_E2E_ARTIFACTS_DIR/p0b-visual-acceptance/` | 不变 |
| project-rename 的误导性 `console.log("saved docs\b01…")` | 仅日志文本 | 已改为打印真实 `screenshotDir` | 不变 |
| 各 spec 的临时 DB/媒体/导出 | `os.tmpdir()` mkdtemp | 无需隔离 | 不变 |
| Playwright trace/video/test-results | `test-results/`（.gitignore 已覆盖） | 无需隔离 | 不变 |

实现：新增 `e2e/e2e-artifacts-dir.ts`（`resolveScreenshotDir(specName, defaultDir)`），15 个 spec 接入。**未改变任何断言、用户可见文案、路由、testid 或测试流程**；`MUXI_E2E_ARTIFACTS_DIR` 未设置时所有默认路径与文件名保持原样。

验证：
- 设置隔离变量后完整 E2E：**82/82 通过（3.3 分钟，退出码 0）**，截图全部落在隔离目录；
- 运行前后 `git status` 对比：仓库 docs 无新增修改（`docs/b01-screenshots/01-*.png` 等脏文件 mtime 保持 21:39 不变）；
- `docs/c02-screenshots/` 3 个文件名无变化（其中 1 个为会话前已存在的历史脏差异，保持原样未回滚）。

### 4. 质量基线（真实命令与退出码）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过（tsc -b --noEmit） |
| `npm test` | 0 | Vitest **44 文件 / 265 测试全部通过**（3.45s） |
| `npm run build` | 0 | 通过（renderer CSS 74.13 kB / JS 536.39 kB，chunk >500kB 警告为既有现象） |
| `npm run e2e`（pack + Playwright，隔离变量已设置） | 0 | **82/82 通过**（3.3m） |

基线失败分类：无失败项；本轮无“基线已存在失败”。

### 5. 主题与样式现状（UX-01 输入）

- `src/renderer/src/styles/theme.css` 共 2,837 行，含 6 个历史叠加层（base / commercial glass foundation / stage 2 tokens / stage 3 glass refinement / stage 4-6 polish / utility finishing pass）。
- 现有 token：`--app-bg/--panel-*/--color-*/--radius-*/--shadow-*`（:root 第一段）、`--glass-panel(-strong/-soft)/--glass-border/--glass-highlight/--glass-blur/--shadow-glass(-soft)`（被 stage 3 再次重定义）、`--text-*/--space-*/--control-*/--z-*/--motion-*`（stage 2）、`--text-reading/--text-secondary/--line-subtle/--line-strong/--focus-ring/--control-surface`（stage 4）。
- 毛玻璃：仅 `.mui-sidebar/.mui-topbar/.mui-assistant-panel/.mui-modal`（`@supports` 包裹 + `prefers-reduced-transparency` 实色回退 + 不支持时实色背景），内容卡片为半透明渐变但无 backdrop-filter，符合任务书要求。
- `prefers-reduced-motion` 覆盖完整（全局 0.01ms + 局部 transition:none 多段）。
- **仅暗色主题**（`color-scheme: dark`），仓库无亮色主题实现；按任务书“以项目实际支持为准”，本轮不新增亮色主题。

### 6. 七页面视觉现状矩阵（基线截图 ×2 尺寸共 14 张）

截图：`ux00-baseline\ux00-inventory\<area>-<size>-dark-before.png`。自动化检查（h-overflow / no-active-nav / icon-btn-no-name / no-content-shell）在 7 区域 × 2 尺寸下**全部通过，零发现**。

| 区域 | 现状评价 | 主要问题（按优先级） | 归属卡 |
|---|---|---|---|
| Projects | 信息完整：hero、统计卡、首次制作引导、下一步行动卡、项目卡 | ① hero 视觉偏“营销页”，装饰 orb 占比大；② 1280×800 下小幕 FAB 与引导卡右侧按钮区域接近（未实际遮挡可点区域，但间距紧）；③ 统计卡 note 行文字层级弱 | UX-05 |
| Analysis | 三栏布局清晰，能力开关、执行顺序、隐私状态卡齐备 | ① 右栏“本地对白/处理日志”空态视觉权重过高；② 长提示 textarea 与按钮组间距可再统一；③ “当前不可用能力 (2)” 折叠项视觉偏弱 | UX-06 |
| Composition | 三栏工作区 + 交付审核条 | ① “暂无批次/暂无方案” select 空态与可用态区分弱；② 预览空态大而浅；③ 片段属性卡空态图标层级可优化 | UX-06 |
| Candidates | 播放器 + 片段详情 + 证据/风险展示完整 | ① 详情卡字段标签与值对比度偏弱（来源/AI 识别行）；② 快捷键提示条与时间码行拥挤；③ 风险提示卡与普通提示样式区分不够强 | UX-06 |
| Tasks | 筛选 tab + 空态 + 详情双栏 | ① 空态下方大面积空白（视觉重心失衡）；② 筛选 tab 与页头主操作层级接近 | UX-06 |
| Settings | 分组 tab + 表单分区 + 更新/存储/工具 | ① 段落说明与字段间距不均；② GitHub Token 未配置警示偏弱（黄字小号）；③ 数据库路径长文本无复制辅助（S3，记录不处理） | UX-07 |
| Help Center | 搜索 + 分类卡 + 快速入门列表 | ① 分类卡 hover/可点性暗示弱；② 文章计数徽标视觉噪点；③ 搜索框与分类 tab 层级可再分 | UX-07 |
| AppShell（全局） | 侧栏/顶栏/状态栏/助手面板齐备，玻璃已有限使用 | ① 顶栏阶段 chips 与任务 chip 在 1280×800 拥挤；② 侧栏底部助手气泡+脚注+导航在 800 高度下挤压；③ 页面标题区（PageHeader）与页内卡头样式在各页一致性可再收敛 | UX-02 |

可访问性快查（每区域）：skip-link 存在、`.mui-nav-item.is-active` 状态清楚、图标按钮均有 aria-label/title、`.mui-content` 外壳存在、focus-visible 全局环已定义。

### 7. 本轮计划修改文件大致范围

- UX-01：`src/renderer/src/styles/theme.css`（受控局部修改 + token 文档）
- UX-02：`AppShell.tsx` + theme.css 导航/顶栏区
- UX-03：`components/ui.tsx` + theme.css 组件区
- UX-04：`components/ui.tsx`（Dialog focusin 回收修复）+ 新增单测
- UX-05–07：各页面 tsx 局部
- UX-08：theme.css 媒体查询区
- UX-09：回归 + 截图证据
- 均不触碰：IPC/Preload/DB schema/Provider/E2E 契约文本与 testid

### 8. UX-00 退出门槛核对

- [x] 仓库状态与远端关系明确（ff 同步到 7e7ab93，推送核验 ba2c181）
- [x] 用户文件保护清单完整（88 条全部记录，未覆盖未混入）
- [x] C 系列完成状态确认，仅记录为历史基线
- [x] E2E 产物隔离得到验证（82/82 通过 + docs 零新增污染）
- [x] 基线测试已执行并分类（typecheck/Vitest/build/E2E 全绿）
- [x] 七个页面均有当前代码入口和现状记录
- [x] 没有未解释的工作区副作用

**结论：工作区安全，具备进入 UX-01 的条件。**

---

## UX-01｜设计 Token 与主题基线

（待执行后记录）
