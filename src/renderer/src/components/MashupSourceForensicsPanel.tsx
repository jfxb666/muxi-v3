import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Loader2,
  RefreshCw,
  Volume2,
} from "lucide-react";
import { useId } from "react";
import type {
  MashupAiQualityMode,
  MashupPlanSessionDto,
  MashupSourceItemDto,
} from "../../../shared/duanju-ipc";
import { redactUiMessage } from "../../../shared/ui-error";
import { DisabledReasonHint } from "./GateBlockerBanner";

interface MashupSourceForensicsPanelProps {
  session: MashupPlanSessionDto;
  activeSources: MashupSourceItemDto[];
  showDirectorReport: boolean;
  onToggleDirectorReport: () => void;
  showSources: boolean;
  onToggleSources: () => void;
  rerunMode: MashupAiQualityMode;
  onChangeRerunMode: (mode: MashupAiQualityMode) => void;
  rerunningAi: boolean;
  lockedClipNos: number[];
  unlockedCount: number;
  playingNote: string | null;
  onRerunAi: (overrideMode?: MashupAiQualityMode, lockedClipNos?: number[]) => Promise<void>;
  onUpdateSourceBoundary: (
    sourceId: string,
    patch: { hookEndSec?: number; ctaTrimStartSec?: number },
  ) => Promise<void>;
}

export function MashupSourceForensicsPanel({
  session,
  activeSources,
  showDirectorReport,
  onToggleDirectorReport,
  showSources,
  onToggleSources,
  rerunMode,
  onChangeRerunMode,
  rerunningAi,
  lockedClipNos,
  unlockedCount,
  playingNote,
  onRerunAi,
  onUpdateSourceBoundary,
}: MashupSourceForensicsPanelProps) {
  const hintId = useId();
  const busyReason = rerunningAi ? "正在重新审核成片，请稍候" : undefined;
  const lockedReason = lockedClipNos.length > 0 && unlockedCount === 0
    ? "当前全部成片已锁定，请先解锁再重审" : undefined;
  const rerunReason = busyReason ?? lockedReason;
  return (
    <>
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
              <div className="text-[12px] opacity-90 select-text">{redactUiMessage(session.aiDegradedReason)}</div>
              <div className="text-[11px] opacity-80">
                提示：可先在右上角切换可用模型，再点右侧按钮一键重审，无需重扫素材。
              </div>
              <DisabledReasonHint id={hintId} reason={lockedReason} />
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              value={rerunMode}
              onChange={(e) => onChangeRerunMode(e.target.value as MashupAiQualityMode)}
              className="ios-input px-2 py-1 text-[11.5px]"
              disabled={rerunningAi}
              title={busyReason}
            >
              <option value="director_deep">满血 AI 导演</option>
              <option value="vision_director">视觉+文本双模态</option>
            </select>
            <button
              type="button"
              disabled={Boolean(rerunReason)}
              title={rerunReason}
              aria-describedby={lockedReason ? hintId : undefined}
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

      {session.directorReport && (
        <section className="ios-card overflow-hidden">
          <button
            type="button"
            onClick={onToggleDirectorReport}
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

      <section className="ios-card overflow-hidden">
        <button
          type="button"
          onClick={onToggleSources}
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
                    <div className="mt-1.5 space-y-1 text-[10.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                      <div style={{ color: src.hasDistinctHook ? "var(--ios-green-text)" : "var(--ios-orange-text)" }}>
                        前贴判定：{src.hasDistinctHook ? "有独立片头前贴" : "无独立片头前贴，使用原片开场兜底"}
                      </div>
                      {src.hookDetectionNote && (
                        <p
                          data-testid="mashup-source-hook-detection"
                          className="whitespace-pre-wrap break-words select-text"
                        >
                          检测依据：{src.hookDetectionNote}
                        </p>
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
    </>
  );
}
