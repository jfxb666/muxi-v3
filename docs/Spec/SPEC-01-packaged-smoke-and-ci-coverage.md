# SPEC-01 — 恢复打包冒烟，并让 CI 覆盖当前工作分支

- 状态：`PASS`
- 日期：2026-11-28
- 证据：`docs/acceptance/2026-11-28-spec-01/`

## 背景

`e2e/packaged-ipc.spec.ts` 全红（4/4），`packaged Windows build` 这个门禁形同不存在。定位后发现两件事叠在一起：

1. **环境问题**：本机 `ELECTRON_RUN_AS_NODE=1`，`electron.launch` 启动的 `MUXI.exe` 退化成纯 Node，报 `bad option: --remote-debugging-port=0`（exit 9）。清掉该变量后 3 passed / 1 failed。
2. **用例过期**：剩下那 1 个失败断言 `0/6 已配置`，而 `12c17b5` 已把 UI 改成 `{configuredCount}/{roles.length}`——页面上只展示当前 tab 的 3 个角色，所以正确文案是 `0/3`。

CI 触发条件也只写了 `feat/muxi-product-alignment-v1`（push）和 `feat/agent-workbench-v0.3`（PR），当前分支 `fix/muxi-review-remediations-v1` 的 5 个提交零覆盖。

## 范围（做）

1. `e2e/packaged-ipc.spec.ts`：`0/6` → `0/3`，并在切到「开发工程师」tab 后增加一条断言，锁定"计数按当前 tab 的角色列表"这一契约。
2. `.github/workflows/ci.yml`：push / pull_request 的 branches 各加 `main`、`feat/**`、`fix/**`、`codex/**`，并用注释写明理由（用前缀而不是单分支名，避免下个修 bug 分支又零覆盖）。

## 不做

- 不改 UI 的角色计数逻辑（`12c17b5` 的方向是对的，错的是过期用例）。
- 不改打包配置、不加新 CI 步骤。

## 验收标准

| # | 标准 | 结果 |
| --- | --- | --- |
| 1 | `npm run typecheck` exit 0 | `PASS` |
| 2 | `npm test` 全过（476 用例） | `PASS` |
| 3 | `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` 4 passed | `PASS`（11.8s） |
| 4 | CI YAML 可解析且分支列表符合预期 | `PASS`（js-yaml 解析核对） |
| 5 | 新 CI 触发在真实 CI 上跑过 | `NOT RUN`（本机无网络，见审计报告 §2.3） |

## 变更记录

- 2026-11-28：创建并完成；4 项 PASS、CI 实跑 `NOT RUN`。
