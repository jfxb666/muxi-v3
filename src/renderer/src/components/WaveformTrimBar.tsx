import { Check, Loader2, Waves, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  AppWorkflowKind,
  ClipWaveformResultDto,
} from "../../../shared/duanju-ipc";
import { toSafeUiError } from "../../../shared/ui-error";
import { DisabledReasonHint } from "./GateBlockerBanner";

interface WaveformTrimBarProps {
  sessionId: string;
  workflowKind: AppWorkflowKind;
  clipNo: number;
  target: "open" | "end" | "hook_end";
  label: string;
  onApplySec: (nextSec: number) => Promise<void>;
  onClose: () => void;
}

export function WaveformTrimBar({
  sessionId,
  workflowKind,
  clipNo,
  target,
  label,
  onApplySec,
  onClose,
}: WaveformTrimBarProps) {
  const [data, setData] = useState<ClipWaveformResultDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftSec, setDraftSec] = useState<number>(0);
  const barRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    window.muxi
      .getClipWaveform({ sessionId, workflowKind, clipNo, target })
      .then((res) => {
        if (!alive) return;
        setData(res);
        setDraftSec(res.currentCutSec);
      })
      .catch((err) => {
        if (!alive) return;
        setError(toSafeUiError(err).safeMessage);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sessionId, workflowKind, clipNo, target]);

  const clampSec = (raw: number): number => {
    if (!data) return raw;
    const min = Math.max(data.windowStartSec, data.minAllowedSec);
    const max = Math.min(data.windowEndSec, data.maxAllowedSec);
    return Math.round(Math.max(min, Math.min(max, raw)) * 100) / 100;
  };

  const updateFromClientX = (clientX: number) => {
    if (!data || !barRef.current) return;
    const rect = barRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const sec = data.windowStartSec + ratio * (data.windowEndSec - data.windowStartSec);
    setDraftSec(clampSec(sec));
  };

  const handleApply = async () => {
    if (!data || applying) return;
    setApplying(true);
    try {
      await onApplySec(draftSec);
      onClose();
    } finally {
      setApplying(false);
    }
  };

  const span = data ? Math.max(0.01, data.windowEndSec - data.windowStartSec) : 1;
  const cutPct = data ? Math.max(0, Math.min(100, ((draftSec - data.windowStartSec) / span) * 100)) : 50;
  const origPct = data
    ? Math.max(0, Math.min(100, ((data.currentCutSec - data.windowStartSec) / span) * 100))
    : 50;
  const delta = data ? draftSec - data.currentCutSec : 0;
  const hintId = useId();
  const applyReason = applying ? "正在应用精准切点，请稍候"
    : Math.abs(delta) < 0.01 ? "请先调整切点，至少移动 0.01 秒" : undefined;

  return (
    <div
      className="rounded-xl p-2.5 space-y-2 text-[11px]"
      style={{
        background: "var(--ios-inset)",
        border: "1px solid var(--ios-separator-strong)",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold flex items-center gap-1" style={{ color: "var(--ios-label)" }}>
          <Waves size={12} style={{ color: "var(--ios-blue-text)" }} />
          <span>{label} · 可视波形精修（0.02s 级 · 绿色=静音谷底）</span>
        </span>
        <div className="flex items-center gap-1.5">
          {data && (
            <span
              className="font-mono font-bold tabular-nums px-2 py-0.5 rounded-md"
              style={{ background: "var(--ios-card)", color: "var(--ios-blue-text)" }}
            >
              {draftSec.toFixed(2)}s ({delta >= 0 ? "+" : ""}
              {delta.toFixed(2)}s)
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md hover:opacity-80"
            style={{ color: "var(--ios-label-3)" }}
            title="收起波形条"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="h-[54px] flex items-center justify-center gap-2" style={{ color: "var(--ios-label-3)" }}>
          <Loader2 size={14} className="animate-spin" />
          <span>正在解码原片 PCM 波形…</span>
        </div>
      ) : error ? (
        <div className="py-2 text-[11px]" style={{ color: "var(--ios-red-text)" }}>
          波形提取失败：{error}
        </div>
      ) : data ? (
        <>
          <div
            ref={barRef}
            onPointerDown={(e) => {
              draggingRef.current = true;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              updateFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (draggingRef.current) updateFromClientX(e.clientX);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            className="relative h-[54px] rounded-lg overflow-hidden cursor-ew-resize select-none flex items-end gap-[1px] px-1 py-1"
            style={{ background: "rgba(15, 23, 42, 0.86)" }}
            title="点击或拖动红线精调切点到绿色静音谷底"
          >
            {data.peaks.map((pk, idx) => {
              const isSilent = pk <= data.speechThresholdNorm;
              return (
                <div
                  key={idx}
                  className="flex-1 rounded-t-[1px]"
                  style={{
                    height: `${Math.max(8, Math.round(pk * 100))}%`,
                    background: isSilent ? "rgba(52, 211, 153, 0.78)" : "rgba(96, 165, 250, 0.92)",
                  }}
                />
              );
            })}
            {/* Original cut marker */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-[1px] bg-white/45"
              style={{ left: `${origPct}%` }}
            />
            {/* Interactive active cut handle */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#FB7185] shadow-[0_0_8px_#FB7185]"
              style={{ left: `${cutPct}%` }}
            >
              <div className="w-2.5 h-2.5 rounded-full bg-[#FB7185] -ml-[4px] -mt-[1px] border border-white" />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1">
              {[-0.1, -0.02, 0.02, 0.1].map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => setDraftSec((v) => clampSec(v + step))}
                  className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-mono font-semibold"
                >
                  {step > 0 ? `+${step.toFixed(2)}s` : `${step.toFixed(2)}s`}
                </button>
              ))}
            </div>
            <DisabledReasonHint id={hintId} reason={applyReason} />
            <button
              type="button"
              disabled={Boolean(applyReason)}
              title={applyReason}
              aria-describedby={applyReason ? hintId : undefined}
              onClick={() => void handleApply()}
              className="ios-btn-primary ios-press px-3 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
            >
              {applying ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
              <span>{applying ? "应用中…" : "应用精准切点"}</span>
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
