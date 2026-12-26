# MUXI 金标准样片集标注指南（约 30 分钟）

这套标注用来当整个产品的**独立裁判基准**：以后每次改代码或升级模型，都会自动跑 `npm run eval:golden` 与 `npm run eval:golden:real` 打分，分数下降或出现硬伤就不允许发版。

## 4 部真实标杆剧（位于 `D:\抖音素材下载`）

| 编号 | 剧名 | 素材目录 |
|---|---|---|
| `drama_20` | 遇见你的避风港 | `D:\抖音素材下载\20` |
| `drama_19` | 贴完窗膜的第四天，他们找上门 | `D:\抖音素材下载\19` |
| `drama_18` | 寒土生繁花之真假千金 | `D:\抖音素材下载\18` |
| `drama_17` | 许她一灶烟火 | `D:\抖音素材下载\17` |

## 标注方法（直接改 `golden/labels.json`）

1. 用当前最新版 MUXI 对每部剧各跑一次成片，抽查成片或剪映时间线。
2. 在 `golden/labels.json` 中把对应剧的 `"verdict"` 从 `"unlabeled"` 改为 `"good"`（整体可直接发）或 `"bad"`（存在明显问题），在 `"reason"` 里写一句人话原因（例如 `"前贴抓人，中段换源无跳戏"` 或 `"第 7 条中段换源跳剧情"`）。
3. 如果某几条成片特别好或特别差，在 `"clipLabels"` 里按条号记录：
   ```json
   { "clipNo": 7, "verdict": "bad", "reason": "01:04 换源处跳了剧情" }
   ```
4. 保存后执行：
   ```powershell
   npm run eval:golden:real
   ```
   脚本会自动统计 **成片体检官对人工坏片的召回率** 与 **客观五维总分**；当你要把新分数锁定为发版基线时，运行：
   ```powershell
   node scripts/eval-golden.mjs --real --write-baseline
   ```
