# MUXI v3

MUXI 是 Local-first AI 短剧视频生产桌面软件。本仓库是从零重写的新版本，旧项目保留在 `../muxi` 仅作参考。

## 核心链路

素材导入 → 媒体探测 → 内容分析 → 高光候选 → 人工审核 → 剪辑方案 → 本地渲染 → QA → 导出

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

产物：`out/MUXI-Setup-0.1.0.exe`（NSIS 安装包，约 232 MB，含 ASR 模型）与 `out/win-unpacked/MUXI.exe`（免安装版）。

本地 ASR 资源（`resources/whisper/bin` 与 `ggml-base.bin`）被 Git 忽略，新机器或 CI 首次打包前必须执行 `npm run setup:whisper`；`release:smoke` 会校验安装包内是否包含 `whisper-cli.exe` 与模型。详见 `resources/whisper/README.md`。

渲染层使用 HashRouter，确保安装包以 `file://` 加载页面时路由仍可用；不要改回 BrowserRouter。

打包使用 `build.electronDist = node_modules/electron/dist` 的本地 Electron 发行目录，避免网络不稳时重复下载；升级 Electron 版本后需同步 `npm install`。

开发模式（Electron 桌面应用）：`npm run electron:dev` 同时启动 Vite 开发服务器和 Electron 主进程（主进程代码先由 `tsc` 编译到 `dist/`）。

图标由 `scripts/generate-icon.ps1` 生成为 `build/icon.ico` 与 `build/icon-256.png`，安装包、卸载器和可执行文件均使用该图标。

## 发布验收

```bash
npm run dist
npm run release:smoke
npm run release:ui-smoke
npm run release:asr-smoke
npm run release:install-smoke
```

- `release:smoke` 使用独立 `MUXI_USER_DATA_DIR` 启动免安装版，验证 schema v8 迁移（8 条）、数据库完整性、签名状态，以及产物内是否包含本地 ASR 的 CLI 与模型。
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
