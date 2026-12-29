import type { ScenarioPresetId, SeriesPackagingConfigDto } from "../studio-presets";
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
  packaging?: SeriesPackagingConfigDto;
  scenarioPresetId?: ScenarioPresetId;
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
  packaging?: SeriesPackagingConfigDto;
  scenarioPresetId?: ScenarioPresetId;
  skipOcr?: boolean;
}

/** 一次保存全批包装快照。未传场景时保留原来的预设来源。 */
export interface UpdateSeriesPackagingInputDto {
  sessionId: string;
  packaging: SeriesPackagingConfigDto;
  scenarioPresetId?: ScenarioPresetId;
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

/** 继承的 id 是写请求使用的 anchorId。窗口内外都使用同一条全剧时间轴。 */
export interface TranscriptAnchorItemDto extends SentenceAnchorDto {
  localStartSec: number;
  localEndSec: number;
  inClip: boolean;
  isStart: boolean;
  isEnd: boolean;
}

export interface ClipTranscriptWindowDto extends ClipRowActionInputDto,
  Pick<CutRowDto, "startAnchorId" | "endAnchorId" | "startAbsSec" | "endAbsSec"> {
  /** 按全剧时间升序，含片内台词和前后文。精剪后边界锚点可为空。 */
  anchors: TranscriptAnchorItemDto[];
}

export interface GetClipTranscriptWindowInputDto extends ClipRowActionInputDto {
  /** 片外每侧额外返回的句数，缺省为 3，0 表示仅片内。 */
  contextLines?: number;
}

/** 锚点属于整个会话，同一锚点被多个切片引用时一起更正。 */
export interface UpdateAnchorTextInputDto {
  sessionId: string;
  anchorId: string;
  text: string;
}

export interface JumpClipToAnchorInputDto extends ClipRowActionInputDto {
  anchorId: string;
  target: NudgeClipInputDto["target"];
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

