import { useState, type ReactNode } from "react";
import { useOutletContext } from "react-router-dom";

export type WorkflowMode = "quick" | "pro";

interface WorkflowModeContext {
  workflowMode: WorkflowMode;
}

export function WorkflowModeDetail({ children, testId }: { children: ReactNode; testId: string }) {
  const { workflowMode } = useOutletContext<WorkflowModeContext>();
  const [openByMode, setOpenByMode] = useState<Record<WorkflowMode, boolean>>({ quick: false, pro: true });
  const open = openByMode[workflowMode];
  const setOpen = (nextOpen: boolean) => setOpenByMode((current) => ({ ...current, [workflowMode]: nextOpen }));

  return (
    <details
      data-testid={testId}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      style={{ border: "1px solid var(--color-border)", borderRadius: "0.75rem", background: "var(--color-surface-raised)", overflow: "hidden" }}
    >
      <summary style={{ cursor: "pointer", padding: "0.75rem", color: "var(--color-text-muted)", fontSize: "11px" }}>
        查看证据与详细配置
      </summary>
      <div style={{ padding: "0 0.75rem 0.75rem" }}>{children}</div>
    </details>
  );
}
