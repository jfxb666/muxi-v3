import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import type { CutRowDto } from "../../../shared/duanju-ipc";
import { fmtTimecode } from "./AppleUi";

interface SeriesClipRationaleProps {
  row: CutRowDto;
  expanded: boolean;
  onToggle: () => void;
  onSwitchOpenAnchor?: (clipNo: number, startAnchorId: string) => Promise<void>;
}

export function SeriesClipRationale({
  row,
  expanded,
  onToggle,
  onSwitchOpenAnchor,
}: SeriesClipRationaleProps) {
  if (!row.rationale) return null;
  return (
    <div className="pt-1">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        className="w-full px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11.5px] font-medium transition-colors"
        style={{
          background: "var(--ios-inset)",
          color: "var(--ios-label-2)",
        }}
      >
        <span className="flex items-center gap-1.5 min-w-0 flex-wrap text-left">
          <Sparkles size={11} style={{ color: "var(--ios-ai-text)" }} className="shrink-0" />
          <span
            data-oracle-no-truncate="true"
            className="font-semibold break-words whitespace-normal"
            style={{ color: "var(--ios-ai-text)" }}
          >
            {row.storyArc && row.storyArc.length > row.rationale.hookCategory.length
              ? row.storyArc
              : row.rationale.hookCategory}
          </span>
          <span className="opacity-85">
            为什么选这个开头 & 比别的好在哪（{row.rationale.rejectedOpenCandidates.length} 个落选对比）
          </span>
        </span>
        {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>

      {expanded && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-2 ios-subcard p-3.5 space-y-2.5 text-[11.5px] leading-relaxed select-text"
        >
          <div>
            <strong style={{ color: "var(--ios-blue-text)" }}>为什么前 3 秒抓人：</strong>
            <span style={{ color: "var(--ios-label-2)" }}>{row.rationale.whyOpenWorks}</span>
          </div>
          {row.rationale.whyBetterThanAlternatives && (
            <div>
              <strong style={{ color: "var(--ios-label)" }}>对比结论：</strong>
              <span style={{ color: "var(--ios-label-2)" }}>{row.rationale.whyBetterThanAlternatives}</span>
            </div>
          )}
          {row.rationale.rejectedOpenCandidates.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-semibold text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                同区间真实落选候选（已通过引文真实性校验）：
              </div>
              {row.rationale.rejectedOpenCandidates.map((rej) => (
                <div
                  key={rej.anchorId}
                  className="rounded-xl px-3 py-2 flex items-start justify-between gap-2.5"
                  style={{ background: "var(--ios-inset)" }}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10.5px] font-semibold" style={{ color: "var(--ios-label-3)" }}>
                        EP{rej.episodeNum} {fmtTimecode(rej.localSec)}
                      </span>
                      <span
                        className="text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums"
                        style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
                      >
                        {rej.score.toFixed(1)} 分
                      </span>
                      <span className="font-medium truncate">「{rej.quote.slice(0, 72)}」</span>
                    </div>
                    {rej.zhTranslation && (
                      <div className="text-[11px]" style={{ color: "var(--ios-label-2)" }}>
                        译：{rej.zhTranslation}
                      </div>
                    )}
                    <div className="text-[11px]" style={{ color: "var(--ios-orange-text)" }}>
                      落选原因：{rej.whyWeaker}
                    </div>
                  </div>
                  {onSwitchOpenAnchor && (
                    <button
                      type="button"
                      onClick={() => void onSwitchOpenAnchor(row.no, rej.anchorId)}
                      className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold shrink-0"
                    >
                      改用此开头
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {row.rationale.whyEndCliffhanger && (
            <div>
              <strong style={{ color: "var(--ios-green-text)" }}>结尾悬念依据：</strong>
              <span style={{ color: "var(--ios-label-2)" }}>{row.rationale.whyEndCliffhanger}</span>
            </div>
          )}
          {row.rationale.crossClipEcho && (
            <div>
              <strong style={{ color: "var(--ios-ai-text)" }}>跨条呼应：</strong>
              <span style={{ color: "var(--ios-label-2)" }}>{row.rationale.crossClipEcho}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
