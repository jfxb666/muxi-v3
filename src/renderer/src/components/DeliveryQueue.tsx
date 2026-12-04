import { Loader2, RotateCcw } from "lucide-react";
import { Chip } from "./ui";
import { queueLine, queueSummary, retryableFailedJobs } from "../lib/delivery-queue";
import { queueHealthLine } from "../lib/delivery-queue-health";
import type { DeliveryJobViewDto as DeliveryJobRow, EnvironmentHealthDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 项目级交付队列。
 *
 * 面板原本只显示「选中计划」的两张卡，20 个变体一起交付时看不出哪条挂了。队列行是
 * 唯一同时回答「哪条、什么状态、试了几次、为什么停」的地方，所以从面板里拆出来单测：
 * 这里的三条规则——可重试数量由后端判定、进行中必须显示第几次、没耗时就写没有——
 * 一旦被改坏，用户看到的就是「按钮点了没反应」。
 */
export function DeliveryQueue({
  jobs,
  busy,
  selectedPlanId,
  onRetryAll,
  onSelectPlan,
  health,
}: {
  jobs: DeliveryJobRow[];
  busy: string;
  selectedPlanId: string;
  onRetryAll: () => void;
  onSelectPlan: (planId: string) => void;
  health?: EnvironmentHealthDto | null;
}) {
  if (jobs.length === 0) return null;
  const stats = queueSummary(jobs);
  const retryable = retryableFailedJobs(jobs).length;
  const healthLine = queueHealthLine({ health, jobs });

  return (
    <div className="px-3 pt-2.5" data-testid="delivery-queue">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>项目交付队列</span>
        {retryable > 0 && (
          <button
            className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
            disabled={busy !== ""}
            title="只重排后端判定可重试、且次数未用尽的失败件；其余会被跳过并说明原因"
            onClick={onRetryAll}
          >
            {busy === "retryAll" ? <Loader2 size={10} className="animate-spin" /> : <RotateCcw size={10} />} 重试可重试的失败件（{retryable}）
          </button>
        )}
        <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
          {["进行中 " + stats.active, "失败 " + stats.failed, "成功 " + stats.succeeded, "共 " + stats.total].join(" · ")}
        </span>
      </div>
      {healthLine && (
        <div className="mt-1 flex flex-wrap items-baseline gap-1.5" data-testid="queue-health">
          <Chip tone={healthLine.tone}>{healthLine.headline}</Chip>
          <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }} title={healthLine.detail}>{healthLine.detail}</span>
        </div>
      )}
      <div className="mt-1 max-h-44 overflow-auto rounded" style={{ border: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
        {jobs.map((job) => {
          const line = queueLine(job);
          const active = line.planId === selectedPlanId;
          return (
            <button
              key={line.jobId}
              type="button"
              className="block w-full text-left px-2 py-1 border-b last:border-b-0"
              style={{
                borderColor: "var(--color-border, rgba(255,255,255,0.06))",
                background: active ? "var(--color-surface-2, rgba(255,255,255,0.04))" : undefined,
              }}
              title={line.detail}
              onClick={() => onSelectPlan(line.planId)}
            >
              <span className="flex items-center gap-1.5">
                <span className="font-mono text-[9px]" style={{ color: "var(--color-text-dim)" }}>…{line.planShort}</span>
                <Chip tone={line.tone}>{line.target === "mp4" ? "MP4" : "剪映"}</Chip>
                <span className="text-[9.5px] truncate" style={{ color: "var(--color-text-muted)" }}>{line.headline}</span>
              </span>
              <span className="block text-[9px] truncate" style={{ color: "var(--color-text-dim)" }}>{line.detail}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
