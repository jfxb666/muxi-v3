# MUXI 本地 Agent 启动说明

本说明用于让本地开发 Agent 接手 MUXI 的 UI 重设计验收、测试补齐和功能闭环工作。

## 1. 准备环境

建议在 Windows 10/11 开发机执行（项目包含 Windows Electron 打包与 PowerShell 脚本）。

需要：
- Git
- Node.js（建议使用项目当前锁文件/CI 所要求的版本）
- npm
- 可运行 Electron 的桌面环境

## 2. 获取正确分支

在终端执行：

```bash
git clone https://github.com/jfxb666/muxi-v3.git
cd muxi-v3
git fetch origin
git switch feat/muxi-product-alignment-v1
git pull --ff-only origin feat/muxi-product-alignment-v1
git status
```

如果本地已经有仓库，不要重新 clone；先检查 `git status`，保护所有未提交修改，再切换到目标分支并同步远端。

目标分支：`feat/muxi-product-alignment-v1`

PR #4：<https://github.com/jfxb666/muxi-v3/pull/4>

不要切到 main 开发，不要 force-push，不要合并 PR。

## 3. 安装依赖

优先根据仓库锁文件选择安装命令：

```bash
npm ci
```

如果仓库没有 npm lockfile，再使用：

```bash
npm install
```

不要随意升级依赖或重写 lockfile。

## 4. 先跑基线检查

```bash
npm run typecheck
npm test
npm run build
```

记录每条命令的退出码和失败日志。不要把未执行的测试标记为通过。

## 5. 启动桌面开发环境

先检查 `package.json`、README 和 `scripts/dev.mjs` 的启动要求。项目提供：

```bash
npm run electron:dev
```

如果需要先单独启动 Vite 或配置本地环境变量，按仓库实际说明操作，不要猜测 API Key 或写入真实密钥。

## 6. 把任务交给 Agent

将以下文件完整内容作为 Agent 的主任务指令：

`docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md`

如果接手的是 **CEP 与双交付（MP4 / 剪映）**这条线（2026-12-06 起的现状），改用这一份，它是自带的（含边界、验证命令、开放决策）：

`docs/agent/HANDOFF_PROMPT_2026-12-06_CEP_DUAL_DELIVERY.md`（现状快照在同目录 `HANDOFF_2026-12-06_STATE.md`）

要求 Agent：
1. 先建立当前代码和测试基线。
2. 核对已提交的双模式导航、主题切换和 Liquid Glass 样式。
3. 完成剩余页面 UI 和共享组件改造。
4. 补齐并执行真实测试。
5. 本地启动 Electron，完成可执行的端到端验证。
6. 如实标记无法完成的真实剪映验收。
7. 按主任务文档格式输出最终报告。

## 7. 安全要求

- 默认使用 mock/fixture，不要产生未经授权的真实 API 费用。
- 不上传原始视频或关键帧，除非测试明确需要且已获授权。
- 不把 API Key 写入源码、日志、截图或提交。
- 不删除用户项目、数据库、素材或旧版剪映草稿。
- 不覆盖已有导出版本。
- 不修改 main，不合并 PR #4。
- 修改前后检查 `git status` 和 `git diff`。

## 8. 完成后

让 Agent 提供：
- 修改文件和 commit SHA。
- typecheck、test、build、E2E 的实际结果。
- UI 截图和逐页验收结果。
- Electron 与剪映实测范围。
- 未完成事项和风险。
- 是否已推送到 `feat/muxi-product-alignment-v1`。

**只有实际执行并通过的项目才能标记 PASS。**
