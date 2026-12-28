import { NoReviewMatches, ReviewFilters } from "./ReviewFilters";
import { formatBoundaryScore } from "./review-quality";
import { useReviewShortcuts } from "../hooks/useReviewShortcuts";
import { ArrowRight, Loader2, Lock, Unlock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CutPlanSessionDto, SeriesClipPatch } from "../../../shared/duanju-ipc";
import { SeriesClipRationale } from "./SeriesClipRationale";
import { SeriesDirectorOverview } from "./SeriesDirectorOverview";
import { SeriesPreviewModals } from "./SeriesPreviewModals";
import type { ToastTone } from "./ToastHost";
import { VolumeGainSlider } from "./VolumeGainSlider";
import { SeriesClipBoundaries } from "./SeriesClipBoundaries";
import { SeriesClipHeader } from "./SeriesClipHeader";
import { useSeriesPreview } from "../hooks/useSeriesPreview";

export interface Step2ReviewProps {
  session: CutPlanSessionDto;
  onBackToStep1: () => void;
  onNextToStep3: () => void;
  onNudge: (clipNo: number, target: "start" | "end", direction: -1 | 1) => Promise<void>;
  onTitleBlur: (clipNo: number, newTitle: string) => Promise<void>;
  onUpdateRows: (patch: SeriesClipPatch) => Promise<void>;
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

export function Step2Review({
  session,
  onBackToStep1,
  onNextToStep3,
  onNudge,
  onTitleBlur,
  onUpdateRows,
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
  const preview = useSeriesPreview(session.sessionId, onToast);
  const safeTotal = Math.max(1, session.inspection.totalDurationSec);
  const { videoPreview, setVideoPreview, lightboxFrame, setLightboxFrame, loadingFrame, handleToggleAudio } = preview;
  const [lockedRowNos, setLockedRowNos] = useState<number[]>(() =>
    session.rows.filter((r) => r.locked).map((r) => r.no),
  );
  const lockBusyRef = useRef(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [clearingFp, setClearingFp] = useState(false);
  const [waveformTarget, setWaveformTarget] = useState<{ clipNo: number; target: "open" | "end" } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<
    "all" | "locked" | "unlocked" | "ai" | "gate" | "blocked" | "repaired"
  >("all");

  useEffect(() => {
    setLockedRowNos((current) => {
      const available = new Set(session.rows.map((r) => r.no));
      return Array.from(new Set([
        ...current.filter((no) => available.has(no)),
        ...session.rows.filter((r) => r.locked).map((r) => r.no),
      ])).sort((a, b) => a - b);
    });
  }, [session.sessionId, session.rows]);

  useEffect(() => {
    if (filterMode === "blocked" && (session.healthSummary?.blockedCount ?? 0) === 0) {
      setFilterMode("all");
    } else if (filterMode === "repaired" && (session.healthSummary?.repairedWarnCount ?? 0) === 0) {
      setFilterMode("all");
    }
  }, [filterMode, session.healthSummary?.blockedCount, session.healthSummary?.repairedWarnCount]);

  const toggleLockRow = (clipNo: number, nextLocked?: boolean) => {
    if (lockBusyRef.current || !session.rows.some((r) => r.no === clipNo)) return;
    const targetLocked = nextLocked ?? !lockedRowNos.includes(clipNo);
    lockBusyRef.current = true;
    setLockBusy(true);
    setLockedRowNos((prev) =>
      targetLocked
        ? Array.from(new Set([...prev, clipNo])).sort((a, b) => a - b)
        : prev.filter((n) => n !== clipNo),
    );
    void onUpdateRows({ clipNo, locked: targetLocked })
      .catch((err) => {
        setLockedRowNos((prev) =>
          targetLocked ? prev.filter((n) => n !== clipNo) : [...prev, clipNo].sort((a, b) => a - b),
        );
        onToast?.(`锁定状态保存失败：${err instanceof Error ? err.message : String(err)}`, "warn");
      })
      .finally(() => {
        lockBusyRef.current = false;
        setLockBusy(false);
      });
  };

  const toggleAllLocks = () => {
    const nextLocked = lockedRowNos.length < session.rows.length;
    const targetNos = nextLocked ? session.rows.map((r) => r.no) : [];
    if (lockBusyRef.current) return;
    lockBusyRef.current = true;
    setLockBusy(true);
    setLockedRowNos(targetNos);
    void (async () => {
      try {
        for (const clipNo of session.rows.map((r) => r.no)) {
          await onUpdateRows({ clipNo, locked: nextLocked });
        }
      } catch (err) {
        setLockedRowNos(session.rows.filter((r) => r.locked).map((r) => r.no));
        onToast?.(`批量锁定保存失败：${err instanceof Error ? err.message : String(err)}`, "warn");
      } finally {
        lockBusyRef.current = false;
        setLockBusy(false);
      }
    })();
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

  const avgQuality = formatBoundaryScore(session.rows);

  const resetFilters = () => {
    setFilterMode("all");
    setSearchQuery("");
  };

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

  useReviewShortcuts({
    visible: filteredRows,
    selected: highlightedNo,
    select: handleSelectClip,
    preview: (row) => void handleToggleAudio(row, "end"),
    toggleLock: toggleLockRow,
    repair: onRepairClipHealth ? runClipRepair : undefined,
    previewOpen: Boolean(videoPreview || lightboxFrame),
    closePreview: () => videoPreview ? setVideoPreview(null) : setLightboxFrame(null),
  });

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

      <ReviewFilters
        options={[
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
        ]}
        value={filterMode}
        query={searchQuery}
        placeholder="搜标题 / 开头句 / 结尾句…"
        visible={filteredRows.length}
        total={session.rows.length}
        onQuery={setSearchQuery}
        onChange={setFilterMode}
        onReset={resetFilters}
      >
        <button
          type="button"
          disabled={lockBusy}
          onClick={toggleAllLocks}
          className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1"
        >
          {lockedRowNos.length >= session.rows.length ? <Unlock size={11} /> : <Lock size={11} />}
          <span>
            {lockedRowNos.length >= session.rows.length
              ? "全部解锁"
              : `全锁 (${lockedRowNos.length}/${session.rows.length})`}
          </span>
        </button>
      </ReviewFilters>

      {/* 成片剪辑卡片列表 */}
      <div className="space-y-3">
        {filteredRows.length === 0 ? (
          <NoReviewMatches onReset={resetFilters} />
        ) : filteredRows.map((row) => {
          const isHighlighted = highlightedNo === row.no;
          return (
            <article
              id={`muxi-clip-card-${row.no}`}
              key={row.no}
              onClick={() => setHighlightedNo(row.no)}
              aria-label={`第 ${row.no} 条切片`}
            className="review-card ios-card ios-card-interactive p-4 space-y-3"
              style={
                isHighlighted
                  ? {
                      borderColor: "var(--ios-blue)",
                      boxShadow: "0 0 0 3px var(--ios-blue-tint), var(--ios-shadow-card-hover)",
                    }
                  : undefined
              }
            >
              <SeriesClipHeader
                session={session}
                safeTotal={safeTotal}
                row={row}
                locked={lockedRowNos.includes(row.no)}
                repairing={repairingClipNo === row.no}
                reuseCount={openReuseCount.get(row.startAnchorId || row.openText) ?? 1}
                onRepair={onRepairClipHealth ? () => void runClipRepair(row.no) : undefined}
                toggleLockRow={toggleLockRow}
                onUpdateRows={onUpdateRows}
                stopAudioPlayback={preview.stopAudioPlayback}
                onTitleBlur={onTitleBlur}
                onSpawnVariant={onSpawnVariant}
                onDeleteClip={onDeleteClip}
                onExportSingleMp4={onExportSingleMp4}
              />
              <SeriesClipBoundaries
                row={row}
                sessionId={session.sessionId}
                preview={preview}
                onNudge={onNudge}
                onExactTrim={onExactTrim}
                onSwapEnding={onSwapEnding}
                waveformTarget={waveformTarget}
                setWaveformTarget={setWaveformTarget}
              />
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
        })}
      </div>

      {/* 底部主操作 */}
      <div className="review-footer">
        <span>筛选仅影响显示，交付包含全部 {session.rows.length} 条方案。</span>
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
