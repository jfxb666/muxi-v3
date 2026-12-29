/** 公共 IPC 契约：AI 模型中心、成片体检官、AI 遥测、运行环境、设置、任务队列与通用导出 DTO */

export const AI_VENDOR_PRESETS = [
  {
    id: "deepseek",
    label: "DeepSeek（深度求索）",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
  },
  {
    id: "doubao",
    label: "豆包（火山方舟）",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-1-5-pro-32k-250115",
  },
  {
    id: "qwen",
    label: "通义千问（阿里云百炼）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
  },
  {
    id: "kimi",
    label: "Kimi（月之暗面）",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-32k",
  },
  {
    id: "gemini",
    label: "Google Gemini（官方兼容接口）",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容接口",
    baseUrl: "",
    defaultModel: "",
  },
] as const;

export type AiVendorId = (typeof AI_VENDOR_PRESETS)[number]["id"];

export type AppStartPage = "home" | "last";

export type AppWorkflowKind = "series" | "mashup";

export type MashupDepthMode = "hook_swap" | "deep_remix" | "long_mine";

export type MashupOrientationMode = "auto_group" | "force_portrait" | "force_landscape";

export type AiProviderApiFormat = "openai_chat" | "openai_responses";

export interface AiProviderKeyEntryDto {
  id: string;
  label: string;
  hasKey: boolean;
  keyMasked: string;
  enabled: boolean;
}

export interface AiCustomModelEntryDto {
  id: string;
  alias?: string;
  enabled: boolean;
  supportsVision: boolean | "auto";
  supportsReasoning: boolean | "auto";
  reasoningEffort?: "low" | "medium" | "high" | null;
  visionVerified?: boolean | null;
}

export interface AiProviderConfigDto {
  id: string;
  name: string;
  kind: "preset" | "custom";
  apiFormat: AiProviderApiFormat;
  baseUrl: string;
  keys: AiProviderKeyEntryDto[];
  activeKeyId: string | null;
  models: AiCustomModelEntryDto[];
  pickedFrom?: string[];
  customHeaders?: Record<string, string>;
  extraBodyJson?: string;
  enabled: boolean;
}

export interface AiModelRoutingDto {
  primaryText: string | null; // "providerId::modelId"
  primaryVision: string | null; // "providerId::modelId"
  fallbackChain: string[]; // ["providerId::modelId", ...]
}

export interface AiProviderRegistryDto {
  providers: AiProviderConfigDto[];
  routing: AiModelRoutingDto;
  localMagpieDetected: boolean;
  localMagpiePath: string | null;
}

export interface UpsertAiProviderInputDto {
  id?: string;
  name: string;
  kind?: "preset" | "custom";
  apiFormat?: AiProviderApiFormat;
  baseUrl: string;
  activeKeyId?: string | null;
  keys?: Array<{
    id?: string;
    label: string;
    apiKey?: string; // empty = keep existing; "__CLEAR__" = clear
    enabled?: boolean;
  }>;
  models?: AiCustomModelEntryDto[];
  pickedFrom?: string[];
  customHeaders?: Record<string, string>;
  extraBodyJson?: string;
  enabled?: boolean;
}

export interface MagpieImportPreviewItemDto {
  id: string;
  name: string;
  baseUrl: string;
  hasKey: boolean;
  keyMasked: string;
  models: string[];
  visionModels: string[];
  alreadyExists: boolean;
}

export interface MagpieDetectResultDto {
  found: boolean;
  configPath: string | null;
  providers: MagpieImportPreviewItemDto[];
  message: string;
}

export interface ImportProvidersPayloadResultDto {
  ok: boolean;
  importedProviders: number;
  importedModels: number;
  warnings: string[];
  registry: AiProviderRegistryDto;
}


export type ClipHealthStatus = "pass" | "repaired_warn" | "blocked";
export type ClipHealthGateCode =
  | "splice_continuity"
  | "seam_repeat"
  | "tail_silence_black"
  | "loudness_jump"
  | "duration_bounds"
  | "audio_cut_clean"
  | "source_integrity";

export interface ClipHealthCheckItemDto {
  gate: ClipHealthGateCode;
  label: string;
  status: ClipHealthStatus;
  metric?: string;
  message: string;
  autoRepaired?: boolean;
  repairDetail?: string;
}

export interface ClipHealthReportDto {
  status: ClipHealthStatus;
  score: number;
  checks: ClipHealthCheckItemDto[];
  repairedCount: number;
  blockedReasons: string[];
  warnings: string[];
  checkedAt: string;
}

export interface BatchHealthSummaryDto {
  total: number;
  readyCount: number;
  repairedWarnCount: number;
  blockedCount: number;
  avgHealthScore: number;
  gatePassRates: Record<string, { passed: number; repaired: number; blocked: number }>;
  /** 旧会话中缺少 health 字段的条目数（未按新规则复检，绝不计入 readyCount/100 分） */
  uncheckedCount?: number;
}

export interface RepairClipHealthInputDto {
  sessionId: string;
  workflowKind: "series" | "mashup";
  clipNo?: number;
  repairAll?: boolean;
  expectedRevision?: number;
}

export type AiTelemetryTaskKind =
  | "screenwriter"
  | "critic"
  | "series_pass1"
  | "series_pass2"
  | "vision_storyboard"
  | "vision_verify"
  | "probe"
  | "other";

export type AiTelemetryErrorCategory =
  | "none"
  | "finish_length"
  | "json_parse"
  | "http_4xx"
  | "http_5xx"
  | "timeout"
  | "network"
  | "cancelled"
  | "other";

export interface AiRunTelemetryDto {
  calls: number;
  succeeded: number;
  failed: number;
  successRatePct: number;
  jsonRepairedCount: number;
  finishLengthCount: number;
  fallbackCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  degradedReasons: string[];
}

export interface AiTelemetryFailureItemDto {
  taskKind: AiTelemetryTaskKind;
  providerName: string;
  model: string;
  errorCategory: AiTelemetryErrorCategory;
  errorMessage: string;
  createdAt: string;
}

export interface AiTelemetrySummaryDto {
  totalCalls: number;
  succeededCalls: number;
  failedCalls: number;
  successRatePct: number;
  finishLengthCount: number;
  jsonParseFailCount: number;
  jsonRepairedCount: number;
  fallbackCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  byTaskKind: Array<{
    taskKind: AiTelemetryTaskKind;
    calls: number;
    succeeded: number;
    successRatePct: number;
    totalTokens: number;
  }>;
  byModel: Array<{
    model: string;
    providerName: string;
    calls: number;
    succeeded: number;
    successRatePct: number;
    avgLatencyMs: number;
    totalTokens: number;
  }>;
  recentFailures: AiTelemetryFailureItemDto[];
}


export type CoverPosterStyle = "raw" | "viral_yellow" | "alert_red" | "cinema_gold";
export const HOOK_TITLE_STYLES = ["viral_yellow", "alert_red", "news_white", "cinema_gold"] as const;
export type HookTitleStyle = (typeof HOOK_TITLE_STYLES)[number];

export type AiCapabilityKind = "video_native" | "vision_frames" | "text_reasoning" | "text_chat";

export type AppThemeMode = "light" | "dark" | "anime";

export type AnalysisMode = "auto" | "vision_direct" | "text_ai" | "local_offline";

export type ThinkingDepth = "fast" | "deep";

export type VisionQualityMode = "fast" | "director";

export type PacingStrategy = "balanced" | "front_60_40" | "front_70_30";

export type AnalysisExecutionMeta =
  | { mode: "local_offline" }
  | { mode: "text_ai"; model: string; thinkingDepth: ThinkingDepth }
  | { mode: "vision_direct"; model: string; visionQuality: VisionQualityMode };

export interface CacheHitSummaryDto {
  audio: boolean;
  subtitles: boolean;
  directorBatches: number;
}

export interface AiModelInfoDto {
  id: string;
  capability: AiCapabilityKind;
  capabilityLabel: string;
  supportsVideo: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  recommendedReason?: string;
}

export interface FetchAiModelsInputDto {
  vendor?: AiVendorId;
  baseUrl?: string;
  apiKey?: string;
}

export interface AiVendorProfileDto {
  vendor: AiVendorId;
  label: string;
  baseUrl: string;
  model: string;
  capability: AiCapabilityKind;
  visionVerified: boolean | null;
  hasApiKey: boolean;
  apiKeyMasked: string;
}

export interface FetchAiModelsResultDto {
  ok: boolean;
  models: AiModelInfoDto[];
  recommendedModelId: string | null;
  message: string;
}

export interface JianyingStatusDto {
  running: boolean;
  executablePath: string | null;
}

export interface EnvironmentStatusDto {
  appVersion: string;
  ffmpegAvailable: boolean;
  ffmpegPath: string;
  ffprobeAvailable: boolean;
  ffprobePath: string;
  ocrAvailable: boolean;
  whisperAvailable: boolean;
  detectedDraftsRoot: string;
  jianyingRunning: boolean;
  jianyingExePath: string | null;
  aiConfigured: boolean;
  aiVendorLabel: string;
  aiModel: string;
  aiCapability: AiCapabilityKind;
  aiVisionVerified: boolean | null;
  activeProviderId?: string;
  activeProviderName?: string;
  totalConfiguredProviders?: number;
  totalEnabledModels?: number;
  localMagpieDetected?: boolean;
  hardwareEncoder?: string;
  hardwareEncoderLabel?: string;
}

export interface RuntimePerformanceDto {
  cpuThreads: number;
  cpuModel: string;
  systemCpuPercent: number | null;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  mainProcessRssBytes: number;
  gpuEncoderLabel: string | null;
  recommendedMediaJobs: number;
  activeJobs: number;
}

export interface StorageHealthDto {
  dataDir: string;
  dbSizeBytes: number;
  previewsSizeBytes: number;
  cacheSizeBytes: number;
  logsSizeBytes: number;
  totalSizeBytes: number;
  sessionCount: number;
  jobHistoryCount: number;
}

export interface ClearCacheResultDto {
  scope: "previews" | "analysis" | "all";
  freedBytes: number;
  removedFiles: number;
  health: StorageHealthDto;
}

export type EnvComponentId = "ffmpeg" | "whisper" | "win_ocr" | "gpu_encoder" | "jianying";

export interface EnvComponentStatusDto {
  id: EnvComponentId;
  name: string;
  status: "ready" | "missing" | "manual_required" | "optional_info";
  autoInstallable: boolean;
  detail: string;
  path?: string;
  actionUrl?: string;
}

export interface EnvAuditReportDto {
  checkedAt: string;
  platform: string;
  runtimeDir: string;
  allAutoReady: boolean;
  missingAutoCount: number;
  components: EnvComponentStatusDto[];
}

export interface EnvInstallProgressDto {
  componentId: EnvComponentId | "all";
  stage: "checking" | "downloading" | "extracting" | "verifying" | "done" | "error";
  percent: number;
  message: string;
}

export interface EnvInstallResultDto {
  ok: boolean;
  installed: EnvComponentId[];
  failed: Array<{ id: EnvComponentId; error: string }>;
  report: EnvAuditReportDto;
}

export interface SeriesBatchFolderItemDto {
  folderPath: string;
  dramaTitle: string;
  episodeCount: number;
  detectedTemplatePng: string | null;
}

export interface PublishKitClipItemDto {
  clipNo: number;
  trackingCode?: string;
  title: string;
  durationSec: number;
  viralTitles: [string, string, string];
  hashtags: string[];
  coverPath: string | null;
}

export interface ExportPublishKitInputDto {
  sessionId: string;
  workflowKind: AppWorkflowKind;
  outputDir?: string;
  coverStyle?: CoverPosterStyle;
}

export interface ExportPublishKitResultDto {
  outputDir: string;
  csvPath: string;
  markdownPath: string;
  coversDir: string;
  coverCount: number;
  items: PublishKitClipItemDto[];
}

export interface ExportEncryptedBackupResultDto {
  filePath: string;
  providerCount: number;
  assetCount: number;
  kvCount: number;
  sizeBytes: number;
}

export interface ImportEncryptedBackupResultDto {
  providerCount: number;
  assetCount: number;
  kvCount: number;
  settingsRestored: boolean;
}

export interface PublishedFingerprintRecordDto {
  id: string;
  dramaKey: string;
  workflowKind: AppWorkflowKind;
  hookSig: string;
  endSig: string;
  createdAt: string;
}

export interface ClipWaveformInputDto {
  sessionId: string;
  workflowKind: AppWorkflowKind;
  clipNo: number;
  target: "open" | "end" | "hook_end";
}
export interface ClipWaveformResultDto {
  windowStartSec: number;
  windowEndSec: number;
  currentCutSec: number;
  sampleStepSec: number;
  speechThresholdNorm: number;
  peaks: number[];
  minAllowedSec: number;
  maxAllowedSec: number;
}

export interface HookPerformanceGeneDto {
  id: string;
  dramaTitle: string;
  clipTitle: string;
  hookText: string;
  hookCategory: string;
  threeSecRetentionPct: number;
  completionRatePct: number;
  ctrPct: number;
  viewsOrSpend: number;
  score: number;
  importedAt: string;
}

export interface ImportAnalyticsCsvInputDto {
  csvText?: string;
  filePath?: string;
}

export interface ImportAnalyticsCsvResultDto {
  importedCount: number;
  matchedHooksCount: number;
  totalGenes: number;
  topGenes: HookPerformanceGeneDto[];
}


export interface UpdateInstallerAssetDto {
  name: string;
  downloadUrl: string;
  sizeBytes: number;
  expectedSha256?: string | null;
}

export interface UpdateCheckResultDto {
  status: "update_available" | "up_to_date" | "no_release_yet" | "error";
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  updateTier: "major" | "minor" | "patch";
  releaseName: string;
  publishedAt: string | null;
  releaseNotes: string;
  releasePageUrl: string;
  installerAsset: UpdateInstallerAssetDto | null;
  checkedAt: string;
  errorMessage?: string;
}

export interface UpdateDownloadProgressDto {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}

export interface UpdateDownloadResultDto {
  ok: boolean;
  filePath: string;
  launched: boolean;
  message: string;
  sha256?: string;
}


export interface OutroItemDto {
  id: string; // "t1" .. "tN"
  fileName: string;
  filePath: string;
  durationSec: number;
  width: number;
  height: number;
}


export interface CutMutationDiffDto {
  ts?: string;
  round: string;
  clipNo: number;
  field:
    | "startAbsSec"
    | "endAbsSec"
    | "endAnchor"
    | "startAnchor"
    | "fallback"
    | "title"
    | "delete"
    | "spawn"
    | "midSplice"
    | "segmentGainDb";
  beforeValue: string;
  afterValue: string;
  reason: string;
}

export type RunLedgerStageKey =
  | "probe"
  | "overlay"
  | "ocr"
  | "whisper"
  | "audio"
  | "ai_pass1_chunks"
  | "ai_pass2_rank"
  | "dp_pair"
  | "audio_gate_04"
  | "thumbs"
  | "export";

export interface RunStageRecordDto {
  stage: RunLedgerStageKey;
  status: "done" | "skipped_cache" | "fallback" | "failed";
  elapsedMs: number;
  summary: string;
  metrics?: Record<string, string | number | boolean>;
}

export interface RunLedgerCoverageAuditDto {
  totalEpisodes: number;
  aiReadEpisodes: number;
  totalAnchors: number;
  cjkNoiseFilteredCount: number;
  fallbackRowNumbers: number[];
  audioGateRounds: number;
  audioGateViolationsLeft: number;
  subtitleLanguage?: string;
  subtitleEngine?: string;
}

export interface RunLedgerDto {
  sessionId: string;
  jobId: string;
  dramaTitle: string;
  startedAt: string;
  finishedAt: string | null;
  totalElapsedMs: number;
  stages: RunStageRecordDto[];
  coverageAudit: RunLedgerCoverageAuditDto;
  diffs: CutMutationDiffDto[];
  warnings: string[];
  aiTelemetry?: AiRunTelemetryDto;
  markdownReport: string;
}

export interface RunLedgerSummaryDto {
  totalElapsedMs: number;
  aiReadEpisodes: number;
  totalEpisodes: number;
  diffCount: number;
  fallbackRows: number[];
  audioGateRounds: number;
  audioGateViolationsLeft: number;
  aiTelemetry?: AiRunTelemetryDto;
}

export interface BackgroundJobDto {
  jobId: string;
  kind: "generate_plan" | "export_draft" | "export_mp4" | "mashup_plan" | "mashup_mp4";
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  canRetry?: boolean;
  dramaTitle: string;
  episodesDir: string;
  stage: ProgressEventDto["stage"];
  percent: number;
  message: string;
  detail?: string;
  sessionId?: string;
  error?: string;
  createdAt: string;
  elapsedMs: number;
  queuePosition?: number;
  mp4Result?: ExportMp4ResultDto;
}


export interface PreviewClipAudioResultDto {
  audioDataUrl: string;
  durationSec: number;
  label: string;
}

export interface PreviewClipVideoResultDto {
  videoDataUrl: string;
  durationSec: number;
  label: string;
  width: number;
  height: number;
}

export interface BatchExportCompletedInputDto {
  items: Array<{ sessionId: string; workflowKind: "series" | "mashup" }>;
  target: "jianying" | "mp4";
  outputDir?: string;
  draftsRoot?: string;
  includeAuditBundle?: boolean;
}

export interface BatchExportCompletedResultDto {
  totalCount: number;
  successCount: number;
  failedCount: number;
  summaryReportPath: string;
  outputRoot: string;
  results: Array<{
    sessionId: string;
    dramaTitle: string;
    ok: boolean;
    targetPath?: string;
    clipCount?: number;
    error?: string;
  }>;
}


export interface ExportDiagnosticsResultDto {
  filePath: string;
  entryCount: number;
  message: string;
}


export interface DraftVerifySummaryDto {
  ok: boolean;
  timelineCountOk: boolean;
  idsConsistent: boolean;
  rootEqualsMain: boolean;
  allPlaintext: boolean;
  videoCleanNoGaps: boolean;
  audioTracksZero: boolean;
  scaleRuleOnePointZero: boolean;
  overlayCoversBodyOnly: boolean;
  overlayEdgeAlphaZero: boolean;
  details: string[];
}

export interface ExportJianyingDraftInputDto {
  sessionId: string;
  draftName?: string;
  draftsRoot?: string;
  includeAuditBundle?: boolean;
  auditOutputDir?: string;
  includeSubtitleTrack?: boolean;
}

export interface ExportJianyingDraftResultDto {
  /** 已复用内容与本次导出一致、且磁盘文件仍与上次自检一致的草稿。 */
  reused?: boolean;
  draftName: string;
  draftPath: string;
  draftsRoot: string;
  backedUpEncryptedPath: string | null;
  timelineCount: number;
  totalMinutes: number;
  jianyingRunning: boolean;
  verify: DraftVerifySummaryDto;
  auditBundleDir?: string | null;
  auditFiles?: string[];
}

export interface ExportMp4InputDto {
  sessionId: string;
  outputDir: string;
  clipNumbers?: number[];
  includeAuditBundle?: boolean;
  fileNamingTemplate?: string;
  jobId?: string;
}

export interface ExportedFileQcDto {
  status: "pass" | "warn" | "fail";
  actualDurationSec: number;
  expectedDurationSec: number;
  durationDeltaSec: number;
  fileSizeBytes: number;
  hasVideo: boolean;
  hasAudio: boolean;
  blackFrameCount: number;
  blackDurationSec: number;
  longSilenceCount: number;
  issues: string[];
  checkedAt: string;
}

export interface ExportMp4ResultDto {
  outputDir: string;
  exportedFiles: Array<{
    clipNo: number;
    filePath: string;
    durationSec: number;
    reused?: boolean;
    qc?: ExportedFileQcDto;
  }>;
  qcSummary?: {
    total: number;
    passed: number;
    warned: number;
    failed: number;
  };
  auditBundleDir?: string | null;
  auditFiles?: string[];
}

export interface AppSettingsDto {
  draftsRoot: string;
  defaultOutrosDir: string;
  portraitOutrosDir?: string;
  landscapeOutrosDir?: string;
  defaultClipCount: number;
  defaultMinDurationSec: number;
  defaultMaxDurationSec: number;
  enableTemplateByDefault: boolean;
  enableOutroByDefault: boolean;
  defaultAnalysisMode: AnalysisMode;
  defaultThinkingDepth: ThinkingDepth;
  defaultVisionQuality: VisionQualityMode;
  defaultPacingStrategy: PacingStrategy;
  maxConcurrentAiJobs: number;
  maxConcurrentMediaJobs: number;
  enableHardwareAccel?: boolean;
  exportAuditBundleByDefault: boolean;
  fileNamingTemplate: string;
  defaultStartPage?: AppStartPage;
  mashupDefaultDepth?: MashupDepthMode;
  mashupDefaultOrientation?: MashupOrientationMode;
  mashupNamingTemplate?: string;
  httpProxyUrl?: string;
  aiVendor: AiVendorId;
  aiBaseUrl: string;
  aiModel: string;
  aiModelCapability: AiCapabilityKind;
  aiVisionVerified: boolean | null;
  hasApiKey: boolean;
  apiKeyMasked: string;
  vendorProfiles: AiVendorProfileDto[];
}

export interface SaveSettingsInputDto {
  draftsRoot?: string;
  defaultOutrosDir?: string;
  portraitOutrosDir?: string;
  landscapeOutrosDir?: string;
  defaultClipCount?: number;
  defaultMinDurationSec?: number;
  defaultMaxDurationSec?: number;
  enableTemplateByDefault?: boolean;
  enableOutroByDefault?: boolean;
  defaultAnalysisMode?: AnalysisMode;
  defaultThinkingDepth?: ThinkingDepth;
  defaultVisionQuality?: VisionQualityMode;
  defaultPacingStrategy?: PacingStrategy;
  maxConcurrentAiJobs?: number;
  maxConcurrentMediaJobs?: number;
  enableHardwareAccel?: boolean;
  exportAuditBundleByDefault?: boolean;
  fileNamingTemplate?: string;
  defaultStartPage?: AppStartPage;
  mashupDefaultDepth?: MashupDepthMode;
  mashupDefaultOrientation?: MashupOrientationMode;
  mashupNamingTemplate?: string;
  httpProxyUrl?: string;
  aiVendor?: AiVendorId;
  aiBaseUrl?: string;
  aiModel?: string;
  aiVisionVerified?: boolean | null;
  apiKey?: string; // empty string = keep existing; "__CLEAR__" = delete
}

export interface RecentSessionSummaryDto {
  sessionId: string;
  workflowKind?: AppWorkflowKind;
  dramaTitle: string;
  episodesDir: string;
  clipCount: number;
  plannerUsed: "local_rules" | "cloud_ai";
  updatedAt: string;
}

export interface ProgressEventDto {
  jobId?: string;
  stage: "probe" | "ocr" | "audio" | "overlay" | "plan" | "draft" | "mp4";
  percent: number;
  message: string;
  detail?: string;
}
