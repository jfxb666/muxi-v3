import { z } from "zod";
import { IPC_CHANNELS } from "./ipc-channels";

export { IPC_CHANNELS };

/**
 * 单一跨进程契约源（Main / Preload / Renderer 共用）。
 * 新增或修改 IPC 能力只改本文件与对应 handler，杜绝手抄多份类型定义。
 */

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

export interface MashupSourceCropDto {
  w: number;
  h: number;
  x: number;
  y: number;
  blackBarRatio: number;
}

export interface MashupSourceItemDto {
  id: string;
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  hasAudio: boolean;
  loudnessLufs: number | null;
  truePeakDb: number | null;
  isDuplicateOfId: string | null;
  activeCrop: MashupSourceCropDto | null;
  effectiveOrientation: "portrait" | "landscape";
  qualityScore: number;
  qualityTier: "high" | "medium" | "low";
  watermarkRiskNote?: string;
  hookEndSec: number;
  hookConfidence: number;
  hasDistinctHook: boolean;
  hookText: string;
  hookCategory?: string;
  hookReason?: string;
  ctaTrimStartSec: number;
  ctaDetected: boolean;
  ctaText: string;
  bodyStartSec: number;
  bodyEndSec: number;
  usableBodySec: number;
  isLongCompilation: boolean;
  relativeSpeedRatio?: number;
  sceneCutTimes?: number[];
  storyEntryGroup?: string;
  whisperLineCount?: number;
  ocrLineCount?: number;
  thumbDataUrl?: string | null;
}

export type MashupDurationMode = "strict_range" | "target_exact" | "staggered_ladder";
export type MashupAiQualityMode = "director_deep" | "vision_director" | "fast_rules";
export type MashupSplicePolicy = "smart_compatible" | "relay_extend_only" | "no_mid_splice";
export type MashupClipOrigin =
  | "ai_director"
  | "ai_vision_director"
  | "critic_repaired"
  | "local_fallback"
  | "user_edited";

export interface MashupMidSplicePointDto {
  sourceIdA: string;
  timeA: number;
  sourceIdB: string;
  timeB: number;
  matchedText: string;
  postSilenceSec: number;
  speedRatioDelta?: number;
  audioCorr?: number;
  nearSceneCut?: boolean;
  compatible?: boolean;
  incompatReason?: string;
}

export interface MashupDirectorQualityScoreDto {
  totalScore: number;
  level: "high" | "medium" | "low";
  hookIntegrity: number;
  narrativeCoherence: number;
  cliffhangerTension: number;
  avSmoothness: number;
  durationCompliance: number;
  notes: string[];
}

export interface MashupCandidateEndingDto {
  sourceId: string;
  endSec: number;
  text: string;
  score: number;
  reason: string;
  resultingTotalSec: number;
}

export interface MashupDirectorReportDto {
  logline: string;
  mainPlot: string;
  characterConflicts: string[];
  storyEntryGroups: Array<{ label: string; sourceIds: string[]; description: string }>;
  topHooks: Array<{
    sourceId: string;
    trimStartSec: number;
    trimEndSec: number;
    category: string;
    score: number;
    quote: string;
    reason: string;
    isFlashForward?: boolean;
  }>;
  topCliffhangers: Array<{
    sourceId: string;
    endSec: number;
    score: number;
    quote: string;
    reason: string;
  }>;
  strategySummary: string;
}

export interface MashupSegmentDto {
  role: "hook" | "body" | "body_splice" | "outro";
  sourceId: string;
  filePath: string;
  fileName: string;
  trimStartSec: number;
  trimEndSec: number;
  durationSec: number;
  crop?: MashupSourceCropDto | null;
  sourceWidth: number;
  sourceHeight: number;
  gainDb: number;
}

export type CoverPosterStyle = "raw" | "viral_yellow" | "alert_red" | "cinema_gold";
export type HookTitleStyle = "viral_yellow" | "alert_red" | "news_white" | "cinema_gold";

export interface MashupDedupRecipeDto {
  speedRatio: number;
  zoomRatio: number;
  eqBrightness: number;
  eqContrast: number;
  eqSaturation: number;
  filmGrainStrength: number;
  addTransitionWhoosh: boolean;
  horizontalFlip: false;
  seed: number;
  enableSmartFrameDrop?: boolean;
  enableFlashTransition?: boolean;
  enableHookTitleBanner?: boolean;
  hookTitleText?: string;
  hookTitleStyle?: HookTitleStyle;
}

export interface MashupOriginalityScoreDto {
  totalScore: number;
  level: "high" | "medium" | "low";
  breakdown: Array<{ label: string; score: number; maxScore: number; detail: string }>;
  warnings: string[];
}

export interface MashupClipDto {
  no: number;
  title: string;
  orientation: "portrait" | "landscape";
  targetWidth: number;
  targetHeight: number;
  segments: MashupSegmentDto[];
  hookSourceId: string;
  bodySourceIds: string[];
  outroId: string | null;
  outroFileName: string | null;
  totalDurationSec: number;
  hookDurationSec: number;
  midSpliceCount: number;
  dedupRecipe: MashupDedupRecipeDto;
  originality: MashupOriginalityScoreDto;
  directorQuality?: MashupDirectorQualityScoreDto;
  origin?: MashupClipOrigin;
  durationCompliant?: boolean;
  candidateEndings?: MashupCandidateEndingDto[];
  criticNote?: string;
  audioCheckOk: boolean;
  audioNote: string;
  userVolumeGainDb?: number;
  bgmFilePath?: string | null;
  bgmVolumeDb?: number;
  voiceoverFilePath?: string | null;
  voiceoverText?: string;
  voiceoverVolumeDb?: number;
  hookText: string;
  endText: string;
  openThumbDataUrl?: string | null;
  spliceThumbDataUrl?: string | null;
  endThumbDataUrl?: string | null;
  aiScore?: number;
  whyThisCombo?: string;
  rejectedComboNotes?: Array<{ label: string; whyWeaker: string }>;
  locked?: boolean;
}

export interface MashupValidationSummaryDto {
  passed: boolean;
  clipCount: number;
  uniqueCombos: number;
  uniqueEndings?: number;
  durationViolations?: number;
  duplicateSourcesSkipped: number;
  blackBarSourcesFixed: number;
  ctaStrippedCount: number;
  avgOriginalityScore: number;
  avgDirectorQualityScore?: number;
  audioPassCount: number;
  violations: string[];
  warnings: string[];
}

export type MashupOutroSelectionMode = "auto" | "force_portrait" | "force_landscape";

export interface MashupPlanSessionDto {
  sessionId: string;
  workflowKind: "mashup";
  createdAt: string;
  dramaTitle: string;
  sourcesDir: string;
  outrosDir: string | null;
  portraitOutrosDir?: string | null;
  landscapeOutrosDir?: string | null;
  enableOutro?: boolean;
  outroSelectionMode?: MashupOutroSelectionMode;
  draftName: string;
  depthMode: MashupDepthMode;
  orientationMode: MashupOrientationMode;
  durationMode?: MashupDurationMode;
  targetDurationSec?: number;
  durationToleranceSec?: number;
  softMaxOverrunSec?: number;
  aiQualityMode?: MashupAiQualityMode;
  splicePolicy?: MashupSplicePolicy;
  targetClipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  plannerUsed: "local_rules" | "cloud_ai";
  aiModelUsed?: string | null;
  aiSummary?: string | null;
  aiDegradedReason?: string | null;
  directorReport?: MashupDirectorReportDto | null;
  sources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  outros: OutroItemDto[];
  clips: MashupClipDto[];
  orientationGroups: Array<{ orientation: "portrait" | "landscape"; count: number }>;
  avoidedPublishedCount?: number;
  runLedgerSummary?: RunLedgerSummaryDto;
  validation: MashupValidationSummaryDto;
}

export interface MashupSourceInspectionDto {
  sourcesDir: string;
  dramaTitle: string;
  totalFiles: number;
  duplicateCount: number;
  portraitCount: number;
  landscapeCount: number;
  blackBarCount: number;
  totalDurationSec: number;
  maxSingleSourceSec?: number;
  estimatedMaxDurationSec?: number;
  sources: MashupSourceItemDto[];
  outrosDir: string | null;
  outros: OutroItemDto[];
}

export interface MashupBatchFolderItemDto {
  folderPath: string;
  folderName: string;
  guessedDramaTitle: string;
  videoCount: number;
  totalSizeMb: number;
}

export interface GenerateMashupPlanInputDto {
  sourcesDir: string;
  outrosDir?: string | null;
  portraitOutrosDir?: string | null;
  landscapeOutrosDir?: string | null;
  enableOutro?: boolean;
  outroSelectionMode?: MashupOutroSelectionMode;
  customDramaTitle?: string;
  draftName?: string;
  jobId?: string;
  clipCount?: number;
  minDurationSec?: number;
  maxDurationSec?: number;
  softMaxOverrunSec?: number;
  durationMode?: MashupDurationMode;
  targetDurationSec?: number;
  durationToleranceSec?: number;
  depthMode?: MashupDepthMode;
  orientationMode?: MashupOrientationMode;
  aiQualityMode?: MashupAiQualityMode;
  splicePolicy?: MashupSplicePolicy;
  useAiRanking?: boolean;
  skipWhisper?: boolean;
  enableTransitionWhoosh?: boolean;
  extraHookAssetIds?: string[];
}

export interface RerunMashupAiInputDto {
  sessionId: string;
  aiQualityMode?: MashupAiQualityMode;
  splicePolicy?: MashupSplicePolicy;
  minDurationSec?: number;
  maxDurationSec?: number;
  softMaxOverrunSec?: number;
  lockedClipNos?: number[];
}

export interface AssetBankEntryDto {
  id: string;
  kind: "outro" | "hook" | "bgm";
  label: string;
  filePath: string;
  orientation: "portrait" | "landscape";
  durationSec: number;
  trimStartSec?: number;
  trimEndSec?: number;
  dramaTitle?: string;
  tags: string[];
  createdAt: string;
}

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

export interface SynthesizeHookVoiceoverInputDto {
  sessionId: string;
  clipNo: number;
  text: string;
  rate?: number;
  voiceHint?: string;
}

export interface SynthesizeHookVoiceoverResultDto {
  filePath: string;
  durationSec: number;
  engine: "windows_sapi" | "cloud_tts";
  text: string;
  audioDataUrl: string;
  session: MashupPlanSessionDto;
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

export interface EpisodeItemDto {
  episodeNum: number;
  fileName: string;
  filePath: string;
  durationSec: number;
  absStartSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export interface OutroItemDto {
  id: string; // "t1" .. "tN"
  fileName: string;
  filePath: string;
  durationSec: number;
  width: number;
  height: number;
}

export interface InputInspectionDto {
  episodesDir: string;
  dramaTitle: string;
  episodes: EpisodeItemDto[];
  totalDurationSec: number;
  dominantWidth: number;
  dominantHeight: number;
  dominantFps: number;
  missingEpisodes: number[];
  resolutionWarnings: string[];
  outrosDir: string | null;
  outros: OutroItemDto[];
}

export interface OverlayPreviewDto {
  sourcePngPath: string;
  hardenedPngPath: string;
  previewOnFramePath: string | null;
  previewDataUrl: string;
  croppedBorders: { top: number; right: number; bottom: number; left: number };
  outer10pxMaxAlpha: number;
  wasOpaqueBlackBg: boolean;
  boundingBox: { minX: number; maxX: number; minY: number; maxY: number };
}

export interface SentenceAnchorDto {
  id: string;
  episodeNum: number;
  absStartSec: number;
  absEndSec: number;
  postSilenceSec: number;
  nextVoiceAbsSec: number | null;
  text: string;
  hookScore: number;
  cliffhangerScore: number;
}

export type CutRowOrigin =
  | "ai_selected"
  | "audio_gate_repaired"
  | "local_fallback"
  | "user_edited";

export interface RejectedCandidateEvidenceDto {
  anchorId: string;
  episodeNum: number;
  localSec: number;
  absSec: number;
  quote: string;
  zhTranslation?: string;
  score: number;
  whyWeaker: string;
  verified?: boolean;
}

export interface ClipRationaleDto {
  hookCategory: string;
  openZhTranslation?: string;
  endZhTranslation?: string;
  whyOpenWorks: string;
  whyBetterThanAlternatives: string;
  rejectedOpenCandidates: RejectedCandidateEvidenceDto[];
  whyEndCliffhanger: string;
  crossClipEcho?: string;
}

export interface DirectorPoolEntryDto {
  anchorId: string;
  episodeNum: number;
  localSec: number;
  absSec: number;
  quote: string;
  zhTranslation?: string;
  score: number;
  hookCategory?: string;
  reason: string;
}

export interface DramaDirectorReportDto {
  detectedTitle?: string | null;
  logline: string;
  mainPlot: string;
  characterConflicts: string[];
  climaxMap: string[];
  pacingRationale: string;
  topOpenPool: DirectorPoolEntryDto[];
  topEndPool: DirectorPoolEntryDto[];
}

export interface CutMutationDiffDto {
  ts?: string;
  round: string;
  clipNo: number;
  field: "startAbsSec" | "endAbsSec" | "endAnchor" | "startAnchor" | "fallback" | "title" | "delete" | "spawn";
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
}

export interface BackgroundJobDto {
  jobId: string;
  kind: "generate_plan" | "export_draft" | "export_mp4" | "mashup_plan" | "mashup_mp4";
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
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
}

export interface ExportDeliveryBundleInputDto {
  sessionId: string;
  targetDir: string;
  includeContactSheets?: boolean;
}

export interface ExportDeliveryBundleResultDto {
  bundleDir: string;
  files: string[];
  contactSheets: string[];
  zipPath: string;
  darkFrameWarnings: string[];
}

export interface CutRowDto {
  no: number;
  title: string;
  startAbsSec: number;
  endAbsSec: number;
  bodyDurationSec: number;
  outroId: string | null;
  outroFileName: string | null;
  outroDurationSec: number;
  totalDurationSec: number;
  startEpisodeNum: number;
  startLocalSec: number;
  endEpisodeNum: number;
  endLocalSec: number;
  openText: string;
  endText: string;
  openZh?: string;
  endZh?: string;
  startAnchorId: string | null;
  endAnchorId: string | null;
  postSpeechGapSec: number;
  startLeadSec: number;
  audioCheckOk: boolean;
  audioNote: string;
  audioGainDb?: number;
  origin?: CutRowOrigin;
  openScore?: number;
  endScore?: number;
  openReason?: string;
  endReason?: string;
  storyArc?: string;
  rationale?: ClipRationaleDto;
  openThumbDataUrl?: string | null;
  endThumbDataUrl?: string | null;
  locked?: boolean;
}

export interface PlanValidationSummaryDto {
  passed: boolean;
  clipCount: number;
  minTotalSec: number;
  maxTotalSec: number;
  uniqueOpenings: number;
  uniqueEndings: number;
  maxOpeningReuse: number;
  peakSecondCoverage: number;
  audioPassCount: number;
  violations: string[];
  warnings: string[];
}

export interface CutPlanSessionDto {
  sessionId: string;
  createdAt: string;
  dramaTitle: string;
  episodesDir: string;
  templatePngPath: string | null;
  outrosDir: string | null;
  draftName: string;
  clipCountTarget: number;
  minDurationSec: number;
  maxDurationSec: number;
  plannerUsed: "local_rules" | "cloud_ai";
  analysisModeUsed?: "vision_direct" | "text_ai" | "local_offline";
  execution?: AnalysisExecutionMeta;
  visionQualityUsed?: VisionQualityMode;
  pacingStrategyUsed?: PacingStrategy;
  cacheHits?: CacheHitSummaryDto;
  aiModelUsed?: string | null;
  aiSummary?: string | null;
  directorReport?: DramaDirectorReportDto | null;
  runLedgerSummary?: RunLedgerSummaryDto;
  subtitleSource: "win_ocr" | "whisper" | "audio_only" | "vision_direct";
  inspection: InputInspectionDto;
  overlay: OverlayPreviewDto | null;
  anchors: SentenceAnchorDto[];
  rows: CutRowDto[];
  avoidedPublishedCount?: number;
  validation: PlanValidationSummaryDto;
}

export interface GeneratePlanInputDto {
  episodesDir: string;
  templatePngPath?: string | null;
  outrosDir?: string | null;
  enableTemplate?: boolean;
  enableOutro?: boolean;
  draftName?: string;
  customDramaTitle?: string;
  jobId?: string;
  clipCount?: number;
  minDurationSec?: number;
  maxDurationSec?: number;
  useAiEnhancement?: boolean;
  analysisMode?: AnalysisMode;
  thinkingDepth?: ThinkingDepth;
  visionQuality?: VisionQualityMode;
  pacingStrategy?: PacingStrategy;
  skipOcr?: boolean;
}

export interface PreviewClipAudioInputDto {
  sessionId: string;
  clipNo: number;
  part: "open" | "end";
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

export interface PreviewClipFrameInputDto {
  sessionId: string;
  clipNo: number;
  part: "open" | "end";
}

export interface PreviewClipFrameResultDto {
  imageDataUrl: string;
  episodeNum: number;
  localSec: number;
  absSec: number;
  quote: string;
  label: string;
}

export interface ExportDiagnosticsResultDto {
  filePath: string;
  entryCount: number;
  message: string;
}

export interface ClipRowActionInputDto {
  sessionId: string;
  clipNo: number;
}

export interface NudgeClipInputDto {
  sessionId: string;
  clipNo: number;
  target: "start" | "end";
  direction: -1 | 1;
}

export interface UpdateClipRowInputDto {
  sessionId: string;
  clipNo: number;
  title?: string;
  startAbsSec?: number;
  endAbsSec?: number;
  startAnchorId?: string;
  endAnchorId?: string;
  openText?: string;
  endText?: string;
  outroId?: string | null;
  audioGainDb?: number;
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

export const generatePlanInputSchema = z.object({
  episodesDir: z.string().min(1),
  templatePngPath: z.string().nullable().optional(),
  outrosDir: z.string().nullable().optional(),
  enableTemplate: z.boolean().optional(),
  enableOutro: z.boolean().optional(),
  draftName: z.string().optional(),
  customDramaTitle: z.string().optional(),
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
  customDramaTitle: z.string().optional(),
  draftName: z.string().optional(),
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
});

export const updateMashupSourceBoundarySchema = z.object({
  sessionId: z.string().min(1),
  sourceId: z.string().min(1),
  hookEndSec: z.number().min(0).optional(),
  ctaTrimStartSec: z.number().min(1).optional(),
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
});

export const previewMashupAudioSchema = z.object({
  sessionId: z.string().min(1),
  clipNo: z.number().int().min(1),
  part: z.enum(["hook_splice", "mid_splice", "end"]),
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

export interface DuanjuBridge {
  getEnvironment(): Promise<EnvironmentStatusDto>;
  pickDirectory(title?: string, defaultPath?: string): Promise<string | null>;
  pickFile(title?: string, extensions?: string[]): Promise<string | null>;
  openPath(targetPath: string): Promise<{ ok: boolean; error?: string }>;
  createSampleDrama(targetDir?: string): Promise<{
    episodesDir: string;
    templatePngPath: string;
    outrosDir: string;
  }>;
  inspectInputs(input: { episodesDir: string; outrosDir?: string | null }): Promise<InputInspectionDto>;
  previewOverlay(input: { templatePngPath: string; sampleVideoPath?: string | null }): Promise<OverlayPreviewDto>;
  generatePlan(input: GeneratePlanInputDto): Promise<CutPlanSessionDto>;
  rerunSeriesAi(input: {
    sessionId: string;
    analysisMode?: "auto" | "vision_direct" | "text_ai";
    lockedRowNos?: number[];
  }): Promise<CutPlanSessionDto>;
  nudgeClipSentence(input: NudgeClipInputDto): Promise<CutPlanSessionDto>;
  updateClipRow(input: UpdateClipRowInputDto): Promise<CutPlanSessionDto>;
  spawnClipVariant(input: ClipRowActionInputDto): Promise<CutPlanSessionDto>;
  swapClipEnding(input: ClipRowActionInputDto): Promise<CutPlanSessionDto>;
  deleteClipRow(input: ClipRowActionInputDto): Promise<CutPlanSessionDto>;
  previewClipAudio(input: PreviewClipAudioInputDto): Promise<PreviewClipAudioResultDto>;
  previewClipFrame(input: PreviewClipFrameInputDto): Promise<PreviewClipFrameResultDto>;
  exportJianyingDraft(input: ExportJianyingDraftInputDto): Promise<ExportJianyingDraftResultDto>;
  exportMp4Clips(input: ExportMp4InputDto): Promise<ExportMp4ResultDto>;
  cancelActiveTask(): Promise<{ cancelled: boolean }>;
  getSettings(): Promise<AppSettingsDto>;
  saveSettings(input: SaveSettingsInputDto): Promise<AppSettingsDto>;
  testAiConnection(): Promise<{
    ok: boolean;
    latencyMs: number;
    message: string;
    visionSupported?: boolean | null;
    capability?: AiCapabilityKind;
  }>;
  fetchAiModels(input?: FetchAiModelsInputDto): Promise<FetchAiModelsResultDto>;
  exportDiagnostics(targetDir?: string): Promise<ExportDiagnosticsResultDto>;
  refreshJianyingStatus(): Promise<JianyingStatusDto>;
  closeJianying(): Promise<{ ok: boolean; running: boolean; message: string }>;
  launchJianying(): Promise<{ ok: boolean; message: string }>;
  listRecentSessions(): Promise<RecentSessionSummaryDto[]>;
  loadSession(sessionId: string): Promise<CutPlanSessionDto | null>;
  getRunLedger(sessionId: string): Promise<RunLedgerDto | null>;
  exportDeliveryBundle(input: ExportDeliveryBundleInputDto): Promise<ExportDeliveryBundleResultDto>;
  enqueuePlanJob(input: GeneratePlanInputDto): Promise<{ jobId: string; job: BackgroundJobDto }>;
  enqueueExportMp4Job(input: ExportMp4InputDto): Promise<{ jobId: string; job: BackgroundJobDto }>;
  listJobs(): Promise<BackgroundJobDto[]>;
  cancelJob(jobId: string): Promise<{ cancelled: boolean }>;
  dismissJob(jobId: string): Promise<{ dismissed: boolean }>;
  batchExportCompletedJobs(input: BatchExportCompletedInputDto): Promise<BatchExportCompletedResultDto>;
  onJobUpdate(callback: (jobs: BackgroundJobDto[]) => void): () => void;
  setWindowTheme(theme: AppThemeMode): Promise<void>;
  windowControl(action: "minimize" | "toggleMaximize" | "close"): Promise<{ maximized: boolean }>;
  onWindowState(callback: (state: { maximized: boolean }) => void): () => void;
  getPathForFile(file: File): string;
  onProgress(callback: (event: ProgressEventDto) => void): () => void;
  // v0.6 Magpie-style AI Provider Registry
  getAiProviderRegistry(): Promise<AiProviderRegistryDto>;
  saveAiProvider(input: UpsertAiProviderInputDto): Promise<AiProviderRegistryDto>;
  deleteAiProvider(providerId: string): Promise<AiProviderRegistryDto>;
  saveAiRouting(routing: AiModelRoutingDto): Promise<AiProviderRegistryDto>;
  testAiProviderModel(input: { providerId: string; modelId: string }): Promise<{
    ok: boolean;
    latencyMs: number;
    message: string;
    visionSupported?: boolean | null;
    capability?: AiCapabilityKind;
  }>;
  fetchProviderModels(input: {
    providerId?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: Record<string, string>;
  }): Promise<FetchAiModelsResultDto>;
  detectLocalMagpie(): Promise<MagpieDetectResultDto>;
  importLocalMagpie(input: { providerIds: string[]; configPath?: string }): Promise<ImportProvidersPayloadResultDto>;
  importProvidersPayload(payload: string): Promise<ImportProvidersPayloadResultDto>;
  exportProvidersJson(): Promise<{ json: string; providerCount: number; modelCount: number }>;
  // v0.6 Multi-Source Mashup Remixer
  inspectMashupSources(input: {
    sourcesDir: string;
    outrosDir?: string | null;
    portraitOutrosDir?: string | null;
    landscapeOutrosDir?: string | null;
    enableOutro?: boolean;
  }): Promise<MashupSourceInspectionDto>;
  scanMashupBatchRoot(rootDir: string): Promise<MashupBatchFolderItemDto[]>;
  generateMashupPlan(input: GenerateMashupPlanInputDto): Promise<MashupPlanSessionDto>;
  enqueueMashupPlanJob(input: GenerateMashupPlanInputDto): Promise<{ jobId: string; job: BackgroundJobDto }>;
  rerunMashupAi(input: RerunMashupAiInputDto): Promise<MashupPlanSessionDto>;
  updateMashupSourceBoundary(input: {
    sessionId: string;
    sourceId: string;
    hookEndSec?: number;
    ctaTrimStartSec?: number;
  }): Promise<MashupPlanSessionDto>;
  updateMashupClip(input: {
    sessionId: string;
    clipNo: number;
    title?: string;
    hookSourceId?: string;
    bodySourceId?: string;
    customEndSourceId?: string;
    customEndSec?: number;
    outroId?: string | null;
    depthMode?: MashupDepthMode;
    userVolumeGainDb?: number;
    hookTrimDeltaSec?: number;
    mineHookFromBody?: boolean;
    enableSmartFrameDrop?: boolean;
    enableFlashTransition?: boolean;
    enableHookTitleBanner?: boolean;
    hookTitleText?: string;
    hookTitleStyle?: HookTitleStyle;
    bgmFilePath?: string | null;
    bgmVolumeDb?: number;
    voiceoverFilePath?: string | null;
    voiceoverText?: string;
    voiceoverVolumeDb?: number;
    deleteClip?: boolean;
  }): Promise<MashupPlanSessionDto>;
  previewMashupAudio(input: {
    sessionId: string;
    clipNo: number;
    part: "hook_splice" | "mid_splice" | "end";
  }): Promise<PreviewClipAudioResultDto>;
  previewMashupVideo(input: {
    sessionId: string;
    clipNo: number;
    part: "hook_splice" | "mid_splice" | "end";
  }): Promise<PreviewClipVideoResultDto>;
  exportMashupJianyingDraft(input: ExportJianyingDraftInputDto): Promise<ExportJianyingDraftResultDto>;
  exportMashupMp4(input: ExportMp4InputDto): Promise<ExportMp4ResultDto>;
  enqueueMashupMp4Job(input: ExportMp4InputDto): Promise<{ jobId: string; job: BackgroundJobDto }>;
  loadMashupSession(sessionId: string): Promise<MashupPlanSessionDto | null>;
  listAssetBank(): Promise<AssetBankEntryDto[]>;
  saveAssetBankEntry(input: {
    id?: string;
    kind: "outro" | "hook" | "bgm";
    label: string;
    filePath: string;
    orientation?: "portrait" | "landscape";
    durationSec?: number;
    trimStartSec?: number;
    trimEndSec?: number;
    dramaTitle?: string;
    tags?: string[];
  }): Promise<AssetBankEntryDto[]>;
  deleteAssetBankEntry(id: string): Promise<AssetBankEntryDto[]>;
  // v1.0 Storage & Cache Health Center
  getStorageHealth(): Promise<StorageHealthDto>;
  clearAppCaches(scope: "previews" | "analysis" | "all"): Promise<ClearCacheResultDto>;
  // v1.0 Auto Environment Audit & One-Click Bootstrap
  auditRuntimeEnvironment(): Promise<EnvAuditReportDto>;
  installRuntimeEnvironment(input?: {
    components?: Array<"ffmpeg" | "whisper" | "win_ocr">;
  }): Promise<EnvInstallResultDto>;
  openOfficialJianyingDownload(): Promise<{ ok: boolean }>;
  onEnvInstallProgress(callback: (event: EnvInstallProgressDto) => void): () => void;
  // v1.1 Series Batch Queue, 5s Video Preview & Viral Publish Kit
  scanSeriesBatchRoot(rootDir: string): Promise<SeriesBatchFolderItemDto[]>;
  previewClipVideo(input: {
    sessionId: string;
    clipNo: number;
    part: "open" | "end";
  }): Promise<PreviewClipVideoResultDto>;
  exportPublishKit(input: ExportPublishKitInputDto): Promise<ExportPublishKitResultDto>;
  // v1.2 Encrypted Machine-Migration Backup & Dedup Fingerprint Stats
  exportEncryptedBackup(input: {
    passphrase: string;
    filePath: string;
  }): Promise<ExportEncryptedBackupResultDto>;
  importEncryptedBackup(input: {
    passphrase: string;
    filePath: string;
  }): Promise<ImportEncryptedBackupResultDto>;
  getFingerprintStats(dramaTitle: string): Promise<{ count: number }>;
  clearPublishedFingerprints(
    dramaTitle: string,
    workflowKind?: AppWorkflowKind,
  ): Promise<{ cleared: number }>;
  // v1.2 GitHub Releases Auto-Update Center
  checkForUpdates(): Promise<UpdateCheckResultDto>;
  downloadAndInstallUpdate(input: {
    downloadUrl: string;
    fileName: string;
    expectedSha256?: string | null;
  }): Promise<UpdateDownloadResultDto>;
  openReleasePage(url?: string): Promise<{ ok: boolean }>;
  onUpdateDownloadProgress(callback: (event: UpdateDownloadProgressDto) => void): () => void;
  // v2.0 Visual Waveform, Analytics Flywheel & TTS Hook Voiceover
  getClipWaveform(input: ClipWaveformInputDto): Promise<ClipWaveformResultDto>;
  importAnalyticsCsv(input: ImportAnalyticsCsvInputDto): Promise<ImportAnalyticsCsvResultDto>;
  listHookGenes(limit?: number): Promise<HookPerformanceGeneDto[]>;
  clearHookGenes(): Promise<{ cleared: number }>;
  synthesizeHookVoiceover(
    input: SynthesizeHookVoiceoverInputDto,
  ): Promise<SynthesizeHookVoiceoverResultDto>;
}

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
});
