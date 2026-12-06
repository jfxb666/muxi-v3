# MUXI 现状一页纸（自动生成，勿手改）

生成于 2026-12-06 23:45:51 +0800 · HEAD f104a5f · 由 `scripts/status-one-pager.mjs` 从 SPEC 与验收快照抽取。
改事实请改责任源，然后重跑 `npm run status`。

## 怎么跑

| 想知道 | 命令 |
| --- | --- |
| 这台机器能不能跑真机剪映 | `npm run env:check`（blocked 时退出码 1） |
| 主链路还通不通 | `npm run acceptance`（`$?` 非 0 即失败） |
| 失败怎么查 | 导出页「诊断包」；错误码表见验收清单 §4 |

## 当前规模

- 交付面（CEP + 双交付）注册 channel：**38** 个
- 整个应用的 IPC channel：**196** 个
- 验收快照：**34/34 PASS**（2026-12-06 23:45 +0800，HEAD f104a5f）
- 真机剪映交付：未检查（跑 npm run env:check）

## 旧版十个阶段

10 项，其中「已有」8 项，非「已有」：audio-index（本轮补齐）、audio-snap（本轮补齐）。

## 等你拍板

1. `overlay.assetId` 必填 vs 素材库资产未必登记（2026-12-06 已定案）
2. `expectedDurationMs` 含片尾 vs 批次时长预算只看主轨（2026-12-06 已定案）
3. video 模板是否循环（2026-12-06 已定案）
