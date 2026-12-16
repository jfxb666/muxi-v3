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
  startAnchorId: string | null;
  endAnchorId: string | null;
  postSpeechGapSec: number;
  startLeadSec: number;
  audioCheckOk: boolean;
  audioNote: string;
  openScore?: number;
  endScore?: number;
  openReason?: string;
  endReason?: string;
  storyArc?: string;
  openThumbDataUrl?: string | null;
  endThumbDataUrl?: string | null;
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
  subtitleSource: "win_ocr" | "whisper" | "audio_only" | "vision_direct";
  inspection: InputInspectionDto;
  overlay: OverlayPreviewDto | null;
  anchors: SentenceAnchorDto[];
  rows: CutRowDto[];
  validation: PlanValidationSummaryDto;
}

export interface GeneratePlanInputDto {
  episodesDir: string;
  templatePngPath?: string | null;
  outrosDir?: string | null;
  enableTemplate?: boolean;
  enableOutro?: boolean;
  draftName?: string;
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
  openText?: string;
  endText?: string;
  outroId?: string | null;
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
}

export interface ExportMp4InputDto {
  sessionId: string;
  outputDir: string;
  clipNumbers?: number[];
}

export interface ExportMp4ResultDto {
  outputDir: string;
  exportedFiles: Array<{
    clipNo: number;
    filePath: string;
    durationSec: number;
  }>;
}

export interface AppSettingsDto {
  draftsRoot: string;
  defaultOutrosDir: string;
  defaultClipCount: number;
  defaultMinDurationSec: number;
  defaultMaxDurationSec: number;
  enableTemplateByDefault: boolean;
  enableOutroByDefault: boolean;
  defaultAnalysisMode: AnalysisMode;
  defaultThinkingDepth: ThinkingDepth;
  defaultVisionQuality: VisionQualityMode;
  defaultPacingStrategy: PacingStrategy;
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
  defaultClipCount?: number;
  defaultMinDurationSec?: number;
  defaultMaxDurationSec?: number;
  enableTemplateByDefault?: boolean;
  enableOutroByDefault?: boolean;
  defaultAnalysisMode?: AnalysisMode;
  defaultThinkingDepth?: ThinkingDepth;
  defaultVisionQuality?: VisionQualityMode;
  defaultPacingStrategy?: PacingStrategy;
  aiVendor?: AiVendorId;
  aiBaseUrl?: string;
  aiModel?: string;
  aiVisionVerified?: boolean | null;
  apiKey?: string; // empty string = keep existing; "__CLEAR__" = delete
}

export interface RecentSessionSummaryDto {
  sessionId: string;
  dramaTitle: string;
  episodesDir: string;
  clipCount: number;
  plannerUsed: "local_rules" | "cloud_ai";
  updatedAt: string;
}

export interface ProgressEventDto {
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
  openText: z.string().optional(),
  endText: z.string().optional(),
  outroId: z.string().nullable().optional(),
});

export const exportDraftInputSchema = z.object({
  sessionId: z.string().min(1),
  draftName: z.string().optional(),
  draftsRoot: z.string().optional(),
});

export const exportMp4InputSchema = z.object({
  sessionId: z.string().min(1),
  outputDir: z.string().min(1),
  clipNumbers: z.array(z.number().int().min(1)).optional(),
});

export const saveSettingsSchema = z.object({
  draftsRoot: z.string().optional(),
  defaultOutrosDir: z.string().optional(),
  defaultClipCount: z.number().int().min(1).max(40).optional(),
  defaultMinDurationSec: z.number().min(15).max(1800).optional(),
  defaultMaxDurationSec: z.number().min(20).max(3600).optional(),
  enableTemplateByDefault: z.boolean().optional(),
  enableOutroByDefault: z.boolean().optional(),
  defaultAnalysisMode: z.enum(["auto", "vision_direct", "text_ai", "local_offline"]).optional(),
  defaultThinkingDepth: z.enum(["fast", "deep"]).optional(),
  defaultVisionQuality: z.enum(["fast", "director"]).optional(),
  defaultPacingStrategy: z.enum(["balanced", "front_60_40", "front_70_30"]).optional(),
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
  setWindowTheme(theme: AppThemeMode): Promise<void>;
  windowControl(action: "minimize" | "toggleMaximize" | "close"): Promise<{ maximized: boolean }>;
  onWindowState(callback: (state: { maximized: boolean }) => void): () => void;
  getPathForFile(file: File): string;
  onProgress(callback: (event: ProgressEventDto) => void): () => void;
}
