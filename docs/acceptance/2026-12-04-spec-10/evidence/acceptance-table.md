# 主路径验收快照

- 生成时间：2026-12-06 02:27 +0800
- HEAD：6b53625
- 环境：node v24.21.0 / ffmpeg 9.0.1-essentials_build-www.gyan.dev Copy
- 结论：**33/33 PASS**

| # | 阶段 | 结论 | 说明 |
| --- | --- | --- | --- |
| 1 | 环境 | PASS | node v24.21.0 / ffmpeg version 9.0.1-essentials_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers |
| 2 | 素材 | PASS | 3 段彩条 × 2s（hue 旋转区分内容） |
| 3 | 数据 | PASS | 项目/批次/方案/3 片段/3 素材（duration 窗口 1-30s） |
| 4 | CEP 派生 | PASS | plan plan_zfh4rnvkej0jwtfqrj9bm4eh21 v1 / validated / 期望时长 2200ms / warnings 1 |
| 5 | 预检 (mp4) | PASS | plan_state:pass sources_present:pass mp4_output_writable:pass disk_space:pass |
| 6 | 交付 (mp4) | PASS | status=succeeded attempt=1 |
| 7 | QA: 画面来源 | PASS | 核了 3/3 段：成片画面都能对回声明素材（最大通道差 0.7） |
| 8 | QA: 时长 | PASS | MP4 时长 2253ms（容差 162ms） |
| 9 | 耗时 | PASS | port 666ms / qa 1ms |
| 10 | 聚合 | PASS | overall=succeeded |
| 11 | 批量交付 | PASS | started 2 / failed 0 |
| 12 | 批量执行 | PASS | 方案 B 47f4972a status=succeeded attempt=1 |
| 13 | 批量幂等 | PASS | 方案 B 任务数 1 → 1（成功后不应换新任务） |
| 14 | 批量重建 | PASS | 任务 47f4972a mode=recreate attempt=0 status=queued |
| 15 | 复用账 | PASS | warn：本方案的开头没有候选指纹（手动改过？）：无法核对项目内复用上限 3 次 |
| 16 | 自检 | PASS | 检查 2 条交付任务，不一致 0 项 |
| 17 | 诊断包 | PASS | schema v1 / checks 8 项 / audit 0 项 / events 10 条 |
| 18 | 自检找残留 | PASS | 报出 1 个失败草稿残留（C:\Users\ADMINI~1\AppData\Local\Temp\dsh-win-bash-4076-00327f4e\muxi-acceptance-S1ioel\drafts\MUXI-FAILED-1，2 字节） |
| 19 | 删掉不再报 | PASS | 删目录后残留 0 个（目录已不存在就不再提示） |
| 20 | 坏素材 | PASS | c.mp4 是垃圾字节（5632B） |
| 21 | 失败路径 | PASS | status=failed code=ffmpeg_exit |
| 22 | 失败可重试 | PASS | retryable=true |
| 23 | 失败指到段 | PASS | 第 3 段渲染失败（c.mp4 0-800ms）：FFmpeg 退出码 3199971767: 0.  1.101 |
| 24 | 诊断包段号 | PASS | code=ffmpeg_exit segmentIndex=2 |
| 25 | 取消 | PASS | 认领 attempt=1 → 取消后 status=cancelled |
| 26 | 崩溃恢复 | PASS | requeued=1 status=queued attempt=1 |
| 27 | 反复取消 | PASS | attempt=2 → 3（沿用上一条任务的重置计数）· 拒绝：attempts_exhausted, 第 3 轮队列已空 · 事件 17 条 |
| 28 | 跨版本 | PASS | v1 superseded · 旧任务重试被拒 job_version_drift（已取代的计划不许再排队，哪怕内容逐字相同）· v2 是第 2 版 · 历史里只有 v1 的交付 · 记录 1 条 |
| 29 | 新版本交付 | PASS | v3 succeeded  · 历史版本 [1, 3] · 记录 2 条 |
| 30 | 片尾进 CEP | PASS | outro=片尾：订阅 warnings=1 |
| 31 | 片尾素材校验 | PASS | fail · 片尾素材不存在：media/outro.mp4 |
| 32 | 校验后不可交付 | PASS | status=draft |
| 33 | 队列拦下 | PASS | CEP 状态 draft 不允许交付（需 validated 或 locked） |

## 与上次相比

上次：2026-12-05 22:32 +0800 · HEAD 92caa57（29/29 PASS）

- **新增**：片尾进 CEP（PASS）、片尾素材校验（PASS）、校验后不可交付（PASS）、队列拦下（PASS）
