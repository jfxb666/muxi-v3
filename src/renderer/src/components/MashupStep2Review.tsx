import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Clock,
  FileText,
  Film,
  Loader2,
  Lock,
  Mic,
  Music,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Unlock,
  Volume2,
  Waves,
  Wrench,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  HookTitleStyle,
  MashupAiQualityMode,
  MashupClipDto,
  MashupDepthMode,
  MashupEndingHookDto,
  MashupHookToBodyBridgeDto,
  MashupMidSplicePointDto,
  MashupPlanSessionDto,
  MashupRelayHopDto,
  MashupSegmentDto,
  PreviewClipVideoResultDto,
  SynthesizeHookVoiceoverResultDto,
} from "../../../shared/duanju-ipc";
import { BatchHealthBanner, ClipHealthBadge, ClipHealthChecklist } from "./ClipHealthBadge";
import { MashupReviewToolbar, type MashupReviewFilterMode } from "./MashupReviewToolbar";
import { MashupSourceForensicsPanel } from "./MashupSourceForensicsPanel";
import { MashupVideoPreviewModal } from "./MashupVideoPreviewModal";
import type { ToastTone } from "./ToastHost";
import { VolumeGainSlider } from "./VolumeGainSlider";
import { WaveformTrimBar } from "./WaveformTrimBar";
import { useMashupSessionMutationBusy } from "../hooks/useMashupWorkflow";

interface MashupStep2ReviewProps {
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
  onUpdateClip: (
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
      hookTitleStyle?: HookTitleStyle;
      bgmFilePath?: string | null;
      bgmVolumeDb?: number;
      voiceoverFilePath?: string | null;
      voiceoverText?: string;
      voiceoverVolumeDb?: number;
      deleteClip?: boolean;
      locked?: boolean;
    },
  ) => Promise<void>;
  onBatchUpdateClips?: (
    patch: {
      userVolumeGainDb?: number;
      enableSmartFrameDrop?: boolean;
      enableFlashTransition?: boolean;
      enableHookTitleBanner?: boolean;
      hookTitleStyle?: HookTitleStyle;
      bgmFilePath?: string | null;
      bgmVolumeDb?: number;
      locked?: boolean;
    },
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

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 防御残缺历史数据：非有限数值回退 `--`，避免 `.toFixed(1)` 抛错。 */
function formatRelayHopSec(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)}s` : "--";
}

export function originLabel(
  origin?: string,
): { text: string; tone: "ai" | "green" | "orange" | "blue" | "neutral" } {
  if (origin === "ai_vision_director") return { text: "视觉+文本导演", tone: "ai" };
  if (origin === "ai_director") return { text: "AI 导演", tone: "ai" };
  if (origin === "critic_repaired") return { text: "Critic 终审优化", tone: "green" };
  if (origin === "user_edited") return { text: "人工精修", tone: "blue" };
  if (!origin) return { text: "旧会话 · 来源未知", tone: "neutral" };
  return { text: "离线规则降级", tone: "orange" };
}

function formatSourceRange(seg: MashupSegmentDto): string {
  return `${seg.sourceId} (${seg.trimStartSec.toFixed(1)}–${seg.trimEndSec.toFixed(1)}s)`;
}

export function findMatchingSplicePoint(
  points: MashupMidSplicePointDto[],
  previous: MashupSegmentDto,
  next: MashupSegmentDto,
): MashupMidSplicePointDto | undefined {
  return points
    .flatMap((point) => {
      if (point.sourceIdA === previous.sourceId && point.sourceIdB === next.sourceId) {
        return [{
          point,
          distance: Math.abs(point.timeA - previous.trimEndSec) + Math.abs(point.timeB - next.trimStartSec),
        }];
      }
      if (point.sourceIdB === previous.sourceId && point.sourceIdA === next.sourceId) {
        return [{
          point,
          distance: Math.abs(point.timeB - previous.trimEndSec) + Math.abs(point.timeA - next.trimStartSec),
        }];
      }
      return [];
    })
    .sort((a, b) => a.distance - b.distance)
    .find((candidate) => candidate.distance <= 2)?.point;
}

export function reconcileLockedClipNos(
  current: number[],
  sessionChanged: boolean,
  clips: Array<{ no: number; locked?: boolean }>,
): number[] {
  if (sessionChanged) return clips.filter((clip) => clip.locked).map((clip) => clip.no);
  const available = new Set(clips.map((clip) => clip.no));
  const persisted = clips.filter((clip) => clip.locked).map((clip) => clip.no);
  return Array.from(new Set([
    ...current.filter((clipNo) => available.has(clipNo)),
    ...persisted,
  ])).sort((a, b) => a - b);
}

/** I5: 少出片诊断只认规划器落库的真实瓶颈，不把 validation.warnings 当成少出片原因。 */
export const COUNT_SHORTFALL_FALLBACK_DIAGNOSIS =
  "受可用独立前贴数、时长区间或唯一结尾约束影响，未能凑满目标条数";

export function getPlanShortfallWarnings(planWarnings?: string[] | null): {
  warnings: string[];
  isFallback: boolean;
} {
  const warnings = (Array.isArray(planWarnings) ? planWarnings : [])
    .map((w) => (typeof w === "string" ? w.trim() : ""))
    .filter((w) => w.length > 0);
  return warnings.length > 0
    ? { warnings, isFallback: false }
    : { warnings: [COUNT_SHORTFALL_FALLBACK_DIAGNOSIS], isFallback: true };
}

export interface RelayMaterialBadge {
  materialCount: number;
  hopCount: number;
  text: string;
  kind: "multi_hop" | "single_hop";
}

/** 真实不重复、非片尾（outro）素材数：同源前贴/正片只计 1 个素材。 */
export function countDistinctClipMaterials(
  clip: Pick<MashupClipDto, "segments"> & Pick<Partial<MashupClipDto>, "relayHops">,
): number {
  const ids = new Set<string>();
  for (const seg of clip.segments ?? []) {
    if (seg.role !== "outro" && seg.sourceId) ids.add(seg.sourceId);
  }
  for (const hop of clip.relayHops ?? []) {
    if (hop?.fromSourceId) ids.add(hop.fromSourceId);
    if (hop?.toSourceId) ids.add(hop.toSourceId);
  }
  return ids.size;
}

export function getRelayMaterialBadge(
  clip: Pick<MashupClipDto, "segments" | "midSpliceCount"> &
    Pick<Partial<MashupClipDto>, "relayHops">,
): RelayMaterialBadge | null {
  const relayHops = [...(clip.relayHops ?? [])]
    .filter((hop): hop is MashupRelayHopDto => Boolean(hop) && typeof hop === "object")
    .sort((a, b) => (a.hopIndex ?? 0) - (b.hopIndex ?? 0));
  const hopCount = Math.max(relayHops.length, clip.midSpliceCount ?? 0);
  if (hopCount < 1) return null;
  const materialCount = countDistinctClipMaterials(clip);
  if (materialCount < 2) return null;
  if (hopCount >= 2) {
    return {
      materialCount,
      hopCount,
      kind: "multi_hop",
      text: `${materialCount} 素材 · ${hopCount} 棒连续接力`,
    };
  }
  return {
    materialCount,
    hopCount: 1,
    kind: "single_hop",
    text: `${materialCount} 素材 · 1 棒接力`,
  };
}

export interface CoherenceBadgeInfo {
  level: "strong" | "acceptable" | "weak";
  tone: "green" | "blue" | "red";
  label: string;
}

export function resolveCoherenceBadge(
  bridge?: Pick<MashupHookToBodyBridgeDto, "coherenceLevel" | "coherenceScore"> | null,
): CoherenceBadgeInfo | null {
  if (!bridge) return null;
  const score =
    typeof bridge.coherenceScore === "number" && Number.isFinite(bridge.coherenceScore)
      ? bridge.coherenceScore
      : undefined;
  const level =
    bridge.coherenceLevel ??
    (score === undefined ? undefined : score >= 75 ? "strong" : score >= 50 ? "acceptable" : "weak");
  if (!level) return null;
  const scoreText = score !== undefined ? `${Math.round(score)}分` : "";
  if (level === "strong") {
    return { level, tone: "green", label: scoreText ? `强咬合 · ${scoreText}` : "强咬合" };
  }
  if (level === "acceptable") {
    return { level, tone: "blue", label: scoreText ? `可衔接 · ${scoreText}` : "可衔接" };
  }
  return { level, tone: "red", label: scoreText ? `弱衔接 · ${scoreText}` : "弱衔接" };
}

export function getRelayContinuityMeta(
  status?: MashupRelayHopDto["continuityStatus"],
): { label: string; background: string; color: string } {
  if (status === "verified") {
    return {
      label: "剧情连贯认证",
      background: "var(--ios-green-tint)",
      color: "var(--ios-green-text)",
    };
  }
  if (status === "failed") {
    return {
      label: "连贯异常",
      background: "var(--ios-red-tint)",
      color: "var(--ios-red-text)",
    };
  }
  return {
    label: "证据不足",
    background: "var(--ios-orange-tint)",
    color: "var(--ios-orange-text)",
  };
}

export function formatAudioCorrPercent(audioCorr: unknown): string | null {
  if (typeof audioCorr !== "number" || !Number.isFinite(audioCorr)) return null;
  const pct = audioCorr <= 1 ? Math.round(audioCorr * 100) : Math.round(audioCorr);
  return `音轨 ${Math.max(0, Math.min(100, pct))}%`;
}

/** 第 N 棒试听/试看统一走 mid_splice + hopIndex，保证多棒逐棒触发正确棒次。 */
export function triggerRelayHopPreview(
  preview: (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
    hopIndex?: number,
  ) => Promise<void> | void,
  clipNo: number,
  hopIndex: number,
): Promise<void> | void {
  return preview(clipNo, "mid_splice", hopIndex);
}

export interface EndingHookBadgeInfo {
  tone: "strong" | "medium" | "weak";
  text: string;
}

export function formatEndingHookBadge(
  hook?: Pick<MashupEndingHookDto, "strength" | "category" | "score"> | null,
): EndingHookBadgeInfo | null {
  if (!hook) return null;
  const scoreText =
    typeof hook.score === "number" && Number.isFinite(hook.score)
      ? `${hook.score.toFixed(1)}分`
      : "";
  const category = typeof hook.category === "string" ? hook.category.trim() : "";
  if (hook.strength === "strong") {
    const parts = ["强钩子", category, scoreText].filter(Boolean);
    return { tone: "strong", text: parts.join(" · ") };
  }
  if (hook.strength === "weak") {
    return {
      tone: "weak",
      text: scoreText ? `偏平淡尾 · 建议换尾 (${scoreText})` : "偏平淡尾 · 建议换尾",
    };
  }
  const parts = [category || "中等钩子", scoreText].filter(Boolean);
  return { tone: "medium", text: parts.join(" · ") };
}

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
  const [waveformTarget, setWaveformTarget] = useState<{ clipNo: number; target: "hook_end" | "end" } | null>(null);
  const [voDraftByClip, setVoDraftByClip] = useState<Record<number, string>>({});
  const [voRateByClip, setVoRateByClip] = useState<Record<number, number>>({});
  const [voBusyClip, setVoBusyClip] = useState<number | null>(null);
  const [voAudioPreviewByClip, setVoAudioPreviewByClip] = useState<Record<number, string>>({});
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
    voBusyClip !== null;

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
    patch: Parameters<MashupStep2ReviewProps["onUpdateClip"]>[1],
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (isEditing || videoPreview || visibleClips.length === 0) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const curIdx = visibleClips.findIndex((c) => c.no === focusedClipNo);
        const nextIdx =
          e.key === "ArrowDown"
            ? curIdx < 0
              ? 0
              : Math.min(visibleClips.length - 1, curIdx + 1)
            : curIdx <= 0
            ? 0
            : curIdx - 1;
        const nextNo = visibleClips[nextIdx].no;
        setFocusedClipNo(nextNo);
        document
          .getElementById(`muxi-mashup-card-${nextNo}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      } else if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const targetClip = visibleClips.find((c) => c.no === focusedClipNo) ?? visibleClips[0];
        if (targetClip) {
          setFocusedClipNo(targetClip.no);
          void onPreviewAudio(targetClip.no, targetClip.midSpliceCount > 0 ? "mid_splice" : "hook_splice");
        }
      } else if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey && focusedClipNo !== null) {
        e.preventDefault();
        toggleLockClip(focusedClipNo);
      } else if (
        e.key.toLowerCase() === "r" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        focusedClipNo !== null &&
        onRepairClipHealth
      ) {
        e.preventDefault();
        void runClipRepair(focusedClipNo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoPreview, visibleClips, focusedClipNo, onPreviewAudio, onRepairClipHealth]);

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[320px] flex-1 space-y-1">
          <h1 className="text-[20px] font-bold tracking-tight">
            《{session.dramaTitle}》· {session.clips.length} 条 AI 导演混剪方案
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            <span
              className="px-2.5 py-0.5 rounded-full font-semibold"
              style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
            >
              内容导演均分 {session.validation.avgDirectorQualityScore ?? session.validation.avgOriginalityScore}
            </span>
            <span
              className="px-2.5 py-0.5 rounded-full font-semibold"
              style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
            >
              原创度 {session.validation.avgOriginalityScore} 分
            </span>
              <span
                className="px-2.5 py-0.5 rounded-full font-semibold"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
              唯一结尾 {uniqueEndingCount}/{session.clips.length}
              </span>
            <span
              className="px-2.5 py-0.5 rounded-full font-semibold flex items-center gap-1"
              style={
                durViolations === 0
                  ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                  : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
              }
            >
              <Clock size={11} />
              <span>
                {durViolations === 0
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
          <div className="ios-card p-8 text-center text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
            当前筛选条件下没有匹配的混剪成片，点击「全部」或清空搜索词即可查看全部条目。
          </div>
        ) : visibleClips.map((clip) => {
          const expanded = expandedClipNos.includes(clip.no);
          const isFocused = focusedClipNo === clip.no;
          const origBadge = originLabel(clip.origin);
          const origBadgeStyle =
            origBadge.tone === "ai"
              ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
              : origBadge.tone === "green"
              ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
              : origBadge.tone === "blue"
              ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
              : origBadge.tone === "neutral"
              ? { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
              : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" };

          const durOk = clip.durationCompliant !== false;
          const hookSegments = clip.segments.filter((seg) => seg.role === "hook");
          const bodySegments = clip.segments.filter((seg) => seg.role === "body");
          const outroSegments = clip.segments.filter((seg) => seg.role === "outro");
          const hookSource = session.sources.find((source) => source.id === clip.hookSourceId);
          const firstHookSegment = hookSegments[0];
          const isLegacyMidHook = !clip.hookOrigin && (firstHookSegment?.trimStartSec ?? 0) > 10;
          const isLegacyOpeningHook =
            !clip.hookOrigin &&
            firstHookSegment !== undefined &&
            firstHookSegment.trimStartSec <= 1.0;
          const isOpeningFallback =
            clip.hookOrigin === "source_opening_fallback" ||
            (!clip.hookOrigin && !isLegacyMidHook && hookSource?.hasDistinctHook === false);
          const hookKind =
            isOpeningFallback
              ? "fallback"
              : clip.hookOrigin === "ai_flash_forward" ||
                  clip.hookOrigin === "local_flash_forward" ||
                  isLegacyMidHook
                ? "flash_forward"
                : "stable";
          const defaultHookType =
            clip.hookOrigin === "source_opening_fallback"
              ? "原片开场兜底（非独立前贴）"
              : clip.hookOrigin === "asset_bank"
                ? "资产库前贴"
                : clip.hookOrigin === "opening_pre_roll"
                  ? "真片头前贴"
                  : clip.hookOrigin === "ai_flash_forward" || clip.hookOrigin === "local_flash_forward"
                    ? "剧内倒叙前贴"
                    : isLegacyMidHook
                      ? "片中摘取前贴"
                      : hookSource?.hasDistinctHook === false
                        ? "原片开场兜底（旧会话·非独立前贴）"
                        : "片头前贴（旧会话）";
          const hookType = clip.hookOriginLabel?.trim() || defaultHookType;
          const hookBadgeStyle =
            hookKind === "fallback"
              ? { background: "var(--ios-inset)", color: "var(--ios-orange-text)" }
              : hookKind === "flash_forward"
                ? clip.hookOrigin === "local_flash_forward" || isLegacyMidHook
                  ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                  : { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                : clip.hookOrigin === "asset_bank"
                  ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                  : { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" };
          const hookSelectionReason = clip.hookSelectionReason?.trim()
            ? clip.hookSelectionReason
            : clip.hookOrigin === "opening_pre_roll" || isLegacyOpeningHook
              ? hookSource?.hookReason
              : undefined;
          const bodyLeadText = clip.bodyLeadText || clip.hookToBodyBridge?.bodyLeadText;
          const firstBodySegment = bodySegments[0];
          const legacyHookToBodyDetail = firstHookSegment && firstBodySegment
            ? `由 ${formatSourceRange(firstHookSegment)} 切入 ${formatSourceRange(firstBodySegment)} 正片区间`
            : firstBodySegment
              ? `正片从 ${formatSourceRange(firstBodySegment)} 开始`
              : firstHookSegment
                ? `当前仅记录 ${formatSourceRange(firstHookSegment)} 前贴，未提供独立正片区间`
                : "当前会话未记录前贴与正片片段区间";
          const rejectedComboNotes = (clip.rejectedComboNotes ?? []).filter(
            (note) => Boolean(note.label?.trim() && note.whyWeaker?.trim()),
          );
          const hasDirectorReview = Boolean(
            clip.whyThisCombo || clip.criticNote || rejectedComboNotes.length > 0,
          );
          const relayTransitions = clip.segments
            .map((seg, index) => ({ seg, index }))
            .filter(({ seg }) => seg.role === "body_splice")
            .map(({ seg, index }) => {
              const previous = clip.segments
                .slice(0, index)
                .reverse()
                .find((candidate) => candidate.role !== "outro");
              return {
                seg,
                previous,
                point: previous
                  ? findMatchingSplicePoint(session.splicePoints, previous, seg)
                  : undefined,
              };
            });
          const relayHops = [...(clip.relayHops ?? [])]
            .filter((hop): hop is MashupRelayHopDto => Boolean(hop) && typeof hop === "object")
            .sort((a, b) => (a.hopIndex ?? 0) - (b.hopIndex ?? 0));
          const relayBadge = getRelayMaterialBadge(clip);
          const coherenceBadge = resolveCoherenceBadge(clip.hookToBodyBridge);
          const bridgeEvidenceText =
            clip.hookToBodyBridge?.logicEvidence?.trim() ||
            clip.hookToBodyBridge?.detail?.trim() ||
            "";
          const endingHook = clip.endingHook;
          const endingHookBadge = formatEndingHookBadge(endingHook);
          const endingHookPreLine = endingHook?.preLineText?.trim() || "";
          const endingHookEndLine = endingHook?.endLineText?.trim() || "";
          const endingHookReason = endingHook?.reason?.trim() || "";
          const endingHookWeakWithAlternatives =
            endingHook?.strength === "weak" &&
            (clip.candidateEndings?.length ?? 0) > 1;
          const coherenceBadgeStyle =
            coherenceBadge?.tone === "green"
              ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
              : coherenceBadge?.tone === "blue"
                ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" };
          const endingHookBadgeStyle =
            endingHookBadge?.tone === "strong"
              ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
              : endingHookBadge?.tone === "weak"
                ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" };
          const lastBodySegment = [...clip.segments]
            .reverse()
            .find((seg) => seg.role === "body" || seg.role === "body_splice");
          const sourceRiskNotes = session.sources
            .filter(
              (source) =>
                Boolean(source.watermarkRiskNote) &&
                clip.segments.some((seg) => seg.sourceId === source.id),
            )
            .map((source) => `${source.id}：${source.watermarkRiskNote}`);
          const audioCheckLegacy = clip.audioCheckStatus === undefined;
          const audioCheckVerified = clip.audioCheckStatus === "pass" && clip.audioCheckOk;
          const audioStatusRisk = audioCheckLegacy
            ? "悬念尾：历史结果 · 音频未按新规则复检，不能视为新规则实测通过"
            : clip.audioCheckStatus === "unverified"
              ? "悬念尾：收尾音频未实测，不能视为校验通过"
              : clip.audioCheckStatus === "failed"
                ? `悬念尾：收尾音频检测失败：${clip.audioNote || "请重新执行音频检测"}`
                : !audioCheckVerified
                  ? `悬念尾：${clip.audioNote}`
                  : null;
          const audioStatusLabel = audioCheckLegacy
            ? "历史结果 · 音频未按新规则复检"
            : clip.audioCheckStatus === "unverified"
              ? "音频未实测"
              : clip.audioCheckStatus === "failed"
                ? "音频检测失败"
                : audioCheckVerified
                  ? "句尾校验通过"
                  : "需要复核";
          const audioStatusExplanation = audioCheckLegacy
            ? `历史结果 · 音频未按新规则复检${clip.audioNote ? `；原记录：${clip.audioNote}` : ""}`
            : clip.audioCheckStatus === "unverified"
              ? `收尾音频未实测；${clip.audioNote || "暂无音频测量记录"}`
              : clip.audioCheckStatus === "failed"
                ? `收尾音频检测失败；${clip.audioNote || "请重新执行音频检测"}`
                : clip.audioNote;
          const audioStatusColor = audioCheckVerified
            ? "var(--ios-green-text)"
            : audioCheckLegacy
              ? "var(--ios-label-2)"
              : "var(--ios-orange-text)";
          const audioStatusBackground = audioCheckVerified
            ? "var(--ios-green-tint)"
            : audioCheckLegacy
              ? "var(--ios-inset)"
              : "var(--ios-orange-tint)";
          const logicRisks = Array.from(
            new Set(
              [
                audioStatusRisk,
                clip.hookToBodyBridge?.riskNote
                  ? `前贴→正片：${clip.hookToBodyBridge.riskNote}`
                  : null,
                ...relayHops.map((hop) => {
                  if (hop.continuityStatus === "verified") return null;
                  const label = hop.continuityStatus === "failed" ? "连贯异常" : "证据不足";
                  const hopNo = Number.isFinite(hop.hopIndex) ? hop.hopIndex : 0;
                  const reason = hop.reason?.trim();
                  return `第 ${hopNo} 棒换源接力${label}${reason ? `：${reason}` : ""}`;
                }),
                ...clip.originality.warnings,
                ...relayTransitions.map(({ point }) =>
                  point?.compatible === false
                    ? point.incompatReason || "换源点被标记为不兼容，请人工试听复核"
                    : null,
                ),
                ...sourceRiskNotes,
                ...(clip.directorQuality?.notes ?? []),
              ].filter((note): note is string => Boolean(note)),
            ),
          );

          return (
            <article
              id={`muxi-mashup-card-${clip.no}`}
              key={`${session.sessionId}-${clip.no}`}
              onClick={() => setFocusedClipNo(clip.no)}
              className="ios-card p-4 space-y-3 transition-shadow"
              style={
                isFocused
                  ? { boxShadow: "0 0 0 2px var(--ios-blue-border), var(--ios-shadow-card-hover)" }
                  : undefined
              }
            >
              <div className="space-y-3">
                <div
                  data-testid="mashup-card-primary"
                  className="flex flex-col sm:flex-row items-start gap-3 min-w-0 w-full"
                >
                  {/* 3-frame preview strip (with live Hook Title overlay preview when enabled!) */}
                  <div className="flex items-center gap-1 shrink-0">
                    {[
                      { url: clip.openThumbDataUrl, alt: `第 ${clip.no} 条前贴画面`, isOpen: true },
                      { url: clip.spliceThumbDataUrl, alt: `第 ${clip.no} 条正片接点`, isOpen: false },
                      { url: clip.endThumbDataUrl, alt: `第 ${clip.no} 条收尾画面`, isOpen: false },
                    ].map((th, i) =>
                      th.url ? (
                        <div key={i} className="relative w-11 h-16 rounded-lg overflow-hidden border" style={{ borderColor: "var(--ios-separator)" }}>
                          <img
                            src={th.url}
                            alt={th.alt}
                            className="w-full h-full object-cover"
                          />
                          {th.isOpen && clip.dedupRecipe.enableHookTitleBanner && (
                            <span
                              className="pointer-events-none absolute top-1 inset-x-0.5 px-0.5 py-[1px] rounded text-[6.5px] leading-tight font-black text-center truncate"
                              style={
                                clip.dedupRecipe.hookTitleStyle === "alert_red"
                                  ? { background: "rgba(220,38,38,0.88)", color: "#fff" }
                                  : clip.dedupRecipe.hookTitleStyle === "news_white"
                                  ? { background: "rgba(255,255,255,0.94)", color: "#111827" }
                                  : clip.dedupRecipe.hookTitleStyle === "cinema_gold"
                                  ? { background: "rgba(17,24,39,0.8)", color: "#FDE68A" }
                                  : { background: "rgba(0,0,0,0.65)", color: "#FFE042" }
                              }
                            >
                              {(clip.dedupRecipe.hookTitleText || clip.title).slice(0, 8)}
                            </span>
                          )}
                        </div>
                      ) : null,
                    )}
                  </div>

                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[14px]">#{String(clip.no).padStart(2, "0")}</span>
                      <input
                        key={`${session.sessionId}-${clip.no}-${clip.title}`}
                        type="text"
                        disabled={sessionMutationBusy}
                        defaultValue={clip.title}
                        onBlur={(e) => {
                          if (e.target.value.trim() && e.target.value.trim() !== clip.title) {
                            void runUpdateClip(clip.no, { title: e.target.value.trim() });
                          }
                        }}
                        className="ios-input px-2 py-0.5 text-[12.5px] font-semibold w-52 select-text"
                      />
                      <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full" style={origBadgeStyle}>
                        {origBadge.text}
                      </span>
                      {relayBadge && (
                        <span
                          data-testid="mashup-relay-material-badge"
                          data-material-count={relayBadge.materialCount}
                          data-hop-count={relayBadge.hopCount}
                          className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap"
                          style={{
                            background:
                              relayBadge.kind === "multi_hop"
                                ? "var(--ios-ai-tint)"
                                : "var(--ios-blue-tint)",
                            color:
                              relayBadge.kind === "multi_hop"
                                ? "var(--ios-ai-text)"
                                : "var(--ios-blue-text)",
                          }}
                        >
                          {relayBadge.text}
                        </span>
                      )}
                      <span
                        className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                        style={
                          durOk
                            ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                            : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
                        }
                      >
                        <Clock size={10} />
                        <span>{fmtSec(clip.totalDurationSec)} {durOk ? "✓" : "⚠"}</span>
                      </span>
                      {clip.directorQuality && (
                        <span
                          className="text-[11px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                          style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
                        >
                          <Sparkles size={10} />
                          <span>导演 {clip.directorQuality.totalScore}</span>
                        </span>
                      )}
                      <span
                        className="text-[11px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                        style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                      >
                        <ShieldCheck size={10} />
                        <span>原创 {clip.originality.totalScore}</span>
                      </span>
                      <ClipHealthBadge
                        health={clip.health}
                        repairing={repairingClipNo === clip.no}
                        mutationBusy={sessionMutationBusy}
                        onRepair={
                          onRepairClipHealth
                            ? () => void runClipRepair(clip.no)
                            : undefined
                        }
                      />
                    </div>

                    <ClipHealthChecklist health={clip.health} />

                    {/* 始终可见的整体剧情与拼接逻辑：完整文本不再单行截断。 */}
                    <section
                      data-testid="mashup-logic-flow"
                      aria-label={`第 ${clip.no} 条整体视频逻辑`}
                      className="mt-2.5 rounded-xl border p-3 space-y-2.5"
                      style={{ borderColor: "var(--ios-separator)", background: "var(--ios-inset)" }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                          <span style={{ color: "var(--ios-label)" }}>整体逻辑 · 按播放顺序</span>
                          <span
                            className="px-2 py-0.5 rounded-full font-medium"
                            style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}
                          >
                            前贴 → 正片 → {relayTransitions.length > 0 ? `换源接力 ×${relayTransitions.length} → ` : ""}悬念尾
                            {outroSegments.length > 0 ? " → 片尾" : ""}
                          </span>
                        </div>
                        {clip.directorQuality && (
                          <div className="flex flex-wrap gap-1.5 text-[10px]">
                            <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}>
                              剧情衔接 {clip.directorQuality.narrativeCoherence}
                            </span>
                            <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}>
                              音画顺滑 {clip.directorQuality.avSmoothness}
                            </span>
                          </div>
                        )}
                      </div>

                      {clip.whyThisCombo && (
                        <p className="text-[11.5px] leading-relaxed whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label-2)" }}>
                          <strong style={{ color: "var(--ios-ai-text)" }}>组合逻辑：</strong>
                          {clip.whyThisCombo}
                        </p>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5 items-stretch">
                        <section
                          data-testid="mashup-flow-hook"
                          className="min-w-0 rounded-xl border p-2.5 space-y-2"
                          style={{ borderColor: "var(--ios-ai-tint)", background: "var(--ios-card)" }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <strong className="text-[11.5px]" style={{ color: "var(--ios-ai-text)" }}>01 · 前贴</strong>
                            <span
                              data-testid="mashup-hook-origin"
                              data-hook-kind={hookKind}
                              className="text-[10px] px-1.5 py-0.5 rounded-full break-words"
                              style={hookBadgeStyle}
                            >
                              {hookType}
                            </span>
                          </div>
                          {isOpeningFallback && (
                            <p className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-orange-text)" }}>
                              当前直接使用原片开场，不是独立前贴。
                            </p>
                          )}
                          <p
                            data-testid="mashup-hook-text"
                            className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text"
                            style={{ color: "var(--ios-label)" }}
                            title={clip.hookText}
                          >
                            「{clip.hookText || "未提供前贴台词"}」
                          </p>
                          <div className="space-y-1.5">
                            {hookSegments.map((seg, index) => (
                              <div key={`${seg.sourceId}-${index}`} className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                                <div className="font-mono font-semibold">来源 {formatSourceRange(seg)}</div>
                                <div>{seg.fileName}</div>
                              </div>
                            ))}
                          </div>
                          <p className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-3)" }}>
                            衔接正片：{clip.dedupRecipe.enableFlashTransition ? "0.12s 闪白转场" : "按切点直接转场"}
                            {clip.voiceoverFilePath ? " · 已叠加悬念配音" : ""}
                          </p>
                          {hookSelectionReason && (
                            <p className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-3)" }}>
                              选段依据：{hookSelectionReason}
                            </p>
                          )}
                        </section>

                        <section
                          data-testid="mashup-flow-body"
                          className="min-w-0 rounded-xl border p-2.5 space-y-2"
                          style={{ borderColor: "var(--ios-separator)", background: "var(--ios-card)" }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <strong className="text-[11.5px]" style={{ color: "var(--ios-blue-text)" }}>02 · 正片</strong>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}>
                              完整来源区间
                            </span>
                          </div>
                          <div
                            data-coherence-level={coherenceBadge?.level ?? undefined}
                            data-testid="mashup-hook-body-bridge"
                            className="rounded-xl border px-2.5 py-2 space-y-1.5"
                            style={{
                              borderColor: clip.hookToBodyBridge?.riskNote ? "var(--ios-orange-border)" : "var(--ios-separator)",
                              background: "var(--ios-card)",
                            }}
                          >
                            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                              <strong style={{ color: "var(--ios-label)" }}>前贴 → 正片</strong>
                              <span
                                data-testid="mashup-hook-body-relation"
                                className="px-2 py-0.5 rounded-full font-semibold break-words"
                                style={{
                                  background: clip.hookToBodyBridge?.riskNote ? "var(--ios-orange-tint)" : "var(--ios-blue-tint)",
                                  color: clip.hookToBodyBridge?.riskNote ? "var(--ios-orange-text)" : "var(--ios-blue-text)",
                                }}
                              >
                                {clip.hookToBodyBridge?.label || "旧会话 · 客观结构事实"}
                              </span>
                              {coherenceBadge && (
                                <span
                                  data-testid="mashup-coherence-badge"
                                  data-coherence-level={coherenceBadge.level}
                                  className="px-2 py-0.5 rounded-full font-bold whitespace-nowrap"
                                  style={coherenceBadgeStyle}
                                >
                                  {coherenceBadge.label}
                                </span>
                              )}
                            </div>
                            {clip.hookToBodyBridge && (clip.hookToBodyBridge.hookTailText?.trim() || clip.hookToBodyBridge.bodyLeadText?.trim()) ? (
                              <div
                                data-testid="mashup-coherence-lines"
                                className="rounded-lg px-2 py-1.5 space-y-1 text-[11px] leading-relaxed select-text"
                                style={{ background: "var(--ios-inset)" }}
                              >
                                {clip.hookToBodyBridge.hookTailText?.trim() && (
                                  <p className="whitespace-pre-wrap break-words" style={{ color: "var(--ios-label-2)" }}>
                                    <strong>前贴尾句：</strong>「{clip.hookToBodyBridge.hookTailText}」
                                  </p>
                                )}
                                {clip.hookToBodyBridge.hookTailText?.trim() && clip.hookToBodyBridge.bodyLeadText?.trim() && (
                                  <div className="text-[10px] font-bold leading-none" style={{ color: "var(--ios-label-3)" }}>↓</div>
                                )}
                                {clip.hookToBodyBridge.bodyLeadText?.trim() && (
                                  <p className="whitespace-pre-wrap break-words" style={{ color: "var(--ios-label)" }}>
                                    <strong style={{ color: "var(--ios-blue-text)" }}>正片 1 首句：</strong>「{clip.hookToBodyBridge.bodyLeadText}」
                                  </p>
                                )}
                              </div>
                            ) : !bridgeEvidenceText ? (
                              <p className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label-2)" }}>
                                <strong>衔接实况：</strong>
                                {clip.hookToBodyBridge?.detail || legacyHookToBodyDetail}
                              </p>
                            ) : null}
                            {bridgeEvidenceText && (
                              <p
                                data-testid="mashup-coherence-evidence"
                                className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text"
                                style={{ color: "var(--ios-label-2)" }}
                              >
                                <strong>
                                  {clip.hookToBodyBridge?.logicEvidence?.trim() ? "咬合依据：" : "衔接实况："}
                                </strong>
                                {bridgeEvidenceText}
                              </p>
                            )}
                            {clip.hookToBodyBridge?.riskNote && (
                              <div
                                data-testid="mashup-hook-bridge-risk"
                                className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words"
                                style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
                              >
                                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                                <span><strong>衔接风险：</strong>{clip.hookToBodyBridge.riskNote}</span>
                              </div>
                            )}
                          </div>
                          {bodyLeadText && !clip.hookToBodyBridge && (
                            <p
                              data-testid="mashup-body-lead"
                              className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text"
                              style={{ color: "var(--ios-label)" }}
                            >
                              <strong style={{ color: "var(--ios-blue-text)" }}>正片真实起句：</strong>
                              「{bodyLeadText}」
                            </p>
                          )}
                          {bodySegments.length > 0 ? (
                            <div className="space-y-2">
                              {bodySegments.map((seg, index) => (
                                <div key={`${seg.sourceId}-${index}`} className="rounded-lg px-2 py-1.5 space-y-1" style={{ background: "var(--ios-inset)" }}>
                                  <div className="text-[10.5px] font-mono font-semibold leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                                    {formatSourceRange(seg)}
                                  </div>
                                  <div className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-3)" }}>
                                    {seg.fileName}
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px]" style={{ color: "var(--ios-orange-text)" }}>当前方案未提供独立正片片段</p>
                          )}
                        </section>

                        <section
                          data-testid="mashup-flow-relay"
                          className="min-w-0 rounded-xl border p-2.5 space-y-2"
                          style={{ borderColor: "var(--ios-green-border)", background: "var(--ios-card)" }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <strong className="text-[11.5px]" style={{ color: "var(--ios-green-text)" }}>03 · 换源接力</strong>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}>
                              {relayHops.length > 0
                                ? `${relayHops.length} 棒接力`
                                : relayTransitions.length > 0
                                  ? `${relayTransitions.length} 次接力`
                                  : "无换源"}
                            </span>
                          </div>
                          {relayHops.length > 0 ? (
                            <div data-testid="mashup-relay-hops" className="space-y-2">
                              {relayHops.map((hop, idx) => {
                                const continuity = getRelayContinuityMeta(hop.continuityStatus);
                                const audioCorrText = formatAudioCorrPercent(hop.audioCorr);
                                const hopNo = hop.hopIndex;
                                const fromId = hop.fromSourceId || hop.fromFileName || "上一源";
                                const toId = hop.toSourceId || hop.toFileName || "下一源";
                                const outText = hop.outLineText?.trim() || "";
                                const inText = hop.inLineText?.trim() || "";
                                const matchedText = hop.matchedText?.trim() || "";
                                const reasonText = hop.reason?.trim() || "";
                                return (
                                  <div
                                    key={`${hop.hopIndex}-${idx}`}
                                    data-testid={`mashup-relay-hop-${hopNo}`}
                                    data-continuity-status={hop.continuityStatus}
                                    className="rounded-lg px-2 py-2 space-y-1.5"
                                    style={{ background: "var(--ios-inset)" }}
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                                      <div
                                        data-testid="mashup-relay-hop-title"
                                        className="text-[10.5px] font-mono font-bold leading-relaxed break-words"
                                        style={{ color: "var(--ios-green-text)" }}
                                      >
                                        第 {hopNo} 棒 · 正片{hopNo}({fromId}) → 正片{hopNo + 1}({toId})
                                      </div>
                                      <span
                                        data-testid="mashup-relay-hop-continuity"
                                        className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold whitespace-nowrap"
                                        style={{ background: continuity.background, color: continuity.color }}
                                      >
                                        {continuity.label}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                                      <span className="font-mono font-semibold tabular-nums">
                                        切出/切入 {formatRelayHopSec(hop.cutOutSec)} → {formatRelayHopSec(hop.cutInSec)}
                                      </span>
                                      {audioCorrText && (
                                        <span
                                          data-testid="mashup-relay-hop-audio"
                                          className="px-1.5 py-0.5 rounded-full font-semibold"
                                          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                                        >
                                          {audioCorrText}
                                        </span>
                                      )}
                                    </div>
                                    <div className="space-y-1 text-[11px] leading-relaxed">
                                      <p
                                        data-testid="mashup-relay-hop-outline"
                                        className="whitespace-pre-wrap break-words select-text"
                                        style={{ color: "var(--ios-label-2)" }}
                                      >
                                        <strong>交棒句（第 {hopNo} 句）：</strong>
                                        「{outText || "无字幕记录"}」
                                      </p>
                                      <p
                                        data-testid="mashup-relay-hop-inline"
                                        className="whitespace-pre-wrap break-words select-text"
                                        style={{ color: "var(--ios-label)" }}
                                      >
                                        <strong style={{ color: "var(--ios-blue-text)" }}>接棒句（第 {hopNo + 1} 句）：</strong>
                                        「{inText || "无字幕记录"}」
                                      </p>
                                      {matchedText && (
                                        <p className="whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label-2)" }}>
                                          <strong>匹配台词：</strong>「{matchedText}」
                                        </p>
                                      )}
                                      {reasonText && (
                                        <p
                                          data-testid="mashup-relay-hop-reason"
                                          className="whitespace-pre-wrap break-words"
                                          style={{ color: "var(--ios-label-3)" }}
                                        >
                                          判定依据：{reasonText}
                                        </p>
                                      )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <button
                                        type="button"
                                        data-testid={`mashup-relay-hop-listen-${hopNo}`}
                                        onClick={() =>
                                          void triggerRelayHopPreview(onPreviewAudio, clip.no, hopNo)
                                        }
                                        className="ios-btn-glass px-2 py-0.5 text-[10.5px] font-semibold flex items-center gap-1"
                                        title={`试听第 ${hopNo} 棒换源接点：上一源尾 2.5s → 接力源头 2.5s`}
                                      >
                                        <Volume2 size={10} />
                                        <span>听第 {hopNo} 棒</span>
                                      </button>
                                      <button
                                        type="button"
                                        data-testid={`mashup-relay-hop-watch-${hopNo}`}
                                        disabled={loadingVideoPreview}
                                        onClick={() =>
                                          void triggerRelayHopPreview(onPreviewVideo, clip.no, hopNo)
                                        }
                                        className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold flex items-center gap-1 disabled:opacity-50"
                                        title={`试看第 ${hopNo} 棒换源接点：5 秒真实音画`}
                                      >
                                        <Film size={10} />
                                        <span>看第 {hopNo} 棒</span>
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : relayTransitions.length > 0 ? (
                            <div className="space-y-2">
                              {relayTransitions.map(({ seg, previous, point }, index) => (
                                <div key={`${seg.sourceId}-${index}`} className="rounded-lg px-2 py-1.5 space-y-1.5" style={{ background: "var(--ios-inset)" }}>
                                  <div className="text-[10.5px] font-mono font-semibold leading-relaxed break-words" style={{ color: "var(--ios-green-text)" }}>
                                    来源 {formatSourceRange(seg)}
                                  </div>
                                  <div className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                                    衔接方式：{previous ? `${previous.sourceId} → ${seg.sourceId}` : "接续前段"}；
                                    {point?.matchedText ? "按对齐台词与静音换源" : "按已记录时间码直接换源"}
                                    {point?.nearSceneCut ? " · 靠近场景切点" : ""}
                                  </div>
                                  {point?.matchedText && (
                                    <p className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label)" }}>
                                      对齐台词：「{point.matchedText}」
                                    </p>
                                  )}
                                  {point && (
                                    <div className="text-[10px] leading-relaxed break-words" style={{ color: point.compatible === false ? "var(--ios-orange-text)" : "var(--ios-label-3)" }}>
                                      接点静音 {point.postSilenceSec.toFixed(2)}s · {point.compatible === false ? "需人工复核" : "兼容"}
                                      {point.audioCorr !== undefined
                                        ? ` · 音频相关性 ${point.audioCorr.toFixed(2)}`
                                        : " · 音频相关性未实测"}
                                      {point.incompatReason ? ` · ${point.incompatReason}` : ""}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px] leading-relaxed" style={{ color: "var(--ios-label-3)" }}>
                              本条没有换源接力，正片连续播放至悬念尾。
                            </p>
                          )}
                        </section>

                        <section
                          data-testid="mashup-flow-ending"
                          className="min-w-0 rounded-xl border p-2.5 space-y-2"
                          style={{ borderColor: audioCheckVerified ? "var(--ios-green-border)" : audioCheckLegacy ? "var(--ios-separator)" : "var(--ios-orange-border)", background: "var(--ios-card)" }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <strong className="text-[11.5px]" style={{ color: audioStatusColor }}>
                              04 · 悬念尾
                            </strong>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: audioStatusBackground, color: audioStatusColor }}>
                              {audioStatusLabel}
                            </span>
                          </div>
                          {endingHook && endingHookBadge ? (
                            <div
                              data-testid="mashup-ending-hook"
                              data-hook-strength={endingHook.strength}
                              className="space-y-1.5"
                            >
                              <span
                                data-testid="mashup-ending-hook-badge"
                                className="inline-block text-[10px] px-2 py-0.5 rounded-full font-bold break-words"
                                style={endingHookBadgeStyle}
                              >
                                {endingHookBadge.text}
                              </span>
                              {endingHookPreLine && (
                                <p
                                  data-testid="mashup-ending-preline"
                                  className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text"
                                  style={{ color: "var(--ios-label-2)" }}
                                  title={endingHookPreLine}
                                >
                                  铺垫句：「{endingHookPreLine}」
                                </p>
                              )}
                              <p
                                data-testid="mashup-end-text"
                                className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text font-semibold"
                                style={{ color: "var(--ios-label)" }}
                                title={endingHookEndLine || clip.endText}
                              >
                                戛然而止钩子句：「{endingHookEndLine || clip.endText || "未提供悬念尾台词"}」
                              </p>
                              {endingHookReason && (
                                <p
                                  data-testid="mashup-ending-hook-reason"
                                  className="text-[10.5px] leading-relaxed whitespace-pre-wrap break-words"
                                  style={{ color: "var(--ios-label-3)" }}
                                >
                                  钩子依据：{endingHookReason}
                                </p>
                              )}
                              {endingHookWeakWithAlternatives && (
                                <div
                                  data-testid="mashup-ending-hook-switch-hint"
                                  className="rounded-lg px-2 py-1.5 text-[10.5px] leading-relaxed break-words"
                                  style={{
                                    background: "var(--ios-orange-tint)",
                                    color: "var(--ios-orange-text)",
                                  }}
                                >
                                  当前收尾偏平淡，可点击下方「换悬念尾 & 导演判词」中已有 {clip.candidateEndings?.length} 个高分备选钩子尾直接切换。
                                </div>
                              )}
                            </div>
                          ) : (
                            <p
                              data-testid="mashup-end-text"
                              className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text"
                              style={{ color: "var(--ios-label)" }}
                              title={clip.endText}
                            >
                              「{clip.endText || "未提供悬念尾台词"}」
                            </p>
                          )}
                          {lastBodySegment && (
                            <div className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                              收尾来源 {lastBodySegment.sourceId} · 截止 {lastBodySegment.trimEndSec.toFixed(1)}s
                            </div>
                          )}
                          <p className="text-[10.5px] leading-relaxed break-words" style={{ color: audioStatusColor }}>
                            收尾方式：{audioStatusExplanation}
                          </p>
                        </section>
                      </div>

                      {outroSegments.length > 0 && (
                        <div className="rounded-lg px-2.5 py-2 text-[10.5px] leading-relaxed break-words" style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}>
                          <strong>片尾衔接：</strong>
                          {outroSegments.map((seg) => `${seg.sourceId} (${seg.trimStartSec.toFixed(1)}–${seg.trimEndSec.toFixed(1)}s) · ${seg.fileName}`).join("；")}
                          ，位于悬念尾之后，不计入正片剧情。
                        </div>
                      )}

                      <div
                        className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-[10.5px] leading-relaxed"
                        style={{
                          background: logicRisks.length > 0 ? "var(--ios-orange-tint)" : "var(--ios-green-tint)",
                          color: logicRisks.length > 0 ? "var(--ios-orange-text)" : "var(--ios-green-text)",
                        }}
                      >
                        {logicRisks.length > 0 ? <AlertTriangle size={12} className="mt-0.5 shrink-0" /> : <ShieldCheck size={12} className="mt-0.5 shrink-0" />}
                        <div className="min-w-0 space-y-1 break-words">
                          <strong>{logicRisks.length > 0 ? "风险提示与人工复核：" : "衔接复核："}</strong>
                          {logicRisks.length > 0 ? (
                            logicRisks.map((note, index) => <div key={`${index}-${note}`}>• {note}</div>)
                          ) : (
                            <span>当前未记录换源、原创或收尾风险，仍建议用下方音画试看确认实际衔接。</span>
                          )}
                        </div>
                      </div>
                    </section>
                  </div>
                </div>

                {/* Quick actions */}
                <div
                  data-testid="mashup-card-actions"
                  className="flex items-center justify-end gap-1.5 w-full flex-wrap"
                >
                  <button
                    type="button"
                    disabled={sessionMutationBusy}
                    onClick={() => toggleLockClip(clip.no)}
                    className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1"
                    style={
                      lockedClipNos.includes(clip.no)
                        ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                        : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                    }
                    title={
                      lockedClipNos.includes(clip.no)
                        ? "已锁定：点击「仅重排未锁定」时原样保留此条"
                        : "锁定满意混剪条目，重审时仅重排其余条目"
                    }
                  >
                    {lockedClipNos.includes(clip.no) ? <Lock size={11} /> : <Unlock size={11} />}
                    <span>{lockedClipNos.includes(clip.no) ? "已锁定" : "锁定"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={loadingVideoPreview}
                    onClick={() => void onPreviewVideo(clip.no, "hook_splice")}
                    className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                    title="5 秒真实音画无缝试看（含去黑边与微缩放）：前贴最后 2.5s → 正片前 2.5s"
                  >
                    <Film size={11} />
                    <span>看前贴衔接</span>
                  </button>
                  {clip.midSpliceCount > 0 && (
                    <button
                      type="button"
                      disabled={loadingVideoPreview}
                      onClick={() =>
                        relayHops.length >= 2
                          ? void onPreviewVideo(clip.no, "mid_splice", 1)
                          : void onPreviewVideo(clip.no, "mid_splice")
                      }
                      className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                      title={
                        relayHops.length >= 2
                          ? "5 秒真实音画无缝试看：第 1 棒 正片1尾 2.5s → 正片2头 2.5s（其余棒见换源接力卡）"
                          : "5 秒真实音画无缝试看：主源尾 2.5s → 接力源头 2.5s"
                      }
                    >
                      <Film size={11} />
                      <span>{relayHops.length >= 2 ? "看第 1 棒" : "看换源衔接"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={loadingVideoPreview}
                    onClick={() => void onPreviewVideo(clip.no, "end")}
                    className="ios-btn-glass px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-50"
                    title="试看悬念收尾最后 4.5s 真实画面与声音"
                  >
                    <Film size={11} />
                    <span>看悬念尾</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onPreviewAudio(clip.no, "hook_splice")}
                    className="ios-btn-glass px-2.5 py-1 text-[11px] flex items-center gap-1"
                    title="快速纯音频试听：前贴最后 2.5s → 正片前 2.5s"
                  >
                    <Volume2 size={11} />
                    <span>听音频</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleExpand(clip.no)}
                    className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold"
                  >
                    {expanded ? "收起详情" : "换悬念尾 & 导演判词"}
                  </button>
                  <button
                    type="button"
                    disabled={sessionMutationBusy}
                    onClick={() => void runUpdateClip(clip.no, { deleteClip: true })}
                    className="p-1.5 rounded-lg"
                    style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
                    title={`删除第 ${clip.no} 条`}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>

              {/* Expanded controls + 1-click Cliffhanger Switcher + AI Rationale + Dual Scorecard */}
              {expanded && (
                <fieldset
                  disabled={sessionMutationBusy}
                  className="pt-3 border-t space-y-3 min-w-0"
                  style={{ borderColor: "var(--ios-separator)" }}
                >
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-[11.5px]">
                    <label className="space-y-1">
                      <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>更换前贴源</span>
                      <select
                        value={clip.hookSourceId}
                        onChange={(e) => void runUpdateClip(clip.no, { hookSourceId: e.target.value })}
                        className="ios-input w-full px-2 py-1 text-[11.5px]"
                      >
                        {activeSources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.id} · {s.fileName.slice(0, 26)} ({s.hookEndSec.toFixed(1)}s)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>更换主体正片源</span>
                      <select
                        value={clip.bodySourceIds[0] || ""}
                        onChange={(e) => void runUpdateClip(clip.no, { bodySourceId: e.target.value })}
                        className="ios-input w-full px-2 py-1 text-[11.5px]"
                      >
                        {activeSources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.id} · {s.fileName.slice(0, 26)} ({s.qualityScore}分 · {fmtSec(s.usableBodySec)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>单条去重配方</span>
                      <select
                        value={clip.dedupRecipe.speedRatio === 1.0 && clip.dedupRecipe.zoomRatio === 1.0 ? "hook_swap" : "deep_remix"}
                        onChange={(e) =>
                          void runUpdateClip(clip.no, { depthMode: e.target.value as MashupDepthMode })
                        }
                        className="ios-input w-full px-2 py-1 text-[11.5px]"
                      >
                        <option value="deep_remix">深度去重（保调微变速+101–103%微缩放+色域）</option>
                        <option value="hook_swap">极速原画（1.00x 原速原画）</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>单条片尾选择</span>
                      <select
                        value={clip.outroId ?? "__NONE__"}
                        onChange={(e) =>
                          void runUpdateClip(clip.no, {
                            outroId: e.target.value === "__NONE__" ? null : e.target.value,
                          })
                        }
                        className="ios-input w-full px-2 py-1 text-[11.5px]"
                      >
                        <option value="__NONE__">本条不使用片尾</option>
                        {session.outros.map((o) => (
                          <option key={o.id} value={o.id}>
                            [{o.width >= o.height ? "横" : "竖"}] {o.fileName.slice(0, 22)} ({o.durationSec.toFixed(1)}s)
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Per-clip user volume gain slider (-6 dB ~ +6 dB, live 60fps readout) */}
                  <VolumeGainSlider
                    valueDb={clip.userVolumeGainDb ?? 0}
                    ariaLabel={`第 ${clip.no} 条人声音量调节`}
                    onCommit={(nextDb) => void runUpdateClip(clip.no, { userVolumeGainDb: nextDb })}
                  />

                  {/* v1.2 Deep Originality, Hook Polish & Auto-Ducking BGM Bar */}
                  <div className="ios-subcard px-3 py-2.5 space-y-2 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold flex items-center gap-1" style={{ color: "var(--ios-label-2)" }}>
                        <Zap size={12} style={{ color: "var(--ios-ai-text)" }} />
                        <span>深度过原创 & 前贴精修 & 情绪 BGM</span>
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void runUpdateClip(clip.no, { hookTrimDeltaSec: -0.5 })}
                          className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-medium"
                          title="前贴结尾缩短 0.5 秒"
                        >
                          前贴 -0.5s
                        </button>
                        <button
                          type="button"
                          onClick={() => void runUpdateClip(clip.no, { hookTrimDeltaSec: 0.5 })}
                          className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-medium"
                          title="前贴结尾延长 0.5 秒"
                        >
                          前贴 +0.5s
                        </button>
                        <button
                          type="button"
                          onClick={() => void runUpdateClip(clip.no, { mineHookFromBody: true })}
                          className="ios-btn-tinted ios-press px-2.5 py-0.5 text-[10.5px] font-semibold flex items-center gap-1"
                          title="放弃当前前贴，自动从正片中后段反挖 5.5s 最强高潮倒叙作前贴（自动开启闪白转场）"
                        >
                          <Scissors size={10} />
                          <span>正片反挖高潮前贴</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void runUpdateClip(clip.no, {
                            enableSmartFrameDrop: !clip.dedupRecipe.enableSmartFrameDrop,
                          })
                        }
                        className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold transition-all"
                        style={
                          clip.dedupRecipe.enableSmartFrameDrop
                            ? { background: "var(--ios-blue)", color: "#fff" }
                            : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                        }
                        title="每 17 帧智能抽 1 帧并平滑重建时间轴，肉眼无感卡顿但大幅提升过原创率"
                      >
                        {clip.dedupRecipe.enableSmartFrameDrop ? "✓ 智能抽帧" : "+ 智能抽帧"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void runUpdateClip(clip.no, {
                            enableFlashTransition: !clip.dedupRecipe.enableFlashTransition,
                          })
                        }
                        className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold transition-all"
                        style={
                          clip.dedupRecipe.enableFlashTransition
                            ? { background: "var(--ios-ai-text)", color: "#fff" }
                            : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                        }
                        title="在前贴→正片切点加 0.12s 柔和闪白转场"
                      >
                        {clip.dedupRecipe.enableFlashTransition ? "✓ 闪白转场" : "+ 闪白转场"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void runUpdateClip(clip.no, {
                            enableHookTitleBanner: !clip.dedupRecipe.enableHookTitleBanner,
                          })
                        }
                        className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1 transition-all"
                        style={
                          clip.dedupRecipe.enableHookTitleBanner
                            ? { background: "var(--ios-orange)", color: "#fff" }
                            : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                        }
                        title="前 3 秒顶部安全区显示黄字黑描边爆点钩子标题（MP4 烧录 + 剪映可编辑文字轨）"
                      >
                        <Type size={10} />
                        <span>
                          {clip.dedupRecipe.enableHookTitleBanner ? "✓ 前3秒钩子大字" : "+ 前3秒钩子大字"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const p = await window.muxi.pickFile("选择情绪 BGM 音频（自动人声闪避）", [
                            "mp3",
                            "wav",
                            "m4a",
                            "aac",
                          ]);
                          if (p) void runUpdateClip(clip.no, { bgmFilePath: p });
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1 transition-all"
                        style={
                          clip.bgmFilePath
                            ? { background: "var(--ios-green)", color: "#fff" }
                            : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                        }
                        title="铺设背景音乐并开启自动人声闪避（说话自动压低，停顿烘托悬念，MP4 与剪映同步）"
                      >
                        <Music size={10} />
                        <span className="max-w-[140px] truncate">
                          {clip.bgmFilePath
                            ? `BGM: ${clip.bgmFilePath.split(/[/\\]/).pop()}`
                            : "+ 情绪 BGM(自动闪避)"}
                        </span>
                      </button>

                      {clip.bgmFilePath && (
                        <button
                          type="button"
                          onClick={() => void runUpdateClip(clip.no, { bgmFilePath: null })}
                          className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
                        >
                          清除 BGM
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setWaveformTarget((prev) =>
                            prev?.clipNo === clip.no && prev.target === "hook_end"
                              ? null
                              : { clipNo: clip.no, target: "hook_end" },
                          )
                        }
                        className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1"
                        style={
                          waveformTarget?.clipNo === clip.no && waveformTarget.target === "hook_end"
                            ? { background: "var(--ios-blue)", color: "#fff" }
                            : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                        }
                        title="用真实音频波形 0.02s 级精修前贴结尾"
                      >
                        <Waves size={10} />
                        <span>前贴尾波形</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setWaveformTarget((prev) =>
                            prev?.clipNo === clip.no && prev.target === "end"
                              ? null
                              : { clipNo: clip.no, target: "end" },
                          )
                        }
                        className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1"
                        style={
                          waveformTarget?.clipNo === clip.no && waveformTarget.target === "end"
                            ? { background: "var(--ios-green)", color: "#fff" }
                            : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                        }
                        title="用真实音频波形 0.02s 级精修悬念结尾落点"
                      >
                        <Waves size={10} />
                        <span>悬念尾波形</span>
                      </button>
                    </div>

                    {/* v2.0 4-Preset Hook Title Style + Custom Text */}
                    {clip.dedupRecipe.enableHookTitleBanner && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t" style={{ borderColor: "var(--ios-separator)" }}>
                        <span className="font-semibold" style={{ color: "var(--ios-label-2)" }}>
                          钩子花字预设：
                        </span>
                        {(
                          [
                            { id: "viral_yellow", label: "黄黑爆款" },
                            { id: "alert_red", label: "红白警报" },
                            { id: "news_white", label: "新闻白底" },
                            { id: "cinema_gold", label: "电影金字" },
                          ] as const
                        ).map((st) => {
                          const active = (clip.dedupRecipe.hookTitleStyle ?? "viral_yellow") === st.id;
                          return (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() => void runUpdateClip(clip.no, { hookTitleStyle: st.id })}
                              className="ios-press px-2 py-0.5 rounded-md text-[10.5px] font-semibold"
                              style={
                                active
                                  ? { background: "var(--ios-orange)", color: "#fff" }
                                  : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                              }
                            >
                              {st.label}
                            </button>
                          );
                        })}
                        <input
                          key={`ht-${clip.no}-${clip.dedupRecipe.hookTitleText ?? ""}`}
                          type="text"
                          defaultValue={clip.dedupRecipe.hookTitleText ?? clip.title}
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v && v !== (clip.dedupRecipe.hookTitleText ?? clip.title)) {
                              void runUpdateClip(clip.no, { hookTitleText: v });
                            }
                          }}
                          placeholder="输入前 3 秒大字文案（最多 22 字）"
                          className="ios-input flex-1 min-w-[160px] px-2 py-0.5 text-[11px] select-text"
                        />
                      </div>
                    )}

                    {/* v2.0 3-Second AI Suspense Hook Voiceover Synthesizer */}
                    {onSynthesizeVoiceover && (
                      <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t" style={{ borderColor: "var(--ios-separator)" }}>
                        <span className="font-semibold flex items-center gap-1" style={{ color: "var(--ios-label-2)" }}>
                          <Mic size={11} style={{ color: "var(--ios-ai-text)" }} />
                          <span>3秒悬念配音前贴：</span>
                        </span>
                        <input
                          type="text"
                          value={
                            voDraftByClip[clip.no] ??
                            clip.voiceoverText ??
                            (clip.hookText?.slice(0, 28) || clip.title)
                          }
                          onChange={(e) =>
                            setVoDraftByClip((prev) => ({ ...prev, [clip.no]: e.target.value }))
                          }
                          placeholder="输入 3 秒悬念解说台词（适合无台词高潮片段）"
                          className="ios-input flex-1 min-w-[180px] px-2 py-0.5 text-[11px] select-text"
                        />
                        <select
                          value={voRateByClip[clip.no] ?? 1.15}
                          onChange={(e) =>
                            setVoRateByClip((prev) => ({ ...prev, [clip.no]: Number(e.target.value) }))
                          }
                          className="ios-input px-1.5 py-0.5 text-[10.5px]"
                        >
                          <option value={1.0}>1.0x 正常</option>
                          <option value={1.15}>1.15x 爽剧快节奏</option>
                          <option value={1.25}>1.25x 极速解说</option>
                        </select>
                        <button
                          type="button"
                          disabled={voBusyClip === clip.no}
                          onClick={async () => {
                            const line = (
                              voDraftByClip[clip.no] ??
                              clip.voiceoverText ??
                              clip.hookText?.slice(0, 28) ??
                              clip.title
                            ).trim();
                            if (line.length < 2) {
                              onToast?.("请先输入至少 2 个字的悬念解说文案", "warn");
                              return;
                            }
                            setVoBusyClip(clip.no);
                            try {
                              const res = await runSingleMutation(
                                () => onSynthesizeVoiceover(
                                  clip.no,
                                  line,
                                  voRateByClip[clip.no] ?? 1.15,
                                ),
                                `合成第 ${clip.no} 条配音`,
                              );
                              if (res) {
                                setVoAudioPreviewByClip((prev) => ({
                                  ...prev,
                                  [clip.no]: res.audioDataUrl,
                                }));
                                onToast?.(
                                  `已合成 ${res.durationSec.toFixed(1)}s 悬念配音前贴（MP4 自动压低原声 + 剪映独立配音轨）`,
                                  "success",
                                );
                              }
                            } catch (err) {
                              onToast?.(err instanceof Error ? err.message : String(err), "warn");
                            } finally {
                              setVoBusyClip(null);
                            }
                          }}
                          className="ios-btn-tinted ios-press px-2.5 py-0.5 text-[10.5px] font-semibold flex items-center gap-1 disabled:opacity-40"
                        >
                          {voBusyClip === clip.no ? <Loader2 size={10} className="animate-spin" /> : <Mic size={10} />}
                          <span>{voBusyClip === clip.no ? "合成中…" : clip.voiceoverFilePath ? "重新合成" : "生成配音"}</span>
                        </button>
                        {clip.voiceoverFilePath && (
                          <button
                            type="button"
                            onClick={() => void runUpdateClip(clip.no, { voiceoverFilePath: null })}
                            className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
                          >
                            清除配音
                          </button>
                        )}
                        {voAudioPreviewByClip[clip.no] && (
                          <audio
                            controls
                            src={voAudioPreviewByClip[clip.no]}
                            className="h-6 max-w-[180px]"
                          />
                        )}
                      </div>
                    )}
                  </div>

                  {/* v2.0 Interactive PCM Waveform Trim Bar */}
                  {waveformTarget?.clipNo === clip.no && (
                    <WaveformTrimBar
                      sessionId={session.sessionId}
                      workflowKind="mashup"
                      clipNo={clip.no}
                      target={waveformTarget.target}
                      label={waveformTarget.target === "hook_end" ? `第 ${clip.no} 条 · 前贴结尾` : `第 ${clip.no} 条 · 悬念结尾`}
                      onApplySec={async (nextSec) => {
                        if (waveformTarget.target === "hook_end") {
                          const hSeg = clip.segments[0];
                          if (hSeg) {
                            await runUpdateClip(clip.no, {
                              hookTrimDeltaSec: Math.round((nextSec - hSeg.trimEndSec) * 100) / 100,
                            });
                          }
                        } else {
                          const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
                          await runUpdateClip(clip.no, {
                            customEndSourceId: lastBody?.sourceId,
                            customEndSec: nextSec,
                          });
                        }
                      }}
                      onClose={() => setWaveformTarget(null)}
                    />
                  )}

                  {/* 1-Click Candidate Cliffhanger Ending Switcher */}
                  {clip.candidateEndings && clip.candidateEndings.length > 1 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                        一键切换悬念断崖结尾（同步精确调节本条最终时长）：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {clip.candidateEndings.map((ce, idx) => {
                          const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
                          const isCurrent =
                            lastBody &&
                            lastBody.sourceId === ce.sourceId &&
                            Math.abs(lastBody.trimEndSec - ce.endSec) < 1.2;
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() =>
                                void runUpdateClip(clip.no, {
                                  customEndSourceId: ce.sourceId,
                                  customEndSec: ce.endSec,
                                })
                              }
                              className="ios-press px-2.5 py-1 rounded-xl text-[11px] text-left transition-all"
                              style={
                                isCurrent
                                  ? {
                                      background: "var(--ios-blue-tint)",
                                      color: "var(--ios-blue-text)",
                                      boxShadow: "inset 0 0 0 1px var(--ios-blue)",
                                    }
                                  : {
                                      background: "var(--ios-inset)",
                                      color: "var(--ios-label-2)",
                                    }
                              }
                            >
                              <span className="font-mono font-semibold">{fmtSec(ce.resultingTotalSec)}</span>
                              <span className="mx-1 opacity-50">|</span>
                              <span>「{ce.text.slice(0, 18)}」</span>
                              <span className="ml-1 opacity-70">({ce.score}分)</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {hasDirectorReview && (
                    <div data-testid="mashup-director-review" className="ios-subcard p-3 text-[11.5px] space-y-1.5">
                      {clip.whyThisCombo && (
                        <div className="whitespace-pre-wrap break-words">
                          <strong style={{ color: "var(--ios-ai-text)" }}>导演组合判词：</strong>
                          <span>{clip.whyThisCombo}</span>
                        </div>
                      )}
                      {clip.criticNote && (
                        <div className="whitespace-pre-wrap break-words" style={{ color: "var(--ios-green-text)" }}>
                          <strong>Critic 终审：</strong>
                          <span>{clip.criticNote}</span>
                        </div>
                      )}
                      {rejectedComboNotes.length > 0 && (
                        <div data-testid="mashup-rejected-combos" className="space-y-1">
                          <strong style={{ color: "var(--ios-label-2)" }}>真实对比淘汰：</strong>
                          {rejectedComboNotes.map((rej, i) => (
                            <div key={i} className="text-[11px] whitespace-pre-wrap break-words" style={{ color: "var(--ios-label-3)" }}>
                              • 淘汰对比 {rej.label}：{rej.whyWeaker}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Originality & Director scorecard breakdown */}
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                    {clip.originality.breakdown.map((b, i) => (
                      <div key={i} className="ios-subcard px-2.5 py-1.5 text-[11px]">
                        <div className="flex items-center justify-between font-semibold">
                          <span>{b.label}</span>
                          <span className="tabular-nums">{b.score}/{b.maxScore}</span>
                        </div>
                        <div className="text-[10.5px] mt-0.5" style={{ color: "var(--ios-label-3)" }}>
                          {b.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                </fieldset>
              )}
            </article>
          );
        })}
      </div>
      <MashupVideoPreviewModal
        videoPreview={videoPreview}
        onClose={onCloseVideoPreview}
      />
    </div>
  );
}
