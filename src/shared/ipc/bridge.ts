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
  ImportAnalyticsCsvInputDto,
  ImportAnalyticsCsvResultDto,
  ImportEncryptedBackupResultDto,
  ImportProvidersPayloadResultDto,
  JianyingStatusDto,
  MagpieDetectResultDto,
  PreviewClipAudioResultDto,
  PreviewClipVideoResultDto,
  ProgressEventDto,
  RecentSessionSummaryDto,
  RepairClipHealthInputDto,
  RunLedgerDto,
  RuntimePerformanceDto,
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
  ClipTranscriptWindowDto,
  CutPlanSessionDto,
  ExportDeliveryBundleInputDto,
  ExportDeliveryBundleResultDto,
  GeneratePlanInputDto,
  GetClipTranscriptWindowInputDto,
  InputInspectionDto,
  JumpClipToAnchorInputDto,
  NudgeClipInputDto,
  OverlayPreviewDto,
  PreviewClipAudioInputDto,
  PreviewClipFrameInputDto,
  PreviewClipFrameResultDto,
  UpdateAnchorTextInputDto,
  UpdateClipRowInputDto,
  UpdateSeriesPackagingInputDto,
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

import type { IpcRequestKey, IpcEventKey } from "../ipc-channels";
import type { IpcRequest } from "./schemas";

// The public renderer names predate these four transport keys.
type MethodAliases = {
  downloadUpdate: "downloadAndInstallUpdate";
  installRuntimeEnv: "installRuntimeEnvironment";
  auditRuntimeEnv: "auditRuntimeEnvironment";
  openJianyingDownload: "openOfficialJianyingDownload";
};
type BridgeMethod<K extends IpcRequestKey> = K extends keyof MethodAliases ? MethodAliases[K] : K;
export type IpcResponse<K extends IpcRequestKey> = Awaited<ReturnType<DuanjuBridge[BridgeMethod<K>]>>;

type EventMethods = {
  jobUpdateEvent: "onJobUpdate";
  progressEvent: "onProgress";
  envInstallProgressEvent: "onEnvInstallProgress";
  updateDownloadProgressEvent: "onUpdateDownloadProgress";
  windowStateEvent: "onWindowState";
};
export type IpcEventPayload<K extends IpcEventKey> = Parameters<Parameters<DuanjuBridge[EventMethods[K]]>[0]>[0];

export interface DuanjuBridge {
  getEnvironment(): Promise<EnvironmentStatusDto>;
  getRuntimePerformance(): Promise<RuntimePerformanceDto>;
  pickDirectory(title?: string, defaultPath?: string): Promise<string | null>;
  pickFile(title?: string, extensions?: string[]): Promise<string | null>;
  openPath(targetPath: string): Promise<{ ok: boolean; error?: string }>;
  createSampleDrama(targetDir?: string): Promise<{
    episodesDir: string;
    templatePngPath: string;
    outrosDir: string;
  }>;
  inspectInputs(input: IpcRequest<"inspectInputs">): Promise<InputInspectionDto>;
  previewOverlay(input: IpcRequest<"previewOverlay">): Promise<OverlayPreviewDto>;
  generatePlan(input: GeneratePlanInputDto): Promise<CutPlanSessionDto>;
  rerunSeriesAi(input: IpcRequest<"rerunSeriesAi">): Promise<CutPlanSessionDto>;
  nudgeClipSentence(input: NudgeClipInputDto): Promise<CutPlanSessionDto>;
  getClipTranscriptWindow(input: GetClipTranscriptWindowInputDto): Promise<ClipTranscriptWindowDto>;
  updateAnchorText(input: UpdateAnchorTextInputDto): Promise<CutPlanSessionDto>;
  jumpClipToAnchor(input: JumpClipToAnchorInputDto): Promise<CutPlanSessionDto>;
  updateSeriesPackaging(input: UpdateSeriesPackagingInputDto): Promise<CutPlanSessionDto>;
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
  retryJob(jobId: string): Promise<{ jobId: string; job: BackgroundJobDto }>;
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
  testAiProviderModel(input: IpcRequest<"testAiProviderModel">): Promise<{
    ok: boolean;
    latencyMs: number;
    message: string;
    visionSupported?: boolean | null;
    capability?: AiCapabilityKind;
  }>;
  fetchProviderModels(input: IpcRequest<"fetchProviderModels">): Promise<FetchAiModelsResultDto>;
  detectLocalMagpie(): Promise<MagpieDetectResultDto>;
  importLocalMagpie(input: IpcRequest<"importLocalMagpie">): Promise<ImportProvidersPayloadResultDto>;
  importProvidersPayload(payload: string): Promise<ImportProvidersPayloadResultDto>;
  exportProvidersJson(): Promise<{ json: string; providerCount: number; modelCount: number }>;
  // v0.6 Multi-Source Mashup Remixer
  inspectMashupSources(input: IpcRequest<"inspectMashupSources">): Promise<MashupSourceInspectionDto>;
  scanMashupBatchRoot(rootDir: string): Promise<MashupBatchFolderItemDto[]>;
  generateMashupPlan(input: GenerateMashupPlanInputDto): Promise<MashupPlanSessionDto>;
  enqueueMashupPlanJob(input: GenerateMashupPlanInputDto): Promise<{ jobId: string; job: BackgroundJobDto }>;
  rerunMashupAi(input: RerunMashupAiInputDto): Promise<MashupPlanSessionDto>;
  updateMashupSourceBoundary(input: IpcRequest<"updateMashupSourceBoundary">): Promise<MashupPlanSessionDto>;
  updateMashupClip(input: IpcRequest<"updateMashupClip">): Promise<MashupPlanSessionDto>;
  previewMashupAudio(input: IpcRequest<"previewMashupAudio">): Promise<PreviewClipAudioResultDto>;
  previewMashupVideo(input: IpcRequest<"previewMashupVideo">): Promise<PreviewClipVideoResultDto>;
  exportMashupJianyingDraft(input: ExportJianyingDraftInputDto): Promise<ExportJianyingDraftResultDto>;
  exportMashupMp4(input: ExportMp4InputDto): Promise<ExportMp4ResultDto>;
  enqueueMashupMp4Job(input: ExportMp4InputDto): Promise<{ jobId: string; job: BackgroundJobDto }>;
  loadMashupSession(sessionId: string): Promise<MashupPlanSessionDto | null>;
  listAssetBank(): Promise<AssetBankEntryDto[]>;
  saveAssetBankEntry(input: IpcRequest<"saveAssetBankEntry">): Promise<AssetBankEntryDto[]>;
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
  previewClipVideo(input: IpcRequest<"previewClipVideo">): Promise<PreviewClipVideoResultDto>;
  exportPublishKit(input: ExportPublishKitInputDto): Promise<ExportPublishKitResultDto>;
  // v1.2 Encrypted Machine-Migration Backup & Dedup Fingerprint Stats
  exportEncryptedBackup(input: IpcRequest<"exportEncryptedBackup">): Promise<ExportEncryptedBackupResultDto>;
  importEncryptedBackup(input: IpcRequest<"importEncryptedBackup">): Promise<ImportEncryptedBackupResultDto>;
  getFingerprintStats(dramaTitle: string): Promise<{ count: number }>;
  clearPublishedFingerprints(
    dramaTitle: string,
    workflowKind?: AppWorkflowKind,
  ): Promise<{ cleared: number }>;
  // v1.2 GitHub Releases Auto-Update Center
  checkForUpdates(): Promise<UpdateCheckResultDto>;
  downloadAndInstallUpdate(input: IpcRequest<"downloadUpdate">): Promise<UpdateDownloadResultDto>;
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
