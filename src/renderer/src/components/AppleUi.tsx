import { Check, Loader2, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import type { CutRowDto, ProgressEventDto } from "../../../shared/duanju-ipc";

export function fmtMinSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}分${String(rem).padStart(2, "0")}秒`;
}

export function fmtTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(1).padStart(4, "0");
  return `${String(m).padStart(2, "0")}:${rem}`;
}

export interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
  disabled?: boolean;
  done?: boolean;
}

/**
 * 原生 iOS 风格绿色弹簧拨动开关（用于模板 / 片尾显式开关）。
 */
export function AppleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className="relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 disabled:opacity-40"
      style={{
        background: checked ? "var(--ios-green)" : "var(--ios-segment-track)",
        boxShadow: checked
          ? "inset 0 0 0 0.5px rgba(0, 0, 0, 0.08)"
          : "inset 0 0 0 1px var(--ios-separator)",
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none block h-[20px] w-[20px] rounded-full bg-white"
        style={{
          transform: `translateX(${checked ? 18 : 0}px)`,
          boxShadow: "0 2px 5px rgba(0, 0, 0, 0.22), 0 0.5px 1px rgba(0, 0, 0, 0.12)",
          transition: "transform 240ms var(--ease-spring)",
        }}
      />
    </button>
  );
}

/**
 * 纯正 iOS Segmented Control：带弹簧物理位移滑块；未命中任何档位时优雅隐藏滑块。
 */
export function AppleSegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  size = "md",
  ariaLabel,
}: {
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (next: T) => void;
  size?: "sm" | "md";
  ariaLabel?: string;
}) {
  const activeIdx = options.findIndex((o) => o.value === value);
  const hasMatch = activeIdx >= 0;
  const count = Math.max(1, options.length);
  const padPx = 3;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="relative grid items-center rounded-full p-[3px] select-none"
      style={{
        gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
        background: "var(--ios-segment-track)",
      }}
    >
      {/* 弹簧位移白/玻璃滑块（无匹配值时收起隐藏，杜绝幽灵选中态） */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-[3px] bottom-[3px] rounded-full"
        style={{
          left: `${padPx}px`,
          width: `calc((100% - ${padPx * 2}px) / ${count})`,
          transform: `translateX(${Math.max(0, activeIdx) * 100}%) scale(${hasMatch ? 1 : 0.92})`,
          opacity: hasMatch ? 1 : 0,
          background: "var(--ios-segment-thumb)",
          boxShadow: "var(--ios-segment-shadow)",
          transition:
            "transform 280ms var(--ease-spring), opacity 180ms var(--ease-spring), background-color 200ms var(--ease-spring)",
        }}
      />

      {options.map((opt) => {
        const isActive = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={opt.disabled}
            onClick={() => !opt.disabled && onChange(opt.value)}
            className={`relative z-10 flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors disabled:opacity-40 ${
              size === "sm" ? "px-3.5 py-1.5 text-[12px]" : "px-3.5 py-1.5 text-[12.5px]"
            }`}
            style={{
              color: isActive ? "var(--ios-label)" : "var(--ios-label-2)",
            }}
          >
            {opt.done && !isActive && (
              <span
                className="w-3.5 h-3.5 rounded-full flex items-center justify-center shrink-0"
                style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
              >
                <Check size={9} strokeWidth={3} />
              </span>
            )}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 原生 iPadOS / macOS UltraThick Material Modal Sheet，支持 Esc 关闭与弹簧展开。
 */
export function AppleSheet({
  open,
  title,
  subtitle,
  onClose,
  footer,
  widthClass = "max-w-lg",
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  widthClass?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-5 ios-sheet-backdrop"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${widthClass} max-h-[86vh] flex flex-col ios-sheet-panel overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between px-6 py-4 shrink-0"
          style={{ borderBottom: "1px solid var(--ios-separator)" }}
        >
          <div>
            <h3 className="text-[16px] font-semibold tracking-tight">{title}</h3>
            {subtitle && (
              <p className="text-[12px] mt-0.5" style={{ color: "var(--ios-label-3)" }}>
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="w-8 h-8 rounded-full flex items-center justify-center ios-press"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto ios-scroll px-6 py-5 space-y-5">{children}</div>

        {footer && (
          <div
            className="px-6 py-4 flex items-center justify-between gap-3 shrink-0"
            style={{
              borderTop: "1px solid var(--ios-separator)",
              background: "var(--ios-subcard)",
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

const STAGE_STEPS: Array<{ key: ProgressEventDto["stage"]; label: string }> = [
  { key: "probe", label: "盘点" },
  { key: "ocr", label: "台词" },
  { key: "audio", label: "静音" },
  { key: "plan", label: "排片" },
];

/**
 * iOS / macOS 风格毛玻璃任务进度 HUD。
 */
export function AppleProgressHud({
  busyLabel,
  progress,
  onCancel,
}: {
  busyLabel: string | null;
  progress: ProgressEventDto | null;
  onCancel: () => void;
}) {
  if (!busyLabel) return null;

  const pct = progress ? Math.max(4, Math.min(100, Math.round(progress.percent))) : null;
  const activeStageIdx = progress
    ? STAGE_STEPS.findIndex((s) => s.key === progress.stage)
    : -1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 ios-sheet-backdrop">
      <div className="w-full max-w-md ios-sheet-panel p-6 space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 ios-squircle ios-icon-brand flex items-center justify-center shrink-0">
            <Loader2 size={20} className="animate-spin" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold tracking-tight leading-snug">{busyLabel}</div>
            <p className="text-[12px] mt-1 truncate" style={{ color: "var(--ios-label-3)" }}>
              {progress ? progress.detail || progress.message : "正在本地处理，原视频绝不上传云端…"}
            </p>
          </div>
          {pct !== null && (
            <span
              className="text-[15px] font-semibold tabular-nums shrink-0"
              style={{ color: "var(--ios-blue-text)" }}
            >
              {pct}%
            </span>
          )}
        </div>

        <div className="space-y-3">
          <div
            className="w-full h-2 rounded-full overflow-hidden"
            style={{ background: "var(--ios-inset)" }}
          >
            <div
              className="h-full rounded-full ios-progress-bar transition-all duration-300"
              style={{ width: `${pct ?? 36}%` }}
            />
          </div>

          {activeStageIdx >= 0 && (
            <div className="grid grid-cols-4 gap-1.5">
              {STAGE_STEPS.map((st, idx) => {
                const done = idx < activeStageIdx;
                const current = idx === activeStageIdx;
                return (
                  <div
                    key={st.key}
                    className="rounded-lg py-1 text-center text-[11px] font-medium transition-colors"
                    style={{
                      background: current
                        ? "var(--ios-blue-tint)"
                        : done
                        ? "var(--ios-green-tint)"
                        : "var(--ios-inset)",
                      color: current
                        ? "var(--ios-blue-text)"
                        : done
                        ? "var(--ios-green-text)"
                        : "var(--ios-label-3)",
                    }}
                  >
                    {done ? `✓ ${st.label}` : st.label}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-1.5 rounded-full text-[12px] font-medium ios-press"
            style={{
              background: "var(--ios-inset)",
              color: "var(--ios-label-2)",
            }}
          >
            取消任务
          </button>
        </div>
      </div>
    </div>
  );
}

const LANE_COLORS = [
  "linear-gradient(90deg, #007AFF, #2D9CFF)",
  "linear-gradient(90deg, #5856D6, #9B51E0)",
  "linear-gradient(90deg, #21B34B, #1D9E42)",
];

/**
 * 整剧时间轴覆盖微缩图：所有数字统一高对比度纯白显示，点击直达对应剪辑卡。
 */
export function DramaCoverageTimeline({
  totalDurationSec,
  rows,
  highlightedNo,
  onSelectClip,
}: {
  totalDurationSec: number;
  rows: CutRowDto[];
  highlightedNo: number | null;
  onSelectClip: (clipNo: number) => void;
}) {
  const safeTotal = Math.max(1, totalDurationSec);
  const laneCount = 3;

  return (
    <div className="ios-subcard px-4 py-3 space-y-2">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="font-medium" style={{ color: "var(--ios-label-2)" }}>
          全剧时间轴错落分布（点击色条直达对应成片）
        </span>
        <span className="tabular-nums font-mono" style={{ color: "var(--ios-label-3)" }}>
          00:00 — {fmtMinSec(safeTotal)}
        </span>
      </div>

      <div className="space-y-1.5">
        {Array.from({ length: laneCount }, (_, laneIdx) => {
          const laneRows = rows.filter((_, idx) => idx % laneCount === laneIdx);
          return (
            <div
              key={laneIdx}
              className="relative h-[22px] rounded-full overflow-hidden"
              style={{ background: "var(--ios-inset)" }}
            >
              {laneRows.map((row) => {
                const leftPct = Math.max(0, Math.min(98, (row.startAbsSec / safeTotal) * 100));
                const widthPct = Math.max(
                  2.6,
                  Math.min(100 - leftPct, ((row.endAbsSec - row.startAbsSec) / safeTotal) * 100),
                );
                const selected = highlightedNo === row.no;
                return (
                  <button
                    key={row.no}
                    type="button"
                    onClick={() => onSelectClip(row.no)}
                    title={`#${String(row.no).padStart(2, "0")} ${row.title} · 第${row.startEpisodeNum}集→第${row.endEpisodeNum}集 · 总长 ${fmtMinSec(row.totalDurationSec)}`}
                    className="absolute top-[2px] bottom-[2px] rounded-full text-[10.5px] font-semibold flex items-center justify-center overflow-hidden ios-press tabular-nums"
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      background: LANE_COLORS[laneIdx % LANE_COLORS.length],
                      color: "#FFFFFF",
                      textShadow: "0 1px 2px rgba(0, 0, 0, 0.28)",
                      opacity: highlightedNo && !selected ? 0.48 : 0.96,
                      boxShadow: selected
                        ? "0 0 0 2px var(--ios-card-solid), 0 0 0 4px var(--ios-blue)"
                        : "none",
                      zIndex: selected ? 5 : 1,
                    }}
                  >
                    {widthPct > 5 ? String(row.no).padStart(2, "0") : ""}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 迷你剪映轨道架构示意图：直观展示主轨 1.0 + 模板仅盖正片 + 片尾不压模板。
 */
export function JianyingTrackPreview({
  hasOverlay,
  hasOutro,
  timelineCount,
}: {
  hasOverlay: boolean;
  hasOutro: boolean;
  timelineCount: number;
}) {
  return (
    <div className="ios-subcard px-3.5 py-3 space-y-2">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="font-medium" style={{ color: "var(--ios-label-2)" }}>
          单条时间线轨道结构（共 {timelineCount} 条独立标签）
        </span>
        <span style={{ color: "var(--ios-green-text)" }} className="font-medium">
          0 独立音轨 · 0 原片拷贝
        </span>
      </div>

      <div className="space-y-1.5 text-[11px] font-medium">
        <div className="grid grid-cols-12 gap-1.5 items-center">
          <div className="col-span-2 truncate" style={{ color: "var(--ios-label-3)" }}>
            V2 模板轨
          </div>
          <div className="col-span-10 flex gap-1.5">
            {hasOverlay ? (
              <>
                <div
                  className="flex-[4] h-6 rounded-lg px-2.5 flex items-center justify-between truncate"
                  style={{
                    background: "linear-gradient(90deg, #1E9CE6, #007AFF)",
                    color: "#FFFFFF",
                  }}
                >
                  <span className="truncate">去黑边透明 PNG（仅覆盖正片）</span>
                  <span className="opacity-90 shrink-0 ml-1">外圈 α=0</span>
                </div>
                {hasOutro && (
                  <div
                    className="flex-1 h-6 rounded-lg border border-dashed flex items-center justify-center text-[10px]"
                    style={{
                      borderColor: "var(--ios-separator-strong)",
                      color: "var(--ios-label-3)",
                    }}
                  >
                    片尾不压图
                  </div>
                )}
              </>
            ) : (
              <div
                className="flex-1 h-6 rounded-lg px-2.5 flex items-center"
                style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
              >
                未选模板（保持纯净主轨）
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-12 gap-1.5 items-center">
          <div className="col-span-2 truncate" style={{ color: "var(--ios-label-3)" }}>
            V1 主视频
          </div>
          <div className="col-span-10 flex gap-1.5">
            <div
              className="flex-[4] h-7 rounded-lg px-2.5 flex items-center justify-between truncate"
              style={{
                background: "linear-gradient(90deg, #007AFF, #5856D6)",
                color: "#FFFFFF",
              }}
            >
              <span className="truncate">跨分集无缝正片 · 句尾真静音戛然而止</span>
              <span className="opacity-90 shrink-0 ml-1 font-mono">1.0×</span>
            </div>
            {hasOutro && (
              <div
                className="flex-1 h-7 rounded-lg px-2 flex items-center justify-center truncate"
                style={{
                  background: "linear-gradient(90deg, #21B34B, #1D9E42)",
                  color: "#FFFFFF",
                }}
              >
                轮换片尾
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
