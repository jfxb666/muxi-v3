import { AlertTriangle } from "lucide-react";
import type { EnvEscalation } from "../lib/delivery-env-escalation";

/**
 * 同一个环境项反复失败时，队列上方的一条提示（SPEC-10 §25.139）。
 *
 * 拆成独立组件只为可测：面板本身要 mock 一整套 IPC 才能渲染，而这条提示
 * 的取值逻辑已经从面板里拆到 `delivery-env-escalation.ts`，剩下的只是摆放。
 */
export function EnvEscalationStrip({ escalation }: { escalation: EnvEscalation }) {
  return (
    <div
      className="mx-3 mb-2 rounded-md border px-3 py-2 text-[10.5px]"
      data-testid="env-escalation"
      style={{ borderColor: "var(--color-warning)", color: "var(--color-warning)" }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle size={12} />
        <span>{escalation.headline}</span>
      </div>
      <div className="mt-0.5" style={{ color: "var(--color-text-dim)" }}>{escalation.action}</div>
    </div>
  );
}
