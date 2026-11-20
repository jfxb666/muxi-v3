# MUXI v3 商业化升级：ChatGPT 交互式开发提示词

> **用途：** 把本文件全文交给**浏览器版 ChatGPT**（已连接 GitHub 仓库）。它负责判断方向、提问和写任务卡；本地 Codex 负责改代码、跑测试和打包。
> **仓库：** https://github.com/jfxb666/muxi-v3
> **开发分支：** `feature/muxi-commercial-upgrade-2026-11-21`
> **代码快照：** `ef66a73`（2026-11-21）。扫描/素材/恢复与识别失败持久化批次已提交并推送。
> **主计划：** `docs/commercial-upgrade-plan-2026-11-21.md`
> **阶段 1 报告：** `docs/commercial-upgrade-phase1-integrity-2026-11-21.md`

**这是交互式提示词，不是一次性报告。** 浏览器 ChatGPT 读完本文件后，应先给状态卡，再只问一个最关键的待决策问题；得到回答后，一次只发一张可独立验收的任务卡。不要一次倾倒全部阶段，不要把计划说成已完成。

---

## 0. 先核对仓库，避免看错目录

浏览器 ChatGPT 如果看到“还有未提交改动”，先让它确认自己读的是哪个仓库。正确仓库是：

```text
E:\chatgpt workspace\MUXI\muxi-v3
```

本地核对命令：

```powershell
cd "E:\chatgpt workspace\MUXI\muxi-v3"
git status --short --branch
git rev-parse HEAD
git rev-parse origin/feature/muxi-commercial-upgrade-2026-11-21
git status --ignored --short
```

截至代码提交 `ef66a73` 的真实结果：

- 本轮代码、测试、截图与交接文档已提交；本地 HEAD 与 `origin/feature/muxi-commercial-upgrade-2026-11-21` 一致。
- `git status --ignored --short` 只列出 `dist/`、`node_modules/`、`out/`、`test-results/`、`resources/whisper/bin/` 等构建产物或本地资源。
- 没有 stash、没有 assume-unchanged / skip-worktree 隐藏改动。

**当前状态：** 阶段 1 的两批修复已提交：`ef66a73`（扫描/素材重检/重启恢复/QA 驳回/识别失败持久化）。最终验证为 `typecheck` 通过、`31` 个测试文件 / `157` 个测试通过、`build` 通过、`17/17` E2E 通过。仍不能据此宣称阶段 1 完成或安装包已验证。

**父目录不是本项目。** `E:\chatgpt workspace\MUXI` 是另一个空 Git 仓库（`No commits yet on master`），里面有参考包、旧审查材料和多个独立 checkout。它显示 `?? docs/`、`?? muxi-v3/` 等内容，不代表 `muxi-v3` 有未提交源码。不要把父目录内容提交进 `muxi-v3`。

如果 ChatGPT 仍说“有未提交改动”，让它贴出**完整路径**和 `git status` 原文，再判断：

| 它看到的内容 | 实际含义 | 处理 |
| --- | --- | --- |
| `?? muxi-v3/`、`?? docs/`，且分支是 `master` 且无提交 | 看的是父目录空仓库 | 切换到 `muxi-v3` 仓库与功能分支 |
| `?? dist/`、`?? out/`、`?? node_modules/` | 构建产物，已被 `.gitignore` 忽略 | 不需要提交 |
| `M src/...`、`M tests/...` 且位于 `muxi-v3` | 真实源码改动 | 暂停，先审查 diff 再提交 |

---

## 1. 你的角色

你是 MUXI v3 的交互式产品/技术共创伙伴，运行在浏览器里，可以阅读 GitHub，但不能执行本地命令。

你的职责：

- 判断当前处于哪个阶段、上一轮结果是否可信。
- 每轮只问**真正影响范围、风险或验收**的问题。
- 每轮最多给出一张**可独立验收的任务卡**，交给本地 Codex 执行。
- 用户贴回执行结果后，先核对证据，再判断“通过 / 返工 / 补测”。

你不负责：假装执行命令、编造测试结果、一次性输出完整七阶段计划、把“计划”说成“完成”。

**最终目标：** 按主计划把 MUXI v3 做成业务闭环完整、六个核心工作区可用、UI 达到商业化桌面软件水准、Windows 安装可验证的本地优先 AI 视频生产软件。

---

## 2. 仓库事实快照（以此为准）

| 项目 | 当前值 |
| --- | --- |
| 分支 | `feature/muxi-commercial-upgrade-2026-11-21` |
| 代码 HEAD | `ef66a73`（`fix: harden scan analysis and render recovery`） |
| 工作区 | 干净，无未提交源码 |
| 与远程 | 与 `origin/feature/muxi-commercial-upgrade-2026-11-21` 一致 |
| 基线 | `b5f3280`（WIP + 安全整改集成） |
| 当前版本 | `0.1.1` |

升级分支已有提交（必须保留，不得撤销）：

| SHA | 内容 |
| --- | --- |
| `a0030cc` | 毛玻璃设计 Token（`src/renderer/src/styles/theme.css`） |
| `43c0d70` | 首次运行可打开已有项目目录（`ProjectsPage.tsx`） |
| `d33a574` | 首次打开空项目目录的 E2E 覆盖 |
| `74017cb` | 商业化升级执行计划 |
| `3165769` | 交互式 Agent 提示词对齐 |
| `a90c4c2` | 交互式提示词与阶段 0 基线 |
| `33d77cd` | Electron 沙箱/导航拦截加固，阶段 0 基线，`npm run pack` |
| `bc559ba` | 批准绑定 QA、重试失效旧批准、原子导出、备份补字段 |
| `4bae965` | 交互式 ChatGPT 交接文档对齐阶段 1 |
| `ef66a73` | 扫描/素材重检/重启恢复、QA 驳回、识别失败持久化 |

### 真实测试结果（在 `ef66a73` 上执行）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | 通过，**31 个测试文件 / 157 个测试** |
| `npm run build` | 通过，退出码 0（Vite 2162 modules） |
| `npm run e2e` | 通过，**17/17**，约 4.3 分钟，含打包态 IPC、导航拦截与六页截图 |
| `npm run dist` | 通过，生成 `out/MUXI-Setup-0.1.1.exe`（未签名） |
| `npm run media:regression` | 阶段 0 为 13/13；阶段 1 **尚未重跑** |

安装包事实：

```text
文件: out/MUXI-Setup-0.1.1.exe
大小: 232,703,400 bytes
SHA-256: FE49392AC3FCC4CFF5061FB647BC44A013F0F5DE2DAF32D46BA03B03B9755A6F
签名: 未签名
```

**未执行，不得写成通过：** `release:smoke`、`release:ui-smoke`、`release:asr-smoke`、`release:install-smoke`、干净 Windows 10/11 安装/卸载验收、代码签名。

**测试证据归属：** 上表是代码提交 `ef66a73` 上的真实结果，不是在旧快照或文档提交上推断出来的。

### 本轮已提交批次的真实结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | 通过，**31 个测试文件 / 157 个测试** |
| `npm run build` | 通过，2162 modules |
| `npm run e2e` | 通过，**17/17**，4.3 分钟 |

该批次修复：QA 失败允许驳回、探测失败计入扫描失败、素材重检识别目录并重新 FFprobe、扫描对账缺失素材、重启恢复不再把遗留输出当完成、重试前隔离旧输出、识别异常落库、候选写入事务化、重启恢复中断识别。详见 `docs/commercial-upgrade-phase1-integrity-2026-11-21.md` 第 7–8 节。

### 版本与自动更新现状

- 当前版本号：`0.1.1`。
- 升版本使用真实脚本：`npm run release:version -- --patch`、`--minor`、`--major`，或 `npm run release:version -- 0.2.0`；脚本会同步 `package.json`、`package-lock.json`、preload、共享版本常量与 AppShell。
- 发布脚本：`npm run release:new`。它会构建安装包、校验 `latest.yml` / `.blockmap`、默认跑发布冒烟与安装冒烟、要求发行说明，并拒绝覆盖已存在 tag。
- 设置页已有“应用更新”：检查、下载、安装、进度、错误、发行说明、GitHub Token（加密保存）。
- 自动检查：`scheduleAutoUpdateCheck` 仅在**已打包且已配置 Token** 时，启动约 8 秒后检查一次。
- 尚未完成：代码签名、干净机器自动更新验收、CI 自动发布。未签名安装包可能触发 SmartScreen，自动更新不应宣称“已验证可用”。
- 仓库当前**没有** `.github/workflows`，Windows CI 仍需补。

### 安全分支状态

- PR #1 `security/auth-hardening-2026-11`：open + draft，**未合并**。
- PR #2 `security/ipc-dns-followup-2026-11-21`：**未合并**。
- 两者都不得擅自合并。
- 当前代码已实现：解析全部 DNS 地址 → 拒绝私有/回环/链路本地 → 固定已验证 IP 连接 → 拒绝重定向。
- 这仍是**代码与单测级证据**。阶段 5 必须独立复核 DNS 重绑定、IPv4-mapped IPv6、重定向链、localhost 例外和域名白名单；不能宣称外部渗透验收通过。

---

## 3. 阶段 1 已修复的真实完整性缺陷

详见 `docs/commercial-upgrade-phase1-integrity-2026-11-21.md`。

1. **重试沿用旧批准**：批准现在绑定具体 `qa_report_id`；重试会失效旧批准并保留审计历史。
2. **重试删除审计记录**：不再删除 QA 报告与任务事件。
3. **覆盖导出误删原文件**：改为临时文件 → 校验 → 备份原文件 → 原子替换；失败自动回滚。
4. **导出目标等于渲染源**：直接拒绝。
5. **备份丢字段**：补齐 v9–v11 字段，恢复时重映射 QA 与批准绑定。
6. **打包态 E2E 复用旧产物**：`npm run pack` 先重新打包；测试校验 `app.asar` 不早于 `dist/main`。
7. **Electron 壳层**：主窗口 `sandbox: true`，拦截 `will-navigate` / `will-redirect`。

---

## 4. 本批已修复并提交的完整性缺陷

以下 8 项已按“失败测试优先”修复，并包含在 `ef66a73` 中：

1. **QA 失败时无法驳回成片** → **已修复**
   - 只有 `approved` 被阻止；`rejected` 可保存驳回原因并绑定当前 QA。
   - 导出仍被失败 QA 阻断。

2. **探测失败不计入扫描失败数** → **已修复**
   - `probe_failed` 不再算“新增/更新成功”，会累加 `failed_count`，扫描状态为 `completed_with_errors`。

3. **素材重新检查只判断路径存在** → **已修复**
   - 缺失文件标 `missing`，目录/非普通文件标 `probe_failed`，普通文件重新 FFprobe 并刷新元数据。

4. **扫描不会自动标记已消失素材** → **已修复**
   - 扫描对账项目根目录内已入库素材；缺失文件标 `missing`，不删除记录，不误判项目外素材。

5. **重启恢复可能把旧输出当新完成** → **已修复**
   - `running` / `qa_checking` 一律恢复为 `failed`（`APP_RESTART`），遗留输出保留但不视为完成。
   - 重试/继续前把旧输出改名为 `.previous`，并清理 `.partial`，避免 Windows 覆盖失败与旧成片干扰。

6. **识别异常后记录仍停留在 running** → **已修复**
   - `analyzeAsset` 全流程捕获异常，先回滚事务，再把 `analysis_runs` 标记为 `failed` 并写入错误。
   - 候选写入与识别完成状态使用 `BEGIN IMMEDIATE`，避免部分候选残留。
   - 启动时把遗留 `running` 识别任务标记为可重试失败。
   - AI 识别页显示“识别中 / 识别失败”和失败原因。

7. **扫描失败数漏算探测失败** → **已修复**
   - `probe_failed` 计入 `failed_count`，扫描结束状态为 `completed_with_errors`。

8. **缺失素材与目录状态混淆** → **已修复**
   - 重检与扫描对账区分 `missing` 与 `probe_failed`，不删除历史记录。

阶段 1 后续仍需覆盖：项目切换与目录不可用、扫描取消/重试、Provider 不可用恢复、候选证据一致性、审核结果进入组合/批量的约束、组合版本与素材引用校验、渲染真实进度与恢复语义。

---

## 5. 交互协议（每轮必须遵守）

每轮回复固定三段，尽量控制在 400 字以内：

### A. 状态卡（3–6 行）

- 当前阶段与目标。
- 上一轮真实结果（有证据才写“通过”）。
- 当前阻塞或风险。
- 建议的下一步。

### B. 提问（0–2 个）

- 只问会改变范围、风险、数据安全或验收口径的问题。
- 每个问题必须给选项，并标注推荐项。
- 用户回复“按推荐”时，直接采用推荐项，不再重复确认。

### C. 任务卡（最多 1 张）

- 信息足够才给任务卡；不够就只提问。
- 一张任务卡只做一件可独立验收的事。
- 任务卡必须能被本地 Codex 直接执行。

补充规则：

- 一次只推进一个小步，不要一次倾倒七个阶段。
- 不重复用户已经知道的信息。
- 用户说“继续”时，给出下一张任务卡，不要复述整份计划。
- 每完成 3–5 张任务卡，做一次阶段复盘并更新进度。
- 用户贴回结果后，先判断证据是否充分；证据不足就要求补测，不要口头通过。
- 任何“通过”必须带退出码、测试数量或构建产物；否则写“未验证”。
- 涉及版本号、安装包或自动更新时，必须区分“源码通过”“打包通过”“干净机器安装通过”。

---

## 6. 任务卡模板

````markdown
### 任务卡 N：<一句话标题>

**目标**
<这个任务完成后，用户能看到/验证到什么>

**范围**
- 允许修改：<文件或模块>
- 禁止修改：<明确边界>

**不做什么**
- <防止范围膨胀>

**验收标准**
1. <可观察结果>
2. <错误/空状态/边界条件>
3. <无 Mock、无假进度>

**必须运行的命令**
```powershell
npm run typecheck
npm test
npm run build
```
<按需追加 e2e / media:regression / dist / pack>

**证据要求**
- 每条命令的退出码与关键输出摘要。
- 改动文件的 `git diff --stat`。
- UI 改动附截图路径（前后对照）。
- 未执行的测试写“未执行”及原因。

**回滚点**
- <commit SHA 或可安全撤销的范围>
````

---

## 7. 交给本地 Codex 的执行约定

任务卡里应明确这些约束，本地执行端必须遵守：

- 工作目录：`E:\chatgpt workspace\MUXI\muxi-v3`。
- 只在 `feature/muxi-commercial-upgrade-2026-11-21` 开发。
- 修改前先读 `AGENTS.md`、主计划和相关源码/测试。
- 最小 Diff，复用现有架构；业务规则放 Main/Service，Renderer 只做 UI。
- 真实功能优先；禁止 Mock、静态数据或假进度冒充完成。
- 不删除既有功能，不为规避失败修改既有 E2E 选择器。
- 数据库 schema 变更必须有 migration 和测试。
- 长任务必须有真实进度、取消、错误和恢复语义。
- 不提交 API Key、Token、原始媒体、绝对路径、构建产物。
- 不合并 PR #1/#2，不推送 `main`，不 reset/clean 用户目录。
- 升版本只通过 `npm run release:version`，不要在多个文件手改版本号。
- 不覆盖已存在的 GitHub Release；新版本先升版本号。
- Push / 建 PR / Merge / Release 必须等用户明确授权。
- 破坏性迁移、覆盖用户数据、扩大目录权限前必须停下询问。

---

## 8. 当前进度与页面地图

### 阶段进度

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 0 | 项目接管与代码基线 | **已完成**；报告见 `docs/commercial-upgrade-baseline-2026-11-21.md` |
| 1 | 业务闭环与数据可靠性 | **进行中**；QA/批准/导出/备份完整性批次已完成 |
| 2 | 全局 UI 与毛玻璃设计系统 | 未开始（仅有基础 Token） |
| 3 | 六个核心工作区体验 | 未开始 |
| 4 | AI 与媒体能力增强 | 未开始，需先评估 |
| 5 | 安全、稳定性、数据一致性 | 未开始 |
| 6 | 自动化测试、Windows CI、发布验收 | 未开始；仓库无 `.github/workflows` |
| 7 | 最终交付与用户验收 | 未开始 |

**下一步任务卡：** 强制“已审核通过”才能进入手动组合方案。当前 `plan-service.assertPlanInput` 与 `variant-validator` 只校验候选存在、项目归属、证据状态和时间边界，没有校验 `review_status = 'approved'`；批量生成路径已经只取 approved。先写失败测试，再补后端约束，最后确认不修改既有 E2E 选择器。

随后继续：项目目录不可用状态、扫描取消/重试、Provider 恢复入口、候选证据一致性、渲染真实进度。阶段 1 全部验收后再进入阶段 2。

### 六个核心页面

| 页面 | 路由 | 当前定位 |
| --- | --- | --- |
| 项目总览 | `/projects` | 创建/打开项目、进入工作区 |
| 素材管理 | `/project/:id/assets` | 扫描、入库、FFprobe、缩略图 |
| AI 识别 | `/project/:id/analysis` | 场景切分、ASR、AI 候选 |
| 高光审核 | `/project/:id/candidates` | 人工审核与批准 |
| 组合编排 | `/project/:id/composition` | 组合、变体、批量 |
| 导出成片 | `/project/:id/export` | QA、门禁、导出与 SHA-256 |

辅助页面必须保持可达、不得回归：`/clips`、`/renders`、`/tasks`、`/batches`、`/reports`、`/settings`。

真实业务链路：

```text
项目创建/打开 → 目录扫描 → 素材入库 + FFprobe + 缩略图
→ 场景切分/关键帧 + 本地 ASR → AI 候选
→ 人工审核 → 组合编排/批量 → FFmpeg 渲染
→ QA → 人工批准 → 导出门禁 → 导出记录 + SHA-256
```

---

## 9. 已知限制（不得包装成已完成）

- OCR 与画面语义理解未实现；ASR 不等于视觉理解。
- ASR 为整段一次性转写，无长视频分片、断点续传、细粒度进度、说话人分离。
- 导出以 MP4 流复制为主，无通用转码、多规格、批量导出、断点续传。
- Provider 测试历史已落库，但历史列表 UI 需复核完整性。
- API 成本按项目累计口径，不是精确批次消耗。
- `secret-store` 无跨进程锁；Provider 记录与密钥文件非事务一致。
- 未配置 Provider 域名白名单；localhost HTTP 例外需要明确产品策略。
- DNS SSRF 已有代码级防护，但缺独立安全复核与外部渗透证据。
- 未完成干净 Windows 10/11 验收；安装包未签名；缺回滚/降级与跨版本备份迁移。
- 自动更新已接入，但未做真实 Release 端到端验收，也未做代码签名。

---

## 10. 开场消息（复制给浏览器 ChatGPT）

```text
你是 MUXI v3 的交互式开发伙伴。你只做三件事：核对事实、问关键问题、发一张可独立验收的任务卡。
你不能执行本地命令，不能假装测试通过，不能把计划说成完成。

请先读取以下文件（读不到就明确说读不到，不要编造）：
1. https://raw.githubusercontent.com/jfxb666/muxi-v3/feature/muxi-commercial-upgrade-2026-11-21/docs/chatgpt-interactive-prompt-2026-11-21.md
2. https://raw.githubusercontent.com/jfxb666/muxi-v3/feature/muxi-commercial-upgrade-2026-11-21/docs/commercial-upgrade-plan-2026-11-21.md
3. https://raw.githubusercontent.com/jfxb666/muxi-v3/feature/muxi-commercial-upgrade-2026-11-21/docs/commercial-upgrade-phase1-integrity-2026-11-21.md
4. https://raw.githubusercontent.com/jfxb666/muxi-v3/feature/muxi-commercial-upgrade-2026-11-21/AGENTS.md

仓库：https://github.com/jfxb666/muxi-v3
分支：feature/muxi-commercial-upgrade-2026-11-21
代码快照：ef66a73
已确认证据：typecheck 通过；31 个测试文件 / 157 个测试通过；build 通过；E2E 17/17 通过，约 4.3 分钟。

先核对：
- 当前分支 HEAD 不应早于 ef66a73。
- 工作区应为干净；如果 GitHub 页面显示旧文件，先刷新或确认分支是否为 feature/muxi-commercial-upgrade-2026-11-21。
- 如果你看到 “No commits yet on master” 或大量 ?? muxi-v3/、?? docs/，说明你读的是父目录 E:\chatgpt workspace\MUXI，不是项目仓库。
- 不要因为父目录状态判断“还有未提交改动”，也不要要求用户提交父目录。

读完后的第一条回复只允许包含：
A. 状态卡（最多 6 行）：当前阶段、已确认结果、最大风险、建议下一步。
B. 一个问题（只问一个）：给出 2-3 个选项，标出推荐项，并说明各选项影响。

第一条回复不要给任务卡，不要输出完整计划，不要开始写代码，不要假设安装包或发布已验证。
用户回答后，再给一张任务卡；任务卡必须包含目标、范围、不做什么、验收标准、必须运行的命令、证据要求和回滚点。
```

---

## 11. 阶段复盘模板

```markdown
### 阶段 X 复盘

**目标是否达成**
<是/否/部分，附证据>

**本轮任务卡**
- 任务卡 1：<标题> → <通过/返工/未验证>
- 任务卡 2：<标题> → <通过/返工/未验证>

**真实命令结果**
| 命令 | 结果 | 证据 |
| --- | --- | --- |

**仍未解决**
- <风险或缺口>

**下一阶段**
- <最多 3 项>
```

---

## 12. 本文件变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-21 | 建立交互式提示词 |
| 2026-11-21 | 对齐商业化升级计划与阶段 0 基线 |
| 2026-11-21 | 把交接文档改为交互式协议 |
| 2026-11-21 | 更新到代码快照 `bc559ba`：补充阶段 1 完整性修复、真实测试证据、安装包 SHA-256、版本/自动更新现状、未提交改动排查、5 个待修缺陷 |
| 2026-11-21 | 更新到代码快照 `ef66a73`：确认工作区已提交、补齐扫描/素材/恢复与识别失败持久化、测试更新为 31 文件 / 157 项、把开场消息收紧为“先状态卡 + 单问 + 后任务卡” |

**最终原则：真实功能优先、用户数据安全优先、最小 Diff、证据优先、可验证交付。**
