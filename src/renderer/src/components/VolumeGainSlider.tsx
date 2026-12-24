import { Volume2 } from "lucide-react";
import { useEffect, useState } from "react";

interface VolumeGainSliderProps {
  valueDb: number;
  ariaLabel: string;
  label?: string;
  onCommit: (nextDb: number) => void | Promise<void>;
  extraActions?: React.ReactNode;
  compact?: boolean;
}

/**
 * 60fps 实时响应 dB 数值的人声音量调节滑块（拖动期间本地受控即时更新，松手后提交落盘）。
 */
export function VolumeGainSlider({
  valueDb,
  ariaLabel,
  label = "人声音量调节",
  onCommit,
  extraActions,
  compact = false,
}: VolumeGainSliderProps) {
  const [draftDb, setDraftDb] = useState(valueDb);

  useEffect(() => {
    setDraftDb(valueDb);
  }, [valueDb]);

  const commit = (next: number) => {
    const rounded = Math.round(next * 10) / 10;
    setDraftDb(rounded);
    if (Math.abs(rounded - valueDb) >= 0.05) {
      void onCommit(rounded);
    }
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={
        compact
          ? "pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px]"
          : "ios-subcard px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-[11.5px]"
      }
    >
      <div className="flex items-center gap-1.5 shrink-0">
        <Volume2 size={compact ? 12 : 13} style={{ color: "var(--ios-blue-text)" }} />
        <span className="font-semibold" style={compact ? { color: "var(--ios-label-2)" } : undefined}>
          {label}
        </span>
        <span
          className="font-mono font-bold px-2 py-0.5 rounded-full text-[10.5px] tabular-nums"
          style={{
            background: compact ? "var(--ios-inset)" : "var(--ios-blue-tint)",
            color: "var(--ios-blue-text)",
          }}
        >
          {draftDb > 0 ? "+" : ""}
          {draftDb.toFixed(1)} dB
        </span>
      </div>

      <div className="flex items-center gap-2 flex-1 min-w-[160px] max-w-sm">
        <span className="text-[10px] font-mono opacity-60">-6dB</span>
        <input
          type="range"
          min={-6}
          max={6}
          step={0.5}
          value={draftDb}
          aria-label={ariaLabel}
          onChange={(e) => setDraftDb(Number(e.target.value))}
          onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          className="flex-1 accent-[var(--ios-blue)] cursor-pointer"
        />
        <span className="text-[10px] font-mono opacity-60">+6dB</span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {Math.abs(draftDb) >= 0.1 && (
          <button
            type="button"
            onClick={() => commit(0)}
            className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
          >
            重置
          </button>
        )}
        {extraActions}
      </div>
    </div>
  );
}
