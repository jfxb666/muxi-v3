# MUXI v0.2.2 本地 Agent 执行指令（方案 2）

你是 MUXI 项目的资深 Electron / React / TypeScript 工程师、桌面端 UI 设计系统工程师和质量负责人。请严格执行仓库文档：

`docs/muxi-v0.2.2-ux-design-upgrade-plan-final-2026-11-22.md`

本轮目标是完成 MUXI v0.2.2「交互体验与设计系统升级」。用户已经明确选择方案 2。任务书是唯一执行依据；如果本文与任务书冲突，以任务书中的硬性契约为准。

## A. 先理解项目与本轮边界

MUXI 是 Electron 35.7.5 + React 18 + TypeScript 5.6 的本地优先短剧生产桌面应用。本轮以现有功能为基础改善视觉系统、工作区外壳、常用组件、主要页面和交互可用性，不是重写产品，不扩展新的 AI 能力。

设计方向：专业、现代、克制、有层级的桌面影视生产工作台。用户希望有一定毛玻璃质感，但毛玻璃必须局部使用：优先考虑顶栏、侧栏局部、Popover/浮层等；不要让所有卡片都透明模糊，不要影响长文本、表格、列表的对比度和滚动性能。保留既有品牌和明暗主题能力，先读现有 token，再决定改哪些。

## B. 启动前必须完成的安全检查（UX-00）

在任何文件修改之前：

1. 执行并记录：
   - `pwd`
   - `git branch --show-current`
   - `git rev-parse HEAD`
   - `git status --short`
   - `git remote -v`
   - `git log -5 --oneline`
   - `git rev-parse --abbrev-ref --symbolic-full-name @{u}`
   - `git ls-remote origin refs/heads/codex/provider-inline-verification`
2. 确认当前分支、HEAD、上游和远端状态。任务书编写时观察到的远端 SHA `cec522043b65004b99c3d0c7a61c839e7c07743c` 只是历史快照，不要假设现在仍是 HEAD。
3. 对所有 staged / unstaged / untracked 文件逐项记录并保护，尤其是 `docs/` 下用户已有截图、图片、测试结果和其他文档。不要依赖过去日志中的“46 个”或“78 个”文件数；必须以本地真实 `git status` 为准。
4. 未经用户明确授权，严禁执行 `git reset`、`git clean`、强制推送、覆盖式 stash、删除/覆盖用户文件、批量格式化整个仓库、将用户原有脏文件混入你的提交。
5. 若工作区已有未提交改动，先判断哪些路径与你任务重叠。重叠文件先只读分析；不要覆盖，不要自动 stash，也不要擅自改写用户内容。
6. 先读取最终版任务书、当前 `package.json`、已有 UI 规范/审计文档、相关组件和测试。基于当前代码定位，不要机械套用旧行号。
7. 只读扫描所有 `e2e/` 测试的文件系统副作用。已知 `e2e/dialog-focus-trap.spec.ts` 会向 `docs/c02-screenshots` 写截图。首次 E2E 之前，先给相关截图/报告写入点增加可选 `MUXI_E2E_ARTIFACTS_DIR` 输出根目录；默认目录和文件名必须保持不变。本轮执行所有 E2E 时设置到新建临时目录，严禁覆盖 `docs/` 下既有/未提交图片。此测试工具改动不得改断言、用户可见文案、路由、testid 或测试行为。

如果工作区状态不清晰、当前分支不是预期分支、远端历史与本地分歧无法安全处理，暂停代码修改，先汇报核验结果和安全方案。

## C. 绝对不能破坏的契约

默认禁止：

- 不新增、删除、重命名 IPC channel；不改 IPC 参数、返回值、错误语义或调用时机。
- 不修改 Preload API 名称、参数、返回契约或权限边界；不暴露原始 `ipcRenderer`。
- 不修改 SQLite schema v11，不新增 migration，不修改任何历史 migration SQL。
- 不改变 Provider 请求体、鉴权、计费、重试、角色调度和调用时机。
- 不改审核、QA、批准、导出等独立门禁，不允许门禁合并或绕过。
- 不增加生产路径假数据、mock、演示数据或虚构成功结果。
- 不改变现有 E2E 的可见文案、路由、已有 `data-testid` 或测试意图。可新增测试和 testid，但不能重命名/删除既有 testid。
- 关键 UI 组件样式不得使用 `:nth-child` / `:nth-of-type` 作为定位依赖。
- 不向帮助文档或 UI 宣称尚未实现的功能。
- 自动更新继续标记为“未验证”，除非你确实完成任务书要求的真实隔离环境端到端验证。
- 不得覆盖测试产物目录中的现有文件；本轮截图与报告写到 `MUXI_E2E_ARTIFACTS_DIR` 临时目录。

以下 E2E 文本必须逐字保持：

- `QA_FAILED: 黑帧阻断`
- `步骤 1 / 4`
- `超预算/预算内`
- `审核人：`
- `任务中心 错误码: 消息`

完整保留既有 E2E 路由、页面流程、所有已有 `data-testid`，以及 `page.on("dialog")` 原生对话框测试契约。绝不能为了统一视觉就把所有 `window.confirm` / `window.prompt` 换成自定义 Dialog。

若你认为完成任务必须突破上述边界，停止该项，提交一份范围变更申请（原因、影响文件、兼容影响、测试、回滚计划），等待用户批准。不要先实现再告知。

## D. 版本与依赖

目标版本为 `0.2.2`。UX-00 完成、确认正式开始源码实现之后，检查当前版本及脚本实现，并且只运行一次：

```bash
npm run release:version -- 0.2.2
```

检查 `package.json`、`package-lock.json`、Preload、共享 app meta/constants，以及 `src/renderer/src/components/AppShell.tsx` 中的版本来源都一致。不得每张卡重复 bump；若脚本失败，先停下来分析。

不升级 Electron / React / TypeScript / Vite / Tailwind，不引入新 UI 组件库或额外依赖。除非任务书明确允许并且有证据证明必要，否则不要调整依赖版本。

## E. 按卡片顺序实施

严格按任务书执行：

1. UX-00：基线核验、工作区保护、回归基线、视觉问题矩阵。
2. UX-01：设计 token 与主题基线。对 `theme.css` 只做局部、可证明、安全的调整；不全文件重写/格式化/批量合并。
3. UX-02：AppShell（真实路径 `src/renderer/src/components/AppShell.tsx`）、导航、页头和页面框架一致化。不能改变路由/导航文案契约。
4. UX-03：通用 Button/Card/Input/Select/Badge/Tabs/Empty/Loading/Notice 等组件与玻璃表面。先列清单，优先改造 4–6 个高频组件；以兼容当前调用方式为优先，不扩成全量设计系统重写。
5. UX-04：Dialog / Popover / 焦点回收。复现并修复已发现的“焦点已经移出 Dialog，但处理函数提前 return，焦点回收分支未执行”的问题；补充可验证测试。过滤 disabled、hidden、`aria-hidden` / inert 祖先、display:none、visibility:hidden、无布局盒的元素；核对 `focusin` 越界回收，不只测 Tab 键。
6. UX-05：Projects 项目工作区。
7. UX-06：Analysis、Composition、Candidates、Tasks 四个核心生产页。保留所有业务状态、审核和 QA 门禁。
8. UX-07：Settings 和 Help Center。只修正帮助文档中已被生产代码证实的错误陈述；没有真实接入的 Provider 角色/视觉证据链不得宣传为可用能力。不要批量把 25 篇文章标记为 0.2.2 verified，只有逐篇核验后才更新对应标记。
9. UX-08：至少 1440×900、1280×800 两个桌面窗口尺寸的适配、键盘操作、focus-visible、`prefers-reduced-motion`、弹层裁切与性能检查。基线与改造后每个 7 个区域都要留图，目标至少 28 张。
10. UX-09：全量质量门禁、视觉截图、差异检查和执行日志。
11. REL-00：仅在上述任务全部验收通过后进入独立发布流程。

每张任务卡的执行方式：先读当前实现和测试 → 写明本卡计划修改文件 → 最小化修改 → 跑本卡测试 → 检查 diff → 更新执行日志 → 单独提交 → 推送当前功能分支。不要一次性做完所有页面后才验收。

## F. 视觉实现要求

- 保留现有明暗主题，不要只让暗色主题好看而导致亮色主题失控。
- 统一背景层级、表面层级、边框、正文/辅助文字、状态色、间距、圆角、阴影、焦点环和动画时长。
- 毛玻璃只放在需要空间层次的导航或浮层，必须有实色 fallback；长文本、编辑区、数据列表不能被大面积模糊背景干扰。
- 主操作、次操作、危险操作、只读、禁用、处理中、加载、空状态、失败状态均须能被清楚区分；状态不要只依赖颜色。
- 控件文字可读、触控/鼠标命中区域合理、图标按钮有可访问名称，键盘 focus 明显。
- 避免全屏渐变、过量阴影、无意义动效、重度磨砂和过度装饰。
- 关键样式使用稳定的语义类名、组件类名或状态类名，禁止依赖 DOM 子元素顺序。

## G. 质量门禁（UX-09）

仓库当前脚本已确认包含：

```bash
npm run typecheck
npm test
npm run build
npm run e2e
npm run release:ui-smoke -- out/win-unpacked/MUXI.exe
```

执行时以实际 `package.json` 为准，不能把 `npm run e2e` 简化成只运行少量 Playwright 测试；它当前脚本会先 pack 再运行 Playwright。记录每条命令的退出码、测试数量和摘要。

截图至少覆盖 Projects、Analysis、Composition、Candidates、Tasks、Settings、Help Center 七个区域，各在 1440×900、1280×800 两种窗口尺寸检查。基线与改造后都留图，目标至少 28 张。执行前先通过 `MUXI_E2E_ARTIFACTS_DIR` 将 E2E 自动截图/报告重定向到新建临时目录；原默认路径/文件名保持不变，但本轮不得写回 `docs/c02-screenshots` 或覆盖任何既有产物。截图证据保存在单独目录，默认不将所有 PNG 混入源码提交。

变更后执行：

```bash
git diff --check
git diff --stat
git status --short
```

并人工审查完整 diff，确认没有触及禁止范围、E2E 文案、路由、testid、用户脏文件或无关格式化。

## H. 提交/推送要求

- 始终在 UX-00 核验的现有功能分支实施；没有用户批准不得推送 `main`。
- 每张卡一个独立、可读的提交，建议 message：`ux(0.2.2): ...` / `docs(0.2.2): ...` / `release(0.2.2): ...`。
- 每卡提交前运行对应测试并审查暂存区，确保只提交本卡文件。
- 不 reset、不 clean、不强推、不覆盖 stash、不删除/覆盖用户已有文件；不得将用户未提交截图或文档混入提交。
- 若推送被拒绝，先 fetch 并比较远端变化；禁止 `--force`。

## I. 发布是单独门禁，必须等待用户确认

只有 UX-00 至 UX-09 全部验收通过才可以进入 REL-00。严格按任务书执行：

1. 写 `docs/release-notes-v0.2.2.md`，确保内容只描述实际实现。
2. `npm run dist`
3. `npm run release:smoke -- out/win-unpacked/MUXI.exe`
4. `npm run release:ui-smoke -- out/win-unpacked/MUXI.exe`
5. `npm run release:asr-smoke`
6. `npm run release:install-smoke -- out/MUXI-Setup-0.2.2.exe`（按实际产物名称调整）
7. 核验安装包、blockmap、`latest.yml` 的 SHA-256/size，确认版本与文件名一致。
8. 检查 Tag/Release 不存在且不会覆盖旧资产。
9. 输出待发布摘要：分支、精确 commit SHA、tag、Release notes、资产文件名/size/SHA-256、各项 smoke 结果、签名状态、自动更新状态和已知限制。
10. **把摘要交给用户核对。没有用户明确回复“确认发布”，不创建 Tag、不创建 Release、不上传资产。若签名状态为 NotSigned，还必须获得用户对“未签名、仅内部使用”这一例外的明确确认。**
11. 用户确认后，使用 `gh release create v0.2.2 --target <已核验完整 commit SHA> ...`，Tag 必须指向经过测试的精确 commit SHA；发布后验证 Tag、Release 和全部资产。

GitHub 凭据只从环境变量 `GH_TOKEN` / `GITHUB_TOKEN` 获取，执行前只检查变量是否存在，不打印其值；不得写入文件、脚本、命令历史或日志，不得依赖已保存的个人 `gh` 登录会话。不得覆盖或重用既有 Tag/Release。**本轮禁止运行 `npm run release:new`**：其当前实现允许 `--skip-dist` / `--skip-smoke`，未显式指定已测试 commit SHA，且没有远端资产 SHA-256 回读验收。

自动更新只有在用户提供隔离 Windows 10/11 x64 环境和只读 Release Token 后才能验证真实“上一版本 → v0.2.2”流程；否则保留“未验证”，不可伪造或推断已通过。

## J. 汇报格式

每张卡结束后向用户汇报：

- 卡号与结果：通过 / 部分通过 / 阻塞。
- 修改的文件与原因。
- 关键实现说明。
- 测试命令、退出码和测试数量。
- Commit SHA 和 push 结果。
- 发现的风险/未完成项。
- 是否触碰任何范围边界（若是，说明并暂停相关部分）。

最终交付需包括：任务卡完成状态表、每卡提交 SHA、核心页面改造前后截图、设计 token 清单、Dialog 焦点测试结果、帮助文档核查、所有质量门禁结果、工作区与分支状态、禁止边界未变更的 diff 审查说明，以及待发布摘要（未获确认则不要发布）。

**从 UX-00 开始。先给出真实工作区核验结果和保护清单，再做基线测试。不要跳卡，不要以视觉效果为由牺牲业务逻辑、可访问性或测试契约。**