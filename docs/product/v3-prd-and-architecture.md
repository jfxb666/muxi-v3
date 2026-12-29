# MUXI v3.0.0 产品需求与架构

**目标**　剪辑员从一个授权素材目录出发，选择投流场景，在同一个监看台核对开头、结尾和字幕，最后交付可追溯的 MP4 或可精修的剪映多时间线草稿。目标条数、实际排出、通过体检和成功交付分别计数。

**交付边界**　Wave 1A 提供场景数据、纯函数、共享 DTO 和请求校验。下文渲染、持久化、预览与交互是后续实现及验收要求。四个新请求由 Wave 2 一次接线，当前不能调用。视觉样式由 Wave 1B 维护。

## 1. 谁在什么场景下使用

依据 [行业调研与技术分析](v3-industry-research-and-tech-analysis.md) 与 [产品事实和用户故事](product-facts-and-stories.md)，沿用 Windows 本地优先、双入口、三步工作流和双交付。行业调研提供设计方向，以下数值为本版产品决定，平台实机结果另验。

| 用户与痛点 | 关键任务 | 产品取舍 |
| --- | --- | --- |
| 首次接手短剧的剪辑员面对大量底层参数 | 判断分集还是同剧多源，离线排出第一批 | 按素材选入口，再点场景。高级字段折叠保值，预设不切换模型、不打开云端 |
| 批量投流运营需要多条可复现的变体 | 一次配好条数、节奏、包装和平台，试导一条后再选导 | 共享一份配置，按条号微扰。展示实际参数、缺条原因与可交付数，不承诺平台审核或投放收益 |
| 审片人要快速发现断句、字幕错字和遮挡 | 连续扫片，同屏看边界台词，修字或换句 | 左队列配右侧吸顶监看，保留原有试听、逐句微调、精剪和弹窗，不扩展多轨编辑器 |
| 精修和交付人员要保住原片与历史工程 | 核实范围、时长、草稿轨道和回执 | 原片包装只作用于 MP4 正片。剪映继续引用本地源片，同名旧稿按 [ADR 0003](../adr/0003-jianying-11x-encrypted-draft-backup-rebuild.md) 备份重建 |

原片（Series）沿分集绝对时间轴连续截取。混剪（Mashup）按同剧源片组织前贴、正片、接力与片尾，继续执行独立的接缝和唯一性检查。两者共用场景入口和 HUD。本版台词写操作仅面向有 `session.anchors` 的原片会话。

## 2. 场景与数据流

[studio-presets.ts](../../src/shared/studio-presets.ts) 是可执行的场景表。通过 [duanju-ipc.ts](../../src/shared/duanju-ipc.ts) 统一导入。`getScenarioPreset(id)` 对未知或缺失 ID 返回 `undefined`。选定场景后复制对应分支到表单，允许继续修改。切换场景只覆盖表中字段，保留素材、剧名、模板、片尾、画幅、分析模式和目标目录。

首页与 `ScenarioPresetSelector` 共用 `SCENARIO_PRESETS` 中的只读展示字段。卡片标题取 `label`，一句话定位取 `tagline`，卖点取 `highlights` 的 2–3 个短标签。文案描述预设初始定位，切换工作流或手动调参后，启动栏与交付清单按生效字段生成。

### 2.1 原片表单

| `scenarioPresetId` 与名称 | `clipCount` | `minDurationMin`–`maxDurationMin` | `pacingStrategy` | `dedupIntensity` | `enableHookTitleBanner` / `hookTitleStyle` | `subtitleBurnInStyle` | `safeZonePlatform` |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| `douyin_ad_burst` 抖音付费投流爆款 | 15 | 3–5 | `front_70_30` | `light` | 开 / `viral_yellow` | `viral_yellow` | `douyin` |
| `kuaishou_matrix_remix` 快手高燃矩阵去重 | 20 | 2–4 | `front_70_30` | `medium` | 开 / `alert_red` | `viral_yellow` | `kuaishou` |
| `channels_story_long` 视频号/红果沉浸剧情 | 10 | 4–6 | `balanced` | `light` | 开 / `cinema_gold` | `clean_white` | `channels` |
| `jianying_clean_master` 剪映精修无损母本 | 15 | 3–5 | `balanced` | `off` | 关 / `viral_yellow` 备用 | `off` | `off` |

后四列属于 `series.packaging`，另有 `bgmFilePath = null` 与 `bgmVolumeDb = -16`。所有预设初始均无配乐。`front_70_30` 把更多开头分配到前段，`balanced` 覆盖全剧，两者均保持集序。母本表示关闭新增包装，MP4 仍有编码过程。

### 2.2 混剪表单

| 场景 ID | `clipCount` | `minDurationSec`–`maxDurationSec` | `durationMode` | `depthMode` | `softMaxOverrunSec` | `safeZonePlatform` |
| --- | ---: | --- | --- | --- | ---: | --- |
| `douyin_ad_burst` | 15 | 180–300 | `strict_range` | `deep_remix` | 15 | `douyin` |
| `kuaishou_matrix_remix` | 20 | 120–240 | `staggered_ladder` | `deep_remix` | 20 | `kuaishou` |
| `channels_story_long` | 10 | 240–360 | `strict_range` | `long_mine` | 30 | `channels` |
| `jianying_clean_master` | 15 | 180–300 | `strict_range` | `hook_swap` | 0 | `off` |

抖音收紧顺延，快手用短中长阶梯拉开批次差异，长剧情留足收句空间，母本采用原速原画并关闭顺延。启动栏同时展示区间与可顺延秒数。混剪只将 `safeZonePlatform` 留给监看台，其余映射到现有 `GenerateMashupPlanInputDto`，不改变混剪 IPC 与单条包装规则。

### 2.3 从启动到恢复

1. **导入与排片。** 单剧和批量使用同一份表单快照。Series 提交前将分钟乘 60 写入 `minDurationSec` 和 `maxDurationSec`。实际入口 `generatePlanInputSchema` 同时校验 `generatePlan` 和 `enqueuePlanJob`。`packaging` 与 `scenarioPresetId` 独立可选，无新增默认注入。仅传 ID 只记录来源，不重套参数。
2. **审片与修改。** Wave 2 将两字段从 `GeneratePlanInputDto` 传入 `CutPlanSessionDto`，排队重试、恢复、重排时继承实际值。Step 2 整批包装条修改同一份配置，保存成功再标为已应用。保留锁定行的切点、原声增益和片尾。重开会话读取保存值，场景表后续调整不改旧批次。
3. **交付与复查。** 启动栏、卡片、Step 3 从 `summarizeSeriesPackaging` 读取 `labels` 与 `summary`。标签按去重、花字、字幕、配乐音量、安全区的顺序显示，隐藏未启用项与本机路径，全关显示“原片无包装”。区分监看参考、MP4 效果和草稿轨道。Step 3 列出选择条号、预计输出时长、编码方式、体检、回执复用与实际文件。
4. **历史兼容。** `normalizeSeriesPackagingConfig` 只在读取与编辑时逐项修复，缺失、无效枚举和非有限音量回到默认，空白配乐路径视为关闭，有限音量限幅至 −36…+6 dB。全关默认值同母本包装。写 IPC 时传完整配置，由 Zod 拒绝非法字段、越界音量或空路径。旧请求和旧会话可继续省略整个对象，不要求批量迁移。

## 3. 原片 MP4 包装引擎

**处理顺序。** 从已通过交付检查的会话取本次条目快照，展开跨集正片，在统一输出时钟上变速与调色，叠加模板、花字和字幕，混入闪避后的配乐，最后拼接原速片尾。全关时沿用原导出路径。模板沿用灰边清理和最外 10 px 全透明要求，仅覆盖正片。原片剪映主轨始终 `render_index=0`、`scale=1.0`、位移为零，模板轨为 1，无独立音频轨。可编辑字幕轨沿用 `includeSubtitleTrack`，与 MP4 烧录开关分离。

### 3.1 可复现的去重档位

`resolveSeriesDedupParams(intensity, clipNo)` 使用原条号 `row.no`，选导第 2、4 条时仍使用 2、4。无效条号在纯函数中回退到 1，IPC 仍拒绝非正整数。原始素材和锚点时间不改。水平翻转始终为 `false`。

| 档位 | `speedRatio` | `zoomRatio` | 亮度 / 对比度 / 饱和度 | 颗粒强度 | 智能抽帧 |
| --- | --- | --- | --- | ---: | --- |
| `off` | 1 | 1 | 0 / 1 / 1 | 0 | 关 |
| `light` | 1.005–1.015 | 1.004–1.010 | ±0.003 / 1.01 / 1.015 | 0 | 关 |
| `medium` | 1.020–1.030 | 1.012–1.018 | ±0.006 / 1.02 / 1.030 | 2 | 开 |
| `strong` | 1.040–1.050 | 1.024–1.030 | ±0.009 / 1.03 / 1.045 | 4 | 开 |

按 `clipNo - 1` 对 11、7 分别取余，以千分之一为步长叠加到速度、缩放下限。亮度按奇数条正、偶数条负。三个开启档位在 1–40 条内各有 40 种组合。等比放大、裁切时保护底部原有字幕。抽帧保留显示时间戳，按目标帧率补齐时间轴，不能缩短对白或累积音画漂移。

### 3.2 时间、图层与声音

- **时间基准。** 设正片源区间为 `[S,E)`，速度为 `v`，输出正片长度 `B=(E-S)/v`。视频按 `setpts` 缩放时间，音频用 `atempo` 保调。含片尾预计长度为 `B + outroDurationSec`，试导、全导、回执和 QC 使用同一算法。选点仍遵循 [ADR 0001](../adr/0001-rms-20ms-speech-envelope-over-silencedetect.md)。若变速导致交付时长或片尾真静音低于要求，预检标明条号，提示调整切点或减弱去重，禁止悄悄改动切点。
- **开场花字。** 仅在 `enableHookTitleBanner` 开启时显示一次，取经审片的 `row.title`，空时回退 `openText`，两者皆空时提示补充标题。输出区间为 `[0,min(3,B))`，跨集与循环预览均按成片时间定位。位于安全区上沿内，最多两行，长文换行后缩字或省略。复用 `HookTitleStyle` 的亮黄、警示红、新闻白、电影金和现有字体探测。文本按纯文本文件输入，转义路径、换行、百分号和滤镜控制字符。
- **烧录字幕。** `off` 关闭，`viral_yellow`、`clean_white`、`cinema_gold` 使用高对比描边。只取有效台词，先求句子 `[a,b)` 与正片交集，再将每个端点 `t` 换算为 `(t-S)/v`，裁到 `[0,B]`，丢弃零长事件。按输出时钟生成 ASS，转义控制序列，不在分集接缝重置时钟。可用字幕不足时标明缺失条号，不将纯音频占位符烧入成片。用户可修正文本或关闭烧录后重试。
- **情绪 BGM 自动闪避。** 仅使用用户选定的本地配乐，`null` 关闭。开启后检查文件存在且含可解码音轨。配乐循环或裁齐至 `B`，按 `bgmVolumeDb` 增益。原声经条目增益与变速后补齐、裁齐到 `B`，用 `apad → atrim → asplit` 分出主声与侧链。`sidechaincompress` 压低配乐，主声直通合混并限峰，沿用混剪的攻击 30 ms、释放 350 ms 作为起点。无原声音轨时补静音，配乐正常播放。片尾不变速、不抽帧、不叠图文或配乐。配乐失效时提示重选或关闭，禁止静默导出错版。

### 3.3 复用与失效

`mp4-exporter.ts` 调用 `deliverMp4` 时把归一化包装、实际去重参数、条号、渲染规则版本、实际花字文案、有效字幕文本与时间、画布和字体样式纳入 `recipe`，配乐文件加入 `sources`。保留原有素材、模板、增益及片尾依据。只有参数、素材指纹、落盘文件和检查结果一致才复用。相同路径替换配乐、只改错字、只改样式也必须使受影响产物失效。

`series-preview-media.ts` 对视频与原帧分别做有界内存 LRU，按会话、行边界、素材指纹、预览段、输出尺寸和实际效果区分键。仅缓存成功结果，相同在途请求共用一次解码。切会话、关闭预览和改动后抛弃迟到响应。纯包装变化不清除 [分析缓存](../adr/0005-fingerprint-analysis-cache-and-batch-resume.md)，改字也不改写跨项目共用的识别结果。

## 4. 9:16 分屏审片台与安全区 HUD

Series 与 Mashup Step 2 共用 `.studio-split-workspace`。左侧为可筛选队列，右侧为吸顶 9:16 监看台及当前条目检查器。切换选中条时停止旧媒体、清除上一条的标题和字幕，选中态与播放器同步。保留弹窗、原帧、原声试听与原选择器。窄屏改成单列并保留当前条号。横片等比完整显示，不拉伸。包装预览标明模拟效果，原帧与原声维持可比较的原始状态。

`SAFE_ZONE_PROFILES` 以实际视频内容矩形左上角为原点，单位为百分比。设矩形左上角为 `(x,y)`、宽高为 `W,H`，顶线为 `y+H×topPct/100`，底线为 `y+H×(100-bottomPct)/100`，右线为 `x+W×(100-rightPct)/100`。排除播放器黑边与控件。字幕范围指整个字框在高度方向允许占用的区域。花字与字幕右边缘均避开右侧按钮带。

| `id` | 顶部 `topPct` | 底部 `bottomPct` | 右侧 `rightPct` | `subtitleYRangePct` | HUD 提示 |
| --- | ---: | ---: | ---: | --- | --- |
| `off` | 0 | 0 | 0 | [0, 0] | 隐藏参考线，手动开启字幕时沿用普通下方居中布局 |
| `douyin` | 12 | 25 | 16 | [62, 72] | 顶部导航、投流文案与组件、头像与互动栏 |
| `kuaishou` | 10 | 22 | 15 | [65, 75] | 顶部导航、作者与作品信息、点赞与评论 |
| `channels` | 10 | 20 | 12 | [67, 77] | 顶部导航、账号与视频描述、互动按钮 |

线条、半透明遮挡带和 `labels.top/bottom/right` 仅用于监看，鼠标事件穿透，任何导出均不得携带 HUD。Series 的文字排版使用同一安全区几何。`channels` 用作长剧情场景参考。以上均为产品初始参考值，需实机抽查，不能保证所有平台版本与广告组件不遮挡。

## 5. Descript 风格台词快剪

1. **读取。** 选中原片条目，取与 `[startAbsSec,endAbsSec)` 相交的全部句子，按 `absStartSec`、`id` 稳定排序，每侧追加 `contextLines` 句，缺省 3，范围 0–30。跨集连续取句，首尾不足时截断。显示集号、本集时间、原文、开头和结尾标记，片外文字弱化。没有有效台词时保留试听和波形精剪入口，视觉直看不强行补跑 OCR。
2. **定位。** 点击文本行只定位预览，当前句高亮。显式点击“设为开头”或“设为结尾”才修改切点。精剪后若某端锚点为 `null`，仍按实际秒数展示窗口，禁止伪造锚点归属。对锁定条目先提示解锁。切片列表支持 ↑/↓、空格、L、R，文本输入、中文输入法组字和媒体控件使用各自的按键行为。
3. **改字。** 行内编辑只改变文本，Enter 提交，Esc 放弃。提交前提示同一锚点涉及的切片。成功时同步 `session.anchors` 与所有引用该 ID 的 `openText/endText`、字幕及监看文案。保留时间戳、音频证据和手改标题。若修正会影响锁定行，先提示解除相关锁定。失败保留用户输入以便重试。按 ID 定位，同文不同 ID 不联动。
4. **跳切。** `target=start` 设置开头，`target=end` 设置结尾。根据所选锚点和未改端重建连续区间，保留用户标题、增益、片尾与另一端的精剪值。沿用 20 ms RMS 吸附，句尾真静音至少 0.35 s，距下一句开口至少 0.05 s。校验集序、持续时间、同开头最多 2 条、同尾全批唯一、相同首尾组合不得复用。失败指出条号和建议，不自动换到其他句。
5. **落盘与回显。** 编辑后重算涉及条目及整批 `validateCutPlan`。不可接受的冲突在落盘前中止。边界变更使旧缩略图、预览和音频复核失效，未复检不能展示通过。保存成功后使用返回的新会话刷新当前条与窗口。请求按会话、条目身份与序号匹配，切换项目、快速连点或删除重编号后不得显示过期结果。

## 6. Wave 2 IPC 接线契约

统一出口为 [duanju-ipc.ts](../../src/shared/duanju-ipc.ts)。请求类型见 [series-types.ts](../../src/shared/ipc/series-types.ts)，运行时校验见 [schemas.ts](../../src/shared/ipc/schemas.ts)。下表最后一列是 `Promise` 成功值。所有请求都只接受表内字段，ID 去除首尾空白后必须非空，`clipNo` 为从 1 开始的整数。

| 通道名（键取最后一段） | 请求 DTO 与字段 | Zod schema | 成功值 |
| --- | --- | --- | --- |
| `muxi:duanju:getClipTranscriptWindow` | `GetClipTranscriptWindowInputDto` · `sessionId, clipNo, contextLines?` | `getClipTranscriptWindowSchema` | `ClipTranscriptWindowDto` |
| `muxi:duanju:updateAnchorText` | `UpdateAnchorTextInputDto` · `sessionId, anchorId, text` | `updateAnchorTextSchema` | `CutPlanSessionDto` |
| `muxi:duanju:jumpClipToAnchor` | `JumpClipToAnchorInputDto` · `sessionId, clipNo, anchorId, target` | `jumpClipToAnchorSchema` | `CutPlanSessionDto` |
| `muxi:duanju:updateSeriesPackaging` | `UpdateSeriesPackagingInputDto` · `sessionId, packaging, scenarioPresetId?` | `updateSeriesPackagingSchema` | `CutPlanSessionDto` |

- `ClipTranscriptWindowDto` 包含 `sessionId, clipNo, startAbsSec, endAbsSec, startAnchorId, endAnchorId, anchors`。`anchors` 为 `TranscriptAnchorItemDto[]`。每条复用 `SentenceAnchorDto` 的 `id`、集号、全剧时间、停顿、下一句开口、文本和评分，附 `localStartSec, localEndSec, inClip, isStart, isEnd`。写请求的 `anchorId` 对应 `item.id`。无锚点的合法条目返回空数组。
- `text` 首尾去空白后长度为 1–200 个 UTF-16 码元，拒绝内嵌换行与 NUL。`target` 只可为 `start` 或 `end`。`seriesPackagingSchema` 校验完整七字段快照，`scenarioPresetIdSchema` 只接受四个场景 ID。更新包装未传 ID 时保留原来源。清空配乐传 `null`，不传空字符串。包装写入不触发重排。
- **接线顺序。** Wave 1A 仅导出以上 schema，不往 `ipcRequestSchemas` 添未注册的键。Wave 2 在同一改动中为四个键补齐 `ipc-channels.ts`、`ipcRequestSchemas`、`DuanjuBridge`、沙盒 preload 调用及 `register-series-ipc.ts` 的 `handleTrusted`。保持 [ADR 0004](../adr/0004-esbuild-single-file-sandbox-preload.md) 单文件预加载。每个请求恰好一个 schema，事件不可 invoke。
- **串行写入。** 读窗口使用一次已提交快照，禁止写库。三个写操作与既有换尾、衍生共用 `series-row-mutations.ts` 的 `withSeriesSessionWriteLock(sessionId, …)`，按会话排队，禁止另建平行锁。锁内重新 `loadPlanSession`，核验行与锚点归属，按字段合并到最新会话，校验后一次 `savePlanSession`。同配置后写覆盖前写，不从旧快照覆盖其他字段。无论成功或抛错都释放锁。不同会话可并行。
- **异步边界。** 文件探测、解码、抽帧和复检等耗时工作放在锁外。跨 `await` 后重新加锁，以原始首尾 ID 和秒数核对条目身份再合并。仅凭条号无法识别删除后的新行，身份不匹配时拒绝回写、提示刷新。保存后缩略图失败单列“已保存，预览待刷新”，避免误导用户重复提交。串行写锁只解决服务内并发合并，Series 请求不假设已有 Mashup 的版本号机制。
- **错误处理。** 入口先验证可信发送方，再经 `parseIpcRequest` 校验。当前 `handleTrusted` 在业务处理前解析，接线时须同时覆盖参数解析失败与异步错误的安全展示。业务失败按 `toSafeUiError` 和 `UiErrorDto` 处理，发送方不可信直接拒绝。前端只显示安全文案与可用诊断编号，兼容 Electron 仅传消息的情况。无此会话、条目或锚点时提示重载，冲突给受影响条号，素材失效提示重选，暂时失败保留重试。禁止静默回落到邻近句、暴露原始堆栈或记录台词全文。

## 7. 验收矩阵

以下是通过条件。Wave 1A 的自动测试限于共享模块与兼容性，后续各项需另存验收记录。样本使用隔离目录内的授权分集与同剧多源，至少包含跨集、无台词、可辨字幕、短配乐和原速片尾。

| 阶段 | 验证动作 | 可量化通过条件 |
| --- | --- | --- |
| 1A · 契约 | 执行 `v3-product-presets-and-contracts.test.ts` 与 `ipc-contract.test.ts`，再跑指定 ESLint 与 `npm run typecheck` | 4 个场景 × 2 入口映射一致，4 档 × 40 条均在边界内，6 个 schema 合法与非法用例通过。旧的直接与排队请求字段零变化，现有通道零增减，类型错误和 lint 警告均为 0 |
| 2 · 接线 | 检查四个键从 preload 到处理器的往返，覆盖空 ID、错误目标、越界上下文、无锚点会话和无效素材 | 新增 4 个请求，事件数不变，键集合与注册表完全一致。所有被拒请求的落盘次数为 0。缺省窗口每侧 3 句，设 0 时片外句为 0 |
| 2 · 并发 | 同一会话交错执行改字、包装、换尾和跳切，加入一次失败及一次删除重编号，再打开历史项目 | 至少 20 轮并发测试，丢失已提交的无关字段、覆盖错误条目、锁未释放均为 0。共享锚点所有引用同步，同文不同 ID 零误改 |
| 媒体 · 时钟 | 用含跨集台词、3 秒花字和 5 秒片尾的测试片。例取 210 秒正片、1.05 倍速 | 输出预计 205 秒，实测总时长误差 ≤0.1 秒，首尾音画差 ≤1 帧。源片相对 10.5–12.6 秒的字幕对应 10–12 秒，边界误差 ≤1 帧。3 秒后与片尾花字帧数均为 0 |
| 媒体 · 配乐与回执 | 固定音量测试音配合交替讲话与静音，测试短配乐、无原声、跨集和同路径换文件 | 讲话稳态配乐相对相邻静音段下降 ≥6 dB，释放后 1 秒内回到基准 ±2 dB，片尾附加配乐为 0。相同输入重复导出复用，改字幕、改包装、替换配乐三组各自旧版误复用为 0 |
| 审片 · HUD | 两入口逐一切换 4 个 HUD 状态，在 1080×1920 与等比缩小的 360×640 画面核对边界，另测横片黑边 | 参考线误差 ≤1 像素，开启时花字与字幕越界 0，关闭时参考线 0，导出可见 HUD 帧 0。连续切换 15 条后错片、旧音残留均为 0。相同预览缓存命中时新增解码次数为 0 |
| 交付 · 回归 | 无云端配置走完原片及混剪。试导一条、选导第 2 和 4 条、整批草稿重导及同名旧稿恢复 | 成功文件分别为 1 和 2，选导与全导同条参数一致。草稿时间线数等于实际条数，原片主轨缩放 1.0、独立音轨 0、片尾被模板覆盖帧 0。同名旧稿完整可恢复。草稿自检与剪映实机开稿分别记录 |

发布前另跟踪研究报告中的长中文文件名、版本脚本、打包资源、干净环境 E2E 和签名发布门禁。共享契约测试通过不能代替媒体验证或发布验收。
