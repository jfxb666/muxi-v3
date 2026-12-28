import { NoReviewMatches } from "./ReviewFilters";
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
import { useEffect, useRef, useState } from "react";
import type {
  MashupAiQualityMode,
  MashupClipPatch,
  MashupBatchPatch,
  MashupPlanSessionDto,
  PreviewClipVideoResultDto,
  SynthesizeHookVoiceoverResultDto,
} from "../../../shared/duanju-ipc";
import { BatchHealthBanner } from "./ClipHealthBadge";
import { MashupReviewToolbar, type MashupReviewFilterMode } from "./MashupReviewToolbar";
import { MashupSourceForensicsPanel } from "./MashupSourceForensicsPanel";
import { MashupVideoPreviewModal } from "./MashupVideoPreviewModal";
import type { ToastTone } from "./ToastHost";
import { useMashupSessionMutationBusy } from "../hooks/useMashupWorkflow";
import { fmtSec, getPlanShortfallWarnings, reconcileLockedClipNos } from "./mashup-step2-review-helpers";
import { useMashupClipEditor } from "../hooks/useMashupClipEditor";
import { MashupClipCard } from "./MashupClipCard";
import { MashupClipEditor } from "./MashupClipEditor";

export * from "./mashup-step2-review-helpers";

export interface MashupStep2ReviewProps {
  session: MashupPlanSessionDto;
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

export function MashupStep2Review({
  session,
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
  const [expandedClipNos, setExpandedClipNos] = useState<number[]>([1]);
  const [rerunMode, setRerunMode] = useState<MashupAiQualityMode>(
    session.aiQualityMode === "vision_director" ? "vision_director" : "director_deep",
  );
  const [lockedClipNos, setLockedClipNos] = useState<number[]>(() =>
    session.clips.filter((c) => c.locked).map((c) => c.no),
  );
  const [clearingFp, setClearingFp] = useState(false);
  const editor = useMashupClipEditor();
  const preview = { onPreviewAudio, onPreviewVideo, loadingVideoPreview };
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<MashupReviewFilterMode>("all");
  const [repairingClipNo, setRepairingClipNo] = useState<number | null>(null);
  const [repairingAll, setRepairingAll] = useState(false);
  const [validationRepairAttempted, setValidationRepairAttempted] = useState(false);
  const [validationRepairError, setValidationRepairError] = useState<string | null>(null);
  const repairingClipRef = useRef<number | null>(null);
  const repairingAllRef = useRef(false);
  const [focusedClipNo, setFocusedClipNo] = useState<number | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchBusyRef = useRef(false);
  const [batchProgress, setBatchProgress] = useState<{
    label: string;
    completed: number;
    total: number;
  } | null>(null);
  const lockSessionIdRef = useRef(session.sessionId);
  const workflowMutationBusy = useMashupSessionMutationBusy();
  const singleMutationRef = useRef(false);
  const [singleMutationBusy, setSingleMutationBusy] = useState(false);
  const sessionMutationBusy =
    workflowMutationBusy ||
    singleMutationBusy ||
    batchBusy ||
    repairingAll ||
    repairingClipNo !== null ||
    editor.voBusyClip !== null;

  async function runSingleMutation<T>(action: () => Promise<T>, label: string): Promise<T | undefined> {
    if (
      workflowMutationBusy ||
      singleMutationRef.current ||
      batchBusyRef.current ||
      repairingAllRef.current ||
      repairingClipRef.current !== null
    ) {
      onToast?.(`${label}未执行：另一项会话变更正在进行，请等待完成后再操作`, "info");
      return undefined;
    }
    singleMutationRef.current = true;
    setSingleMutationBusy(true);
    try {
      return await action();
    } catch (err) {
      onToast?.(`${label}失败：${err instanceof Error ? err.message : String(err)}`, "warn");
      return undefined;
    } finally {
      singleMutationRef.current = false;
      setSingleMutationBusy(false);
    }
  }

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

  const visibleClips = session.clips.filter((clip) => {
    if (filterMode === "locked" && !lockedClipNos.includes(clip.no)) return false;
    if (filterMode === "unlocked" && lockedClipNos.includes(clip.no)) return false;
    if (
      filterMode === "attention" &&
      clip.durationCompliant !== false &&
      clip.audioCheckOk &&
      clip.audioCheckStatus !== "unverified" &&
      clip.audioCheckStatus !== "failed"
    ) return false;
    if (filterMode === "blocked" && clip.health?.status !== "blocked") return false;
    if (filterMode === "repaired" && clip.health?.status !== "repaired_warn") return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      clip.title.toLowerCase().includes(q) ||
      (clip.hookText || "").toLowerCase().includes(q) ||
      (clip.endText || "").toLowerCase().includes(q) ||
      String(clip.no) === q
    );
  });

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
    if (
      batchBusyRef.current ||
      workflowMutationBusy ||
      singleMutationRef.current ||
      repairingAllRef.current ||
      repairingClipRef.current !== null
    ) {
      onToast?.("上一项批量处理尚未完成，请等待当前进度结束后再操作", "info");
      return;
    }
    if (session.clips.length === 0) {
      onToast?.("当前没有可批量处理的混剪条", "warn");
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    setBatchProgress({ label, completed: 0, total: session.clips.length });
    let completedCount = 0;
    callbacks?.onStart?.();
    try {
      await onBatchUpdateClips(patch, (nextCompleted, total) => {
        completedCount = nextCompleted;
        setBatchProgress({ label, completed: nextCompleted, total });
        callbacks?.onProgress?.(nextCompleted, total);
      });
      completedCount = session.clips.length;
      callbacks?.onSuccess?.(completedCount);
      onToast?.(`${label}（已同步应用到全部 ${session.clips.length} 条）`, "success");
    } catch (err) {
      onToast?.(`批量处理失败：${err instanceof Error ? err.message : String(err)}`, "warn");
      callbacks?.onError?.(completedCount, err);
    } finally {
      batchBusyRef.current = false;
      setBatchBusy(false);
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
    const previousLocked = new Set(lockedClipNos);
    const succeeded = new Set<number>();
    const label = nextLocked ? "全部锁定" : "全部解锁";
    await runBatchPatch(label, { locked: nextLocked }, {
      onStart: () => setLockedClipNos(nextLocked ? allClipNos : []),
      onProgress: (completed) => {
        succeeded.clear();
        allClipNos.slice(0, completed).forEach((clipNo) => succeeded.add(clipNo));
      },
      onSuccess: () => setLockedClipNos(nextLocked ? allClipNos : []),
      onError: (completed) => {
        setLockedClipNos(
          allClipNos.filter((clipNo) =>
            succeeded.has(clipNo) ? nextLocked : previousLocked.has(clipNo),
          ),
        );
        onToast?.(
          `${label}仅成功持久化 ${completed}/${allClipNos.length} 条，已回滚 ${allClipNos.length - completed} 个未成功项的本地锁态，请解决错误后重试`,
          "warn",
        );
      },
    });
  };

  const runClipRepair = async (clipNo: number) => {
    if (!onRepairClipHealth) return;
    if (
      repairingAllRef.current ||
      repairingClipRef.current !== null ||
      workflowMutationBusy ||
      singleMutationRef.current ||
      batchBusyRef.current
    ) {
      onToast?.("已有修复/复检任务正在处理，请等待完成后再操作", "info");
      return;
    }
    repairingClipRef.current = clipNo;
    setRepairingClipNo(clipNo);
    try {
      await onRepairClipHealth(clipNo);
      onToast?.(`第 ${clipNo} 条已完成体检与自动修复/复检`, "success");
    } catch (err) {
      onToast?.(
        `第 ${clipNo} 条修复/复检失败：${err instanceof Error ? err.message : String(err)}`,
        "warn",
      );
    } finally {
      repairingClipRef.current = null;
      setRepairingClipNo(null);
    }
  };

  const repairAllHandler = onRepairAllClipsHealth ?? onRepairAllHealth;

  const runRepairAll = async () => {
    if (!repairAllHandler) return;
    if (
      repairingAllRef.current ||
      repairingClipRef.current !== null ||
      workflowMutationBusy ||
      singleMutationRef.current ||
      batchBusyRef.current
    ) {
      onToast?.("已有修复/复检任务正在处理，请等待完成后再操作", "info");
      return;
    }
    repairingAllRef.current = true;
    setRepairingAll(true);
    setValidationRepairError(null);
    setValidationRepairAttempted(false);
    try {
      await repairAllHandler();
      setValidationRepairAttempted(true);
      onToast?.("整批修复/复检已完成，请以最新硬规则校验结果为准", "success");
    } catch (err) {
      const message = `整批修复/复检失败：${err instanceof Error ? err.message : String(err)}`;
      setValidationRepairError(message);
      onToast?.(message, "warn");
    } finally {
      repairingAllRef.current = false;
      setRepairingAll(false);
    }
  };

  useEffect(() => {
    const sessionChanged = lockSessionIdRef.current !== session.sessionId;
    lockSessionIdRef.current = session.sessionId;
    setLockedClipNos((current) => {
      const next = reconcileLockedClipNos(current, sessionChanged, session.clips);
      return next.length === current.length && next.every((clipNo, index) => clipNo === current[index])
        ? current
        : next;
    });
  }, [session.sessionId, session.clips]);

  useEffect(() => {
    if (filterMode === "blocked" && (session.healthSummary?.blockedCount ?? 0) === 0) {
      setFilterMode("all");
    } else if (filterMode === "repaired" && (session.healthSummary?.repairedWarnCount ?? 0) === 0) {
      setFilterMode("all");
    }
  }, [filterMode, session.healthSummary?.blockedCount, session.healthSummary?.repairedWarnCount]);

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
    if (sessionMutationBusy || singleMutationRef.current || !session.clips.some((clip) => clip.no === no)) return;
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
    select: (no) => {
      setFocusedClipNo(no);
      document.getElementById(`muxi-mashup-card-${no}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    },
    preview: (clip) => void onPreviewAudio(clip.no, clip.midSpliceCount > 0 ? "mid_splice" : "hook_splice"),
    toggleLock: toggleLockClip,
    repair: onRepairClipHealth ? runClipRepair : undefined,
    previewOpen: Boolean(videoPreview),
  });

  const handleResetFingerprints = async () => {
    setClearingFp(true);
    try {
      const res = await window.muxi.clearPublishedFingerprints(session.dramaTitle, "mashup");
      onToast?.(`已清空《${session.dramaTitle}》混剪历史防撞库指纹（${res.cleared} 条）`, "success");
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : String(err), "warn");
    } finally {
      setClearingFp(false);
    }
  };

  const unlockedCount = Math.max(0, session.clips.length - lockedClipNos.length);
  const uncheckedClipCount = session.healthSummary?.uncheckedCount ??
    session.clips.filter((clip) => !clip.health).length;
  const checkedHealth = session.clips.flatMap((clip) => clip.health ? [clip.health] : []);
  const displayHealthSummary = session.healthSummary || uncheckedClipCount > 0
    ? {
        total: session.clips.length,
        readyCount: checkedHealth.filter((health) => health.status === "pass").length,
        repairedWarnCount: checkedHealth.filter((health) => health.status === "repaired_warn").length,
        blockedCount: checkedHealth.filter((health) => health.status === "blocked").length,
        avgHealthScore: checkedHealth.length > 0
          ? Math.round(checkedHealth.reduce((sum, health) => sum + health.score, 0) / checkedHealth.length)
          : 0,
        uncheckedCount: uncheckedClipCount,
        gatePassRates: session.healthSummary?.gatePassRates ?? {},
      }
    : undefined;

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
    const lockedCount = session.clips.filter((clip) => clip.locked).length;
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
                  disabled={clearingFp || sessionMutationBusy}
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
            disabled={sessionMutationBusy}
            onClick={onBackToStep1}
            className="ios-btn-glass ios-press px-3 py-1.5 text-[12px] font-medium flex items-center gap-1"
          >
            <ArrowLeft size={13} />
            <span>返回修改参数</span>
          </button>
          <button
            type="button"
            disabled={rerunningAi || sessionMutationBusy || (lockedClipNos.length > 0 && unlockedCount === 0)}
            onClick={() => void runSingleMutation(() => onRerunAi(rerunMode, lockedClipNos), "AI 重审")}
            className="ios-btn-tinted ios-press px-3.5 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            title={
              lockedClipNos.length > 0
                ? `保留已锁定的 ${lockedClipNos.length} 条，仅用当前 AI 重排剩余 ${unlockedCount} 条`
                : "复用本地音视频与双轨字幕缓存，直接用当前选中的云端 AI 模型重新审核排片（免重跑 8 分钟分析）"
            }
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
            disabled={sessionMutationBusy}
            onClick={onNextToStep3}
            className="ios-btn-primary ios-press px-5 py-1.5 text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            title={sessionMutationBusy ? "会话变更完成后才能进入导出，避免导出中间态" : undefined}
          >
            <span>下一步：剪映草稿 / 批量导出</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </div>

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
            disabled={sessionMutationBusy}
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
              disabled={repairingAll || sessionMutationBusy || !repairAllHandler}
              onClick={() => void runRepairAll()}
              className="ios-press px-3 py-1.5 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
              style={{ background: "var(--ios-red)", color: "#FFFFFF" }}
              title={
                repairAllHandler
                  ? "自动避让重复结尾/组合冲突并立即复检硬规则"
                  : "当前缺少一键自动避让接口"
              }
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
      {displayHealthSummary && (
        <BatchHealthBanner
          summary={displayHealthSummary}
          uncheckedCount={uncheckedClipCount}
          onFilterBlocked={() => setFilterMode("blocked")}
          onFilterRepaired={() => setFilterMode("repaired")}
          repairingAll={repairingAll}
          mutationBusy={sessionMutationBusy}
          onRepairAll={repairAllHandler ? () => void runRepairAll() : undefined}
        />
      )}

      <fieldset disabled={sessionMutationBusy} className="contents">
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
          onRerunAi={async (mode, locks) => {
            await runSingleMutation(() => onRerunAi(mode, locks), "AI 重审");
          }}
          onUpdateSourceBoundary={async (sourceId, patch) => {
            await runSingleMutation(() => onUpdateSourceBoundary(sourceId, patch), "源素材分界点更新");
          }}
        />
      </fieldset>

      {/* v2.0 Batch Pro Packaging & Review Filter Toolbar */}
      <MashupReviewToolbar
        session={session}
        batchBusy={batchBusy}
        sessionMutationBusy={sessionMutationBusy}
        batchProgress={batchProgress}
        expandedClipNos={expandedClipNos}
        lockedClipNos={lockedClipNos}
        unlockedCount={unlockedCount}
        visibleCount={visibleClips.length}
        searchQuery={searchQuery}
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
        onSearchChange={setSearchQuery}
        onFilterModeChange={setFilterMode}
      />

      {/* Mashup Clip Cards */}
      <div className="space-y-3">
        {visibleClips.length === 0 ? (
          <NoReviewMatches onReset={() => { setFilterMode("all"); setSearchQuery(""); }} />
        ) : visibleClips.map((clip) => (
          <MashupClipCard
            key={`${session.sessionId}-${clip.no}`}
            session={session}
            clip={clip}
            preview={preview}
            isFocused={focusedClipNo === clip.no}
            expanded={expandedClipNos.includes(clip.no)}
            locked={lockedClipNos.includes(clip.no)}
            repairing={repairingClipNo === clip.no}
            sessionMutationBusy={sessionMutationBusy}
            onFocus={setFocusedClipNo}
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
      <MashupVideoPreviewModal
        videoPreview={videoPreview}
        onClose={onCloseVideoPreview}
      />
    </div>
  );
}
