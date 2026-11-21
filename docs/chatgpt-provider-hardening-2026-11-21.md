# MUXI Provider 安全与可靠性加固交接（2026-11-21）

## 本轮目标

在既有 Provider SSRF 防护上补齐 IPv6 特殊用途地址范围，并把 DNS 解析纳入请求超时预算，避免 Provider 域名解析阶段无限等待；同时限制多次重试叠加后的最长请求耗时。

## 本轮代码改动

### 1. `src/main/ai/provider-adapter.ts`

- IPv6 拦截范围增加 `2001::/23`（覆盖 IETF 协议分配等特殊用途地址段），不再只拦截 `2001::/32`。
- 增加对 `64:ff9b:1::/48` NAT64 特殊用途前缀的拒绝。
- DNS 解析与实际 HTTP(S) 请求共享单次请求超时：DNS 若在配置超时内没有完成，返回 `timeout`，不会无限等解析。
- 实际网络请求使用 DNS 阶段剩余的时间，不会在 DNS 结束后重新获得完整超时。
- 为 `/models` 与 `/chat/completions` 增加总请求时间预算：重试次数与单次超时相乘后仍受 300 秒硬上限约束。
- 响应体超过上限时停止重试，避免重复下载超大响应。

### 2. `tests/provider-adapter-security.test.ts`

- 增加 `2001:1::1`、`2001:2::1`、`2001:10::1`、`2001:20::1` 等 IPv6 特殊用途地址回归样例。
- 增加 `64:ff9b:1::1` NAT64 特殊用途前缀回归样例。
- 增加 DNS 永不返回时，Provider 请求仍能按配置超时失败的测试。
- 测试清理阶段恢复真实计时器，避免 fake timers 影响同文件其他用例。

## 本轮提交

- `3cf1567` — `fix(security): bound provider DNS and request timeouts`
- `d1d45fa` — `test(security): cover IPv6 special ranges and DNS timeout`
- `9a042ba` — `test: restore real timers after DNS timeout case`

分支：`feature/muxi-commercial-upgrade-2026-11-21`

## 验证状态与限制

- 已通过 GitHub 回读确认修改文件与测试文件更新到了目标分支。
- **本轮未在本机执行测试、TypeScript 检查或构建**。不能据此宣称测试通过。
- 尚未用外部真实 Provider 做联网验证；也没有验证所有 IANA IPv6 特殊用途前缀。当前改动是针对已识别遗漏的加固，不代表 SSRF 风险已被证明完全消除。
- 未改动数据库 schema、Provider 设置字段、密钥数据或发行版本号；未生成安装包。

## 给本地 Agent 的提示词（可直接复制）

你现在接手 MUXI v3 的 Provider 安全加固验证。仓库是 `jfxb666/muxi-v3`，目标分支 `feature/muxi-commercial-upgrade-2026-11-21`。请先 `git fetch origin`，切换到目标分支并 fast-forward 到远端最新提交。不要切换到 main，不要 rebase/force-push，不要合并 PR #1/#2。

本轮提交包括：
- `3cf1567`：Provider IPv6 特殊用途地址范围、DNS 超时和总请求预算；
- `d1d45fa`、`9a042ba`：对应安全回归测试与计时器清理。

请按以下顺序完成：
1. 检查 `git status`，保护本地未提交改动；检查从本地 HEAD 到远端 HEAD 的 diff。
2. 重点审查 `src/main/ai/provider-adapter.ts`：IPv6 前缀匹配、DNS Promise 超时竞争、请求剩余时间计算、AbortController 清理、重试预算是否存在竞态或资源泄漏。
3. 运行 `npm run typecheck`。
4. 运行 `npm test -- tests/provider-adapter-security.test.ts`。
5. 运行完整 `npm test`。
6. 运行 `npm run build`。
7. 如果发现问题，先写出复现条件，再做最小修复并增加回归测试。不要为了通过测试而删掉安全断言。
8. 对真实 Provider 联网验证，只能使用项目已有的、用户明确配置的 Provider 和 API Key；不要输出或记录密钥，不要擅自创建收费请求，不要把本地 DNS mock 单测描述成真实 Provider 验证。
9. 完成后回报每条命令的实际退出码、失败日志摘要、实际测试数量，以及未验证的事项。没有运行的命令必须标记“未运行”。

边界：不改业务默认模型、不改数据库结构、不迁移或覆盖用户 API Key、不改变发布版本号；不推送 main、不强推分支、不合并 PR #1/#2、不发布 Release。下一阶段仍需独立评估 Provider POST 重试的幂等性与重复计费风险、完整 IANA 特殊用途地址清单、密钥恢复流程和发布资产一致性。
