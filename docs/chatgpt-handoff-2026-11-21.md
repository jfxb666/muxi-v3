# MUXI v3 × ChatGPT 交接说明（2026-11-21）

> **给浏览器版 ChatGPT 的第一份事实文档。**
> 配套审查提示词：`docs/chatgpt-review-prompt-2026-11-21.md`
> 交互式开发协议：`docs/chatgpt-interactive-prompt-2026-11-21.md`

这份文档只写仓库里能核对的事实。它既不是路线图，也不是“全部完成”的宣告。ChatGPT 应先在 GitHub 上核对分支、提交、Release 与文件内容，再给判断。

---

## 0. 先核对仓库，避免看错目录

正确仓库：

```text
E:\chatgpt workspace\MUXI\muxi-v3
```

当前事实（2026-11-21）：

| 项目 | 值 |
| --- | --- |
| GitHub 仓库 | <https://github.com/jfxb666/muxi-v3>（私有） |
| 开发分支 | `feature/muxi-commercial-upgrade-2026-11-21` |
| 分支 HEAD | `73f9c05d0f5d3cbc4df704d58f77118da191b9fb`（本文档提交前的 HEAD；提交本文档后会再前进一个纯文档提交） |
| 最新版本 | `0.1.3` |
| 版本提交 | `cc572fd913e9b4e30b0c48262e3f108e6891dbd9` |
| 标签 | `v0.1.3` → `cc572fd` |
| Release | <https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.3> |
| 工作区 | 干净，无已修改、已暂存或未跟踪文件 |
| 与远端 | 本地 HEAD 与 `origin/feature/muxi-commercial-upgrade-2026-11-21` 完全一致 |

**父目录不是本项目。** `E:\chatgpt workspace\MUXI` 是另一个空 Git 仓库（`No commits yet on master`，没有 remote），里面放了参考包和多个 checkout。它显示 `?? muxi-v3/`、`?? docs/` 不代表项目有未提交改动。

**默认分支不是开发分支。** `origin/main` 当前是 `b4c6f0d`，落后功能分支 **36 个提交**。ChatGPT 如果只看 `main`，会误判“代码没提交”或“功能不存在”。请显式选择 `feature/muxi-commercial-upgrade-2026-11-21`。

**HEAD 核对标准：** 本文档写入时 HEAD 是 `73f9c05`；提交本文档与审查提示词后，HEAD 会再前进一个纯文档提交。不要用固定 SHA 判断“工作区有改动”，应判断本地 `git rev-parse HEAD` 是否与远端功能分支完全一致，且不早于 `73f9c05`。

核对命令：

```powershell
cd "E:\chatgpt workspace\MUXI\muxi-v3"
git status --porcelain=v1 --untracked-files=all   # 期望：无输出
git rev-parse HEAD                                # 记录当前 HEAD；不应早于 73f9c05...
git ls-remote origin refs/heads/feature/muxi-commercial-upgrade-2026-11-21
git rev-parse "v0.1.3^{commit}"                    # 期望：cc572fd...
```

---

## 1. 一句话现状

MUXI v3 的阶段 1（业务闭环与可靠性）和阶段 2（全局设计系统与可访问外壳）已完成代码级验收；安全整改代码已进入升级分支并通过本地验证；`v0.1.3` 已打包、冒烟并发布。下一阶段是逐页审计六个核心工作区的加载、空状态、错误恢复、禁用条件和操作反馈。

---

## 2. 本次交接覆盖的工作

### 2.1 阶段 1：业务闭环与数据可靠性

已提交并验证的代表性修复：

- QA、人工批准与导出绑定，旧的失效批准不能复用；导出使用原子替换，失败不覆盖既有目标文件。
- 项目目录支持 `available / empty / missing / not_directory / unreadable` 状态；目录失效后可重新选择目录、校验路径并重新扫描，历史素材记录保留。
- 扫描支持取消与失败后重试；素材重检失败会记录真实错误，不伪造可用状态。
- 应用重启后恢复中断任务；QA 阶段禁止暂停/取消；暂停/取消同步片段状态；恢复前校验批次、分段、证据与素材。
- 组合编排与版本恢复强制 `review_status = 'approved'`；待审/驳回片段不能保存或进入渲染。
- Provider 模型角色返回真实就绪状态；缺少密钥时 AI 分析被明确阻断。
- 证据状态统一白名单；审核页区分“有自动证据”和“人工候选”。
- 导出过程改为不确定进度，不再显示硬编码 55%。
- 备份、恢复、诊断导出在权限不足、磁盘满、路径非法、清单损坏、快照损坏、备份不完整时返回可操作中文原因，并清理半成品。

阶段 1 报告：`docs/commercial-upgrade-phase1-integrity-2026-11-21.md`

### 2.2 安全整改接收（PR #1）

已接收并审查 `security/auth-hardening-2026-11`（PR #1，5 files，+402/-194）。**PR 本身未合并**，整改代码已进入升级分支基线。

审查中发现并修复：

- PR 的 IPC 守卫会误杀 `electron dist/main/index.js` 启动方式，导致 E2E 和本地启动的所有 IPC 被拒绝。
- PR 只保护了部分 IPC 通道；当前 93 个 `ipcMain.handle` 已统一经过受信任发送者校验，其他入站 IPC 注册方式为 0。
- Frame 身份比较改为校验主 Frame，并比较 `processId` / `routingId`。
- DNS SSRF 缺口：先解析全部 A/AAAA，任一地址落入私有、回环、链路本地、保留、文档、组播、CGNAT、ULA 等范围即拒绝；再把实际 socket 连接钉死到已校验地址，阻断 DNS rebinding；禁止 3xx，限制响应体 5 MB，限制超时/重试，错误脱敏。

保留的原有能力：

- Provider 的模型列表/刷新、连接测试、模型推理测试、错误码、`provider_models` 持久化。
- API Key 加密持久化、重启可用、列表不泄露明文、删除/轮换不影响其他 Key。
- 模型角色配置与真实 AI 请求链路。

当前 Electron 主窗口已启用：

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；
- `setWindowOpenHandler` 拒绝新窗口；
- `will-navigate` 导航守卫；
- 全部 IPC handler 校验来源。

安全报告：`docs/security-integration-report-2026-11-21.md`

### 2.3 阶段 2：全局设计系统与可访问外壳

已提交 `20120c9`：

- 设计 Token：字体与字号阶梯、4–32px 间距、28/34/40px 控件高度、圆角、玻璃层级、阴影、焦点环、语义色、动效、z-index。
- 新组件：`Button`、`IconButton`、`Dialog`、`Skeleton`。
- `Dialog`：Portal、`role="dialog"`、`aria-modal`、标题关联、Escape、遮罩关闭、焦点恢复。
- AppShell：“跳到主要内容”入口；折叠导航可访问名称；≤1200px 小幕助手右侧抽屉、遮罩、Escape、`aria-expanded` / `aria-controls`。
- 首次启动向导、视频预览、项目总览加载态接入统一组件；项目读取改为骨架屏。
- 六页在 1440×900 与 1120×720 下均无横向溢出；截图已重新生成。

阶段 2 报告：`docs/commercial-upgrade-phase2-design-system-2026-11-21.md`

### 2.4 提交、版本与发布

| 提交 | 内容 |
| --- | --- |
| `20120c9` | 阶段 2 设计系统与可访问外壳；E2E 增至 19/19 |
| `d3b9528` | 交互式提示词更新到阶段 2 完成 |
| `cc572fd` | 升级到 `0.1.3`，写入发行说明；标签 `v0.1.3` 指向此提交 |
| `73f9c05` | `v0.1.3` 发布验证报告与提示词版本更新 |

`v0.1.3` Release 资产：

| 资产 | 大小 | 状态 / 摘要 |
| --- | --- | --- |
| `MUXI-Setup-0.1.3.exe` | 232,709,713 bytes | `uploaded`；SHA-256 `97DE9AF5EDDD6A5650B7332DCEB891274511DBE8D90726FDE23C74223C3E40B2` |
| `latest.yml` | 337 bytes | `uploaded`；version `0.1.3` |
| `MUXI-Setup-0.1.3.exe.blockmap` | 244,365 bytes | `uploaded` |

首次上传安装包时 GitHub 返回 HTTP 408；草稿保留了另外两个资产，重传安装包后发布成功。`v0.1.2` 未被覆盖，仍指向 `ff9dd3a`。

发布报告：`docs/release-v0.1.3-verification-2026-11-21.md`

---

## 3. 真实测试证据

### 3.1 应用代码（树 `20120c9`）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | 通过，36 个测试文件 / 188 个测试 |
| `npm run build` | 通过，Vite 2162 modules |
| `npm run e2e` | 通过，19/19，约 5.3 分钟 |

E2E 覆盖的真实链路包括：打包态 IPC、导航拦截、首次启动、六页截图、目录修复、真实导出、Provider Key 持久化，以及阶段 2 新增的窄窗无溢出、折叠导航可访问名称、跳转主内容焦点、助手抽屉与 Escape 关闭。

### 3.2 发布产物（版本提交 `cc572fd`）

| 命令 | 结果 |
| --- | --- |
| `npm run dist` | 通过，生成 NSIS 安装包、`latest.yml`、`.blockmap` |
| `npm run release:smoke` | 通过，schema v11，11 条迁移，`integrity = ok`，ASR 资源齐全，`signature = NotSigned` |
| `npm run release:install-smoke` | 通过，安装/卸载退出码 0，schema v11，`integrity = ok` |

### 3.3 证据归属

- `typecheck` / `test` / `build` / `e2e` 在 `20120c9` 的代码树上执行。
- `dist` / 发布冒烟 / 安装冒烟在 `cc572fd` 的产物上执行。
- 版本提交只改版本号、版本显示与发行说明，没有改业务逻辑。
- 文档提交 `73f9c05` 没有重跑构建和 E2E，不能把文档提交当成新的测试证据。

---

## 4. 关键文件地图

| 领域 | 文件 |
| --- | --- |
| IPC 来源校验 | `src/main/ipc/trusted-sender.ts` |
| IPC 注册与风控包装 | `src/main/ipc/register-ipc.ts` |
| Provider 网络与 DNS SSRF 防护 | `src/main/ai/provider-adapter.ts` |
| Provider 密钥与模型角色 | `src/main/services/provider-service.ts` |
| 密钥文件存储 | `src/main/services/secret-store.ts` |
| 主窗口安全 | `src/main/index.ts` |
| 设计 Token | `src/renderer/src/styles/theme.css` |
| 基础组件 | `src/renderer/src/components/ui.tsx` |
| 应用外壳 | `src/renderer/src/components/AppShell.tsx` |
| 六页视觉 E2E | `e2e/p0b-visual.spec.ts` |
| 打包态 IPC E2E | `e2e/packaged-ipc.spec.ts` |

六个核心页面：

| 页面 | 路由 |
| --- | --- |
| 项目总览 | `/projects` |
| 素材管理 | `/project/:id/assets` |
| AI 识别 | `/project/:id/analysis` |
| 高光审核 | `/project/:id/candidates` |
| 组合编排 | `/project/:id/composition` |
| 导出成片 | `/project/:id/export` |

辅助页面必须保持可达：`/clips`、`/renders`、`/tasks`、`/batches`、`/reports`、`/settings`。

---

## 5. 已验证与未验证

### 已验证

- 业务闭环：项目 → 扫描 → 素材 → 分析 → 候选 → 审核 → 组合 → 渲染 → QA → 批准 → 导出。
- Provider、API Key 加密持久化、模型角色重启保留、真实 AI 请求链路。
- Windows `win-unpacked` 打包态 IPC：受信任页面可用，外部页面被拒绝。
- Windows NSIS 安装、启动、数据库迁移、卸载。
- 六页真实 Electron 截图与窄窗无横向溢出。

### 未验证，不得写成通过

- 干净 Windows 10/11 机器安装/卸载验收。
- 代码签名与 SmartScreen 声誉。
- `v0.1.2 → v0.1.3` 自动更新端到端验收。
- `release:ui-smoke`、`release:asr-smoke`。
- `media:regression` 阶段 1 重跑。
- 正式 WCAG 2.1 AA 审计。
- Windows 125% / 150% / 200% 缩放与超宽屏。
- macOS / Linux 打包、`safeStorage`、DNS 行为。
- 真实第三方公网 Provider 与真实计费 Key 的在线请求。
- PR #1/#2 合并（按要求未合并）。

---

## 6. 剩余风险

### 安全

- DNS 解析到内网的主要缺口已修复，但仍信任本机 DNS/hosts；本机解析器被篡改超出应用防护边界。
- Node `http/https` 默认不读取系统代理；透明代理或本机根证书被控制时，无法完全防御。
- 没有 Provider 域名白名单，当前允许任意公网 HTTPS 域名。
- `secret-store` 是读-改-写，没有跨进程文件锁；当前单实例模式风险有限，但未形式化验证。
- SQLite Provider 记录与加密密钥文件不是同一事务，崩溃窗口仍可能留下孤儿密钥或孤儿记录。
- 未做 macOS/Linux 安全行为验证。

### 发布

- 安装包未签名；用户会看到未知发布者提示。
- 发布上传对网络稳定性敏感；本次 HTTP 408 是人工重传恢复，脚本尚未内置自动重试。
- 自动更新依赖私有仓库 Token；未做真实升级验收。

### 产品与体验

- 阶段 2 只建立设计系统与外壳，没有逐页完成加载、空状态、错误恢复、禁用条件和操作反馈审计。
- Toast 样式已有，但未接全局通知中心；页面仍以内联提示为主。
- OCR 与画面语义理解未实现；ASR 不等于视觉理解。
- 导出以 MP4 流复制为主，无通用转码、多规格、批量导出、断点续传。

---

## 7. 请 ChatGPT 重点检查什么

请按“先核验、再挑错、后建议”的顺序：

1. **事实核验**：分支、HEAD、标签、Release、版本号、工作区是否与本文一致。
2. **安全复核**：`trusted-sender.ts`、`register-ipc.ts`、`provider-adapter.ts`、`provider-service.ts`、`secret-store.ts` 是否仍有绕过、TOCTOU、错误处理或密钥泄露风险。
3. **DNS SSRF 复核**：地址钉死是否覆盖 IPv4/IPv6、重定向、重试和代理边界；是否应增加域名白名单或解析器策略。
4. **功能回归**：Provider 模型列表、连接测试、模型推理、API Key 生命周期、模型角色是否被安全逻辑破坏。
5. **阶段 2 质量**：设计 Token 是否真正统一、组件是否有可访问性缺口、窄窗抽屉与焦点管理是否完整。
6. **发布工程**：`v0.1.3` 资产、`latest.yml`、版本提交与标签是否一致；发布脚本是否应加入重试与校验。
7. **测试缺口**：现有 188 项单元测试与 19 项 E2E 没覆盖哪些高风险路径。
8. **阶段 3 切入口**：六个页面中，哪一个页面的状态体验最值得先修，为什么。

不要只复述本文。请指出本文可能过于乐观、遗漏或无法证实的地方。

---

## 8. 下一阶段建议

进入阶段 3：逐页审计并改善六个核心工作区。

建议顺序：

1. 导出成片：错误、门禁、禁用条件、失败恢复最影响数据安全。
2. 高光审核：审核动作与证据一致性。
3. 素材管理：扫描、缺失、重检、批量操作。
4. AI 识别：模型未就绪、请求失败、成本与隐私确认。
5. 组合编排：版本恢复、审核门禁、空片段池。
6. 项目总览：首次启动、目录失效、空项目。

每页只做可独立验收的一张小卡；保留既有 E2E 选择器与真实 IPC，不引入 Mock。

---

## 9. 审查提示词

可直接复制：`docs/chatgpt-review-prompt-2026-11-21.md`
