import { validateWorkflowDefinition, type WorkflowDefinition } from "../contracts";
/** Domain manifest only. The generic kernel must not implement short-drama business rules. */
export const SHORT_DRAMA_BATCH_WORKFLOW: WorkflowDefinition = validateWorkflowDefinition({
 id: "short-drama.batch-edit", version: "0.3.0", title: "短剧批量剪辑产线", domain: "short-drama",
 description: "从分集素材生成经校验的 MUXI 标准化多时间线交付包和人工验收清单；当前不生成剪映原生草稿、不渲染、不导出、不操作剪映界面、不修改原素材。",
 stages: [
  { id: "inventory", title: "素材盘点与时间轴", description: "探测分集、时长、分辨率、帧率和音轨，建立绝对时间映射。", dependsOn: [], permission: "asset.read", risk: "read_only", outputs: [{ key: "offsets", mediaType: "application/json" }] },
  { id: "ocr", title: "本地场景与对白时间轴", description: "本地场景切分与 Whisper 对白转写，生成带素材身份和绝对时间码的字幕时间轴；当前使用 ASR，不宣称执行画面 OCR。", dependsOn: ["inventory"], permission: "media.process", risk: "media_write", requiresApproval: true, outputs: [{ key: "subtitle_timeline", mediaType: "text/plain" }, { key: "subtitles_absolute", mediaType: "text/tab-separated-values" }] },
  { id: "audio-index", title: "音频索引与停顿检测", description: "使用 FFmpeg silencedetect 扫描本地音轨，保存静音区间和检测参数；默认阈值 -35 dB，可通过阶段配置调整。", dependsOn: ["inventory"], permission: "media.process", risk: "media_write", requiresApproval: true, outputs: [{ key: "audio_index_manifest", mediaType: "application/json" }, { key: "pauses", mediaType: "application/json" }] },
  { id: "story-understanding", title: "剧情理解与钩子候选池", description: "调用已配置的 story_analysis Provider，按素材来源指纹和分析参数绑定工作流分析记录；相同工作流阶段重试复用已完成结果，候选需回链字幕证据。", dependsOn: ["ocr"], permission: "network.call", risk: "external", requiresApproval: true, outputs: [{ key: "story_map", mediaType: "application/json" }, { key: "hook_pool", mediaType: "application/json" }] },
  { id: "duration-solver", title: "时长预算和组合求解", description: "确定性程序按时长分档、素材总时长和唯一性约束求解。用户批准本阶段后，如未指定批次，会创建与当前素材指纹绑定的独立工作流批次（默认 3 条方案、30–60 秒、自动策略），不会覆盖已有方案。", dependsOn: ["inventory", "story-understanding"], permission: "artifact.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "edit_plan", mediaType: "text/tab-separated-values" }] },
  { id: "audio-snap", title: "音频落点吸附", description: "将句尾候选吸附到经校准的真实停顿；不得直接使用字幕 b_abs。", dependsOn: ["audio-index", "duration-solver"], permission: "media.process", risk: "media_write", requiresApproval: true, outputs: [{ key: "snapped_plan", mediaType: "text/tab-separated-values" }] },
  { id: "validate-iterate", title: "自动校验与迭代", description: "独立验证器输出 PASS/FAIL、违规条目和证据；失败后规则化迭代。", dependsOn: ["audio-snap", "ocr", "audio-index"], permission: "artifact.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "validation_report", mediaType: "application/json" }] },
  { id: "draft-build", title: "标准化多时间线交付包", description: "从已验证时间线计划生成 MUXI timeline-manifest，保留素材路径、候选来源、时间码和音频落点；不是剪映原生工程文件，不导出成片。", dependsOn: ["validate-iterate"], permission: "draft.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "draft_manifest", mediaType: "application/json" }] },
  { id: "human-review", title: "人工验收清单生成", description: "将待人工核对的素材来源、时间码、音频落点和编辑器导入清单写入项目产物；清单生成不代表人工验收已通过。", dependsOn: ["draft-build"], permission: "artifact.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "delivery_report", mediaType: "application/json" }] },
 ]
});
