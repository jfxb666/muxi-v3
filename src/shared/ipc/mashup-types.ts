import type {
  AiRunTelemetryDto,
  BatchHealthSummaryDto,
  ClipHealthReportDto,
  HookTitleStyle,
  MashupDepthMode,
  MashupOrientationMode,
  OutroItemDto,
  RunLedgerSummaryDto,
} from "./common-types";

/** 多源混剪与资产库领域 IPC 契约 */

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
  hookDetectionNote?: string;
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

export type MashupHookOrigin =
  | "opening_pre_roll"
  | "asset_bank"
  | "ai_flash_forward"
  | "local_flash_forward"
  | "source_opening_fallback";

export type MashupHookToBodyRelation =
  | "continuous_same_source"
  | "entry_group_matched"
  | "flash_forward_payoff"
  | "cross_source_opening"
  | "staggered_mid_entry"
  | "unverified_fallback";

export interface MashupHookToBodyBridgeDto {
  relation: MashupHookToBodyRelation;
  label: string;
  hookTailText: string;
  bodyLeadText: string;
  detail: string;
  riskNote?: string;
  /** 0–100：前贴尾句 ↔ 正片 1 首句真实逻辑咬合分（诚实评分，不虚标） */
  coherenceScore?: number;
  /** strong >= 75 / acceptable 50–74 / weak < 50 */
  coherenceLevel?: "strong" | "acceptable" | "weak";
  /** 基于真实台词/时间轴/入口组/AI 语义的客观衔接依据（禁止空泛套话） */
  logicEvidence?: string;
}

/** 多段连续接力每一棒的交棒 → 接棒证据（4 素材 = 2 棒） */
export interface MashupRelayHopDto {
  hopIndex: number; // 1 = 正片1→正片2, 2 = 正片2→正片3 (4素材)
  fromSourceId: string;
  fromFileName: string;
  cutOutSec: number;
  toSourceId: string;
  toFileName: string;
  cutInSec: number;
  outLineText: string;
  inLineText: string;
  matchedText?: string;
  audioCorr?: number;
  continuityStatus: "verified" | "insufficient_evidence" | "failed";
  reason: string;
}

/** 成片结尾强悬念钩子说明（末 2 句 + 类型 + 0–10 分） */
export interface MashupEndingHookDto {
  strength: "strong" | "medium" | "weak";
  /** 如 "质问悬念" | "反转摊牌" | "真相揭秘" | "危机威胁" | "AI 精选悬念" | "自然句尾" | "偏平淡收尾" */
  category: string;
  score: number; // 0-10
  reason: string;
  preLineText?: string; // 倒数第 2 句，补足悬念上下文
  endLineText: string; // 最后 1 句，戛然而止钩子句
}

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
  hookOrigin?: MashupHookOrigin;
  hookOriginLabel?: string;
  hookSelectionReason?: string;
  bodyLeadText?: string;
  hookToBodyBridge?: MashupHookToBodyBridgeDto;
  /** 多段连续接力（3 素材 1 棒 / 4 素材 2 棒）的逐棒真实衔接证据 */
  relayHops?: MashupRelayHopDto[];
  /** 结尾强悬念钩子说明（真实末 2 句 + 悬念类型） */
  endingHook?: MashupEndingHookDto;
  openThumbDataUrl?: string | null;
  spliceThumbDataUrl?: string | null;
  endThumbDataUrl?: string | null;
  aiScore?: number;
  whyThisCombo?: string;
  rejectedComboNotes?: Array<{ label: string; whyWeaker: string }>;
  locked?: boolean;
  health?: ClipHealthReportDto;
  /** 三态音频闸门：pass=真实测量通过 / unverified=缺失或异常无法验证 / failed=实测不通过且无法修复 */
  audioCheckStatus?: "pass" | "unverified" | "failed";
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
  healthSummary?: BatchHealthSummaryDto;
  aiTelemetry?: AiRunTelemetryDto;
  /** 持久化规划瓶颈提示（如猜多少出条、素材重叠不足等） */
  planWarnings?: string[];
  validation: MashupValidationSummaryDto;
  /** 每次会话写入自增的乐观锁版本号（用于并发 mutation 冲突检测） */
  revision?: number;
  /** 原始分析阶段生成的缓存指纹（与二阶段去重前的 pseudoEps 对应） */
  analysisFingerprint?: string;
  /** sourceId → 原始 pseudoEps episodeNum 的稳定映射，确保缓存读取严格按源对齐 */
  analysisSourceEpisodeMap?: Record<string, number>;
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
  expectedRevision?: number;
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


export interface SynthesizeHookVoiceoverInputDto {
  sessionId: string;
  clipNo: number;
  text: string;
  rate?: number;
  voiceHint?: string;
  expectedRevision?: number;
}

export interface SynthesizeHookVoiceoverResultDto {
  filePath: string;
  durationSec: number;
  engine: "windows_sapi" | "cloud_tts";
  text: string;
  audioDataUrl: string;
  session: MashupPlanSessionDto;
}
