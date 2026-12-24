import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock,
  FileText,
  Film,
  Loader2,
  Lock,
  Mic,
  Music,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Unlock,
  Volume2,
  Waves,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type {
  HookTitleStyle,
  MashupAiQualityMode,
  MashupDepthMode,
  MashupPlanSessionDto,
  PreviewClipVideoResultDto,
  SynthesizeHookVoiceoverResultDto,
} from "../../../shared/duanju-ipc";
import type { ToastTone } from "./ToastHost";
import { VolumeGainSlider } from "./VolumeGainSlider";
import { WaveformTrimBar } from "./WaveformTrimBar";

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
    },
  ) => Promise<void>;
  onBatchUpdateClips?: (patch: {
    userVolumeGainDb?: number;
    enableSmartFrameDrop?: boolean;
    enableFlashTransition?: boolean;
    enableHookTitleBanner?: boolean;
    hookTitleStyle?: HookTitleStyle;
    bgmFilePath?: string | null;
    bgmVolumeDb?: number;
  }) => Promise<void>;
  onSynthesizeVoiceover?: (
    clipNo: number,
    text: string,
    rate?: number,
  ) => Promise<SynthesizeHookVoiceoverResultDto | null>;
  onPreviewAudio: (clipNo: number, part: "hook_splice" | "mid_splice" | "end") => Promise<void>;
  onPreviewVideo: (clipNo: number, part: "hook_splice" | "mid_splice" | "end") => Promise<void>;
  onCloseVideoPreview: () => void;
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function originLabel(origin?: string): { text: string; tone: "ai" | "green" | "orange" | "blue" } {
  if (origin === "ai_vision_director") return { text: "视觉+文本导演", tone: "ai" };
  if (origin === "ai_director") return { text: "AI 导演", tone: "ai" };
  if (origin === "critic_repaired") return { text: "Critic 终审优化", tone: "green" };
  if (origin === "user_edited") return { text: "人工精修", tone: "blue" };
  return { text: "离线规则降级", tone: "orange" };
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
  const [filterMode, setFilterMode] = useState<"all" | "locked" | "unlocked" | "attention">("all");
  const [focusedClipNo, setFocusedClipNo] = useState<number | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  const visibleClips = session.clips.filter((clip) => {
    if (filterMode === "locked" && !lockedClipNos.includes(clip.no)) return false;
    if (filterMode === "unlocked" && lockedClipNos.includes(clip.no)) return false;
    if (filterMode === "attention" && clip.durationCompliant !== false && clip.audioCheckOk) return false;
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
      } else if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey && focusedClipNo !== null) {
        e.preventDefault();
        toggleLockClip(focusedClipNo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoPreview, visibleClips, focusedClipNo]);

  const runBatchPatch = async (
    label: string,
    patch: Parameters<NonNullable<MashupStep2ReviewProps["onBatchUpdateClips"]>>[0],
  ) => {
    if (!onBatchUpdateClips || batchBusy) return;
    setBatchBusy(true);
    try {
      await onBatchUpdateClips(patch);
      onToast?.(`${label}（已同步应用到全部 ${session.clips.length} 条）`, "success");
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : String(err), "warn");
    } finally {
      setBatchBusy(false);
    }
  };

  useEffect(() => {
    setLockedClipNos(session.clips.filter((c) => c.locked).map((c) => c.no));
  }, [session.sessionId, session.clips]);

  const toggleLockClip = (no: number) =>
    setLockedClipNos((prev) => (prev.includes(no) ? prev.filter((x) => x !== no) : [...prev, no]));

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

  const activeSources = session.sources.filter((s) => !s.isDuplicateOfId);
  const toggleExpand = (no: number) =>
    setExpandedClipNos((prev) =>
      prev.includes(no) ? prev.filter((x) => x !== no) : [...prev, no],
    );

  const durViolations = session.validation.durationViolations ?? 0;

  return (
    <div className="space-y-5 ios-page-enter" data-testid="mashup-step2">
      {/* Top summary bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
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
              唯一结尾 {session.validation.uniqueEndings ?? session.clips.length}/{session.clips.length}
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
            {(session.avoidedPublishedCount ?? 0) > 0 && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
              >
                <ShieldCheck size={11} />
                <span>二刷防撞库：已避让历史 {session.avoidedPublishedCount} 条</span>
                <button
                  type="button"
                  disabled={clearingFp}
                  onClick={() => void handleResetFingerprints()}
                  className="underline ml-1 hover:opacity-80 disabled:opacity-40"
                >
                  {clearingFp ? "清空中…" : "重置"}
                </button>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onBackToStep1}
            className="ios-btn-glass ios-press px-3 py-1.5 text-[12px] font-medium flex items-center gap-1"
          >
            <ArrowLeft size={13} />
            <span>返回修改参数</span>
          </button>
          <button
            type="button"
            disabled={rerunningAi || (lockedClipNos.length > 0 && unlockedCount === 0)}
            onClick={() => void onRerunAi(rerunMode, lockedClipNos)}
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
            onClick={onNextToStep3}
            className="ios-btn-primary ios-press px-5 py-1.5 text-[12.5px] font-semibold flex items-center gap-1.5"
          >
            <span>下一步：剪映草稿 / 批量导出</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </div>

      {/* Zero-Silent-Fallback Prominent Degradation Alert with 1-Click Re-run AI */}
      {session.aiDegradedReason && (
        <div
          className="rounded-2xl px-4 py-3 text-[12.5px] flex flex-wrap items-center justify-between gap-3"
          style={{
            background: "var(--ios-orange-tint)",
            border: "1px solid var(--ios-orange-border)",
            color: "var(--ios-orange-text)",
          }}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-bold">本次未成功调用云端 AI 导演，已诚实降级为本地双轨字幕求解器</div>
              <div className="text-[12px] opacity-90 select-text">{session.aiDegradedReason}</div>
              <div className="text-[11px] opacity-80">
                提示：可先在右上角切换可用模型，再点右侧按钮一键重审，无需重扫素材。
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              value={rerunMode}
              onChange={(e) => setRerunMode(e.target.value as MashupAiQualityMode)}
              className="ios-input px-2 py-1 text-[11.5px]"
              disabled={rerunningAi}
            >
              <option value="director_deep">满血 AI 导演</option>
              <option value="vision_director">视觉+文本双模态</option>
            </select>
            <button
              type="button"
              disabled={rerunningAi || (lockedClipNos.length > 0 && unlockedCount === 0)}
              onClick={() => void onRerunAi(rerunMode, lockedClipNos)}
              className="ios-btn-primary ios-press px-3.5 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              {rerunningAi ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>
                {rerunningAi
                  ? "正在重新调用 AI…"
                  : lockedClipNos.length > 0
                  ? `仅重审未锁定 (${unlockedCount} 条)`
                  : "一键重新 AI 导演审核"}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* AI Director Full-Story Report */}
      {session.directorReport && (
        <section className="ios-card overflow-hidden">
          <button
            type="button"
            onClick={() => setShowDirectorReport((v) => !v)}
            className="w-full px-4 py-3 flex items-center justify-between text-[13px] font-bold"
          >
            <span className="flex items-center gap-2">
              <Clapperboard size={15} style={{ color: "var(--ios-ai-text)" }} />
              <span>AI 首席编剧 · 全剧剧情拆解与前贴/悬念池（{session.directorReport.topHooks.length} 个前贴 · {session.directorReport.topCliffhangers.length} 个悬念尾）</span>
            </span>
            {showDirectorReport ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          {showDirectorReport && (
            <div className="px-4 pb-4 pt-2 border-t space-y-2.5 text-[12px]" style={{ borderColor: "var(--ios-separator)" }}>
              <div>
                <strong style={{ color: "var(--ios-ai-text)" }}>核心卖点：</strong>
                <span>{session.directorReport.logline}</span>
              </div>
              {session.directorReport.mainPlot && (
                <div className="leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                  <strong style={{ color: "var(--ios-label)" }}>全剧脉络：</strong>
                  {session.directorReport.mainPlot}
                </div>
              )}
              {session.directorReport.characterConflicts.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {session.directorReport.characterConflicts.map((c, i) => (
                    <span
                      key={i}
                      className="px-2.5 py-0.5 rounded-full text-[11px]"
                      style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                    >
                      {c}
                    </span>
                  ))}
                </div>
              )}
              {session.directorReport.storyEntryGroups.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {session.directorReport.storyEntryGroups.map((g, i) => (
                    <div key={i} className="ios-subcard px-2.5 py-1.5 text-[11px]">
                      <span className="font-semibold" style={{ color: "var(--ios-blue-text)" }}>
                        {g.label}
                      </span>{" "}
                      <span className="font-mono opacity-80">({g.sourceIds.join(", ")})</span>
                      {g.description && <span style={{ color: "var(--ios-label-3)" }}> — {g.description}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {!session.directorReport && session.aiSummary && (
        <div className="ios-card px-4 py-3 text-[12.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
          <strong style={{ color: "var(--ios-label)" }}>混剪总览：</strong>
          {session.aiSummary}
        </div>
      )}

      {playingNote && (
        <div
          className="rounded-xl px-3.5 py-2 text-[12px] font-semibold flex items-center gap-2"
          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
        >
          <Volume2 size={14} />
          <span>{playingNote}</span>
        </div>
      )}

      {/* Collapsible Source Forensics & Boundary Tuning Table */}
      <section className="ios-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowSources((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between text-[13px] font-semibold"
        >
          <span>
            源素材体检 & 前贴/尾卡分界点微调（共 {session.sources.length} 源 · 有效 {activeSources.length} · 剔除重复 {session.validation.duplicateSourcesSkipped} · 兼容换源点 {session.splicePoints.filter((s) => s.compatible).length}/{session.splicePoints.length}）
          </span>
          {showSources ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>

        {showSources && (
          <div className="px-4 pb-4 space-y-2 border-t pt-3" style={{ borderColor: "var(--ios-separator)" }}>
            {session.sources.map((src) => (
              <div
                key={`${session.sessionId}-${src.id}`}
                className="ios-subcard px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
                style={src.isDuplicateOfId ? { opacity: 0.55 } : undefined}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {src.thumbDataUrl && (
                    <img
                      src={src.thumbDataUrl}
                      alt={src.fileName}
                      className="w-8 h-12 rounded object-cover shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{src.fileName}</div>
                    <div className="text-[10.5px] flex flex-wrap gap-2" style={{ color: "var(--ios-label-3)" }}>
                      <span>{src.id}</span>
                      <span>{src.width}×{src.height} ({src.effectiveOrientation === "landscape" ? "横" : "竖"})</span>
                      <span>画质 {src.qualityScore}</span>
                      <span>总长 {src.durationSec.toFixed(1)}s</span>
                      {src.relativeSpeedRatio && Math.abs(src.relativeSpeedRatio - 1) >= 0.05 && (
                        <span style={{ color: "var(--ios-orange-text)" }}>
                          相对倍速 {src.relativeSpeedRatio.toFixed(2)}×
                        </span>
                      )}
                      {src.loudnessLufs !== null && <span>{src.loudnessLufs} LUFS</span>}
                      {src.isDuplicateOfId && <span>⏭ 重复/低清副本(={src.isDuplicateOfId})</span>}
                      {src.activeCrop && (
                        <span style={{ color: "var(--ios-ai-text)" }}>
                          ✂ 去黑边 {src.activeCrop.w}×{src.activeCrop.h}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {!src.isDuplicateOfId && (
                  <div className="flex items-center gap-2 shrink-0">
                    <label className="flex items-center gap-1">
                      <span className="text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>前贴终点(s)</span>
                      <input
                        key={`${session.sessionId}-${src.id}-hook-${src.hookEndSec}`}
                        type="number"
                        step={0.2}
                        min={0}
                        max={src.durationSec - 10}
                        defaultValue={src.hookEndSec}
                        onBlur={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && Math.abs(v - src.hookEndSec) > 0.05) {
                            void onUpdateSourceBoundary(src.id, { hookEndSec: v });
                          }
                        }}
                        className="ios-input w-16 px-1.5 py-0.5 text-[11px] tabular-nums"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      <span className="text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>去尾卡点(s)</span>
                      <input
                        key={`${session.sessionId}-${src.id}-cta-${src.ctaTrimStartSec}`}
                        type="number"
                        step={0.2}
                        min={10}
                        max={src.durationSec}
                        defaultValue={src.ctaTrimStartSec}
                        onBlur={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && Math.abs(v - src.ctaTrimStartSec) > 0.05) {
                            void onUpdateSourceBoundary(src.id, { ctaTrimStartSec: v });
                          }
                        }}
                        className="ios-input w-16 px-1.5 py-0.5 text-[11px] tabular-nums"
                      />
                    </label>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* v2.0 Batch Pro Packaging & Review Filter Toolbar */}
      <section className="ios-card p-3.5 space-y-2.5 text-[11.5px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {onBatchUpdateClips && (
              <>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() =>
                    void runBatchPatch("已全批开启深度过原创三板斧", {
                      enableSmartFrameDrop: true,
                      enableFlashTransition: true,
                      enableHookTitleBanner: true,
                    })
                  }
                  className="ios-btn-tinted ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                  title="一键为全部混剪条开启：每 17 帧智能抽帧 + 0.12s 闪白转场 + 前 3 秒钩子大字"
                >
                  {batchBusy ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11} />}
                  <span>全批开过原创三板斧</span>
                </button>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={async () => {
                    const p = await window.muxi.pickFile("为全部混剪条统一铺设自动闪避 BGM", [
                      "mp3",
                      "wav",
                      "m4a",
                      "aac",
                    ]);
                    if (p) await runBatchPatch("已为全部混剪条铺设自动闪避 BGM", { bgmFilePath: p });
                  }}
                  className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                >
                  <Music size={11} />
                  <span>全批配统一 BGM</span>
                </button>
                {session.clips.some((c) => Boolean(c.bgmFilePath)) && (
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={() => void runBatchPatch("已清除全部条 BGM", { bgmFilePath: null })}
                    className="ios-btn-glass ios-press px-2 py-1 text-[11px] disabled:opacity-40"
                  >
                    清全部 BGM
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setExpandedClipNos(
                  expandedClipNos.length >= session.clips.length
                    ? []
                    : session.clips.map((c) => c.no),
                )
              }
              className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-medium"
            >
              {expandedClipNos.length >= session.clips.length ? "全部收起" : "全部展开"}
            </button>
            <button
              type="button"
              onClick={() =>
                setLockedClipNos(
                  lockedClipNos.length >= session.clips.length
                    ? []
                    : session.clips.map((c) => c.no),
                )
              }
              className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-medium flex items-center gap-1"
            >
              {lockedClipNos.length >= session.clips.length ? <Unlock size={11} /> : <Lock size={11} />}
              <span>
                {lockedClipNos.length >= session.clips.length
                  ? "全解锁"
                  : `全锁 (${lockedClipNos.length}/${session.clips.length})`}
              </span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: "var(--ios-separator)" }}>
          <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[220px]">
            <div className="relative flex-1 max-w-[240px]">
              <Search
                size={12}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: "var(--ios-label-3)" }}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜标题 / 前贴 / 结尾句…"
                className="ios-input w-full pl-7 pr-2.5 py-1 text-[11.5px] select-text"
              />
            </div>
            {(
              [
                { id: "all", label: `全部 (${session.clips.length})` },
                { id: "locked", label: `已锁 (${lockedClipNos.length})` },
                { id: "unlocked", label: `未锁 (${unlockedCount})` },
                {
                  id: "attention",
                  label: `需关注 (${session.clips.filter((c) => c.durationCompliant === false || !c.audioCheckOk).length})`,
                },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterMode(f.id)}
                className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold"
                style={
                  filterMode === f.id
                    ? { background: "var(--ios-blue)", color: "#fff" }
                    : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                }
              >
                {f.label}
              </button>
            ))}
          </div>

          {onBatchUpdateClips && (
            <div className="w-full sm:w-auto sm:min-w-[240px]">
              <VolumeGainSlider
                valueDb={session.clips[0]?.userVolumeGainDb ?? 0}
                label="全批人声音量"
                ariaLabel="批量调节全部混剪条人声音量"
                onCommit={(nextDb) =>
                  void runBatchPatch(`全批人声音量已调至 ${nextDb > 0 ? `+${nextDb}` : nextDb} dB`, {
                    userVolumeGainDb: nextDb,
                  })
                }
              />
            </div>
          )}
        </div>
      </section>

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
              : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" };

          const durOk = clip.durationCompliant !== false;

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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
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
                        defaultValue={clip.title}
                        onBlur={(e) => {
                          if (e.target.value.trim() && e.target.value.trim() !== clip.title) {
                            void onUpdateClip(clip.no, { title: e.target.value.trim() });
                          }
                        }}
                        className="ios-input px-2 py-0.5 text-[12.5px] font-semibold w-52 select-text"
                      />
                      <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full" style={origBadgeStyle}>
                        {origBadge.text}
                      </span>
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
                    </div>

                    {/* Hook & Ending Quotes */}
                    <div className="text-[11.5px] space-y-0.5" style={{ color: "var(--ios-label-2)" }}>
                      <div className="truncate">
                        <strong style={{ color: "var(--ios-ai-text)" }}>前贴：</strong>
                        <span>「{clip.hookText || "-"}」</span>
                      </div>
                      <div className="truncate">
                        <strong style={{ color: "var(--ios-blue-text)" }}>悬念尾：</strong>
                        <span>「{clip.endText || "-"}」</span>
                      </div>
                    </div>

                    {/* Segment flow pills */}
                    <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                      {clip.segments.map((seg, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded-md font-mono"
                          style={
                            seg.role === "hook"
                              ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                              : seg.role === "body_splice"
                              ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                              : seg.role === "outro"
                              ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                              : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                          }
                        >
                          {seg.role === "hook"
                            ? "前贴"
                            : seg.role === "body_splice"
                            ? "顺延接力"
                            : seg.role === "outro"
                            ? "片尾"
                            : "正片"}
                          :{seg.sourceId} ({seg.trimStartSec.toFixed(1)}–{seg.trimEndSec.toFixed(1)}s)
                        </span>
                      ))}
                      <span className="ml-1" style={{ color: "var(--ios-label-3)" }}>
                        · {clip.audioNote}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Quick actions */}
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <button
                    type="button"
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
                      onClick={() => void onPreviewVideo(clip.no, "mid_splice")}
                      className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                      title="5 秒真实音画无缝试看：主源尾 2.5s → 接力源头 2.5s"
                    >
                      <Film size={11} />
                      <span>看换源衔接</span>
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
                    onClick={() => void onUpdateClip(clip.no, { deleteClip: true })}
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
                <div className="pt-3 border-t space-y-3" style={{ borderColor: "var(--ios-separator)" }}>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-[11.5px]">
                    <label className="space-y-1">
                      <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>更换前贴源</span>
                      <select
                        value={clip.hookSourceId}
                        onChange={(e) => void onUpdateClip(clip.no, { hookSourceId: e.target.value })}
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
                        onChange={(e) => void onUpdateClip(clip.no, { bodySourceId: e.target.value })}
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
                          void onUpdateClip(clip.no, { depthMode: e.target.value as MashupDepthMode })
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
                          void onUpdateClip(clip.no, {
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
                    onCommit={(nextDb) => void onUpdateClip(clip.no, { userVolumeGainDb: nextDb })}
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
                          onClick={() => void onUpdateClip(clip.no, { hookTrimDeltaSec: -0.5 })}
                          className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-medium"
                          title="前贴结尾缩短 0.5 秒"
                        >
                          前贴 -0.5s
                        </button>
                        <button
                          type="button"
                          onClick={() => void onUpdateClip(clip.no, { hookTrimDeltaSec: 0.5 })}
                          className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-medium"
                          title="前贴结尾延长 0.5 秒"
                        >
                          前贴 +0.5s
                        </button>
                        <button
                          type="button"
                          onClick={() => void onUpdateClip(clip.no, { mineHookFromBody: true })}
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
                          void onUpdateClip(clip.no, {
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
                          void onUpdateClip(clip.no, {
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
                          void onUpdateClip(clip.no, {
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
                          if (p) void onUpdateClip(clip.no, { bgmFilePath: p });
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
                          onClick={() => void onUpdateClip(clip.no, { bgmFilePath: null })}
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
                              onClick={() => void onUpdateClip(clip.no, { hookTitleStyle: st.id })}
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
                              void onUpdateClip(clip.no, { hookTitleText: v });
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
                              const res = await onSynthesizeVoiceover(
                                clip.no,
                                line,
                                voRateByClip[clip.no] ?? 1.15,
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
                            onClick={() => void onUpdateClip(clip.no, { voiceoverFilePath: null })}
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
                            await onUpdateClip(clip.no, {
                              hookTrimDeltaSec: Math.round((nextSec - hSeg.trimEndSec) * 100) / 100,
                            });
                          }
                        } else {
                          const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
                          await onUpdateClip(clip.no, {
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
                                void onUpdateClip(clip.no, {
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

                  {clip.whyThisCombo && (
                    <div className="ios-subcard p-3 text-[11.5px] space-y-1.5">
                      <div>
                        <strong style={{ color: "var(--ios-ai-text)" }}>导演组合判词：</strong>
                        <span>{clip.whyThisCombo}</span>
                      </div>
                      {clip.criticNote && (
                        <div style={{ color: "var(--ios-green-text)" }}>
                          <strong>Critic 终审：</strong>
                          <span>{clip.criticNote}</span>
                        </div>
                      )}
                      {(clip.rejectedComboNotes ?? []).map((rej, i) => (
                        <div key={i} className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                          • 淘汰对比 {rej.label}：{rej.whyWeaker}
                        </div>
                      ))}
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
                </div>
              )}
            </article>
          );
        })}
      </div>
      {/* 5 秒跨切点真实音画无缝试看浮层（Portal 到 body 根部，彻底避免 ios-page-enter transform 劫持 fixed 定位） */}
      {videoPreview &&
        createPortal(
          <div
            className="fixed inset-0 z-[90] flex items-center justify-center p-4"
            style={{ background: "rgba(10, 12, 22, 0.62)", backdropFilter: "blur(10px)" }}
            onClick={onCloseVideoPreview}
          >
            <div
              className="ios-sheet-panel p-4 space-y-3 max-w-2xl w-full"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Film size={15} style={{ color: "var(--ios-blue-text)" }} className="shrink-0" />
                  <span className="text-[13px] font-bold truncate">{videoPreview.label}</span>
                  <span
                    className="text-[10.5px] font-mono px-2 py-0.5 rounded-full shrink-0"
                    style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                  >
                    {videoPreview.durationSec.toFixed(1)}s · 实景滤镜
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onCloseVideoPreview}
                  className="w-7 h-7 rounded-full flex items-center justify-center ios-press"
                  style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                  aria-label="关闭视频试看"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="flex justify-center rounded-2xl overflow-hidden bg-black/90">
                <video
                  key={videoPreview.videoDataUrl}
                  src={videoPreview.videoDataUrl}
                  controls
                  autoPlay
                  loop
                  playsInline
                  className="max-h-[68vh] w-auto object-contain"
                />
              </div>
              <div className="text-[11px] text-center" style={{ color: "var(--ios-label-3)" }}>
                已真实应用去黑边裁切、1–3% 字幕安全微缩放与当前音量增益，循环播放方便核验切点流畅度。
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
