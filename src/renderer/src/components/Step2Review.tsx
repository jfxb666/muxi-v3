import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CopyPlus,
  Loader2,
  Lock,
  Search,
  Shuffle,
  Square,
  Star,
  Trash2,
  Unlock,
  Video,
  Volume2,
  Waves,
  ZoomIn,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  CutPlanSessionDto,
  CutRowDto,
  PreviewClipFrameResultDto,
  PreviewClipVideoResultDto,
} from "../../../shared/duanju-ipc";
import { fmtMinSec, fmtTimecode } from "./AppleUi";
import { ClipHealthBadge, ClipHealthChecklist } from "./ClipHealthBadge";
import { SeriesClipRationale } from "./SeriesClipRationale";
import { SeriesDirectorOverview } from "./SeriesDirectorOverview";
import { SeriesPreviewModals } from "./SeriesPreviewModals";
import type { ToastTone } from "./ToastHost";
import { VolumeGainSlider } from "./VolumeGainSlider";
import { WaveformTrimBar } from "./WaveformTrimBar";

interface Step2ReviewProps {
  session: CutPlanSessionDto;
  onBackToStep1: () => void;
  onNextToStep3: () => void;
  onNudge: (clipNo: number, target: "start" | "end", direction: -1 | 1) => Promise<void>;
  onTitleBlur: (clipNo: number, newTitle: string) => Promise<void>;
  onAudioGainChange?: (clipNo: number, audioGainDb: number) => Promise<void>;
  onBatchAudioGainChange?: (audioGainDb: number) => Promise<void>;
  onSpawnVariant: (clipNo: number) => Promise<void>;
  onSwapEnding: (clipNo: number) => Promise<void>;
  onSwitchOpenAnchor?: (clipNo: number, startAnchorId: string) => Promise<void>;
  onExactTrim?: (clipNo: number, target: "open" | "end", nextAbsSec: number) => Promise<void>;
  onOpenRunLog?: () => void;
  rerunningAi?: boolean;
  onRerunAi?: (lockedRowNos?: number[]) => Promise<void>;
  onDeleteClip: (clipNo: number) => Promise<void>;
  onRepairClipHealth?: (clipNo: number) => Promise<void>;
  onRepairAllHealth?: () => Promise<void>;
  onExportSingleMp4: (clipNo: number) => Promise<void>;
  onToast?: (message: string, tone?: ToastTone) => void;
}

function scoreBadgeStyle(score: number): { bg: string; color: string } {
  if (score >= 8.2) {
    return { bg: "var(--ios-green-tint)", color: "var(--ios-green-text)" };
  }
  if (score >= 6.8) {
    return { bg: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" };
  }
  return { bg: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" };
}

export function Step2Review({
  session,
  onBackToStep1,
  onNextToStep3,
  onNudge,
  onTitleBlur,
  onAudioGainChange,
  onBatchAudioGainChange,
  onSpawnVariant,
  onSwapEnding,
  onSwitchOpenAnchor,
  onExactTrim,
  onOpenRunLog,
  rerunningAi,
  onRerunAi,
  onDeleteClip,
  onRepairClipHealth,
  onRepairAllHealth,
  onExportSingleMp4,
  onToast,
}: Step2ReviewProps) {
  const [repairingClipNo, setRepairingClipNo] = useState<number | null>(null);
  const [repairingAll, setRepairingAll] = useState(false);
  const repairingClipRef = useRef<number | null>(null);
  const repairingAllRef = useRef(false);
  const [batchAudioBusy, setBatchAudioBusy] = useState(false);
  const batchAudioBusyRef = useRef(false);
  const [highlightedNo, setHighlightedNo] = useState<number | null>(null);
  const [expandedRationaleNo, setExpandedRationaleNo] = useState<number | null>(null);
  const [reportExpanded, setReportExpanded] = useState(false);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [loadingVideoKey, setLoadingVideoKey] = useState<string | null>(null);
  const [videoPreview, setVideoPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [mutatingClipNo, setMutatingClipNo] = useState<number | null>(null);
  const [swappingClipNo, setSwappingClipNo] = useState<number | null>(null);
  const [lockedRowNos, setLockedRowNos] = useState<number[]>(() =>
    session.rows.filter((r) => r.locked).map((r) => r.no),
  );
  const [clearingFp, setClearingFp] = useState(false);
  const [waveformTarget, setWaveformTarget] = useState<{ clipNo: number; target: "open" | "end" } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<
    "all" | "locked" | "unlocked" | "ai" | "gate" | "blocked" | "repaired"
  >("all");

  useEffect(() => {
    setLockedRowNos(session.rows.filter((r) => r.locked).map((r) => r.no));
  }, [session.sessionId, session.rows]);

  useEffect(() => {
    if (filterMode === "blocked" && (session.healthSummary?.blockedCount ?? 0) === 0) {
      setFilterMode("all");
    } else if (filterMode === "repaired" && (session.healthSummary?.repairedWarnCount ?? 0) === 0) {
      setFilterMode("all");
    }
  }, [filterMode, session.healthSummary?.blockedCount, session.healthSummary?.repairedWarnCount]);

  const toggleLockRow = (clipNo: number) => {
    setLockedRowNos((prev) =>
      prev.includes(clipNo) ? prev.filter((n) => n !== clipNo) : [...prev, clipNo],
    );
  };

  const handleResetFingerprints = async () => {
    setClearingFp(true);
    try {
      const res = await window.muxi.clearPublishedFingerprints(session.dramaTitle, "series");
      onToast?.(`已清空《${session.dramaTitle}》历史防撞库指纹（${res.cleared} 条），下次排片可全量重刷`, "success");
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : String(err), "warn");
    } finally {
      setClearingFp(false);
    }
  };
  const [lightboxFrame, setLightboxFrame] = useState<
    (PreviewClipFrameResultDto & { row: CutRowDto; part: "open" | "end" }) | null
  >(null);
  const [loadingFrame, setLoadingFrame] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const safeTotal = Math.max(1, session.inspection.totalDurationSec);

  const handleOpenHdFrame = async (row: CutRowDto, part: "open" | "end") => {
    setLoadingFrame(true);
    try {
      const res = await window.muxi.previewClipFrame({
        sessionId: session.sessionId,
        clipNo: row.no,
        part,
      });
      setLightboxFrame({ ...res, row, part });
    } catch {
      // ignore transient frame read error
    } finally {
      setLoadingFrame(false);
    }
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const stopAudioPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setPlayingKey(null);
  };

  const handleToggleAudio = async (row: CutRowDto, part: "open" | "end") => {
    const playKey = `${row.no}-${part}`;
    if (playingKey === playKey) {
      stopAudioPlayback();
      return;
    }
    stopAudioPlayback();
    const cacheKey = `${session.sessionId}-${row.no}-${part}-${row.startAbsSec.toFixed(2)}-${row.endAbsSec.toFixed(2)}`;
    let dataUrl = audioCacheRef.current.get(cacheKey);
    if (!dataUrl) {
      setLoadingAudioKey(playKey);
      try {
        const res = await window.muxi.previewClipAudio({
          sessionId: session.sessionId,
          clipNo: row.no,
          part,
        });
        dataUrl = res.audioDataUrl;
        audioCacheRef.current.set(cacheKey, dataUrl);
      } catch {
        setLoadingAudioKey(null);
        return;
      } finally {
        setLoadingAudioKey(null);
      }
    }
    const audio = new Audio(dataUrl);
    audioRef.current = audio;
    setPlayingKey(playKey);
    audio.onended = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingKey(null);
      }
    };
    audio.onerror = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingKey(null);
      }
    };
    void audio.play().catch(() => {
      setPlayingKey(null);
    });
  };

  const handleOpenVideoPreview = async (row: CutRowDto, part: "open" | "end") => {
    stopAudioPlayback();
    const key = `${row.no}-${part}`;
    setLoadingVideoKey(key);
    try {
      const res = await window.muxi.previewClipVideo({
        sessionId: session.sessionId,
        clipNo: row.no,
        part,
      });
      setVideoPreview(res);
    } catch (err) {
      onToast?.(
        `生成 5 秒音画试看失败：${err instanceof Error ? err.message : String(err)}`,
        "warn",
      );
    } finally {
      setLoadingVideoKey(null);
    }
  };

  const runClipRepair = async (clipNo: number) => {
    if (!onRepairClipHealth) return;
    if (repairingAllRef.current || repairingClipRef.current !== null) {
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

  const runRepairAll = async () => {
    if (!onRepairAllHealth) return;
    if (repairingAllRef.current || repairingClipRef.current !== null) {
      onToast?.("已有修复/复检任务正在处理，请等待完成后再操作", "info");
      return;
    }
    repairingAllRef.current = true;
    setRepairingAll(true);
    try {
      await onRepairAllHealth();
      onToast?.("整批修复/复检已完成，请按最新体检结果处理剩余拦截或提醒", "success");
    } catch (err) {
      onToast?.(`整批修复/复检失败：${err instanceof Error ? err.message : String(err)}`, "warn");
    } finally {
      repairingAllRef.current = false;
      setRepairingAll(false);
    }
  };

  const runBatchAudioGain = async (audioGainDb: number) => {
    if (!onBatchAudioGainChange) return;
    if (batchAudioBusyRef.current) {
      onToast?.("批量音量同步尚未完成，请等待当前操作结束", "info");
      return;
    }
    batchAudioBusyRef.current = true;
    setBatchAudioBusy(true);
    try {
      await onBatchAudioGainChange(audioGainDb);
      onToast?.(
        `已将音量 ${audioGainDb > 0 ? "+" : ""}${audioGainDb.toFixed(1)} dB 同步到全部 ${session.rows.length} 条`,
        "success",
      );
    } catch (err) {
      onToast?.(`批量音量同步失败：${err instanceof Error ? err.message : String(err)}`, "warn");
    } finally {
      batchAudioBusyRef.current = false;
      setBatchAudioBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (videoPreview) {
          e.preventDefault();
          setVideoPreview(null);
          return;
        }
        if (lightboxFrame) {
          e.preventDefault();
          setLightboxFrame(null);
          return;
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (isEditing || videoPreview || lightboxFrame || session.rows.length === 0) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const curIdx = session.rows.findIndex((r) => r.no === highlightedNo);
        const nextIdx =
          e.key === "ArrowDown"
            ? curIdx < 0
              ? 0
              : Math.min(session.rows.length - 1, curIdx + 1)
            : curIdx <= 0
            ? 0
            : curIdx - 1;
        const nextNo = session.rows[nextIdx].no;
        setHighlightedNo(nextNo);
        document
          .getElementById(`muxi-clip-card-${nextNo}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      } else if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const targetRow = session.rows.find((r) => r.no === highlightedNo) ?? session.rows[0];
        if (targetRow) {
          setHighlightedNo(targetRow.no);
          void handleToggleAudio(targetRow, "end");
        }
      } else if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey && highlightedNo !== null) {
        e.preventDefault();
        toggleLockRow(highlightedNo);
      } else if (
        e.key.toLowerCase() === "r" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        highlightedNo !== null &&
        onRepairClipHealth
      ) {
        e.preventDefault();
        void runClipRepair(highlightedNo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoPreview, lightboxFrame, highlightedNo, session.rows, onRepairClipHealth]);

  const openReuseCount = new Map<string, number>();
  for (const r of session.rows) {
    const key = r.startAnchorId || r.openText;
    openReuseCount.set(key, (openReuseCount.get(key) ?? 0) + 1);
  }

  const handleSelectClip = (clipNo: number) => {
    setHighlightedNo(clipNo);
    const el = document.getElementById(`muxi-clip-card-${clipNo}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const sourceLabel =
    session.subtitleSource === "vision_direct"
      ? "视觉模型直看（免 OCR）"
      : session.subtitleSource === "win_ocr"
      ? "离线画面字幕 OCR"
      : session.subtitleSource === "whisper"
      ? "离线语音转写"
      : "人声能量句群";

  const avgQuality =
    session.rows.length > 0
      ? (
          session.rows.reduce(
            (acc, r) => acc + ((r.openScore ?? 7.2) + (r.endScore ?? 7.2)) / 2,
            0,
          ) / session.rows.length
        ).toFixed(1)
      : "—";

  return (
    <div className="space-y-4 ios-page-enter">
      {/* 顶部苹果风总览 + 一体化体检条 + AI 思路摘要 + 全剧时间轴 */}
      <SeriesDirectorOverview
        session={session}
        safeTotal={safeTotal}
        sourceLabel={sourceLabel}
        avgQuality={avgQuality}
        highlightedNo={highlightedNo}
        reportExpanded={reportExpanded}
        onToggleReportExpanded={() => setReportExpanded((v) => !v)}
        lockedRowNos={lockedRowNos}
        clearingFp={clearingFp}
        rerunningAi={rerunningAi}
        repairingAll={repairingAll}
        onBackToStep1={onBackToStep1}
        onNextToStep3={onNextToStep3}
        onRerunAi={onRerunAi}
        onOpenRunLog={onOpenRunLog}
        onResetFingerprints={handleResetFingerprints}
        onSelectClip={handleSelectClip}
        onFilterBlocked={() => setFilterMode("blocked")}
        onFilterRepaired={() => setFilterMode("repaired")}
        onRepairAll={onRepairAllHealth ? () => void runRepairAll() : undefined}
      />

      {/* v2.0 极速审片筛选与一键全锁栏 */}
      <div className="ios-card px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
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
              placeholder="搜标题 / 开头句 / 结尾句…"
              className="ios-input w-full pl-7 pr-2.5 py-1 text-[11.5px] select-text"
            />
          </div>
          {(
            [
              { id: "all", label: `全部 (${session.rows.length})` },
              { id: "locked", label: `已锁 (${lockedRowNos.length})` },
              { id: "unlocked", label: `未锁 (${Math.max(0, session.rows.length - lockedRowNos.length)})` },
              { id: "ai", label: "AI 严选" },
              { id: "gate", label: "04 精修" },
              ...(session.healthSummary && session.healthSummary.blockedCount > 0
                ? [{ id: "blocked" as const, label: `拦截 (${session.healthSummary.blockedCount})` }]
                : []),
              ...(session.healthSummary && session.healthSummary.repairedWarnCount > 0
                ? [{ id: "repaired" as const, label: `已修复 (${session.healthSummary.repairedWarnCount})` }]
                : []),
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

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10.5px] hidden sm:inline" style={{ color: "var(--ios-label-3)" }}>
            快捷键：↑↓ 切条 · Space 试听 · L 锁定 · R 修复
          </span>
          <button
            type="button"
            onClick={() =>
              setLockedRowNos(
                lockedRowNos.length >= session.rows.length ? [] : session.rows.map((r) => r.no),
              )
            }
            className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1"
          >
            {lockedRowNos.length >= session.rows.length ? <Unlock size={11} /> : <Lock size={11} />}
            <span>
              {lockedRowNos.length >= session.rows.length
                ? "全部解锁"
                : `全锁 (${lockedRowNos.length}/${session.rows.length})`}
            </span>
          </button>
        </div>
      </div>

      {/* 成片剪辑卡片列表 */}
      <div className="space-y-3">
        {(() => {
          const filteredRows = session.rows.filter((row) => {
            if (filterMode === "locked" && !lockedRowNos.includes(row.no)) return false;
            if (filterMode === "unlocked" && lockedRowNos.includes(row.no)) return false;
            if (filterMode === "ai" && row.origin !== "ai_selected") return false;
            if (filterMode === "gate" && row.origin !== "audio_gate_repaired") return false;
            if (filterMode === "blocked" && row.health?.status !== "blocked") return false;
            if (filterMode === "repaired" && row.health?.status !== "repaired_warn") return false;
            const q = searchQuery.trim().toLowerCase();
            if (!q) return true;
            return (
              row.title.toLowerCase().includes(q) ||
              (row.openText || "").toLowerCase().includes(q) ||
              (row.endText || "").toLowerCase().includes(q) ||
              (row.storyArc || "").toLowerCase().includes(q) ||
              String(row.no) === q
            );
          });
          if (filteredRows.length === 0) {
            return (
              <div className="ios-card p-8 text-center text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
                当前筛选条件下没有匹配的切片成片，点击「全部」或清空搜索词即可查看全部条目。
              </div>
            );
          }
          return filteredRows.map((row) => {
          const isHighlighted = highlightedNo === row.no;
          const startPct = Math.max(0, Math.min(98, (row.startAbsSec / safeTotal) * 100));
          const spanPct = Math.max(
            2,
            Math.min(100 - startPct, ((row.endAbsSec - row.startAbsSec) / safeTotal) * 100),
          );
          const openQ = row.openScore !== undefined ? scoreBadgeStyle(row.openScore) : null;
          const endQ = row.endScore !== undefined ? scoreBadgeStyle(row.endScore) : null;

          return (
            <article
              id={`muxi-clip-card-${row.no}`}
              key={row.no}
              onClick={() => setHighlightedNo(row.no)}
              className="ios-card ios-card-interactive p-4 space-y-3"
              style={
                isHighlighted
                  ? {
                      borderColor: "var(--ios-blue)",
                      boxShadow: "0 0 0 3px var(--ios-blue-tint), var(--ios-shadow-card-hover)",
                    }
                  : undefined
              }
            >
              {/* 顶行 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span
                    className="w-8 h-8 rounded-[11px] text-[12.5px] font-bold tabular-nums flex items-center justify-center shrink-0"
                    style={{
                      background: "var(--ios-blue-tint)",
                      color: "var(--ios-blue-text)",
                    }}
                  >
                    {String(row.no).padStart(2, "0")}
                  </span>

                  <input
                    key={`${session.sessionId}-${row.no}-${row.title}`}
                    type="text"
                    defaultValue={row.title}
                    title={row.title}
                    aria-label={`第 ${row.no} 条标题`}
                    onBlur={(e) => {
                      if (e.target.value !== row.title) {
                        void onTitleBlur(row.no, e.target.value);
                      }
                    }}
                    className="font-semibold text-[14.5px] px-2 py-0.5 rounded-lg bg-transparent border border-transparent hover:border-[var(--ios-separator-strong)] focus:border-[var(--ios-blue)] focus:bg-[var(--ios-input-focus-bg)] focus:outline-none select-text flex-1 min-w-[160px] max-w-[300px] truncate"
                  />

                  <span
                    className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      background: "var(--ios-inset)",
                      color: "var(--ios-label-2)",
                    }}
                  >
                    EP{row.startEpisodeNum} {fmtTimecode(row.startLocalSec)} → EP
                    {row.endEpisodeNum} {fmtTimecode(row.endLocalSec)}
                  </span>

                  {row.origin && (
                    <span
                      className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                      style={
                        row.origin === "local_fallback"
                          ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                          : row.origin === "audio_gate_repaired"
                          ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                          : row.origin === "user_edited"
                          ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                          : { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                      }
                    >
                      {row.origin === "local_fallback"
                        ? "本地兜底"
                        : row.origin === "audio_gate_repaired"
                        ? "04 精修"
                        : row.origin === "user_edited"
                        ? "已微调"
                        : "AI 严选"}
                    </span>
                  )}

                  {row.storyArc && (
                    <span
                      data-oracle-no-truncate="true"
                      className="text-[11px] px-2.5 py-0.5 rounded-full break-words whitespace-normal leading-snug"
                      style={{
                        background: "var(--ios-ai-tint)",
                        color: "var(--ios-ai-text)",
                      }}
                      title={row.storyArc}
                    >
                      {row.storyArc}
                    </span>
                  )}

                  <ClipHealthBadge
                    health={row.health}
                    repairing={repairingClipNo === row.no}
                      onRepair={
                        onRepairClipHealth
                          ? () => void runClipRepair(row.no)
                          : undefined
                      }
                  />
                </div>

                <div className="flex items-center gap-1.5 text-[11.5px] shrink-0">
                  <span
                    className="px-2.5 py-1 rounded-full flex items-center gap-1 tabular-nums font-medium"
                    style={{
                      background: "var(--ios-inset)",
                      color: "var(--ios-label-2)",
                    }}
                  >
                    <Clock size={11} />
                    <span>{fmtMinSec(row.totalDurationSec)}</span>
                    {row.outroId && (
                      <span style={{ color: "var(--ios-label-3)" }}>· {row.outroId}</span>
                    )}
                  </span>

                  {(() => {
                    const reuseCount = openReuseCount.get(row.startAnchorId || row.openText) ?? 1;
                    const maxed = reuseCount >= 2;
                    return (
                      <button
                        type="button"
                        disabled={maxed || mutatingClipNo === row.no}
                        onClick={async (e) => {
                          e.stopPropagation();
                          setMutatingClipNo(row.no);
                          try {
                            await onSpawnVariant(row.no);
                          } finally {
                            setMutatingClipNo(null);
                          }
                        }}
                        className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1 disabled:opacity-40"
                        title={
                          maxed
                            ? "该高光开头已复用达上限（最多 2 条）"
                            : "保留此爆款开头，自动配一个全新悬念结尾生成变体"
                        }
                      >
                        {mutatingClipNo === row.no ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <CopyPlus size={11} />
                        )}
                        <span>衍生新结尾</span>
                      </button>
                    );
                  })()}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLockRow(row.no);
                    }}
                    className="ios-press px-2.5 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                    style={
                      lockedRowNos.includes(row.no)
                        ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                        : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                    }
                    title={
                      lockedRowNos.includes(row.no)
                        ? "已锁定：点击「仅重排未锁定」时将原样保留此条"
                        : "锁定满意条目，重排时只重算未锁定的其余条目"
                    }
                  >
                    {lockedRowNos.includes(row.no) ? <Lock size={11} /> : <Unlock size={11} />}
                    <span>{lockedRowNos.includes(row.no) ? "已锁定" : "锁定"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void onExportSingleMp4(row.no);
                    }}
                    className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1"
                    title="单独渲染此条 MP4 视频"
                  >
                    <Video size={11} />
                    <span>单条 MP4</span>
                  </button>

                  <button
                    type="button"
                    disabled={session.rows.length <= 1 || mutatingClipNo === row.no}
                    onClick={async (e) => {
                      e.stopPropagation();
                      stopAudioPlayback();
                      setMutatingClipNo(row.no);
                      try {
                        await onDeleteClip(row.no);
                      } finally {
                        setMutatingClipNo(null);
                      }
                    }}
                    aria-label={`删除第 ${row.no} 条`}
                    title={session.rows.length <= 1 ? "至少保留 1 条成片" : "删除此条方案"}
                    className="ios-btn-glass ios-press w-7 h-7 rounded-full flex items-center justify-center disabled:opacity-35"
                    style={{ color: "var(--ios-label-3)" }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>

              {/* 该条在整剧中的区间进度槽 */}
              <div
                className="relative h-1.5 rounded-full overflow-hidden"
                style={{ background: "var(--ios-inset)" }}
              >
                <div
                  className="absolute top-0 bottom-0 rounded-full"
                  style={{
                    left: `${startPct}%`,
                    width: `${spanPct}%`,
                    background: "linear-gradient(90deg, var(--ios-blue), var(--ios-cyan))",
                  }}
                />
              </div>

              <ClipHealthChecklist health={row.health} />

              {/* 开头封面 vs 结尾封面（Apple TV 风格 9:16 竖版大封面 + 三层呼吸排版） */}
              <div className="grid md:grid-cols-2 gap-3.5">
                {/* 高光开头面板 */}
                <div className="ios-subcard p-3 flex items-stretch gap-3.5 transition-colors">
                  {/* 9:16 开头电影感封面 */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleOpenHdFrame(row, "open");
                    }}
                    aria-label={`放大查看第 ${row.no} 条开头原帧`}
                    title="点击放大查看 540×960 高清开头封面与烧录字幕"
                    className="group relative w-[86px] h-[152px] rounded-[14px] overflow-hidden shrink-0 shadow-md ios-press self-center bg-black/80"
                    style={{ border: "1px solid var(--ios-separator-strong)" }}
                  >
                    {row.openThumbDataUrl ? (
                      <img
                        src={row.openThumbDataUrl}
                        alt={`第 ${row.no} 条开头画面`}
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[11px] text-white/60">
                        无封面
                      </div>
                    )}
                    {/* 顶部磨砂时间码 */}
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[9.5px] font-mono font-semibold tabular-nums text-white bg-black/55 backdrop-blur-md">
                      EP{row.startEpisodeNum} {fmtTimecode(row.startLocalSec).slice(0, 5)}
                    </span>
                    {/* 底部暗角封面标签 */}
                    <span className="absolute inset-x-0 bottom-0 pt-5 pb-1.5 px-2 bg-gradient-to-t from-black/80 via-black/35 to-transparent flex items-center justify-between text-[10px] font-semibold text-white">
                      <span className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]" />
                        开头封面
                      </span>
                      <ZoomIn size={10} className="opacity-80 group-hover:opacity-100" />
                    </span>
                    {/* 悬浮居中放大蒙层 */}
                    <span className="pointer-events-none absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <span className="px-2 py-1 rounded-full text-[10px] font-semibold text-white bg-black/60 backdrop-blur-md flex items-center gap-1">
                        <ZoomIn size={10} />
                        放大
                      </span>
                    </span>
                  </button>

                  {/* 右侧三层呼吸内容区 */}
                  <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5 gap-2">
                    {/* 层 1：标题 + 星级 + 前后句微调 */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="text-[12.5px] font-bold shrink-0"
                          style={{ color: "var(--ios-blue-text)" }}
                        >
                          高光开头
                        </span>
                        {row.openScore !== undefined && openQ && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10.5px] font-bold px-1.5 py-0.5 rounded-full tabular-nums shrink-0"
                            style={{ background: openQ.bg, color: openQ.color }}
                          >
                            <Star size={9} fill="currentColor" />
                            {row.openScore.toFixed(1)}
                          </span>
                        )}
                      </div>
                      <div className="ios-stepper shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onNudge(row.no, "start", -1);
                          }}
                        >
                          <ChevronLeft size={12} />
                          <span>前一句</span>
                        </button>
                        <span className="ios-stepper-sep" />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onNudge(row.no, "start", 1);
                          }}
                        >
                          <span>后一句</span>
                          <ChevronRight size={12} />
                        </button>
                      </div>
                    </div>

                    {/* 层 2：留白标注 + 台词金句 + 完整质量理由 */}
                    <div className="space-y-1.5 min-w-0">
                      <div
                        className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-md tabular-nums"
                        style={{
                          background: "var(--ios-blue-tint)",
                          color: "var(--ios-blue-text)",
                        }}
                      >
                        提前 {row.startLeadSec.toFixed(2)}s 起句不吃字
                      </div>
                      <p
                        className="text-[13.5px] font-semibold leading-snug select-text line-clamp-2"
                        style={{ color: "var(--ios-label)" }}
                        title={row.openText}
                      >
                        「{row.openText}」
                      </p>
                      {row.openZh && (
                        <p className="text-[11.5px] font-medium leading-snug select-text line-clamp-2" style={{ color: "var(--ios-blue-text)" }}>
                          译：{row.openZh}
                        </p>
                      )}
                      <p
                        className="text-[11.5px] leading-relaxed line-clamp-2 opacity-85"
                        style={{ color: "var(--ios-label-2)" }}
                        title={row.openReason}
                      >
                        {row.openReason || "人声起句已对齐"}
                      </p>
                    </div>

                    {/* 层 3：底部独立操作胶囊行 */}
                    <div
                      className="flex items-center gap-1.5 pt-1.5"
                      style={{ borderTop: "1px solid var(--ios-separator)" }}
                    >
                      {(() => {
                        const key = `${row.no}-open`;
                        const isPlaying = playingKey === key;
                        const isLoading = loadingAudioKey === key;
                        return (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleAudio(row, "open");
                            }}
                            className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 transition-colors"
                            style={
                              isPlaying
                                ? { background: "var(--ios-blue)", color: "#FFFFFF" }
                                : { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                            }
                            title="一键试听本条开头 4 秒原声"
                          >
                            {isLoading ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : isPlaying ? (
                              <Square size={9} fill="currentColor" />
                            ) : (
                              <Volume2 size={11} />
                            )}
                            <span>{isPlaying ? "停止试听" : "听开头 4s"}</span>
                          </button>
                        );
                      })()}

                      <button
                        type="button"
                        disabled={loadingVideoKey === `${row.no}-open`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleOpenVideoPreview(row, "open");
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                        style={{
                          background: "var(--ios-ai-tint)",
                          color: "var(--ios-ai-text)",
                        }}
                        title="5 秒真实音画无缝试看本条高光开头"
                      >
                        {loadingVideoKey === `${row.no}-open` ? (
                          <Loader2 size={10} className="animate-spin" />
                        ) : (
                          <Video size={10} />
                        )}
                        <span>看开头 5s</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleOpenHdFrame(row, "open");
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                        style={{
                          background: "var(--ios-inset)",
                          color: "var(--ios-label-2)",
                        }}
                      >
                        <ZoomIn size={10} />
                        <span>高清封面</span>
                      </button>

                      {onExactTrim && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setWaveformTarget((prev) =>
                              prev?.clipNo === row.no && prev.target === "open"
                                ? null
                                : { clipNo: row.no, target: "open" },
                            );
                          }}
                          className="ios-press px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                          style={
                            waveformTarget?.clipNo === row.no && waveformTarget.target === "open"
                              ? { background: "var(--ios-blue)", color: "#fff" }
                              : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                          }
                          title="展开真实 PCM 音频波形，鼠标拖拽 0.02s 级精修开头切点"
                        >
                          <Waves size={10} />
                          <span>波形精修</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* 悬念结尾面板 */}
                <div
                  className="ios-subcard p-3 flex items-stretch gap-3.5 transition-colors"
                  style={{
                    borderColor: row.audioCheckOk
                      ? "var(--ios-green-border)"
                      : "var(--ios-orange-border)",
                  }}
                >
                  {/* 9:16 结尾电影感封面 */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleOpenHdFrame(row, "end");
                    }}
                    aria-label={`放大查看第 ${row.no} 条结尾原帧`}
                    title="点击放大查看 540×960 高清结尾封面与烧录字幕"
                    className="group relative w-[86px] h-[152px] rounded-[14px] overflow-hidden shrink-0 shadow-md ios-press self-center bg-black/80"
                    style={{ border: "1px solid var(--ios-separator-strong)" }}
                  >
                    {row.endThumbDataUrl ? (
                      <img
                        src={row.endThumbDataUrl}
                        alt={`第 ${row.no} 条结尾画面`}
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[11px] text-white/60">
                        无封面
                      </div>
                    )}
                    {/* 顶部磨砂时间码 */}
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[9.5px] font-mono font-semibold tabular-nums text-white bg-black/55 backdrop-blur-md">
                      EP{row.endEpisodeNum} {fmtTimecode(row.endLocalSec).slice(0, 5)}
                    </span>
                    {/* 底部暗角封面标签 */}
                    <span className="absolute inset-x-0 bottom-0 pt-5 pb-1.5 px-2 bg-gradient-to-t from-black/80 via-black/35 to-transparent flex items-center justify-between text-[10px] font-semibold text-white">
                      <span className="flex items-center gap-1">
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{
                            background: row.audioCheckOk ? "#34D399" : "#FB923C",
                          }}
                        />
                        结尾封面
                      </span>
                      <ZoomIn size={10} className="opacity-80 group-hover:opacity-100" />
                    </span>
                    {/* 悬浮居中放大蒙层 */}
                    <span className="pointer-events-none absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <span className="px-2 py-1 rounded-full text-[10px] font-semibold text-white bg-black/60 backdrop-blur-md flex items-center gap-1">
                        <ZoomIn size={10} />
                        放大
                      </span>
                    </span>
                  </button>

                  {/* 右侧三层呼吸内容区 */}
                  <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5 gap-2">
                    {/* 层 1：标题 + 星级 + 前后句微调 */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="text-[12.5px] font-bold shrink-0"
                          style={{
                            color: row.audioCheckOk
                              ? "var(--ios-green-text)"
                              : "var(--ios-orange-text)",
                          }}
                        >
                          悬念结尾
                        </span>
                        {row.endScore !== undefined && endQ && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10.5px] font-bold px-1.5 py-0.5 rounded-full tabular-nums shrink-0"
                            style={{ background: endQ.bg, color: endQ.color }}
                          >
                            <Star size={9} fill="currentColor" />
                            {row.endScore.toFixed(1)}
                          </span>
                        )}
                      </div>
                      <div className="ios-stepper shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onNudge(row.no, "end", -1);
                          }}
                        >
                          <ChevronLeft size={12} />
                          <span>前一句</span>
                        </button>
                        <span className="ios-stepper-sep" />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onNudge(row.no, "end", 1);
                          }}
                        >
                          <span>后一句</span>
                          <ChevronRight size={12} />
                        </button>
                      </div>
                    </div>

                    {/* 层 2：戛然而止状态胶囊 + 台词金句 + 完整质量理由 */}
                    <div className="space-y-1.5 min-w-0">
                      <div
                        className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-md tabular-nums"
                        style={
                          row.audioCheckOk
                            ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                            : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                        }
                      >
                        {row.audioCheckOk
                          ? `✓ ${row.audioNote.replace("句尾留白 ", "")}`
                          : `⚠ ${row.audioNote}`}
                      </div>
                      <p
                        className="text-[13.5px] font-semibold leading-snug select-text line-clamp-2"
                        style={{ color: "var(--ios-label)" }}
                        title={row.endText}
                      >
                        「{row.endText}」
                      </p>
                      {row.endZh && (
                        <p className="text-[11.5px] font-medium leading-snug select-text line-clamp-2" style={{ color: "var(--ios-green-text)" }}>
                          译：{row.endZh}
                        </p>
                      )}
                      <p
                        className="text-[11.5px] leading-relaxed line-clamp-2 opacity-85"
                        style={{ color: "var(--ios-label-2)" }}
                        title={row.endReason}
                      >
                        {row.endReason || "句尾静音卡点"}
                      </p>
                    </div>

                    {/* 层 3：底部独立操作胶囊行 */}
                    <div
                      className="flex flex-wrap items-center gap-1.5 pt-1.5"
                      style={{ borderTop: "1px solid var(--ios-separator)" }}
                    >
                      {(() => {
                        const key = `${row.no}-end`;
                        const isPlaying = playingKey === key;
                        const isLoading = loadingAudioKey === key;
                        return (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleAudio(row, "end");
                            }}
                            className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 transition-colors"
                            style={
                              isPlaying
                                ? { background: "var(--ios-green)", color: "#FFFFFF" }
                                : { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                            }
                            title="一键试听本条结尾最后 5 秒戛然而止原声"
                          >
                            {isLoading ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : isPlaying ? (
                              <Square size={9} fill="currentColor" />
                            ) : (
                              <Volume2 size={11} />
                            )}
                            <span>{isPlaying ? "停止试听" : "听结尾 5s"}</span>
                          </button>
                        );
                      })()}

                      <button
                        type="button"
                        disabled={loadingVideoKey === `${row.no}-end`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleOpenVideoPreview(row, "end");
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                        style={{
                          background: "var(--ios-ai-tint)",
                          color: "var(--ios-ai-text)",
                        }}
                        title="5 秒真实音画试看本条悬念收尾与静音落点"
                      >
                        {loadingVideoKey === `${row.no}-end` ? (
                          <Loader2 size={10} className="animate-spin" />
                        ) : (
                          <Video size={10} />
                        )}
                        <span>看结尾 5s</span>
                      </button>

                      <button
                        type="button"
                        disabled={swappingClipNo === row.no}
                        onClick={async (e) => {
                          e.stopPropagation();
                          setSwappingClipNo(row.no);
                          try {
                            await onSwapEnding(row.no);
                          } finally {
                            setSwappingClipNo(null);
                          }
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
                        style={{
                          background: "var(--ios-inset)",
                          color: "var(--ios-label-2)",
                        }}
                        title="保留此开头，智能切换至下一个高分且停顿充足的全新悬念结尾"
                      >
                        {swappingClipNo === row.no ? (
                          <Loader2 size={10} className="animate-spin" />
                        ) : (
                          <Shuffle size={10} />
                        )}
                        <span>换个结尾</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleOpenHdFrame(row, "end");
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                        style={{
                          background: "var(--ios-inset)",
                          color: "var(--ios-label-2)",
                        }}
                      >
                        <ZoomIn size={10} />
                        <span>高清封面</span>
                      </button>

                      {onExactTrim && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setWaveformTarget((prev) =>
                              prev?.clipNo === row.no && prev.target === "end"
                                ? null
                                : { clipNo: row.no, target: "end" },
                            );
                          }}
                          className="ios-press px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                          style={
                            waveformTarget?.clipNo === row.no && waveformTarget.target === "end"
                              ? { background: "var(--ios-green)", color: "#fff" }
                              : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                          }
                          title="展开真实 PCM 音频波形，鼠标拖拽 0.02s 级精修结尾戛然而止切点"
                        >
                          <Waves size={10} />
                          <span>波形精修</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {onExactTrim && waveformTarget?.clipNo === row.no && (
                <WaveformTrimBar
                  sessionId={session.sessionId}
                  workflowKind="series"
                  clipNo={row.no}
                  target={waveformTarget.target}
                  label={waveformTarget.target === "open" ? `第 ${row.no} 条 · 高光开头` : `第 ${row.no} 条 · 悬念结尾`}
                  onApplySec={(nextSec) => onExactTrim(row.no, waveformTarget.target, nextSec)}
                  onClose={() => setWaveformTarget(null)}
                />
              )}

              {/* 可展开：为什么选这个开头 & 同区间真实落选候选对比 */}
              <SeriesClipRationale
                row={row}
                expanded={expandedRationaleNo === row.no}
                onToggle={() => setExpandedRationaleNo((cur) => (cur === row.no ? null : row.no))}
                onSwitchOpenAnchor={onSwitchOpenAnchor}
              />
              {/* 单条人声音量调节条（-6dB ~ +6dB，60fps 实时读数，支持同步到全剧） */}
              {onAudioGainChange && (
                <VolumeGainSlider
                  compact
                  label="人声音量"
                  valueDb={row.audioGainDb ?? 0}
                  ariaLabel={`第 ${row.no} 条人声音量调节`}
                  onCommit={(nextDb) => void onAudioGainChange(row.no, nextDb)}
                  extraActions={
                    onBatchAudioGainChange ? (
                      <button
                        type="button"
                        disabled={batchAudioBusy}
                        onClick={() => void runBatchAudioGain(row.audioGainDb ?? 0)}
                        className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        title="把当前条的音量增益一键应用到本剧所有条"
                      >
                        {batchAudioBusy && <Loader2 size={10} className="animate-spin" />}
                        <span>{batchAudioBusy ? `正在同步 ${session.rows.length} 条…` : "应用到全部条"}</span>
                      </button>
                    ) : undefined
                  }
                />
              )}
            </article>
          );
        });
        })()}
      </div>

      {/* 底部主操作 */}
      <div className="flex justify-end pt-1 pb-6">
        <button
          type="button"
          onClick={onNextToStep3}
          className="ios-btn-primary ios-press px-7 py-3.5 text-[14px] font-semibold flex items-center gap-2"
        >
          <span>确认这 {session.rows.length} 条方案，去一键导入剪映</span>
          <ArrowRight size={15} />
        </button>
      </div>

      <SeriesPreviewModals
        lightboxFrame={lightboxFrame}
        loadingFrame={loadingFrame}
        onCloseLightbox={() => setLightboxFrame(null)}
        onToggleAudio={handleToggleAudio}
        videoPreview={videoPreview}
        onCloseVideoPreview={() => setVideoPreview(null)}
      />
    </div>
  );
}
