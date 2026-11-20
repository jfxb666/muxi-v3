# MUXI v0.1.1 — 自动更新与版本化发布（Windows x64）

日期：2026-11-20  
平台：Windows x64（NSIS 安装包，未配置代码签名，签名状态 `NotSigned`，仅限内部测试）

## 本次变更

- 新增应用内自动更新（`electron-updater` + 私有 GitHub Release）：
  - 打包版启动后自动检查更新；**下载与安装必须由用户手动确认**。
  - 设置页新增「应用更新」卡片：当前版本、检查/下载/安装、进度与发行说明。
  - GitHub Token 通过 Electron `safeStorage`（Windows DPAPI）加密保存在本机，不写入日志、数据库明文、诊断包或 Git。
  - 开发模式与 E2E 不连接更新源，避免触发真实网络请求。
- 新增版本化发布流程：
  - `npm run release:version` 递增 patch 并同步全部版本常量。
  - `npm run release:new` 构建、校验 `latest.yml`/`.blockmap`、运行冒烟并发布新 Release，拒绝覆盖旧版本。
- 保留 P0-B 六页工作台重构与 P0 阶段 4 API 预算闸门，真实 IPC / SQLite / FFmpeg 链路不变。

## 主要能力（与 v0.1.0 一致）

- 项目总览、素材管理、AI 识别、高光审核、组合编排、导出成片六页工作台。
- 真实 Provider 连接、模型列表、推理测试与三角色模型绑定。
- 本地 ASR（whisper.cpp + `ggml-base`）随包分发。
- 批次 API 预算上限：主进程渲染前强制核对，超预算拒绝启动。
- 导出成片门禁：渲染完成 + QA 非失败 + 最近审批通过，复制后校验解码并记录 SHA-256。
- schema v10（10 条迁移），数据库完整性 `ok`。

## 安装资产

- `MUXI-Setup-0.1.1.exe`
  - 大小：232,697,258 bytes（约 221.9 MiB）
  - SHA-256：`D6A2484346C2217625A554360E4760F07D5DE30B489EF2D8DFB14C2CE178FCE3`
- `latest.yml`：自动更新版本清单（version `0.1.1`）
- `MUXI-Setup-0.1.1.exe.blockmap`：NSIS 增量下载块索引

## 升级方式

1. 安装 v0.1.1（或从 v0.1.0 覆盖安装）。
2. 打开「设置 → 系统与存储 → 应用更新」，保存具备该私有仓库 Release 读取权限的 GitHub Token。
3. 点击「检查更新」。后续版本发布会显示可用版本与发行说明；下载完成后点击「安装并重启」。

## 已知限制

- 未配置代码签名证书，Windows SmartScreen 可能提示未知发布者。
- 私有仓库更新必须配置 Token；未配置时界面明确显示未配置，不会伪造“已是最新”。
- 自动更新只覆盖 NSIS 安装版；免安装版（`win-unpacked`）不参与自动更新。
