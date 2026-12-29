# Wave 1 质量审计基线报告

> 基线来源：在当前工作树（含其他 worker 的未提交改动）上真实执行 `node scripts/audit-product-gates.mjs` 与 `node scripts/audit-product-gates.mjs --json`。脚本只读扫描，两个命令均以退出码 0 完成。

## 1. 可复现快照

审计时间为 **2026-12-28 14:13:01 UTC**。扫描根目录固定为 `src/renderer/src`、`src/main`、`src/shared`，共 134 个源码文件、58,695 行。

| 门禁 | 实际结果 |
| --- | ---: |
| 源码文件超过 500 行 | 44 |
| 源码文件超过 800 行 | 23 |
| `disabled=` 控件 | 91 |
| 附近 3 行没有 `title`、`aria-describedby`、`aria-label` 或原因提示的疑似哑禁用 | 67（输出前 30 条） |
| 原生 `alert/confirm/prompt` | 0 |
| 仅图标或空文本且缺 `title`/`aria-label` 的 `<button>` | 0 |
| 渲染层 `String(err)` / `err.message` 命中 | 135 |
| `console.log(`（扫描范围不含 scripts） | 0 |
| `IPC_CHANNELS` 常量 | 97，其中事件通道 5 |
| `handleTrusted` 注册 | 92 |
| 直接 `ipcMain.handle` 调用 | 1 |

JSON 输出可直接供 CI 或后续趋势看板消费，路径均为仓库根相对路径。该审计是语法模式基线，不能替代 ESLint、类型检查、集成测试或人工可用性验收。

## 2. 文件规模真实输出

超过 800 行的 23 个文件如下。超过 500 行的集合为同一排序结果的前 44 项，完整清单由 `--json` 的 `fileScale.over500` 提供。

| 文件 | 行数 |
| --- | ---: |
| `src/main/duanju/clip-quality-oracle.ts` | 1,931 |
| `src/main/duanju/mashup-chain-solver.ts` | 1,919 |
| `src/main/duanju/mashup-planner.ts` | 1,853 |
| `src/main/duanju/mashup-clip-mutations.ts` | 1,488 |
| `src/main/duanju/mashup-analyzer.ts` | 1,401 |
| `src/renderer/src/components/Step1Inputs.tsx` | 1,241 |
| `src/main/duanju/cut-series.ts` | 1,209 |
| `src/renderer/src/hooks/useMuxiWorkflow.ts` | 1,207 |
| `src/renderer/src/App.tsx` | 1,139 |
| `src/main/duanju/ai-provider-registry.ts` | 1,124 |
| `src/renderer/src/components/MashupStep1Inputs.tsx` | 1,091 |
| `src/main/duanju/mashup-candidate-pools.ts` | 1,089 |
| `src/main/storage/app-store.ts` | 1,078 |
| `src/main/duanju/mashup-seam-gate.ts` | 1,042 |
| `src/renderer/src/components/Modals.tsx` | 1,026 |
| `src/renderer/src/components/ProviderRegistryPanel.tsx` | 992 |
| `src/main/duanju/mashup-director-agents.ts` | 945 |
| `src/main/duanju/mashup-series.ts` | 938 |
| `src/main/duanju/series-row-mutations.ts` | 908 |
| `src/renderer/src/hooks/useMashupWorkflow.ts` | 886 |
| `src/shared/ipc/common-types.ts` | 885 |
| `src/main/duanju/mashup-splice-aligner.ts` | 872 |
| `src/renderer/src/components/MashupStep2Review.tsx` | 835 |

## 3. 可访问性、错误与弹窗命中

### 3.1 疑似哑禁用前 30 条

脚本按仓库相对路径和行号排序，下面是本次真实输出的前 30 条。命中表示附近 3 行未发现可解释禁用原因的常见提示属性，后续需要逐点确认，不代表每一条都必然是缺陷。

```text
src/renderer/src/components/ClipHealthBadge.tsx:138 — disabled={repairingAll || mutationBusy}
src/renderer/src/components/ClipHealthBadge.tsx:248 — disabled={repairing || mutationBusy}
src/renderer/src/components/EnvSetupModal.tsx:169 — disabled={checking || installing}
src/renderer/src/components/EnvSetupModal.tsx:180 — disabled={installing}
src/renderer/src/components/EnvSetupModal.tsx:195 — disabled={installing}
src/renderer/src/components/JobDock.tsx:221 — disabled={retryingId !== null}
src/renderer/src/components/JobDock.tsx:307 — disabled={batchExporting}
src/renderer/src/components/JobDock.tsx:316 — disabled={batchExporting}
src/renderer/src/components/MashupClipCard.tsx:191 — disabled={sessionMutationBusy}
src/renderer/src/components/MashupClipCard.tsx:222 — disabled={loadingVideoPreview}
src/renderer/src/components/MashupClipCard.tsx:269 — disabled={sessionMutationBusy}
src/renderer/src/components/MashupClipEditor.tsx:437 — disabled={voBusyClip === clip.no}
src/renderer/src/components/MashupClipLogic.tsx:517 — disabled={loadingVideoPreview}
src/renderer/src/components/MashupReviewToolbar.tsx:95 — disabled={controlsBusy}
src/renderer/src/components/MashupReviewToolbar.tsx:111 — disabled={controlsBusy}
src/renderer/src/components/MashupReviewToolbar.tsx:129 — disabled={controlsBusy}
src/renderer/src/components/MashupReviewToolbar.tsx:150 — disabled={controlsBusy}
src/renderer/src/components/MashupReviewToolbar.tsx:195 — <fieldset disabled={controlsBusy} className="contents">
src/renderer/src/components/MashupSourceForensicsPanel.tsx:78 — disabled={rerunningAi}
src/renderer/src/components/MashupSourceForensicsPanel.tsx:85 — disabled={rerunningAi || (lockedClipNos.length > 0 && unlockedCount === 0)}
src/renderer/src/components/MashupStep1Inputs.tsx:361 — disabled={props.selectedBatchPaths.length === 0 || props.batchEnqueueBusy}
src/renderer/src/components/MashupStep1Inputs.tsx:1081 — disabled={!props.sourcesDir.trim()}
src/renderer/src/components/MashupStep2Review.tsx:535 — disabled={clearingFp || sessionMutationBusy}
src/renderer/src/components/MashupStep2Review.tsx:549 — disabled={sessionMutationBusy}
src/renderer/src/components/MashupStep2Review.tsx:630 — disabled={sessionMutationBusy}
src/renderer/src/components/MashupStep2Review.tsx:670 — disabled={repairingAll || sessionMutationBusy || !repairAllHandler}
src/renderer/src/components/MashupStep2Review.tsx:745 — <fieldset disabled={sessionMutationBusy} className="contents">
src/renderer/src/components/MashupStep3Deliver.tsx:238 — disabled={repairingAllBusy || !props.onRepairAllClipsHealth}
src/renderer/src/components/Modals.tsx:339 — disabled={saving}
src/renderer/src/components/Modals.tsx:654 — disabled={loadingStorage}
```

### 3.2 其他真实命中

- 原生弹窗残留为 0，当前无需 Wave 2 返工弹窗替换。
- 仅图标或空文本按钮为 0 条。本次扫描中 Wave 1 新增的 `GateBlockerBanner` 与 `DeliveryPreflightPanel` 操作按钮都带有可见文本或原因提示。
- 渲染层原始错误透传为 135 条。主要模式是 `error instanceof Error ? error.message : String(error)`，Wave 2 应统一映射为结构化错误码、用户修复说明和可复制诊断 ID。
- `console.log` 为 0，日志门禁保持绿色。

## 4. IPC 分布真实输出

| 注册文件 | `handleTrusted` | 直接 `ipcMain.handle` |
| --- | ---: | ---: |
| `src/main/ipc/register-series-ipc.ts` | 34 | 0 |
| `src/main/ipc/register-settings-ipc.ts` | 34 | 0 |
| `src/main/ipc/register-mashup-ipc.ts` | 16 | 0 |
| `src/main/ipc/register-job-ipc.ts` | 8 | 0 |
| `src/main/ipc/ipc-helpers.ts` | 0 | 1 |

当前架构通过 `handleTrusted` 汇聚 sender 校验与 Zod 解析，Wave 2 接线不应在 renderer 侧复制 IPC 契约。

## 5. P哥 + 土豆姐双视角优先级

P哥看依赖、回滚和可观测性，土豆姐看用户能否在首次尝试中完成任务。下面 10 个点按 Wave 2 先后顺序排列，前五项应进入第一轮施工和验收。

| 优先级 | 代码事实 | P哥视角动作 | 土豆姐视角验收 |
| ---: | --- | --- | --- |
| 1 | `App.tsx` 1,139 行同时持有路由、两条工作流、弹窗、任务坞和错误条 | 先由 `WorkflowShell` 接管视图状态，保持旧 props 适配层 | 首页进入短剧/混剪后返回、刷新和继续项目不丢上下文 |
| 2 | `useMuxiWorkflow.ts` 1,207 行是全局状态与副作用集中点 | 抽出 `workflow-state.ts` + `useUnifiedProjectState.ts`，定义单向状态迁移 | 快速/专业模式切换不重置已选素材、错误能回到可操作步骤 |
| 3 | `Step1Inputs.tsx` 1,241 行，`disabled=` 命中集中于输入和预检 | 让 `GateBlockerBanner` 读取同一预检结果，不在按钮内散落判断 | 缺 FFmpeg、目录或模板时能看到原因和下一步，按钮不会“没反应” |
| 4 | `MashupStep1Inputs.tsx` 1,091 行，批量素材、时长、AI 参数耦合 | A/B 泳道只改自身组件与 adapter，保留现有 `useMashupWorkflow` API | 多源导入、批量选择和快速模式各完成一组真实任务 |
| 5 | `MashupStep2Review.tsx` 835 行，工具栏已有 2 个疑似图标按钮 | 引入 `ReviewTriageBar`，把锁定、修复、重跑、筛选状态集中管理 | 审片者能先看“必须处理”的片段，并理解每个禁用原因 |
| 6 | `Step3Deliver.tsx` 627 行、`MashupStep3Deliver.tsx` 522 行和 `JobDock.tsx` 385 行共享交付/后台任务语义 | 由 `DeliveryPreflightPanel` 统一预检，任务状态只走 `workflow-state` | 导出前知道缺什么，后台渲染失败后可重试、取消和继续 |
| 7 | `String(err)`/`err.message` 命中 135 条 | D 泳道定义错误码、safeMessage、diagnosticId，主进程先兼容旧异常 | 用户看到大白话修复提示，不暴露路径、密钥或堆栈 |
| 8 | 97 个 IPC 常量，92 个统一 handler 注册 | 以共享契约生成预检和状态事件，禁止新建平行 channel 文件 | 每个操作有确定的进行中、成功、失败状态 |
| 9 | `clip-quality-oracle.ts` 1,931 行、`mashup-chain-solver.ts` 1,919 行 | Wave 2 只接模块边界，拆分排入后续波次，避免 UI 改动夹带算法回归 | 100+ 片段审片响应时间不因接线变慢 |
| 10 | 67 个疑似哑禁用和 0 个图标按钮 | 建立 lint/审计门禁并逐点补 `aria-label`、原因提示 | 键盘、屏幕阅读器和鼠标用户都知道为什么不能点 |

### 建议的 Wave 2 验收顺序

1. `node scripts/audit-product-gates.mjs --json`，确认禁用、错误透传和图标按钮没有新增。
2. `npm run typecheck` 与 `npm run lint`，确认共享状态类型和 JSX 属性完整。
3. `npm run test:unit`，覆盖状态迁移、预检和错误映射。
4. `npm run test:e2e -- --grep "workflow|delivery|mashup"`，在 1020×700、DPI 100%/125%/150%/175% 各跑一次。
