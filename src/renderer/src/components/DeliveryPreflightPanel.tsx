import { useState } from "react";
import type { PreflightResultDto } from "../../../shared/schemas/delivery-ipc";
import {
  PREFLIGHT_STATUS_LABEL,
  preflightAgeLabel,
  preflightBlocksStart,
  preflightCounts,
  preflightExpandLabel,
  preflightProblems,
  preflightStaleNote,
  preflightVerdict,
  type PreflightStatus,
} from "../lib/preflight-view";

/**
 * 预检结果：结论一行常显，问题项常显，通过项收起来。
 *
 * 为什么默认只显示问题：6 项检查里 4 项绿色，用户扫的是「哪一项红/黄」。把通过的
 * 项也铺开，会让真正要处理的那一行淹没在绿色里。展开按钮上的「看全部 N 项」是给
 * 需要核对细节的人留的口子，不是默认视图。
 */
export function DeliveryPreflightPanel({ preflight, nowMs }: { preflight: PreflightResultDto; nowMs: number }) {
  const [showAll, setShowAll] = useState(false);
  const counts = preflightCounts(preflight.checks);
  const problems = preflightProblems(preflight.checks);
  const shown = showAll ? preflight.checks : problems;
  const expandLabel = preflightExpandLabel(counts, showAll);
  const blocked = preflightBlocksStart(counts);
  const staleNote = preflightStaleNote(preflight.checkedAt, nowMs);

  return (
    <div className="px-3 pt-2" data-testid="preflight-panel">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[10px]" style={{ color: blocked ? "var(--color-danger)" : "var(--color-text)" }}>
          {preflightVerdict(preflight.checks, preflight.ready)}
        </span>
        <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
          {preflightAgeLabel(preflight.checkedAt, nowMs)}
        </span>
        {staleNote && (
          <span className="text-[9px]" style={{ color: "var(--color-warning)" }}>
            {staleNote}
          </span>
        )}
        {expandLabel && (
          <button
            className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
            aria-expanded={showAll}
            onClick={() => setShowAll((value) => !value)}
          >
            {expandLabel}
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <div className="mt-1 space-y-0.5">
          {shown.map((check) => {
            const status = check.status as PreflightStatus;
            return (
              <div key={check.id} className="flex items-start gap-1.5 text-[10px] leading-snug">
                <span
                  className="mt-[2px] inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    background:
                      status === "pass"
                        ? "var(--color-mint)"
                        : status === "warn"
                          ? "var(--color-warning)"
                          : "var(--color-danger)",
                  }}
                />
                <span className="shrink-0" style={{ color: "var(--color-text-dim)" }}>
                  {check.label}
                </span>
                <span style={{ color: status === "fail" ? "var(--color-danger)" : "var(--color-text)" }}>
                  {check.message}
                </span>
                {status !== "pass" && (
                  <span
                    className="ml-auto shrink-0 text-[8.5px]"
                    style={{ color: status === "fail" ? "var(--color-danger)" : "var(--color-warning)" }}
                  >
                    {PREFLIGHT_STATUS_LABEL[status]}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
