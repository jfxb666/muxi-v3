import type {
  AiRunTelemetryDto,
  AnalysisExecutionMeta,
  AnalysisMode,
  BatchHealthSummaryDto,
  CacheHitSummaryDto,
  ClipHealthReportDto,
  OutroItemDto,
  PacingStrategy,
  RunLedgerSummaryDto,
  ThinkingDepth,
  VisionQualityMode,
} from "./common-types";

/** 短剧切片领域 IPC 契约 */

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
  health?: ClipHealthReportDto;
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
  healthSummary?: BatchHealthSummaryDto;
  aiTelemetry?: AiRunTelemetryDto;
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
  locked?: boolean;
}

export type SeriesClipPatch = Omit<UpdateClipRowInputDto, "sessionId">;

