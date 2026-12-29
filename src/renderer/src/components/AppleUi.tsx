import { Check, X } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CutRowDto, ProgressEventDto } from "../../../shared/duanju-ipc";
import { CinemaWaveBars, MuxiPrismOrb } from "./CinematicLoader";

export function fmtMinSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}分${String(rem).padStart(2, "0")}秒`;
}

export function fmtTimecode(sec: number): string {
  const tenths = Math.round(Math.max(0, sec) * 10);
  const m = Math.floor(tenths / 600);
  const rem = ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
  return `${String(m).padStart(2, "0")}:${rem}`;
}

export interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  done?: boolean;
}

/** 显式切换模板或片尾。调用方可提供与当前任务对应的禁用原因。 */
export function AppleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled,
  disabledReason,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const hint = useId();
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-describedby={disabled ? hint : undefined}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className="studio-switch"
    >
      <span aria-hidden="true" />
    </button>
  );
  if (!disabled) return control;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {control}
      <span id={hint} className="text-[12px] text-[color:var(--ios-label-2)] [overflow-wrap:anywhere]">
        {disabledReason || "当前配置下无法切换"}
      </span>
    </span>
  );
}

/**
 * 未命中档位时隐藏滑块，键盘切换跳过禁用项。
 */
export function AppleSegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  size = "md",
  steps = false,
  ariaLabel,
}: {
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (next: T) => void;
  size?: "sm" | "md";
  steps?: boolean;
  ariaLabel?: string;
}) {
  const groupId = useId();
  const activeIdx = options.findIndex((o) => o.value === value);
  const hasMatch = activeIdx >= 0;
  const count = Math.max(1, options.length);
  const padPx = 3;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="segment-control relative grid items-stretch p-[3px] select-none"
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = tabs.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        event.stopPropagation();
        const offset = event.key === "ArrowLeft" ? -1 : 1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (index + offset + tabs.length) % tabs.length;
        tabs[next].focus();
        tabs[next].click();
      }}
      style={{
        gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
        background: "var(--ios-segment-track)",
      }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-[3px] bottom-[3px]"
        style={{
          left: `${padPx}px`,
          width: `calc((100% - ${padPx * 2}px) / ${count})`,
          transform: `translateX(${Math.max(0, activeIdx) * 100}%) scale(${hasMatch ? 1 : 0.92})`,
          opacity: hasMatch ? 1 : 0,
          background: "var(--ios-segment-thumb)",
          boxShadow: "var(--ios-segment-shadow)",
          transition: "transform 160ms var(--ease-spring), opacity 120ms ease",
        }}
      />

      {options.map((opt, index) => {
        const isActive = opt.value === value;
        const hint = opt.disabled ? `${groupId}-hint-${index}` : undefined;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-current={steps && isActive ? "step" : undefined}
            aria-label={steps || opt.disabled ? opt.label : undefined}
            aria-describedby={hint}
            tabIndex={!hasMatch || isActive || options[activeIdx]?.disabled ? 0 : -1}
            disabled={opt.disabled}
            onClick={() => !opt.disabled && onChange(opt.value)}
            className={`relative z-10 flex min-w-0 items-center justify-center gap-1 font-medium transition-colors [overflow-wrap:anywhere] ${
              size === "sm" ? "py-1 text-[12px]" : "py-1.5 text-[12.5px]"
            }`}
            style={{
              color: opt.disabled ? "var(--ios-disabled-fg)" : isActive ? "var(--ios-label)" : "var(--ios-label-2)",
            }}
          >
            {steps ? (
              <span className="step-index" data-done={opt.done && !isActive} aria-hidden="true">
                {opt.done && !isActive ? <Check size={12} strokeWidth={3} /> : opt.value}
              </span>
            ) : opt.done && !isActive && (
              <span
                className="w-3.5 h-3.5 rounded-full flex items-center justify-center shrink-0"
                style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
              >
                <Check size={9} strokeWidth={3} />
              </span>
            )}
            <span>
              {steps ? opt.label.replace(/^\d+\.\s*/, "") : opt.label}
              {hint && <span id={hint} className="block text-[12px] font-normal">{opt.disabledReason || "当前配置不支持此选项"}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 保留原生对话框语义与 Esc 关闭。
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

  return createPortal(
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
          className="flex items-center justify-between gap-3 px-5 py-3 shrink-0"
          style={{ borderBottom: "1px solid var(--ios-separator)" }}
        >
          <div className="min-w-0 [overflow-wrap:anywhere]">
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
            className="w-8 h-8 shrink-0 rounded-[var(--radius-control)] flex items-center justify-center ios-press"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto ios-scroll px-5 py-4 space-y-4">{children}</div>

        {footer && (
          <div
            className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0"
            style={{
              borderTop: "1px solid var(--ios-separator)",
              background: "var(--ios-subcard)",
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

const STAGE_STEPS: Array<{ key: ProgressEventDto["stage"]; label: string }> = [
  { key: "probe", label: "素材体检" },
  { key: "ocr", label: "双轨台词" },
  { key: "audio", label: "静音/对齐" },
  { key: "plan", label: "AI 导演" },
];

/**
 * 前台任务进度与转入后台操作。
 */
export function AppleProgressHud({
  busyLabel,
  progress,
  onCancel,
  onMinimize,
  dramaTitle,
}: {
  busyLabel: string | null;
  progress: ProgressEventDto | null;
  onCancel: () => void;
  onMinimize?: () => void;
  dramaTitle?: string;
}) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!busyLabel) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [busyLabel]);

  if (!busyLabel) return null;

  const pct = progress ? Math.max(4, Math.min(100, Math.round(progress.percent))) : null;
  const activeStageIdx = progress
    ? STAGE_STEPS.findIndex((s) => s.key === progress.stage)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 ios-sheet-backdrop"
      onClick={() => onMinimize?.()}
    >
      <div
        className="w-full max-w-lg ios-sheet-panel p-5 space-y-4 relative overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <MuxiPrismOrb size={52} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {dramaTitle && (
                <span
                  className="text-[12px] font-semibold px-2 py-0.5 rounded-[var(--radius-sm)] truncate max-w-full"
                  style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
                >
                  《{dramaTitle}》
                </span>
              )}
              <span className="studio-timecode">
                已耗时 {Math.floor(elapsedSec / 60)}:{String(elapsedSec % 60).padStart(2, "0")}
              </span>
            </div>
            <div className="text-[15.5px] font-bold tracking-tight leading-snug">{busyLabel}</div>
            <p className="text-[12px] leading-relaxed line-clamp-2" style={{ color: "var(--ios-label-2)" }}>
              {progress ? progress.detail || progress.message : "正在准备任务，稍后会显示处理进度。"}
            </p>
          </div>
          {pct !== null && (
            <div className="text-right shrink-0">
              <div
                className="text-[22px] font-bold tabular-nums leading-none"
                style={{ color: "var(--ios-blue-text)" }}
              >
                {pct}%
              </div>
              <div className="text-[10px] mt-1" style={{ color: "var(--ios-label-3)" }}>
                质量优先
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3">
          <div
            className="w-full h-2.5 rounded-full overflow-hidden p-[1px]"
            style={{ background: "var(--ios-inset)" }}
          >
            <div
              className="h-full rounded-full ios-progress-bar transition-all duration-500"
              style={{ width: `${pct ?? 36}%` }}
            />
          </div>

          <div className="grid grid-cols-4 gap-2">
            {STAGE_STEPS.map((st, idx) => {
              const done = idx < activeStageIdx;
              const current = idx === activeStageIdx;
              return (
                <div
                  key={st.key}
                  className="rounded-[var(--radius-sm)] py-1.5 px-1 text-center text-[12px] font-semibold transition-colors"
                  style={{
                    background: current
                      ? "var(--ios-ai-tint)"
                      : done
                      ? "var(--ios-green-tint)"
                      : "var(--ios-inset)",
                    color: current
                      ? "var(--ios-ai-text)"
                      : done
                      ? "var(--ios-green-text)"
                      : "var(--ios-label-3)",
                    boxShadow: current ? "inset 0 0 0 1px var(--ios-ai-border)" : "none",
                  }}
                >
                  {done ? `✓ ${st.label}` : current ? `● ${st.label}` : st.label}
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <CinemaWaveBars count={12} />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="ios-btn-glass px-3 py-1.5 text-[12px] font-medium ios-press"
            >
              取消任务
            </button>
            {onMinimize && (
              <button
                type="button"
                onClick={onMinimize}
                className="ios-btn-primary ios-press px-3 py-1.5 text-[12px] font-semibold"
              >
                缩小到后台 · 新开短剧
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const LANE_COLORS = [
  "var(--studio-track-blue)",
  "var(--studio-track-ai)",
  "var(--studio-track-green)",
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
        <span className="studio-timecode">
          00:00 — {fmtMinSec(safeTotal)}
        </span>
      </div>

      <div className="space-y-1.5">
        {Array.from({ length: laneCount }, (_, laneIdx) => {
          const laneRows = rows.filter((_, idx) => idx % laneCount === laneIdx);
          return (
            <div
              key={laneIdx}
              className="relative h-[22px] rounded-[var(--radius-sm)] overflow-hidden"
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
                    aria-label={`定位第 ${row.no} 条成片`}
                    aria-pressed={selected}
                    className="absolute top-[2px] bottom-[2px] rounded-[3px] text-[11px] font-semibold flex items-center justify-center overflow-hidden ios-press tabular-nums"
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      background: LANE_COLORS[laneIdx % LANE_COLORS.length],
                      color: "#FFFFFF",
                      boxShadow: selected
                        ? "inset 0 0 0 2px white, 0 0 0 2px var(--ios-blue-text)"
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
                    background: "var(--studio-track-blue)",
                    color: "#FFFFFF",
                  }}
                >
                  <span className="truncate">去黑边透明 PNG（仅覆盖正片）</span>
                  <span className="shrink-0 ml-1">外圈 α=0</span>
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
                background: "var(--studio-track-ai)",
                color: "#FFFFFF",
              }}
            >
              <span className="truncate">跨分集无缝正片 · 句尾真静音戛然而止</span>
              <span className="shrink-0 ml-1 font-mono">1.0×</span>
            </div>
            {hasOutro && (
              <div
                className="flex-1 h-7 rounded-lg px-2 flex items-center justify-center truncate"
                style={{
                  background: "var(--studio-track-green)",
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
