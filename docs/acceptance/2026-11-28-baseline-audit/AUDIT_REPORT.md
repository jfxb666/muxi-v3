# MUXI 项目现状审计报告（第一轮 / 只读）

- 审计日期：2026-11-28
- 审计范围：`D:\zcode workspace\muxi -v3\muxi-v3`（分支 `fix/muxi-review-remediations-v1`，HEAD `6d8af50`）
- 依据文档：《MUXI 项目管理与开发计划_2026-11-28.md》《MUXI 本地Agent 说明与启动提示词_2026-11-28.md》
- 本轮性质：**只读审计**。未开发新功能、未改 main、未合并 PR、未 force-push、未清理任何用户数据、未提交未推送。
- 状态词表（严格按提示词要求）：`PASS / FAIL / BLOCKED / NOT RUN`

---

## 0. 保护现场声明（先说我动了什么）

**没有做的事**
- 未 `checkout` / `stash` / `reset` / `clean` / `rebase`；未改动任何已跟踪文件。
- 未提交、未推送、未合并、未 tag。
- 未修改 main 分支（本地 main 未被触碰）。
- 用户已有产物目录 `muxi-v3-v064`、`tmp-spike-11x`、`tmp-tl-probe`、`tmp-mtl-e2e`、`tmp-e2e-artifacts`、`out/`、`test-results/` 全部只读访问，未删除未覆盖。
- 用户未提交修改 `docs/jianying-11x-evaluation-2026-11-27.md`（` M`，+9 行「3.6 真机投放」）**原样保留**，未暂存、未回滚。

**新增的未跟踪文件（全部为本轮证据，可安全删除）**
- `docs/acceptance/2026-11-28-baseline-audit/AUDIT_REPORT.md`（本报告）
- `docs/acceptance/2026-11-28-baseline-audit/logs/*`（typecheck / test / build / pack / e2e 原始日志）
- `tmp-audit-2026-11-28/`（同一批日志的工作副本）
- 构建产物 `out-ci/`（打包装出来的 unpacked 目录，未触碰用户已有的 `out/`）
- Playwright 复跑产物 `test-results/packaged-*`（原有 `test-results/` 只被追加，未清理）

**需要向你披露的一次误操作（无数据后果）**
- 我在"清除 `ELECTRON_RUN_AS_NODE` 后复验"这一步执行了 `out-ci/win-unpacked/MUXI.exe --version`。由于 Electron 不识别该参数，这实际上**启动了应用本体**，命令挂住 ~13 分钟直至我杀掉 job。
- 事后核查：`C:\Users\Administrator\AppData\Roaming\MUXI` 下 **最近 45 分钟内无任何文件被修改**（`find -newermt '-45 minutes'` 为空），进程表已无 `MUXI.exe`。**真实用户数据未被写入**。后续复验已改为不探测版本、只用临时 userData 直跑 Playwright。

---

## 1. 结论速览

| 维度 | 判定 | 一句话依据 |
|---|---|---|
| Git 现场完整性 | **PASS** | 仓库在子目录 `muxi-v3`；工作区仅 1 个用户已知修改；无 stash；2 个 worktree 干净 |
| PR #3 / #4 与本地关系 | **BLOCKED** | `git ls-remote` 300s 超时 → 本机到 GitHub 不通，远端 head 无法核对 |
| 当前 HEAD 的 CI 覆盖 | **FAIL** | CI 只在 `push: feat/muxi-product-alignment-v1` / `pr: base feat/agent-workbench-v0.3` 触发，当前分支 5 个提交零覆盖 |
| 单元/类型/构建基线 | **PASS** | typecheck 0 错；vitest 76 文件 476 用例全绿；build 成功；打包 exit 0 |
| 打包后 Electron 冒烟 | **FAIL（1/4）→ 已由 SPEC-01 修复为 4/4 PASS** | `e2e/packaged-ipc.spec.ts:57` 断言 `0/6 已配置`，当前 UI 渲染 `0/3 已配置` |
| 文档事实源 | **FAIL** | 两份 roadmap 共 114 个任务框 **0 勾选**；schema 文档停 v21（实际 v25）；`AGENTS.md` 引用 4 个不存在目录 |
| Agent 工作台（生产/开发双角色） | **PASS（代码+单测+打包级 UI 证据）** | 六角色齐全、命令白名单、补丁人工应用、非沙箱声明到位 |
| 剧情知识图谱（结构 + 人工校正） | **PASS（结构）/ NOT RUN（质量）** | 服务层 10 个能力 + `StoryReviewPage.tsx` 236 行；无真实模型/人工校正验收记录 |
| 批次策划（整组、长时长） | **PASS（功能）/ NOT RUN（质量）** | 规划/校验/复用上限均已落库；无真实素材长时长验收 |
| 视觉证据 | **PASS** | 上限 8 帧 / 单帧 512 KiB / 总 3 MiB，代码与分析授权说明一致 |
| 模板 / 片尾真实落位 | **PASS（写入）/ NOT RUN（真机可见）** | 已作为独立轨写入 spec；真实剪映中是否可见未验 |
| 剪映交付（11.8） | **FAIL（门禁未过）** | 真机草稿已被剪映加密改写；多时间线草稿从未在真实剪映打开过 |

---

## 2. Git 现场与 PR 关系

### 2.1 现场事实

- `D:\zcode workspace\muxi -v3` **不是** git 仓库；真仓库是子目录 `D:\zcode workspace\muxi -v3\muxi-v3`。
- `HEAD = 6d8af50e517ab69deee07aa7b583b80eb84df74c`，分支 `fix/muxi-review-remediations-v1`（**无 upstream**）。
- 本地分支：
  - `codex/provider-inline-verification 9045c54`
  - `feat/agent-workbench-v0.3 261fe9c`（检出在另一 worktree `D:/zcode workspace/muxi-v3-v064`）
  - `feat/muxi-product-alignment-v1 a6da493`（= 你文档里记录的 PR #4 head）
  - `feature/muxi-commercial-upgrade-2026-11-21 386f5de`（唯一有 `origin/` 跟踪的分支）
- worktree：`muxi-v3` → fix 分支；`muxi-v3-v064` → agent-workbench 分支。`git stash list` 空。

### 2.2 与 PR #3 / #4 的关系（关键差异）

你文档记录的基线是「PR #4 head `a6da493`」。**实际本地 HEAD 已领先 5 个提交**：

```
6d8af50 docs: record the errata for the historical acceptance evidence
2019481 chore: clear the P3 leftovers (usage retention, capcut-cli caps, renderer chunks, JianYing 11.x evaluation)
95fdee9 docs: record the verified multi-timeline layout and its remaining desktop gate
2fc9ed4 feat: assemble each batch into one Jianying project with one timeline per variant
12c17b5 fix: close the P0-P2 findings from the v3 handoff review
```

含义：
1. 若以 PR #4 作为"已验收基线"，会**漏掉多时间线装配（2fc9ed4）这一大块新功能**——它是 M4 的核心实现，且只在 CLI 产物层验证过。
2. `feat/agent-workbench-v0.3` 本地是 `261fe9c`，与你文档里 PR #3 head `d5d1edf` **不同**；无法判断是 PR #3 已前进、还是本地分支落后（远端不可达）。
3. 当前分支没有任何 remote 跟踪，这 5 个提交**只存在于这台机器**。

### 2.3 为什么是 BLOCKED（已定位到具体原因，非"网络不好"）

`git ls-remote --heads origin` 运行 300s 被 shell 终止（exit 124）。分两步定位：

1. **代理变量指向一个没在监听的端口**：环境里 `https_proxy=http://127.0.0.1:7890` / `HTTPS_PROXY` 同值，但 `netstat` 显示 7890 无监听 → 所有走代理的 HTTPS 立即失败：
   ```
   fatal: unable to access 'https://github.com/jfxb666/muxi-v3.git/':
   Failed to connect to github.com:443 over proxy 127.0.0.1 after 0 ms: Could not connect to server
   ```
2. **绕过代理能连上 GitHub，但认证被拒**：`env -u https_proxy … git -c http.proxy= ls-remote` 返回
   ```
   remote: Write access to repository not granted.
   fatal: … The requested URL returned error: 403
   ```
   仓库 `origin = https://github.com/jfxb666/muxi-v3.git`，`credential.helper = manager`（Windows 凭据管理器）→ 现存凭据对该仓库无效或已过期。

**所以要用两条动作解锁**：(a) 启动 7890 代理，或在 pull/push 时 `unset https_proxy HTTPS_PROXY`；(b) 刷新 GitHub 凭据（`git credential-manager` 重新登录 / PAT 需含 `repo` 读权限）。在此之前 **PR #3/#4 远端 head 一律记 BLOCKED，不做推测**。

---

## 3. 文档核对：重复与过期

### 3.1 重复（同一事实有多个源，无法判断哪个权威）

| 冲突项 | 证据 | 影响 |
|---|---|---|
| 两份产品路线图并存 | `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md`（519 行，`[ ]`×104，`[x]`×0，自称 v0.2）与 `docs/product/MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md`（608 行，`[ ]`×10，`[x]`×0，自称 Draft v0.2「待 P0-00 校验」） | 计划文档要求前者作产品范围唯一源，但两者的任务并未对齐；后者的存在使"当前范围"二义 |
| 本地 Agent 提示词三份 | `docs/agent/START_LOCAL_AGENT.md`(107) / `docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md`(216) / `HANDOFF-2026-11-24.md`(135) + `docs/LOCAL_AGENT_HANDOFF_v0.4.md`、`docs/LOCAL_AGENT_HANDOFF_v0.6.md` | 五份都在描述"当前该怎么做"，规则互相覆盖 |
| 一次性评审/提示词堆积 | `docs/` 顶层 118 个条目，含 `chatgpt-*-2026-11-21/22`、`codex-local-agent-prompt-v0.2.0/1/2-*`、`release-notes-v0.1.0…v0.2.3` 等纯历史件 | 找不到"现在的真相在哪" |
| 仓库根散落验收日志 | `muxi-v3/` 根目录有几十个 `acceptance-*.log`（`acceptance-final-pack-e2e.log`、`acceptance-business-cluster-5.log` …） | 验收证据未按 `docs/acceptance/<日期>/` 归档，与计划文档要求不符 |

### 3.2 过期（文档断言与代码不符，逐条实测）

| # | 文档断言 | 代码/实测 | 判定 |
|---|---|---|---|
| D1 | `AGENTS.md` 第 9–13 行产品决策优先级指向 `05_产品与技术PRD`、`06_第一性原理评审与产品补全`、`07_全流程补齐与UI线框`、`08_从零开发启动计划` | 这 4 个目录/文件**均不存在**（`ls -d 0[5-8]_*` 全部 No such file） | 过期 |
| D2 | `AGENTS.md` 第 3 行「本交付包本身是产品文档包，不是应用源代码仓库」 | 它就是 74 个 main .ts / 76 个测试文件的真实应用仓库 | 过期 |
| D3 | `AGENTS.md` 第 6 行核心链路「…本地渲染 → QA → 导出」 | 产品边界是"交付剪映原生草稿"，`jianying-adapter` 才是交付出口；MUXI 自身渲染 MP4 不是交付目标 | 过期 |
| D4 | 计划文档 2.3 节 schema 快照「v18…v21」 | `migrations.ts` 已到 **v25**（v22 `agent_developer_audit`/`agent_developer_workspace`、v23 `agent_conversations`/`agent_conversation_messages`、v24 `agent_usage_events`、v25 `batches.max_hook_reuse`/`max_ending_reuse` 默认 3） | 过期 4 个版本 |
| D5 | 计划文档「模板/片尾实际写入剪映草稿叠加轨道仍未完成」 | `jianying-adapter.ts:105-148` 已生成 `MUXI 片尾 · <name>` 独立轨与 `MUXI 模板 · <name>` 末轨（图片轨铺满全片、视频轨循环截断） | 过期（代码已超前） |
| D6 | `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md:48`「开发分支：`feat/agent-workbench-v0.3`」 | 当前工作分支是 `fix/muxi-review-remediations-v1` | 过期 |
| D7 | `docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md:13`「参考 HEAD：`8ef16e34…`」 | 实际 HEAD `6d8af50` | 过期（虽标注"仅供参考"，仍误导） |
| D8 | 计划文档要求存在的 `docs/Spec/`、`docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` | **均不存在** | 缺失 |
| D9 | 两份 roadmap 的任务框 | 114 个 `[ ]`，**0 个 `[x]`**；而 v21–v25 迁移、多时间线装配、重复消息修复都已落地 | 状态台账失效 |

**结论**：文档不是"少"，而是**没有唯一事实源**。当前唯一可信的状态数据只能从代码与测试里读，而这正是计划文档 M0 想解决的问题——M0 至今未执行。

---

## 4. 六大主题的实际完成情况（带代码证据）

### 4.1 Agent 工作台 —— PASS

- 六角色齐全：`agent_production_primary/vision/fast`（`agent-service.ts:172-178`）、`agent_developer_primary/code/fast`（`agent-service.ts:238-244`、`developer-agent.ts:323-334`）。
- 打包级 UI 证据：`packaged-ipc.spec.ts` 通过 3 项（工作台独立入口、renderer 来源校验、拒绝外部导航、加密密钥重启持久化），第 4 项因断言过期失败（见 P0-2），不是功能缺失。
- 权限边界（真实实现，非声明）：
  - 命令白名单 `SAFE_DEVELOPER_SCRIPTS`（`developer-agent.ts:27-31`）：typecheck `^tsc(?:\s+-[a-zA-Z][\w-]*(?:\s+[\w./-]+)*)*$`、test `^(?:vitest run|jest(?: --runInBand)?|node --test)$`、build `^(?:vite build|tsc -p [\w./-]+(?: && tsc -p [\w./-]+)* && vite build)$`。
  - `fs.realpath` 后再做 `isInside(root)`，含 `package.json` 符号链接检查（`developer-agent.ts:414-415`）。
  - 补丁上限：单文件 128 KiB、一次 12 文件、总量 512 KiB、待审 20（`developer-agent.ts:11-16`）。
  - `propose_file_changes` 只暂存，必须人工点应用；`runDeveloperCheck` 带 `expectedPreview` 防"确认后脚本被换"。
  - 取消走 `taskkill /pid <pid> /T /F`（win32）。
- 非沙箱边界已如实写在 UI 与文档：`AgentWorkbenchPage.tsx:635`、`docs/agent/AGENT_WORKBENCH.md:19,33`。
- 重复消息缺陷已修：`chat-history.ts` 的 `dropTrailingDuplicate`，三条调用路径 `agent-service.ts:191`、`agent-service.ts:289`、`developer-agent.ts:339` 全覆盖，`tests/chat-history.test.ts` 覆盖。

### 4.2 剧情知识图谱 —— 结构 PASS / 质量 NOT RUN

- 能力：`story-knowledge-service.ts` 导出 `createStoryEntity`、`createStoryEvent`、`createStoryRelation`、`createStoryEventLink`、`createStoryThread`、`persistModelStoryGraph`、`listStoryKnowledge`、`linkCandidateToStoryEvent`、`listCandidateStoryLinks`、`updateStoryReviewStatus`。
- 人工校正入口存在：`src/renderer/src/pages/StoryReviewPage.tsx`（236 行）+ IPC `register-ipc.ts:1042`。
- Schema：v18 剧情知识、v19 候选↔事件关联（与文档一致）。
- **未验证**：真实模型产出的剧情图质量、人工校正闭环的实际体验、跨项目检索在真实项目上的召回。本轮**没有**做任何付费模型调用（提示词禁止），故一律记 NOT RUN，不记 PASS。

### 4.3 批次策划 —— 功能 PASS / 质量 NOT RUN

- `plan-service`、`batch-service`、`variant-validator`、`variant-similarity`、`story-batch-planner` 齐全；`tests/batch-service-plan.test.ts`、`tests/variant-validator` 相关用例在 476 个通过用例内。
- v25 复用上限已落库：`batches.max_hook_reuse` / `max_ending_reuse`，默认 3，`CHECK (>= 1)`。
- **未验证**：整组 10–15 条的长时长真实素材策划质量（提示词明确不允许用"代码存在性"冒充）。

### 4.4 视觉证据 —— PASS

`analysis-service.ts:51-53`：`MAX_VISUAL_FRAMES = 8`、`MAX_VISUAL_FRAME_BYTES = 512*1024`、`MAX_VISUAL_TOTAL_BYTES = 3*1024*1024`，与文档承诺一致；`:530` 的授权说明明写"仅上传压缩图片，不上传原视频"；`:85-87` 均匀抽帧；`:104-105` 逐帧校验大小与总量。

### 4.5 模板 / 片尾 —— 写入 PASS / 真机可见 NOT RUN

- 片尾：独立 video 轨 `MUXI 片尾 · <displayName>`，注释说明"独立轨避免主轨改动后被重新裁剪"（`jianying-adapter.ts:111-123`）。
- 模板：末轨（最上层）`MUXI 模板 · <displayName>`，图片铺满全片、视频短于全片则循环、最后一截裁剪对齐（`:124-148`）。
- 分配策略齐全：`balanced_rotation` / `random` / `content_match` / `brand_consistency` / `grouped_batch`（`template-library-service.ts:5`）。
- **未验证**：这两条轨在真实剪映 11.8 里是否真的可见、层级是否正确。**代码写了 ≠ 剪映认了。**

### 4.6 剪映交付 —— 门禁未过（FAIL）

机器层证据（CLI 产物，我直接读文件确认，非文档转述）：

- 多时间线装配**确实跑通过一次**：`D:\zcode workspace\muxi -v3\tmp-tl-probe\out\MUXI-MultiTL-3\`
  - `Timelines/project.json`：`main_timeline_id = CE764AD7-CACF-46E4-B128-79D189327AEC`，`timelines` 3 条（`-1`/`-2`/`-3`）。
  - `timeline_layout.json`：`dockItems[0].timelineIds` 三条 id 与 `project.json` **完全一致**。
  - 三个 `Timelines/<UUID>/draft_content.json` 的 `id` 各自等于目录名，根 `draft_content.json` id = 主时间线 id → **布局契约自洽**。
- 但**真机从未验证**。真实草稿库 `C:\Users\Administrator\AppData\Local\JianyingPro\User Data\Projects\com.lveditor.draft` 只有 3 项：`MUXI-SPIKE-11x-20261127035703/`、`root_meta_info.json(.bak)`、`当你抬头时第一季/`——**全库只有这一个 MUXI 草稿，且它是单时间线探针**，不是多时间线产物。

真机风险（新发现，P0 级）：

- 该探针草稿在 **2026-11-28 10:25** 被剪映改写，`draft_content.json` 与 `draft_meta_info.json` **已不是 JSON**（`JSON.parse` 抛错），首字节十六进制 `39 65 45 36 2f 6e 6b 6a 64 36 66 58`（ASCII `9eE6/nkjd6fX`），`template-2.tmp` 与之字节相同。
- `timeline_layout.json` 只剩 1 条时间线（`bfdf8c30-…`，名"时间线01"），是**剪映自己建的**，不是我们的 3 条。
- `draft_info.json` 仍明文（2 段 `MUXI 探针主轨`，duration 4000000），`.locked` 为 0 字节，`JianyingProTray.exe`(pid 31356) 在跑、主程序不在跑。

**含义**：剪映 11.8 会接管并加密表面内容。因此 (a) 任何"原地改写草稿再复验"的路径已死，必须每次新建草稿；(b) 我们的多时间线草稿必须在真机上重新走一遍"新建 → 打开 → 肉眼确认"，否则 M4 不可判 PASS。

---

## 5. 测试与构建基线（本机真实结果）

环境：Windows，Node **v24.21.0**（CI 用 Node 22）、npm 11.19.0、git 2.56.0.windows.2。
原始日志：`docs/acceptance/2026-11-28-baseline-audit/logs/`。

| 命令 | 结果 | 关键数字 |
|---|---|---|
| `npm run typecheck`（`tsc -b --noEmit`） | **PASS** exit 0 | 无输出即无错 |
| `npm test`（vitest 3.2.7） | **PASS** | 76 个测试文件 / **476 用例全通过** / 10.85s |
| `npm run build` | **PASS** | 2178 modules；entry `index-CfZvpSQT.js` **489.25 kB**；vendor-react 142.88 kB、vendor-icons 41.46 kB、vendor-router 40.28 kB；css 158.29 kB |
| `npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs` | **PASS** exit 0 | 产物 `out-ci/win-unpacked/MUXI.exe`（未触碰 `out/`） |
| `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` | **FAIL 1/4** | 3 passed / 1 failed，28.5s |

### 5.1 打包冒烟失败的根因（已定位，不是环境问题）

```
e2e/packaged-ipc.spec.ts:57
await expect(page.getByText("0/6 已配置", { exact: true })).toBeVisible();
→ element(s) not found

实际渲染：text: 0/3 已配置
```

- UI 源码 `AgentWorkbenchPage.tsx:75-76`：`const roles = mode === "production" ? PRODUCTION : DEVELOPMENT;`，`configuredCount` 只在当前 tab 的 3 个角色里统计；`:460` 渲染 `{configuredCount}/{roles.length} 已配置`。
- 历史：`ab93a9c`（2026-11-26「assert six independent Agent model roles are counted」）写断言时，UI 硬编码 `/6`（`git show ab93a9c:…AgentWorkbenchPage.tsx:402` = `{configuredCount}/6 已配置`）——**当时 UI 文案与计数口径就不一致**，测试之所以绿，是因为它只匹配那个字面 6。
- 本地提交 `12c17b5`（"close the P0-P2 findings"）把 `/6` 改成 `/{roles.length}`，**修正了 UI 的错误口径**，但没同步改 E2E → 测试变红。
- 所以：**功能是对的，测试是旧的**。这是一次"修真 bug 造成测试红"的典型，不是回归。

### 5.2 首次运行 4/4 全红的原因（已排除）

第一次跑全部报 `MUXI.exe: bad option: --remote-debugging-port=0` / `exitCode=9`。根因是本会话环境变量 **`ELECTRON_RUN_AS_NODE=1`**（另有 `WORKBUDDY_AI_ELECTRON_BIN`），使 Electron 以纯 Node 运行（此时 `MUXI.exe --version` 会打印 `v22.16.0`）。清除该变量后复跑得到上面的 3 通过 / 1 失败。**这一条属于工具环境噪音，不算项目缺陷**，但值得写进本地验收手册：本机跑打包 e2e 前必须清 `ELECTRON_RUN_AS_NODE`。

### 5.3 CI 覆盖缺口

`.github/workflows/ci.yml`：Node 22 → typecheck → `npm test` → build →（仅 windows）`electron-builder --win dir` → `MUXI_PACKAGED_DIR=out-ci playwright test e2e/packaged-ipc.spec.ts`。

触发条件只有：
```yaml
push: branches: [feat/muxi-product-alignment-v1]
pull_request: branches: [feat/agent-workbench-v0.3]
```

→ **当前分支 `fix/muxi-review-remediations-v1` 的 5 个提交，一次 CI 都没跑过**。而其中一个提交（12c17b5）恰好让打包冒烟从绿变红，无人发现。这正是你文档里「CI 成功 ≠ 本机验收」的反面：**这里连 CI 都没覆盖**。

另注：`electron-builder.ci.config.cjs` 输出到 `out-ci` 且 `extraResources: []`（有意不带 Whisper 二进制）→ 打包冒烟**不覆盖**本地 ASR 路径。

---

## 6. 人工验收缺口（一律按提示词要求标 NOT RUN / BLOCKED）

| 验收项 | 状态 | 缺什么 |
|---|---|---|
| 打包应用真实点击走查（非 Playwright 脚本） | NOT RUN | 需要人在 GUI 里点 |
| 多时间线草稿在剪映 11.8 中可见、可播放、时间线切换正常 | NOT RUN | 需新建草稿并在 GUI 中肉眼确认 |
| 模板轨 / 片尾轨在剪映中层级与可见性 | NOT RUN | 同上 |
| 剪映导出成片（模板片尾不被裁掉） | NOT RUN | 需人工导出并回看 |
| 真实模型（六角色）在线调用、剧情图质量、批次策划质量 | NOT RUN | 本轮禁止付费调用 |
| 本地 ASR（Whisper）端到端 | NOT RUN | 打包配置有意不含二进制；需完整安装包验证 |
| PR #3/#4 远端状态 | BLOCKED | 网络不可达 |

---

## 7. 问题清单

### P0（阻断排期或存在交付/数据风险）

**P0-1 当前 HEAD 无任何 CI 覆盖，且远端不可核对**
- 证据：`.github/workflows/ci.yml` 触发条件；`git ls-remote` 超时 124；分支无 upstream。
- 风险：5 个未推送提交（含多时间线装配 + 12c17b5 修复）处于"本机唯一副本、无人复核"状态。一旦误操作即不可恢复。
- 建议：先加 CI 触发（或改为 `push: ['**']` 过滤），并在网络可用时核对远端；在此之前**不做任何 rebase/force 类操作**。

**P0-2 打包冒烟在 HEAD 上红（1/4），且失败原因被掩盖为"环境问题"** —— **已关闭（SPEC-01，2026-11-28）**
- 证据：`e2e/packaged-ipc.spec.ts:57` 断言 `0/6 已配置`，实际 `0/3 已配置`；UI 修正在 `12c17b5`。
- 风险：M1 的"Agent 工作台 Windows 验收"没有可信基线；后续任何 PR 都说不清是不是自己弄红的。
- 处置：按方案 A 改断言（+ 新增开发 tab 的 `0/3` 断言锁定口径），复跑 **4/4 PASS**，476 用例未下降。详见 `docs/acceptance/2026-11-28-spec-01/ACCEPTANCE_REPORT.md`。

**P0-3 文档事实源失效，状态无法从文档读出**
- 证据：114 个任务框 0 勾选；schema 文档 v21 vs 代码 v25；`AGENTS.md` 引用 4 个不存在目录且自我定位错误；`docs/Spec/`、滚动计划文档缺失。
- 风险：计划文档的 M0 未完成，M1–M7 全部建立在失效台账上；下一轮任何人接手都会重复盘点。
- 建议：M0 收口（SPEC-02）。

**P0-4 剪映真机交付未闭环，且 11.8 加密化使"原地改写"路径失效**
- 证据：真机草稿 `draft_content.json` / `draft_meta_info.json` 已非 JSON（首字节 `39 65 45 36 …`）；`template-2.tmp` 字节相同；全库仅 1 个 MUXI 草稿且为单时间线；多时间线仅在 `tmp-tl-probe/out/MUXI-MultiTL-3` 产物层验证。
- 风险：M4 是产品交付物本身。目前只能证明"我们生成了自洽的草稿目录"，不能证明"剪映认这个草稿"。
- 建议：SPEC-03（真机多时间线验收），必须由你本人在场。

### P1（影响质量判断，但不阻断排期）

- **P1-1 模板/片尾代码已写轨、真机未验**：`jianying-adapter.ts:105-148` 生成独立轨，但从未在剪映里看过层级是否正确（模板在最上层会盖住片尾，这是产品选择，需你确认意图）。
- **P1-2 多时间线产物的命名可疑**：`tmp-tl-probe/out/MUXI-MultiTL-3` 的 `timelines[].name` 是 `-1`/`-2`/`-3`（探针残留），与产品期望的"变体名"不符；真实 `jianying-adapter` 是否传了 `displayName` 需肉眼确认（代码里 `MUXI 片尾 · ${input.displayName}` 用了，但 timeline 名走 assembler，未见同名逻辑）。
- **P1-3 剧情知识/批次策划只有结构，没有质量验收**：无真实模型运行记录，无人工校正闭环验收单。M2/M3 目前只有"能跑"，没有"跑得好"。
- **P1-4 打包冒烟不覆盖本地 ASR**：`extraResources: []` 是有意为之，但意味着"打包后语音转写"从未被自动验证。
- **P1-5 验收证据散落**：仓库根有几十个 `acceptance-*.log`，未按 `docs/acceptance/<日期>-<任务>/` 归档；`docs/acceptance/2026-11-24-local-agent/` 是唯一合规样例。

### P2（清理项，可批量做）

- **P2-1** `AGENTS.md` 三处过期（D1/D2/D3），需重写为"应用仓库 + 剪映交付导向"。
- **P2-2** 两份 roadmap 二选一（建议保留 `MUXI_IMPLEMENTATION_GAP_AND_TASKS.md` 作范围源，另一份降级为历史），并建立"勾选/状态列"。
- **P2-3** 旧提示词与 handbook 的 HEAD/分支名过期（D6/D7），改为一律引用"运行时 `git rev-parse HEAD`"。
- **P2-4** 一次性文档归档到 `docs/archive/`（`chatgpt-*`、`codex-local-agent-prompt-*`、`release-notes-v0.1.*` 等）。
- **P2-5** 仓库根 `acceptance-*.log`、`p0-*.png` 移入对应 `docs/acceptance/<日期>/`。
- **P2-6** `docs/agent/` 三份提示词合并为一份 + 一份历史留存。

---

## 8. 推荐下一项：SPEC-01（先钉死基线）

> **任务名**：`SPEC-01 · 恢复可信基线：修打包冒烟断言 + 让 CI 覆盖当前分支`
> **对应里程碑**：M1 的前置门禁（也是 M0 的一部分）

**为什么是它，而不是 M2/M3/M4**
1. 现在**没有任何绿灯可以引用**。M1–M7 的每一个验收都需要"我没弄坏别的东西"这个前提，而前提是假的。
2. 成本极低（1 行断言 + 1 行 CI 触发 + 一次跑通），却是唯一能立刻让后续所有工作可归因的改动。
3. P0-4（剪映真机）需要你在场，无法在本轮/下轮自动推进；P0-3（文档收口）是纯整理、不改变产品；只有 SPEC-01 同时满足"我能做完"和"做完就有价值"。

**范围内**
1. `e2e/packaged-ipc.spec.ts:57` 断言改为与当前 UI 一致——**二选一需你拍板**：
   - 方案 A（推荐）：断言 `0/3 已配置`（承认"按 tab 统计"是产品意图），并在开发工程师 tab 也断言 `0/3`。
   - 方案 B：UI 改回全局 `0/6`（若产品意图是"一屏看全部六角色配置度"）。
   - 我倾向 A：`12c17b5` 的改动方向是对的，硬编码 `/6` 在只显示 3 个角色时是**错误文案**。
2. `.github/workflows/ci.yml` 增加对 `fix/muxi-review-remediations-v1` 的 push 触发（或改成通用 push 过滤），使本分支 5 个提交第一次真正过 CI。
3. 产出 `docs/acceptance/2026-11-28-spec-01/`：CI run 链接（联网后补）、本机 typecheck/test/build/pack/e2e 日志、逐项 PASS/FAIL 表。

**范围外（明确不做）**
- 不动 `jianying-adapter` / `multi-timeline-assembler`；不动 schema；不做文档大清理（那是 SPEC-02）；不做真实模型调用；不合并 PR；不推送。

**验收标准（2026-11-28 执行结果）**
- [x] 本机 `npm run typecheck` / `npm test` / `npm run build` 全绿（476 用例未下降）→ typecheck exit 0、476 passed、build 已于基线 PASS
- [x] `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` **4/4 通过**（先 `unset ELECTRON_RUN_AS_NODE`）
- [ ] CI 在本分支上跑出一次 run，日志归档到验收目录 → **BLOCKED（网络不可用）**
- [x] 新增/修改文件仅限：`e2e/packaged-ipc.spec.ts`、`.github/workflows/ci.yml`、`docs/acceptance/2026-11-28-spec-01/*`
- [x] `git status` 里用户原有的 `docs/jianying-11x-evaluation-2026-11-27.md` 修改仍在、未被暂存

**风险**：CI 触发条件一改，可能连带跑出其他既有红灯（32 个 e2e spec 里只有 1 个进 CI）。若出现，按"新增红灯单独记 P1、不在本 SPEC 内修"处理，避免范围失控。

---

## 9. 后续 SPEC 拆分建议（按优先级）

| 序 | SPEC | 里程碑 | 依赖 | 能否本地自动完成 |
|---|---|---|---|---|
| 1 | **SPEC-01 恢复可信基线** | M1 前置 / M0 | 无 | 能（除 CI run 需联网） |
| 2 | **SPEC-02 文档收口**：AGENTS.md 重写、两份 roadmap 合流、建 `docs/Spec/` 与滚动计划、归档历史件、日志归位 | M0 | SPEC-01 | 能 |
| 3 | **SPEC-03 剪映真机多时间线验收**：新建 3 变体草稿 → 剪映打开 → 截图/录屏 → 时间线可见性、模板/片尾层级、导出成片；同时给出 11.8 加密后的可重复流程 | M4 / M5 | 需你在场 | 部分（建草稿能，肉眼确认不能） |
| 4 | **SPEC-04 多时间线命名与元数据修正**：`timelines[].name` 用变体显示名、`displayName` 全链路一致、产物目录加 `batchId/variantId` | M4 | SPEC-03 的发现 | 能 |
| 5 | **SPEC-05 剧情知识质量与人工校正闭环**：真实模型跑 1 个项目、校正前后对比、检索召回抽样 | M2 | 需模型额度 | 需授权付费 |
| 6 | **SPEC-06 整组策划长时长验收**：10–15 条真实素材，切点/时长/复用上限/连续性的量化报告 | M3 | 需素材与额度 | 需授权 |
| 7 | **SPEC-07 本地执行安全加固**：把"非 OS 级沙箱"的残余风险量化（脚本可读 env、可联网），给出降级方案或明确接受 | M6 | 无 | 能 |
| 8 | **SPEC-08 发布候选门禁**：完整安装包（含 Whisper）、干净机验收、更新通道 | M7 | 全部 | 需你授权，当前**未授权** |

**顺序理由**：1→2 让"状态可读、基线可引用"；3→4 才有资格说 M4/M5 完成；5→6 需要花钱，必须你逐次授权；7 是加固非阻断；8 是最后门禁。

---

## 10. 本轮确认与执行结果

用户以"继续"授权按推荐路径推进后，**SPEC-01 已执行完毕（方案 A）**，详见 `docs/acceptance/2026-11-28-spec-01/ACCEPTANCE_REPORT.md`：

- 已改 2 个文件：`e2e/packaged-ipc.spec.ts`（`0/6`→`0/3`，并新增开发 tab 断言锁定"按 tab 统计"契约）、`.github/workflows/ci.yml`（push/PR 增加 `main`、`feat/**`、`fix/**`、`codex/**`）。
- 复验：typecheck PASS、**476 用例全绿**、打包冒烟 **4/4 PASS**、CI YAML 解析 PASS。
- 仍 **BLOCKED**：新增 CI 触发未真实跑过（本机到 GitHub 不通），需一次 push 后的真实 run 收口。
- **未提交、未推送、未合并、未动 main**；用户原有 `docs/jianying-11x-evaluation-2026-11-27.md` 修改原样保留。

---

## 11. 修订记录

| 日期 | 变更 |
|---|---|
| 2026-11-28 初版 | 第一轮只读审计，P0×4 / P1×5 / P2×6 |
| 2026-11-28 追加 | P0-2 由 SPEC-01 关闭（4/4 PASS）；新增 **P1-6 `e2e/` 未进 typecheck**（实测 10 个类型错误 / 9 个文件，探针配置见 SPEC-01 验收目录），建议作为 SPEC-01b；§1 表格同步更新 |

**P1-6 详情**：`tsconfig.json:21` 为 `"include": ["src","tests"]`，不含 `e2e`；Playwright 只转译不类型检查，故 32 个 spec 的类型退化永不暴露。探针 `tsc -p` 结果：`TS2345 unknown → SQLInputValue` ×8（appshell-running-tasks:32、budget:30、danger-confirm:27、native-confirm-migration:37/46、p0-business:48、project-relink:45、project-rename:53）、`TS2322 HTMLElement | SVGElement`（ui-semantics:32）、`TS2339 Property 'title'`（ux00-inventory:210）。


---

## 12. 第二轮追加（SPEC-01b / 02 执行后的新发现与新状态）

### 12.1 新登记问题

| 编号 | 级别 | 问题 | 证据 | 状态 |
| --- | --- | --- | --- | --- |
| P1-7 | P1 | `e2e/backup.spec.ts:65` 恢复用例过期：C-01 把确认从 `window.confirm` 改成应用内弹窗后，用例仍只点页面按钮、等 30s 超时 | 全量 e2e：`spec01b-e2e-full.log`；失败截图弹窗停在「取消 / 恢复为新项目」；单跑可复现 | **已修**（SPEC-01b §8，1 passed / 3.6s） |
| P1-8 | P1 | `PackagingPage.tsx:144`「实际剪映叠加轨道仍待接入」、`:150`「剪映叠加轨道后续接入」与代码矛盾——`jianying-adapter.ts:105-148` 已写模板末轨与片尾独立轨 | 两处文案 vs 代码 | 待修（并入 SPEC-03，因该结论要等真机可见性确认后再定最终措辞） |
| P2-7 | P2 | e2e 把截图直接写进受版本控制的 `docs/b0*/c0*/p0b-*-screenshots/`，一次全量跑改脏 121 个 png（已 `git checkout` 复原） | `git status` 前后对比 | 待修（输出改到 `test-results/`） |
| P2-8 | P2 | `ux00-inventory` 报 projects / agent / tasks 三区在 1440x900 与 1280x800 下无 `.is-active` 导航态（6 条） | `spec01b-e2e-touched.log` 的 `UX00_FINDINGS` | 待修（并入 UX/无障碍 SPEC） |
| P2-9 | P2 | 2 个历史文档仍引用不存在的 `05_/06_/07_/08_` 目录：`docs/release-readiness-2026-11-20.md` 与 `docs/design-reference/…/原理说明.md` | `grep -rn "05_产品与技术PRD\|08_从零开发"` | 归档时处理（SPEC-06） |

### 12.2 状态更新

| 项 | 原判断 | 现判断 |
| --- | --- | --- |
| P0-2（打包冒烟全红） | FAIL | **PASS**（SPEC-01：4 passed；并未削弱 `packaged-ipc.spec.ts:25` 的产物新旧守卫） |
| P1-6（e2e 不在 typecheck） | 未修 | **PASS**（SPEC-01b：探针 10 错 → 0；`tsconfig.json` include 已加 `e2e`；全量 e2e 103 passed） |
| 文档债 D1–D9 | 待治理 | **主体关闭**（SPEC-02：`AGENTS.md` 重写、台账建立、handbook/handoff 勘误、`docs/Spec/` 建立）；归档移动与提示词合并转 SPEC-06/07 待批准 |
| e2e 基线 | 只有 1 个 spec 在 CI，本地未跑过 | **本地全量 103 passed / 2 failed**，两个失败均有明确环境前提（详见 SPEC-01b §8） |

### 12.3 仍然 BLOCKED 的事

- 远端 PR #3/#4 head 与 CI 真实 run：本机到 GitHub 的代理无监听，绕过代理后 403（凭据失效）。解除方法：启动 7890 代理，或刷新 Windows 凭据管理器里对该仓库的 PAT（需 `repo` 读权限）。
- 剪映真机多时间线/模板片尾可见性：需要用户在剪映前确认（SPEC-03）。

### 12.4 SPEC-03 机器部分执行时新发现的两个阻塞（2026-11-28 晚）

| 编号 | 级别 | 问题 | 代码/实测证据 | 状态 |
| --- | --- | --- | --- | --- |
| P0-5 | P0 | **本机剪映 11.8 下产品导出路径必然拒绝执行**：capcut-cli 对 JianYing ≥6.0 一律 `refuse` 写入（除非 `--force-write`），而适配器主动服从守卫且额外要求草稿库里存在可读取的 5.9.x 工程 | 编译原始报错 `refused [version-boundary]: JianYing 11.8.0 is known-broken …`；`jianying-adapter.ts:450`、`:551-556`（`只允许使用 5.9.x 工程作为模板`）、`:554-556`（`refuse 写入保护`）；`executors.ts:772` `forceWrite: false`；草稿库两个工程实测均非可读 5.9.x（`当你抬头时第一季` 报 `none contained a readable timeline`） | **OPEN，需决策**（降级剪映到 5.9.x，或加显式强制写入通道 + 无 5.9.x 时的降级策略） |
| P1-9 | P1 | 多时间线装配器只认 `draft_content.json`，而 11.8 的 `compile` 只产出 `draft_info.json` | `multi-timeline-assembler.ts:300` `path.join(stagePath, "draft_content.json")`；实测 seed 声明 11.8.0 时输出目录只有 `draft_info.json`(18,326 B) + `draft_meta_info.json` + `assets/`；探针靠复制 `draft_info.json → draft_content.json` 才装配成功 | **OPEN**（按实际主文件选择输入，而不是写死文件名） |

### 12.5 SPEC-09 连续成片模型执行时新发现（2026-11-28 深夜）

| 编号 | 级别 | 问题 | 代码/实测证据 | 状态 |
| --- | --- | --- | --- | --- |
| P0-6 | P0 | **集序排序把「跳集」伪装成连续**：`loadProjectSeries` 按 `(SELECT MIN(episode_order) FROM story_events …)` 排序，有剧情事件的集排前面、没有事件的集挤到末尾。真实素材 100 集里只有 6 集有事件，序列变成 `1,3,8,10,12,2,4,5…`，于是「第 1 集 → 第 3 集」被当成相邻、中间第 2 集整集被当成跳过，连续性校验被骗过 | `src/main/services/continuous-range.ts` 旧排序逻辑；探针首次产出 `1.mp4 6–91.6s + 3.mp4 0–65.0s`（缺第 2 集），且 `checkContinuousSegments` 返回空数组 | **已修**：全部素材都有集序才按集序，否则按文件名自然序；回归用例 `tests/batch-continuous-plan.test.ts` 的 `describe("series order")` 两个用例 |
| P1-10 | P1 | 时间线标题带策划器序号 `· 1/2/3`，与时间线名混在一起（`第8集身份线推进 → 第10集结尾 · 1`），用户不易对照「第几条」 | `story-batch-planner.ts:311` `` `${plan.thread.title} · ${titleOffset + index + 1}` `` | **OPEN**（建议 SPEC-05 统一为「变体 01/02/03」前缀） |

同轮状态变化：`M3` 从「代码 PASS / 质量未测」变为「连续模型 PASS / 质量仍待量化」；`M4` 新增 `MUXI-ACC-20261128-v3`（真实策划器产出，3 条 205–247s），单测基线从 476 升到 **488**（`tests/continuous-range.test.ts` 9 例 + `tests/batch-continuous-plan.test.ts` 3 例）。
