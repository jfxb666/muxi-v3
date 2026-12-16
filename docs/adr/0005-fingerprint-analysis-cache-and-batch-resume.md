# ADR-0005：按素材指纹缓存音频/字幕与导演分批检查点，支持调参秒重排与断点续跑

- **状态**：已生效
- **背景**：36 集短剧的 20ms RMS 音频扫描、本地 OCR 与导演高清分批视觉看片（6 批视觉请求）耗时且消耗云端 Token。实际剪辑中，用户常会反复调整生成条数（15→20 条）、时长范围或分布策略（全剧均匀→前段 7:3），或在长剧看片中途因网络闪断中断。
- **决策**：在 `<userData>/analysis-cache/<fingerprint>/` 中以每集 `(episodeNum, fileName, durationSec, byteSize, mtimeSec)` 的 SHA-256 为指纹缓存 `audio-index.json`、`subtitles.json` 与按 `(modelHash, batchRange)` 切分的 `director-batches/*.json` 检查点；任意文件增删改自动失效，调参重排直接秒级命中，长剧看片中断后重跑自动跳过已完成批次。
- **后果**：调参二次排片时间从数分钟降至秒级，长剧视觉精看具备断点续跑容错，且完全复用 `resolveDataDir()`，保证 Vitest 与 Playwright E2E 隔离零污染。
