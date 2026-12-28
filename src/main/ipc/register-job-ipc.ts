import type { ExportMp4InputDto, GenerateMashupPlanInputDto, GeneratePlanInputDto } from "../../shared/duanju-ipc";
import { exportSessionToMp4, generateCutPlanSession } from "../duanju/cut-series";
import { sharedJobManager } from "../duanju/job-manager";
import { exportMashupSessionToMp4, generateMashupPlanSession } from "../duanju/mashup-series";
import { loadJobRecovery, loadMashupSession, loadPlanSession } from "../storage/app-store";
import { handleTrusted } from "./ipc-helpers";

function enqueuePlan(input: GeneratePlanInputDto, retryJobId?: string) {
  return sharedJobManager.enqueuePlanJob(input, ({ input, onProgress, ...runtime }) =>
    generateCutPlanSession(input, onProgress, runtime), retryJobId,
  );
}

function enqueueMashup(input: GenerateMashupPlanInputDto, retryJobId?: string) {
  return sharedJobManager.enqueueMashupPlanJob(input, ({ input, onProgress, ...runtime }) =>
    generateMashupPlanSession(input, onProgress, runtime), retryJobId,
  );
}

function enqueueMp4(kind: "export_mp4" | "mashup_mp4", input: ExportMp4InputDto, retryJobId?: string) {
  if (kind === "mashup_mp4") {
    return sharedJobManager.enqueueMashupMp4Job(
      input, loadMashupSession(input.sessionId)?.dramaTitle || "混剪导出", input.outputDir,
      ({ input, onProgress, ...runtime }) => exportMashupSessionToMp4(input, onProgress, runtime),
      retryJobId,
    );
  }
  return sharedJobManager.enqueueExportMp4Job(
    input, loadPlanSession(input.sessionId)?.dramaTitle || "成片导出", input.outputDir,
    ({ input, onProgress, ...runtime }) => exportSessionToMp4(input, onProgress, runtime),
    retryJobId,
  );
}

export function registerJobIpcHandlers(): void {
  handleTrusted("enqueuePlanJob", (_event, input) => enqueuePlan(input));
  handleTrusted("enqueueMashupPlanJob", (_event, input) => enqueueMashup(input));
  handleTrusted("enqueueExportMp4Job", (_event, input) => enqueueMp4("export_mp4", input));
  handleTrusted("enqueueMashupMp4Job", (_event, input) => enqueueMp4("mashup_mp4", input));
  handleTrusted("listJobs", () => sharedJobManager.listJobs());
  handleTrusted("cancelJob", (_event, { jobId }) => ({ cancelled: sharedJobManager.cancelJob(jobId) }));
  handleTrusted("dismissJob", (_event, { jobId }) => ({ dismissed: sharedJobManager.dismissJob(jobId) }));
  handleTrusted("retryJob", (_event, { jobId }) => {
    // Only the job ID comes from the renderer. Revalidate the original request against today's contract.
    const request = loadJobRecovery(jobId);
    switch (request.kind) {
      case "generate_plan": return enqueuePlan(request.input, jobId);
      case "mashup_plan": return enqueueMashup(request.input, jobId);
      case "export_mp4":
      case "mashup_mp4": return enqueueMp4(request.kind, request.input, jobId);
    }
  });
}
