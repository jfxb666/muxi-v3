# GLOSSARY — MUXI 短剧快剪领域词汇表

- **EpisodeTimeline（分集时间轴）**：整部短剧所有分集（`1.mp4…N.mp4`、`第N集.mp4`、`12月15日 (2)-N.mp4` 等）经 FFprobe 探测后拼成的连续绝对时间轴（`absStartSec`），用于跨集连续区间切片。
- **SentenceAnchor（句子锚点）**：由 **20ms RMS 人声能量包络**（整集 8% 分位自适应噪声底 + 10 dB 活跃阈值，抵抗短剧背景配乐）与 **多语种画面字幕 OCR / Whisper** 融合出的完整台词句，携带 `absStartSec`、`absEndSec`、`postSilenceSec` 及中英双语冲突/悬念评分。
- **CutRow（成片切点行）**：一条推广成片的连续播放区间定义：高光开头句 → 跨集原序连续正片 → 悬念钩子结尾句（按 **句尾 + ≥0.35s 最短静音** 戛然而止）+ 可选轮换片尾，携带质量分、入选理由与 9:16 首尾帧缩略图。
- **CutPlanner（排片接缝）**：由三个真实适配器共同支撑的选片接缝：`planWithLocalRules`（断网零 API Key 双语规则与静音约束求解器）、`planWithCloudAi`（纯文本大模型两阶段导演思考器）与 `planWithVisionVideoAi`（多模态视觉直看引擎，自动跳过本地 OCR），输出统一经音频包络吸附与 `validateCutPlan` 硬校验。
- **VisionDirector（视觉精看双档）**：视觉直看模式下的两档策略——`fast`（1–4 张全剧分镜单次请求省流看片）与 `director`（每 6 集一批 320p 高清分镜精读字幕与道具文字 → 自动识别真剧名 → 二次切点画面复核网格）。
- **PacingStrategy（排片分布策略）**：控制 N 条成片起点在全剧时间轴上的落点分布：`balanced`（全剧错落均匀）、`front_60_40`（前段加权 6:4）与 `front_70_30`（黄金前段 7:3，集中吃透前 40% 高留存冲突集数）。
- **ClipVariant（同开头衍生变体）**：保留某条爆款高光开头、自动匹配一个全局未用且停顿充足的全新悬念结尾生成的新成片，严格守住“同开头复用 ≤ 2 次、结尾 100% 唯一”红线。
- **AudioSnippetPreview（原声瞬听预览）**：跨集边界实时裁切的 16kHz 单声道 WAV 片段（开头 4.2s / 结尾最后 4.8s），供 Step 2 审片卡片 3 秒听音验收句首是否吃字、句尾是否戛然而止。
- **AiGateway（云端模型网关接缝）**：收敛所有 OpenAI 兼容 HTTP 通信（模型列表拉取、视觉能力探测、两阶段文本思考、视觉分镜直看）的单一请求网关，负责统一超时、429/5xx 退避重试、错误人话翻译及测试注入。
- **AnalysisCache（素材指纹分析缓存）**：基于整部短剧分集 `(文件名 + 大小 + mtime)` SHA-256 指纹落盘缓存 20ms RMS 音频包络、多语字幕与导演分批检查点，实现调参秒级重排与断点续跑 0 浪费 Token。
- **DiagnosticBundle（脱敏故障诊断包）**：零外部依赖轮转日志与一键导出 JSON 诊断报告，所有写入与导出强制剔除 `sk-*` / `Bearer` / `apiKey` 凭证，用于真实用户反馈问题快速定位。
- **HardenedOverlay（去黑边加固模板）**：自动裁除四周深灰噪点带、完成黑底亮度抠图或透明边缘清洗，并强制最外圈 `10px` Alpha 归零（`outer10pxMaxAlpha === 0`）的 `1080×1920` 模板 PNG。
- **MultiTimelineDraft（剪映明文多时间线草稿）**：原地引用本机原片（零拷贝）、将 N 条成片装配进同一个剪映工程 `Timelines/<UUID>/draft_content.json` 的明文草稿；主轨 `VideoTrack` 恒为 `scale = 1.0`、`Overlay` 模板轨严格只盖正片（`0 → 片尾起点`），遇剪映 11.x 加密同名旧稿自动重命名为 `_bak_*` 备份后新建。
