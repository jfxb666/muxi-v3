import { NoReviewMatches } from "./ReviewFilters";
import { ReviewTriageBar, useReviewTriage } from "./ReviewTriageBar";
import { useReviewShortcuts } from "../hooks/useReviewShortcuts";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Clock,
  FileText,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { SAFE_ZONE_PLATFORMS, SAFE_ZONE_PROFILES } from "../../../shared/duanju-ipc";
import type {
  MashupAiQualityMode,
  MashupClipDto,
  MashupClipPatch,
  MashupBatchPatch,
  MashupPlanSessionDto,
  PreviewClipVideoResultDto,
  SafeZonePlatform,
  SynthesizeHookVoiceoverResultDto,
} from "../../../shared/duanju-ipc";
import { BatchHealthBanner } from "./ClipHealthBadge";
import { MashupReviewToolbar } from "./MashupReviewToolbar";
import { MashupSourceForensicsPanel } from "./MashupSourceForensicsPanel";
import { MashupVideoPreviewModal } from "./MashupVideoPreviewModal";
import type { ToastTone } from "./ToastHost";
import { getMashupReviewAvailability, useMashupSessionMutationLabel } from "../hooks/useMashupWorkflow";
import { toSafeUiError } from "../../../shared/ui-error";
import { fmtSec, getPlanShortfallWarnings, locksAfterPartialBatch, reconcileLockedClipNos } from "./mashup-step2-review-helpers";
import { useMashupClipEditor } from "../hooks/useMashupClipEditor";
import { MashupClipCard } from "./MashupClipCard";
import { MashupClipEditor } from "./MashupClipEditor";

export * from "./mashup-step2-review-helpers";

export interface MashupStep2ReviewProps {
  session: MashupPlanSessionDto;
  initialSafeZonePlatform?: SafeZonePlatform;
  playingNote: string | null;
  videoPreview: PreviewClipVideoResultDto | null;
  loadingVideoPreview: boolean;
  rerunningAi: boolean;
  onBackToStep1: () => void;
  onNextToStep3: () => void;
  onOpenRunLog: () => void;
  onRerunAi: (overrideMode?: MashupAiQualityMode, lockedClipNos?: number[]) => Promise<void>;
  onToast?: (message: string, tone?: ToastTone) => void;
  onUpdateSourceBoundary: (
    sourceId: string,
    patch: { hookEndSec?: number; ctaTrimStartSec?: number },
  ) => Promise<void>;
  onUpdateClip: (clipNo: number, patch: MashupClipPatch) => Promise<void>;
  onBatchUpdateClips?: (
    patch: MashupBatchPatch,
    onProgress?: (completed: number, total: number) => void,
  ) => Promise<void>;
  onRepairClipHealth?: (clipNo: number) => Promise<void>;
  onRepairAllHealth?: () => Promise<void>;
  onRepairAllClipsHealth?: () => Promise<void>;
  onSynthesizeVoiceover?: (
    clipNo: number,
    text: string,
    rate?: number,
  ) => Promise<SynthesizeHookVoiceoverResultDto | null>;
  onPreviewAudio: (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
    hopIndex?: number,
  ) => Promise<void>;
  onPreviewVideo: (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
    hopIndex?: number,
  ) => Promise<void>;
  onCloseVideoPreview: () => void;
}

export type MashupPreviewActions = Pick<MashupStep2ReviewProps,
  "loadingVideoPreview" | "onPreviewAudio" | "onPreviewVideo"
>;

type ReviewMutation = {
  label: string;
  kind: "single" | "batch" | "repair" | "repairAll" | "fingerprints";
  clipNo?: number;
};

const useReviewLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// 删除或重排可能复用同一条号。切点或来源变更时也要丢弃上一条的帧选择和在途试听。
function monitorKey(sessionId: string, clip?: MashupClipDto) {
  return clip ? JSON.stringify([
    sessionId, clip.no, clip.segments.map((segment) => [segment.sourceId, segment.trimStartSec, segment.trimEndSec]),
  ]) : null;
}

type MonitorFrame = {
  label: string;
  url?: string | null;
  hopIndex?: number;
};

function MashupMonitor({
  clip, sources, platform, onPlatformChange, preview, busyReason, playingNote,
}: {
  clip: MashupClipDto;
  sources: MashupPlanSessionDto["sources"];
  platform: SafeZonePlatform;
  onPlatformChange: (value: SafeZonePlatform) => void;
  preview: MashupPreviewActions;
  busyReason?: string;
  playingNote: string | null;
}) {
  const [frameIndex, setFrameIndex] = useState(0);
  const hintId = useId();
  const profile = SAFE_ZONE_PROFILES[platform];
  const [bandStart, bandEnd] = profile.subtitleYRangePct;
  const landscape = clip.targetWidth && clip.targetHeight
    ? clip.targetWidth > clip.targetHeight : clip.orientation === "landscape";
  const bodies = clip.segments.filter((segment) => segment.role === "body");
  const relays = clip.segments.filter((segment) => segment.role === "body_splice");
  const frames: MonitorFrame[] = [
    { label: "前贴", url: clip.openThumbDataUrl },
    { label: "正片", url: clip.spliceThumbDataUrl },
    ...relays.map((segment, index) => ({
      label: relays.length > 1 ? `接力 ${index + 1}` : "接力",
      // 混剪会话没有逐棒接缝帧，只能展示该棒对应的源片缩略图。
      url: sources.find((source) => source.id === segment.sourceId)?.thumbDataUrl,
      hopIndex: index + 1,
    })),
    { label: "结尾", url: clip.endThumbDataUrl },
  ];
  const frame = frames[frameIndex] ?? frames[0];
  const bannerText = (clip.dedupRecipe.hookTitleText?.trim() || clip.title).slice(0, 22);
  const hopIndex = frame.hopIndex ?? 1;
  const videoReason = preview.loadingVideoPreview ? "正在生成试看，请等待完成。" : undefined;
  const controls = [
    {
      part: "hook_splice", label: "前贴接缝", index: 0,
      missing: !clip.segments.some((s) => s.role === "hook") || !bodies.length ? "缺少前贴或正片" : undefined,
    },
    {
      part: "mid_splice", label: "中途接力", index: frames.findIndex((item) => item.hopIndex === hopIndex),
      missing: !relays.length ? "此条无接力" : undefined,
    },
    { part: "end", label: "悬念结尾", index: frames.length - 1, missing: !bodies.length ? "缺少正片" : undefined },
  ] as const;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1" aria-live="polite">
        <h2 className="font-semibold">混剪监看 · 第 {clip.no} 条</h2>
        <span className="studio-timecode">{landscape ? "16:9" : "9:16"} · {fmtSec(clip.totalDurationSec)}</span>
      </div>
      <div
        role="group"
        aria-label="安全区参考线"
        className="segment-control grid grid-cols-4 gap-1 bg-[var(--ios-segment-track)] p-[3px]"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
          const index = buttons.findIndex((button) => button === event.target);
          if (index < 0) return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.key === "ArrowLeft" ? -1 : 1;
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : (index + step + buttons.length) % buttons.length;
          // 左侧筛选栏有滚动留白，切换同一排的按钮时保持吸顶监看台原位。
          buttons[next].focus({ preventScroll: true });
          buttons[next].click();
        }}
      >
        {SAFE_ZONE_PLATFORMS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={platform === id}
            tabIndex={platform === id ? 0 : -1}
            onClick={() => onPlatformChange(id)}
            className="min-w-0 font-semibold"
          >
            {SAFE_ZONE_PROFILES[id].label}
          </button>
        ))}
      </div>
      <div
        className="studio-phone-frame"
        data-orientation={landscape ? "landscape" : "portrait"}
        data-safezone={platform}
        style={{
          width: landscape ? undefined : "min(100%, max(144px, (100dvh - 452px) * 9 / 16))",
          "--studio-safe-top": `${profile.topPct}%`,
          "--studio-safe-right": `${profile.rightPct}%`,
          "--studio-safe-bottom": `${profile.bottomPct}%`,
          "--studio-band-start": `${bandStart}%`,
          "--studio-band-end": `${bandEnd}%`,
        } as CSSProperties}
      >
        {frame.url ? (
          <img key={frame.label} src={frame.url} alt={`第 ${clip.no} 条${frame.label}${frame.hopIndex ? "源片参考" : "画面"}`} />
        ) : (
          <span className="absolute inset-0 grid place-items-center text-white">{frame.label} · 暂无缩略帧</span>
        )}
        {platform !== "off" && (
          <div className="studio-safezone-hud" aria-hidden="true">
            <span data-zone="top">{profile.labels.top}</span>
            <span data-zone="right">{profile.labels.right}</span>
            <span data-zone="bottom">{profile.labels.bottom}</span>
          </div>
        )}
        {frame === frames[0] && clip.dedupRecipe.enableHookTitleBanner && bannerText && (
          <div className="studio-live-banner" data-style={clip.dedupRecipe.hookTitleStyle ?? "viral_yellow"}>
            {bannerText}
          </div>
        )}
      </div>
      <p className="text-center text-[color:var(--ios-label-2)]">
        {frame.hopIndex ? "源片参考" : "模拟预览"} · {platform === "off" ? "安全区已关闭"
          : `${profile.label}安全区 · 字幕 ${bandStart}–${bandEnd}%`}
      </p>
      <div role="group" aria-label="切换混剪缩略帧" className="grid grid-flow-col auto-cols-fr gap-1">
        {frames.map((item, index) => (
          <button
            type="button"
            key={item.label}
            aria-pressed={frame === item}
            title={item.hopIndex ? "选择此棒的源片参考图，再点击试看核对实际接力点" : `查看${item.label}画面`}
            onClick={() => setFrameIndex(index)}
            className="relative h-13 min-w-0 rounded-md bg-[var(--studio-screen)] aria-pressed:ring-2 aria-pressed:ring-[var(--studio-accent)]"
          >
            {item.url && <img src={item.url} alt="" className="h-full w-full rounded-md object-cover" />}
            <span className="frame-caption">{item.label}</span>
          </button>
        ))}
      </div>
      <p className="text-center">
        前贴 {fmtSec(clip.hookDurationSec)} · 正片 {bodies.length} 段 · 接力 {relays.length} 棒
        {clip.outroId ? " · 含片尾" : ""}
      </p>
      <div className="studio-monitor-controls" role="group" aria-label={`第 ${clip.no} 条快捷预览`} style={{ gap: 4 }}>
        {controls.map(({ part, label, index, missing }) => {
          const hop = part === "mid_splice" && relays.length > 1 ? hopIndex : undefined;
          return (
            <div key={part} className="flex w-full flex-wrap items-center gap-1">
              <span className="mr-auto">
                {label}{hop && ` · 第 ${hop} 棒`}
                {missing && <span id={`${hintId}-${part}`} className="ml-1 text-[color:var(--ios-label-2)]">{missing}</span>}
              </span>
              {(["试听", "试看"] as const).map((action) => {
                const video = action === "试看";
                const reason = missing ?? busyReason ?? (video ? videoReason : undefined);
                const describedBy = missing ? `${hintId}-${part}` : busyReason ? hintId : `${hintId}-video`;
                const play = video ? preview.onPreviewVideo : preview.onPreviewAudio;
                return (
                  <button
                    key={action}
                    type="button"
                    disabled={Boolean(reason)}
                    title={reason ?? `${action}${label}`}
                    aria-label={`${action}${label}${hop ? `第 ${hop} 棒` : ""}`}
                    aria-describedby={reason ? describedBy : undefined}
                    className={video ? "ios-btn-tinted px-3" : "ios-btn-glass px-3"}
                    onClick={() => {
                      setFrameIndex(index);
                      void (hop ? play(clip.no, part, hop) : play(clip.no, part));
                    }}
                  >
                    {action}
                  </button>
                );
              })}
            </div>
          );
        })}
        {busyReason && <p className="tone-warn" id={hintId}>{busyReason}</p>}
        {videoReason && <p id={`${hintId}-video`}>{videoReason}</p>}
        {playingNote && !videoReason && <p role="status">{playingNote}</p>}
      </div>
    </>
  );
}

export function MashupStep2Review({
  session,
  initialSafeZonePlatform = "douyin",
  playingNote,
  videoPreview,
  loadingVideoPreview,
  rerunningAi,
  onBackToStep1,
  onNextToStep3,
  onOpenRunLog,
  onRerunAi,
  onUpdateSourceBoundary,
  onUpdateClip,
  onRepairClipHealth,
  onRepairAllHealth,
  onRepairAllClipsHealth,
  onBatchUpdateClips,
  onSynthesizeVoiceover,
  onPreviewAudio,
  onPreviewVideo,
  onCloseVideoPreview,
  onToast,
}: MashupStep2ReviewProps) {
  const [showSources, setShowSources] = useState(false);
  const [showDirectorReport, setShowDirectorReport] = useState(Boolean(session.directorReport));
  const [expandedClipNos, setExpandedClipNos] = useState<number[]>([]);
  const [platform, setPlatform] = useState(initialSafeZonePlatform);
  useReviewLayoutEffect(() => setPlatform(initialSafeZonePlatform), [session.sessionId, initialSafeZonePlatform]);
  const [rerunMode, setRerunMode] = useState<MashupAiQualityMode>(
    session.aiQualityMode === "vision_director" ? "vision_director" : "director_deep",
  );
  const [localLocks, setLockedClipNos] = useState<number[]>(() =>
    session.clips.filter((c) => c.locked).map((c) => c.no),
  );
  const review = useReviewTriage<"unlocked" | "attention">(session, localLocks);
  const { lockedNos: lockedClipNos, unlockedCount, filterMode, setFilterMode } = review;
  const visibleClips = review.visible.map(item => session.clips[item.index]);
  const focusedClip = visibleClips.find((clip) => clip.no === review.selectedNo) ?? visibleClips[0];
  const focusedClipNo = focusedClip?.no ?? null;
  const focusedKey = monitorKey(session.sessionId, focusedClip);
  const editor = useMashupClipEditor();
  // 从另一张卡片直接点击试听时，新的请求可能与焦点变更在同一次提交中完成。
  const previewTarget = useRef<string | null>(null);
  const previewKey = (no: number) => monitorKey(session.sessionId, visibleClips.find((clip) => clip.no === no));
  const preview: MashupPreviewActions = {
    loadingVideoPreview,
    onPreviewAudio: (no, ...args) => {
      previewTarget.current = previewKey(no);
      return onPreviewAudio(no, ...args);
    },
    onPreviewVideo: (no, ...args) => {
      previewTarget.current = previewKey(no);
      return onPreviewVideo(no, ...args);
    },
  };
  useReviewLayoutEffect(() => {
    if (previewTarget.current !== null && previewTarget.current !== focusedKey) {
      previewTarget.current = null;
      onCloseVideoPreview();
    }
  }, [focusedKey, onCloseVideoPreview]);
  const [validationRepairAttempted, setValidationRepairAttempted] = useState(false);
  const [validationRepairError, setValidationRepairError] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    label: string;
    completed: number;
    total: number;
  } | null>(null);
  const lockSessionIdRef = useRef(session.sessionId);
  const pendingLockBatch = useRef<number[] | null>(null);
  const workflowLabel = useMashupSessionMutationLabel();
  const [mutation, setMutation] = useState<ReviewMutation | null>(null);
  const mutationRef = useRef(false);
  const busyId = useId();
  const rerunId = useId();
  const repairId = useId();
  const batchBusy = mutation?.kind === "batch";
  const repairingAll = mutation?.kind === "repairAll";
  const clearingFp = mutation?.kind === "fingerprints";
  const { busyReason, rerunReason } = getMashupReviewAvailability({
    total: review.items.length, unlockedCount, rerunningAi,
    mutationLabel: workflowLabel ?? mutation?.label ?? (editor.voBusyClip !== null ? "合成配音" : undefined),
  });
  const sessionMutationBusy = Boolean(busyReason);
  const busyProps = { disabled: sessionMutationBusy, title: busyReason, "aria-describedby": busyReason ? busyId : undefined };

  // 同一事件循环内也要拦住快捷键和重复点击，工作流自身的写锁仍是最终保护。
  function beginMutation(next: ReviewMutation) {
    if (mutationRef.current || busyReason) {
      onToast?.(busyReason ?? "请等待当前操作完成。", "info");
      return false;
    }
    mutationRef.current = true;
    setMutation(next);
    return true;
  }

  function endMutation() {
    mutationRef.current = false;
    setMutation(null);
  }

  async function runSingleMutation<T>(action: () => Promise<T>, label: string): Promise<T | undefined> {
    if (!beginMutation({ kind: "single", label })) return undefined;
    try {
      return await action();
    } catch (err) {
      onToast?.(`${label}失败：${toSafeUiError(err).safeMessage}`, "warn");
      return undefined;
    } finally {
      endMutation();
    }
  }

  const runRerun = async (mode?: MashupAiQualityMode) => {
    if (rerunReason) return;
    await runSingleMutation(() => onRerunAi(mode, lockedClipNos), "AI 重审");
  };

  const runUpdateClip = async (
    clipNo: number,
    patch: MashupClipPatch,
  ) => {
    const updated = await runSingleMutation(async () => {
      await onUpdateClip(clipNo, patch);
      return true;
    }, `更新第 ${clipNo} 条`);
    return updated === true;
  };

  const runBatchPatch = async (
    label: string,
    patch: Parameters<NonNullable<MashupStep2ReviewProps["onBatchUpdateClips"]>>[0],
    callbacks?: {
      onStart?: () => void;
      onProgress?: (completed: number, total: number) => void;
      onSuccess?: (completed: number) => void;
      onError?: (completed: number, error: unknown) => void;
    },
  ) => {
    if (!onBatchUpdateClips) return;
    if (session.clips.length === 0) {
      onToast?.("当前没有可批量处理的混剪条", "warn");
      return;
    }
    if (!beginMutation({ kind: "batch", label: "批量逐条更新" })) return;
    setBatchProgress({ label, completed: 0, total: session.clips.length });
    let completedCount = 0;
    try {
      callbacks?.onStart?.();
      await onBatchUpdateClips(patch, (nextCompleted, total) => {
        completedCount = nextCompleted;
        setBatchProgress({ label, completed: nextCompleted, total });
        callbacks?.onProgress?.(nextCompleted, total);
      });
      completedCount = session.clips.length;
      callbacks?.onSuccess?.(completedCount);
      onToast?.(`${label}（已同步应用到全部 ${session.clips.length} 条）`, "success");
    } catch (err) {
      onToast?.(`批量处理失败：${toSafeUiError(err).safeMessage}`, "warn");
      callbacks?.onError?.(completedCount, err);
    } finally {
      endMutation();
      setBatchProgress(null);
    }
  };

  const runBatchLockAll = async () => {
    if (!onBatchUpdateClips) {
      onToast?.("全部锁定/解锁未执行：当前缺少会话持久化接口", "warn");
      return;
    }
    const allClipNos = session.clips.map((clip) => clip.no);
    const nextLocked = lockedClipNos.length < allClipNos.length;
    const succeeded = new Set<number>();
    const label = nextLocked ? "全部锁定" : "全部解锁";
    await runBatchPatch(label, { locked: nextLocked }, {
      onStart: () => {
        pendingLockBatch.current = allClipNos;
        setLockedClipNos(nextLocked ? allClipNos : []);
      },
      onProgress: (completed) => {
        succeeded.clear();
        allClipNos.slice(0, completed).forEach((clipNo) => succeeded.add(clipNo));
      },
      onSuccess: () => {
        pendingLockBatch.current = null;
        setLockedClipNos(nextLocked ? allClipNos : []);
      },
      onError: (completed) => {
        pendingLockBatch.current = null;
        setLockedClipNos(locksAfterPartialBatch(allClipNos, lockedClipNos, succeeded, nextLocked));
        onToast?.(
          `${label}仅成功持久化 ${completed}/${allClipNos.length} 条，已回滚 ${allClipNos.length - completed} 个未成功项的本地锁态，请解决错误后重试`,
          "warn",
        );
      },
    });
  };

  const runClipRepair = async (clipNo: number) => {
    if (!onRepairClipHealth) return;
    if (lockedClipNos.includes(clipNo)) {
      onToast?.(`请先解锁第 ${clipNo} 条再修复。`, "info");
      return;
    }
    if (!beginMutation({ kind: "repair", label: `修复/复检第 ${clipNo} 条`, clipNo })) return;
    try {
      await onRepairClipHealth(clipNo);
      onToast?.(`第 ${clipNo} 条已完成体检与自动修复/复检`, "success");
    } catch (err) {
      onToast?.(
        `第 ${clipNo} 条修复/复检失败：${toSafeUiError(err).safeMessage}，请重试或查看运行日志。`,
        "warn",
      );
    } finally {
      endMutation();
    }
  };

  const repairAllHandler = onRepairAllClipsHealth ?? onRepairAllHealth;
  const repairAllReason = rerunReason ?? (!repairAllHandler ? "缺少整批复检接口，请逐条复检。" : undefined);

  const runRepairAll = async () => {
    if (!repairAllHandler || repairAllReason || !beginMutation({ kind: "repairAll", label: "整批修复/复检" })) return;
    setValidationRepairError(null);
    setValidationRepairAttempted(false);
    try {
      await repairAllHandler();
      setValidationRepairAttempted(true);
      onToast?.("整批修复/复检已完成，请以最新硬规则校验结果为准", "success");
    } catch (err) {
      const message = `整批修复/复检失败：${toSafeUiError(err).safeMessage}，请重试或查看运行日志。`;
      setValidationRepairError(message);
      onToast?.(message, "warn");
    } finally {
      endMutation();
    }
  };

  useReviewLayoutEffect(() => {
    const sessionChanged = lockSessionIdRef.current !== session.sessionId;
    lockSessionIdRef.current = session.sessionId;
    const batch = pendingLockBatch.current;
    setLockedClipNos((current) => reconcileLockedClipNos(current, sessionChanged, session.clips, batch));
  }, [session.sessionId, session.clips]);

  useEffect(() => {
    const uniqueEndingCount =
      session.validation.uniqueEndings ?? session.clips.length;
    if (
      session.validation.passed &&
      session.validation.violations.length === 0 &&
      uniqueEndingCount >= session.clips.length
    ) {
      setValidationRepairAttempted(false);
      setValidationRepairError(null);
    }
  }, [
    session.validation.passed,
    session.validation.violations.length,
    session.validation.uniqueEndings,
    session.clips.length,
  ]);

  const toggleLockClip = (no: number) => {
    if (sessionMutationBusy || mutationRef.current || !session.clips.some((clip) => clip.no === no)) return;
    const wasLocked = lockedClipNos.includes(no);
    const nextLocked = !wasLocked;
    setLockedClipNos((prev) => (nextLocked ? [...prev, no] : prev.filter((clipNo) => clipNo !== no)));
    void runUpdateClip(no, { locked: nextLocked }).then((persisted) => {
      if (persisted) return;
      setLockedClipNos((current) => {
        if (wasLocked) return current.includes(no) ? current : [...current, no].sort((a, b) => a - b);
        return current.filter((clipNo) => clipNo !== no);
      });
    });
  };

  useReviewShortcuts({
    visible: visibleClips,
    selected: focusedClipNo,
    select: review.selectClip,
    preview: (clip) => {
      if (!sessionMutationBusy && !mutationRef.current) {
        void preview.onPreviewAudio(clip.no, clip.midSpliceCount > 0 ? "mid_splice" : "hook_splice");
      }
    },
    toggleLock: toggleLockClip,
    repair: onRepairClipHealth ? runClipRepair : undefined,
    previewOpen: Boolean(videoPreview),
  });

  const handleResetFingerprints = async () => {
    if (!beginMutation({ kind: "fingerprints", label: "重置防撞库" })) return;
    try {
      const res = await window.muxi.clearPublishedFingerprints(session.dramaTitle, "mashup");
      onToast?.(`已清空《${session.dramaTitle}》混剪历史防撞库指纹（${res.cleared} 条）`, "success");
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      endMutation();
    }
  };

  const activeSources = session.sources.filter((s) => !s.isDuplicateOfId);
  const toggleExpand = (no: number) =>
    setExpandedClipNos((prev) =>
      prev.includes(no) ? prev.filter((x) => x !== no) : [...prev, no],
    );

  const durViolations = session.validation.durationViolations ?? 0;
  const targetClipCount = session.targetClipCount ?? 0;
  const countShortfall = targetClipCount > 0 && session.clips.length < targetClipCount;
  const countShortfallDiagnosis = getPlanShortfallWarnings(session.planWarnings);
  const countShortfallWarnings = countShortfallDiagnosis.warnings;
  const validationViolations = session.validation.violations ?? [];
  const uniqueEndingCount = session.validation.uniqueEndings ?? session.clips.length;
  const validationExportBlocked =
    !session.validation.passed ||
    validationViolations.length > 0 ||
    uniqueEndingCount < session.clips.length;
  let validationRepairFeedbackMessage: string | null = validationRepairError;
  if (!validationRepairFeedbackMessage && validationRepairAttempted && validationExportBlocked) {
    const reasons =
      validationViolations.length > 0
        ? validationViolations.join("；")
        : uniqueEndingCount < session.clips.length
          ? `唯一结尾仅 ${uniqueEndingCount}/${session.clips.length} 条`
          : "旧会话未提供违规明细";
    const lockedCount = lockedClipNos.length;
    const lockedHint =
      lockedCount > 0
        ? `（已锁定 ${lockedCount} 条不会被自动移动，请先解锁后重试）`
        : "";
    validationRepairFeedbackMessage = `自动避让已执行，但仍有残留冲突未能化解：${reasons}${lockedHint}。请按上述原因解锁或手动调整后再复检。`;
  }

  return (
    <div className="space-y-5 ios-page-enter" data-testid="mashup-step2">
      {/* Top summary bar */}
      <div className="muxi-page-header mashup-overview ios-card">
        <div className="space-y-1">
          <span className="muxi-eyebrow muxi-eyebrow-purple">
            <ShieldCheck size={11} />
            <span>混剪审片</span>
          </span>
          <h1 className="muxi-page-title mt-2.5">
            《{session.dramaTitle}》· {session.clips.length} 条混剪方案
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            <span className="muxi-badge muxi-badge-purple">
              导演均分 {session.validation.avgDirectorQualityScore ?? "—"}
            </span>
            <span className="muxi-badge muxi-badge-green">
              原创度 {session.validation.avgOriginalityScore} 分
            </span>
            <span className="muxi-badge muxi-badge-blue">
              唯一结尾 {session.validation.uniqueEndings ?? "—"}/{session.clips.length}
            </span>
            <span
              className={`muxi-badge ${session.validation.durationViolations === 0 ? "muxi-badge-green" : ""}`}
              style={durViolations !== 0 ? {
                background: "var(--ios-red-tint)",
                color: "var(--ios-red-text)",
                boxShadow: "inset 0 0 0 1px var(--ios-red-border)",
              } : undefined}
            >
              <Clock size={11} />
              <span>
                {session.validation.durationViolations == null ? "时长待复核" : durViolations === 0
                  ? `时长 100% 达标 (≥${fmtSec(session.minDurationSec)})`
                  : `时长违规 ${durViolations} 条`}
              </span>
            </span>
            {session.aiModelUsed && (
              <span
                className="px-2.5 py-0.5 rounded-full font-medium"
                style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
              >
                模型：{session.aiModelUsed}
              </span>
            )}
            {session.aiTelemetry && session.aiTelemetry.calls > 0 && (
              <span
                data-testid="mashup-ai-telemetry-pill"
                className="px-2.5 py-0.5 rounded-full font-semibold"
                style={
                  session.aiTelemetry.failed === 0
                    ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                    : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                }
                title={`AI 调用 ${session.aiTelemetry.succeeded}/${session.aiTelemetry.calls} 成功（${session.aiTelemetry.successRatePct.toFixed(1)}%），Prompt ${session.aiTelemetry.promptTokens} + Completion ${session.aiTelemetry.completionTokens} = ${session.aiTelemetry.totalTokens} tokens`}
              >
                AI 成功 {session.aiTelemetry.succeeded}/{session.aiTelemetry.calls} ·{" "}
                {session.aiTelemetry.totalTokens.toLocaleString()} tok
              </span>
            )}
            {(session.avoidedPublishedCount ?? 0) > 0 && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
              >
                <ShieldCheck size={11} />
                <span>二刷防撞库：已避让历史 {session.avoidedPublishedCount} 条</span>
                <button
                  type="button"
                  {...busyProps}
                  aria-label="重置混剪历史防撞库"
                  title={busyReason ?? "重置混剪历史防撞库"}
                  onClick={() => void handleResetFingerprints()}
                  className="underline ml-1 hover:opacity-80 disabled:opacity-40"
                >
                  {clearingFp ? "清空中…" : "重置"}
                </button>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <button
            type="button"
            {...busyProps}
            onClick={onBackToStep1}
            className="ios-btn-glass ios-press px-3 py-1.5 text-[12px] font-medium flex items-center gap-1"
          >
            <ArrowLeft size={13} />
            <span>返回修改参数</span>
          </button>
          <button
            type="button"
            disabled={Boolean(rerunReason)}
            aria-describedby={busyReason ? busyId : rerunReason ? rerunId : undefined}
            onClick={() => void runRerun(rerunMode)}
            className="ios-btn-tinted ios-press px-3.5 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            title={rerunReason ?? (
              lockedClipNos.length > 0
                ? `保留已锁定的 ${lockedClipNos.length} 条，仅用当前 AI 重排剩余 ${unlockedCount} 条`
                : "复用本地音视频与双轨字幕缓存，直接用当前选中的云端 AI 模型重新审核排片（免重跑 8 分钟分析）"
            )}
          >
            {rerunningAi ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span>
              {rerunningAi
                ? "AI 导演重审中…"
                : lockedClipNos.length > 0
                ? `仅重排未锁定 (${unlockedCount} 条)`
                : "重新 AI 审核"}
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenRunLog}
            className="ios-btn-glass ios-press px-3 py-1.5 text-[12px] font-medium flex items-center gap-1"
          >
            <FileText size={13} />
            <span>完整运行日志</span>
          </button>
          <button
            type="button"
            {...busyProps}
            onClick={onNextToStep3}
            className="ios-btn-primary ios-press px-5 py-1.5 text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <span>下一步：剪映草稿 / 批量导出</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </div>

      {busyReason && <p role="status" id={busyId} className="tone-warn text-[12px]">{busyReason}</p>}
      {!busyReason && rerunReason && <p id={rerunId} className="tone-warn text-[12px]">{rerunReason}</p>}
      {countShortfall && (
        <div
          role="status"
          data-testid="mashup-step2-count-shortfall"
          className="rounded-2xl px-4 py-3 flex items-start justify-between gap-3 text-[12px] leading-relaxed"
          style={{
            background: "var(--ios-orange-tint)",
            border: "1px solid var(--ios-orange-border)",
            color: "var(--ios-orange-text)",
          }}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div className="font-bold">
                目标 {targetClipCount} 条，当前已产出 {session.clips.length} 条（少 {targetClipCount - session.clips.length} 条）
              </div>
              <div
                data-testid="mashup-step2-count-shortfall-warnings"
                data-source={countShortfallDiagnosis.isFallback ? "fallback" : "plan"}
                className="space-y-0.5"
              >
                {countShortfallWarnings.map((warning, index) => (
                  <div key={`${index}-${warning}`}>· {warning}</div>
                ))}
              </div>
              {countShortfallDiagnosis.isFallback && (
                <div className="opacity-90">可返回第 1 步补充素材或调整目标条数。</div>
              )}
            </div>
          </div>
          <button
            type="button"
            {...busyProps}
            onClick={onBackToStep1}
            className="ios-press px-3 py-1 rounded-full text-[11.5px] font-bold shrink-0 disabled:opacity-50"
            style={{ background: "var(--ios-orange)", color: "#FFFFFF" }}
          >
            去调整素材 / 目标条数
          </button>
        </div>
      )}

      {validationExportBlocked && (
        <div
          role="alert"
          data-testid="mashup-step2-validation-alert"
          className="rounded-2xl p-4 space-y-2 text-[12px]"
          style={{
            background: "var(--ios-red-tint)",
            border: "1px solid var(--ios-red-border)",
            color: "var(--ios-red-text)",
          }}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle size={16} className="shrink-0" />
                <span>
                  {validationViolations.length > 0
                    ? `硬规则红线告警：当前存在 ${validationViolations.length} 条违规，将禁止生成剪映草稿与导出 MP4`
                    : uniqueEndingCount < session.clips.length
                      ? `硬规则红线告警：唯一结尾仅 ${uniqueEndingCount}/${session.clips.length} 条，将禁止生成剪映草稿与导出 MP4`
                      : "硬规则红线告警：当前方案未通过硬规则校验，将禁止生成剪映草稿与导出 MP4"}
                </span>
              </div>
              <p className="text-[11.5px] opacity-90">
                点击右侧按钮自动为未锁定条目避让重复结尾/组合冲突并立即复检；已锁定条目保持不变。
              </p>
            </div>
            <button
              type="button"
              data-testid="mashup-step2-validation-repair-all-btn"
              disabled={Boolean(repairAllReason)}
              aria-describedby={repairAllReason ? repairId : undefined}
              onClick={() => void runRepairAll()}
              className="ios-press px-3 py-1.5 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
              style={{ background: "var(--ios-red)", color: "#FFFFFF" }}
              title={repairAllReason ?? "自动避让重复结尾/组合冲突并立即复检硬规则"}
            >
              {repairingAll ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Wrench size={13} />
              )}
              <span>
                {repairingAll
                  ? "正在自动避让冲突并复检…"
                  : sessionMutationBusy
                    ? "等待当前任务完成…"
                    : "一键自动避让冲突并复检"}
              </span>
            </button>
          </div>
          {repairAllReason && <p id={repairId}>{repairAllReason}</p>}
          <div data-testid="mashup-step2-validation-violations" className="space-y-1.5">
            {validationViolations.map((violation, index) => (
              <div key={`${index}-${violation}`} className="flex items-start gap-2">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span>{violation}</span>
              </div>
            ))}
            {!session.validation.passed && validationViolations.length === 0 && (
              <div className="flex items-start gap-2">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span>当前方案未通过硬规则校验，但旧会话未提供违规明细；请点击一键自动避让冲突并复检重新检测。</span>
              </div>
            )}
            {uniqueEndingCount < session.clips.length && (
              <div className="flex items-start gap-2">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span>唯一结尾仅 {uniqueEndingCount}/{session.clips.length} 条，必须消除重复结尾后才能导出。</span>
              </div>
            )}
          </div>
          {validationRepairFeedbackMessage && (
            <div
              role="status"
              data-testid="mashup-step2-validation-repair-feedback"
              data-feedback-tone="warn"
              className="rounded-xl px-3 py-2 font-semibold"
              style={{
                background: "var(--ios-card)",
                border: "1px solid var(--ios-red-border)",
                color: "var(--ios-red-text)",
              }}
            >
              {validationRepairFeedbackMessage}
            </div>
          )}
        </div>
      )}

      {/* Independent Clip Quality Oracle Batch Banner */}
      {review.items.length > 0 && (
        <BatchHealthBanner
          summary={review.healthSummary}
          repairableCount={review.repairableNos.length}
          disabledReason={repairAllReason}
          onFilterBlocked={() => setFilterMode("blocked")}
          onFilterRepaired={() => setFilterMode("repaired")}
          repairingAll={repairingAll}
          mutationBusy={sessionMutationBusy}
          onRepairAll={repairAllHandler ? () => void runRepairAll() : undefined}
        />
      )}

      <fieldset {...busyProps} className="contents">
        <MashupSourceForensicsPanel
          session={session}
          activeSources={activeSources}
          showDirectorReport={showDirectorReport}
          onToggleDirectorReport={() => setShowDirectorReport((v) => !v)}
          showSources={showSources}
          onToggleSources={() => setShowSources((v) => !v)}
          rerunMode={rerunMode}
          onChangeRerunMode={setRerunMode}
          rerunningAi={rerunningAi}
          lockedClipNos={lockedClipNos}
          unlockedCount={unlockedCount}
          playingNote={playingNote}
          onRerunAi={runRerun}
          onUpdateSourceBoundary={async (sourceId, patch) => {
            await runSingleMutation(() => onUpdateSourceBoundary(sourceId, patch), "源素材分界点更新");
          }}
        />
      </fieldset>

      <section className="studio-split-workspace" aria-label="混剪分屏审片">
        <div className="space-y-3">
          <ReviewTriageBar {...review.barProps} />
          <MashupReviewToolbar
            session={session}
            batchBusy={batchBusy}
            sessionMutationBusy={sessionMutationBusy}
            busyReason={busyReason}
            batchProgress={batchProgress}
            expandedClipNos={expandedClipNos}
            lockedClipNos={lockedClipNos}
            unlockedCount={unlockedCount}
            attentionCount={review.items.filter(item => item.attention).length}
            visibleCount={visibleClips.length}
            searchQuery={review.searchQuery}
            filterMode={filterMode}
            hasBatchUpdate={Boolean(onBatchUpdateClips)}
            onRunBatchPatch={runBatchPatch}
            onToggleExpandAll={() =>
              setExpandedClipNos(
                expandedClipNos.length >= session.clips.length
                  ? []
                  : session.clips.map((c) => c.no),
              )
            }
            onToggleLockAll={runBatchLockAll}
            onSearchChange={review.setSearchQuery}
            onFilterModeChange={setFilterMode}
          />

          {/* Mashup Clip Cards */}
          <div className="space-y-3">
            {visibleClips.length === 0 ? (
              <NoReviewMatches onReset={review.resetFilters} />
            ) : visibleClips.map((clip, index) => (
              <MashupClipCard
                key={`${session.sessionId}-${clip.no}`}
                session={session}
                clip={clip}
                preview={preview}
                isFocused={focusedClipNo === clip.no}
                expanded={expandedClipNos.includes(clip.no)}
                locked={review.visible[index].locked}
                violation={review.visible[index].violation}
                needsReview={review.visible[index].status === "pending"}
                repairing={mutation?.kind === "repair" && mutation.clipNo === clip.no}
                sessionMutationBusy={sessionMutationBusy}
                busyReason={busyReason}
                onFocus={review.highlight}
                onRepair={onRepairClipHealth ? () => void runClipRepair(clip.no) : undefined}
                toggleLockClip={toggleLockClip}
                toggleExpand={toggleExpand}
                runUpdateClip={runUpdateClip}
              >
                <MashupClipEditor
                  session={session}
                  clip={clip}
                  activeSources={activeSources}
                  editor={editor}
                  sessionMutationBusy={sessionMutationBusy}
                  runSingleMutation={runSingleMutation}
                  runUpdateClip={runUpdateClip}
                  onSynthesizeVoiceover={onSynthesizeVoiceover}
                  onToast={onToast}
                />
              </MashupClipCard>
            ))}
          </div>
        </div>
        <aside className="studio-monitor-stage" aria-label="混剪监看台" style={{ gap: 6, fontSize: 12 }}>
          {focusedClip ? (
            <MashupMonitor
              key={focusedKey}
              clip={focusedClip}
              sources={session.sources}
              platform={platform}
              onPlatformChange={setPlatform}
              preview={preview}
              busyReason={busyReason}
              playingNote={playingNote}
            />
          ) : <p>暂无可监看的混剪条目，请调整筛选条件或返回排片。</p>}
        </aside>
      </section>
      <MashupVideoPreviewModal
        videoPreview={videoPreview}
        onClose={onCloseVideoPreview}
      />
    </div>
  );
}
