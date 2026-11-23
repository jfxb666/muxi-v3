import { validateWorkflowDefinition, type WorkflowDefinition } from "../contracts";
/** Domain manifest only. The generic kernel must not implement short-drama business rules. */
export const SHORT_DRAMA_BATCH_WORKFLOW: WorkflowDefinition = validateWorkflowDefinition({
 id: "short-drama.batch-edit", version: "0.1.0", title: "短剧批量剪辑产线", domain: "short-drama",
 description: "从分集素材生成多时间线剪映草稿；不渲染、不导出、不操作剪映界面、不修改原素材。",
 stages: [
  { id: "inventory", title: "素材盘点与时间轴", description: "探测分集、时长、分辨率、帧率和音轨，建立绝对时间映射。", dependsOn: [], permission: "asset.read", risk: "read_only", outputs: [{ key: "offsets", mediaType: "application/json" }] },
  { id: "ocr", title: "OCR 字幕还原", description: "抽帧、字幕区域裁切、OCR、同文合并；字幕时间只用于定位台词。", dependsOn: ["inventory"], permission: "media.process", risk: "media_write", requiresApproval: true, outputs: [{ key: "subtitle_timeline", mediaType: "text/plain" }, { key: "subtitles_absolute", mediaType: "text/tab-separated-values" }] },
  { id: "audio-index", title: "音频索引与停顿检测", description: "构建可复用音频缓存和相对噪声底停顿索引；默认串行运行。", dependsOn: ["inventory"], permission: "media.process", risk: "media_write", requiresApproval: true, outputs: [{ key: "audio_cache_manifest", mediaType: "application/json" }, { key: "pauses", mediaType: "application/json" }] },
  { id: "story-understanding", title: "剧情理解与钩子候选池", description: "LLM 输出剧情节点和钩子候选结构化 JSON；候选需回链字幕证据。", dependsOn: ["ocr"], permission: "network.call", risk: "external", requiresApproval: true, outputs: [{ key: "story_map", mediaType: "application/json" }, { key: "hook_pool", mediaType: "application/json" }] },
  { id: "duration-solver", title: "时长预算和组合求解", description: "确定性程序按时长分档、素材总时长和唯一性约束求解。", dependsOn: ["inventory", "story-understanding"], permission: "artifact.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "edit_plan", mediaType: "text/tab-separated-values" }] },
  { id: "audio-snap", title: "音频落点吸附", description: "将句尾候选吸附到经校准的真实停顿；不得直接使用字幕 b_abs。", dependsOn: ["audio-index", "duration-solver"], permission: "media.process", risk: "media_write", requiresApproval: true, outputs: [{ key: "snapped_plan", mediaType: "text/tab-separated-values" }] },
  { id: "validate-iterate", title: "自动校验与迭代", description: "独立验证器输出 PASS/FAIL、违规条目和证据；失败后规则化迭代。", dependsOn: ["audio-snap", "ocr", "audio-index"], permission: "artifact.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "validation_report", mediaType: "application/json" }] },
  { id: "draft-build", title: "剪映草稿生成与结构检查", description: "从已验证计划构建多时间线草稿并只读自查；不导出成片。", dependsOn: ["validate-iterate"], permission: "draft.write", risk: "local_write", requiresApproval: true, outputs: [{ key: "draft_manifest", mediaType: "application/json" }] },
  { id: "human-review", title: "交付与人工验收", description: "输出时长/段数、分档统计、自查结论及剪映人工确认项。", dependsOn: ["draft-build"], permission: "project.read", risk: "read_only", outputs: [{ key: "delivery_report", mediaType: "application/json" }] },
 ]
});
