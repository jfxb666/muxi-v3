import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Shuffle,
  Square,
  Star,
  Video,
  Volume2,
  Waves,
  ZoomIn,
} from "lucide-react";
import { useState, type Dispatch, type SetStateAction } from "react";
import type { CutRowDto } from "../../../shared/duanju-ipc";
import { fmtTimecode } from "./AppleUi";
import { WaveformTrimBar } from "./WaveformTrimBar";
import type { Step2ReviewProps } from "./Step2Review";
import type { useSeriesPreview } from "../hooks/useSeriesPreview";

interface SeriesClipBoundariesProps extends Pick<Step2ReviewProps, "onNudge" | "onExactTrim" | "onSwapEnding"> {
  row: CutRowDto;
  sessionId: string;
  preview: ReturnType<typeof useSeriesPreview>;
  waveformTarget: { clipNo: number; target: "open" | "end" } | null;
  setWaveformTarget: Dispatch<SetStateAction<SeriesClipBoundariesProps["waveformTarget"]>>;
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

export function SeriesClipBoundaries({
  row, sessionId, preview, onNudge, onExactTrim, onSwapEnding, waveformTarget, setWaveformTarget,
}: SeriesClipBoundariesProps) {
  const { handleOpenHdFrame } = preview;
  const [swapping, setSwapping] = useState(false);
  const openQ = row.openScore !== undefined ? scoreBadgeStyle(row.openScore) : null;
  const endQ = row.endScore !== undefined ? scoreBadgeStyle(row.endScore) : null;
  return (
    <>
      <div className="boundary-grid">
        {/* 高光开头面板 */}
        <div role="group" aria-label={`第 ${row.no} 条高光开头`} className="boundary-panel ios-subcard">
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
              EP{row.startEpisodeNum}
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
            <div className="boundary-title min-w-0 flex-wrap">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span
                  className="text-[12.5px] font-bold shrink-0"
                  style={{ color: "var(--ios-blue-text)" }}
                >
                  高光开头
                </span>
                <span className="boundary-time">{fmtTimecode(row.startLocalSec)}</span>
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
              <div className="ios-stepper shrink-0" role="group" aria-label="高光开头逐句微调">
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
                起句预留 {row.startLeadSec.toFixed(2)}s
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

            <div
              className="boundary-tools"
              style={{ borderTop: "1px solid var(--ios-separator)" }}
            >
              <PreviewButtons row={row} part="open" preview={preview} />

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
                  aria-expanded={waveformTarget?.clipNo === row.no && waveformTarget.target === "open"}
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
          role="group" aria-label={`第 ${row.no} 条悬念结尾`} className="boundary-panel ios-subcard"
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
              EP{row.endEpisodeNum}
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
            <div className="boundary-title">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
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
                <span className="boundary-time">{fmtTimecode(row.endLocalSec)}</span>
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
              <div className="ios-stepper shrink-0" role="group" aria-label="悬念结尾逐句微调">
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

            <div
              className="boundary-tools"
              style={{ borderTop: "1px solid var(--ios-separator)" }}
            >
              <PreviewButtons row={row} part="end" preview={preview} />
              <button
                type="button"
                disabled={swapping}
                title={swapping ? "正在更换悬念结尾，请稍候" : "保留此开头，智能切换至下一个高分且停顿充足的全新悬念结尾"}
                onClick={async (e) => {
                  e.stopPropagation();
                  setSwapping(true);
                  try {
                    await onSwapEnding(row.no);
                  } finally {
                    setSwapping(false);
                  }
                }}
                className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
                style={{
                  background: "var(--ios-inset)",
                  color: "var(--ios-label-2)",
                }}
              >
                {swapping ? (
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
                  aria-expanded={waveformTarget?.clipNo === row.no && waveformTarget.target === "end"}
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
          sessionId={sessionId}
          workflowKind="series"
          clipNo={row.no}
          target={waveformTarget.target}
          label={waveformTarget.target === "open" ? `第 ${row.no} 条 · 高光开头` : `第 ${row.no} 条 · 悬念结尾`}
          onApplySec={(nextSec) => onExactTrim(row.no, waveformTarget.target, nextSec)}
          onClose={() => setWaveformTarget(null)}
        />
      )}
    </>
  );
}

function PreviewButtons({ row, part, preview }: Pick<SeriesClipBoundariesProps, "row" | "preview"> & {
  part: "open" | "end";
}) {
  const key = `${row.no}-${part}`;
  const { playingKey, loadingAudioKey, loadingVideoKey, handleToggleAudio, handleOpenVideoPreview } = preview;
  const isPlaying = playingKey === key;
  const isLoading = loadingAudioKey === key;
  const isLoadingVideo = loadingVideoKey === key;
  const isOpen = part === "open";
  const tone = isOpen ? "blue" : "green";
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleToggleAudio(row, part);
        }}
        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 transition-colors"
        style={
          isPlaying
            ? { background: `var(--ios-${tone})`, color: "#FFFFFF" }
            : { background: `var(--ios-${tone}-tint)`, color: `var(--ios-${tone}-text)` }
        }
        aria-pressed={isPlaying}
        aria-busy={isLoading}
        title={isOpen ? "一键试听本条开头 4 秒原声" : "一键试听本条结尾最后 5 秒戛然而止原声"}
      >
        {isLoading ? (
          <Loader2 size={10} className="animate-spin" />
        ) : isPlaying ? (
          <Square size={9} fill="currentColor" />
        ) : (
          <Volume2 size={11} />
        )}
        <span>{isPlaying ? "停止试听" : isOpen ? "听开头 4s" : "听结尾 5s"}</span>
      </button>
      <button
        type="button"
        disabled={isLoadingVideo}
        title={isLoadingVideo
          ? `正在加载${isOpen ? "开头" : "结尾"} 5 秒试看，请稍候`
          : isOpen ? "5 秒真实音画无缝试看本条高光开头" : "5 秒真实音画试看本条悬念收尾与静音落点"}
        onClick={(e) => {
          e.stopPropagation();
          void handleOpenVideoPreview(row, part);
        }}
        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
        style={{
          background: "var(--ios-ai-tint)",
          color: "var(--ios-ai-text)",
        }}
      >
        {isLoadingVideo ? (
          <Loader2 size={10} className="animate-spin" />
        ) : (
          <Video size={10} />
        )}
        <span>{isOpen ? "看开头 5s" : "看结尾 5s"}</span>
      </button>
    </>
  );
}
