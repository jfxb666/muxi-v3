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

## 3. 真实测试结果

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
