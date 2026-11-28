# SPEC-01b — 把 e2e 纳入 typecheck，修掉暴露出的存量类型缺陷

- 状态：`PASS`
- 日期：2026-11-28
- 证据：`docs/acceptance/2026-11-28-spec-01b/`
- 前序：`SPEC-01`

## 背景

`tsconfig.json` 的 `include` 只有 `["src", "tests"]`，`e2e/` 一直不在类型检查范围内。Playwright 用 esbuild 转译、不做类型检查，所以 e2e 里的类型错误永远不会被 `npm run typecheck` 或 CI 发现。

用探针配置单独检查 `e2e/`，一次照出 **10 个错误、遍布 9 个文件**（8 处 `node:sqlite` 绑定参数、1 处 `HTMLElement | SVGElement` 赋值、1 处对 `Element` 取 `.title`）。

## 范围（做）

1. `tsconfig.json` 的 `include` 加 `e2e` —— 根因修复。
2. 7 个 spec 的 `runDb` / `queryDb` 参数类型从 `unknown[]` 改为本地别名 `SqlParam = null | number | bigint | string | NodeJS.ArrayBufferView`（`SQLInputValue` 在 `@types/node` 里没有 export，无法 import）。
3. `e2e/ui-semantics.spec.ts`：循环变量类型改为 `HTMLElement | SVGElement | null`。
4. `e2e/ux00-inventory.spec.ts`：`!button.title` → `!button.getAttribute("title")`。
5. 顺带修一处在全量回归中暴露的过期用例：`e2e/backup.spec.ts` 仍用 `page.on("dialog")` 等 `window.confirm`，而 C-01 已改成应用内确认弹窗，导致"恢复为新项目"只点了页面按钮、没点弹窗确认 → 现在补上弹窗内点击。

## 不做

- 不放宽任何 `tsconfig` 严格选项，不加 `@ts-expect-error`，不改任何测试断言表达的产品预期（backup 用例只是补上被漏掉的那次点击）。

## 验收标准

| # | 标准 | 结果 |
| --- | --- | --- |
| 1 | 探针 `tsc -p tmp-audit-2026-11-28/tsconfig.e2e-probe.json --noEmit` 0 错误 | `PASS`（10 → 0） |
| 2 | `npm run typecheck`（含 e2e）exit 0 | `PASS` |
| 3 | `npm test` 476 用例全过 | `PASS`（12.34s） |
| 4 | 被触及的 9 个 spec 运行时通过 | `PASS`（38 passed / 2.1m） |
| 5 | `e2e/backup.spec.ts` 恢复用例通过 | `PASS`（修复前 30s 超时失败 → 修复后 1 passed / 3.6s） |
| 6 | 全量 `npx playwright test`（32 spec） | 103 passed / 2 failed / 3 did not run；2 个失败均为环境原因（详见验收报告 §6 与追加说明） |

## 变更记录

- 2026-11-28：创建并完成。类型缺陷 10 → 0；补修 backup 过期用例；全量回归结果记入验收报告追加说明。
