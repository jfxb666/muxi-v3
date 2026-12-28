import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntimeSampler } from "../../src/main/media/runtime-performance";

const GiB = 1024 ** 3;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("runtime performance monitor", () => {
  it("recommends media concurrency within the 1–4 setting and the machine's CPU and memory budgets", () => {
    const threads = vi.spyOn(os, "availableParallelism");
    const memory = vi.spyOn(os, "totalmem");
    for (const [cpuCount, ramGiB, expected] of [[2, 32, 1], [16, 8, 1], [8, 16, 2], [64, 128, 4]]) {
      threads.mockReturnValue(cpuCount);
      memory.mockReturnValue(ramGiB * GiB);
      const sample = createRuntimeSampler();
      expect(sample(0).recommendedMediaJobs).toBe(expected);
    }
  });

  it("uses deltas across all processors and resets the first reading after the panel was closed", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const core = (user: number, idle: number) => ({
      model: "Test CPU", speed: 2500, times: { user, idle, nice: 0, sys: 0, irq: 0 },
    });
    const cpus = vi.spyOn(os, "cpus").mockReturnValue([core(100, 400), core(200, 300)]);
    vi.spyOn(os, "freemem").mockReturnValue(2 * GiB);
    const sample = createRuntimeSampler();
    expect(sample(0).systemCpuPercent).toBeNull();
    vi.advanceTimersByTime(2000);
    cpus.mockReturnValue([core(2100, 400), core(1200, 1300)]);
    expect(sample(3)).toMatchObject({
      systemCpuPercent: 75,
      freeMemoryBytes: 2 * GiB,
      activeJobs: 3,
      cpuModel: "Test CPU",
    });
    vi.advanceTimersByTime(60_000);
    cpus.mockReturnValue([core(3100, 400), core(2200, 1300)]);
    expect(sample(0).systemCpuPercent).toBeNull();
  });
});
