import { z } from "zod";

/** IPC 入参运行时 Zod 契约校验 */

export const generatePlanInputSchema = z.object({
  episodesDir: z.string().min(1),
  templatePngPath: z.string().nullable().optional(),
  outrosDir: z.string().nullable().optional(),
  enableTemplate: z.boolean().optional(),
  enableOutro: z.boolean().optional(),
  draftName: z.string().max(120).optional(),
  customDramaTitle: z.string().max(120).optional(),
  jobId: z.string().optional(),
  clipCount: z.number().int().min(1).max(40).optional(),
  minDurationSec: z.number().min(15).max(1800).optional(),
  maxDurationSec: z.number().min(20).max(3600).optional(),
  useAiEnhancement: z.boolean().optional(),
  analysisMode: z.enum(["auto", "vision_direct", "text_ai", "local_offline"]).optional(),
  thinkingDepth: z.enum(["fast", "deep"]).optional(),
  visionQuality: z.enum(["fast", "director"]).optional(),
  pacingStrategy: z.enum(["balanced", "front_60_40", "front_70_30"]).optional(),
  skipOcr: z.boolean().optional(),
});

export const rerunSeriesAiSchema = z.object({
  sessionId: z.string().min(1),
  analysisMode: z.enum(["auto", "vision_direct", "text_ai"]).optional(),
  lockedRowNos: z.array(z.number().int().min(1)).max(40).optional(),
});

export const previewClipAudioSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  part: z.enum(["open", "end"]),
});

export const previewClipFrameSchema = previewClipAudioSchema;

export const clipRowActionSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
});

export const inspectInputsSchema = z.object({
  episodesDir: z.string().min(1),
  outrosDir: z.string().nullable().optional(),
});

export const previewOverlaySchema = z.object({
  templatePngPath: z.string().min(1),
  sampleVideoPath: z.string().nullable().optional(),
});

export const nudgeClipInputSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  target: z.enum(["start", "end"]),
  direction: z.union([z.literal(-1), z.literal(1)]),
});

export const updateClipRowSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  title: z.string().optional(),
  startAbsSec: z.number().min(0).optional(),
  endAbsSec: z.number().min(0.5).optional(),
  startAnchorId: z.string().optional(),
  endAnchorId: z.string().optional(),
  openText: z.string().optional(),
  endText: z.string().optional(),
  outroId: z.string().nullable().optional(),
  audioGainDb: z.number().min(-6).max(6).optional(),
});

export const exportDraftInputSchema = z.object({
  sessionId: z.string().min(1),
  draftName: z.string().optional(),
  draftsRoot: z.string().optional(),
  includeAuditBundle: z.boolean().optional(),
  auditOutputDir: z.string().optional(),
  includeSubtitleTrack: z.boolean().optional(),
});

export const exportMp4InputSchema = z.object({
  sessionId: z.string().min(1),
  outputDir: z.string().min(1),
  clipNumbers: z.array(z.number().int().min(1)).optional(),
  includeAuditBundle: z.boolean().optional(),
  fileNamingTemplate: z.string().optional(),
  jobId: z.string().optional(),
});

export const exportDeliveryBundleSchema = z.object({
  sessionId: z.string().min(1),
  targetDir: z.string().min(1),
  includeContactSheets: z.boolean().optional(),
});

export const jobIdSchema = z.object({
  jobId: z.string().min(1),
});

export const saveSettingsSchema = z.object({
  draftsRoot: z.string().optional(),
  defaultOutrosDir: z.string().optional(),
  portraitOutrosDir: z.string().optional(),
  landscapeOutrosDir: z.string().optional(),
  defaultClipCount: z.number().int().min(1).max(40).optional(),
  defaultMinDurationSec: z.number().min(15).max(1800).optional(),
  defaultMaxDurationSec: z.number().min(20).max(3600).optional(),
  enableTemplateByDefault: z.boolean().optional(),
  enableOutroByDefault: z.boolean().optional(),
  defaultAnalysisMode: z.enum(["auto", "vision_direct", "text_ai", "local_offline"]).optional(),
  defaultThinkingDepth: z.enum(["fast", "deep"]).optional(),
  defaultVisionQuality: z.enum(["fast", "director"]).optional(),
  defaultPacingStrategy: z.enum(["balanced", "front_60_40", "front_70_30"]).optional(),
  maxConcurrentAiJobs: z.number().int().min(1).max(4).optional(),
  maxConcurrentMediaJobs: z.number().int().min(1).max(4).optional(),
  enableHardwareAccel: z.boolean().optional(),
  exportAuditBundleByDefault: z.boolean().optional(),
  fileNamingTemplate: z.string().max(120).optional(),
  defaultStartPage: z.enum(["home", "last"]).optional(),
  mashupDefaultDepth: z.enum(["hook_swap", "deep_remix", "long_mine"]).optional(),
  mashupDefaultOrientation: z.enum(["auto_group", "force_portrait", "force_landscape"]).optional(),
  mashupNamingTemplate: z.string().max(120).optional(),
  httpProxyUrl: z.string().max(260).optional(),
  aiVendor: z.enum(["deepseek", "doubao", "qwen", "kimi", "gemini", "custom"]).optional(),
  aiBaseUrl: z.string().optional(),
  aiModel: z.string().optional(),
  aiVisionVerified: z.boolean().nullable().optional(),
  apiKey: z.string().optional(),
});

export const fetchAiModelsSchema = z.object({
  vendor: z.enum(["deepseek", "doubao", "qwen", "kimi", "gemini", "custom"]).optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
});

export const windowControlSchema = z.enum(["minimize", "toggleMaximize", "close"]);

export const pickDirectorySchema = z
  .object({
    title: z.string().optional(),
    defaultPath: z.string().optional(),
  })
  .optional();

export const pickFileSchema = z
  .object({
    title: z.string().optional(),
    extensions: z.array(z.string().min(1)).optional(),
  })
  .optional();

export const setWindowThemeSchema = z.enum(["light", "dark", "anime"]);

export const upsertAiProviderSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(80),
  kind: z.enum(["preset", "custom"]).optional(),
  apiFormat: z.enum(["openai_chat", "openai_responses"]).optional(),
  baseUrl: z.string().max(400),
  activeKeyId: z.string().nullable().optional(),
  keys: z
    .array(
      z.object({
        id: z.string().optional(),
        label: z.string().min(1).max(60),
        apiKey: z.string().optional(),
        enabled: z.boolean().optional(),
      }),
    )
    .optional(),
  models: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        alias: z.string().max(80).optional(),
        enabled: z.boolean(),
        supportsVision: z.union([z.boolean(), z.literal("auto")]),
        supportsReasoning: z.union([z.boolean(), z.literal("auto")]),
        reasoningEffort: z.enum(["low", "medium", "high"]).nullable().optional(),
        visionVerified: z.boolean().nullable().optional(),
      }),
    )
    .optional(),
  pickedFrom: z.array(z.string()).optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
  extraBodyJson: z.string().max(4000).optional(),
  enabled: z.boolean().optional(),
});

export const saveAiRoutingSchema = z.object({
  primaryText: z.string().nullable(),
  primaryVision: z.string().nullable(),
  fallbackChain: z.array(z.string()).max(12),
});

export const testProviderModelSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
});

export const fetchProviderModelsSchema = z.object({
  providerId: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
});

export const importLocalMagpieSchema = z.object({
  providerIds: z.array(z.string().min(1)).min(1),
  configPath: z.string().optional(),
});

export const importProvidersPayloadSchema = z.object({
  payload: z.string().min(1).max(200_000),
});

export const inspectMashupSourcesSchema = z.object({
  sourcesDir: z.string().min(1),
  outrosDir: z.string().nullable().optional(),
  portraitOutrosDir: z.string().nullable().optional(),
  landscapeOutrosDir: z.string().nullable().optional(),
  enableOutro: z.boolean().optional(),
});

export const generateMashupPlanSchema = z.object({
  sourcesDir: z.string().min(1),
  outrosDir: z.string().nullable().optional(),
  portraitOutrosDir: z.string().nullable().optional(),
  landscapeOutrosDir: z.string().nullable().optional(),
  enableOutro: z.boolean().optional(),
  outroSelectionMode: z.enum(["auto", "force_portrait", "force_landscape"]).optional(),
  customDramaTitle: z.string().max(120).optional(),
  draftName: z.string().max(120).optional(),
  jobId: z.string().optional(),
  clipCount: z.number().int().min(1).max(40).optional(),
  minDurationSec: z.number().min(15).max(1800).optional(),
  maxDurationSec: z.number().min(20).max(3600).optional(),
  softMaxOverrunSec: z.number().min(0).max(120).optional(),
  durationMode: z.enum(["strict_range", "target_exact", "staggered_ladder"]).optional(),
  targetDurationSec: z.number().min(30).max(3600).optional(),
  durationToleranceSec: z.number().min(5).max(180).optional(),
  depthMode: z.enum(["hook_swap", "deep_remix", "long_mine"]).optional(),
  orientationMode: z.enum(["auto_group", "force_portrait", "force_landscape"]).optional(),
  aiQualityMode: z.enum(["director_deep", "vision_director", "fast_rules"]).optional(),
  splicePolicy: z.enum(["smart_compatible", "relay_extend_only", "no_mid_splice"]).optional(),
  useAiRanking: z.boolean().optional(),
  skipWhisper: z.boolean().optional(),
  enableTransitionWhoosh: z.boolean().optional(),
  extraHookAssetIds: z.array(z.string()).optional(),
});

export const rerunMashupAiSchema = z.object({
  sessionId: z.string().min(1),
  aiQualityMode: z.enum(["director_deep", "vision_director", "fast_rules"]).optional(),
  splicePolicy: z.enum(["smart_compatible", "relay_extend_only", "no_mid_splice"]).optional(),
  minDurationSec: z.number().min(15).max(1800).optional(),
  maxDurationSec: z.number().min(20).max(3600).optional(),
  softMaxOverrunSec: z.number().min(0).max(120).optional(),
  lockedClipNos: z.array(z.number().int().min(1)).max(40).optional(),
  expectedRevision: z.number().int().min(0).optional(),
});

export const updateMashupSourceBoundarySchema = z.object({
  sessionId: z.string().min(1),
  sourceId: z.string().min(1),
  hookEndSec: z.number().min(0).optional(),
  ctaTrimStartSec: z.number().min(1).optional(),
  expectedRevision: z.number().int().min(0).optional(),
});

export const updateMashupClipSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  title: z.string().optional(),
  hookSourceId: z.string().optional(),
  bodySourceId: z.string().optional(),
  customEndSourceId: z.string().optional(),
  customEndSec: z.number().min(5).optional(),
  outroId: z.string().nullable().optional(),
  depthMode: z.enum(["hook_swap", "deep_remix", "long_mine"]).optional(),
  userVolumeGainDb: z.number().min(-6).max(6).optional(),
  hookTrimDeltaSec: z.number().min(-5).max(5).optional(),
  mineHookFromBody: z.boolean().optional(),
  enableSmartFrameDrop: z.boolean().optional(),
  enableFlashTransition: z.boolean().optional(),
  enableHookTitleBanner: z.boolean().optional(),
  hookTitleText: z.string().max(40).optional(),
  hookTitleStyle: z.enum(["viral_yellow", "alert_red", "news_white", "cinema_gold"]).optional(),
  bgmFilePath: z.string().nullable().optional(),
  bgmVolumeDb: z.number().min(-30).max(-4).optional(),
  voiceoverFilePath: z.string().nullable().optional(),
  voiceoverText: z.string().max(120).optional(),
  voiceoverVolumeDb: z.number().min(-12).max(6).optional(),
  deleteClip: z.boolean().optional(),
  locked: z.boolean().optional(),
  expectedRevision: z.number().int().min(0).optional(),
});

export const previewMashupAudioSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  part: z.enum(["hook_splice", "mid_splice", "end"]),
  /** 多段接力时指定第几棒换源接点（1..4，缺省 1；越界安全回退到第 1 个 body_splice） */
  hopIndex: z.number().int().min(1).max(4).optional(),
});

export const batchExportCompletedJobsSchema = z.object({
  items: z
    .array(
      z.object({
        sessionId: z.string().min(1),
        workflowKind: z.enum(["series", "mashup"]),
      }),
    )
    .min(1)
    .max(50),
  target: z.enum(["jianying", "mp4"]),
  outputDir: z.string().optional(),
  draftsRoot: z.string().optional(),
  includeAuditBundle: z.boolean().optional(),
});

export const saveAssetBankEntrySchema = z.object({
  id: z.string().optional(),
  kind: z.enum(["outro", "hook", "bgm"]),
  label: z.string().min(1).max(80),
  filePath: z.string().min(1),
  orientation: z.enum(["portrait", "landscape"]).optional(),
  durationSec: z.number().min(0.2).optional(),
  trimStartSec: z.number().min(0).optional(),
  trimEndSec: z.number().min(0).optional(),
  dramaTitle: z.string().optional(),
  tags: z.array(z.string()).optional(),
});


export const encryptedBackupSchema = z.object({
  passphrase: z.string().min(4, "迁移口令至少需要 4 位"),
  filePath: z.string().min(1),
});

export const downloadUpdateSchema = z.object({
  downloadUrl: z.string().url(),
  fileName: z.string().min(1).max(160),
  expectedSha256: z.string().regex(/^[0-9a-fA-F]{64}$/).nullable().optional(),
});

export const clearPublishedFingerprintsSchema = z.object({
  dramaTitle: z.string().min(1),
  workflowKind: z.enum(["series", "mashup"]).optional(),
});

export const clearAppCachesSchema = z.enum(["previews", "analysis", "all"]);

export const installEnvComponentsSchema = z
  .object({
    components: z.array(z.enum(["ffmpeg", "whisper", "win_ocr"])).optional(),
  })
  .optional();

export const previewSeriesVideoSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  part: z.enum(["open", "end"]),
});

export const exportPublishKitSchema = z.object({
  sessionId: z.string().min(1),
  workflowKind: z.enum(["series", "mashup"]),
  outputDir: z.string().optional(),
  coverStyle: z.enum(["raw", "viral_yellow", "alert_red", "cinema_gold"]).optional(),
});

export const clipWaveformSchema = z.object({
  sessionId: z.string().min(1),
  workflowKind: z.enum(["series", "mashup"]),
  clipNo: z.number().int().min(1),
  target: z.enum(["open", "end", "hook_end"]),
});

export const importAnalyticsCsvSchema = z.object({
  csvText: z.string().max(2_000_000).optional(),
  filePath: z.string().max(500).optional(),
});

export const synthesizeHookVoiceoverSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  text: z.string().min(2).max(80),
  rate: z.number().min(0.8).max(1.5).optional(),
  voiceHint: z.string().max(80).optional(),
  expectedRevision: z.number().int().min(0).optional(),
});

export const repairClipHealthSchema = z
  .object({
    sessionId: z.string().min(1),
    workflowKind: z.enum(["series", "mashup"]),
    clipNo: z.number().int().min(1).optional(),
    repairAll: z.boolean().optional(),
    expectedRevision: z.number().int().min(0).optional(),
  })
  .refine((d) => d.repairAll === true || (typeof d.clipNo === "number" && d.clipNo >= 1), {
    message: "必须指定 clipNo 或启用 repairAll",
  });

export const aiTelemetryQuerySchema = z
  .object({
    sinceDays: z.number().min(1).max(365).optional(),
    sessionId: z.string().min(1).optional(),
  })
  .optional();
