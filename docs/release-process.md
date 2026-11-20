# MUXI 版本与发布流程

## 版本策略

- 使用语义化版本 `MAJOR.MINOR.PATCH`，当前处于内部测试阶段，默认递增 patch：`0.1.0 → 0.1.1`。
- 每次对外上传安装包都必须是**新版本 + 新 tag**，不要覆盖已有 Release。自动更新依靠 `latest.yml` 中的版本号判断，覆盖旧资产会让已安装客户端无法可靠升级。
- 版本号唯一来源是 `package.json`。`npm run release:version` 会同步：
  - `package.json` / `package-lock.json`
  - `src/shared/app-meta.ts`、`src/shared/constants.ts`
  - `src/preload/index.ts` 的 `appVersion`
  - `src/renderer/src/components/AppShell.tsx` 的侧边栏版本号

```bash
npm run release:version          # patch +1
npm run release:version -- --minor
npm run release:version -- 0.2.0
```

## 发布前检查

```bash
npm run typecheck
npm test
npm run e2e
```

`npm run release:new` 会依次执行 `npm run dist`、`release:smoke` 与 `release:install-smoke`；如需单独打包：

```bash
npm run dist
```

确认以下产物存在且版本一致：

- `out/MUXI-Setup-<version>.exe`
- `out/MUXI-Setup-<version>.exe.blockmap`
- `out/latest.yml`（`version` 与安装包版本一致）
- `out/win-unpacked/MUXI.exe`（供 release smoke 使用）

本地 ASR 资源被 Git 忽略；新机器首次打包前执行 `npm run setup:whisper`，否则冒烟会因缺少 `whisper-cli.exe` / `ggml-base.bin` 失败。

## 发布说明

在发布前创建 `docs/release-notes-v<version>.md`，写明：

- 版本、日期、平台
- 主要变更与已知限制
- 安装包文件名、大小、SHA-256
- 是否签名（当前未配置证书时明确写 `NotSigned`，仅限内部测试）

`npm run release:new` 会读取该文件；也可用 `--notes-file <path>` 指定。

## 上传

```bash
npm run release:new
```

脚本行为：

1. 读取 `package.json` 版本，推导 tag `v<version>`。
2. 调用 `electron-builder --win nsis --publish never`，同时生成 `latest.yml` 与 `.blockmap`。
3. 校验安装包、`latest.yml`、`.blockmap` 版本一致。
4. 运行 `release:smoke` 与 `release:install-smoke`。
5. 检查 `gh auth status`，并拒绝覆盖已存在的 Release。
6. `gh release create v<version> --repo jfxb666/muxi-v3 ... <exe> <latest.yml> <blockmap>`.

可选参数：

- `--skip-dist`：复用 `out/` 中已构建产物。
- `--skip-smoke`：跳过冒烟（不建议用于正式发布）。
- `--dry-run`：完成构建与校验后停止，不上传。

## 自动更新

- 运行时使用 `electron-updater` + GitHub Provider，仓库为 `jfxb666/muxi-v3`（私有）。
- 更新源在运行时由主进程通过 `setFeedURL({ provider: "github", owner, repo, private: true, token })` 配置。
- 设置页「应用更新」填写 Token；Token 由 `safeStorage` 加密保存，key 为 `__github_release_token__`。
- `autoDownload = false`、`autoInstallOnAppQuit = false`：启动后只自动检查，下载与安装需用户确认。
- 开发模式与 E2E（`app.isPackaged === false`）不连接更新源，避免真实网络请求。

### 私有仓库 Token

- 建议使用 fine-grained token，仅授权 `jfxb666/muxi-v3` 仓库的 `Contents: Read`（读取 Release 资产）。
- 不要把 Token 写入 `package.json`、`app-update.yml`、源码、日志或发布说明。
- 如需更换 Token，在设置页直接保存新值覆盖；「清除」会删除本机密文。

### 验证自动更新

1. 安装 `v0.1.1` 的 NSIS 包。
2. 在设置页保存 Token，点击「检查更新」。
3. 发布 `v0.1.2` 后再次检查，应显示可用版本与发行说明。
4. 点击「下载更新」，进度完成后点击「安装并重启」。

若检查失败，界面显示真实错误（网络、Token 权限、Release 缺少 `latest.yml` 等），不会伪造“已是最新”。
