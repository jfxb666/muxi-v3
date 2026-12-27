import {
  exportDraftInputSchema,
  exportMp4InputSchema,
  generateMashupPlanSchema,
  inspectMashupSourcesSchema,
  IPC_CHANNELS,
  previewMashupAudioSchema,
  repairClipHealthSchema,
  rerunMashupAiSchema,
  saveAssetBankEntrySchema,
  synthesizeHookVoiceoverSchema,
  updateMashupClipSchema,
  updateMashupSourceBoundarySchema,
} from "../../shared/duanju-ipc";
import { repairAllSeriesRowsHealth, repairSeriesRowHealth } from "../duanju/cut-series";
import { sharedJobManager } from "../duanju/job-manager";
import { inspectMashupSourcesQuick, scanMashupBatchRoot } from "../duanju/mashup-analyzer";
import {
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
  generateMashupPlanSession,
  previewMashupClipAudio,
  previewMashupClipVideo,
  removeAssetBankEntry,
  repairAllMashupClipsHealth,
  repairMashupClipHealth,
  rerunMashupAiReview,
  saveNewAssetBankEntry,
  updateMashupClip,
  updateMashupSourceBoundary,
} from "../duanju/mashup-series";
import { generateAndAttachMashupVoiceover } from "../duanju/tts-hook-synthesizer";
import { listAssetBankEntries, loadMashupSession } from "../storage/app-store";
import { broadcastProgress, handleTrusted } from "./ipc-helpers";

/** 多源混剪、资产库、口播配音与成片体检官一键修复 IPC 注册器 */
export function registerMashupIpcHandlers(): void {
  handleTrusted(IPC_CHANNELS.inspectMashupSources, async (_event, rawArg) => {
    const parsed = inspectMashupSourcesSchema.parse(rawArg);
    return inspectMashupSourcesQuick(parsed);
  });

  handleTrusted(IPC_CHANNELS.scanMashupBatchRoot, (_event, rawArg) => {
    const rootDir = String(rawArg ?? "").trim();
    return rootDir ? scanMashupBatchRoot(rootDir) : [];
  });

  handleTrusted(IPC_CHANNELS.generateMashupPlan, async (_event, rawArg) => {
    const parsed = generateMashupPlanSchema.parse(rawArg);
    return generateMashupPlanSession(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.enqueueMashupPlanJob, (_event, rawArg) => {
    const parsed = generateMashupPlanSchema.parse(rawArg);
    return sharedJobManager.enqueueMashupPlanJob(
      parsed,
      ({ jobId, input, signal, aiPool, mediaPool, onProgress }) =>
        generateMashupPlanSession(input, onProgress, { jobId, signal, aiPool, mediaPool }),
    );
  });

  handleTrusted(IPC_CHANNELS.rerunMashupAi, async (_event, rawArg) => {
    const parsed = rerunMashupAiSchema.parse(rawArg);
    // M7: 重审直接调用 IPC 时也纳入 sharedJobManager 的 AI / 媒体并发信号量，避免绕过后台队列限流
    return rerunMashupAiReview(parsed, broadcastProgress, {
      aiPool: sharedJobManager.aiPool,
      mediaPool: sharedJobManager.mediaPool,
    });
  });

  handleTrusted(IPC_CHANNELS.updateMashupSourceBoundary, (_event, rawArg) => {
    const parsed = updateMashupSourceBoundarySchema.parse(rawArg);
    return updateMashupSourceBoundary(parsed);
  });

  handleTrusted(IPC_CHANNELS.updateMashupClip, (_event, rawArg) => {
    const parsed = updateMashupClipSchema.parse(rawArg);
    return updateMashupClip(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewMashupAudio, async (_event, rawArg) => {
    const parsed = previewMashupAudioSchema.parse(rawArg);
    return previewMashupClipAudio(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewMashupVideo, async (_event, rawArg) => {
    const parsed = previewMashupAudioSchema.parse(rawArg);
    return previewMashupClipVideo(parsed);
  });

  handleTrusted(IPC_CHANNELS.exportMashupJianyingDraft, async (_event, rawArg) => {
    const parsed = exportDraftInputSchema.parse(rawArg);
    return exportMashupSessionToJianyingDraft(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.exportMashupMp4, async (_event, rawArg) => {
    const parsed = exportMp4InputSchema.parse(rawArg);
    return exportMashupSessionToMp4(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.enqueueMashupMp4Job, (_event, rawArg) => {
    const parsed = exportMp4InputSchema.parse(rawArg);
    const ses = loadMashupSession(parsed.sessionId);
    const dramaTitle = ses?.dramaTitle || "混剪导出";
    return sharedJobManager.enqueueMashupMp4Job(
      parsed,
      dramaTitle,
      parsed.outputDir,
      ({ jobId, input, signal, mediaPool, onProgress }) =>
        exportMashupSessionToMp4(input, onProgress, { jobId, signal, mediaPool }),
    );
  });

  handleTrusted(IPC_CHANNELS.loadMashupSession, (_event, rawArg) => {
    const sessionId = String(rawArg ?? "").trim();
    return sessionId ? loadMashupSession(sessionId) : null;
  });

  handleTrusted(IPC_CHANNELS.repairClipHealth, async (_event, rawArg) => {
    const parsed = repairClipHealthSchema.parse(rawArg);
    if (parsed.repairAll) {
      return parsed.workflowKind === "mashup"
        ? repairAllMashupClipsHealth(parsed.sessionId, parsed.expectedRevision)
        : repairAllSeriesRowsHealth(parsed.sessionId);
    }
    if (parsed.workflowKind === "mashup") {
      return repairMashupClipHealth(parsed.sessionId, parsed.clipNo!, parsed.expectedRevision);
    }
    return repairSeriesRowHealth(parsed.sessionId, parsed.clipNo!);
  });

  handleTrusted(IPC_CHANNELS.synthesizeHookVoiceover, async (_event, rawArg) => {
    const parsed = synthesizeHookVoiceoverSchema.parse(rawArg);
    return generateAndAttachMashupVoiceover(parsed);
  });

  handleTrusted(IPC_CHANNELS.listAssetBank, () => listAssetBankEntries());

  handleTrusted(IPC_CHANNELS.saveAssetBankEntry, async (_event, rawArg) => {
    const parsed = saveAssetBankEntrySchema.parse(rawArg);
    return saveNewAssetBankEntry(parsed);
  });

  handleTrusted(IPC_CHANNELS.deleteAssetBankEntry, (_event, rawArg) => {
    const id = String(rawArg ?? "").trim();
    return removeAssetBankEntry(id);
  });
}
