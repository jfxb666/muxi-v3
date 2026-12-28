import os from "node:os";
import type { RuntimePerformanceDto } from "../../shared/duanju-ipc";

const GiB = 1024 ** 3;

export function createRuntimeSampler() {
  const cpuThreads = os.availableParallelism();
  const totalMemoryBytes = os.totalmem();
  // Decode, alignment and OCR still use the CPU with GPU encoding enabled.
  // Reserve 2 GiB for the system, then budget 4 threads and 4 GiB per local job.
  const cpuSlots = Math.floor(cpuThreads / 4);
  const memorySlots = Math.floor((totalMemoryBytes / GiB - 2) / 4);
  const recommendedMediaJobs = Math.max(1, Math.min(4, cpuSlots, memorySlots));

  let previous: { at: number; cores: number; idle: number; total: number } | undefined;
  return (activeJobs: number, gpuEncoderLabel: string | null = null): RuntimePerformanceDto => {
    const cpus = os.cpus();
    const current = { at: performance.now(), cores: cpus.length, idle: 0, total: 0 };
    for (const { times } of cpus) {
      current.idle += times.idle;
      current.total += times.user + times.nice + times.sys + times.irq + times.idle;
    }

    // Only report a rate between consecutive readings. A stale baseline would
    // average over the entire time the preferences panel was closed.
    let systemCpuPercent: number | null = null;
    if (previous && current.cores === previous.cores && current.at - previous.at <= 6000) {
      const elapsed = current.total - previous.total;
      const idle = current.idle - previous.idle;
      if (elapsed > 0 && idle >= 0 && idle <= elapsed) {
        systemCpuPercent = Math.round(100 * (elapsed - idle) / elapsed);
      }
    }
    previous = current;
    return {
      cpuThreads,
      cpuModel: cpus[0]?.model.trim() ?? "",
      systemCpuPercent,
      totalMemoryBytes,
      freeMemoryBytes: os.freemem(),
      mainProcessRssBytes: process.memoryUsage.rss(),
      gpuEncoderLabel,
      recommendedMediaJobs,
      activeJobs,
    };
  };
}
