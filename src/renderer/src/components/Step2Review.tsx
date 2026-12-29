import { NoReviewMatches, ReviewFilters } from "./ReviewFilters";
import { ReviewTriageBar, useReviewTriage } from "./ReviewTriageBar";
import { formatBoundaryScore } from "./review-quality";
import { locksAfterPartialBatch, reconcileLockedClipNos } from "./mashup-step2-review-helpers";
import { useReviewShortcuts } from "../hooks/useReviewShortcuts";
import { ArrowRight, Loader2, Lock, Unlock } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ClipTranscriptWindowDto, CutPlanSessionDto, SeriesClipPatch, SeriesPackagingConfigDto } from "../../../shared/duanju-ipc";
import { toSafeUiError } from "../../../shared/ui-error";
import { SeriesClipRationale } from "./SeriesClipRationale";
import { SeriesDirectorOverview } from "./SeriesDirectorOverview";
import { SeriesPreviewModals } from "./SeriesPreviewModals";
import type { ToastTone } from "./ToastHost";
import { VolumeGainSlider } from "./VolumeGainSlider";
import { SeriesClipBoundaries } from "./SeriesClipBoundaries";
import { SeriesClipHeader } from "./SeriesClipHeader";
import { useSeriesPreview } from "../hooks/useSeriesPreview";
import { StudioMonitorPane, type InlinePreviewValue } from "./StudioMonitorPane";
import { TranscriptQuickCutPanel } from "./TranscriptQuickCutPanel";
import { SeriesPackagingBar, sameSeriesPackagingFields } from "./SeriesPackagingBar";
import { DEFAULT_SERIES_PACKAGING_CONFIG, normalizeSeriesPackagingConfig, type SafeZonePlatform } from "../../../shared/studio-presets";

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
  packagingConfig?: Partial<SeriesPackagingConfigDto> | null;
  onUpdatePackaging?: (next: SeriesPackagingConfigDto) => Promise<void> | void;
  inlineVideoPreview?: InlinePreviewValue | null;
  loadingInlineVideo?: boolean;
  onPlayInlineVideo?: (clipNo: number, part: "open" | "end") => Promise<InlinePreviewValue | void> | InlinePreviewValue | void;
  onClearInlineVideo?: () => void;
  onLoadTranscriptWindow?: (clipNo: number) => Promise<ClipTranscriptWindowDto>;
  onUpdateAnchorText?: (anchorId: string, text: string) => Promise<void> | void;
  onJumpClipToAnchor?: (clipNo: number, anchorId: string, target: "start" | "end") => Promise<void> | void;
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
  packagingConfig,
  onUpdatePackaging,
  inlineVideoPreview,
  loadingInlineVideo,
  onPlayInlineVideo,
  onClearInlineVideo,
  onLoadTranscriptWindow,
  onUpdateAnchorText,
  onJumpClipToAnchor,
}: Step2ReviewProps) {
  const [repairingClipNo, setRepairingClipNo] = useState<number | null>(null);
  const [repairingAll, setRepairingAll] = useState(false);
  const repairingClipRef = useRef<number | null>(null);
  const repairingAllRef = useRef(false);
  const [batchAudioBusy, setBatchAudioBusy] = useState(false);
  const batchAudioBusyRef = useRef(false);
  const [expandedRationaleNo, setExpandedRationaleNo] = useState<number | null>(null);
  const [reportExpanded, setReportExpanded] = useState(false);
  const preview = useSeriesPreview(session.sessionId, onToast);
  const clearInlineVideo = onClearInlineVideo ?? preview.clearInlineVideo;
  const safeTotal = Math.max(1, session.inspection.totalDurationSec);
  const { videoPreview, lightboxFrame, loadingFrame, handleToggleAudio, closePreview } = preview;
  const [localLocks, setLockedRowNos] = useState<number[]>(() =>
    session.rows.filter((r) => r.locked).map((r) => r.no),
  );
  const lockBusyRef = useRef(false);
  const lockSessionIdRef = useRef(session.sessionId);
  const pendingLockBatch = useRef<number[] | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [clearingFp, setClearingFp] = useState(false);
  const [waveformTarget, setWaveformTarget] = useState<{ clipNo: number; target: "open" | "end" } | null>(null);
  const review = useReviewTriage<"unlocked" | "ai" | "gate">(session, localLocks);
  const { lockedNos: lockedRowNos, selectedNo: highlightedNo, filterMode, setFilterMode, resetFilters } = review;
  const filteredRows = review.visible.map(item => session.rows[item.index]);
  const highlightedRow = session.rows.find((item) => item.no === highlightedNo) ?? session.rows[0] ?? null;
  const [monitorTab, setMonitorTab] = useState<"monitor" | "transcript">("monitor");
  const normalizedExternalPackaging = normalizeSeriesPackagingConfig(packagingConfig ?? session.packaging ?? DEFAULT_SERIES_PACKAGING_CONFIG);
  const [localPackaging, setLocalPackaging] = useState(() => normalizedExternalPackaging);
  const effectivePackaging = localPackaging;
  useLayoutEffect(() => {
    setLocalPackaging((current) => sameSeriesPackagingFields(current, normalizedExternalPackaging) ? current : normalizedExternalPackaging);
  }, [
    normalizedExternalPackaging.dedupIntensity,
    normalizedExternalPackaging.enableHookTitleBanner,
    normalizedExternalPackaging.hookTitleStyle,
    normalizedExternalPackaging.subtitleBurnInStyle,
    normalizedExternalPackaging.bgmFilePath,
    normalizedExternalPackaging.bgmVolumeDb,
    normalizedExternalPackaging.safeZonePlatform,
  ]);
  const updatePackaging = async (next: SeriesPackagingConfigDto) => {
    setLocalPackaging(next);
    try {
      await onUpdatePackaging?.(next);
    } catch (err) {
      setLocalPackaging((current) => current === next ? normalizedExternalPackaging : current);
      throw new Error(toSafeUiError(err).safeMessage);
    }
  };
  const busyId = useId();
  const busyReason = rerunningAi ? "正在重排方案，请等待完成。"
    : lockBusy ? "正在保存锁定状态，请等待完成。"
    : repairingAll ? "正在批量修复和复检，请等待完成。"
    : repairingClipNo !== null ? `正在修复和复检第 ${repairingClipNo} 条，请等待完成。`
    : batchAudioBusy ? "正在同步音量，请等待完成。"
    : clearingFp ? "正在清空防撞库，请等待完成。" : undefined;
  const busyProps = { disabled: Boolean(busyReason), title: busyReason, "aria-describedby": busyReason ? busyId : undefined };

  useLayoutEffect(() => {
    const sessionChanged = lockSessionIdRef.current !== session.sessionId;
    lockSessionIdRef.current = session.sessionId;
    const batch = pendingLockBatch.current;
    setLockedRowNos((current) => reconcileLockedClipNos(current, sessionChanged, session.rows, batch));
  }, [session.sessionId, session.rows]);

  const toggleLockRow = (clipNo: number, nextLocked?: boolean) => {
    if (busyReason || lockBusyRef.current || !session.rows.some((r) => r.no === clipNo)) return;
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
        onToast?.(`锁定状态保存失败：${toSafeUiError(err).safeMessage}`, "warn");
      })
      .finally(() => {
        lockBusyRef.current = false;
        setLockBusy(false);
      });
  };

  const toggleAllLocks = () => {
    if (busyReason || lockBusyRef.current) return;
    const allNos = session.rows.map((row) => row.no);
    const nextLocked = lockedRowNos.length < allNos.length;
    const succeeded = new Set<number>();
    pendingLockBatch.current = allNos;
    lockBusyRef.current = true;
    setLockBusy(true);
    setLockedRowNos(nextLocked ? allNos : []);
    void (async () => {
      try {
        for (const clipNo of allNos) {
          await onUpdateRows({ clipNo, locked: nextLocked });
          succeeded.add(clipNo);
        }
      } catch (err) {
        setLockedRowNos(locksAfterPartialBatch(allNos, lockedRowNos, succeeded, nextLocked));
        onToast?.(`批量锁定保存失败：${toSafeUiError(err).safeMessage}`, "warn");
      } finally {
        pendingLockBatch.current = null;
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
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setClearingFp(false);
    }
  };

  const runClipRepair = async (clipNo: number) => {
    if (!onRepairClipHealth) return;
    if (busyReason || lockBusyRef.current || repairingAllRef.current || repairingClipRef.current !== null) {
      onToast?.(busyReason ?? "请等待当前操作完成。", "info");
      return;
    }
    if (lockedRowNos.includes(clipNo)) {
      onToast?.(`请先解锁第 ${clipNo} 条再修复。`, "info");
      return;
    }
    repairingClipRef.current = clipNo;
    setRepairingClipNo(clipNo);
    try {
      await onRepairClipHealth(clipNo);
      onToast?.(`第 ${clipNo} 条已完成体检与自动修复/复检`, "success");
    } catch (err) {
      onToast?.(
        `第 ${clipNo} 条修复/复检失败：${toSafeUiError(err).safeMessage}`,
        "warn",
      );
    } finally {
      repairingClipRef.current = null;
      setRepairingClipNo(null);
    }
  };

  const runRepairAll = async () => {
    if (!onRepairAllHealth) return;
    if (busyReason || lockBusyRef.current || repairingAllRef.current || repairingClipRef.current !== null) {
      onToast?.(busyReason ?? "请等待当前操作完成。", "info");
      return;
    }
    repairingAllRef.current = true;
    setRepairingAll(true);
    try {
      // 短剧整批接口会改动所有未通过的行。存在锁定项时只逐条提交未锁定的目标。
      if (lockedRowNos.length) {
        if (!onRepairClipHealth || !review.repairableNos.length) return;
        for (const no of review.repairableNos) await onRepairClipHealth(no);
      } else {
        await onRepairAllHealth();
      }
      onToast?.("整批修复/复检已完成，请按最新体检结果处理剩余拦截或提醒", "success");
    } catch (err) {
      onToast?.(`整批修复/复检失败：${toSafeUiError(err).safeMessage}`, "warn");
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
      onToast?.(`批量音量同步失败：${toSafeUiError(err).safeMessage}`, "warn");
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

  const sourceLabel =
    session.subtitleSource === "vision_direct"
      ? "视觉模型直看（免 OCR）"
      : session.subtitleSource === "win_ocr"
      ? "离线画面字幕 OCR"
      : session.subtitleSource === "whisper"
      ? "离线语音转写"
      : "人声能量句群";

  const avgQuality = formatBoundaryScore(session.rows);

  useReviewShortcuts({
    visible: filteredRows,
    selected: highlightedNo,
    select: review.selectClip,
    preview: (row) => {
      if (!busyReason) void handleToggleAudio(row, "end");
    },
    toggleLock: toggleLockRow,
    repair: onRepairClipHealth ? runClipRepair : undefined,
    previewOpen: Boolean(videoPreview || lightboxFrame || loadingFrame),
    closePreview,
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
        pendingCount={review.pendingCount}
        healthSummary={review.healthSummary}
        repairableCount={review.repairableNos.length}
        busyReason={busyReason}
        busyId={busyId}
        repairDisabledReason={lockedRowNos.length && !onRepairClipHealth ? "当前仅支持整批复检，请先解锁全部成片。" : undefined}
        clearingFp={clearingFp}
        rerunningAi={rerunningAi}
        repairingAll={repairingAll}
        onBackToStep1={onBackToStep1}
        onNextToStep3={onNextToStep3}
        onRerunAi={onRerunAi}
        onOpenRunLog={onOpenRunLog}
        onResetFingerprints={handleResetFingerprints}
        onSelectClip={review.selectClip}
        onFilterBlocked={() => setFilterMode("blocked")}
        onFilterRepaired={() => setFilterMode("repaired")}
        onRepairAll={onRepairAllHealth ? () => void runRepairAll() : undefined}
      />

      <SeriesPackagingBar
        session={session}
        packaging={effectivePackaging}
        onUpdatePackaging={updatePackaging}
        disabledReason={busyReason}
      />

      <ReviewTriageBar {...review.barProps} />
      <ReviewFilters
        options={[
          { id: "unlocked", label: `未锁 (${review.unlockedCount})` },
          { id: "ai", label: "AI 严选" },
          { id: "gate", label: "04 精修" },
        ]}
        value={filterMode}
        query={review.searchQuery}
        placeholder="搜标题 / 开头句 / 结尾句…"
        visible={filteredRows.length}
        total={session.rows.length}
        onQuery={review.setSearchQuery}
        onChange={setFilterMode}
        onReset={resetFilters}
      >
        <button
          type="button"
          {...busyProps}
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

      <div className="studio-split-workspace">
      {/* 成片剪辑卡片列表 */}
      <fieldset {...busyProps} aria-label="短剧成片" className="min-w-0 space-y-3">
        {filteredRows.length === 0 ? (
          <NoReviewMatches onReset={resetFilters} />
        ) : review.visible.map(item => {
          const row = session.rows[item.index];
          const isHighlighted = highlightedNo === row.no;
          return (
            <article
              id={`muxi-clip-card-${row.no}`}
              key={row.no}
              tabIndex={-1}
              aria-current={isHighlighted || undefined}
              onClick={() => review.highlight(row.no)}
              onFocus={() => review.highlight(row.no)}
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
              {item.violation && <p className="tone-danger text-[12px] break-words">硬规则阻塞 · {item.violation}</p>}
              {item.status === "pending" && row.health?.status === "pass" && (
                <div className="tone-warn text-[12px] flex flex-wrap items-center gap-2">
                  <span>待复核 · {item.warning ?? "请试听确认音频切点"}</span>
                  {!item.locked && onRepairClipHealth && (
                    <button
                      type="button"
                      {...busyProps}
                      className="ios-btn-tinted ios-press px-2"
                      onClick={() => void runClipRepair(row.no)}
                    >
                      重新复检第 {row.no} 条
                    </button>
                  )}
                </div>
              )}
              {item.locked && (row.health?.status !== "pass" || item.status === "pending") && (
                <p className="tone-warn text-[12px]">已锁定，请先解锁再修复或复检。</p>
              )}
              <SeriesClipHeader
                session={session}
                safeTotal={safeTotal}
                row={row}
                locked={item.locked}
                repairing={repairingClipNo === row.no}
                reuseCount={openReuseCount.get(row.startAnchorId || row.openText) ?? 1}
                onRepair={onRepairClipHealth && !item.locked ? () => void runClipRepair(row.no) : undefined}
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
                        {...busyProps}
                        onClick={() => void runBatchAudioGain(row.audioGainDb ?? 0)}
                        className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        title={busyReason ?? "把当前条的音量增益一键应用到本剧所有条"}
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
      </fieldset>

      <aside className="min-w-0" aria-label="审片工作台">
        <div className="flex flex-wrap gap-1.5 mb-2" role="tablist" aria-label="监看工作台">
          <button type="button" role="tab" aria-selected={monitorTab === "monitor"} className="ios-btn-glass ios-press px-2.5 py-1.5 rounded-full text-[11px]" onClick={() => setMonitorTab("monitor")}>监看预览</button>
          <button type="button" role="tab" aria-selected={monitorTab === "transcript"} className="ios-btn-glass ios-press px-2.5 py-1.5 rounded-full text-[11px]" onClick={() => {
            clearInlineVideo();
            setMonitorTab("transcript");
          }}>台词快剪</button>
        </div>
        {monitorTab === "monitor" ? (
          <StudioMonitorPane
            session={session}
            row={highlightedRow}
            highlightedNo={highlightedNo ?? undefined}
            packaging={effectivePackaging}
            locked={highlightedRow ? lockedRowNos.includes(highlightedRow.no) : false}
            inlineVideoPreview={inlineVideoPreview === undefined ? preview.inlineVideoPreview : inlineVideoPreview}
            loadingInlineVideo={loadingInlineVideo ?? preview.loadingInlineVideo}
            onPlayInlineVideo={onPlayInlineVideo ?? preview.handlePlayInlineVideo}
            onClearInlineVideo={clearInlineVideo}
            onSafeZonePlatformChange={(platform: SafeZonePlatform) => {
              void updatePackaging({ ...effectivePackaging, safeZonePlatform: platform })
                .catch((err) => onToast?.(`安全区保存失败：${toSafeUiError(err).safeMessage}`, "warn"));
            }}
            onListen={(part) => { if (highlightedRow) void handleToggleAudio(highlightedRow, part); }}
            onNudge={(target, direction) => { if (highlightedRow) void onNudge(highlightedRow.no, target, direction); }}
            onSwapEnding={highlightedRow ? () => void onSwapEnding(highlightedRow.no) : undefined}
            onToggleLock={highlightedRow ? () => toggleLockRow(highlightedRow.no) : undefined}
            onRepair={highlightedRow && onRepairClipHealth ? () => void runClipRepair(highlightedRow.no) : undefined}
            onExportSingleMp4={highlightedRow ? () => void onExportSingleMp4(highlightedRow.no) : undefined}
            disabledReason={busyReason}
            repairDisabledReason={highlightedRow && lockedRowNos.includes(highlightedRow.no) ? "当前条已锁定，请先解锁" : undefined}
          />
        ) : (
          <TranscriptQuickCutPanel
            session={session}
            row={highlightedRow}
            locked={highlightedRow ? lockedRowNos.includes(highlightedRow.no) : false}
            onLoadTranscriptWindow={onLoadTranscriptWindow}
            onUpdateAnchorText={onUpdateAnchorText}
            onJumpClipToAnchor={onJumpClipToAnchor}
          />
        )}
      </aside>
      </div>

      {/* 底部主操作 */}
      <div className="review-footer">
        <span>筛选仅影响显示，交付包含全部 {session.rows.length} 条方案。</span>
        <button
          type="button"
          {...busyProps}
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
        onCloseLightbox={closePreview}
        onToggleAudio={handleToggleAudio}
        videoPreview={videoPreview}
        onCloseVideoPreview={closePreview}
      />
    </div>
  );
}
