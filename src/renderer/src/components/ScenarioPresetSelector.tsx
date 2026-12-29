import type { KeyboardEvent } from "react";
import { SCENARIO_PRESETS, type ScenarioPresetId } from "../../../shared/duanju-ipc";

interface ScenarioPresetSelectorProps {
  workflow: "series" | "mashup";
  activePresetId?: ScenarioPresetId | null;
  onSelect: (presetId: ScenarioPresetId) => void;
}

function formatMashupDuration(minSec: number, maxSec: number) {
  return minSec % 60 === 0 && maxSec % 60 === 0
    ? `${minSec / 60}–${maxSec / 60} 分钟`
    : `${minSec}–${maxSec} 秒`;
}

// 移动焦点只浏览场景，按下 Enter 或空格才覆盖表单参数。
function movePresetFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const current = cards.findIndex((button) => button === event.target);
  if (current < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const step = event.key === "ArrowLeft" ? -1 : 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? cards.length - 1
    : (current + step + cards.length) % cards.length;
  cards[next].focus();
}

export function ScenarioPresetSelector({ workflow, activePresetId, onSelect }: ScenarioPresetSelectorProps) {
  return (
    <div className="scenario-preset-grid" role="group" aria-label="投流场景预设" onKeyDown={movePresetFocus}>
      {SCENARIO_PRESETS.map(({ id, label, tagline, highlights, series, mashup }) => (
        <button
          key={id}
          type="button"
          className="scenario-preset-card"
          data-preset-id={id}
          aria-pressed={activePresetId === id}
          onClick={() => onSelect(id)}
        >
          <span className="flex h-full flex-col gap-1">
            <span>{label}</span>
            <span className="text-[12px] tabular-nums text-[color:var(--studio-accent-text)]">
              {workflow === "series"
                ? `${series.clipCount} 条 · ${series.minDurationMin}–${series.maxDurationMin} 分钟`
                : `${mashup.clipCount} 条 · ${formatMashupDuration(mashup.minDurationSec, mashup.maxDurationSec)}`}
            </span>
            <small>{tagline}</small>
            <span className="mt-auto flex flex-wrap gap-1 pt-1 text-[12px] font-medium">
              {highlights.map((tag) => (
                <span key={tag} className="rounded px-1.5 py-0.5 bg-[var(--ios-inset)]">{tag}</span>
              ))}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
