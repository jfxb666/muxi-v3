import crypto from "node:crypto";
import path from "node:path";
import type {
  BackgroundJobDto,
  CutPlanSessionDto,
  ExportMp4InputDto,
  ExportMp4ResultDto,
  GenerateMashupPlanInputDto,
  GeneratePlanInputDto,
  MashupPlanSessionDto,
  ProgressEventDto,
} from "../../shared/duanju-ipc";

/**
 * 主进程双通道限流后台任务调度器（JobManager）：
 * - 彻底取代旧版模块级单例 `activeAbortController`；
 * - 支持同时提交多部短剧排片 / MP4 导出，每任务拥有独立 AbortController 与状态机；
 * - 双信号量限流：云端 AI 池（默认 3 并发）与本地重负载媒体池（默认 2 并发）完全解耦，
 *   正在等云端 AI 返回的短剧不占本地 FFmpeg/OCR 槽位！
 */

export class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private maxConcurrent: number) {}

  setLimit(next: number): void {
    this.maxConcurrent = Math.max(1, Math.min(8, Math.round(next)));
    this.flush();
  }

  getLimit(): number {
    return this.maxConcurrent;
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    await this.acquire(signal);
    try {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      return await fn();
    } finally {
      this.active = Math.max(0, this.active - 1);
      this.flush();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
        this.active++;
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(grant);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error("TASK_CANCELLED"));
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(grant);
    });
  }

  private flush(): void {
    while (this.active < this.maxConcurrent && this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      next();
    }
  }
}

interface InternalJob {
  dto: BackgroundJobDto;
  controller: AbortController;
  startedMs: number;
  lastCheckpointMs: number;
}

export type JobInput = GeneratePlanInputDto | GenerateMashupPlanInputDto | ExportMp4InputDto;

type JobExecutor<Input, Result> = (options: {
  jobId: string;
  input: Input;
  signal: AbortSignal;
  aiPool: AsyncSemaphore;
  mediaPool: AsyncSemaphore;
  onProgress: (event: ProgressEventDto) => void;
}) => Promise<Result>;

/** Reopening a queue never launches work automatically. Older rows lack the original options. */
export function restoreJobState(job: BackgroundJobDto): BackgroundJobDto {
  if (job.status !== "queued" && job.status !== "running") return job;
  return {
    ...job,
    status: job.canRetry ? "interrupted" : "cancelled",
    message: job.canRetry ? "上次应用退出时未完成，可用原参数重试" : "上次应用退出时未完成，已自动归档",
    detail: undefined,
    queuePosition: undefined,
  };
}

export interface JobManagerCallbacks {
  onJobListChanged?: (jobs: BackgroundJobDto[]) => void;
  onProgress?: (event: ProgressEventDto) => void;
  onJobCheckpoint?: (job: BackgroundJobDto, input?: JobInput) => void;
  onJobTerminal?: (job: BackgroundJobDto) => void;
  onJobDismissed?: (jobId: string) => void;
}

export class JobManager {
  private readonly jobs = new Map<string, InternalJob>();
  public readonly aiPool: AsyncSemaphore;
  public readonly mediaPool: AsyncSemaphore;
  private callbacks: JobManagerCallbacks = {};

  constructor(maxAi = 3, maxMedia = 2) {
    this.aiPool = new AsyncSemaphore(maxAi);
    this.mediaPool = new AsyncSemaphore(maxMedia);
  }

  setCallbacks(cbs: JobManagerCallbacks): void {
    this.callbacks = cbs;
  }

  hydrateFromStore(storedJobs: BackgroundJobDto[]): void {
    for (const raw of storedJobs) {
      if (!raw?.jobId || this.jobs.has(raw.jobId)) continue;
      const normalized = restoreJobState(raw);
      const parsedTs = Date.parse(normalized.createdAt);
      this.jobs.set(normalized.jobId, {
        dto: normalized,
        controller: new AbortController(),
        startedMs: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
        lastCheckpointMs: 0,
      });
    }
    this.emit();
  }

  setLimits(maxAi: number, maxMedia: number): void {
    this.aiPool.setLimit(maxAi);
    this.mediaPool.setLimit(maxMedia);
  }

  listJobs(): BackgroundJobDto[] {
    let qPos = 1;
    return [...this.jobs.values()]
      .sort((a, b) => b.startedMs - a.startedMs)
      .map((j) => ({
        ...j.dto,
        elapsedMs:
          j.dto.status === "running" || j.dto.status === "queued"
            ? Math.max(0, Date.now() - j.startedMs)
            : j.dto.elapsedMs,
        ...(j.dto.status === "queued" ? { queuePosition: qPos++ } : {}),
      }));
  }

  hasRunningJobs(): boolean {
    for (const j of this.jobs.values()) {
      if (j.dto.status === "queued" || j.dto.status === "running") return true;
    }
    return false;
  }

  runningCount(): number {
    let cnt = 0;
    for (const j of this.jobs.values()) {
      if (j.dto.status === "queued" || j.dto.status === "running") cnt++;
    }
    return cnt;
  }

  private emit(): void {
    this.callbacks.onJobListChanged?.(this.listJobs());
  }

  private createJob(
    kind: BackgroundJobDto["kind"],
    dramaTitle: string,
    episodesDir: string,
    initialStage: ProgressEventDto["stage"],
    input: JobInput,
    retryJobId?: string,
  ): InternalJob {
    if (retryJobId) {
      const previous = this.jobs.get(retryJobId)?.dto;
      if (!previous?.canRetry || previous.kind !== kind || (previous.status !== "failed" && previous.status !== "interrupted")) {
        throw new Error("任务已经启动或无法重试");
      }
    }
    const jobId = retryJobId ?? `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const now = Date.now();
    const internal: InternalJob = {
      controller: new AbortController(),
      startedMs: now,
      lastCheckpointMs: now,
      dto: {
        jobId,
        kind,
        status: "queued",
        dramaTitle,
        episodesDir,
        stage: initialStage,
        percent: 2,
        message: "已加入后台队列，准备启动…",
        createdAt: new Date(now).toISOString(),
        elapsedMs: 0,
        ...("sessionId" in input ? { sessionId: input.sessionId } : {}),
      },
    };
    // Commit the request before starting work so a crash cannot leave a job with no retry data.
    this.callbacks.onJobCheckpoint?.({ ...internal.dto }, input);
    this.jobs.set(jobId, internal);
    this.emit();
    return internal;
  }

  private updateJob(item: InternalJob, patch: Partial<BackgroundJobDto>): void {
    // Ignore late results from a previous attempt, including callbacks after exit/cancellation.
    if (this.jobs.get(item.dto.jobId) !== item || (item.dto.status !== "running" && item.dto.status !== "queued")) return;
    const previous = item.dto;
    item.dto = {
      ...item.dto,
      ...patch,
      elapsedMs: Math.max(0, Date.now() - item.startedMs),
    };
    if (item.dto.status === "running" || item.dto.status === "queued") {
      // Persist stage boundaries promptly, coalesce rapid FFmpeg/OCR progress updates.
      const now = Date.now();
      if (previous.status !== item.dto.status || previous.stage !== item.dto.stage || now - item.lastCheckpointMs >= 5000) {
        item.lastCheckpointMs = now;
        this.callbacks.onJobCheckpoint?.({ ...item.dto });
      }
    } else {
      if (item.dto.status === "failed" || item.dto.status === "interrupted") {
        item.dto.canRetry = Boolean(this.callbacks.onJobCheckpoint);
        item.dto.detail = undefined;
      }
      this.callbacks.onJobTerminal?.({ ...item.dto });
    }
    this.emit();
  }

  private runJob<Input extends JobInput, Result>(
    job: InternalJob,
    input: Input,
    executor: JobExecutor<Input, Result>,
    startMessage: string,
    completed: (result: Result) => Pick<BackgroundJobDto, "sessionId" | "message" | "dramaTitle" | "detail" | "mp4Result">,
  ): { jobId: string; job: BackgroundJobDto } {
    const { jobId } = job.dto;
    const signal = job.controller.signal;
    const run = async () => {
      try {
        this.updateJob(job, { status: "running", message: startMessage, percent: job.dto.stage === "mp4" ? 2 : 4 });
        const result = await executor({
          jobId,
          input: { ...input, jobId },
          signal,
          aiPool: this.aiPool,
          mediaPool: this.mediaPool,
          onProgress: (event) => {
            if (signal.aborted || job.dto.status !== "running") return;
            const { stage, percent, message, detail } = event;
            this.updateJob(job, { stage, percent, message, detail });
            this.callbacks.onProgress?.({ ...event, jobId });
          },
        });
        this.updateJob(job, { status: "completed", percent: 100, detail: undefined, ...completed(result) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (signal.aborted || message.includes("TASK_CANCELLED")) {
          this.updateJob(job, { status: "cancelled", message: "已取消任务", detail: undefined });
        } else {
          this.updateJob(job, { status: "failed", error: message, message: `任务失败：${message.slice(0, 80)}` });
        }
      }
    };
    void run();
    return { jobId, job: { ...job.dto } };
  }

  enqueuePlanJob(
    input: GeneratePlanInputDto,
    executor: JobExecutor<GeneratePlanInputDto, CutPlanSessionDto>,
    retryJobId?: string,
  ) {
    const title = input.customDramaTitle?.trim() || path.basename(input.episodesDir.trim()) || "未命名短剧";
    const job = this.createJob("generate_plan", title, input.episodesDir.trim(), "probe", input, retryJobId);
    return this.runJob(job, input, executor, "正在启动排片任务…", (session) => ({
      dramaTitle: session.dramaTitle,
      sessionId: session.sessionId,
      message: `已完成 ${session.rows.length} 条排片，点击去审片`,
    }));
  }

  enqueueMashupPlanJob(
    input: GenerateMashupPlanInputDto,
    executor: JobExecutor<GenerateMashupPlanInputDto, MashupPlanSessionDto>,
    retryJobId?: string,
  ) {
    const title = input.customDramaTitle?.trim() || path.basename(input.sourcesDir.trim()) || "混剪剧目";
    const job = this.createJob("mashup_plan", title, input.sourcesDir.trim(), "probe", input, retryJobId);
    return this.runJob(job, input, executor, "正在启动多源混剪分析…", (session) => ({
      dramaTitle: session.dramaTitle,
      sessionId: session.sessionId,
      message: `已完成 ${session.clips.length} 条混剪规划，点击去审片`,
    }));
  }

  enqueueExportMp4Job(
    input: ExportMp4InputDto,
    dramaTitle: string,
    outputDir: string,
    executor: JobExecutor<ExportMp4InputDto, ExportMp4ResultDto>,
    retryJobId?: string,
  ) {
    const job = this.createJob("export_mp4", dramaTitle, outputDir, "mp4", input, retryJobId);
    return this.runJob(job, input, executor, "正在排队等待媒体渲染槽位…", (result) => ({
      dramaTitle,
      sessionId: input.sessionId,
      message: `已导出 ${result.exportedFiles.length} 条 MP4 成片`,
      detail: result.outputDir,
      mp4Result: result,
    }));
  }

  enqueueMashupMp4Job(
    input: ExportMp4InputDto,
    dramaTitle: string,
    outputDir: string,
    executor: JobExecutor<ExportMp4InputDto, ExportMp4ResultDto>,
    retryJobId?: string,
  ) {
    const job = this.createJob("mashup_mp4", dramaTitle, outputDir, "mp4", input, retryJobId);
    return this.runJob(job, input, executor, "正在排队等待媒体渲染槽位…", (result) => ({
      dramaTitle,
      sessionId: input.sessionId,
      message: `已渲染 ${result.exportedFiles.length} 条混剪 MP4`,
      detail: result.outputDir,
      mp4Result: result,
    }));
  }

  cancelJob(jobId: string): boolean {
    const item = this.jobs.get(jobId);
    if (!item) return false;
    if (item.dto.status !== "queued" && item.dto.status !== "running") return false;
    item.controller.abort();
    this.updateJob(item, { status: "cancelled", message: "已取消任务", detail: undefined });
    return true;
  }

  cancelLatestRunning(): boolean {
    const running = [...this.jobs.values()]
      .filter((j) => j.dto.status === "running" || j.dto.status === "queued")
      .sort((a, b) => b.startedMs - a.startedMs);
    if (running.length === 0) return false;
    return this.cancelJob(running[0].dto.jobId);
  }

  cancelAllJobs(status: "cancelled" | "interrupted" = "cancelled"): void {
    for (const item of this.jobs.values()) {
      if (item.dto.status === "running" || item.dto.status === "queued") {
        item.controller.abort();
        this.updateJob(item, {
          status,
          message: status === "interrupted" ? "上次应用退出时未完成，可用原参数重试" : "已取消任务",
          detail: undefined,
        });
      }
    }
  }

  dismissJob(jobId: string): boolean {
    const item = this.jobs.get(jobId);
    if (!item) return false;
    if (item.dto.status === "running" || item.dto.status === "queued") return false;
    this.jobs.delete(jobId);
    try {
      this.callbacks.onJobDismissed?.(jobId);
    } catch {
      // ignore storage cleanup errors
    }
    this.emit();
    return true;
  }
}

export const sharedJobManager = new JobManager(3, 2);
