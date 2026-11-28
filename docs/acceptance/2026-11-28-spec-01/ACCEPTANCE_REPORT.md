# SPEC-01 验收报告 · 恢复可信基线

- 任务：修打包冒烟断言 + 让 CI 覆盖当前分支
- 执行日期：2026-11-28
- 分支：`fix/muxi-review-remediations-v1`，起点 HEAD `6d8af50`（**未提交，工作区改动**）
- 方案：审计报告 §8 的**方案 A**（承认"按 tab 统计"，改测试而非改 UI）
- 状态词表：`PASS / FAIL / BLOCKED / NOT RUN`

---

## 1. 改了什么（2 个文件，均为最小改动）

### 1.1 `e2e/packaged-ipc.spec.ts`（+4 −1）

```diff
-    await expect(page.getByText("0/6 已配置", { exact: true })).toBeVisible();
+    // The badge counts the roles of the active tab (3 production / 3 developer), not all six at once.
+    await expect(page.getByText("0/3 已配置", { exact: true })).toBeVisible();

     await page.getByRole("tab", { name: "开发工程师" }).click();
     await expect(page.getByRole("heading", { name: "开发工程师", exact: true })).toBeVisible();
     await expect(page.getByRole("heading", { name: "本地开发工程师", exact: true })).toBeVisible();
+    await expect(page.getByText("0/3 已配置", { exact: true })).toBeVisible();
```

**为什么改测试而不是改 UI**：`AgentWorkbenchPage.tsx:75-76` 的 `roles = mode === "production" ? PRODUCTION : DEVELOPMENT` 是既定产品行为（一屏只显示当前 tab 的 3 个角色），`12c17b5` 把硬编码 `/6` 改成 `/{roles.length}` 是对**错文案的修正**。改回 `/6` 会让"只显示 3 个角色却声称 /6"的错误重现。新增的第二条断言（切到开发工程师 tab 后仍是 `0/3`）正是为了**锁定"按 tab 统计"这一契约**，防止将来又有人改回全局计数而测试仍然绿。

### 1.2 `.github/workflows/ci.yml`（+11）

```diff
 on:
   push:
     branches:
+      - main
       - feat/muxi-product-alignment-v1
+      - "feat/**"
+      - "fix/**"
+      - "codex/**"
   pull_request:
     branches:
+      - main
       - feat/agent-workbench-v0.3
+      - "feat/**"
+      - "fix/**"
+      - "codex/**"
```

**为什么用前缀而不是再写一个分支名**：只加 `fix/muxi-review-remediations-v1` 会立刻烂掉——下一个修 bug 的分支又会零覆盖。用 `feat/** / fix/** / codex/**` 覆盖项目的三条工作分支命名约定，并保留原有的两条显式分支（表达历史意图，不删任何现有触发）。

---

## 2. 验证结果（本机实测，日志见 `logs/`）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | **PASS** exit 0 |
| 单元测试 | `npm test` | **PASS** 76 文件 / **476 用例**（与基线一致，未下降） |
| 打包冒烟 | `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` | **PASS 4/4**（11.8s） |
| CI YAML 语法 | `js-yaml` 解析 | **PASS**（push/pr 分支数组解析正常） |
| 打包产物时效闸门 | spec 内 `beforeAll` 校验 asar mtime > dist/main mtime | **PASS**（未触发"请重新 pack"） |

**运行前置（重要，写进手册）**：本机跑打包 e2e 前必须清掉宿主注入的 `ELECTRON_RUN_AS_NODE`，否则 Electron 以纯 Node 启动，4 个用例会全部以 `bad option: --remote-debugging-port=0` / `exitCode=9` 失败——那是环境噪音，不是代码缺陷。

```
unset ELECTRON_RUN_AS_NODE WORKBUDDY_AI_ELECTRON_BIN
MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts
```

**未验证（如实标注）**：`BLOCKED` —— 新增的 CI 触发条件**没有真实跑过**。本机到 GitHub 不通（`git ls-remote` 300s 超时 / exit 124），而 CI 只在 push 后才有 run。因此"CI 覆盖当前分支"这一条目前是**配置已改、效果待一条真实 run 证明**。

---

## 3. 验收标准逐条核对

- [x] `npm run typecheck` 绿 → exit 0
- [x] `npm test` 绿且 **476 用例未下降** → 476 passed
- [x] 打包冒烟 **4/4 通过** → 4 passed (11.8s)
- [ ] CI 在本分支跑出一次 run，日志归档 → **BLOCKED（网络不可用）**
- [x] 改动仅限 `e2e/packaged-ipc.spec.ts`、`.github/workflows/ci.yml`、验收目录
- [x] 用户原有 `docs/jianying-11x-evaluation-2026-11-27.md` 修改仍在、未被暂存（`git status` 仍为 ` M`）
- [x] 未提交、未推送、未合并、未动 main

---

## 4. 执行中新发现（不改，只登记）

**P1-6 `e2e/` 完全没有进 typecheck**。`tsconfig.json:21` 是 `"include": ["src", "tests"]`，**不含 `e2e`**；Playwright 只做转译、不做类型检查，所以 32 个 spec 里的类型错误永远不会被任何命令发现。

探针实测（`tsconfig.e2e-probe.json`，`include: ["src","tests","e2e"]`）：**10 个类型错误、9 个文件**——

```
e2e/appshell-running-tasks.spec.ts(32,25): TS2345 unknown → SQLInputValue
e2e/budget.spec.ts(30,32): TS2345 unknown → SQLInputValue
e2e/danger-confirm.spec.ts(27,32): TS2345 unknown → SQLInputValue
e2e/native-confirm-migration.spec.ts(37,32): TS2345 unknown → SQLInputValue
e2e/native-confirm-migration.spec.ts(46,25): TS2345 unknown → SQLInputValue
e2e/p0-business.spec.ts(48,32): TS2345 unknown → SQLInputValue
e2e/project-relink.spec.ts(45,32): TS2345 unknown → SQLInputValue
e2e/project-rename.spec.ts(53,32): TS2345 unknown → SQLInputValue
e2e/ui-semantics.spec.ts(32,14): TS2322 HTMLElement | SVGElement → HTMLElement | null
e2e/ux00-inventory.spec.ts(210,61): TS2339 Property 'title' does not exist on type 'Element'
```

未修原因：超出 SPEC-01 声明的范围（会让 `npm run typecheck` 首次变红，需单独一轮）。建议作为 **SPEC-01b** 或并入 SPEC-02 的"基线收口"：把 `e2e` 纳入 `tsconfig` 并修掉这 10 处，此后任何 spec 的类型退化都会在提交前暴露。

---

## 5. 下一步建议

1. 等网络恢复 → 第一条 `git push`（**需你授权**）后用真实 CI run 收口 BLOCKED 项。
2. 若同意，做 SPEC-01b（e2e 纳入 typecheck + 修 10 处），成本约 30 分钟，收益是"spec 也会被类型保护"。
3. 之后进 SPEC-02（文档收口）或 SPEC-03（剪映真机多时间线验收，需你在场）。
