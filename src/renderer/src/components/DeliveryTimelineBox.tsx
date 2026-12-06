import type { TimelineLine } from "../lib/delivery-timeline";

interface DeliveryTimelineBoxProps {
  lines: TimelineLine[];
  onClose: () => void;
}

/** 交付任务执行步骤时间线抽屉（从 DualDeliveryPanel 抽离）。 */
export function DeliveryTimelineBox({ lines, onClose }: DeliveryTimelineBoxProps) {
  return (
    <div className="px-3 pt-1" data-testid="delivery-timeline">
      <div className="flex items-center gap-2">
        <span className="text-[9.5px]" style={{ color: "var(--color-text-muted)" }}>
          最近 {lines.length} 步（按写入顺序）
        </span>
        <button className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]" onClick={onClose}>收起</button>
      </div>
      <ol className="mt-0.5 space-y-0.5">
        {lines.map((line) => (
          <li key={line.step} className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
            <span className="font-mono">第 {line.step} 步</span> · {line.text}
            {line.gapMs !== null && line.gapMs >= 1000 && (
              <span
                className="ml-1"
                style={{ color: line.slow ? "var(--color-warning)" : "var(--color-text-dim)" }}
                title="距上一步的时间"
              >
                （+{(line.gapMs / 1000).toFixed(1)}s{line.slow ? " · 偏慢" : ""}）
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
