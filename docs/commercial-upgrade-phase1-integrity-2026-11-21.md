# 阶段 1 进展：QA / 批准 / 导出 / 备份完整性

> 日期：2026-11-21
> 分支：`feature/muxi-commercial-upgrade-2026-11-21`
> 范围：阶段 1 第 8–10 项（QA 门禁、人工批准、导出、备份恢复）
> 结论：**批准已绑定具体 QA，重试不再绕过审批；导出改为原子写入并保护已有文件；备份保留批准与预算字段。**

---

## 1. 发现并修复的真实缺陷

### 1.1 重试渲染可能沿用旧批准

原实现 `retryRender` 会删除旧 QA 记录，但保留旧批准。重试完成并生成新 QA 后，导出只检查“最近一次 QA”和“最近一次批准”，旧批准仍然有效，形成**未审核新成片即可导出**的漏洞。

修复：

- 新增 schema v11：`approvals.qa_report_id` 绑定具体 QA。
- 批准创建时强制要求：
  - 渲染状态必须为 `completed`；
  - 必须存在最近一次 QA；
  - QA `failed` 时禁止批准；
  - QA `warning` 时批准必须填写人工确认理由。
- 重试渲染不再删除 QA 与任务事件；改为将旧批准标记失效，保留审计历史。
- 导出要求“最近一次有效批准”的 `qa_report_id` 必须等于“最近一次 QA”的 `id`，否则提示重新审核。

### 1.2 重试渲染删除审计记录

原 `retryRender` 执行 `DELETE FROM qa_reports` 与 `DELETE FROM task_events`，导致历史 QA 结论和事件日志丢失。

修复：重试只重置渲染状态，不再删除 QA 报告与任务事件；旧批准写入 `invalidated_at` / `invalidated_reason`。

### 1.3 覆盖导出失败会删除用户原文件

原导出直接 `copyFileSync` 到目标路径。若目标已存在且用户勾选覆盖，后续探测或哈希失败时，`catch` 会删除目标路径，**连带删除用户原有文件**。

修复：

- 先复制到同目录隐藏临时文件 `.<文件名>.<exportId>.partial`。
- 对临时文件执行大小、解码与 SHA-256 校验。
- 覆盖时先把原文件改名为备份 `.<文件名>.<exportId>.backup`，再把临时文件改名为目标。
- 任一步失败：删除临时文件、恢复原文件；数据库失败时同样回滚。
- 禁止导出目标与渲染源文件为同一路径。

### 1.4 备份丢字段

原项目备份列清单未包含 schema v9–v11 新增列：

- `assets.source_mtime_ms / thumbnail_path / last_scanned_at / scan_run_id`
- `batches.api_budget_usd`
- `approvals.qa_report_id / invalidated_at / invalidated_reason`

修复：备份/恢复补齐上述字段；恢复时为 QA 生成新 ID，并把批准记录重新绑定到新 QA ID，避免外键悬空或批准失效。

---

## 2. 代码与数据变更

| 文件 | 变更 |
| --- | --- |
| `src/main/database/migrations.ts` | 新增 v11：批准绑定 QA、失效字段、有效批准索引、旧批准回填 |
| `src/main/services/approval-service.ts` | 新增：批准创建、QA 绑定、失效、导出门禁校验 |
| `src/main/services/export-service.ts` | 原子导出、备份回滚、源文件保护、有效批准筛选 |
| `src/main/services/render-service.ts` | 重试失效旧批准，不再删除 QA/事件 |
| `src/main/services/task-service.ts` | 任务列表只显示绑定当前 QA 的有效批准；详情返回失效审计字段 |
| `src/main/services/backup-service.ts` | 补齐 v9–v11 字段并重映射 QA 绑定 |
| `src/renderer/src/pages/TasksPage.tsx` | 显示“已失效”批准与失效原因 |
| `tests/approval-service.test.ts` | 新增 6 项批准门禁/失效/绑定测试 |
| `tests/export-service.test.ts` | 新增 4 项：旧批准、失效批准、覆盖失败保护、源文件保护 |
| `tests/migrations.test.ts` | 迁移数 11 与新增列断言 |
| `tests/backup.test.ts` | 批准 QA 绑定可跨备份恢复 |
| `e2e/*` | 数据库夹具补齐 `qa_report_id`，不改任何选择器 |

---

## 3. 第一批次真实测试结果（历史快照 `bc559ba`）

> 这是第一批次的历史证据，不是当前 HEAD 的最终值。当前最终值见第 8.2 节。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | **28 文件 / 140 测试全部通过** |
| `npm run build` | 通过，退出码 0 |
| `npm run e2e` | **17/17 通过**，4.0 分钟，含导出、备份、任务中心、打包态 IPC |
| `npm run media:regression` | 本批未重跑；阶段 0 结果为 13/13 |

新增关键测试：

- 批准必须绑定最近一次 QA。
- QA failed 禁止批准；QA warning 批准必须填写理由。
- 重试失效后导出被阻断。
- 覆盖导出校验失败时原文件内容保持不变，无 `.partial` / `.backup` 残留。
- 导出目标等于渲染源时拒绝。
- 备份恢复后批准仍绑定恢复后的 QA。

---

## 4. 兼容性与迁移

- 已有数据库启动时自动执行 v11。
- 历史 `approved` 批准会尝试回填“同一渲染任务、非 failed、时间不晚于批准时间”的最近一次 QA。
- 无法回填的旧批准保持 `qa_report_id = NULL`，导出会要求重新审批；这是有意的安全收紧。
- 历史 QA 与任务事件不再被重试删除。

---

## 5. 仍未完成（阶段 1）

1. 项目打开/切换、空目录与目录不可用状态。
2. 扫描取消/重试、移动/缺失素材、探测失败的完整 UI 与数据状态。
3. 分析任务失败持久化、Provider 不可用时的恢复路径。
4. 候选证据与人工核实的前端一致性。
5. 审核结果进入组合/批量的约束。
6. 组合方案版本、顺序、参数与素材引用校验。
7. 渲染重启恢复、临时文件清理与真实进度一致性。

阶段 6 仍需补 Windows CI；阶段 5 仍需独立安全复核。

---

## 6. 结论

本轮把“QA → 人工批准 → 导出”从**时间相邻关系**升级为**显式数据绑定**，并消除了重试绕过审批与覆盖失败误删用户文件的真实风险。下一步继续阶段 1 的扫描、分析、组合与恢复链路。

---

## 7. 第二批次：扫描、素材重检与重启恢复

> 状态：已提交为 `ef66a73`（`fix: harden scan analysis and render recovery`）。

### 7.1 修复内容

1. **QA 失败仍允许驳回**
   - 只有 `approved` 被 `qa.overall_status === "failed"` 阻止。
   - `rejected` 可以保存驳回原因并绑定当前 QA，用户可正常“退回修改”。
   - 导出仍会被失败的 QA 阻断。

2. **探测失败计入扫描失败**
   - `probe_failed` 不再被算作“新增/更新成功”。
   - 扫描 `failed_count` 增加，最终状态为 `completed_with_errors`。

3. **素材重检不再只看路径存在**
   - 删除的文件标记为 `missing`。
   - 目录或非普通文件标记为 `probe_failed`，不会显示为可用。
   - 普通文件会重新 FFprobe，刷新时长、分辨率、帧率、编码、音频与文件大小。
   - 重检失败会记录 `probe_error`，不会假装可用。

4. **扫描对账已消失素材**
   - 扫描开始时对项目根目录内的已入库素材做存在性对账。
   - 文件消失或路径不再是普通文件时标记为 `missing`，不删除数据库记录。
   - 项目根目录之外的素材不会被误判；目录遍历有错误时跳过对账，避免权限问题造成误报。

5. **重启恢复不再把遗留输出当完成**
   - `running` / `qa_checking` 一律恢复为 `failed`，错误码 `APP_RESTART`，可重试。
   - 遗留输出保留在磁盘，不再被误认为本次任务完成。
   - `qa_checking` 中断会明确提示“QA 中断，重试会重新渲染”。
   - 重试/继续前会把旧输出改名为 `.previous`（必要时追加序号），避免 Windows 上覆盖失败，也避免旧成片干扰恢复判断。
   - 重试会清理 `.partial`，旧输出不会被静默删除。

### 7.2 真实测试结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | **31 文件 / 157 测试全部通过**（第三批次补测后的最终值） |
| `npm run build` | 通过，2162 modules |
| `npm run e2e` | **17/17 通过**，4.3 分钟 |

新增/更新测试：

- `tests/approval-service.test.ts`：QA failed 时允许 rejected，导出仍阻断。
- `tests/scan-service.test.ts`：探测失败计数、缺失素材对账、项目外素材不误判。
- `tests/asset-recheck.test.ts`：缺失、目录、有效文件重探测、探测失败。
- `tests/recovery-service.test.ts`：遗留输出不被标记完成、QA 中断、无输出恢复。
- `tests/render-artifacts.test.ts`：旧输出保留、重复保留不覆盖、`.partial` 清理。
- E2E 修复过程中发现“文件缺失”提示文案与既有选择器冲突；只改文案，未修改 E2E 选择器。

### 7.3 本批未完成

- 阶段 1 仍未完成：项目打开/切换与目录不可用、扫描取消/重试 UI、Provider 不可用恢复、候选证据一致性、组合/批量约束、渲染真实进度与恢复语义。
- `npm run media:regression` 本批未重跑。

---

## 8. 第三批次：AI 识别失败持久化与恢复

### 8.1 修复内容

1. **识别异常不再只留在内存**
   - `analyzeAsset` 的全流程包在异常处理内。
   - Provider 请求、JSON 解析、Schema 校验之外的意外异常，会把对应 `analysis_runs` 标记为 `failed` 并写入 `error_message`。
   - 返回给调用方的错误与数据库状态一致，不再出现“界面提示失败、记录仍为 running”的情况。

2. **候选写入改为事务**
   - 候选批量写入和 `analysis_runs` 完成状态使用 `BEGIN IMMEDIATE` / `COMMIT`。
   - 中途失败会 `ROLLBACK`，避免留下“部分候选已写入、识别任务却失败”的半成品数据。

3. **重启恢复中断识别**
   - 新增 `recoverInterruptedAnalysisRuns()`，应用启动时把遗留 `running` 识别任务标记为 `failed`，错误信息为“应用重启时识别任务中断，可重新识别”。
   - 启动日志输出恢复数量。

4. **前端显示真实识别状态**
   - `listAssets` 返回最近一次识别的 `analysis_error`。
   - AI 识别页区分“待识别 / 识别中 / 已识别 / 识别失败”。
   - 失败项显示错误提示 title，底部统计失败数量；没有引入假进度或 Mock 状态。

### 8.2 真实测试结果

最终在同一提交上重新执行：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm test` | **31 文件 / 157 测试全部通过** |
| `npm run build` | 通过，2162 modules |
| `npm run e2e` | **17/17 通过**，4.3 分钟 |
| `git diff --check` | 通过 |

新增/更新测试：

- `tests/analysis-transcript.test.ts`：Provider 异常落库、候选事务回滚、重启恢复、正常识别链路。
- `tests/asset-recheck.test.ts`、`tests/recovery-service.test.ts`、`tests/render-artifacts.test.ts`：第二批次新增测试保持通过。

### 8.3 提交与仓库状态

- 代码、测试与六页截图已提交：`ef66a73`。
- 交接文档与阶段报告随后单独提交，避免把文档 SHA 写成代码 SHA。
- 未合并 PR #1 / PR #2，未推送 `main`，未创建 Release。

### 8.4 本批仍未解决

- 手动组合方案仍只校验候选存在、项目归属、证据状态与时间边界，尚未强制候选 `review_status = 'approved'`；批量生成路径已只取 approved。
- 项目目录不可用、扫描取消/重试、Provider 不可用后的前端重试入口仍未完整验证。
- 渲染真实进度与恢复后的进度一致性仍待复核。
- `npm run media:regression` 本批未重跑。
