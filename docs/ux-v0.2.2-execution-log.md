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

> 勘误（2026-11-27）：本行"仓库无亮色主题实现"已过期——`src/renderer/src/styles/theme.css:5272`/`:5321` 与 `src/renderer/src/components/AppShell.tsx:436` 现有亮色主题与外观切换入口，原文保留不改。详见 `docs/acceptance/EVIDENCE_ERRATA.md` 第 2 节。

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

---

## UX-01｜设计 Token 与主题基线 — PASS

- commit：`02a291b`
- 新增 11 个 `--notice-*` token（值逐字取自 ui.tsx 原内联字面量）+ ui.tsx 三个提示组件接入；删除 6 个全仓 0 引用死 token（--glass-panel/-strong/-soft ×2 块、--color-success/warning/error-bg）
- 交付 `docs/ux-v0.2.2-design-tokens.md`：token 体系、毛玻璃位置/回退、复用规则
- 验证：typecheck 0 / Vitest 265 / build 0 / 7 区域 before-after 截图零可见差异

## UX-02｜AppShell、导航与页面框架 — PASS

- commit：`6bac328`
- `.mui-topbar-stages` 补语义 CSS（nowrap + 受限收缩），1280×800 顶栏单行不挤压
- NavItem 补 `aria-disabled`（纯语义）；路由/导航文案/版本语义未动
- 验证：appshell-running-tasks 7/7、narrow-float-overlap 3/3、p0b-visual 12 工作区 × 5 尺寸 P0/P1 零问题

## UX-03｜通用组件、玻璃表面与操作反馈 — PASS

- commit：`1e9ddff`
- 5 处内联 warning 提示块（ui.tsx PageHeader notes / Projects notice / Candidates 风险卡 / HelpCenter notes / Export blockedReason）收敛到 `--notice-*` token；Export 的一次性边框/文字变体统一为共享值
- 4 处步骤号圆点收敛到新 `--step-dot-bg/--step-dot-border` token
- 新增 `tests/shared-visual-tokens.test.ts` 守卫（防内联字面量回潮）
- 决策：页面直写 `mui-btn` 的按钮不改造成 Button 组件（props/事件差异风险 > 收益，账本记录）
- 验证：Vitest 269/269、p0b-visual、help/error/budget/candidates e2e 通过

## UX-04｜Dialog、Popover 与键盘焦点 — PASS

- commit：`1e50ac7`
- 复现优先：新增回归测试「程序化 focus 到弹窗外 + Tab」——修复前失败（焦点逃逸），证实任务书指出的 `!panel.contains(event.target) return` 提前返回缺口
- 修复：Tab 归属判定改用 `document.activeElement`，焦点不在面板内时统一拉回面板（含圈闭循环）
- 新增第二个测试：确认弹窗焦点集合整圈 Tab 不出弹窗
- 原生 `window.confirm/prompt` 流程与 `page.on("dialog")` 契约全部保留（backup.spec 验证）
- 验证：dialog-focus-trap 8/8、danger-confirm 5/5、native-confirm-migration、a11y-semantics 全通过

## UX-05｜Projects 项目工作区 — PASS

- commit：`e0a8455`
- 创建项目弹窗从手写 scrim/modal（无焦点圈闭）迁移到共享 Dialog（获得圈闭+ESC+焦点恢复）；全部 testid 与文案逐字保留
- 项目卡补 `role="button"` + `tabIndex={0}` + Enter/Space 打开（键盘可达）
- 删除按钮补 `aria-label="删除项目"`
- 不新增任何虚构数据（封面/统计/最近活动均来自真实 DB 字段）
- 验证：p0-business 4/4、danger-confirm 5/5、project-rename 5/5、relink/first-run/onboarding×2/p0b-visual 全通过

## UX-06｜Analysis、Composition、Candidates、Tasks — PASS

- commit：`0009b4e`
- Analysis：素材选择器补 role=checkbox + aria-checked + 逐素材可访问名称
- Candidates：行内保留/驳回 icon 按钮补 aria-label
- Composition/Tasks 经逐项审计现状达标（空态文案、门禁文案、`错误码: 消息` 格式、审核人/理由/失效展示、QA 检查卡），零修改避免无收益改动
- 未触碰轮询（2.5s 列表/详情 + 12s 顶栏）、请求序号、门禁逻辑
- 验证：candidates/task-center×2/p0b-visual/a11y/budget/error-help e2e 通过

## UX-07｜Settings 与 Help Center — PASS

- commit：`32991da`
- 事实核查（对照 register-ipc.ts 生产链路）：variant_planning/quality_review 仅可绑定保存、无生产消费 → 帮助文章明确写为「预留角色」；Settings 角色卡加「预留」徽标
- visual_supported 在帮助文章标注为兼容字段（无 OCR/视觉生产链路）
- verifiedAgainstVersion 保持 0.2.0（仅本轮实际核验的两篇文章涉及修改，未批量改 0.2.2）
- Settings 2 处 window.confirm（备份恢复/安装更新）与 Composition 1 处 window.prompt 保留原样（UX-04 判断：backup.spec 有 page.on("dialog") 契约）
- 验证：help-center/help-v02-content/update-settings/backup/p0b-visual e2e 通过

## UX-08｜桌面窗口适配、可访问性与低风险性能 — PASS

- commit：`9b8b4f7`
- 新增 `e2e/ux08-a11y.spec.ts` 走查：7 区域 × 20 步键盘 Tab 零逃逸；图标按钮 100% 有可访问名称
- 最小支持窗口 1120×720（main/index.ts 实测值）：7 区域零水平溢出 + 7 张截图
- prefers-reduced-motion 生效验证（skeleton 动画时长 →1e-05s）
- 本卡零产品源码改动（a11y 基础已在此前各卡补齐）；无新依赖

## UX-09｜全量回归与证据整理 — PASS

- 版本升级：`90a7f4d`（`npm run release:version -- 0.2.2` 单次运行；package.json/package-lock/preload/shared×2/AppShell 五处一致）
- 全量测试（v0.2.2 代码上）：
  - `npm run typecheck` → 退出码 0
  - `npm test` → 45 文件 / 269 测试全通过
  - `npm run build` → 退出码 0
  - `npm run e2e`（pack + Playwright，MUXI_E2E_ARTIFACTS_DIR=ux09-final）→ **88/88 通过（3.6m）**
  - `npm run release:ui-smoke -- out/win-unpacked/MUXI.exe` → ok:true，pageErrors: []
- 截图证据：`ux09-final/ux00-inventory/` 28 张（7 页 × 1440×900/1280×800 × before/after）+ `ux08-a11y/` 7 张 1120×720
- 前后对照结论：布局无跳动、对比度不变、状态色语义一致、长文本/空态/错误态可读、弹层无裁切
- 契约审计：`git diff 7e7ab93..HEAD -- src/main src/preload src/shared` 仅版本号 3 行；IPC channel/Preload API/DB schema v11/Provider 请求/门禁/轮询零改动
- E2E 契约核验：`QA_FAILED: 黑帧阻断`（task-service 种子+report-service 渲染）、`步骤 1 / 4`（onboarding）、`超预算/预算内`（BatchesPage）、`审核人：`（TasksPage）、`任务中心 错误码: 消息`（error_code: error_message 格式）逐字保留
- 工作区：88 个历史脏截图保持原样未混入任何提交；docs/c02-screenshots 文件名未变化

## 已知限制与遗留风险

1. 亮色主题不存在（应用仅暗色，`color-scheme: dark`），按任务书"以项目实际支持为准"未新增
2. theme.css 仍为多阶段叠加结构（B-09 审计：0 组等价重复、合并延期建议维持）
3. 自动更新真实上一版本→v0.2.2 端到端验证仍未执行（继续标记"未验证"）
4. 直写 `mui-btn` 按钮与共享 Button 组件并存（收敛属后续重构卡范围）
5. `steps/tmp` 辅助脚本已随用随删；`e2e/ux00-inventory.spec.ts` 文件名含 ux00 但在 UX-09 复用于采集 after 截图（命名保留以保持基线可比性）

## REL-00｜发布 — 已发布（用户于本轮明确回复“帮我打包上传”授权）

- 发布 commit：`e137f30`（Tag v0.2.2 annotated，解引用核验一致）
- Tag：本地创建并推送，远端 `refs/tags/v0.2.2` = `b83f96c`（tag object → e137f30）
- Release：GitHub Release id 454580791，target_commitish = e137f30
- 资产：MUXI-Setup-0.2.2.exe / .blockmap / latest.yml 全部 state=uploaded
- 回读校验：三个资产从远端 API 下载，size 与 SHA-256 全部一致（REMOTE_VERIFY_PASS）
- 签名状态：NotSigned（已在 release notes 与摘要中披露）
- 自动更新：仍标记“未验证”（无上一版本端到端证据）
