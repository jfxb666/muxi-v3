import { useState } from "react";
import type { EditPlanDiffDto } from "../../../shared/schemas/delivery-ipc";
import { Chip } from "./ui";
import { diffDurationText, diffEmptyNotice, diffRowLabel, diffRows, diffStructuralNotes, diffSummary } from "../lib/plan-diff-view";

/**
 * 版本差异：一行结论 + 可选的方向与结构性说明；逐段差异按需展开。
 *
 * 结论行（加了几段、改了哪几段、时长怎么变）必须常显——用户点「对比」就是为了这一句。
 * 逐段明细默认收起：20 段的版本一展开就是 20 行，会把下面的交付卡片挤出屏幕。
 */
export function PlanDiffPanel({ diff }: { diff: EditPlanDiffDto }) {
  const [showRows, setShowRows] = useState(false);
  const rows = diffRows(diff);
  const emptyNotice = diffEmptyNotice(diff);
  const notes = diffStructuralNotes(diff);

  return (
    <div className="px-3 pt-2" data-testid="plan-diff">
      <div className="flex flex-wrap items-center gap-2 text-[10px]">
        <span style={{ color: "var(--color-text)" }}>{diffSummary(diff)}</span>
        <span style={{ color: "var(--color-text-dim)" }}>{diffDurationText(diff)}</span>
        {diff.styleChanged && <Chip tone="warning">画布/样式不同</Chip>}
        {diff.deliveryChanged && <Chip tone="warning">交付参数不同</Chip>}
        {rows.length > 0 && (
          <button
            className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
            aria-expanded={showRows}
            onClick={() => setShowRows((value) => !value)}
          >
            {showRows ? "收起逐段差异" : "逐段差异（" + rows.length + "）"}
          </button>
        )}
      </div>
      {emptyNotice && (
        <div className="mt-1 text-[9px]" style={{ color: "var(--color-text-dim)" }}>{emptyNotice}</div>
      )}
      {notes.length > 0 && (
        <div className="mt-1 text-[9px]" style={{ color: "var(--color-text-dim)" }}>{notes.join(" · ")}</div>
      )}
      {showRows && rows.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {rows.map((row) => (
            <li key={row.kind + row.index + row.text} className="text-[9px]" style={{ color: "var(--color-text-muted)" }}>
              <span
                className="font-mono mr-1"
                style={{
                  color:
                    row.kind === "added"
                      ? "var(--color-mint)"
                      : row.kind === "removed"
                        ? "var(--color-danger)"
                        : "var(--color-warning)",
                }}
              >
                #{row.index + 1} {diffRowLabel(row.kind)}
              </span>
              {row.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
