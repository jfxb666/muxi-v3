import { useState } from "react";
import type { BackgroundJobDto, ExportJianyingDraftResultDto, ExportMp4ResultDto } from "../../../shared/duanju-ipc";

export interface PendingExport {
  jobId: string;
  outputDir: string;
  count: number;
}

export function sessionDelivery(
  jobs: BackgroundJobDto[],
  kind: "export_mp4" | "mashup_mp4",
  sessionId: string | undefined,
  pending: PendingExport | null,
  options?: { stale?: boolean; currentJobIds?: ReadonlySet<string> },
): { result: ExportMp4ResultDto | null; notice: PendingExport | null; stale?: boolean } {
  // JobManager lists newest first. A job can finish before the IPC reply arrives,
  // or while its progress HUD is minimized. Read both states from the same list.
  const job = sessionId ? jobs.find((entry) => entry.kind === kind && entry.sessionId === sessionId) : null;
  // 修改后只信任当前版本入队的任务。新任务尚未同步或从任务坞移除时，不能回退到旧回执。
  const isStale = (entry: BackgroundJobDto) => options?.stale && !options.currentJobIds?.has(entry.jobId);
  const current = job && !isStale(job) ? job : undefined;
  const result = current?.status === "completed" ? current.mp4Result ?? null : null;
  const stale = options?.stale && !result && sessionId && jobs.some((entry) =>
    entry.kind === kind && entry.sessionId === sessionId && isStale(entry) && entry.mp4Result);
  return {
    result,
    ...(stale ? { stale: true } : {}),
    notice: current && (current.status === "running" || current.status === "queued") && current.jobId === pending?.jobId
      ? pending : null,
  };
}

interface DeliveryRecord {
  revision: number;
  draftResult?: ExportJianyingDraftResultDto;
  staleDraft?: boolean;
  pending?: PendingExport;
  currentJobIds?: ReadonlySet<string>;
}

/** 仅跟踪本次打开应用后的编辑。切换项目、最小化任务或收到迟到回执都不会撤销失效标记。 */
export function useSessionDelivery(
  jobs: BackgroundJobDto[],
  kind: "export_mp4" | "mashup_mp4",
  sessionId: string | undefined,
) {
  const [records, setRecords] = useState(() => new Map<string, DeliveryRecord>());
  const record = sessionId ? records.get(sessionId) : undefined;
  const revision = record?.revision ?? 0;
  const mp4 = sessionDelivery(jobs, kind, sessionId, record?.pending ?? null, {
    stale: revision > 0, currentJobIds: record?.currentJobIds,
  });

  const invalidate = (id: string) => {
    setRecords((previous) => {
      const old = previous.get(id);
      return new Map(previous).set(id, {
        revision: (old?.revision ?? 0) + 1,
        staleDraft: Boolean(old?.draftResult || old?.staleDraft),
      });
    });
  };
  const save = (patch: Pick<DeliveryRecord, "pending" | "draftResult" | "staleDraft">) => {
    if (!sessionId) return;
    setRecords((previous) => {
      const latest = previous.get(sessionId);
      // 使用发起导出时的版本，同一会话改片前尚在等待 IPC 的导出也不能覆盖新版本。
      if ((latest?.revision ?? 0) !== revision) return previous;
      const next = { revision, ...latest, ...patch };
      if (revision > 0 && patch.pending) {
        next.currentJobIds = new Set(latest?.currentJobIds).add(patch.pending.jobId);
      }
      return new Map(previous).set(sessionId, next);
    });
  };
  return {
    draftResult: record?.draftResult ?? null,
    staleTargets: [record?.staleDraft && "剪映草稿", mp4.stale && "MP4"].filter(Boolean).join("、"),
    mp4,
    invalidate,
    saveDraft: (draftResult: ExportJianyingDraftResultDto) => save({ draftResult, staleDraft: false }),
    queueMp4: (pending: PendingExport) => save({ pending }),
  };
}
