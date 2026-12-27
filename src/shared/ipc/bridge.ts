import type {
  AiCapabilityKind,
  AiModelRoutingDto,
  AiProviderRegistryDto,
  AiTelemetrySummaryDto,
  AppSettingsDto,
  AppThemeMode,
  AppWorkflowKind,
  BackgroundJobDto,
  BatchExportCompletedInputDto,
  BatchExportCompletedResultDto,
  ClearCacheResultDto,
  ClipWaveformInputDto,
  ClipWaveformResultDto,
  EnvAuditReportDto,
  EnvInstallProgressDto,
  EnvInstallResultDto,
  EnvironmentStatusDto,
  ExportDiagnosticsResultDto,
  ExportEncryptedBackupResultDto,
  ExportJianyingDraftInputDto,
  ExportJianyingDraftResultDto,
  ExportMp4InputDto,
  ExportMp4ResultDto,
  ExportPublishKitInputDto,
  ExportPublishKitResultDto,
  FetchAiModelsInputDto,
  FetchAiModelsResultDto,
  HookPerformanceGeneDto,
  HookTitleStyle,
  ImportAnalyticsCsvInputDto,
  ImportAnalyticsCsvResultDto,
  ImportEncryptedBackupResultDto,
  ImportProvidersPayloadResultDto,
  JianyingStatusDto,
  MagpieDetectResultDto,
  MashupDepthMode,
  PreviewClipAudioResultDto,
  PreviewClipVideoResultDto,
  ProgressEventDto,
  RecentSessionSummaryDto,
  RepairClipHealthInputDto,
  RunLedgerDto,
  SaveSettingsInputDto,
  SeriesBatchFolderItemDto,
  StorageHealthDto,
  UpdateCheckResultDto,
  UpdateDownloadProgressDto,
  UpdateDownloadResultDto,
  UpsertAiProviderInputDto,
} from "./common-types";
import type {
  ClipRowActionInputDto,
  CutPlanSessionDto,
  ExportDeliveryBundleInputDto,
  ExportDeliveryBundleResultDto,
  GeneratePlanInputDto,
  InputInspectionDto,
  NudgeClipInputDto,
  OverlayPreviewDto,
  PreviewClipAudioInputDto,
  PreviewClipFrameInputDto,
  PreviewClipFrameResultDto,
  UpdateClipRowInputDto,
} from "./series-types";
import type {
  AssetBankEntryDto,
  GenerateMashupPlanInputDto,
  MashupBatchFolderItemDto,
  MashupPlanSessionDto,
  MashupSourceInspectionDto,
  RerunMashupAiInputDto,
  SynthesizeHookVoiceoverInputDto,
  SynthesizeHookVoiceoverResultDto,
} from "./mashup-types";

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
    expectedRevision?: number;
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
    locked?: boolean;
    expectedRevision?: number;
  }): Promise<MashupPlanSessionDto>;
  previewMashupAudio(input: {
    sessionId: string;
    clipNo: number;
    part: "hook_splice" | "mid_splice" | "end";
    hopIndex?: number;
  }): Promise<PreviewClipAudioResultDto>;
  previewMashupVideo(input: {
    sessionId: string;
    clipNo: number;
    part: "hook_splice" | "mid_splice" | "end";
    hopIndex?: number;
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
  seedHookGenes(): Promise<ImportAnalyticsCsvResultDto>;
  exportAnalyticsTemplate(targetPath?: string): Promise<{ filePath: string; rowCount: number }>;
  listHookGenes(limit?: number): Promise<HookPerformanceGeneDto[]>;
  clearHookGenes(): Promise<{ cleared: number }>;
  synthesizeHookVoiceover(
    input: SynthesizeHookVoiceoverInputDto,
  ): Promise<SynthesizeHookVoiceoverResultDto>;
  // v2.1 Independent Clip Quality Oracle & AI Telemetry
  repairClipHealth(
    input: RepairClipHealthInputDto,
  ): Promise<CutPlanSessionDto | MashupPlanSessionDto>;
  getAiTelemetry(input?: {
    sinceDays?: number;
    sessionId?: string;
  }): Promise<AiTelemetrySummaryDto>;
  resetAiTelemetry(): Promise<{ cleared: number }>;
}
