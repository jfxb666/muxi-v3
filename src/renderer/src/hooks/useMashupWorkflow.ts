import { useSessionDelivery } from "./session-delivery";
import { toSafeUiError } from "../../../shared/ui-error";
import { getScenarioPreset, type SafeZonePlatform, type ScenarioPresetId } from "../../../shared/studio-presets";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePreviewPlayback } from "./useSeriesPreview";
import type {
  AssetBankEntryDto,
  BackgroundJobDto,
  GenerateMashupPlanInputDto,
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

type DurationInputs = Required<Pick<GenerateMashupPlanInputDto,
  "minDurationSec" | "maxDurationSec" | "softMaxOverrunSec" | "targetDurationSec" | "durationToleranceSec"
>> & { durationMode: MashupDurationMode | "flexible" };

/** 预览和入队先做相同的取整和限幅，再按主进程 resolveEffectiveDurationBounds 推导上下界。 */
export function resolveMashupDuration(input: DurationInputs) {
  // IPC 中的弹性区间档使用阶梯错落模式。
  const durationMode = input.durationMode === "flexible" ? "staggered_ladder" : input.durationMode;
  const minDurationSec = Math.max(120, Math.round(input.minDurationSec));
  const maxDurationSec = Math.max(minDurationSec + 15, Math.round(input.maxDurationSec));
  const softMaxOverrunSec = Math.max(0, Math.min(60, Math.round(input.softMaxOverrunSec)));
  const exact = durationMode === "target_exact"
    && Number.isFinite(input.targetDurationSec) && input.targetDurationSec > 0;
  const targetDurationSec = Math.max(120, Math.round(input.targetDurationSec));
  const durationToleranceSec = Math.max(5, Math.round(input.durationToleranceSec));
  const lower = exact ? Math.max(minDurationSec, targetDurationSec - durationToleranceSec) : minDurationSec;
  const upper = exact ? Math.max(lower, targetDurationSec + durationToleranceSec) : maxDurationSec;
  return {
    lower, upper, latest: upper + softMaxOverrunSec,
    request: {
      durationMode, minDurationSec, maxDurationSec, softMaxOverrunSec,
      ...(exact ? { targetDurationSec, durationToleranceSec } : {}),
    } satisfies Partial<GenerateMashupPlanInputDto>,
  };
}

/** Builds the previewMashupAudio / previewMashupVideo payload while keeping 2-arg calls unchanged. */
export function buildMashupPreviewInput(
  sessionId: string,
  clipNo: number,
  part: "hook_splice" | "mid_splice" | "end",
  hopIndex?: number,
): {
  sessionId: string;
  clipNo: number;
  part: "hook_splice" | "mid_splice" | "end";
  hopIndex?: number;
} {
  return {
    sessionId,
    clipNo,
    part,
    ...(typeof hopIndex === "number" && Number.isFinite(hopIndex) ? { hopIndex } : {}),
  };
}

let sessionMutationLabel: string | undefined;
const sessionMutationBusyListeners = new Set<() => void>();

function publishSessionMutation(label: string | undefined) {
  if (sessionMutationLabel === label) return;
  sessionMutationLabel = label;
  sessionMutationBusyListeners.forEach((listener) => listener());
}

function subscribeSessionMutationBusy(listener: () => void) {
  sessionMutationBusyListeners.add(listener);
  return () => {
    sessionMutationBusyListeners.delete(listener);
  };
}

function getSessionMutationLabel() {
  return sessionMutationLabel;
}

function getMashupExportValidationError(session: MashupPlanSessionDto): string | null {
  const uniqueEndingCount = session.validation.uniqueEndings ?? session.clips.length;
  return session.validation.passed &&
    session.validation.violations.length === 0 &&
    uniqueEndingCount >= session.clips.length
    ? null
    : "当前方案未通过唯一性/组合硬规则校验，请先回到 Step 2 解决红线违规后再导出";
}

function getSessionWriteErrorMessage(err: unknown): string {
  const detail = toSafeUiError(err).safeMessage;
  if (!/revision|版本冲突|已被其他操作更新/i.test(detail)) return detail;
  return "会话版本冲突，本次修改未保存。请刷新会话后再操作。";
}

/** Lets the review UI observe the workflow lock without widening the shared IPC contract. */
export function useMashupSessionMutationLabel() {
  return useSyncExternalStore(
    subscribeSessionMutationBusy,
    getSessionMutationLabel,
    getSessionMutationLabel,
  );
}

export function useMashupSessionMutationBusy() {
  return Boolean(useMashupSessionMutationLabel());
}

export function getMashupReviewAvailability({
  total, unlockedCount, mutationLabel, rerunningAi,
}: {
  total: number;
  unlockedCount: number;
  mutationLabel?: string;
  rerunningAi?: boolean;
}) {
  const active = mutationLabel ?? (rerunningAi ? "AI 重审" : undefined);
  const busyReason = active ? `${active}正在进行，请等待完成后再操作。` : undefined;
  const rerunReason = busyReason ?? (!total ? "请先生成混剪方案。"
    : !unlockedCount ? "全部成片已锁定，请先解锁要处理的成片。" : undefined);
  return { busyReason, rerunReason };
}

interface MashupCallbacks {
  jobs?: BackgroundJobDto[];
  onStartBackgroundJob: (jobId: string, label: string) => void;
  onError: (msg: string | null) => void;
  onRefreshRecents: () => Promise<void>;
}

export async function handleGenerateMashupPlan(
  input: GenerateMashupPlanInputDto,
  callbacks: Pick<MashupCallbacks, "onStartBackgroundJob" | "onError">,
  inspectedTitle?: string,
) {
  if (!input.sourcesDir.trim()) {
    callbacks.onError("请先选择多源素材文件夹");
    return;
  }
  callbacks.onError(null);
  const offline = !input.useAiRanking || input.aiQualityMode === "fast_rules";
  const title = input.customDramaTitle?.trim() || inspectedTitle || "剧目";
  try {
    const { jobId } = await window.muxi.enqueueMashupPlanJob(
      offline ? { ...input, useAiRanking: false, aiQualityMode: "fast_rules" } : input,
    );
    callbacks.onStartBackgroundJob(jobId, offline
      ? `正在按本地离线规则编排混剪《${title}》…`
      : `AI 导演正在精读并编排混剪《${title}》…`);
  } catch (err) {
    callbacks.onError(toSafeUiError(err).safeMessage);
  }
}

export function useMashupWorkflow(callbacks: MashupCallbacks) {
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
  const [mashupPresetId, setMashupPresetId] = useState<ScenarioPresetId | null>(null);
  const [mashupSafeZonePlatform, setMashupSafeZonePlatform] = useState<SafeZonePlatform>("douyin");

  const applyMashupScenarioPreset = (presetId: ScenarioPresetId) => {
    const { mashup } = getScenarioPreset(presetId);
    setMashupPresetId(presetId);
    setClipCount(mashup.clipCount);
    setMinDurationSec(mashup.minDurationSec);
    setMaxDurationSec(mashup.maxDurationSec);
    setDurationMode(mashup.durationMode);
    setDepthMode(mashup.depthMode);
    setSoftMaxOverrunSec(mashup.softMaxOverrunSec);
    setMashupSafeZonePlatform(mashup.safeZonePlatform);
  };

  const [inspection, setInspection] = useState<MashupSourceInspectionDto | null>(null);
  const [inspecting, setInspecting] = useState(false);

  // Batch parent-folder multi-drama queue
  const [batchFolders, setBatchFolders] = useState<MashupBatchFolderItemDto[]>([]);
  const [selectedBatchPaths, setSelectedBatchPaths] = useState<string[]>([]);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [batchEnqueueBusy, setBatchEnqueueBusy] = useState(false);
  const [batchEnqueueResult, setBatchEnqueueResult] = useState<{
    succeeded: Array<{ title: string; jobId: string }>;
    failed: Array<{ title: string; error: string }>;
    message: string;
  } | null>(null);
  const batchEnqueueInFlightRef = useRef(false);

  // Asset bank
  const [assetBank, setAssetBank] = useState<AssetBankEntryDto[]>([]);
  const [selectedExtraHookIds, setSelectedExtraHookIds] = useState<string[]>([]);

  // Active mashup session & delivery
  const [session, setSession] = useState<MashupPlanSessionDto | null>(null);
  const [draftNameInput, setDraftNameInput] = useState("");
  const delivery = useSessionDelivery(callbacks.jobs ?? [], "mashup_mp4", session?.sessionId);
  const applySessionUpdate = (updated: MashupPlanSessionDto) => {
    delivery.invalidate(updated.sessionId);
    setSession(updated);
  };
  const [exporting, setExporting] = useState(false);
  const playback = usePreviewPlayback(session?.sessionId);
  const [playingNote, setPlayingNote] = useState<string | null>(null);
  const [videoPreview, setVideoPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [loadingVideoPreview, setLoadingVideoPreview] = useState(false);
  const sessionMutationLockRef = useRef(false);
  const sessionMutationLabelRef = useRef("会话变更");
  const sessionMutationBusy = useMashupSessionMutationBusy();
  const inspectRequestSeqRef = useRef(0);
  useEffect(() => () => { inspectRequestSeqRef.current += 1; }, []);

  const closeVideoPreview = useCallback(() => {
    playback.cancel();
    setPlayingNote(null);
    setVideoPreview(null);
    setLoadingVideoPreview(false);
  }, [playback]);

  const reportSessionMutationBusy = (label: string) => {
    const message = `${label}未执行：${sessionMutationLabelRef.current}正在进行，请等待完成后再操作`;
    callbacks.onError(message);
    return message;
  };

  const beginSessionMutation = (label: string) => {
    if (sessionMutationLockRef.current) {
      throw new Error(reportSessionMutationBusy(label));
    }
    sessionMutationLockRef.current = true;
    sessionMutationLabelRef.current = label;
    publishSessionMutation(label);
    return () => {
      sessionMutationLockRef.current = false;
      publishSessionMutation(undefined);
    };
  };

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
      replaceTitle?: boolean;
    },
  ) => {
    const requestSeq = ++inspectRequestSeqRef.current;
    if (!dir.trim()) {
      setInspection(null);
      setInspecting(false);
      return;
    }
    // 拖放在同一个事件中设置目录并发起检测，此时 sourcesDir 仍是上一个目录。
    const replaceTitle = opts?.replaceTitle ?? (dir.trim() !== sourcesDir.trim());
    if (replaceTitle) setCustomDramaTitle("");
    const useOutro = opts?.enableOutro ?? enableOutro;
    const effOut = opts?.outrosDir ?? outrosDir;
    const effPortrait = opts?.portraitOutrosDir ?? portraitOutrosDir;
    const effLandscape = opts?.landscapeOutrosDir ?? landscapeOutrosDir;
    setInspecting(true);
    callbacks.onError(null);
    try {
      const res = await window.muxi.inspectMashupSources({
        sourcesDir: dir.trim(),
        outrosDir: useOutro && effOut.trim() ? effOut.trim() : null,
        portraitOutrosDir: useOutro && effPortrait.trim() ? effPortrait.trim() : null,
        landscapeOutrosDir: useOutro && effLandscape.trim() ? effLandscape.trim() : null,
        enableOutro: useOutro,
      });
      if (requestSeq !== inspectRequestSeqRef.current) return;
      setInspection(res);
      setCustomDramaTitle((title) => title.trim() ? title : res.dramaTitle);
    } catch (err) {
      if (requestSeq !== inspectRequestSeqRef.current) return;
      setInspection(null);
      callbacks.onError(toSafeUiError(err).safeMessage);
    } finally {
      if (requestSeq === inspectRequestSeqRef.current) setInspecting(false);
    }
  };

  const handlePickSourcesDir = async () => {
    const p = await window.muxi.pickDirectory("选择单部剧多源素材文件夹（如 d:\\抖音素材下载\\10）", sourcesDir);
    if (p) {
      setSourcesDir(p);
      await triggerInspect(p, { replaceTitle: true });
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

  const duration = resolveMashupDuration({
    durationMode, minDurationSec, maxDurationSec, softMaxOverrunSec, targetDurationSec, durationToleranceSec,
  });

  const planInput = (directory: string, title?: string): GenerateMashupPlanInputDto => ({
    sourcesDir: directory.trim(),
    outrosDir: enableOutro && outrosDir.trim() ? outrosDir.trim() : null,
    portraitOutrosDir: enableOutro && portraitOutrosDir.trim() ? portraitOutrosDir.trim() : null,
    landscapeOutrosDir: enableOutro && landscapeOutrosDir.trim() ? landscapeOutrosDir.trim() : null,
    enableOutro,
    outroSelectionMode,
    customDramaTitle: title?.trim() || undefined,
    clipCount,
    ...duration.request,
    depthMode,
    orientationMode,
    aiQualityMode: useAiRanking ? aiQualityMode : "fast_rules",
    splicePolicy,
    useAiRanking: useAiRanking && aiQualityMode !== "fast_rules",
    enableTransitionWhoosh,
    extraHookAssetIds: selectedExtraHookIds.length > 0 ? selectedExtraHookIds : undefined,
  });

  const handleEnqueueBatchJobs = async () => {
    if (batchEnqueueInFlightRef.current) return;
    const chosen = batchFolders.filter((f) => selectedBatchPaths.includes(f.folderPath));
    if (chosen.length === 0) return;
    batchEnqueueInFlightRef.current = true;
    setBatchEnqueueBusy(true);
    setBatchEnqueueResult(null);
    callbacks.onError(null);
    const succeeded: Array<{ title: string; jobId: string }> = [];
    const failed: Array<{ title: string; error: string }> = [];
    setBatchMessage(`正在逐部入队 0/${chosen.length} 部，请勿重复点击…`);
    try {
      for (const item of chosen) {
        try {
          const { jobId } = await window.muxi.enqueueMashupPlanJob(planInput(item.folderPath, item.guessedDramaTitle));
          succeeded.push({ title: item.guessedDramaTitle, jobId });
          setSelectedBatchPaths((current) => current.filter((folderPath) => folderPath !== item.folderPath));
        } catch (err) {
          failed.push({
            title: item.guessedDramaTitle,
            error: toSafeUiError(err).safeMessage,
          });
        }
        setBatchMessage(
          `正在逐部入队 ${succeeded.length + failed.length}/${chosen.length} 部：已入队 ${succeeded.length} 部，失败 ${failed.length} 部…`,
        );
      }
      const message = [
        `已入队 ${succeeded.length}/${chosen.length} 部，失败 ${failed.length} 部。`,
        succeeded.length > 0
          ? `成功：${succeeded.map((item) => `《${item.title}》(jobId: ${item.jobId})`).join("、")}。已入队项已移出本次待入队选择，不会重复入队。`
          : "",
        failed.length > 0
          ? `失败明细：${failed.map((item) => `《${item.title}》：${item.error}`).join("；")}。可保留选择后仅重试失败项。`
          : "",
        "点击右下角「后台任务坞」实时查看进度与审片。",
      ].filter(Boolean).join(" ");
      setBatchMessage(message);
      setBatchEnqueueResult({ succeeded, failed, message });
      if (failed.length > 0) callbacks.onError(message);
    } finally {
      batchEnqueueInFlightRef.current = false;
      setBatchEnqueueBusy(false);
    }
  };

  const handleRerunMashupAi = async (
    overrideMode?: MashupAiQualityMode,
    lockedClipNos?: number[],
  ) => {
    if (!session) return;
    const expectedRevision = session.revision;
    const endSessionMutation = beginSessionMutation("AI 重审");
    setRerunningAi(true);
    callbacks.onError(null);
    try {
      const updated = await window.muxi.rerunMashupAi({
        sessionId: session.sessionId,
        aiQualityMode: overrideMode ?? (session.aiQualityMode === "fast_rules" ? "director_deep" : session.aiQualityMode ?? "director_deep"),
        ...(lockedClipNos && lockedClipNos.length > 0 ? { lockedClipNos } : {}),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });
      applySessionUpdate(updated);
      await callbacks.onRefreshRecents();
    } catch (err) {
      callbacks.onError(getSessionWriteErrorMessage(err));
    } finally {
      setRerunningAi(false);
      endSessionMutation();
    }
  };

  const loadExistingSession = async (sessionId: string): Promise<boolean> => {
    if (sessionMutationLockRef.current) {
      reportSessionMutationBusy("加载其他会话");
      return false;
    }
    const endSessionMutation = beginSessionMutation("加载会话");
    try {
      closeVideoPreview();
      const loaded = await window.muxi.loadMashupSession(sessionId);
      if (!loaded) return false;
      closeVideoPreview();
      setSession(loaded);
      setDraftNameInput(loaded.draftName);
      setSourcesDir(loaded.sourcesDir);
      setCustomDramaTitle(loaded.dramaTitle);
      setOutrosDir(loaded.outrosDir ?? "");
      setPortraitOutrosDir(loaded.portraitOutrosDir ?? "");
      setLandscapeOutrosDir(loaded.landscapeOutrosDir ?? "");
      setEnableOutro(loaded.enableOutro ?? (loaded.outros.length > 0));
      setOutroSelectionMode(loaded.outroSelectionMode ?? "auto");
      setDepthMode(loaded.depthMode);
      setOrientationMode(loaded.orientationMode);
      setAiQualityMode(loaded.aiQualityMode ?? "director_deep");
      setUseAiRanking(loaded.aiQualityMode !== "fast_rules");
      setSplicePolicy(loaded.splicePolicy ?? "smart_compatible");
      setDurationMode(loaded.durationMode ?? "strict_range");
      setTargetDurationSec(loaded.targetDurationSec ?? 180);
      setDurationToleranceSec(loaded.durationToleranceSec ?? 15);
      setSoftMaxOverrunSec(loaded.softMaxOverrunSec ?? 20);
      setMinDurationSec(loaded.minDurationSec);
      setMaxDurationSec(loaded.maxDurationSec);
      setClipCount(loaded.targetClipCount);
      setEnableTransitionWhoosh(loaded.clips[0]?.dedupRecipe.addTransitionWhoosh ?? true);
      void triggerInspect(loaded.sourcesDir, {
        replaceTitle: false,
        outrosDir: loaded.outrosDir ?? "",
        portraitOutrosDir: loaded.portraitOutrosDir ?? "",
        landscapeOutrosDir: loaded.landscapeOutrosDir ?? "",
        enableOutro: loaded.enableOutro ?? loaded.outros.length > 0,
      });
      setStep(2);
      return true;
    } catch (err) {
      callbacks.onError(toSafeUiError(err).safeMessage);
      return false;
    } finally {
      endSessionMutation();
    }
  };

  const handleUpdateSourceBoundary = async (
    sourceId: string,
    patch: { hookEndSec?: number; ctaTrimStartSec?: number },
  ) => {
    if (!session) return;
    const expectedRevision = session.revision;
    const endSessionMutation = beginSessionMutation("源素材分界点更新");
    try {
      const updated = await window.muxi.updateMashupSourceBoundary({
        sessionId: session.sessionId,
        sourceId,
        ...patch,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });
      applySessionUpdate(updated);
    } catch (err) {
      const message = getSessionWriteErrorMessage(err);
      callbacks.onError(message);
      throw new Error(message);
    } finally {
      endSessionMutation();
    }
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
      locked?: boolean;
      expectedRevision?: number;
    },
  ) => {
    if (!session) return;
    const endSessionMutation = beginSessionMutation(patch.deleteClip ? `删除第 ${clipNo} 条` : `更新第 ${clipNo} 条`);
    try {
      const updated = await window.muxi.updateMashupClip({
        sessionId: session.sessionId,
        clipNo,
        ...patch,
        expectedRevision: patch.expectedRevision ?? session.revision,
      });
      applySessionUpdate(updated);
    } catch (err) {
      throw new Error(getSessionWriteErrorMessage(err));
    } finally {
      endSessionMutation();
    }
  };

  const handleBatchUpdateMashupClips = async (
    patch: {
      userVolumeGainDb?: number;
      enableSmartFrameDrop?: boolean;
      enableFlashTransition?: boolean;
      enableHookTitleBanner?: boolean;
      hookTitleStyle?: "viral_yellow" | "alert_red" | "news_white" | "cinema_gold";
      bgmFilePath?: string | null;
      bgmVolumeDb?: number;
      locked?: boolean;
    },
    onProgress?: (completed: number, total: number) => void,
  ) => {
    if (!session || session.clips.length === 0) return;
    const endSessionMutation = beginSessionMutation("批量逐条更新");
    callbacks.onError(null);
    let latest = session;
    const total = session.clips.length;
    let completed = 0;
    try {
      for (const c of session.clips) {
        try {
          latest = await window.muxi.updateMashupClip({
            sessionId: session.sessionId,
            clipNo: c.no,
            ...patch,
            expectedRevision: latest.revision,
          });
        } catch (err) {
          const detail = getSessionWriteErrorMessage(err);
          const message = `批量更新已完成 ${completed}/${total} 条，在第 ${c.no} 条失败：${detail}`;
          callbacks.onError(message);
          throw new Error(message);
        }
        completed += 1;
        applySessionUpdate(latest);
        onProgress?.(completed, total);
      }
    } finally {
      endSessionMutation();
    }
  };

  const handleSynthesizeVoiceover = async (clipNo: number, text: string, rate = 1.15) => {
    if (!session) return null;
    const expectedRevision = session.revision;
    const endSessionMutation = beginSessionMutation(`合成第 ${clipNo} 条配音`);
    callbacks.onError(null);
    try {
      const res = await window.muxi.synthesizeHookVoiceover({
        sessionId: session.sessionId,
        clipNo,
        text,
        rate,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });
      applySessionUpdate(res.session);
      return res;
    } catch (err) {
      const message = getSessionWriteErrorMessage(err);
      callbacks.onError(message);
      throw new Error(message);
    } finally {
      endSessionMutation();
    }
  };

  const handlePreviewAudio = async (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
    hopIndex?: number,
  ) => {
    if (!session) return;
    const request = playback.begin(session.sessionId);
    if (!request) return;
    setLoadingVideoPreview(false);
    setVideoPreview(null);
    const hopLabel =
      part === "mid_splice" && typeof hopIndex === "number" && Number.isFinite(hopIndex)
        ? `（第 ${hopIndex} 棒）`
        : "";
    setPlayingNote(`正在截取第 ${clipNo} 条${hopLabel}音频…`);
    try {
      const res = await window.muxi.previewMashupAudio(
        buildMashupPreviewInput(session.sessionId, clipNo, part, hopIndex),
      );
      if (!request.isCurrent()) return;
      await request.play(res.audioDataUrl, () => setPlayingNote(null));
      if (request.isCurrent()) setPlayingNote(`正在播放：${res.label}`);
    } catch (err) {
      if (!request.isCurrent()) return;
      closeVideoPreview();
      callbacks.onError(toSafeUiError(err).safeMessage);
    }
  };

  const handlePreviewVideo = async (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
    hopIndex?: number,
  ) => {
    if (!session) return;
    const request = playback.begin(session.sessionId);
    if (!request) return;
    const hopLabel =
      part === "mid_splice" && typeof hopIndex === "number" && Number.isFinite(hopIndex)
        ? `（第 ${hopIndex} 棒）`
        : "";
    setLoadingVideoPreview(true);
    callbacks.onError(null);
    setPlayingNote(`正在合成第 ${clipNo} 条${hopLabel} 5 秒音画试看片段…`);
    try {
      const res = await window.muxi.previewMashupVideo(
        buildMashupPreviewInput(session.sessionId, clipNo, part, hopIndex),
      );
      if (!request.isCurrent()) return;
      setVideoPreview(res);
    } catch (err) {
      if (!request.isCurrent()) return;
      callbacks.onError(toSafeUiError(err).safeMessage);
    } finally {
      if (request.isCurrent()) {
        setLoadingVideoPreview(false);
        setPlayingNote(null);
      }
    }
  };

  const handleExportJianying = async (
    draftsRoot: string,
    includeAuditBundle: boolean,
    includeSubtitleTrack = false,
  ) => {
    if (!session) return;
    if (sessionMutationLockRef.current) {
      reportSessionMutationBusy("剪映草稿导出");
      return;
    }
    const validationError = getMashupExportValidationError(session);
    if (validationError) {
      callbacks.onError(validationError);
      return;
    }
    const endSessionMutation = beginSessionMutation("剪映草稿导出");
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
      delivery.saveDraft(res);
      await callbacks.onRefreshRecents();
    } catch (err) {
      callbacks.onError(toSafeUiError(err).safeMessage);
    } finally {
      setExporting(false);
      endSessionMutation();
    }
  };

  const handleExportMp4 = async (includeAuditBundle: boolean, clipNumbers?: number[]) => {
    if (!session) return;
    if (sessionMutationLockRef.current) {
      reportSessionMutationBusy("MP4 导出入队");
      return;
    }
    const validationError = getMashupExportValidationError(session);
    if (validationError) {
      callbacks.onError(validationError);
      return;
    }
    const endSessionMutation = beginSessionMutation("MP4 导出入队");
    callbacks.onError(null);
    try {
      const outDir = await window.muxi.pickDirectory("选择混剪成片 MP4 输出目录");
      if (!outDir) return;
      const count = clipNumbers?.length ? clipNumbers.length : session.clips.length;
      const { jobId } = await window.muxi.enqueueMashupMp4Job({
        sessionId: session.sessionId,
        outputDir: outDir,
        clipNumbers: clipNumbers?.length ? clipNumbers : undefined,
        includeAuditBundle,
      });
      delivery.queueMp4({ jobId, outputDir: outDir, count });
      callbacks.onStartBackgroundJob(
        jobId,
        `正在渲染《${session.dramaTitle}》${count} 条混剪 MP4…`,
      );
    } catch (err) {
      callbacks.onError(toSafeUiError(err).safeMessage);
    } finally {
      endSessionMutation();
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

  const handleRepairClipHealth = async (clipNo: number) => {
    if (!session) return;
    const expectedRevision = session.revision;
    const endSessionMutation = beginSessionMutation(`修复/复检第 ${clipNo} 条`);
    callbacks.onError(null);
    try {
      const updated = (await window.muxi.repairClipHealth({
        sessionId: session.sessionId,
        workflowKind: "mashup",
        clipNo,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      })) as MashupPlanSessionDto;
      applySessionUpdate(updated);
    } catch (err) {
      const message = getSessionWriteErrorMessage(err);
      callbacks.onError(message);
      throw new Error(message);
    } finally {
      endSessionMutation();
    }
  };

  const handleRepairAllHealth = async () => {
    if (!session) return;
    const expectedRevision = session.revision;
    const endSessionMutation = beginSessionMutation("整批修复/复检");
    callbacks.onError(null);
    try {
      const updated = (await window.muxi.repairClipHealth({
        sessionId: session.sessionId,
        workflowKind: "mashup",
        repairAll: true,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      })) as MashupPlanSessionDto;
      applySessionUpdate(updated);
    } catch (err) {
      const message = getSessionWriteErrorMessage(err);
      callbacks.onError(message);
      throw new Error(message);
    } finally {
      endSessionMutation();
    }
  };

  return {
    step,
    setStep,
    mashupPresetId,
    mashupSafeZonePlatform,
    applyMashupScenarioPreset,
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
    batchEnqueueBusy,
    batchEnqueueResult,
    assetBank,
    selectedExtraHookIds,
    setSelectedExtraHookIds,
    refreshAssetBank,
    session,
    setSession,
    sessionMutationBusy,
    draftNameInput,
    setDraftNameInput,
    draftResult: delivery.draftResult,
    staleTargets: delivery.staleTargets,
    mp4Result: delivery.mp4.result,
    mp4QueuedNotice: delivery.mp4.notice,
    exporting,
    playingNote,
    videoPreview,
    loadingVideoPreview,
    closeVideoPreview,
    triggerInspect,
    handlePickSourcesDir,
    handlePickBatchRootDir,
    handlePickOutrosDir,
    handlePickPortraitOutros,
    handlePickLandscapeOutros,
    handleGenerateMashupPlan: () => handleGenerateMashupPlan(planInput(sourcesDir, customDramaTitle), callbacks, inspection?.dramaTitle),
    handleEnqueueBatchJobs,
    handleRerunMashupAi,
    loadExistingSession,
    handleUpdateSourceBoundary,
    handleUpdateClip,
    handleRepairClipHealth,
    handleRepairAllHealth,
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
