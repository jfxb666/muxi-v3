# MUXI v0.3.0 发行验收报告

> 测量日期：2026-12-07
> 分支：`fix/muxi-review-remediations-v1`（HEAD `f104a5f`）
> 环境：Windows 10 Pro 10.0.19045 · Node/npm（仓库锁文件）· Electron 35.7.5 · electron-builder 26.18.0 · win32 x64
> 状态词仅使用 `PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。

## 1. 版本升级

- 目标版本：`0.3.0`（由 `scripts/bump-version.mjs 0.3.0` 同步）
- 同步文件：`package.json`、`package-lock.json`、`src/preload/index.ts`、`src/shared/app-meta.ts`、`src/shared/constants.ts`、`src/renderer/src/components/AppShell.tsx`
- 发行说明：`docs/release-notes-v0.3.0.md`

## 2. 验证结果

| # | 门禁 | 命令 | 状态 | 证据 |
|---|---|---|---|---|
| 1 | 类型检查 | `npm run typecheck` | PASS | `logs/typecheck.txt`（退出码 0） |
| 2 | 单元/集成测试 | `npm test` | PASS | `logs/vitest.txt`（341 文件 / 2,149 测试通过，60.68 s） |
| 3 | 生产构建 | `npm run build` | PASS | `logs/build.txt`（CSS 107.51 kB；最大 chunk 184.21 kB） |
| 4 | 正式 NSIS 打包 | `npm run dist` | PASS | `logs/dist.txt` |
| 5 | 打包应用冒烟 | `npm run release:smoke` | PASS | `logs/release-smoke.txt`（schema v32 / integrity ok / whisper 内置） |
| 6 | 安装包安装冒烟 | `npm run release:install-smoke -- out/MUXI-Setup-0.3.0.exe` | PASS | `logs/release-install-smoke.txt`（安装/卸载退出码 0） |
| 7 | CI 目录打包 + packaged-ipc E2E | `npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs` + `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` | PASS | `logs/packaged-ipc.txt`（6/6 通过，40.7 s） |

### 说明

- 打包前 `resources/whisper` 仅有 README（CLI 与模型被 `.gitignore` 排除）。已执行 `npm run setup:whisper` 下载并通过脚本内 SHA-256 校验（`logs/setup-whisper.txt`），随后打包。
- `release:smoke` 在 `out/win-unpacked/MUXI.exe` 上观测到 schema v32 / migrationCount 32。
- `release:install-smoke` 的脚本内 `expectedSchemaVersion` 仍硬编码为 11，因此它在迁移进行到 v11 时即停止并读取数据库；安装、启动、卸载均成功，但不能据此断言安装版已完成全部 32 个迁移。该硬编码是既有测试脚本问题，建议后续与 `release-smoke` 一样从 `migrations.ts` 自动推导。

## 3. 发布产物

| 文件 | 大小 | SHA-256 |
|---|---|---|
| `out/MUXI-Setup-0.3.0.exe` | 233,635,528 B | `7204a3daf1a90a24783bde34f7a3bc2fce29323478044e8e9e54914e1bc4a13c` |
| `out/MUXI-Setup-0.3.0.exe.blockmap` | 245,110 B | `6730399ad4660d317b72173a7505967d85deb253ac9fb3e22d63f5eaf510811c` |
| `out/latest.yml` | 337 B | `2450b04aba9eaaf203b4a5e95e7b92d6d6cbbce8eafbc6bb63f6e908ff38da65` |

`out/latest.yml`：`version: 0.3.0`，`path` 与 `files[0].url` 均为 `MUXI-Setup-0.3.0.exe`。安装包未签名（Authenticode `NotSigned`）。

## 4. 原始日志

- `logs/setup-whisper.txt`
- `logs/typecheck.txt`
- `logs/vitest.txt`
- `logs/build.txt`
- `logs/dist.txt`
- `logs/release-smoke.txt`
- `logs/release-install-smoke.txt`
- `logs/packaged-ipc.txt`
- `logs/artifacts-sha256.txt`
- `logs/github-release.txt`（GitHub Release 创建结果：<https://github.com/jfxb666/muxi-v3/releases/tag/v0.3.0>）
