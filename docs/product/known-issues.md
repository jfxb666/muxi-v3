# 已知问题与技术债 · Wave 1

适用于 [初采基线](baseline.md) 的工作区，含未提交差异。行号指 2026-12-28 初采文件，均从 1 开始。以下是静态审查发现，按风险建议排序，未在真实素材、剪映或生产机器上复现。**确定分支**表示条件满足时能从代码直接推导结果，**时序风险**或**待实测**表示仍需控制并发、机器或素材条件。未执行的测试单独列入基线，不当作失败。

| 建议优先级 | 判断依据 | 编号 |
| --- | --- | --- |
| P0 | 可能使用错误方案、丢失已保存编辑、违反成片硬规则或误交付，建议冻结前先处理 | 01–04 |
| P1 | 会漏看异常、重复操作或难以恢复，验收时需覆盖 | 05–12 |
| P2 | 文案、维护与性能债务，先定义边界和验证方式 | 13–17 |

## P0 · 先保护方案和交付结果

### 01 · 原片重新排片成功后仍停留在旧方案（确定分支）

- **证据**　`src/renderer/src/components/SeriesDirectorOverview.tsx:159–183,379–403` 通过 `onRerunAi` 触发，`src/main/ipc/register-series-ipc.ts:66–68` 直接返回 `rerunSeriesAiReview`。`src/main/duanju/cut-series.ts:966–1002` 调用 `generateCutPlanSession`，在同文件 901–903、936–938、956 创建、保存并返回新 `sessionId`。但 `src/renderer/src/hooks/useMuxiWorkflow.ts:561–576` 的 `handleRerunSeriesAi` 要求返回 ID 等于原活动 ID，第 84–86 行 `applySessionUpdate` 也只替换同 ID 的会话。
- **土豆姐影响**　锁住满意条目后点击“仅重排未锁定”，等待结束却看不到新方案，可能接着把旧方案交付。新记录可能已入库。
- **P哥影响**　新建会话和原地改行采用了同一个响应过滤条件。重排成功时连刷新最近项目和清理旧草稿结果也会被跳过。
- **复核与关闭条件**　在 A 锁第 1 条后重排得到 B。仍留在 A 时应打开 B、保留锁定内容并清除 A 的交付提示。等待期间若已切至 C，不能抢走 C 的焦点，B 应能从历史找到。覆盖本地与云端两种返回。

### 02 · 原片衍生、换尾可能覆盖同期编辑（时序风险）

- **证据**　`src/main/duanju/series-row-mutations.ts:460–466,547–580,631–639,707–733` 的 `spawnSessionClipVariant` 和 `swapSessionClipEnding` 先读取会话，等待抽帧后用原快照组装整表保存。`src/main/storage/app-store.ts:527–550` 的 `savePlanSession` 遇到同 ID 直接替换 `payload_json`。同文件夹的行修复路径已有重读保护，见 `src/main/duanju/series-row-mutations.ts:790–852` 的 `repairSeriesRowHealth`。界面 `src/renderer/src/components/SeriesClipHeader.tsx:21–28,46–56,146–156` 使用每张卡独立的 `mutating` 状态。
- **土豆姐影响**　等待第 1 条换尾时改第 2 条标题或删除其他条目，先保存的编辑可能消失，已删条目也可能重新出现。
- **P哥影响**　同一会话的不同异步写入缺少统一的版本校验。仅按会话 ID 防止串项目无法处理同项目内的覆盖。
- **复核与关闭条件**　延迟抽帧，同时修改另一行、删除并重新编号，分别交换响应顺序。重开后应保留全部无冲突改动。冲突要有明确提示与恢复入口，拒绝覆盖更新的会话。

### 03 · 原片整批规则未通过仍有导出路径（确定分支）

- **证据**　`src/main/duanju/planner-shared.ts:429–452,490–501` 的 `validateCutPlan` 按首尾文本判定开头复用超限与重复结尾。`src/main/duanju/clip-quality-oracle.ts:1799–1824,1912–1930` 中 `evaluateSeriesRowsHealthSync` 以锚点或时间判重，同落点只记 `repaired_warn`，`assertNoBlockedClipsForExport` 只拒绝 `blocked`。`src/main/duanju/cut-series.ts:1005–1016,1128–1138` 的草稿和 MP4 入口没有再校验整批 `validation`。界面 `src/renderer/src/components/Step3Deliver.tsx:94–95,352–353,592–605` 对应禁用条件也只看体检和选择状态。
- **土豆姐影响**　即使审片报告有重复悬念尾，按钮仍可能可用，错把黄灯理解为允许整批发布。
- **P哥影响**　整批规则与单条体检判定对象不同。混剪在 `src/main/duanju/mashup-series.ts:721–731,810–811,871–873` 会调用 `assertMashupValidationForExport` 重验全批，两个入口语义不一致。
- **复核与关闭条件**　用同尾不同锚点、同锚点不同标题、同开头三次的隔离样本，逐项检查草稿、单条试导、勾选、整批与任务坞。明确哪些全批冲突阻止试导，所有入口按同一条规则返回条号和改法，修复后复检放行。

### 04 · MP4 质检异常仍可能计为批量成功（确定分支）

- **证据**　`src/main/duanju/export-qc.ts:146–166,199–205` 的 `auditExportedMp4` 可因无视频轨或大面积黑屏返回 `fail`。`src/main/duanju/mp4-delivery.ts:88–107` 的 `deliverMp4` 对失败只跳过复用回执，仍可发布文件并返回。`src/main/duanju/mp4-exporter.ts:276–291` 与 `src/main/duanju/mashup-renderer.ts:591–625` 继续触发非复用文件的登记回调并返回质检汇总。`src/main/duanju/batch-session-exporter.ts:109–125,168–183,207–212` 的 `batchExportCompletedSessions` 对正常返回写 `ok: true`，不核对 `qcSummary.failed`。`src/renderer/src/App.tsx:366–375` 即使部分剧失败也使用成功提示色。
- **土豆姐影响**　单剧详情能看见红灯，批量总表却可能写“成功”。只看总表就交片会漏掉异常文件。另在 `src/main/duanju/export-qc.ts:211–227`，扫描超时只追加说明，若其他项正常仍可能显示通过。
- **P哥影响**　文件写出、质检通过、登记指纹和批量计数是四件事。现有成功计数代表调用完成，不能用来承诺成片可用。单剧已有可复用的呈现方式，见 `src/renderer/src/components/ExportQcSummaryList.tsx:99–114` 的 `Mp4DeliveryReport`。
- **复核与关闭条件**　给出同批 1 个通过、1 个告警、1 个失败的结果，核对文件、指纹、任务状态、任务坞、总表和单剧详情。异常文件必须可定位且不计入质检通过，允许保留排障文件时单列说明，失败项可单独重试。

## P1 · 减少漏检、误判和返工

### 05 · 原片精剪可能沿用旧音频结论（确定分支）

- **证据**　`src/main/duanju/series-row-mutations.ts:323–348,375–395` 的 `updateSessionClipRow` 复制原行。尾点未命中时只清空 `endAnchorId`，命中时按锚点的完整停顿 ≥0.25 秒设置 `audioCheckOk`。`src/main/duanju/clip-quality-oracle.ts:1706–1728` 的 `evaluateSeriesRowsHealthSync` 以该布尔值和留白 ≥0.34 秒判通过。修复路径 `src/main/duanju/series-row-mutations.ts:819–821` 另按实际可用留白 ≥0.35 秒判断。另见 `src/main/duanju/audio-gate-verifier.ts:102–117`，原片切点窗口采样不足时允许沿用预计算包络并返回 `ok: true`，不宜一律称为 PCM 实测。
- **土豆姐影响**　拖动尾点后原来的通过提示可能继续显示，需要逐条试听才能确认有没有切到说话声。
- **P哥影响**　锚点后的整段静音与导出实际保留的静音不同，精剪、修复、批量统计使用了不同依据。
- **复核与关闭条件**　将原已通过的尾点分别拖到句内、锚点外和短停顿处，旧证据应立即失效。对新尾点再测，未测不显示已通过。另测混剪的句间间隔和实际留白，见 `src/main/duanju/mashup-seam-gate.ts:569–608`。

### 06 · 改片后仍可看到上次交付结果（确定分支）

- **证据**　`src/renderer/src/hooks/session-delivery.ts:9–22` 的 `sessionDelivery` 按任务种类与会话 ID 取最新结果，不比较修改版本。`src/renderer/src/hooks/useMuxiWorkflow.ts:584–588,707–729` 的改行、换尾、删除及 `src/renderer/src/hooks/useMashupWorkflow.ts:464–478,513–525,574–587` 的改源、改片、配音会更新会话，不同步清空已显示的草稿结果。对照 `src/main/storage/app-store.ts:771–781`，重试导出会检查方案摘要。
- **土豆姐影响**　返回交付页后，旧草稿位置或旧 MP4 成功卡片可能被当作新版本。
- **P哥影响**　显示结果与实际导出回执的失效条件不同。这里讨论界面状态，不能据此判定磁盘文件已被错误复用。
- **复核与关闭条件**　导出后改尾点、改音量或配音，再回交付页，应显示“方案已修改，需重新导出”或明确标记旧结果。未修改时仍允许核验后复用。

### 07 · 审计包不同入口的路径和失败处理不同（确定分支）

- **证据**　`src/main/duanju/cut-series.ts:132–163,205–217,1016–1023,1067–1081,1185–1206` 使用 `resolveAuditTarget`，写包异常记日志，路径检查位于捕获范围外。`src/main/duanju/mashup-series.ts:823–857` 先写草稿再执行 `assertSafeMashupAuditOutputDir` 和写包。该文件 919–935 的 MP4 分支比较路径前缀，786–800 的 `exportMashupAuditBundle` 直接写目标目录。`src/main/ipc/register-series-ipc.ts:218–224` 按工作流分派独立导出。
- **土豆姐影响**　文件可能已经写好，却只收到失败提示。也可能看到成功却找不到所选审计包。
- **P哥影响**　目录准入、辅助文件失败与主交付完成没有统一返回结构。特别是盘符根目录已带分隔符，混剪第 925 行又追加分隔符，可能误拒绝子目录。
- **复核与关闭条件**　仅在隔离目录和模拟文件系统内验证手选目录、盘符根、目录链接、无权限、写包失败。主文件和附件分别报告，指出已写路径，可只补导失败附件。

### 08 · 批量范围默认包含任务坞全部已完成排片（确定分支）

- **证据**　`src/renderer/src/components/JobDock.tsx:54–65,287–321` 的 `completedPlanSessions` 仅按会话去重。`src/renderer/src/App.tsx:352–372` 的 `handleBatchExportCompleted` 直接提交全部结果。`src/main/duanju/job-manager.ts:151–163` 的 `listJobs` 返回内存中全部任务。`src/shared/ipc/schemas.ts:315–329` 的 `batchExportCompletedJobsSchema` 最多接收 50 个会话。
- **输入侧也会漏项**　`src/main/duanju/series-env-and-ai.ts:126–153` 的 `scanSeriesBatchRoot` 仅统计 MP4、MOV、MKV，少于两条就跳过。单剧 `src/main/duanju/timeline-probe.ts:10,51–70` 的 `inspectDramaInputs` 还接受 M4V 和单集。混剪 `src/main/duanju/mashup-analyzer.ts:66,138–156` 的 `scanMashupBatchRoot` 接受至少一个支持的视频。两处扫描都可能跳过无法读取的子目录。
- **土豆姐影响**　可能在扫描时漏掉单集或 M4V 剧目，交付时又带上上一批未移除的剧。一次积累 51 部不同方案时，点击一键交付才会发现超限。
- **P哥影响**　会话去重、剧名去重和批次选择含义不同。界面未表达 IPC 上限和实际送出范围。
- **复核与关闭条件**　构造单集、M4V、同名不同目录、同会话多任务、历史残留、50 和 51 个唯一会话。扫描后列出跳过原因，提交前能核对清单并取消单项。超限明确分组或提示，汇总不重不漏。

### 09 · 原片片尾文件缺失可能静默缩短交付（确定分支）

- **证据**　`src/main/duanju/mp4-exporter.ts:158–175` 的 `exportDirectMp4Clips` 忽略已不存在的片尾并扣减质检预期时长。`src/main/duanju/jianying-direct-writer.ts:128–130,395–402` 的写入逻辑也按文件是否存在计算 `expectOutroByTimeline`。
- **土豆姐影响**　开关已启用且审片选过片尾，移动文件后仍可能得到不带片尾的通过结果。
- **P哥影响**　按实际输出校验时长合理，但缺少与用户原始选择的差异提示。
- **复核与关闭条件**　为某条指定片尾后在隔离样本中使其不可用。草稿和 MP4 均在导出前列出条号与文件，能重新定位或明确选择无片尾继续。主动关闭片尾时不告警。

### 10 · 旧混剪音频记录在卡片、筛选和审计中口径不同（确定分支）

- **证据**　`src/renderer/src/components/MashupClipLogic.tsx:135–161` 将缺少 `audioCheckStatus` 的记录单列为历史未复检。`src/renderer/src/components/MashupStep2Review.tsx:182–188` 与 `src/renderer/src/components/MashupReviewToolbar.tsx:63–69` 的 `attention` 筛选未把状态缺失且 `audioCheckOk=true`、时长合规的条目纳入。`src/main/duanju/mashup-series.ts:232,252,752–768` 的日志勾选、残余计数、TSV 的 `audio_ok` 也存在两种判断。
- **土豆姐影响**　只审“需关注”会漏掉旧项目里尚未重新确认的尾点，交接表还可能显示 OK。
- **P哥影响**　旧布尔字段与显式状态混用，汇总、筛选、卡片和附件难以核对。
- **复核与关闭条件**　同一批放入通过、失败、未验证、历史缺失和矛盾记录，各处只有显式 `pass` 且布尔值为真计入通过，未复检可单独定位。

### 11 · 混剪“严格区间”摘要遗漏允许顺延的上限（确定分支）

- **证据**　`src/renderer/src/components/MashupStep1Inputs.tsx:209–210,776–778,885–892,1070–1077` 将 `strict_range` 标为严格区间，底部仅显示名义范围。`src/renderer/src/hooks/useMashupWorkflow.ts:104–111,301–306` 默认顺延 20 秒。`src/main/duanju/mashup-planner.ts:83–119,1220–1227` 的 `resolveEffectiveDurationBounds` 和校验允许上限加顺延，另有 0.5 秒比较容差。
- **土豆姐影响**　默认显示 2:00–4:00，4:15 的成片仍可合规。平台有硬时限时容易返工。
- **P哥影响**　预览摘要和实际校验各算一遍，精准模式还需考虑目标、容差和下限。
- **复核与关闭条件**　对三种时长模式分别检查顺延 0 和 20 秒，摘要同时列名义范围与允许的最晚时间，确认页、审片、导出使用同一计算结果。

### 12 · 混剪单剧启动提示与执行策略可能不符（确定分支）

- **证据**　`src/renderer/src/components/MashupStep1Inputs.tsx:941–957,1079–1087` 提供离线选项。`src/renderer/src/hooks/useMashupWorkflow.ts:285–316` 的 `handleGenerateMashupPlan` 即使提交 `fast_rules`，前台文案仍写“AI 导演正在精读”，且直接等待入队，缺少与 329–362 行批量路径相同的异常处理。`src/main/duanju/mashup-planner.ts:1420–1459` 仅在非 `fast_rules` 时调用编剧，并可记录降级。
- **土豆姐影响**　离线用户难以判断素材是否发往云端，提交失败时也可能找不到重试提示。该文案本身不能证明发生了外发。
- **P哥影响**　请求模式、实际执行结果和界面状态没有分开表达。
- **复核与关闭条件**　分别覆盖主动离线、无可用模型、云端失败和入队被拒绝。离线提示准确，降级列出原因，失败保留当前输入并允许重试。

## P2 · 保持规则可维护

| 编号与证据 | 土豆姐影响 | P哥影响 | 建议复核与关闭条件 |
| --- | --- | --- | --- |
| **13 · 旧草稿备份提示**。`src/main/duanju/jianying-direct-writer.ts:545–565` 和 `src/main/duanju/jianying-mashup-writer.ts:612–632` 在重建时对已存在的同名目录都备份。`src/renderer/src/components/Step3Deliver.tsx:420–426` 把 `backedUpEncryptedPath` 称为“旧加密草稿”，`src/renderer/src/components/MashupStep3Deliver.tsx:393–428` 的结果卡未列旧稿位置 | 普通旧稿也会被说成已加密，混剪找备份困难 | 字段名不能证明旧稿是否加密，双入口展示不一致 | 分别测明文旧稿、受保护旧稿和复用。实际备份时统一显示“已备份同名旧草稿”和目录，复用不虚报备份 |
| **14 · PCM 越界提示乱码**。`src/main/duanju/mashup-seam-gate.ts:816–820` 的 `auditMashupClipsOnRawPcm` 在 `audioNote` 中含乱码，`src/renderer/src/components/MashupClipLogic.tsx:156–161` 展示该值 | 用户看不懂未实测原因 | 正确的 `unverified` 状态被不可读说明削弱，日志难检索 | 用截短样本触发，卡片和日志应清晰提示“尾点超出可解码范围，请检查原片后复检”，保留帧号供诊断 |
| **15 · 引导尾识别的 200 ms 等待上限**。`src/main/duanju/mashup-analyzer.ts:810–853` 的 `stripMashupCtaTail` 以 `Promise.race` 等待 `readLocalWhisperTail`。超时后可以回退字幕判断，该分支未单独取消先前的转写 | 慢机和快机可能选出不同切点，需抽听最后一句 | 固定超时与本机推理耗时耦合，迟到工作可能继续占用资源，实际频率待测 | 同样本比较冷启动和热缓存，记录超时率、回退来源、残余进程、错切数量，再决定是否调整时限 |
| **16 · 模板缓存键重复实现**。`src/main/duanju/cut-series.ts:167–192` 的 `resolveExportOverlay` 和 `src/main/duanju/overlay-hardener.ts:170–194` 的 `hardenTemplateOverlay` 分别按路径、大小、修改时间及画布构造缓存位置 | 换模板后若两处规则漂移，可能多次等待加固或难以确认使用了哪张图 | 缓存键和目录规则有两个维护点，同大小同时间替换需专项验证 | 由共用函数生成键和目录，测试同路径替换、不同画布、临时缓存清理及已输出回执。当前未实测到复用错误 |
| **17 · 混剪重审后旧片尾路径可能残留**。`src/main/duanju/mashup-series.ts:670–684,695–711` 的 `rerunMashupAiReview` 在片尾数量变化时删除了返回对象的 `outroFilePath`，但用 `Object.assign` 更新原对象时没有删除该键。`src/main/duanju/mashup-clip-mutations.ts:506–518` 的 `withMashupSessionTransaction` 保存原对象 | 当前条目的片尾选择以实际片段为准，旧工程记录可能让排查困难，尚无证据证明会导错片尾 | 返回值和重新加载的 JSON 可能不同，旧字段不在正式 DTO 内 | 由一个片尾改为零个或多个后重审，比对返回对象、重开会话和审计记录，均不应保留失效的单片尾路径 |

## 建议验证顺序

用隔离的会话和可控的抽帧、质检返回先验证 01–04，再把 05–12 放入双入口端到端场景。13–17 可在对应模块下次修改时一起回归。实际旧稿、跨机器和授权素材的验收范围见 [基线缺口表](baseline.md#真实验收缺口)。修复后按提交、样本、复现步骤和观测结果更新状态，避免只凭单测总数关闭问题。
