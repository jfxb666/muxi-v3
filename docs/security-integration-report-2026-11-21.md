# MUXI 安全整改接收与本地验证报告

日期：2026-11-21

## 1. 结论摘要

- 已接收并审查 PR #1（`security/auth-hardening-2026-11`）的全部 5 个文件修改。
- 未覆盖用户主工作区，未切换主工作区分支，未 reset，未提交到主工作区。
- 在隔离 worktree 中完成合并与冲突修复，保留了本地 Provider 模型列表、连接测试、模型推理测试等新功能。
- PR 原有实现存在 2 个会直接破坏现有功能的回归，以及 1 个明确未解决的 DNS SSRF 缺口；本轮已修复并通过真实测试验证。
- `typecheck`、单元测试、构建、E2E、Windows 打包、打包版 IPC 实测、安装包冒烟均通过。
- PR 未合并、未 push、未创建合并提交；当前隔离工作区仍处于 merge 暂存状态，等待用户确认。

## 2. 接收信息

| 项目 | 值 |
| --- | --- |
| 仓库 | `https://github.com/jfxb666/muxi-v3` |
| PR | `#1`（审查时状态：OPEN / draft / mergeable） |
| 整改分支 | `security/auth-hardening-2026-11` |
| PR head | `a81e997c7b0d9ec3766793c0ad864489085839be` |
| PR base | `b4c6f0d447b8df8bc0b5a1da313ef3c348e6896f` |
| PR 改动量 | 5 files, +402 / -194 |
| 本地主工作区 | `E:\chatgpt workspace\MUXI\muxi-v3`（`main`，有未提交改动，未触碰） |
| 本地保护快照 | `cfa1da51ece548c81ed3ae130d7d52c261e5aabd` |
| 隔离验证工作区 | `E:\chatgpt workspace\MUXI\muxi-v3-security-review` |
| 隔离分支 | `codex/security-integration` |
| 当前状态 | 合并已暂存（`MERGE_HEAD` 存在），**未 commit** |

说明：快照提交只写入对象库，不改变主工作区分支与工作树，用于在任何误操作后可恢复。

## 3. PR 审查发现

### P0：IPC 守卫会误杀未打包的 Electron 启动方式

PR 的守卫逻辑是：

- `app.isPackaged === true` 时只接受 `app.getAppPath()/dist/renderer/index.html`；
- 否则必须存在 `VITE_DEV_SERVER_URL` 并匹配其 origin。

但项目 E2E 和 `npm run electron:start` 使用 `electron dist/main/index.js` 启动。此时 `app.isPackaged === false`，且没有 `VITE_DEV_SERVER_URL`，导致**所有 IPC 被拒绝**。实测 14 个 E2E 全部卡在首次启动向导，“下一步”按钮因 `system.health` 失败而一直禁用。

此外，该模式下 `app.getAppPath()` 实际是 `.../dist/main`，而不是仓库根目录，PR 计算出的渲染页路径也不存在。

修复：新增 `trusted-sender.ts`，同时接受：

- 打包布局：`appPath/dist/renderer/index.html`；
- `electron dist/main/index.js` 布局：`appPath/../renderer/index.html`；
- 模块相对布局：`dist/main/ipc/../../renderer/index.html`；
- 配置了 `VITE_DEV_SERVER_URL` 时的同协议同 origin 页面。

### P0：PR 只保护了部分 IPC 通道

PR 新增了 `secureHandle`，但只替换了其编写时存在的 72 个 `ipcMain.handle`。合并到本地后，实时分支共有 **92 个** `ipcMain.handle`，新增的 scan、export、update、预算等 20 个通道仍直接注册，未经过守卫。

修复：`registerIpcHandlers()` 在注册期间临时包装 `ipcMain.handle`，让全部 92 个 handler 统一经过 `assertTrustedIpcSender`，注册完成后恢复原方法。当前代码库中没有 `ipcMain.on` 等其他入站 IPC 注册方式。

### P1：Frame 身份比较方式不可靠

PR 使用 `event.senderFrame !== event.sender.mainFrame` 做对象身份比较。该做法依赖 Electron 返回同一个对象实例，跨版本和跨 frame 场景不够稳健。

修复：改为校验 `frame.parent === null`，并比较 `processId` 与 `routingId` 和主 Frame 一致。

### P1：DNS SSRF 缺口未解决

PR 只校验 URL 字面量（协议、私有 IP、local 后缀等），没有解析域名。攻击者可用公网域名解析到 `127.0.0.1` 或内网地址，绕过检查。

修复：

- 使用 `dns.lookup(host, { all: true, verbatim: true })` 解析全部 A/AAAA；
- 任一地址属于私有、回环、链路本地、保留、文档、组播、CGNAT、ULA 等范围即拒绝；
- 使用自定义 `lookup` 将实际 socket 连接钉死到已校验地址，避免 DNS rebinding / TOCTOU；
- 禁止 3xx 重定向；
- 限制响应体 5 MB；
- 超时限制 5s–300s，重试上限 5 次；
- 不向渲染进程返回原始响应体或底层网络异常文本。

### 合并冲突与功能保留

冲突文件：

- `src/main/ai/provider-adapter.ts`
- `src/main/ipc/register-ipc.ts`
- `src/main/services/provider-service.ts`

处理原则：安全整改逻辑优先，但本地已有的模型列表/刷新、连接测试、模型推理测试、错误码、`provider_models` 持久化等能力全部保留。`secret-store.ts` 自动合并成功，按 PR 版本保留 fail-closed 行为。

## 4. 修复与新增文件

### 修改

- `src/main/ipc/register-ipc.ts`
  - 注册期统一包装全部 IPC handler。
  - 保留本地全部业务通道与 schema 校验。
- `src/main/ipc/trusted-sender.ts`（新增）
  - 受信任渲染页 URL 判定。
  - 主 Frame、窗口存活、dev origin、打包路径校验。
- `src/main/ai/provider-adapter.ts`
  - DNS 解析后校验、地址钉死、重定向阻断、响应体上限、超时/重试边界、错误脱敏。
  - 保留 `listModels`、`chatCompletion`、`classifyHttpError`、`errorCode`。
- `src/main/services/provider-service.ts`
  - 保留 `listModels`、`refreshProviderModels`、`provider_models`、`provider_tests`、`testProviderModel`。
  - 保留 create/update/delete 的密钥补偿回滚。
- `src/main/services/secret-store.ts`
  - 文件缺失视为空；损坏/无法解密/结构非法时 fail-closed 且保留原文件。
  - 1 MB 上限、原子临时文件 + rename、`hasOwnProperty` 防原型链。
- `package.json`
  - 增加 npm 11.16 `allowScripts` 白名单：`electron@35.7.5`、`electron-winstaller@5.4.0`、`esbuild@0.25.12`。

### 新增测试

- `tests/ipc-sender.test.ts`（7）
  - 打包路径、E2E 路径、拒绝外部文件、dev origin、iframe/错 Frame/销毁窗口。
- `tests/secret-store.test.ts`（6）
  - 缺失文件、读写删、解密失败保留原文件、损坏 JSON、超大/非文件、加密不可用。
- `tests/provider-adapter-security.test.ts`（12）
  - IPv4/IPv6 特殊范围、DNS 解析到内网/回环、localhost 限制、地址钉死、真实本地 HTTP 请求、重定向、错误脱敏。
- `tests/provider-service-security.test.ts`（3）
  - create/update/delete 失败时的密钥补偿回滚。
- `e2e/packaged-ipc.spec.ts`（2）
  - 打包版受信任 IPC 与外部页面拒绝。
  - Provider Key 加密持久化、重启可用、列表不泄露、删除/轮换不影响其他 Key、模型角色重启保留。

## 5. 实际执行结果

环境：Windows 10 19045，Node `v26.3.0`，npm `11.16.0`。

| 命令 | 结果 |
| --- | --- |
| `npm ci` | 通过，447 packages，37s |
| `npm run typecheck` | 通过，无输出错误 |
| `npm test` | 通过：27 test files / **129 tests passed** |
| `npm run build` | 通过：2162 modules，renderer 438.58 kB |
| `npm run e2e` | 通过：**16 passed**（含 2 个打包版实测），用时 1.5m |
| `npm run dist` | 通过：生成 `out/win-unpacked/MUXI.exe` 与 `out/MUXI-Setup-0.1.1.exe` |
| `npm run release:smoke` | 通过：schema v10，integrity ok，whisper 资源齐全 |
| `npm run release:install-smoke` | 通过：安装/卸载 exit 0，schema v10，integrity ok |

安装包信息：

- `out/MUXI-Setup-0.1.1.exe`：232,701,383 bytes
- `out/win-unpacked/MUXI.exe`：201,233,920 bytes
- 未配置代码签名证书，签名状态 `NotSigned`。

依赖审计：

- `npm audit --omit=dev`：生产依赖 0 漏洞。
- `npm ci` 报告 11 个开发依赖漏洞（7 moderate / 2 high / 2 critical），本轮未做升级，避免引入非安全整改范围内的破坏性变更。

环境注记：npm 11.16 默认拦截依赖 install scripts。已加入 `allowScripts` 白名单；但本机 Node 26 下 Electron 35 的 postinstall 仍未完整解压二进制，本次验证使用 Electron 官方缓存 zip 手动解压。建议后续固定 Node LTS（如 Node 22）并在 CI 固化该步骤，否则干净安装后可能出现 `Electron failed to install correctly`。

## 6. Windows 打包版 IPC 实测

测试对象：`out/win-unpacked/MUXI.exe`（真实打包产物，非 Mock）。

运行时观测：

```text
app.getAppPath() = ...\out\win-unpacked\resources\app.asar
renderer URL      = file:///.../resources/app.asar/dist/renderer/index.html
app.isPackaged    = true
mainFrame.parent  = null
```

受信任页面：

- `muxi:system:health` 返回 `ok: true`；
- `muxi:system:dbPath` 返回临时 userData 下的数据库路径；
- `muxi:providers:list` 返回 `ok: true`；
- 首次启动向导“下一步”在 30s 内变为可用。

不受信任页面：

- 在 main process 新建第二个 `BrowserWindow`，使用同一 preload，加载临时目录中的 `foreign.html`；
- 调用 `window.muxi.system.health()`；
- 实际返回：`拒绝来自非受信任页面的 IPC 调用`。

结论：Windows 打包环境下，打包页 IPC 正常，外部页面 IPC 被拒绝。

## 7. Provider / API Key / 模型角色回归

打包版实测（真实 DPAPI 加密文件）：

1. 创建 Provider A（Key A）与 Provider B（Key B）。
2. `providers:list` 返回 2 条记录，均 `hasKey: true`；返回值中不含 `api_key` / `apiKey` / `key` 字段，JSON 中不含明文 Key。
3. `secrets.enc` 存在，文件字节中不含 Key A / Key B 明文。
4. 设置 `story_analysis` 模型角色指向 Provider A。
5. 关闭并重启应用：两个 Provider 的 Key 仍可用，模型角色仍为 `{ providerId: A, model: "gpt-a" }`。
6. 删除 Provider B：Provider A 及其 Key 保留。
7. 轮换 Provider A 的 Key：文件中不出现新 Key 明文；再次重启后 `hasKey` 仍为 `true`，模型角色仍保留。

AI 请求链路：

- `e2e/p0-business.spec.ts` 中“发现模型、连接测试、真实推理”通过；
- “真实导出”通过；
- `tests/provider-adapter.test.ts` 4/4 通过（本地 HTTP Provider 的模型列表与推理）。

## 8. DNS SSRF 残余风险

本轮已解决“域名解析到内网 IP”的主要缺口，但仍存在以下边界：

1. **本地 DNS / hosts 被篡改**：应用只信任系统解析结果。若攻击者已能修改本机 hosts 或 DNS，属于本地信任边界失守。
2. **系统级代理 / TLS 中间人**：Node `http/https` 默认不读取系统代理；若外部强制透明代理或本机根证书被控制，应用无法完全防御。
3. **无域名白名单**：当前允许任意公网 HTTPS 域名。若产品希望进一步收紧，可增加 Provider 域名白名单或管理员策略。
4. **解析后到连接前的系统层变化**：地址钉死消除了应用层重复解析，但无法覆盖操作系统网络栈被篡改的情况。
5. **未测试多平台**：Windows 已验证；macOS/Linux 的 DNS 行为、`safeStorage`、rename 语义未实测。

## 9. secret-store 与事务残余风险

1. `secret-store` 是读-改-写，没有跨进程文件锁；同一应用多实例并发写可能丢失更新。当前应用为单实例模式，风险有限但未形式化验证。
2. Windows 上 `0o600` 不会按 POSIX 权限生效；内容由 DPAPI 保护，文件 ACL 继承用户目录。
3. `secrets.enc` 损坏时 `providers:list` 会 fail-closed 抛错。安全性正确，但 UI 需要明确提示“密钥文件损坏，请勿覆盖并联系支持”，否则用户可能误以为应用故障。
4. Provider 记录（SQLite）与密钥文件（加密文件）不是同一事务。当前是补偿式回滚，进程在两次写入之间崩溃仍可能产生孤儿密钥或孤儿记录，需要后续对账/恢复策略。
5. IPC 守卫覆盖全部 `ipcMain.handle`，但未增加 `will-navigate` 导航限制；外部页面即使能替换界面也无法调用 IPC，但 UI 层钓鱼风险仍属独立议题。
6. `BrowserWindow` 仍为 `sandbox: false`（preload 需要 Node 能力），本轮未改变该架构。

## 10. 未执行项

以下项目未执行，不能视为通过：

- `npm run release:ui-smoke`
- `npm run release:asr-smoke`
- `npm run media:regression`
- macOS / Linux 打包与 `safeStorage` 验证
- 使用真实第三方公网 Provider 与真实计费 Key 的在线请求（回归使用本地 HTTP Provider，避免产生外部费用与密钥外泄）
- 安装版实例的 IPC 安全用例（安装冒烟验证了安装/启动/数据库，IPC 用例在 `win-unpacked` 打包产物上完成）
- PR 合并、push、创建合并提交

## 11. 当前仓库状态

`E:\chatgpt workspace\MUXI\muxi-v3-security-review`：

- 分支：`codex/security-integration`
- `HEAD`：`cfa1da5`（本地快照）
- `MERGE_HEAD`：`a81e997`（PR head）
- 所有合并结果与新增测试已 `git add`
- **未 commit**，等待用户确认后再决定是否提交/推送/开新 PR

用户主工作区 `E:\chatgpt workspace\MUXI\muxi-v3` 的未提交改动保持原样，未被覆盖或 reset。
