# SPEC-03 验收报告 — 剪映真机：多时间线 + 模板/片尾轨道

- 日期：2026-11-28
- 状态：**机器部分 PASS / 人工可视性 NOT RUN（等用户在剪映里打开确认）**
- 前序：`SPEC-02`、`SPEC-01b`
- 草稿：`MUXI-ACC-20261128-v1`（全新草稿，未复用、未改动任何既有草稿）

## 1. 做了什么

按 SPEC-03「机器部分」执行，用真实素材（`D:\原素材\0910\我在侯府当甩手掌柜` 第 1/2/3/5/8/10/12 集）走与产品同一条代码路径生成草稿：

1. 每个变体用 `capcut compile` 生成单时间线草稿（3 条 video 轨：主视频轨、`MUXI 片尾 · …`、`MUXI 模板 · …`）；
2. 再用仓库里的 `assembleMultiTimelineDraft`（`src/main/workflows/short-drama-batch/multi-timeline-assembler.ts:278`）把 3 份单时间线装配成一个工程的多时间线；
3. 装配后跑 `validateMultiTimelineDraft`、`capcut lint --no-probe`、`capcut version`、`capcut projects`。

探针脚本：`probe-build.mjs`（本次归档），产物数据：`result.json`。

**先备份**：`root_meta_info.before.json` = 141 条索引的原样副本（198,746 字节）。

## 2. 机器侧结果（全部实测）

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 3 份单时间线编译 | status 0 / 各 3 轨 6 段 / 52,500,000 µs | `result.json` → `compile` |
| 多时间线装配 | 3 条时间线，主时间线 `6B7982FC-C39C-4F81-9B92-3E759FE987C5` | `result.json` → `timelines` |
| 结构自洽校验 | **7 项全过**（`validateFailed: []`） | `result.json` → `assembleChecks` / `validateChecks` |
| 时间线命名 | `变体01 侯府开场爆点` / `变体02 反打悬念钩` / `变体03 身份揭晓`（**不是** `-1`/`-2`/`-3`） | `timeline_layout.json`、`project.json` |
| `capcut lint --no-probe` | `{"errors":0,"warnings":0,"info":0,"total":0}` | `lint.json` |
| `capcut version` | `app_source: lv`、`app_version: 11.8.0`、`support.status: known-broken` | `version.json` |
| `capcut projects` | 能在草稿库中唯一定位 `MUXI-ACC-20261128-v1` | `projects.json` |
| 素材落盘 | 234,141,126 字节复制进 `assets/tl-{1,2,3}` | `result.json` → `mediaCopyBytes` |

草稿目录结构（实测）：

```
MUXI-ACC-20261128-v1/
  draft_content.json          id = 6B7982FC-…（主时间线），duration 52500000，1080x1920 9:16
  draft_meta_info.json
  timeline_layout.json        activeTimeline = 6B7982FC-…，dockItems[0].timelineIds = 三条
  Timelines/project.json      main_timeline_id = 6B7982FC-…，三条 timeline 名字一致
  Timelines/<UUID>/draft_content.json   ×3，各 content.id = 目录名
  assets/tl-1 … tl-3
```

第 1 条时间线的轨道（`variant-01-tracks.json`）：`MUXI 主视频轨 · 变体01 侯府开场爆点`（4 段，0→48s）、`MUXI 片尾 · 变体01 侯府开场爆点`（48→52.5s）、`MUXI 模板 · 变体01 侯府开场爆点`（0→52.5s，整幅半透明 PNG 覆盖全片）。

## 3. 本轮发现的三处问题（重要，比验收本身更值得关注）

### F1（P0）：本机剪映 11.8 下，产品导出路径会直接拒绝执行

`capcut-cli 0.36.0` 对剪映 ≥6.0（加密草稿时代）一律拒绝写入，除非加 `--force-write`；本次编译的原始报错就是：

```
refused [version-boundary]: JianYing 11.8.0 is known-broken (>= 6.0: encrypted draft_content.json era …)
```

而产品代码是**主动服从**这个守卫的：

- `src/main/workflows/short-drama-batch/jianying-adapter.ts:450` → `if (version.support?.write_guard === "refuse" || version.support?.status === "unsupported") throw new Error("capcut-cli 判定当前剪映版本/工程结构不支持安全写入；没有使用 --force-write 绕过保护");`
- 同文件 `:554-556` → `if (version.support?.write_guard === "refuse") throw new Error("capcut-cli 对当前剪映草稿库给出 refuse 写入保护；未创建任何原生工程");`
- 同文件 `:551-553` → 草稿库里只要有一个工程的版本不是 `5.9.x`，就 `throw new Error("当前剪映草稿库可读取的版本为 …，适配器当前只允许使用 5.9.x 工程作为模板…")`
- `src/main/workflows/short-drama-batch/executors.ts:772-773` → `forceWrite: false`，注释明写"不会使用 --force-write"

**结论**：这台机器装的是剪映 11.8.0，草稿库里 `当你抬头时第一季` 与 `MUXI-SPIKE-11x-…` 都不是可读取的 5.9.x 工程（前者直接报 `none contained a readable timeline`）。所以**在应用内点「剪映原生草稿导出」必然失败**，失败点在模板选择阶段，根本走不到写盘。本次验收草稿之所以能生成，是因为探针脚本显式加了 `--force-write` 并把 `draft_info.json` 当种子——这**不是**产品的正常路径。

需要决策：要么把剪映降到 5.9.x（capcut-cli 明确推荐 pinning），要么给产品加一个显式的、需用户确认的"强制写入（已知可能被剪映拒绝）"通道，并把版本探测改成"无 5.9.x 工程时的降级策略"。这属于功能决策，不在验收范围。

### F2（P1）：多时间线装配器只认 `draft_content.json`，而 11.8 的 compile 只产出 `draft_info.json`

`src/main/workflows/short-drama-batch/multi-timeline-assembler.ts:300`：

```ts
const file = path.join(stagePath, "draft_content.json");
contents.push(await readPlaintextJson(file));
```

实测（seed 声明 `app_version 11.8.0`）：`capcut compile` 的输出目录里只有 `draft_info.json`（18,326 字节，含 3 轨 6 段）、`draft_meta_info.json`、`assets/`，**没有 `draft_content.json`**。本次探针是把 `draft_info.json` 复制成 `draft_content.json` 才装配成功的。

也就是说：即使放开了 F1 的版本守卫，在 11.8 上多时间线装配仍会因缺文件而失败；而且两份文件在 11.8 里的角色是反的（版本支持矩阵记录：11.4+ 的主文件是 `draft_info.json`，往目录里丢 `draft_content.json` 恰恰是"草稿内容已损坏"的常见成因）。装配器需要按实际主文件选择输入，而不是写死名字。

### F3（已修）：`PackagingPage` 文案与代码矛盾

- `src/renderer/src/pages/PackagingPage.tsx:143`「…实际剪映叠加轨道仍待接入。」→ 改为「…导出时写入剪映草稿的模板末轨与片尾独立轨（剪映内是否正常显示仍待人工验收）。」
- 同文件 `:150`「支持图片/动态视频；剪映叠加轨道后续接入」→「支持图片/动态视频；导出时写入草稿的模板末轨」

理由：`jianying-adapter.ts:105-148` 确实已经在写这两条轨，原文案会让用户以为功能不存在。

## 4. 人工验收清单（请你在剪映里逐项确认）

打开方式：**先完全退出剪映（含托盘 `JianyingProTray.exe`），再重新启动**——本轮没有执行 `capcut register --apply`（SPEC-03 明确不做），新草稿目前不在 `root_meta_info.json` 的 141 条索引里，需要剪映启动时自行扫描。若列表里仍看不到，先做第 0 项再回来看。

| # | 检查项 | 结论 |
| --- | --- | --- |
| 0 | 草稿列表出现 `MUXI-ACC-20261128-v1`（若无：告诉我，我换注册路径重试） | 待填 |
| 1 | 打开时没有版本不兼容 / 加密 / 工程损坏提示 | 待填 |
| 2 | 三条时间线各一条，名称是 `变体01 侯府开场爆点` / `变体02 反打悬念钩` / `变体03 身份揭晓` | 待填 |
| 3 | 每条时间线里能选中、拖动、裁剪主轨片段 | 待填 |
| 4 | 抽查画面/集数与源文件一致（变体01 = 第 1、2 集） | 待填 |
| 5 | 音频落点无截断、无爆音 | 待填 |
| 6 | `MUXI 模板 · …` 轨在最上层，半透明底栏文字覆盖 0→52.5s 全片 | 待填 |
| 7 | `MUXI 片尾 · …` 独立轨在最末 48→52.5s | 待填 |
| 8 | 保存 → 关闭 → 重开，三条时间线与素材仍在 | 待填 |

截图建议：草稿列表、每条时间线的轨道面板各一张。

## 5. 收尾与约束

- **一旦剪映打开过该草稿，它会加密 `draft_content.json`**（上一个探针草稿的实证：首字节 `9eE6/nkjd6fX`，`JSON.parse` 直接抛错）。之后任何脚本都不能再改写这个目录，需要新草稿就换名字重建。
- 本轮没有动 `当你抬头时第一季`，没有动 `MUXI-SPIKE-11x-20261127035703`，没有改 `root_meta_info.json`（前后都是 141 条，已核对）。
- 未提交、未推送。

## 6. 复现

```bash
cd "D:\zcode workspace\muxi -v3\muxi-v3"
node tmp-spec-03/build.mjs      # 会先检查目标草稿不存在，再编译 3 个变体并装配
```

脚本要点（见 `probe-build.mjs`）：素材取 `D:\原素材\0910\我在侯府当甩手掌柜`；片尾统一用第 12 集 70.0–74.5s；模板用 `template-overlay.png`（ffmpeg 生成的全幅 RGBA 半透明底栏，1080×1920）；`compile` 额外带 `--force-write`（F1 的原因），并在装配前把 `draft_info.json` 复制成 `draft_content.json`（F2 的原因）。

## 7. 首轮人工验收反馈（2026-11-28，用户）

- **通过**：剪映里确实出现了三条时间线 `变体01 侯府开场爆点` / `变体02 反打悬念钩` / `变体03 身份揭晓` → M4 的"多时间线在真实剪映可见"这一项 **PASS**（此前一直是 BLOCKED）。
- **不通过**：成片内容"剪的不行，原片剧情断断续续"。用户要求：**中间不要剪，原片多长就原样，只挑好看的开头和结尾，组成指定时长与数量的成片**。
- **定性**：这**不是探针的手误**。验收草稿 `MUXI-ACC-20261128-v1` 的 4 段×12s 拼法，正是产品当前的变体模型——`src/main/services/story-batch-planner.ts:284-290` 的 `segments = [hook, ...plan.body, plan.ending]`，加上 `sample-service.ts:52-57` 把每集三等分成"开场/中段/收尾"。也就是说，产品导出到剪映的结果就会是断续的。已立项 **SPEC-09**（`docs/Spec/SPEC-09-continuous-variant-model.md`）。
- **剪映版本**：用户表示"能跟随当前电脑安装的剪映版本最好，但暂时不做视频导出，现状可接受"。P0-5 因此**降级为待办（P1）**，不再阻塞本轮。

## 8. 连续版复验草稿 `MUXI-ACC-20261128-v2`（2026-11-28 追加）

为了把"断续"与"连续"的差别直接摆到剪映里，用同一套装配代码又生成了一份草稿。**每个时间线 = 3 集整集连播，集内一刀不剪、无重排、无缺口**，只有"从哪一集开始、到哪一集结束"是选出来的。

| 时间线 | 覆盖集 | 内容时长 | 主轨结构 |
| --- | --- | --- | --- |
| `变体01 侯府开场爆点` | 第 1–3 集 | 253.3 s（4:13） | 91.5 s + 97.0 s + 64.8 s，每段都从该集 0 秒开始 |
| `变体02 反打悬念钩` | 第 4–6 集 | 228.0 s（3:48） | 整集连播 |
| `变体03 身份揭晓` | 第 8–10 集 | 210.3 s（3:30） | 整集连播 |

- 结构校验：`lint` = `{"ok":true,"summary":{"errors":0,"warnings":0,"info":0,"total":0}}`；`projects` 能唯一定位；`assembleChecks` 全过。
- 目录：22 文件 / 307.6 MB；`draft_content.json` + `draft_meta_info.json` + `timeline_layout.json` + `Timelines/`（3 条 + `project.json`）+ `assets/`。
- 轨道（以变体01 为例）：主轨 0→253.3 s（3 段整集）、`MUXI 片尾 · …` 253.3→257.8 s、`MUXI 模板 · …` 0→257.8 s 全幅覆盖。
- 复现：`node tmp-spec-03/build-v2.mjs`；结果 `tmp-spec-03/result-v2.json`。
- 仍需人在剪映里看：剧情是否连贯、集与集之间是否无缝、模板/片尾轨道是否仍在正确位置。

