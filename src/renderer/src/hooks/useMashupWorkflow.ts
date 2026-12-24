import { useRef, useState } from "react";
import type {
  AssetBankEntryDto,
  ExportJianyingDraftResultDto,
  ExportMp4ResultDto,
  MashupAiQualityMode,
  MashupBatchFolderItemDto,
  MashupDepthMode,
  MashupDurationMode,
  MashupOrientationMode,
  MashupOutroSelectionMode,
  MashupPlanSessionDto,
  MashupSourceInspectionDto,
  MashupSplicePolicy,
  PreviewClipVideoResultDto,
} from "../../../shared/duanju-ipc";

export type MashupStepId = 1 | 2 | 3;

export function useMashupWorkflow(callbacks: {
  onStartBackgroundJob: (jobId: string, label: string) => void;
  onError: (msg: string | null) => void;
  onRefreshRecents: () => Promise<void>;
}) {
  const [step, setStep] = useState<MashupStepId>(1);
  const [sourcesDir, setSourcesDir] = useState("");
  const [customDramaTitle, setCustomDramaTitle] = useState("");
  const [outrosDir, setOutrosDir] = useState("");
  const [portraitOutrosDir, setPortraitOutrosDir] = useState("");
  const [landscapeOutrosDir, setLandscapeOutrosDir] = useState("");
  const [enableOutro, setEnableOutro] = useState(false);
  const [outroSelectionMode, setOutroSelectionMode] = useState<MashupOutroSelectionMode>("auto");
  const [rerunningAi, setRerunningAi] = useState(false);

  const [depthMode, setDepthMode] = useState<MashupDepthMode>("deep_remix");
  const [orientationMode, setOrientationMode] = useState<MashupOrientationMode>("auto_group");
  const [aiQualityMode, setAiQualityMode] = useState<MashupAiQualityMode>("director_deep");
  const [splicePolicy, setSplicePolicy] = useState<MashupSplicePolicy>("smart_compatible");
  const [durationMode, setDurationMode] = useState<MashupDurationMode>("strict_range");
  const [clipCount, setClipCount] = useState(12);
  // Hard floor >= 120s (2:00) by default, soft upper overrun +20s so cliffhangers finish naturally!
  const [minDurationSec, setMinDurationSec] = useState(120);
  const [maxDurationSec, setMaxDurationSec] = useState(240);
  const [softMaxOverrunSec, setSoftMaxOverrunSec] = useState(20);
  const [targetDurationSec, setTargetDurationSec] = useState(180);
  const [durationToleranceSec, setDurationToleranceSec] = useState(15);
  const [enableTransitionWhoosh, setEnableTransitionWhoosh] = useState(true);
  const [useAiRanking, setUseAiRanking] = useState(true);

  const [inspection, setInspection] = useState<MashupSourceInspectionDto | null>(null);
  const [inspecting, setInspecting] = useState(false);

  // Batch parent-folder multi-drama queue
  const [batchFolders, setBatchFolders] = useState<MashupBatchFolderItemDto[]>([]);
  const [selectedBatchPaths, setSelectedBatchPaths] = useState<string[]>([]);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);

  // Asset bank
  const [assetBank, setAssetBank] = useState<AssetBankEntryDto[]>([]);
  const [selectedExtraHookIds, setSelectedExtraHookIds] = useState<string[]>([]);

  // Active mashup session & delivery
  const [session, setSession] = useState<MashupPlanSessionDto | null>(null);
  const [draftNameInput, setDraftNameInput] = useState("");
  const [draftResult, setDraftResult] = useState<ExportJianyingDraftResultDto | null>(null);
  const [mp4Result, setMp4Result] = useState<ExportMp4ResultDto | null>(null);
  const [mp4QueuedNotice, setMp4QueuedNotice] = useState<{ outputDir: string; count: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const [playingNote, setPlayingNote] = useState<string | null>(null);
  const [videoPreview, setVideoPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [loadingVideoPreview, setLoadingVideoPreview] = useState(false);

  const refreshAssetBank = async () => {
    try {
      const list = await window.muxi.listAssetBank();
      setAssetBank(list);
    } catch {
      // ignore
    }
  };

  const triggerInspect = async (
    dir: string,
    opts?: {
      outrosDir?: string;
      portraitOutrosDir?: string;
      landscapeOutrosDir?: string;
      enableOutro?: boolean;
    },
  ) => {
    if (!dir.trim()) {
      setInspection(null);
      return;
    }
    const useOutro = opts?.enableOutro ?? enableOutro;
    const effOut = opts?.outrosDir ?? outrosDir;
    const effPortrait = opts?.portraitOutrosDir ?? portraitOutrosDir;
    const effLandscape = opts?.landscapeOutrosDir ?? landscapeOutrosDir;
    setInspecting(true);
    callbacks.onError(null);
    setBatchFolders([]);
    try {
      const res = await window.muxi.inspectMashupSources({
        sourcesDir: dir.trim(),
        outrosDir: useOutro && effOut.trim() ? effOut.trim() : null,
        portraitOutrosDir: useOutro && effPortrait.trim() ? effPortrait.trim() : null,
        landscapeOutrosDir: useOutro && effLandscape.trim() ? effLandscape.trim() : null,
        enableOutro: useOutro,
      });
      setInspection(res);
      if (!customDramaTitle.trim()) {
        setCustomDramaTitle(res.dramaTitle);
      }
    } catch (err) {
      setInspection(null);
      callbacks.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspecting(false);
    }
  };

  const handlePickSourcesDir = async () => {
    const p = await window.muxi.pickDirectory("选择单部剧多源素材文件夹（如 d:\\抖音素材下载\\10）", sourcesDir);
    if (p) {
      setSourcesDir(p);
      setCustomDramaTitle("");
      await triggerInspect(p);
    }
  };

  const handlePickBatchRootDir = async () => {
    const root = await window.muxi.pickDirectory("选择包含多部剧子文件夹的父目录（如 d:\\抖音素材下载）");
    if (!root) return;
    callbacks.onError(null);
    const list = await window.muxi.scanMashupBatchRoot(root);
    setBatchFolders(list);
    setSelectedBatchPaths(list.map((i) => i.folderPath));
    setBatchMessage(
      list.length > 0
        ? `扫描到 ${list.length} 个剧目子文件夹，勾选后可一键批量入队并发混剪`
        : "该目录下未发现含视频文件的子文件夹",
    );
  };

  const handlePickOutrosDir = async () => {
    const p = await window.muxi.pickDirectory("选择自有 CTA 片尾文件夹", outrosDir);
    if (p) {
      setOutrosDir(p);
      setEnableOutro(true);
      if (sourcesDir.trim()) await triggerInspect(sourcesDir, { outrosDir: p, enableOutro: true });
    }
  };

  const handlePickPortraitOutros = async (kind: "file" | "dir") => {
    const p =
      kind === "file"
        ? await window.muxi.pickFile("选择竖屏 (9:16) 片尾视频文件", ["mp4", "mov", "mkv"])
        : await window.muxi.pickDirectory("选择竖屏 (9:16) 片尾文件夹", portraitOutrosDir);
    if (p) {
      setPortraitOutrosDir(p);
      setEnableOutro(true);
      if (sourcesDir.trim()) await triggerInspect(sourcesDir, { portraitOutrosDir: p, enableOutro: true });
    }
  };

  const handlePickLandscapeOutros = async (kind: "file" | "dir") => {
    const p =
      kind === "file"
        ? await window.muxi.pickFile("选择横屏 (16:9) 片尾视频文件", ["mp4", "mov", "mkv"])
        : await window.muxi.pickDirectory("选择横屏 (16:9) 片尾文件夹", landscapeOutrosDir);
    if (p) {
      setLandscapeOutrosDir(p);
      setEnableOutro(true);
      if (sourcesDir.trim()) await triggerInspect(sourcesDir, { landscapeOutrosDir: p, enableOutro: true });
    }
  };

  const handleGenerateMashupPlan = async () => {
    if (!sourcesDir.trim()) {
      callbacks.onError("请先选择多源素材文件夹");
      return;
    }
    callbacks.onError(null);
    setDraftResult(null);
    setMp4Result(null);
    const { jobId } = await window.muxi.enqueueMashupPlanJob({
      sourcesDir: sourcesDir.trim(),
      outrosDir: enableOutro && outrosDir.trim() ? outrosDir.trim() : null,
      portraitOutrosDir: enableOutro && portraitOutrosDir.trim() ? portraitOutrosDir.trim() : null,
      landscapeOutrosDir: enableOutro && landscapeOutrosDir.trim() ? landscapeOutrosDir.trim() : null,
      enableOutro,
      outroSelectionMode,
      customDramaTitle: customDramaTitle.trim() || undefined,
      clipCount,
      minDurationSec: Math.max(120, Math.round(minDurationSec)),
      maxDurationSec: Math.max(Math.max(120, Math.round(minDurationSec)) + 15, Math.round(maxDurationSec)),
      softMaxOverrunSec: Math.max(0, Math.min(60, Math.round(softMaxOverrunSec))),
      durationMode,
      targetDurationSec: durationMode === "target_exact" ? Math.max(120, Math.round(targetDurationSec)) : undefined,
      durationToleranceSec: durationMode === "target_exact" ? Math.max(5, Math.round(durationToleranceSec)) : undefined,
      depthMode,
      orientationMode,
      aiQualityMode: useAiRanking ? aiQualityMode : "fast_rules",
      splicePolicy,
      useAiRanking,
      enableTransitionWhoosh,
      extraHookAssetIds: selectedExtraHookIds.length > 0 ? selectedExtraHookIds : undefined,
    });
    callbacks.onStartBackgroundJob(jobId, `AI 导演正在精读并编排混剪《${customDramaTitle.trim() || inspection?.dramaTitle || "剧目"}》…`);
  };

  const handleEnqueueBatchJobs = async () => {
    const chosen = batchFolders.filter((f) => selectedBatchPaths.includes(f.folderPath));
    if (chosen.length === 0) return;
    callbacks.onError(null);
    for (const item of chosen) {
      await window.muxi.enqueueMashupPlanJob({
        sourcesDir: item.folderPath,
        outrosDir: enableOutro && outrosDir.trim() ? outrosDir.trim() : null,
        portraitOutrosDir: enableOutro && portraitOutrosDir.trim() ? portraitOutrosDir.trim() : null,
        landscapeOutrosDir: enableOutro && landscapeOutrosDir.trim() ? landscapeOutrosDir.trim() : null,
        enableOutro,
        outroSelectionMode,
        customDramaTitle: item.guessedDramaTitle,
        clipCount,
        minDurationSec: Math.max(120, Math.round(minDurationSec)),
        maxDurationSec: Math.max(Math.max(120, Math.round(minDurationSec)) + 15, Math.round(maxDurationSec)),
        softMaxOverrunSec: Math.max(0, Math.min(60, Math.round(softMaxOverrunSec))),
        durationMode,
        targetDurationSec: durationMode === "target_exact" ? Math.max(120, Math.round(targetDurationSec)) : undefined,
        durationToleranceSec: durationMode === "target_exact" ? Math.max(5, Math.round(durationToleranceSec)) : undefined,
        depthMode,
        orientationMode,
        aiQualityMode: useAiRanking ? aiQualityMode : "fast_rules",
        splicePolicy,
        useAiRanking,
        enableTransitionWhoosh,
      });
    }
    setBatchMessage(`已将 ${chosen.length} 部剧目全部加入后台并发队列！点击右下角「后台任务坞」实时查看进度与审片。`);
  };

  const handleRerunMashupAi = async (
    overrideMode?: MashupAiQualityMode,
    lockedClipNos?: number[],
  ) => {
    if (!session || rerunningAi) return;
    setRerunningAi(true);
    callbacks.onError(null);
    try {
      const updated = await window.muxi.rerunMashupAi({
        sessionId: session.sessionId,
        aiQualityMode: overrideMode ?? (session.aiQualityMode === "fast_rules" ? "director_deep" : session.aiQualityMode ?? "director_deep"),
        ...(lockedClipNos && lockedClipNos.length > 0 ? { lockedClipNos } : {}),
      });
      setSession(updated);
      await callbacks.onRefreshRecents();
    } catch (err) {
      callbacks.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRerunningAi(false);
    }
  };

  const loadExistingSession = async (sessionId: string): Promise<boolean> => {
    const loaded = await window.muxi.loadMashupSession(sessionId);
    if (!loaded) return false;
    setSession(loaded);
    setDraftNameInput(loaded.draftName);
    setSourcesDir(loaded.sourcesDir);
    setCustomDramaTitle(loaded.dramaTitle);
    setStep(2);
    return true;
  };

  const handleUpdateSourceBoundary = async (
    sourceId: string,
    patch: { hookEndSec?: number; ctaTrimStartSec?: number },
  ) => {
    if (!session) return;
    const updated = await window.muxi.updateMashupSourceBoundary({
      sessionId: session.sessionId,
      sourceId,
      ...patch,
    });
    setSession(updated);
  };

  const handleUpdateClip = async (
    clipNo: number,
    patch: {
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
      hookTitleStyle?: "viral_yellow" | "alert_red" | "news_white" | "cinema_gold";
      bgmFilePath?: string | null;
      bgmVolumeDb?: number;
      voiceoverFilePath?: string | null;
      voiceoverText?: string;
      voiceoverVolumeDb?: number;
      deleteClip?: boolean;
    },
  ) => {
    if (!session) return;
    const updated = await window.muxi.updateMashupClip({
      sessionId: session.sessionId,
      clipNo,
      ...patch,
    });
    setSession(updated);
  };

  const handleBatchUpdateMashupClips = async (patch: {
    userVolumeGainDb?: number;
    enableSmartFrameDrop?: boolean;
    enableFlashTransition?: boolean;
    enableHookTitleBanner?: boolean;
    hookTitleStyle?: "viral_yellow" | "alert_red" | "news_white" | "cinema_gold";
    bgmFilePath?: string | null;
    bgmVolumeDb?: number;
  }) => {
    if (!session || session.clips.length === 0) return;
    let latest = session;
    for (const c of session.clips) {
      latest = await window.muxi.updateMashupClip({
        sessionId: session.sessionId,
        clipNo: c.no,
        ...patch,
      });
    }
    setSession(latest);
  };

  const handleSynthesizeVoiceover = async (clipNo: number, text: string, rate = 1.15) => {
    if (!session) return null;
    callbacks.onError(null);
    const res = await window.muxi.synthesizeHookVoiceover({
      sessionId: session.sessionId,
      clipNo,
      text,
      rate,
    });
    setSession(res.session);
    return res;
  };

  const handlePreviewAudio = async (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
  ) => {
    if (!session) return;
    setPlayingNote(`正在截取第 ${clipNo} 条音频…`);
    try {
      const res = await window.muxi.previewMashupAudio({
        sessionId: session.sessionId,
        clipNo,
        part,
      });
      if (audioElRef.current) {
        audioElRef.current.pause();
      }
      const el = new Audio(res.audioDataUrl);
      audioElRef.current = el;
      el.onended = () => setPlayingNote(null);
      await el.play();
      setPlayingNote(`正在播放：${res.label}`);
    } catch (err) {
      setPlayingNote(null);
      callbacks.onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePreviewVideo = async (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
  ) => {
    if (!session || loadingVideoPreview) return;
    setLoadingVideoPreview(true);
    callbacks.onError(null);
    setPlayingNote(`正在合成第 ${clipNo} 条 5 秒音画试看片段…`);
    try {
      const res = await window.muxi.previewMashupVideo({
        sessionId: session.sessionId,
        clipNo,
        part,
      });
      setVideoPreview(res);
      setPlayingNote(null);
    } catch (err) {
      setPlayingNote(null);
      callbacks.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingVideoPreview(false);
    }
  };

  const handleExportJianying = async (
    draftsRoot: string,
    includeAuditBundle: boolean,
    includeSubtitleTrack = false,
  ) => {
    if (!session) return;
    setExporting(true);
    callbacks.onError(null);
    try {
      const res = await window.muxi.exportMashupJianyingDraft({
        sessionId: session.sessionId,
        draftName: draftNameInput.trim() || session.draftName,
        draftsRoot,
        includeAuditBundle,
        includeSubtitleTrack,
      });
      setDraftResult(res);
      await callbacks.onRefreshRecents();
    } catch (err) {
      callbacks.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleExportMp4 = async (includeAuditBundle: boolean, clipNumbers?: number[]) => {
    if (!session) return;
    const outDir = await window.muxi.pickDirectory("选择混剪成片 MP4 输出目录");
    if (!outDir) return;
    callbacks.onError(null);
    setMp4Result(null);
    try {
      const count = clipNumbers?.length ? clipNumbers.length : session.clips.length;
      const { jobId } = await window.muxi.enqueueMashupMp4Job({
        sessionId: session.sessionId,
        outputDir: outDir,
        clipNumbers: clipNumbers?.length ? clipNumbers : undefined,
        includeAuditBundle,
      });
      setMp4QueuedNotice({ outputDir: outDir, count });
      callbacks.onStartBackgroundJob(
        jobId,
        `GPU 加速渲染《${session.dramaTitle}》${count} 条混剪 MP4…`,
      );
    } catch (err) {
      callbacks.onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddAssetToBank = async (kind: "outro" | "hook") => {
    const filePath = await window.muxi.pickFile(
      kind === "outro" ? "选择要收藏的自有片尾视频" : "选择要收藏的爆款前贴视频",
      ["mp4", "mov", "mkv"],
    );
    if (!filePath) return;
    const baseName = filePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "收藏素材";
    const next = await window.muxi.saveAssetBankEntry({
      kind,
      label: baseName.slice(0, 40),
      filePath,
    });
    setAssetBank(next);
  };

  const handleDeleteAssetFromBank = async (id: string) => {
    const next = await window.muxi.deleteAssetBankEntry(id);
    setAssetBank(next);
    setSelectedExtraHookIds((prev) => prev.filter((x) => x !== id));
  };

  return {
    step,
    setStep,
    sourcesDir,
    setSourcesDir,
    customDramaTitle,
    setCustomDramaTitle,
    outrosDir,
    setOutrosDir,
    portraitOutrosDir,
    setPortraitOutrosDir,
    landscapeOutrosDir,
    setLandscapeOutrosDir,
    enableOutro,
    setEnableOutro,
    outroSelectionMode,
    setOutroSelectionMode,
    rerunningAi,
    depthMode,
    setDepthMode,
    orientationMode,
    setOrientationMode,
    aiQualityMode,
    setAiQualityMode,
    splicePolicy,
    setSplicePolicy,
    durationMode,
    setDurationMode,
    clipCount,
    setClipCount,
    minDurationSec,
    setMinDurationSec,
    maxDurationSec,
    setMaxDurationSec,
    softMaxOverrunSec,
    setSoftMaxOverrunSec,
    targetDurationSec,
    setTargetDurationSec,
    durationToleranceSec,
    setDurationToleranceSec,
    enableTransitionWhoosh,
    setEnableTransitionWhoosh,
    useAiRanking,
    setUseAiRanking,
    inspection,
    inspecting,
    batchFolders,
    selectedBatchPaths,
    setSelectedBatchPaths,
    batchMessage,
    assetBank,
    selectedExtraHookIds,
    setSelectedExtraHookIds,
    refreshAssetBank,
    session,
    setSession,
    draftNameInput,
    setDraftNameInput,
    draftResult,
    mp4Result,
    mp4QueuedNotice,
    exporting,
    playingNote,
    videoPreview,
    loadingVideoPreview,
    closeVideoPreview: () => setVideoPreview(null),
    triggerInspect,
    handlePickSourcesDir,
    handlePickBatchRootDir,
    handlePickOutrosDir,
    handlePickPortraitOutros,
    handlePickLandscapeOutros,
    handleGenerateMashupPlan,
    handleEnqueueBatchJobs,
    handleRerunMashupAi,
    loadExistingSession,
    handleUpdateSourceBoundary,
    handleUpdateClip,
    handleBatchUpdateMashupClips,
    handleSynthesizeVoiceover,
    handlePreviewAudio,
    handlePreviewVideo,
    handleExportJianying,
    handleExportMp4,
    handleAddAssetToBank,
    handleDeleteAssetFromBank,
  };
}
