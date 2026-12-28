import type { BackgroundJobDto, ExportMp4ResultDto } from "../../../shared/duanju-ipc";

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
): { result: ExportMp4ResultDto | null; notice: PendingExport | null } {
  // JobManager lists newest first. A job can finish before the IPC reply arrives,
  // or while its progress HUD is minimized. Read both states from the same list.
  const job = sessionId ? jobs.find((entry) => entry.kind === kind && entry.sessionId === sessionId) : null;
  return {
    result: job?.status === "completed" ? job.mp4Result ?? null : null,
    notice: job && (job.status === "running" || job.status === "queued") && job.jobId === pending?.jobId
      ? pending : null,
  };
}
