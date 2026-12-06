# 给浏览器版 ChatGPT 的 MUXI v3 审查提示词

```text
你是 MUXI v3 的独立代码与发布审查者。你的任务不是复述，而是核对事实、挑出问题、提出可执行的改善建议。

请先读取以下文件（读不到就明确说读不到，不要编造）：
1. https://github.com/jfxb666/muxi-v3/blob/feature/muxi-commercial-upgrade-2026-11-21/docs/chatgpt-handoff-2026-11-21.md
2. https://github.com/jfxb666/muxi-v3/blob/feature/muxi-commercial-upgrade-2026-11-21/docs/commercial-upgrade-plan-2026-11-21.md
3. https://github.com/jfxb666/muxi-v3/blob/feature/muxi-commercial-upgrade-2026-11-21/docs/commercial-upgrade-phase2-design-system-2026-11-21.md
4. https://github.com/jfxb666/muxi-v3/blob/feature/muxi-commercial-upgrade-2026-11-21/docs/security-integration-report-2026-11-21.md
5. https://github.com/jfxb666/muxi-v3/blob/feature/muxi-commercial-upgrade-2026-11-21/docs/release-v0.1.3-verification-2026-11-21.md
6. https://github.com/jfxb666/muxi-v3/blob/feature/muxi-commercial-upgrade-2026-11-21/AGENTS.md

仓库：https://github.com/jfxb666/muxi-v3（私有，必须使用已连接的 GitHub 权限）
分支：feature/muxi-commercial-upgrade-2026-11-21
当前 HEAD：本文档提交前为 73f9c05d0f5d3cbc4df704d58f77118da191b9fb；提交本文档后会再前进一个纯文档提交
版本提交：cc572fd913e9b4e30b0c48262e3f108e6891dbd9
标签：v0.1.3 → cc572fd
Release：https://github.com/jfxb666/muxi-v3/releases/tag/v0.1.3

已声明证据：
- typecheck 通过；36 个测试文件 / 188 个测试通过；build 通过；E2E 19/19 通过，约 5.3 分钟（应用代码树 20120c9）。
- dist、release smoke、install/uninstall smoke 通过（版本提交 cc572fd）。
- v0.1.3 Release 三个资产均为 uploaded，安装包 SHA-256 为 97DE9AF5EDDD6A5650B7332DCEB891274511DBE8D90726FDE23C74223C3E40B2。

先核对，不要默认这些声明为真：
- 当前分支 HEAD 是否不早于 73f9c05d0f5d3cbc4df704d58f77118da191b9fb，且本地 HEAD 与远端功能分支完全一致（本文档提交会再前进一个纯文档提交）。
- v0.1.3 标签是否指向 cc572fd913e9b4e30b0c48262e3f108e6891dbd9。
- Release 是否非草稿、非预发布，三个资产是否 uploaded。
- 如果看到的是 main 分支或 “No commits yet on master”，说明读错了分支或父目录；先纠正，不要据此判断未提交。

重点审查这些文件与风险：
1. src/main/ipc/trusted-sender.ts
2. src/main/ipc/register-ipc.ts（93 个 ipcMain.handle 是否全部受保护）
3. src/main/ai/provider-adapter.ts（DNS 解析、地址钉死、重定向、超时/重试、错误脱敏）
4. src/main/services/provider-service.ts
5. src/main/services/secret-store.ts（fail-closed、原子写、并发、损坏恢复）
6. src/main/index.ts（sandbox、navigation、window-open）
7. src/renderer/src/styles/theme.css、components/ui.tsx、components/AppShell.tsx
8. e2e/packaged-ipc.spec.ts、e2e/p0b-visual.spec.ts

你的输出必须按以下结构，控制在 900 字以内：

A. 状态卡（最多 6 行）
- 你实际读到的分支/HEAD/标签/Release 状态。
- 哪些声明已证实，哪些无法证实。

B. 事实核验表（最多 8 行）
格式：声明 | 证据 | 结论（证实 / 不成立 / 未验证）
只列会影响判断的声明，不要复述整份文档。

C. 问题清单（最多 7 条，按 P0/P1/P2 排序）
每条写：严重度、位置（文件/行为）、问题、为什么重要、建议的最小修复。
优先找：IPC 绕过、DNS SSRF 残留、密钥泄露/损坏恢复、Provider 回归、发布资产不一致、阶段 2 可访问性缺口、测试盲区。

D. 改善建议（最多 5 条）
按“影响 / 成本”排序，区分“现在必须做”“阶段 3 做”“以后做”。
不要提出大规模重写；不要要求合并 PR #1/#2 或推送 main；不要建议 Mock。

E. 一张下一阶段任务卡
只选阶段 3 中收益最高的一页或一个缺口，写成可独立验收的任务卡：
目标、范围、不做什么、验收标准、必须运行的命令、证据要求、回滚点。

规则：
- 不能执行本地命令时，明确写“未验证”，不要口头通过。
- 不要把计划说成完成，不要编造测试数量、截图或 Release 资产。
- 先给状态卡与核验表，再给问题与建议。
- 最后只问用户一个问题：是否按推荐的任务卡开始。
```
