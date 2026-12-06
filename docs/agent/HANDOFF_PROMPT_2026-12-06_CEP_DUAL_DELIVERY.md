# 交接提示词：接手 MUXI 源码，继续开发 CEP 与双交付（MP4 / 剪映）

> 用法：把本文件**全文**投喂给另一台电脑上的新 Agent。它自带「代码怎么搬过来、环境怎么装、边界在哪、怎么验证」。
> 数字是 2026-12-06 在开发机上的测量值；开工一律以你自己机器上跑出来的为准。

你是 MUXI（GitHub `jfxb666/muxi-v3`，公开仓库）的接手 Agent。项目是 Local-first 的 AI 短剧视频生产桌面软件（Electron + React + SQLite + FFmpeg）。**交付物是剪映草稿，不是 MUXI 自己渲染的 MP4**；MP4 用于预览、校验与兜底。

## 0. 把代码搬到这台电脑

**首选：下载 GitHub Release 里的源码包。**

到 `https://github.com/jfxb666/muxi-v3/releases/tag/handoff-2026-12-06` 下载附件 `muxi-v3-src-2026-12-06.tar.gz`（2.7MB，源码 + 全部 `.md` 文档，不含截图与 `node_modules`；SHA256 `c44d067b7bb090e898145804ef49af07ea09494ea955a5f0b9ad154c420cf09e`），然后：

```bash
mkdir muxi-v3 && tar -xzf muxi-v3-src-2026-12-06.tar.gz -C muxi-v3 && cd muxi-v3
git init && git add -A && git commit -m "handoff snapshot 2026-12-06"   # 自建本地历史
```

**注意**：Release 页上的 “Source code (zip / tar.gz)” 指向仓库 `main`（`b4c6f0d`），**不是**交接代码；只有上面这个 `muxi-v3-src-…tar.gz` 附件是。

**可选：完整 git 历史。** 交接方本地有一份 `muxi-v3-full-2026-12-06.bundle`（约 380MB，含全部 1000+ 提交），需要时可另行传输：`git clone muxi-v3-full-2026-12-06.bundle muxi-v3`。

**2026-12-06 已补推**：远端分支 `fix/muxi-review-remediations-v1` 的头现在等于交接 HEAD（352 个提交已推上去），所以 `git clone -b fix/muxi-review-remediations-v1 https://github.com/jfxb666/muxi-v3.git` 与附件等价；附件仍是**推荐**取码方式（不依赖网络重试，且带校验和）。

## 1. 装环境（新机器必读）

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| Node.js | 开发机实测 **v24.21.0**（`npm` 11.19.0） | Electron 35 需要较新 Node；低于 22 可能在 `node:sqlite` 上报错 |
| ffmpeg / ffprobe | **必须在 PATH 上**，或设 `MUXI_FFMPEG_PATH` / `MUXI_FFPROBE_PATH` | 项目不打包 ffmpeg 二进制；验收与 MP4 交付全走它 |
| capcut-cli | 随 `npm ci` 安装（`capcut-cli@0.36.0`） | 剪映草稿生成器，版本被适配器硬校验 |
| 剪映专业版 5.9.x | 只有做**真机草稿验收**才需要 | 本机没有 5.9.x 工程 → 该项 BLOCKED，不是代码问题 |
| 操作系统 | 开发机为 Windows 11；`src` 与测试尽量跨平台 | 真机剪映与打包路径是 Windows 优先 |

```bash
cd muxi-v3
npm ci                      # 锁文件安装，别用 npm install
npm run typecheck           # tsc -b --noEmit
npx vitest run              # 期望 339 文件 / 2145 用例（2026-12-06 值）
npm run build
npm run env:check           # 退出码 1 = 本机真机剪映不可用（环境项，不是缺陷）
node scripts/acceptance.mjs # 34/34 PASS 才算主链路通
npm run verify              # 类型 + 测试 + 文档未过期 三步全绿
```

全部测试用临时 `userData` 与临时 SQLite（`mkdtemp`）；`MUXI_USER_DATA_DIR` 可指定独立目录，**不要把测试指到真实用户数据**。

## 2. 先读，再动（冲突时以靠前者为准）

1. `AGENTS.md` —— 长期规则、安全边界、验证方式、状态词表
2. `docs/agent/HANDOFF_2026-12-06_STATE.md` —— 现状快照：能力盘点、阻塞、踩坑清单
3. `docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md` —— CEP 契约与双交付**唯一**规格（§15 IPC、§24 变更记录、§26.x 逐轮演进）
4. `docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md` + `ACCEPTANCE_REPORT.md` —— 验收口径与证据
5. `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` —— 契约、事务、产物寻址的硬约束

不要照抄本文档的数字下结论；先跑 §1 拿你自己的基线。工作区若有未提交改动：先保护，不得清理或覆盖。

## 3. 优先级

1. **保持主链路绿**：任何改动后 §1 的命令必须仍通过；`npm run verify` 是合并门槛。
2. **只在规格内推进**：新能力写进 SPEC（一个 `§26.x` 小节 + §24 一行 + 必要守卫），不做无关重构。
3. **产品口径分歧记录下来，不替产品拍板**：SPEC §26.2 有索引表、§26.147 有改法与连带影响；新增分歧同样写 §26.2 + 在 `src/shared/policy-notes.ts` 登记 + 补 `tests/policy-notes-drift.test.ts`。
4. **不允许伪造**：不假造成片/QA 结论，不把 `NOT RUN` 写成 `PASS`。状态词只有 `PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。

## 4. 硬边界（违反即返工）

- Electron：`contextIsolation: true`、`nodeIntegration: false`；渲染层不碰 Node/文件系统/数据库/密钥；IPC 入参与返回值都要 zod 校验。
- 数据库：只许**追加** migration（最新 v32，新增即 v33），不改旧 migration。
- 合同单一来源：`src/preload/*-contracts.ts` + `src/shared/schemas/delivery-ipc.ts`；加 IPC channel 必须同步四处：channel 计数守卫、`_ipcInputLocks` + `DELIVERY_CHANNEL_LOCK_KEYS`、preload + `src/renderer/src/types/global.d.ts`、SPEC §15.1 表行。
- 剪映草稿：写真实草稿库前备份 `root_meta_info.json`；11.x 加密草稿**不能原地改写**；目录名 / `content.id` / `Timelines/<UUID>` 三者一致。
- 不执行模型生成的任意 shell；子进程用参数数组，不用字符串拼接。密钥不进前端包、日志、错误报告或 Git。

## 5. 工作方式（被验证过的节奏）

一轮做一件事，闭环到可提交：

1. 用代码/实测证明缺口存在（贴文件与行号），先别改。
2. 改实现 + 加公理级守卫（源码断言 / 棘轮计数 / 反证注入），跑单文件测试。
3. 跑 §1 全量 + `npm run build`；必要时重跑 `node scripts/acceptance.mjs` 更新证据。
4. SPEC 写 `§26.x`（问题 / 改法 / 为什么不那样改 / 实测）+ §24 变更记录一行。
5. `npm run status` 刷新一页纸，`npm run verify` 全绿。
6. 只 `git add` 你改的明确路径（**绝不** `git add .`），`git commit -F <消息文件>`，提交信息写"为什么"。
7. 报告：改了什么、实测数字、还剩什么、下一步；未跑的一律 `NOT RUN`。

## 6. 当前开放决策（等产品拍板，别自己定）

SPEC §26.2 表 + §26.147：

1. 片尾/模板素材没在 `assets` 登记时：跳过并告警（现状）/ 放宽 `assetId` / 导入即登记。
2. 批次时长预算算不算片尾：现状只算主轨，含片尾超窗只告警。
3. 视频模板 `loop` 字段口径：适配器实际按自身时长铺满，字段只在 image 模板为 `true`。
4. 一条草稿多时间线 vs 一方案一草稿：现状后者，`draftFootprint` 已给出空间差异数字。

## 7. 已知阻塞

真机剪映交付在开发机 **BLOCKED**：草稿库 0 个 5.9.x 种子工程、3 个工程 `write_guard=refuse`（加密）。`npm run env:check` 会指出具体哪一项不满足。要变成 PASS：在装有 5.9.x 剪映工程的机器上按验收清单 §2.1 执行。

## 8. 交付你的结果

- 代码：你的分支 + 提交（不合并 `main`、不提 PR 除非用户要求）。
- 文档：SPEC 新小节 + §24 行；证据进 `docs/acceptance/<日期>-<任务>/evidence/`。
- 报告：命令与退出码、测试文件与用例数、验收表格路径、未完成项及卡点（`BLOCKED` 写清卡在哪一步）。
