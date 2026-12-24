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
}

export interface JobManagerCallbacks {
  onJobListChanged?: (jobs: BackgroundJobDto[]) => void;
  onProgress?: (event: ProgressEventDto) => void;
  onJobTerminal?: (job: BackgroundJobDto) => void;
  onJobDismissed?: (jobId: string) => void;
}

export class JobManager {
  private readonly jobs = new Map<string, InternalJob>();
  public readonly aiPool: AsyncSemaphore;
  public readonly mediaPool: AsyncSemaphore;
  private onJobListChanged?: (jobs: BackgroundJobDto[]) => void;
  private onProgress?: (event: ProgressEventDto) => void;
  private onJobTerminal?: (job: BackgroundJobDto) => void;
  private onJobDismissed?: (jobId: string) => void;

  constructor(maxAi = 3, maxMedia = 2) {
    this.aiPool = new AsyncSemaphore(maxAi);
    this.mediaPool = new AsyncSemaphore(maxMedia);
  }

  setCallbacks(cbs: JobManagerCallbacks): void {
    this.onJobListChanged = cbs.onJobListChanged;
    this.onProgress = cbs.onProgress;
    this.onJobTerminal = cbs.onJobTerminal;
    this.onJobDismissed = cbs.onJobDismissed;
  }

  hydrateFromStore(storedJobs: BackgroundJobDto[]): void {
    for (const raw of storedJobs) {
      if (!raw?.jobId || this.jobs.has(raw.jobId)) continue;
      const normalized: BackgroundJobDto =
        raw.status === "running" || raw.status === "queued"
          ? {
              ...raw,
              status: "cancelled",
              message: "上次应用退出时未完成，已自动归档",
              detail: undefined,
              queuePosition: undefined,
            }
          : { ...raw, queuePosition: undefined };
      const parsedTs = Date.parse(normalized.createdAt);
      this.jobs.set(normalized.jobId, {
        dto: normalized,
        controller: new AbortController(),
        startedMs: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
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
    this.onJobListChanged?.(this.listJobs());
  }

  private createJob(
    kind: BackgroundJobDto["kind"],
    dramaTitle: string,
    episodesDir: string,
    initialStage: ProgressEventDto["stage"],
  ): InternalJob {
    const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const now = Date.now();
    const internal: InternalJob = {
      controller: new AbortController(),
      startedMs: now,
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
      },
    };
    this.jobs.set(jobId, internal);
    this.emit();
    return internal;
  }

  private updateJob(jobId: string, patch: Partial<BackgroundJobDto>): void {
    const item = this.jobs.get(jobId);
    if (!item) return;
    item.dto = {
      ...item.dto,
      ...patch,
      elapsedMs: Math.max(0, Date.now() - item.startedMs),
    };
    if (
      item.dto.status === "completed" ||
      item.dto.status === "failed" ||
      item.dto.status === "cancelled"
    ) {
      try {
        this.onJobTerminal?.({ ...item.dto });
      } catch {
        // never break job state transitions on persistence error
      }
    }
    this.emit();
  }

  enqueuePlanJob(
    input: GeneratePlanInputDto,
    executor: (opts: {
      jobId: string;
      input: GeneratePlanInputDto;
      signal: AbortSignal;
      aiPool: AsyncSemaphore;
      mediaPool: AsyncSemaphore;
      onProgress: (evt: ProgressEventDto) => void;
    }) => Promise<CutPlanSessionDto>,
  ): { jobId: string; job: BackgroundJobDto } {
    const title = input.customDramaTitle?.trim() || path.basename(input.episodesDir.trim()) || "未命名短剧";
    const internal = this.createJob("generate_plan", title, input.episodesDir.trim(), "probe");
    const { jobId } = internal.dto;

    void (async () => {
      try {
        this.updateJob(jobId, { status: "running", message: "正在启动排片任务…", percent: 4 });
        const session = await executor({
          jobId,
          input: { ...input, jobId },
          signal: internal.controller.signal,
          aiPool: this.aiPool,
          mediaPool: this.mediaPool,
          onProgress: (evt) => {
            const withJob: ProgressEventDto = { ...evt, jobId };
            this.updateJob(jobId, {
              status: "running",
              stage: evt.stage,
              percent: evt.percent,
              message: evt.message,
              detail: evt.detail,
            });
            this.onProgress?.(withJob);
          },
        });
        this.updateJob(jobId, {
          status: "completed",
          dramaTitle: session.dramaTitle,
          sessionId: session.sessionId,
          percent: 100,
          message: `已完成 ${session.rows.length} 条排片，点击去审片`,
          detail: undefined,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (internal.controller.signal.aborted || msg.includes("TASK_CANCELLED")) {
          this.updateJob(jobId, {
            status: "cancelled",
            message: "已取消任务",
            detail: undefined,
          });
        } else {
          this.updateJob(jobId, {
            status: "failed",
            error: msg,
            message: `任务失败：${msg.slice(0, 80)}`,
          });
        }
      }
    })();

    return { jobId, job: { ...internal.dto } };
  }

  enqueueExportMp4Job(
    input: ExportMp4InputDto,
    dramaTitle: string,
    outputDir: string,
    executor: (opts: {
      jobId: string;
      input: ExportMp4InputDto;
      signal: AbortSignal;
      mediaPool: AsyncSemaphore;
      onProgress: (evt: ProgressEventDto) => void;
    }) => Promise<ExportMp4ResultDto>,
  ): { jobId: string; job: BackgroundJobDto } {
    const internal = this.createJob("export_mp4", dramaTitle, outputDir, "mp4");
    const { jobId } = internal.dto;

    void (async () => {
      try {
        this.updateJob(jobId, { status: "running", message: "正在排队等待媒体渲染槽位…", percent: 2 });
        const res = await executor({
          jobId,
          input: { ...input, jobId },
          signal: internal.controller.signal,
          mediaPool: this.mediaPool,
          onProgress: (evt) => {
            const withJob: ProgressEventDto = { ...evt, jobId };
            this.updateJob(jobId, {
              status: "running",
              stage: evt.stage,
              percent: evt.percent,
              message: evt.message,
              detail: evt.detail,
            });
            this.onProgress?.(withJob);
          },
        });
        this.updateJob(jobId, {
          status: "completed",
          sessionId: input.sessionId,
          percent: 100,
          message: `已导出 ${res.exportedFiles.length} 条 MP4 成片`,
          detail: res.outputDir,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (internal.controller.signal.aborted || msg.includes("TASK_CANCELLED")) {
          this.updateJob(jobId, { status: "cancelled", message: "已取消导出" });
        } else {
          this.updateJob(jobId, { status: "failed", error: msg, message: `导出失败：${msg.slice(0, 80)}` });
        }
      }
    })();

    return { jobId, job: { ...internal.dto } };
  }

  enqueueMashupPlanJob(
    input: GenerateMashupPlanInputDto,
    executor: (opts: {
      jobId: string;
      input: GenerateMashupPlanInputDto;
      signal: AbortSignal;
      aiPool: AsyncSemaphore;
      mediaPool: AsyncSemaphore;
      onProgress: (evt: ProgressEventDto) => void;
    }) => Promise<MashupPlanSessionDto>,
  ): { jobId: string; job: BackgroundJobDto } {
    const title = input.customDramaTitle?.trim() || path.basename(input.sourcesDir.trim()) || "混剪剧目";
    const internal = this.createJob("mashup_plan", title, input.sourcesDir.trim(), "probe");
    const { jobId } = internal.dto;

    void (async () => {
      try {
        this.updateJob(jobId, { status: "running", message: "正在启动多源混剪分析…", percent: 4 });
        const session = await executor({
          jobId,
          input: { ...input, jobId },
          signal: internal.controller.signal,
          aiPool: this.aiPool,
          mediaPool: this.mediaPool,
          onProgress: (evt) => {
            const withJob: ProgressEventDto = { ...evt, jobId };
            this.updateJob(jobId, {
              status: "running",
              stage: evt.stage,
              percent: evt.percent,
              message: evt.message,
              detail: evt.detail,
            });
            this.onProgress?.(withJob);
          },
        });
        this.updateJob(jobId, {
          status: "completed",
          dramaTitle: session.dramaTitle,
          sessionId: session.sessionId,
          percent: 100,
          message: `已完成 ${session.clips.length} 条混剪规划，点击去审片`,
          detail: undefined,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (internal.controller.signal.aborted || msg.includes("TASK_CANCELLED")) {
          this.updateJob(jobId, { status: "cancelled", message: "已取消混剪任务" });
        } else {
          this.updateJob(jobId, { status: "failed", error: msg, message: `混剪失败：${msg.slice(0, 80)}` });
        }
      }
    })();

    return { jobId, job: { ...internal.dto } };
  }

  enqueueMashupMp4Job(
    input: ExportMp4InputDto,
    dramaTitle: string,
    outputDir: string,
    executor: (opts: {
      jobId: string;
      input: ExportMp4InputDto;
      signal: AbortSignal;
      mediaPool: AsyncSemaphore;
      onProgress: (evt: ProgressEventDto) => void;
    }) => Promise<ExportMp4ResultDto>,
  ): { jobId: string; job: BackgroundJobDto } {
    const internal = this.createJob("mashup_mp4", dramaTitle, outputDir, "mp4");
    const { jobId } = internal.dto;

    void (async () => {
      try {
        this.updateJob(jobId, { status: "running", message: "正在排队等待媒体渲染槽位…", percent: 2 });
        const res = await executor({
          jobId,
          input: { ...input, jobId },
          signal: internal.controller.signal,
          mediaPool: this.mediaPool,
          onProgress: (evt) => {
            const withJob: ProgressEventDto = { ...evt, jobId };
            this.updateJob(jobId, {
              status: "running",
              stage: evt.stage,
              percent: evt.percent,
              message: evt.message,
              detail: evt.detail,
            });
            this.onProgress?.(withJob);
          },
        });
        this.updateJob(jobId, {
          status: "completed",
          sessionId: input.sessionId,
          percent: 100,
          message: `已渲染 ${res.exportedFiles.length} 条混剪 MP4`,
          detail: res.outputDir,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (internal.controller.signal.aborted || msg.includes("TASK_CANCELLED")) {
          this.updateJob(jobId, { status: "cancelled", message: "已取消渲染" });
        } else {
          this.updateJob(jobId, { status: "failed", error: msg, message: `渲染失败：${msg.slice(0, 80)}` });
        }
      }
    })();

    return { jobId, job: { ...internal.dto } };
  }

  cancelJob(jobId: string): boolean {
    const item = this.jobs.get(jobId);
    if (!item) return false;
    if (item.dto.status !== "queued" && item.dto.status !== "running") return false;
    item.controller.abort();
    this.updateJob(jobId, { status: "cancelled", message: "正在取消任务…" });
    return true;
  }

  cancelLatestRunning(): boolean {
    const running = [...this.jobs.values()]
      .filter((j) => j.dto.status === "running" || j.dto.status === "queued")
      .sort((a, b) => b.startedMs - a.startedMs);
    if (running.length === 0) return false;
    return this.cancelJob(running[0].dto.jobId);
  }

  cancelAllJobs(): void {
    for (const item of this.jobs.values()) {
      if (item.dto.status === "running" || item.dto.status === "queued") {
        item.controller.abort();
      }
    }
  }

  dismissJob(jobId: string): boolean {
    const item = this.jobs.get(jobId);
    if (!item) return false;
    if (item.dto.status === "running" || item.dto.status === "queued") return false;
    this.jobs.delete(jobId);
    try {
      this.onJobDismissed?.(jobId);
    } catch {
      // ignore storage cleanup errors
    }
    this.emit();
    return true;
  }
}

export const sharedJobManager = new JobManager(3, 2);
