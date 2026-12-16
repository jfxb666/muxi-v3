import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Brain,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CopyPlus,
  Eye,
  Info,
  Loader2,
  Shuffle,
  Sparkles,
  Square,
  Star,
  Trash2,
  Video,
  Volume2,
  X,
  Zap,
  ZoomIn,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  CutPlanSessionDto,
  CutRowDto,
  PreviewClipFrameResultDto,
} from "../../../shared/duanju-ipc";
import { DramaCoverageTimeline, fmtMinSec, fmtTimecode } from "./AppleUi";

interface Step2ReviewProps {
  session: CutPlanSessionDto;
  onBackToStep1: () => void;
  onNextToStep3: () => void;
  onNudge: (clipNo: number, target: "start" | "end", direction: -1 | 1) => Promise<void>;
  onTitleBlur: (clipNo: number, newTitle: string) => Promise<void>;
  onSpawnVariant: (clipNo: number) => Promise<void>;
  onSwapEnding: (clipNo: number) => Promise<void>;
  onDeleteClip: (clipNo: number) => Promise<void>;
  onExportSingleMp4: (clipNo: number) => Promise<void>;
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
  onSpawnVariant,
  onSwapEnding,
  onDeleteClip,
  onExportSingleMp4,
}: Step2ReviewProps) {
  const [highlightedNo, setHighlightedNo] = useState<number | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [mutatingClipNo, setMutatingClipNo] = useState<number | null>(null);
  const [swappingClipNo, setSwappingClipNo] = useState<number | null>(null);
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
      <section className="ios-card p-5 space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h1 className="text-[19px] font-bold tracking-tight">
                《{session.dramaTitle}》· {session.rows.length} 条排片方案
              </h1>
              <span
                className="text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full flex items-center gap-1 shrink-0"
                style={{
                  background: session.validation.passed
                    ? "var(--ios-green-tint)"
                    : "var(--ios-orange-tint)",
                  color: session.validation.passed
                    ? "var(--ios-green-text)"
                    : "var(--ios-orange-text)",
                }}
              >
                {session.validation.passed ? (
                  <>
                    <CheckCircle2 size={12} />
                    <span>硬规则校验通过</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle size={12} />
                    <span>存在待微调项</span>
                  </>
                )}
              </span>

              {session.analysisModeUsed === "vision_direct" && (
                <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full ios-btn-ai flex items-center gap-1 shrink-0">
                  <Eye size={11} />
                  <span>
                    {session.visionQualityUsed === "director" ? "导演高清精看" : "视觉直看免 OCR"}
                  </span>
                </span>
              )}
              {session.analysisModeUsed === "text_ai" && (
                <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full ios-btn-ai flex items-center gap-1 shrink-0">
                  <Brain size={11} />
                  <span>AI 深度思考选点</span>
                </span>
              )}
              {session.pacingStrategyUsed && session.pacingStrategyUsed !== "balanced" && (
                <span
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0"
                  style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                >
                  {session.pacingStrategyUsed === "front_70_30" ? "黄金前段 7:3" : "前段加权 6:4"}
                </span>
              )}
              {session.cacheHits &&
                (session.cacheHits.audio ||
                  session.cacheHits.subtitles ||
                  session.cacheHits.directorBatches > 0) && (
                  <span
                    className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full flex items-center gap-1 shrink-0"
                    style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                    title="本次命中了本地素材指纹缓存，大幅跳过重复音频/字幕/分镜分析"
                  >
                    <Zap size={10} />
                    <span>缓存加速</span>
                  </span>
                )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onBackToStep1}
                className="ios-btn-glass ios-press px-3.5 py-2 text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap"
              >
                <ArrowLeft size={14} />
                <span>改素材/参数</span>
              </button>
              <button
                type="button"
                onClick={onNextToStep3}
                className="ios-btn-primary ios-press px-4.5 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <span>下一步：导入剪映草稿</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </div>

          <p className="text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
            每条已自动截取开头/结尾首帧画面与原声试听；点击「听开头 4s / 听结尾 5s」瞬间验收戛然而止，或一键衍生同开头不同结尾变体。
          </p>
        </div>

        {/* 一体化 Apple Health 统计横条 */}
        <div
          className="grid grid-cols-2 md:grid-cols-4 rounded-2xl py-2.5"
          style={{
            background: "var(--ios-subcard)",
            border: "1px solid var(--ios-separator)",
          }}
        >
          <div className="px-4">
            <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
              时长跨度
            </div>
            <div className="text-[13.5px] font-semibold tabular-nums mt-0.5">
              {fmtMinSec(session.validation.minTotalSec)} – {fmtMinSec(session.validation.maxTotalSec)}
            </div>
          </div>

          <div className="px-4" style={{ borderLeft: "1px solid var(--ios-separator)" }}>
            <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
              结尾唯一 · 均分
            </div>
            <div
              className="text-[13.5px] font-semibold tabular-nums mt-0.5"
              style={{ color: "var(--ios-blue-text)" }}
            >
              {session.validation.uniqueEndings}/{session.rows.length} 唯一 · ★ {avgQuality}
            </div>
          </div>

          <div className="px-4" style={{ borderLeft: "1px solid var(--ios-separator)" }}>
            <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
              句尾静音卡点
            </div>
            <div
              className="text-[13.5px] font-semibold tabular-nums mt-0.5"
              style={{ color: "var(--ios-green-text)" }}
            >
              {session.validation.audioPassCount} / {session.rows.length} 戛然而止
            </div>
          </div>

          <div className="px-4" style={{ borderLeft: "1px solid var(--ios-separator)" }}>
            <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
              识别链路与附加项
            </div>
            <div className="text-[12.5px] font-semibold mt-0.5 truncate" title={sourceLabel}>
              {sourceLabel}
              {session.overlay ? " · 含模板" : ""}
              {session.rows.some((r) => Boolean(r.outroId)) ? " · 含片尾" : ""}
            </div>
          </div>
        </div>

        {/* AI 剧情思考与看片总结条 */}
        {session.aiSummary && (
          <div
            className="rounded-2xl px-4 py-3 text-[12px] flex items-start gap-2.5"
            style={{
              background: "var(--ios-ai-tint)",
              border: "1px solid var(--ios-ai-border)",
              color: "var(--ios-label)",
            }}
          >
            <Sparkles size={15} className="shrink-0 mt-0.5" style={{ color: "var(--ios-ai-text)" }} />
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold text-[11.5px]" style={{ color: "var(--ios-ai-text)" }}>
                AI 剧情洞察{session.aiModelUsed ? `（${session.aiModelUsed}）` : ""}
              </div>
              <p className="leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                {session.aiSummary}
              </p>
            </div>
          </div>
        )}

        {/* 整剧时间轴错落覆盖地图 */}
        <DramaCoverageTimeline
          totalDurationSec={safeTotal}
          rows={session.rows}
          highlightedNo={highlightedNo}
          onSelectClip={handleSelectClip}
        />

        {session.validation.violations.length > 0 && (
          <div
            className="rounded-2xl px-3.5 py-2.5 text-[12px] space-y-1"
            style={{
              background: "var(--ios-red-tint)",
              border: "1px solid var(--ios-red-border)",
              color: "var(--ios-red-text)",
            }}
          >
            {session.validation.violations.map((v, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{v}</span>
              </div>
            ))}
          </div>
        )}

        {session.validation.warnings.length > 0 && (
          <div
            className="rounded-2xl px-3.5 py-2.5 text-[12px] space-y-1"
            style={{
              background: "var(--ios-orange-tint)",
              border: "1px solid var(--ios-orange-border)",
              color: "var(--ios-orange-text)",
            }}
          >
            {session.validation.warnings.slice(0, 4).map((w, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <Info size={14} className="shrink-0 mt-0.5" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 成片剪辑卡片列表 */}
      <div className="space-y-3">
        {session.rows.map((row) => {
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

                  {row.storyArc && (
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-full truncate max-w-[180px]"
                      style={{
                        background: "var(--ios-ai-tint)",
                        color: "var(--ios-ai-text)",
                      }}
                      title={row.storyArc}
                    >
                      {row.storyArc}
                    </span>
                  )}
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
                    </div>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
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

      {/* Apple Liquid Glass 高清原帧放大审片弹窗 */}
      {(lightboxFrame || loadingFrame) && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="高清原帧预览"
          onClick={() => !loadingFrame && setLightboxFrame(null)}
          className="fixed inset-0 z-50 ios-sheet-backdrop flex items-center justify-center p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="ios-sheet w-full max-w-md p-4 space-y-3"
          >
            {loadingFrame || !lightboxFrame ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2.5">
                <Loader2 size={24} className="animate-spin" style={{ color: "var(--ios-blue)" }} />
                <span className="text-[12.5px]" style={{ color: "var(--ios-label-2)" }}>
                  正在抽取 540×960 高清原帧…
                </span>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[14px] font-bold truncate">{lightboxFrame.label}</div>
                    <div
                      className="text-[11.5px] font-mono tabular-nums"
                      style={{ color: "var(--ios-label-3)" }}
                    >
                      EP{lightboxFrame.episodeNum} @ {fmtTimecode(lightboxFrame.localSec)}（abs{" "}
                      {lightboxFrame.absSec.toFixed(1)}s）
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLightboxFrame(null)}
                    aria-label="关闭原帧预览"
                    className="ios-btn-glass ios-press w-7 h-7 rounded-full flex items-center justify-center shrink-0"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="flex justify-center">
                  <img
                    src={lightboxFrame.imageDataUrl}
                    alt={lightboxFrame.label}
                    className="max-h-[60vh] rounded-2xl object-contain shadow-lg"
                    style={{ border: "1px solid var(--ios-separator-strong)" }}
                  />
                </div>

                <div
                  className="rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2"
                  style={{ background: "var(--ios-subcard)" }}
                >
                  <p className="text-[12.5px] font-medium leading-snug select-text min-w-0">
                    「{lightboxFrame.quote}」
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleToggleAudio(lightboxFrame.row, lightboxFrame.part)}
                    className="ios-press shrink-0 px-2.5 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                    style={{
                      background:
                        lightboxFrame.part === "open"
                          ? "var(--ios-blue-tint)"
                          : "var(--ios-green-tint)",
                      color:
                        lightboxFrame.part === "open"
                          ? "var(--ios-blue-text)"
                          : "var(--ios-green-text)",
                    }}
                  >
                    <Volume2 size={11} />
                    <span>{lightboxFrame.part === "open" ? "试听开头" : "试听结尾"}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
