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
  Music,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type {
  MashupAiQualityMode,
  MashupDepthMode,
  MashupPlanSessionDto,
  PreviewClipVideoResultDto,
} from "../../../shared/duanju-ipc";
import { VolumeGainSlider } from "./VolumeGainSlider";

interface MashupStep2ReviewProps {
  session: MashupPlanSessionDto;
  playingNote: string | null;
  videoPreview: PreviewClipVideoResultDto | null;
  loadingVideoPreview: boolean;
  rerunningAi: boolean;
  onBackToStep1: () => void;
  onNextToStep3: () => void;
  onOpenRunLog: () => void;
  onRerunAi: (overrideMode?: MashupAiQualityMode) => Promise<void>;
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
      bgmFilePath?: string | null;
      bgmVolumeDb?: number;
      deleteClip?: boolean;
    },
  ) => Promise<void>;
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
  onPreviewAudio,
  onPreviewVideo,
  onCloseVideoPreview,
}: MashupStep2ReviewProps) {
  const [showSources, setShowSources] = useState(false);
  const [showDirectorReport, setShowDirectorReport] = useState(Boolean(session.directorReport));
  const [expandedClipNos, setExpandedClipNos] = useState<number[]>([1]);
  const [rerunMode, setRerunMode] = useState<MashupAiQualityMode>(
    session.aiQualityMode === "vision_director" ? "vision_director" : "director_deep",
  );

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
            disabled={rerunningAi}
            onClick={() => void onRerunAi(rerunMode)}
            className="ios-btn-tinted ios-press px-3.5 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            title="复用本地音视频与双轨字幕缓存，直接用当前选中的云端 AI 模型重新审核排片（免重跑 8 分钟分析）"
          >
            {rerunningAi ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span>{rerunningAi ? "AI 导演重审中…" : "重新 AI 审核"}</span>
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
              disabled={rerunningAi}
              onClick={() => void onRerunAi(rerunMode)}
              className="ios-btn-primary ios-press px-3.5 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              {rerunningAi ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{rerunningAi ? "正在重新调用 AI…" : "一键重新 AI 导演审核"}</span>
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

      {/* Mashup Clip Cards */}
      <div className="space-y-3">
        {session.clips.map((clip) => {
          const expanded = expandedClipNos.includes(clip.no);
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
            <article key={`${session.sessionId}-${clip.no}`} className="ios-card p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  {/* 3-frame preview strip */}
                  <div className="flex items-center gap-1 shrink-0">
                    {[
                      { url: clip.openThumbDataUrl, alt: `第 ${clip.no} 条前贴画面` },
                      { url: clip.spliceThumbDataUrl, alt: `第 ${clip.no} 条正片接点` },
                      { url: clip.endThumbDataUrl, alt: `第 ${clip.no} 条收尾画面` },
                    ].map((th, i) =>
                      th.url ? (
                        <img
                          key={i}
                          src={th.url}
                          alt={th.alt}
                          className="w-11 h-16 rounded-lg object-cover border"
                          style={{ borderColor: "var(--ios-separator)" }}
                        />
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
                    </div>
                  </div>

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
