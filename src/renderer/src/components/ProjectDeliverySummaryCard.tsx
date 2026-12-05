import { useCallback, useEffect, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { firstFailedPlanId } from "../lib/delivery-project-summary";
import { crossScopeNote, deliveryScopeLabel } from "../lib/delivery-scope-note";
import { Chip } from "./ui";
import { summarizeProjectDelivery, type ProjectDeliverySummary } from "../lib/delivery-project-summary";
import type { DeliveryEnvelope, DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

interface IpcResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

/**
 * 概览/任务页上的只读交付摘要（SPEC-10 §25.150）。
 * 只读、不创建任务；按钮只有「刷新」，避免在概览页出现操作入口而把两处流程分叉。
 */
export function ProjectDeliverySummaryCard({
  projectId,
  renderFailed = 0,
}: {
  projectId: string;
  /** 同页上方「失败 / 取消」是渲染任务，这里要说明两类任务互不包含（§26.54）。 */
  renderFailed?: number;
}): React.JSX.Element | null {
  const [summary, setSummary] = useState<ProjectDeliverySummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedPlanId, setFailedPlanId] = useState<string | null>(null);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    if (!projectId) return;
    const result = (await window.muxi.delivery.list({ projectId, limit: 100 })) as IpcResult<DeliveryEnvelope<DeliveryJobViewDto[]>>;
    if (!result.ok || !result.data) {
      setError(result.error ?? "读取交付任务失败");
      return;
    }
    const envelope = result.data;
    if (envelope.ok === false) {
      setError(envelope.message);
      return;
    }
    setError(null);
    setSummary(summarizeProjectDelivery(envelope.data));
    setFailedPlanId(firstFailedPlanId(envelope.data));
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <div className="mt-3 text-[10.5px]" data-testid="project-delivery-summary" style={{ color: "var(--color-danger)" }}>
        交付摘要读取失败：{error}
      </div>
    );
  }
  if (!summary) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="project-delivery-summary">
      <span className="text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>
        {summary.line}
      </span>
      {(() => {
        const note = crossScopeNote(renderFailed, summary.failed);
        if (!note) return null;
        return (
          <span data-testid="cross-scope-note" className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
            {note}
          </span>
        );
      })()}
      <Chip tone={summary.tone}>{summary.failed > 0 ? "需要处理" : summary.running > 0 ? "在跑" : "正常"}</Chip>
      {failedPlanId && summary.failed > 0 && (
        <button
          type="button"
          className="inline-flex items-center gap-1 text-[10px]"
          onClick={() => navigate(`/project/${projectId}/export?plan=${failedPlanId}`)}
          style={{ color: "var(--color-accent)" }}
          data-testid="project-delivery-goto"
        >
          去处理
          <ArrowRight size={10} />
        </button>
      )}
      <button
        type="button"
        className="inline-flex items-center gap-1 text-[10px]"
        onClick={() => navigate(`/project/${projectId}/export?audit=1`)}
        style={{ color: "var(--color-text-dim)" }}
        data-testid="project-delivery-audit"
      >
        去自检
      </button>
      <button
        type="button"
        className="inline-flex items-center gap-1 text-[10px]"
        onClick={() => void load()}
        style={{ color: "var(--color-text-dim)" }}
        data-testid="project-delivery-refresh"
      >
        <RefreshCw size={10} />
        刷新
      </button>
    </div>
  );
}
