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
  handleTrusted("inspectMashupSources", async (_event, parsed) => {
    return inspectMashupSourcesQuick(parsed);
  });

  handleTrusted("scanMashupBatchRoot", (_event, rootDir) => {
    return rootDir ? scanMashupBatchRoot(rootDir) : [];
  });

  handleTrusted("generateMashupPlan", async (_event, parsed) => {
    return generateMashupPlanSession(parsed, broadcastProgress);
  });

  handleTrusted("rerunMashupAi", async (_event, parsed) => {
    // M7: 重审直接调用 IPC 时也纳入 sharedJobManager 的 AI / 媒体并发信号量，避免绕过后台队列限流
    return rerunMashupAiReview(parsed, broadcastProgress, {
      aiPool: sharedJobManager.aiPool,
      mediaPool: sharedJobManager.mediaPool,
    });
  });

  handleTrusted("updateMashupSourceBoundary", (_event, parsed) => {
    return updateMashupSourceBoundary(parsed);
  });

  handleTrusted("updateMashupClip", (_event, parsed) => {
    return updateMashupClip(parsed);
  });

  handleTrusted("previewMashupAudio", async (_event, parsed) => {
    return previewMashupClipAudio(parsed);
  });

  handleTrusted("previewMashupVideo", async (_event, parsed) => {
    return previewMashupClipVideo(parsed);
  });

  handleTrusted("exportMashupJianyingDraft", async (_event, parsed) => {
    return exportMashupSessionToJianyingDraft(parsed, broadcastProgress);
  });

  handleTrusted("exportMashupMp4", async (_event, parsed) => {
    return exportMashupSessionToMp4(parsed, broadcastProgress);
  });

  handleTrusted("loadMashupSession", (_event, sessionId) => {
    return sessionId ? loadMashupSession(sessionId) : null;
  });

  handleTrusted("repairClipHealth", async (_event, parsed) => {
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

  handleTrusted("synthesizeHookVoiceover", async (_event, parsed) => {
    return generateAndAttachMashupVoiceover(parsed);
  });

  handleTrusted("listAssetBank", () => listAssetBankEntries());

  handleTrusted("saveAssetBankEntry", async (_event, parsed) => {
    return saveNewAssetBankEntry(parsed);
  });

  handleTrusted("deleteAssetBankEntry", (_event, id) => {
    return removeAssetBankEntry(id);
  });
}
