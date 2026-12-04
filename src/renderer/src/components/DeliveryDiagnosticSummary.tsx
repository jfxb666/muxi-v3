import { Chip } from "./ui";
import { diagnosticSummary } from "../lib/delivery-diagnostic-summary";
import type { DeliveryDiagnosticsDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 诊断摘要：四行结论，先看这里再决定要不要打开 JSON。
 *
 * 之所以单独成组件而不是塞进卡片：它同样适用于「任务没问题但用户想知道当时发生了什么」，
 * 也适用于将来的批量诊断。组件只负责排版，判断全在 `diagnosticSummary` 里（可单测）。
 */
export function DeliveryDiagnosticSummary({
  diagnostics,
  onClose,
}: {
  diagnostics: DeliveryDiagnosticsDto;
  onClose: () => void;
}) {
  const lines = diagnosticSummary(diagnostics);

  return (
    <div className="px-3 pt-1" data-testid="diagnostic-summary">
      <div className="flex items-center gap-2">
        <span className="text-[9.5px]" style={{ color: "var(--color-text-muted)" }}>
          诊断摘要 · {diagnostics.job.id.slice(0, 12)}
        </span>
        <button className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]" onClick={onClose}>
          收起
        </button>
      </div>
      <ul className="mt-0.5 space-y-0.5">
        {lines.map((line) => (
          <li key={line.key} className="flex flex-wrap items-baseline gap-1.5">
            <Chip tone={line.tone}>{line.label}</Chip>
            <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }} title={line.value}>
              {line.value}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
