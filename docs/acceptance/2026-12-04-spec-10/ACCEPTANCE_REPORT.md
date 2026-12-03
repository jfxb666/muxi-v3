# SPEC-10 验收报告 — CEP 与双交付（MP4 / 剪映）

- 日期：2026-12-04
- 规格：`docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md`
- 验收清单：`docs/acceptance/2026-12-04-spec-10/ACCEPTANCE_CHECKLIST.md`
- 基线：HEAD `12f9f909282a5ae6e73ee22f7b290f1f1a209617`（2026-12-04 05:44 实测）
- 结论：**机器可达部分 PASS**；**AC-1 打包态 e2e PASS**；**AC-2 真机剪映 NOT RUN**；**AC-3 真 MP4 帧级比对 NOT RUN**

## 1. 三项验收的状态

| 项 | 状态 | 依据 |
| --- | --- | --- |
| AC-1 打包态 e2e（IPC 在真 Electron 里） | **PASS** | `evidence/ac1-playwright.log`：5 passed（16.8s）；`evidence/ac1-build.log`、`evidence/ac1-builder.log`、`evidence/ac1-env.txt` |
| AC-2 真机剪映交付（草稿能否打开、轨序/时长/片尾/模板） | **NOT RUN** | 需要用户的素材与剪映安装；步骤见清单 §2 |
| AC-3 真 MP4 帧级比对（时长/帧数/黑场/段序） | **NOT RUN** | 需要 AC-2 产出的真实成片；步骤见清单 §3 |

## 2. 机器侧证据（本轮实跑）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx tsc -b --noEmit` | **exit 0** |
| 单元/集成测试 | `npx vitest run` | **112 文件 / 734 用例 PASS** |
| 生产构建 | `npm run build` | **PASS** |
| 打包 | `electron-builder --win dir` | **exit 0**，`out-ci/win-unpacked/MUXI.exe` |
| 打包态 e2e | `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` | **5 passed / 16.8s** |

## 3. AC-1 具体覆盖了什么、没覆盖什么

覆盖（Playwright 实测的 5 项）：独立 Agent 工作台与其 production/developer 角色、工作台详情抽屉的工具指标、打包态渲染器被信任而外部页面被拒、主窗口导航到不可信 URL 被拦、加密的 Provider Key 与模型角色跨重启持久化。

没有覆盖：CEP 面板本身（`DualDeliveryPanel`）的按钮流、预检、双交付驱动、草稿落盘。原因很直接——那些依赖真实剪映草稿库与真实素材，属于 AC-2。**不要把 AC-1 的 PASS 当成 CEP 功能的 PASS。**

## 4. 待用户执行的部分

按清单 §2（AC-2）与 §3（AC-3）操作，回填清单 §5 的模板。任何 FAIL/BLOCKED 附下面两样，定位会快很多：

1. 面板「诊断包」导出的 JSON（含 `job`/`checks`/`events`/`app`）。
2. 草稿目录下的 `.muxi-workflow.json` 全文（剪映 11.x 加密后唯一可读的结构证据）。

## 5. 原始输出摘录

仓库的 `.gitignore` 全局排除 `*.log`，因此三份原始日志留在这台机器的 `evidence/` 下而不入库；入库的是环境快照 `evidence/ac1-env.txt` 与本节的逐字摘录。

打包态 e2e（`npx playwright test e2e/packaged-ipc.spec.ts`，`MUXI_PACKAGED_DIR=out-ci`）：

```text
Running 5 tests using 1 worker

  ok 1 e2e\packaged-ipc.spec.ts:52:3 › packaged Windows build › opens the independent Agent Workbench and its production/developer roles (3.7s)
  ok 2 e2e\packaged-ipc.spec.ts:69:3 › packaged Windows build › agent workbench exposes tool metrics in the detail drawer (3.2s)
  ok 3 e2e\packaged-ipc.spec.ts:79:3 › packaged Windows build › trusts the packaged renderer and rejects foreign pages (2.0s)
  ok 4 e2e\packaged-ipc.spec.ts:135:3 › packaged Windows build › blocks main-window navigation to an untrusted URL (2.6s)
  ok 5 e2e\packaged-ipc.spec.ts:149:3 › packaged Windows build › persists encrypted provider keys and model roles across restarts (4.4s)

  5 passed (16.8s)
```

环境快照（`evidence/ac1-env.txt` 全文）：

```text
12f9f909282a5ae6e73ee22f7b290f1f1a209617
v24.21.0
0.36.0
ffmpeg version 9.0.1-essentials_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers
```

构建与打包的结局行：`build exit=0`、`builder exit=0`；打包日志末行 `no code signing certificate configured, signing is skipped`（本机无证书，符合预期）。
