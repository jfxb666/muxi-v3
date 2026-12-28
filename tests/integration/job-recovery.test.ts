import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JobManager } from "../../src/main/duanju/job-manager";
import {
  closeAppStore,
  deleteJobHistory,
  getAppStoreDb,
  listJobHistory,
  loadJobRecovery,
  resolveDataDir,
  setStoreDataDirForTests,
  upsertJobHistory,
} from "../../src/main/storage/app-store";

let testRoot: string;
beforeEach(() => {
  testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-recovery-"));
  setStoreDataDirForTests(testRoot);
});

afterEach(() => {
  setStoreDataDirForTests(null);
  fs.rmSync(testRoot, { recursive: true, force: true });
});

function openQueue() {
  const manager = new JobManager();
  manager.setCallbacks({
    onJobCheckpoint: upsertJobHistory,
    onJobTerminal: upsertJobHistory,
    onJobDismissed: deleteJobHistory,
  });
  manager.hydrateFromStore(listJobHistory());
  return manager;
}

describe("background queue recovery", () => {
  it("durably checkpoints before work completes and exposes only a manual retry after restart", () => {
    const manager = openQueue();
    const { jobId } = manager.enqueuePlanJob(
      { episodesDir: resolveDataDir(), draftName: "private-draft-name", analysisMode: "local_offline" },
      async ({ onProgress }) => {
        onProgress({ stage: "ocr", percent: 30, message: "读取字幕" });
        return new Promise(() => {});
      },
    );
    closeAppStore();

    const reopened = openQueue();
    expect(reopened.runningCount()).toBe(0);
    const jobs = reopened.listJobs();
    expect(jobs).toMatchObject([{ jobId, status: "interrupted", stage: "ocr", percent: 30, canRetry: true }]);
    expect(JSON.stringify(jobs)).not.toContain("private-draft-name");
    expect(reopened.dismissJob(jobId)).toBe(true);
    expect(openQueue().listJobs()).toEqual([]);
  });

  it("keeps a readable checkpoint visible without retry when its recovery data is corrupt", () => {
    const manager = openQueue();
    const { jobId } = manager.enqueuePlanJob({ episodesDir: testRoot }, () => new Promise(() => {}));
    // Simulate a damaged historical request, leaving the public job summary intact.
    getAppStoreDb().prepare("UPDATE job_history SET recovery_json = ? WHERE job_id = ?").run("{", jobId);
    closeAppStore();

    const reopened = openQueue();
    expect(reopened.listJobs()).toMatchObject([{ jobId, status: "cancelled" }]);
    expect(reopened.listJobs()[0].canRetry).toBeFalsy();
    expect(() => loadJobRecovery(jobId)).toThrow("缺少重试参数");
    expect(reopened.dismissJob(jobId)).toBe(true);
  });

  it("keeps shutdown recoverable, but honors explicit cancellation even if the old worker responds late", async () => {
    const manager = openQueue();
    const waitForAbort = ({ signal }: { signal: AbortSignal }) => new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("TASK_CANCELLED")), { once: true });
    });
    const cancelled = manager.enqueuePlanJob({ episodesDir: testRoot }, waitForAbort);
    const input = { sourcesDir: testRoot, useAiRanking: false, extraHookAssetIds: ["hook-1"] };
    const interrupted = manager.enqueueMashupPlanJob(input, waitForAbort);
    manager.cancelJob(cancelled.jobId);
    manager.cancelAllJobs("interrupted");
    await Promise.resolve();
    closeAppStore();

    const jobs = openQueue().listJobs();
    expect(jobs.find((job) => job.jobId === cancelled.jobId)?.status).toBe("cancelled");
    expect(() => loadJobRecovery(cancelled.jobId)).toThrow();
    expect(jobs.find((job) => job.jobId === interrupted.jobId)).toMatchObject({
      status: "interrupted", canRetry: true,
    });
    expect(loadJobRecovery(interrupted.jobId)).toEqual({ kind: "mashup_plan", input });
  });
});
