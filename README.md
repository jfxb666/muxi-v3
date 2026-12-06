# MUXI v3

MUXI 是 Local-first AI 短剧视频生产桌面软件。本仓库是从零重写的新版本，旧项目保留在 `../muxi` 仅作参考。

## 核心链路

素材导入 → 媒体探测 → 内容分析 → 高光候选 → 人工审核 → 剪辑方案 → 本地渲染 → QA → 导出

## 小幕智能体工作台（v0.3 开发分支）

项目工作区新增「小幕智能体」入口。用户可以用自然语言描述目标，由小幕结合当前项目统计解释现状、建议下一步；当用户明确要求扫描或本地场景切分/语音转写时，可自动启动白名单中的低风险本地任务，并显示进度与停止入口。原有素材、识别、审核、编排、任务与导出页面全部保留。

智能对话使用「设置 → AI 模型 → 剧情分析」角色。普通问答发送给聊天模型的内容仅包含当前用户输入、最近几轮用户文本与项目安全汇总统计；明确的本地扫描/场景切分/转写指令由主进程本地识别，不发送给聊天模型。任何聊天上下文均不包含本机绝对路径、素材文件名、视频/音频、缩略图或对白文本。云端素材分析仍须在 AI 识别页面预览发送范围与预计费用并明确确认。

具体能力边界、使用方式与建议验收步骤见 [小幕智能体工作台说明](docs/agent-workbench-v0.3.0.md)。
v0.4 增加了受限的本地工具运行时、任务进度事件和协作式停止入口；目前仅开放本地增量扫描与本地场景切分/ASR 两类工具。能力边界与验收项见 [v0.4 开发说明](docs/agent-workbench-v0.4.0.md)。本轮 Bug 审查与准确性修复记录见 [v0.4.1 代码审查](docs/agent-workbench-v0.4.1-review.md)。v0.5.0 增加受限原生 Tool Calling（仅只读项目状态工具），见 [v0.5.0 Tool Calling 说明](docs/agent-workbench-v0.5.0.md)。v0.6 建立通用工作流内核与独立短剧工作流蓝图；v0.6.1 将旧 Agent 运行记录/进度事件迁移至 SQLite，并增加阶段执行器注册与权限校验基础；v0.6.2 增加原子化本地产物存储、SHA-256 校验、来源/配置/工具版本指纹和验证后缓存复用，详见 [v0.6 工作流内核说明](docs/agent-workbench-v0.6.0.md) 和 [v0.6 Windows 验收交接](docs/LOCAL_AGENT_HANDOFF_v0.6.md)。交给本地代码 Agent 进行验证和接手的完整说明及提示词见 [本地 Agent 交接文档](docs/LOCAL_AGENT_HANDOFF_v0.4.md)。

新用户可先阅读 [使用流程与体验评估](docs/user-workflow-and-ux-review-2026-11-21.md)，查看端到端流程图、页面分工、体验评分和后续优化优先级。

逐页 UI / UX 体验审查见 [12 页面审查与更新优先级](docs/ui-ux-page-by-page-review-2026-11-21.md)，包含各页面初评分、体验问题、P0/P1/P2 建议和验收约束。

可直接交给本地代码 Agent 的 [12 页面 UI/UX 改造实施清单与开发提示词](docs/ui-ux-implementation-plan-12-pages-2026-11-21.md)，包含每页具体改造项、验收标准、分批顺序和完整 Agent Prompt。

P0-A 已打通的真实能力：

- 创建项目后自动扫描工作目录（增量、可取消、重启可恢复），素材入库并生成缩略图。
- Provider 支持获取模型列表、选择模型、测试连接与显式模型推理测试；测试结果落库。
- 导出成片受门禁保护：渲染完成 + QA 非失败 + 最近审批通过；复制后校验可解码并记录 SHA-256。
- 当前流程与状态机详见 `docs/current-flow-audit.md`。

P0-B 已完成的六页工作台：

- 项目总览、素材管理、AI 识别、高光审核、组合编排、导出成片按原型重构为深蓝紫三栏工作台。
- 页面数据全部来自现有 IPC / SQLite / FFmpeg 服务；没有前端 Mock、静态业务数据或路由内假状态。
- 1440×900 下五个工作区页面保持右侧栏并排；1120×720 下自动改为单列且无横向溢出。
- 视觉对照与差异说明见 `docs/p0b-visual-comparison.md`，实际截图见 `docs/p0b-screenshots/`。
- 视觉回归由 `e2e/p0b-visual.spec.ts` 生成真实临时工程、候选、证据、方案、渲染、QA、批准与导出记录后启动 Electron 截图。

P0 阶段 4 的 API 预算闸门：

- 批次可设置 `API 预算上限`（USD）；主进程在启动渲染前强制核对，超预算直接拒绝，不依赖前端禁用按钮。
- 预算按“项目累计已完成 AI 分析成本”核算，因为当前 `analysis_runs` 未绑定批次；批次卡片明确展示这一口径，不把项目累计冒充本批次消耗。
- Provider 未配置单价或部分分析没有金额时，界面显示“无法核对 / 以下限计”，不会宣称预算通过；已知下限已超预算时仍会阻断。
- 预算可在批次卡片内调整或清空；变更只影响后续启动，不追溯已经发生的 API 请求。
- `e2e/budget.spec.ts` 使用真实 SQLite + IPC 验证超预算拒绝、预算编辑与恢复；对照说明见 `docs/p0-budget-visual.md`，截图见 `docs/p0-budget-blocked.png` 与 `docs/p0-budget-within.png`。

界面保留的真实边界：

- 场景切分不等于视觉理解，ASR 不等于 OCR；未实现的 OCR / 画面语义能力明确显示“未启用 / 未配置”。
- 当前导出只做 MP4 原片流复制，不提供伪造的转码分辨率、码率或多格式选项。
- 候选排序使用真实时间码/文件名/时长，不宣称不存在的 AI 评分。

## 技术栈

- Electron + React + TypeScript + Vite
- Tailwind CSS + Zustand
- SQLite（`node:sqlite` 内置模块，零原生编译依赖）
- FFmpeg / FFprobe（本地媒体处理）
- whisper.cpp（本地语音转写，无按分钟费用；默认 `ggml-base` 多语言模型）
- Vitest（单元/集成）；Playwright（Electron E2E）

## 开发命令

```bash
npm install
npm run setup:whisper
npm run dev
npm run electron:dev
npm run electron:start
npm run build
npm run typecheck
npm run test
npm run media:regression
npm run e2e
```

## 打包（Windows）

```bash
npm run setup:whisper
npm run dist
```

产物：`out/MUXI-Setup-<version>.exe`（NSIS 安装包，约 232 MB，含 ASR 模型）与 `out/win-unpacked/MUXI.exe`（免安装版）。

本地 ASR 资源（`resources/whisper/bin` 与 `ggml-base.bin`）被 Git 忽略，新机器或 CI 首次打包前必须执行 `npm run setup:whisper`；`release:smoke` 会校验安装包内是否包含 `whisper-cli.exe` 与模型。详见 `resources/whisper/README.md`。

渲染层使用 HashRouter，确保安装包以 `file://` 加载页面时路由仍可用；不要改回 BrowserRouter。

打包使用 `build.electronDist = node_modules/electron/dist` 的本地 Electron 发行目录，避免网络不稳时重复下载；升级 Electron 版本后需同步 `npm install`。

开发模式（Electron 桌面应用）：`npm run electron:dev` 同时启动 Vite 开发服务器和 Electron 主进程（主进程代码先由 `tsc` 编译到 `dist/`）。

图标由 `scripts/generate-icon.ps1` 生成为 `build/icon.ico` 与 `build/icon-256.png`，安装包、卸载器和可执行文件均使用该图标。

## 版本与自动更新

- 每次发版先执行 `npm run release:version`（默认递增 patch，也支持 `--minor` / `--major` / 显式版本号），一次性同步 `package.json`、`package-lock.json`、主进程/Preload 版本常量与侧边栏版本号。
- 再执行 `npm run release:new`：构建 NSIS 安装包、生成并校验 `latest.yml` 与 `.blockmap`、运行 release/install 冒烟，然后用 `gh` 创建新 tag 的 GitHub Release。脚本拒绝覆盖已存在的 Release，避免旧版本被静默替换。
- 自动更新使用 `electron-updater`，默认在打包版启动后检查更新；**下载与安装都必须由用户在设置页手动确认**，不会静默下载或退出安装。
- 仓库为私有仓库，需要在「设置 → 系统与存储 → 应用更新」填写具备 Release 读取权限的 GitHub Token。Token 通过 Electron `safeStorage`（Windows DPAPI）加密保存在本机，不写入日志、数据库明文、诊断包或 Git。
- 开发模式（`npm run electron:dev` / E2E）不连接更新源，避免测试触发真实网络请求；更新检查只在打包版且已配置 Token 时执行。
- 发布资产必须同时包含 `MUXI-Setup-<version>.exe`、`latest.yml` 与 `MUXI-Setup-<version>.exe.blockmap`，否则 `electron-updater` 无法完成版本发现与增量下载。完整流程见 `docs/release-process.md`。

## 发布验收

```bash
npm run dist
npm run release:smoke
npm run release:ui-smoke
npm run release:asr-smoke
npm run release:install-smoke
```

- `release:smoke` 使用独立 `MUXI_USER_DATA_DIR` 启动免安装版，从 `src/main/database/migrations.ts` 推导并校验全部迁移（2026-12-07 实测 schema v32 / 32 条）、数据库完整性、签名状态，以及产物内是否包含本地 ASR 的 CLI 与模型。
- `release:ui-smoke` 用 Playwright 启动免安装版，断言主内容区真实渲染“项目总览”与“本地 ASR”，防止打包后路由空白或资源缺失被数据库冒烟漏过。
- `release:asr-smoke` 在免安装版里用真实中文 TTS 走“导入素材 → 本地转写 → SQLite 证据”链路，验证打包后的 `resourcesPath` 能正确找到 whisper.cpp 与模型。
- `release:install-smoke` 将 NSIS 安装包静默安装到临时目录，启动安装版，验证数据库与 ASR 资源，再执行卸载并确认主程序移除。
- 发布要求代码签名有效时运行 `node scripts/release-smoke.mjs --require-signature`。签名通过 electron-builder 的 `CSC_LINK` / `CSC_KEY_PASSWORD` 注入；未配置证书时构建会明确显示 `signing is skipped`。

媒体工具：系统 PATH 中的 `ffmpeg` / `ffprobe`，或通过 `MUXI_FFMPEG_PATH` / `MUXI_FFPROBE_PATH` 环境变量指定。

`media:regression` 会在 `test-media/regression/` 生成横屏有声、竖屏、无音轨、多音轨、29.97fps、30 秒长视频、截断损坏文件与纯黑样本，校验 FFprobe 元数据与 QA 结论。多音轨素材当前固定使用第一条音轨渲染。样本目录已被 `.gitignore` 忽略。

`e2e` 使用真实 Electron 与 FFmpeg：预置项目数据后验证任务中心列表/详情/QA/日志，并通过 UI 启动一次真实片段渲染。

## 首次启动与素材授权

- 项目总览页首次启动时实时检测 FFmpeg / FFprobe，缺失时阻止新建项目并给出安装或环境变量指引。
- 首次启动面板提供“创建样例项目”：用本机 FFmpeg 生成 12 秒三段样例视频，自动创建项目、素材与开场/中段/收尾片段，可直接试渲染。
- 新建项目必须勾选素材授权声明（拥有版权或已获得剪辑、改编、发布授权），可填写授权范围备注；确认时间写入项目记录。
- 历史项目未记录授权时，应用外壳显示黄色提示，不伪造为已确认。
- 设置页可分别配置剧情分析、方案规划、质量复核三个模型角色；未配置 Provider 时提示先添加。

## QA 闸门

渲染完成后自动执行：文件存在与大小、可解码、时长匹配、分辨率、音轨存在，以及 FFmpeg 黑帧检测（`blackdetect`）、静音区间（`silencedetect`）与平均/峰值音量（`volumedetect`）。黑屏或“要求有声但输出静音”会阻断批准；黑帧占比过高、长静音、音量过低或峰值削波会标记为警告；扫描本身失败时标记为需人工复核，不会默认通过。

## 任务中心

“任务中心”把单片段渲染与批量成片放在同一队列：支持进行中/失败/已完成筛选，任务详情展示输出路径、阶段进度、QA 检查项、人工交付决策与完整事件日志，并可直接暂停、继续、取消、重试或打开成片位置。

## 目录约定

```text
src/
  main/       Electron 主进程：IPC、服务、数据库、媒体、任务
  preload/    受控桥接层，只暴露白名单 API
  renderer/   React UI，不直接访问 Node / 文件系统 / 密钥
  shared/     前后端共享类型、schema、常量
tests/        单元与集成测试
docs/         项目文档
```

## 安全基线

- `contextIsolation: true`，`nodeIntegration: false`
- Renderer 不访问文件系统、数据库和 API Key
- IPC 参数与返回值必须校验
- API Key 只存系统安全凭据，不进日志和 Git
- 原始素材与成片默认留在本地
- API Key 通过 Electron safeStorage 加密存储，不进日志/Git/诊断包
- 自定义 endpoint 强制 HTTPS（localhost 例外），拒绝内网地址（SSRF 防护）

## 证据可追溯

AI 分析前会先在本地执行 FFmpeg 场景切分，把场景时间码与关键帧写入 `evidence` 表。模型必须引用场景编号；无法引用或引用不重叠的候选会标记为“模型推断”，并在批量方案与渲染闸门处被阻止。用户可在高光审核页人工核实后放行。

## 备份、恢复与诊断

设置页提供项目备份、校验、恢复到新目录，以及诊断包导出：

- 备份包含项目数据库记录、候选、证据、方案版本、任务事件、QA 与人工批准；原始素材和证据关键帧可选打包。
- 恢复会创建新项目，不覆盖现有项目；损坏哈希、manifest 不一致或缺失媒体会阻止恢复。
- 备份/恢复目录可留空：默认分别使用用户数据目录下的 `backups/` 与 `restores/`，目录不存在会自动创建。
- 诊断包只包含版本、数据库计数、失败任务数量、媒体工具状态和脱敏日志，默认排除 API Key、原始媒体、成片、绝对路径与数据库文件。
v0.6.4 维护中心的静态复核结论、待修风险、Windows 验收清单和可直接交给本地代码 Agent 的详细提示词见 [v0.6.4 复核与本地 Agent 验收任务书](docs/LOCAL_AGENT_REVIEW_AND_V0.6.4_VALIDATION.md)。

v0.6.4 独立复核后的修复记录见 [CHATGPT_REVIEW_REMEDIATIONS_2026-11-23.md](docs/CHATGPT_REVIEW_REMEDIATIONS_2026-11-23.md)。
