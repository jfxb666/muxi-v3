# MUXI v3

MUXI 是 Local-first AI 短剧视频生产桌面软件。本仓库是从零重写的新版本，旧项目保留在 `../muxi` 仅作参考。

## 核心链路

素材导入 → 媒体探测 → 内容分析 → 高光候选 → 人工审核 → 剪辑方案 → 本地渲染 → QA → 导出

## 技术栈

- Electron + React + TypeScript + Vite
- Tailwind CSS + Zustand
- SQLite（`node:sqlite` 内置模块，零原生编译依赖）
- FFmpeg / FFprobe（本地媒体处理）
- Vitest + Playwright（测试）

## 开发命令

```bash
npm install
npm run dev
npm run electron:dev
npm run electron:start
npm run build
npm run typecheck
npm run test
```

## 打包（Windows）

```bash
npm run dist
```

产物：`out/MUXI-Setup-0.1.0.exe`（NSIS 安装包）与 `out/win-unpacked/MUXI.exe`（免安装版）。

开发模式（Electron 桌面应用）：`npm run electron:dev` 同时启动 Vite 开发服务器和 Electron 主进程（主进程代码先由 `tsc` 编译到 `dist/`）。

媒体工具：系统 PATH 中的 `ffmpeg` / `ffprobe`，或通过 `MUXI_FFMPEG_PATH` / `MUXI_FFPROBE_PATH` 环境变量指定。

## 目录约定

```text
src/
  main/       Electron 主进程：IPC、服务、数据库、媒体、任务
  preload/    受控桥接层，只暴露白名单 API
  renderer/   React UI，不直接访问 Node / 文件系统 / 密钥
  shared/     前后端共享类型、schema、常量
migrations/   SQLite 迁移脚本
tests/        单元与集成测试
e2e/          Playwright / Electron 冒烟测试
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
