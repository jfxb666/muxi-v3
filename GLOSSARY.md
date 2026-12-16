# GLOSSARY — MUXI 短剧快剪领域词汇表

- **EpisodeTimeline（分集时间轴）**：整部短剧所有分集（`1.mp4…N.mp4`）经 FFprobe 探测后拼成的连续绝对时间轴（`absStartSec`），用于跨集连续区间切片。
- **SentenceAnchor（句子锚点）**：由 **20ms RMS 人声能量包络**（整集 8% 分位自适应噪声底 + 10 dB 活跃阈值，抵抗短剧背景配乐）与 **画面烧录字幕离线 OCR** 融合出的完整台词句，携带 `absStartSec`、`absEndSec` 与句后真静音时长 `postSilenceSec`。
- **CutRow（成片切点行）**：一条推广成片的连续播放区间定义：高光开头句 → 跨集原序连续正片 → 悬念钩子结尾句（按 **句尾 + ≥0.35s 最短静音** 戛然而止）+ 轮换片尾。
- **CutPlanner（排片接缝）**：由两个适配器共同支撑的选片接缝：`planWithLocalRules`（断网零 API Key 高能词/静音约束求解器）与 `planWithCloudAi`（单密钥大模型剧情选点增强器），输出统一经音频包络吸附与 `validateCutPlan` 硬校验。
- **HardenedOverlay（去黑边加固模板）**：自动裁除四周深灰噪点带、完成黑底亮度抠图或透明边缘清洗，并强制最外圈 `10px` Alpha 归零（`outer10pxMaxAlpha === 0`）的 `1080×1920` 模板 PNG。
- **MultiTimelineDraft（剪映明文多时间线草稿）**：原地引用本机原片（零拷贝）、将 N 条成片装配进同一个剪映工程 `Timelines/<UUID>/draft_content.json` 的明文草稿；主轨 `VideoTrack` 恒为 `scale = 1.0`、`Overlay` 模板轨严格只盖正片（`0 → 片尾起点`），遇剪映 11.x 加密同名旧稿自动重命名为 `_bak_*` 备份后新建。
