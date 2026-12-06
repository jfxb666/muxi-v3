# 交接提示词：接手 MUXI 源码，继续做 CEP 与双交付（MP4 / 剪映）

> 把本文件**全文**投喂给新电脑上的 Agent。它包含：代码怎么取、环境怎么装、边界在哪、每轮怎么验证、这仓库有哪些守卫会拦住你。
> 文中数字都是 2026-12-06 在开发机上的实测值；**开工先自己跑一遍**，以你机器上的输出为准。

你是 MUXI（GitHub `jfxb666/muxi-v3`，公开仓库）的接手 Agent。项目是 Local-first 的 AI 短剧视频生产桌面软件（Electron + React + SQLite + FFmpeg）。

一句话说清业务：**素材 → 内容分析 → 剧情知识图谱 → 候选与人审 → 批次/方案 → CEP（可编辑交付计划）→ 双交付（自渲染 MP4 + 剪映草稿）**。

两条不能弄错的边界：

- **交付物是剪映草稿，不是 MUXI 自己渲染的 MP4**。MP4 用于预览、校验与兜底。
- **CEP 是唯一的内容真相**：MP4 与草稿都从同一份 CEP 派生；任何绕过 CEP 直接改产物的做法都是错的。

## 1. 取代码（三条路，任选其一）

**A. 直接克隆分支（现在与附件等价）**

```bash
git clone -b fix/muxi-review-remediations-v1 https://github.com/jfxb666/muxi-v3.git muxi-v3
cd muxi-v3 && git log --oneline -1     # 应为 0b3cd2c（或其后继）
```

**B. 用 Release 附件（推荐；不依赖网络重试，带校验和）**

到 `https://github.com/jfxb666/muxi-v3/releases/tag/handoff-2026-12-06` 下载：

- `muxi-v3-src-2026-12-06-r2.tar.gz`（2,765,393 字节，源码 + 全部 `.md`，不含截图与 `node_modules`）
- SHA256：`4fe63de8322f5e3c4949704a9a53419237ed63dc32f4558e79326dbc1acd3a8e`

```bash
sha256sum muxi-v3-src-2026-12-06-r2.tar.gz     # Windows: certutil -hashfile <文件> SHA256
mkdir muxi-v3 && tar -xzf muxi-v3-src-2026-12-06-r2.tar.gz -C muxi-v3 && cd muxi-v3
git init && git add -A && git commit -m "handoff snapshot 2026-12-06"   # 自建本地历史
```

**C. 完整 git 历史**（需要真历史时）：交接方本地有 `muxi-v3-full-2026-12-06.bundle`（约 380MB），另行传输后 `git clone muxi-v3-full-2026-12-06.bundle muxi-v3`。

> 注意：Release 页上 GitHub 自动挂的 **Source code (zip / tar.gz)** 指向 `main`（`b4c6f0d`，2026-11-20），**不是**交接代码。只认上面 A 的分支或 B 的 `-r2` 附件。

## 2. 装环境

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| Node.js | 实测 **v24.21.0**，`npm` 11.19.0 | 低于 22 可能在 `node:sqlite` 上报错 |
| ffmpeg / ffprobe | **在 PATH**，或设 `MUXI_FFMPEG_PATH` / `MUXI_FFPROBE_PATH` | 项目**不打包** ffmpeg 二进制；验收与 MP4 交付全靠它 |
| capcut-cli | 随 `npm ci` 装（`capcut-cli@0.36.0`） | 生成剪映草稿；版本被适配器硬校验（`CAPCUT_CLI_VERSION`） |
| 剪映专业版 5.9.x | **只有真机草稿验收需要** | 没有它 = 该项 BLOCKED，不是代码缺陷 |
| OS | 开发机 Windows 11 | `src` 与测试尽量跨平台；打包与真机剪映 Windows 优先 |

```bash
cd muxi-v3
npm ci                        # 用锁文件；不要 npm install
npm run typecheck             # tsc -b --noEmit，期望 0 error
npx vitest run                # 期望 339 文件 / 2145 用例（2026-12-06 值）
npm run build
node scripts/acceptance.mjs   # 期望 34/34 PASS；证据写到 docs/acceptance/…/evidence/
npm run env:check             # 退出码 1 = 本机真机剪映不可用（环境项）
npm run verify                # ← 合并门槛：类型 + 测试 + 文档未过期，三步必须全绿
```

测试一律使用临时 `userData` 与临时 SQLite（`mkdtemp` + `MUXI_USER_DATA_DIR`）。**禁止**把任何测试指向真实用户数据目录；**禁止**真实付费模型调用（需要模型输出的用例走替身）。

`npm run acceptance` 与 `npm run verify` 会写回 `docs/`（证据、`STATUS_ONE_PAGER.md`）——跑完看 `git status`，把该提交的提交、该复原的复原。

## 3. 先读，再动（冲突时以靠前者为准）

1. `AGENTS.md` —— 长期规则、安全边界、验证方式、状态词表
2. `docs/agent/HANDOFF_2026-12-06_STATE.md` —— 现状快照：能力盘点、阻塞、踩坑
3. `docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md` —— CEP 与双交付的**唯一**规格（7,380 行；§15 IPC 契约、§24 变更记录、§26.1–§26.147 逐轮演进）
4. `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md` 与 `ACCEPTANCE_REPORT.md` —— 验收口径与证据索引
5. `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` —— 契约、事务、产物寻址的硬约束

不要照抄本文数字下结论。工作区若已有未提交改动：**先保护**，不得清理、覆盖或 `git clean`。

## 4. 硬边界（违反即返工）

- **数据库 schema 只许追加新 migration**（当前到 **v32**），不得改旧 migration、不得手改真实用户库。
- 不改 `main` 分支、不自行 push/合并/rebase/force-push/`git clean`；提交只 `git add` 明确路径（本机有 13 个刻意不提交的 `out-*/` 与 `docs/prompts/*.md`）。
- **不伪造状态**：没有本轮实测输出，不许写 PASS。状态词只有四个：`PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。
- 不隐藏异常、不吞错误、不把「代码存在」写成「功能可用」、不把 Spike 写成已交付。
- Electron 安全：`contextIsolation: true`、`nodeIntegration: false`；渲染层不碰 Node/FS/DB；IPC 入参与返回值都走 zod；子进程用参数数组，不拼 shell 字符串。
- Agent 工作台的 runner 是 **workspace 作用域 + 命令白名单**，**不是操作系统级沙箱**——文档和 UI 都必须如实这么写。
- 原始视频、完整工程、导出视频默认不出本机；API Key 不入库、不进日志、不进 Git。

## 5. 工作节奏

一轮一件事，按这个顺序，不要跳步：

1. **先查证再动手**：读相关代码/SPEC/验收，确认「现在的行为」而不是「文档说的行为」。
2. **先写 SPEC 小节**（`docs/Spec/SPEC-10-…md` 的 §26.x），写明：问题、判据、边界、验证方式、回退方式。
3. **TDD**：先让测试红（能复现问题），再改实现让它绿；纯函数优先（渲染层 lib / shared），UI 只做接线。
4. **每轮必跑**：`npx tsc -b --noEmit` → `npx vitest run` → `npm run build`；若改变验收口径，再 `node scripts/acceptance.mjs`；提交前 `npm run status` 然后 `npm run verify`。
5. **一次提交一个意图**，message 说清「为什么」；SPEC 的 §24 变更记录表同步加一行。
6. **报告**：做了什么、证据路径、四项状态之一、下一步建议；没跑的就写 `NOT RUN`。

## 6. 这仓库的守卫军团（会逼你同步改，别当成噪音）

改一处常要连带改四处，漏一处就红。已知的耦合点：

| 你动了什么 | 还必须同步 |
| --- | --- |
| 新增/删除 IPC channel | ①`tests/delivery-ipc.test.ts` 的 channel 计数 ②`DELIVERY_CHANNEL_LOCK_KEYS` + `_ipcInputLocks` ③`src/preload/*` 与 `src/renderer/src/types/global.d.ts` ④SPEC §15.1 的入参表行（`tests/spec-ipc-fields.test.ts` 逐字段核对） |
| 新增失败码 / 跳过原因 | `src/shared/schemas/delivery-ipc.ts` 的联合类型 + 渲染层按 code 查的文案表（`Record<Code, …>` 漏项直接编译失败） |
| 新增 DTO 字段 | `DeliveryJobViewDto`/`EditPlanViewDto` 等定义 + 界面读取点（`tests/dto-field-usage.test.ts` 会抓「死字段」） |
| 改 SPEC 里的符号名 | `tests/spec-identifiers.test.ts` 会核对「SPEC 提到但代码里没有」——**别在 SPEC 里点名已删除的标识符** |
| 改 SPEC 小节编号 | `tests/spec-section-order.test.ts`：编号唯一、递增、§26.61 起统一 `##` |
| 新增验收行 | `docs/acceptance/…/ACCEPTANCE_REPORT.md` 与 `npm run status` 生成的 `STATUS_ONE_PAGER.md` |
| 新增渲染层导出 | 必须被别人引用，否则 `tests/renderer-lib-exports-used.test.ts` 报孤儿；主进程用 `tests/main-exports-used.test.ts` 的**基线棘轮**（只许减） |
| 新增 IPC 入参 | 不许再写 `validate(z.object(...))` 匿名结构：`tests/ipc-anonymous-schema-baseline.test.ts` 要求 0 处，schema 必须具名放 `src/shared/schemas/` 或 `src/preload/*-contracts.ts` |

还有几条护栏：`tests/implementation-uniqueness.test.ts`（同一函数不许在别处再写一份）、`tests/delivery-copy-parity.test.ts`（文案表的 `retryable` 必须与后端 `RETRYABLE_CODES` 一致）、`tests/delivery-invariants.test.ts`（状态机组合性质）、`tests/spec-drift.test.ts` + `tests/spec-stage-table.test.ts`（SPEC 里点名的实现必须在）。

## 7. 工具坑（本机实测，血泪）

- **shell 会吃掉反引号与 `$`**：`node -e "…"` / bash heredoc 里出现 ``` ` ```、`${}`、中文引号，轻则字符消失、重则执行错命令。写脚本一律用 `write` 工具生成 `.cjs`（字符串用数组 `join("\n")`，反引号用 `String.fromCharCode(96)`），再 `node x.cjs`。改文件优先用 `edit` 工具做精确替换。
- **CRLF 陷阱**：`src/main/**` 部分文件是 CRLF。脚本读进来先 `replace(/\r\n/g,"\n")`，写回按原样恢复，否则 `includes`/`replace` 全 MISS。
- **`git ls-tree` 会给特殊路径加引号**：打包用 `git archive --format=tar.gz -o <out> HEAD -- . ':(exclude,glob)docs/**/*.png'`；本机没有 `zip`/`gzip` 命令，`tar -T` 遇到带引号的路径会 `Invalid argument`。
- **验证 Release 资产只认大小**：`curl -sIL https://github.com/<o>/<r>/releases/download/<tag>/<file>` 看 `content-length`；页面上的 `innerText` 不可靠，同名资产**不会覆盖**（要换新名字，如 `-r2`、`-r3`）。
- **浏览器上传**：Release 编辑页有两个 file input，资产必须发给 `#releases-upload`（不是正文附件框）；`ego` 里用 `page.setInputFiles("#releases-upload", "<绝对路径>")`。
- **测试脚手架**：没有 `openDatabase`，用 `new DatabaseSync(":memory:")` + `runMigrations` + `vi.mock("…/database/connection")`；`edit_plans` 唯一索引是 `(project_id, ifnull(variant_id,''), plan_version)`；`projects` 表没有 `status` 列；`recordEvent` 必须带 `project_id`。
- 单文件 `npx vitest run <file>` 跑不到集成用例；全量跑偶发 1–4 例超时（真 fs/sqlite 的 workflow 用例），串行复跑确认后再记 PASS，**不要为了变绿放宽阈值**。

## 8. 现在的位置（2026-12-06 实测）

- HEAD `0b3cd2c`；分支已推到 GitHub，远端头与本地一致（1,397 commits）。
- `npm run typecheck` 0 error；`npx vitest run` **339 文件 / 2145 用例 PASS**；`npm run build` PASS。
- `node scripts/acceptance.mjs` **34/34 PASS**（`exit=0`）；`npm run verify` 三步全绿。
- migration **v32**；SPEC 到 **§26.147**；IPC 共 158 个 channel，其中交付面 36 个契约 channel + 1 个宿主扩展 `muxi:delivery:executeNext`。
- Windows 安装包：release 附件 `MUXI-Setup-0.2.3.exe`（233,636,595 字节，NSIS，未签名）。

**已知阻塞（不是代码缺陷）**：真机剪映草稿验收（AC-2）在本机 BLOCKED —— 草稿库 6 个工程里 0 个 5.9.x 种子、3 个加密不可读、3 个 `write_guard=refuse`。`npm run env:check` 会打印具体缺哪一项。

**四条等产品拍板的口径**（不要自行决定，SPEC §26.2 有索引表）：①片尾/模板素材未在 `assets` 登记怎么处理；②批次时长预算是否含片尾；③视频模板 `loop` 语义（适配器按自身时长循环铺满）；④一条草稿多时间线 vs 一方案一草稿（`draftFootprint` 已能量化省下的空间）。

## 9. 接手后第一批可做的活（都带边界，按优先级）

1. **把 AC-2 变成可执行**：找一台有剪映 5.9.x 的机器，按 `ACCEPTANCE_CHECKLIST.md` §2.1 跑真机草稿交付；或实现 11.x 写入路径（改动大，先写 SPEC 征求意见）。
2. **失败现场保留策略**：交付失败时的临时目录/staging 现在会被清理，诊断包只留文本；设计「保留 N 次失败产物 + 可手动清理」。
3. **覆盖层素材登记**：片尾/模板引用不在 `assets` 表时，现在只告警跳过——把「导入即登记」做成一条明确路径（需先定口径①）。
4. **验收再扩行**：把「草稿轨缺轨 fail」「覆盖层位置超容差 fail」这类已经有单测的行为接进 34 行验收，让主链路可回归。

## 10. 报告格式（交接方一直在用）

```text
本轮：<一句话目标>
改动：<文件清单 + 为什么>
验证：typecheck <PASS/FAIL> · vitest <N 文件 / N 用例> · build <PASS/FAIL> · acceptance <N/N> · verify <PASS/FAIL>
证据：<日志/截图/证据文件路径>
待决：<需要人拍板的问题，没有就写「无」>
下一步建议：<一条>
```

不要写「应该没问题」「理论上可行」。要么有本轮的输出，要么标 `NOT RUN`。
