# MUXI v3 12 页面 UI/UX 实施报告（批次 A–F）

> 实施日期：2026-11-21
> 分支：`codex/provider-inline-verification`（自 `c2e3a65` 起的开发改动，未提交，等待确认）
> 版本：0.1.5 → **0.1.6**（5 处同步）
> 依据：`docs/ui-ux-implementation-plan-12-pages-2026-11-21.md` 批次 A→F 顺序执行
> 本文是实施记录，不代表已完成发布或打包。

## 1. 批次完成状态

| 批次 | 范围 | 状态 |
|---|---|---|
| A | AppShell + ProjectsPage（状态语义/阶段条/下一步行动卡） | ✅ 完成 |
| B | CandidatesPage + ExportPage（证据层级/门禁清单/修复入口） | ✅ 完成 |
| C | AnalysisPage + SettingsPage（本地云端边界/Provider 引导/测试历史） | ✅ 完成 |
| D | Clips + Composition + Renders + Tasks（职责分工/导航/刷新稳定） | ✅ 完成 |
| E | Batches + Reports + Assets（参数分层/指标口径/素材操作） | ✅ 完成 |
| F | 全局视觉与可访问性（错误/提示条统一 + 全量回归） | ✅ 完成 |

## 2. 逐页改动摘要

| 页面 | 主要改动 | 关键文件 |
|---|---|---|
| 项目总览 | 项目卡生产阶段条（素材→识别→审核→渲染→导出，真实 overview 推导）；"建议下一步"行动卡（异常优先：目录失效/为空/扫描失败）；复用 AppShell 助手判定链（抽为共享模块） | ProjectsPage.tsx、lib/next-step.ts（新增）、AppShell.tsx |
| 素材管理 | "查看问题素材（N）"快捷筛选；批量栏"操作仅作用于选中素材"；刷新后选中同步清理 | AssetsPage.tsx |
| AI 识别 | 执行顺序指示（①场景切分→②本地转写→③云端分析可选）；OCR/视觉收进"当前不可用能力"折叠区；日志默认最近 3 条 + 展开 | AnalysisPage.tsx |
| 高光审核 | 详情层级重排（证据→推荐理由（标注模型生成）→风险→动作）；上一条/下一条导航（‹ 1/2 ›）；inferred 阻断说明 | CandidatesPage.tsx |
| 组合编排 | "有未保存修改"Chip 与保存按钮相邻；版本恢复前确认 | CompositionPage.tsx |
| 剪辑片段 | 迁移设计系统；职责副标题；素材总时长与合法范围提示；空状态入口（去素材管理/创建第一个片段）；"前往组合编排"链接 | ClipsPage.tsx |
| 批量生产 | PageHeader；核心目标第一层；分辨率/帧率/质量进"高级输出设置"折叠；ErrorBanner/NoticeBanner 统一 | BatchesPage.tsx |
| 渲染任务 | PageHeader 职责说明；"前往任务中心"入口；失败卡片消息优先+错误码辅助；失败项"查看任务详情"→`tasks?task=<id>` | RendersPage.tsx |
| 任务中心 | 迁移设计系统（PageHeader/mui-tab/Panel）；URL 参数定位（?task=）；取消前确认；详情面板响应式（minmax(320px,440px)） | TasksPage.tsx |
| 批次报告 | PageHeader；漏斗转化率（分母>0 才显示）；口径说明行；漏斗/指标响应式网格 | ReportsPage.tsx |
| 导出成片 | "导出门禁"清单（渲染完成/QA 非失败/人工批准），未满足行内嵌"前往任务中心" | ExportPage.tsx |
| 设置 | AI 标签页 5 步配置条；Provider"测试历史"（真实 provider_tests 数据，最近 5 条）；ErrorBanner/NoticeBanner 统一 | SettingsPage.tsx |
| 全局 | StatusBadge 状态语义词典校准（queued/qa_checking→紫）；版本号 0.1.6 | StatusBadge.tsx、package.json、app-meta.ts、constants.ts、preload/index.ts、AppShell.tsx |

## 3. 约束遵守情况

- IPC / 数据库 schema / Provider 请求与计费 / 素材扫描 / 识别 / 审核 / 渲染 / QA / 批准 / 导出链路：**零改动**
- tests/ 与 e2e/：**零改动**（36 文件 189 单测、20 E2E 全部通过；无删除、无降级断言）
- data-testid：全部保留，新增 5 个（next-step-card、next-step-jump、next-step-fix-root、next-step-rescan、project-stage-bar）及 provider-history-*、无删除
- 所有新按钮均为真实功能（跳转/筛选/折叠/历史查询）；无 Mock 数据、无假进度；阶段条与转化率均由真实数据推导，分母为 0 时不显示
- 12 页 h1 标题文本精确保持；窄窗口（640px）无整页横向溢出（E2E 审计通过）

## 4. 验证结果（每批均执行）

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 每批退出码 0 |
| `npm test` | 36 文件 / 189/189 通过 |
| `npm run build` | 通过（CSS 73.49 kB，JS ≈459 kB） |
| `npm run e2e` | 20/20 通过（含 12 页 × 5 尺寸审计、1120×720 溢出、对比度 ≥4.5、可访问名称、打包 IPC） |

## 5. 真实运行截图（Electron 实机）

| 目录 | 内容 | 数量 |
|---|---|---|
| `docs/ui-acceptance-batchA-2026-11-21/` | 批次 A（项目总览阶段条/行动卡特写等） | 64 |
| `docs/ui-acceptance-batchB-2026-11-21/` | 批次 B（高光审核详情/导出门禁） | 8 |
| `docs/ui-acceptance-batchC-2026-11-21/` | 批次 C（识别三段式/折叠/设置步骤条） | 8 |
| `docs/ui-acceptance-batchD-2026-11-21/` | 批次 D（剪辑/渲染/任务定位跳转） | 10 |
| `docs/ui-acceptance-batchE-2026-11-21/` | 批次 E（漏斗转化率/参数分层/失败筛选） | 15 |
| `docs/ui-acceptance-final-2026-11-21/` | 最终 12 页 × 5 尺寸全量 | 62 |

截图全部来自真实 Electron 运行（构建产物 + 真实样例项目/种子数据，种子遵循 `p0b-visual.spec` 既有模式）。

## 6. 未完成项与原因

1. **§2.9-4 任务中心错误码折叠展示**：E2E 断言错误文本为 `QA_FAILED: 黑帧阻断` 连写格式（既有文本契约）；为不删改断言，保持原格式。已在渲染任务页实现"消息优先+码辅助"（无断言依赖）。建议后续与测试维护者协调后再改任务中心格式。
2. **§2.5-3 校验错误定位片段**：`validateVariant` 返回的 errors 为纯文本，无稳定片段定位信息；按文档"仅当现有数据有稳定定位信息"跳过。
3. **§2.10-3 数据更新时间**：批次报告接口无生成时间字段，为不造数据显示"实时读取本机数据库"。
4. **§2.12-4 测试历史**：已实现（真实 IPC 数据）。
5. **运行任务数在侧栏/状态栏展示（user-workflow P1-1）**：需全局轮询，按批次 A 核对报告决定推迟，未实施。
6. **git 提交**：改动未提交（遵守"不擅自提交/打包/推送"），等待确认。

## 7. 已知遗留（非本批引入）

- 安装包未签名；OCR/视觉能力未启用（真实能力边界，UI 已如实折叠说明）
- 640px 下"小幕"FAB 与页面底部浮动按钮存在既有悬浮层重叠（按钮均可点，E2E 审计通过）
- theme.css 仍为多 stage 叠加结构（本批未重构，避免无关风险）
