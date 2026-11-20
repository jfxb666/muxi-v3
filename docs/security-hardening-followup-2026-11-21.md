# MUXI 安全整改后续验证报告

日期：2026-11-21

## 1. 分支说明

本分支 `security/ipc-dns-followup-2026-11-21` 从 PR #1 head `a81e997` 创建，只包含安全整改、回归修复与测试，不包含本地未发布的 P0-B、预算、自动更新等 WIP 改动。

目标：

- 替代原 PR #1 成为可合并的安全整改 PR。
- 保留原 PR 的 secret-store、Provider 补偿、URL 校验、重定向阻断等改动。
- 修复原 PR 会破坏未打包 Electron 启动的 IPC 回归。
- 补齐 DNS 解析到内网 IP 的 SSRF 缺口。

原 PR #1 保持不合并；本分支 PR 将注明 supersedes #1。

## 2. 原 PR 审查发现

### P0：未打包启动方式下所有 IPC 被拒绝

原守卫在 `app.isPackaged === false` 时强制要求 `VITE_DEV_SERVER_URL`。但项目 E2E 和 `npm run electron:start` 使用 `electron dist/main/index.js`，既未打包也没有 dev server URL，导致所有 IPC 调用被拒绝，首次启动向导无法继续。

此外该模式下 `app.getAppPath()` 实际是 `dist/main`，原逻辑计算的 `appPath/dist/renderer/index.html` 并不存在。

### P0：DNS SSRF 未解决

原实现只校验 URL 字面量，域名仍可解析到 `127.0.0.1` 或内网地址。原 PR 文档也已明确把该项列为未解决。

### P2：Frame 身份比较不够稳健

原实现使用 `event.senderFrame !== event.sender.mainFrame` 的对象身份比较，跨 Electron 版本可靠性不足。

## 3. 本分支修复

### IPC 来源校验

新增 `src/main/ipc/trusted-sender.ts`：

- 校验发送者属于存活的应用 `BrowserWindow`。
- 校验 `senderFrame` 是主 Frame：`parent === null`，且 `processId` / `routingId` 与 `mainFrame` 一致。
- 接受以下渲染页来源：
  - 打包：`appPath/dist/renderer/index.html`；
  - `electron dist/main/index.js`：`appPath/../renderer/index.html`；
  - 模块相对布局：`dist/main/ipc/../../renderer/index.html`；
  - 配置了 `VITE_DEV_SERVER_URL` 时的同协议同 origin 页面。

`register-ipc.ts` 保留原 PR 的 `secureHandle` 机制，但将本地守卫替换为 `assertTrustedIpcSender`。当前共 72 个 `ipcMain.handle` 通道，全部通过 `secureHandle` 注册；没有其他 `ipcMain.on` 入站通道。

### DNS SSRF 防护

`provider-adapter.ts` 改为：

- `dns.lookup(host, { all: true, verbatim: true })` 解析全部 A/AAAA。
- 任一解析结果属于私有、回环、链路本地、CGNAT、保留、文档、组播、ULA、IPv4-mapped、NAT64、6to4、Teredo 等范围即拒绝。
- 使用自定义 `lookup` 将实际 socket 连接钉死到已校验地址，消除 DNS rebinding / TOCTOU。
- HTTP 仅允许 localhost，且 localhost 解析结果必须全部是回环地址。
- 禁止 3xx 重定向，避免 API Key 被转发。
- 响应体上限 5 MB，超时 5s–300s，重试上限 5 次。
- 不向渲染进程返回原始响应体或底层网络异常文本。

### 其他

- `package.json` 增加 npm 11.16 `allowScripts` 白名单：`electron@35.7.5`、`electron-winstaller@5.4.0`、`esbuild@0.25.12`。
- 保留原 PR 的 `secret-store.ts` fail-closed、1 MB 上限、原子写入、原型链防护。
- 保留原 PR 的 Provider create/update/delete 密钥补偿回滚。

## 4. 新增测试

- `tests/ipc-sender.test.ts`（7）
- `tests/secret-store.test.ts`（6）
- `tests/provider-adapter-security.test.ts`（11）
- `tests/provider-service-security.test.ts`（3）
- `e2e/packaged-ipc.spec.ts`（2）
  - 打包版 IPC 信任与外部页面拒绝；
  - Provider Key 加密持久化、重启可用、列表不泄露、轮换/删除不影响其他 Key、模型角色保留。

## 5. 实际执行结果

环境：Windows 10 19045，Node `v26.3.0`，npm `11.16.0`。

| 命令 | 结果 |
| --- | --- |
| `npm ci` | 通过，447 packages |
| `npm run typecheck` | 通过 |
| `npm test` | 通过：22 test files / **100 tests passed** |
| `npm run build` | 通过：2160 modules |
| `npm run e2e` | 通过：**7 passed / 2 skipped**（打包专项在未打包时按设计跳过） |
| `npx playwright test e2e/packaged-ipc.spec.ts` | 通过：**2 passed** |
| `npm run dist` | 通过：生成 `out/MUXI-Setup-0.1.0.exe` |
| `npm run release:smoke` | 通过：schema v8，integrity ok，whisper 资源齐全 |
| `npm run release:install-smoke` | 通过：安装/卸载 exit 0，schema v8，integrity ok |

产物：

- `out/MUXI-Setup-0.1.0.exe`：232,346,781 bytes
- `out/win-unpacked/MUXI.exe`：201,233,920 bytes
- 未配置代码签名，签名状态 `NotSigned`

依赖：

- `npm audit --omit=dev`：生产依赖 0 漏洞。
- 开发依赖仍有 npm audit 告警，本轮未升级。

环境注记：npm 11.16 默认拦截 install scripts；已加入 `allowScripts`。本机 Node 26 下 Electron 35 postinstall 仍未完整解压二进制，本次验证使用 Electron 官方缓存 zip 手动解压。建议后续固定 Node LTS 并在 CI 固化。

## 6. Windows 打包版 IPC 实测

运行时：

```text
app.getAppPath() = ...\out\win-unpacked\resources\app.asar
renderer URL      = file:///.../resources/app.asar/dist/renderer/index.html
app.isPackaged    = true
mainFrame.parent  = null
```

受信任页面：

- `system.health`、`system.dbPath`、`providers.list` 均返回 `ok: true`；
- 首次向导“下一步”可正常启用。

不受信任页面：

- 新建第二个 `BrowserWindow`，使用同一 preload，加载临时目录的 `foreign.html`；
- 调用 IPC 被拒绝：`拒绝来自非受信任页面的 IPC 调用`。

## 7. Provider / Key / 模型角色回归

打包版测试实际执行：

1. 创建 Provider A / B，分别写入不同 Key。
2. `providers.list` 不返回明文 Key 或密钥字段。
3. `secrets.enc` 文件字节中不含明文 Key。
4. 设置 `story_analysis` 模型角色。
5. 重启后 Key 仍可用、模型角色保留。
6. 删除 Provider B 不影响 A 的 Key。
7. 轮换 A 的 Key 后再次重启，Key 与角色仍保留。

AI 请求：

- `provider-adapter-security.test.ts` 使用真实本地 HTTP Server 完成 `chatCompletion`，返回 `secure-ok`；
- 重定向、无效 JSON、DNS 解析到内网等失败场景均按预期拒绝且不泄露原文。

## 8. 残余风险

1. 本机 hosts / DNS 被篡改、系统代理或根证书被控制，属于本地信任边界外。
2. 未配置 Provider 域名白名单。
3. `secret-store` 是读-改-写，无跨进程锁；Windows `0o600` 不生效（依赖 DPAPI）。
4. Provider SQLite 记录与密钥文件不是同一事务，仍是补偿式一致性。
5. 密钥文件损坏时 fail-closed 会让 `providers:list` 报错，UI 提示仍需产品化。
6. 未增加 `will-navigate` 导航限制；外部页面无法调用 IPC，但 UI 钓鱼风险属独立议题。
7. `BrowserWindow` 仍为 `sandbox: false`，本轮未改变架构。

## 9. 未执行项

- `npm run release:ui-smoke`
- `npm run release:asr-smoke`
- `npm run media:regression`
- macOS / Linux 打包与 `safeStorage` 验证
- 真实第三方公网 Provider 的在线请求（回归使用本地 HTTP Provider，避免产生费用与密钥外泄）
- 安装版实例的 IPC 专项用例（IPC 用例在 `win-unpacked` 打包产物上完成；安装冒烟验证了安装/启动/数据库）
