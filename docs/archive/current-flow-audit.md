# MUXI 当前功能与业务流程审计 — 2026-11-20

范围：仓库 `muxi-v3` 现有实现（schema v10）。本文件只记录代码中真实存在的能力与状态，不包含规划项。

## 结论摘要

现有系统是"项目 → 素材 → 片段 → 渲染 → QA → 批准"的本地媒体流水线，AI 分析作为可选证据增强。

P0-A 审计确认并修复了三个断点：

1. 新建项目后素材库为空，用户必须手工逐个导入；现改为创建后自动扫描工作目录并增量入库。
2. Provider 只能保存一个默认模型，缺少模型发现、模型选择、连通性测试与真实推理验证；现已补齐并把结果持久化。
3. 渲染与 QA、人工批准之间没有最终交付动作；现已增加受门禁保护的导出成片与导出记录。

## 页面职责（现有路由）

| 路由 | 页面 | 真实职责 |
|---|---|---|
| `/projects` | 项目总览 | 新建/打开/删除项目、系统工具检测、首次启动向导、项目级扫描状态轮询 |
| `/project/:id/assets` | 素材管理 | 目录扫描、扫描进度/取消/全量重扫、单文件导入、预览、重检、移除、网格/列表 |
| `/project/:id/clips` | 剪辑片段 | 从素材建立片段、入出点、片段列表与试渲染入口 |
| `/project/:id/renders` | 渲染任务 | 单片段渲染历史、进度、打开产物位置 |
| `/project/:id/tasks` | 任务中心 | 单任务与批量任务统一列表、详情、QA 检查项、事件日志、暂停/继续/取消/重试 |
| `/project/:id/analysis` | AI 识别 | 场景证据、关键帧、本地 ASR 转写、Provider 请求预览与执行 |
| `/project/:id/candidates` | 候选审核 | 通过/驳回/稍后、区间调整、证据查看 |
| `/project/:id/batches` | 批量生产 | 批量参数、产能区间、批次执行与漏斗报表 |
| `/project/:id/composition` | 组合编排 | 多片段顺序、转场/字幕等预设、组合方案与多段渲染 |
| `/project/:id/export` | 导出成片 | 仅列已完成渲染、QA/批准门禁、目标目录与文件名、导出历史 |
| `/project/:id/reports` | 数据报告 | 批次漏斗、策略对比、失败聚合、token/成本口径 |
| `/settings` | 设置 | 媒体工具、Provider 接入、模型发现/测试、三个模型角色分配、备份/诊断 |

旧页面与旧入口均保留，未做推倒重写。

## 数据结构（关键表）

- `projects`：项目根目录、授权确认时间与范围、创建时间。
- `assets`：`source_path` 唯一（项目内）、内容哈希、时长/分辨率、可用性、`analysis_status`、缩略图、`source_mtime_ms`、`last_scanned_at`、`scan_run_id`。
- `project_scan_runs`：扫描状态、模式（全量/增量）、发现/导入/更新/跳过/失败计数、当前路径、取消标记、错误与起止时间。
- `clips`：素材引用、入出点、状态。
- `variants` / `batches`：组合方案与批量生产。
- `render_jobs`：输出路径、预设、状态、阶段与百分比、FFmpeg 命令、错误码。
- `qa_reports`：`overall_status`（`passed|warning|failed`）与检查项 JSON。
- `approvals`：人工决定（`approved|rejected`）、理由、时间；无审核人字段，审核人标签不可用。
- `analysis_runs` / `evidence`：模型结论、token/成本、场景/关键帧/ASR 对白证据。
- `providers` / `provider_models` / `provider_tests`：Provider 配置、已发现或手工模型、连接/推理测试历史。
- `export_records`：源渲染、目标路径、大小、SHA-256、状态、错误与完成时间。

## 状态机

### 扫描

```
queued → running → completed
                 ↘ completed_with_errors
                 ↘ failed
                 ↘ cancelled
```

- 同一项目同一时间只允许一个 `queued|running` 扫描；重复请求返回现有任务。
- 应用重启时，残留的 `queued|running` 标记为 `failed`，可重新扫描；增量扫描会跳过未变化文件。

### 分析

- `assets.analysis_status`：未分析 → 分析中 → 已分析/失败（由 `analysis_runs` 的真实状态回填）。
- 候选：`pending → approved | rejected | later`。
- 无证据候选不能进入通过状态（既有闸门）。

### 渲染与交付

```
queued → running → completed
                 ↘ failed | cancelled
completed → QA（passed | warning | failed）
          → approvals（approved | rejected）
          → export（仅 approved 且 QA 非 failed）
```

- `qa_reports.overall_status = failed` 时禁止批准；无 QA 记录同样禁止导出。
- 导出默认不覆盖同名文件；失败会删除半成品并写入 `failed` 记录。

## 端到端链路

```
创建项目（选择目录 + 授权确认）
  → 自动扫描目录（跳过 .git/node_modules/out/dist 等）
  → 素材入库 + FFprobe + 缩略图
  → 场景切分/关键帧 + 本地 ASR（可选）
  → AI 候选（Provider + 选定模型，无证据不生成）
  → 人工审核候选
  → 组合编排（多片段、入出点、预设）
  → 本地 FFmpeg 渲染
  → 自动 QA
  → 人工批准/退回
  → 导出到用户目录 + SHA-256 记录
```

## P0-A 修复前的业务缺陷

| 缺陷 | 影响 | 处理 |
|---|---|---|
| 创建项目不扫描目录 | 素材库空，用户手工导入，流程起点断裂 | 创建项目后自动启动扫描 |
| 扫描无任务状态 | 无法知道进度、失败项、是否可重试 | 新增 `project_scan_runs` 与进度 UI |
| 重复导入同一路径直接报错 | 目录扫描无法幂等，重扫会失败 | `ingestAsset` 支持更新与增量跳过 |
| Provider 无法获取模型列表 | 用户只能手填模型 ID，易错 | 新增 `/models` 发现并持久化 |
| 无法验证模型是否真的可用 | 保存成功不代表可推理 | 新增连接测试与显式模型推理测试 |
| 模型角色只能选 Provider | 三个角色无法各自指定模型 | 角色保存 Provider + 模型 |
| 渲染完成即终点 | 路线图"导出成片"缺动作 | 新增导出页、门禁与导出记录 |

## 本轮验证基线

- `npm run typecheck` ✅
- `npm test` ✅ 85/85（21 个测试文件）
- `npm run e2e` ✅ 10/10（含 P0 三条真实链路）
- `npm run media:regression` ✅ 13 项样本，`failures: []`

## 仍未完成 / 风险

- OCR 与画面语义理解未实现；ASR 只提供对白文本，不代表视觉理解。
- 扫描上限为 5000 文件 / 深度 16，超出会标记截断；超大素材库需分目录或后续分页扫描。
- 扫描在主进程后台异步执行，但文件哈希与 FFprobe 仍会占用本地 IO/CPU；未做磁盘配额预检。
- Provider 测试历史已落库，但设置页只展示最近一次结果，未提供历史列表 UI。
- 导出只支持单文件复制，没有转码、多格式、批量导出与断点续传。
- 未在干净 Windows 机器验收；安装包未签名。
