import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import type { StarterGuideStep } from "../lib/agent-starter-guide";

export type { StarterGuideStep };

/**
 * Agent 首次上手三步引导（P4）。
 *
 * 只做"展示 + 快捷入口"，判断三步是否完成由调用方依据真实状态计算
 * （是否选了具体项目、是否真的发过一条消息、回复里是否真的出现数字）。
 * 组件本身不记进度、不伪造勾选，勾选状态刷新页面会依据真实数据重算。
 */
export function AgentStarterGuide({
  steps,
  currentIndex,
  suggestions,
  onSuggestion,
  onDismiss,
  footer,
}: {
  steps: StarterGuideStep[];
  currentIndex: number;
  suggestions: string[];
  onSuggestion: (text: string) => void;
  onDismiss: () => void;
  footer?: ReactNode;
}) {
  const allDone = steps.every((step) => step.done);
  return (
    <section
      className="rounded-xl px-3 py-2.5 space-y-2 flex-shrink-0"
      data-testid="agent-starter-guide"
      aria-label="上手三步"
      style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--color-text-dim)" }}>
          {allDone ? "上手三步 · 已完成" : `上手三步 · 第 ${Math.min(currentIndex + 1, steps.length)}/${steps.length} 步`}
        </span>
        <button
          type="button"
          className="text-[11.5px] inline-flex items-center gap-1 hover:underline"
          style={{ color: "var(--color-text-dim)" }}
          onClick={onDismiss}
          data-testid="agent-starter-guide-dismiss"
        >
          <X size={12} /> 收起
        </button>
      </div>
      <ol className="grid grid-cols-1 md:grid-cols-3 gap-2">
        {steps.map((step, index) => (
          <li
            key={step.id}
            data-testid={`agent-guide-step-${step.id}`}
            data-done={step.done ? "true" : "false"}
            className="flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-xs"
            style={{ background: "var(--color-surface-subtle)" }}
          >
            <span
              aria-hidden
              className="mt-[2px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
              style={{
                background: step.done ? "var(--notice-bg-mint)" : "var(--color-surface-raised)",
                color: step.done ? "var(--color-mint)" : "var(--color-text-muted)",
                border: `1px solid ${step.done ? "var(--notice-border-mint)" : "var(--color-border-strong)"}`,
              }}
            >
              {step.done ? <Check size={10} /> : index + 1}
            </span>
            <div className="min-w-0">
              <div className="truncate font-medium" style={{ color: step.done ? "var(--color-text-muted)" : "var(--color-text)" }}>{step.title}</div>
              <p className="text-[10.5px] mt-0.5 truncate" style={{ color: "var(--color-text-dim)" }} title={step.done ? step.doneText : step.hint}>
                {step.done ? step.doneText : step.hint}
              </p>
            </div>
          </li>
        ))}
      </ol>
      {!allDone && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((hint) => (
            <button key={hint} type="button" className="mui-agent-suggest__chip" onClick={() => onSuggestion(hint)}>
              {hint}
            </button>
          ))}
        </div>
      )}
      {footer}
    </section>
  );
}
