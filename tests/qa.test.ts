import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  analyzeJoinIntegrity,
  analyzeSubtitleMargin,
  detectFlashFrames,
  parseBlackDetect,
  parseSignalStats,
  parseSilenceDetect,
  parseVolumeDetect,
  runQaChecks,
  type GrayFrames,
} from "../src/main/media/qa";

describe("QA checks", () => {
  it("fails when output file does not exist", async () => {
    const result = await runQaChecks({
      outputPath: path.join(os.tmpdir(), "muxi-test-nonexistent-" + Date.now() + ".mp4"),
      expectedDurationMs: 5000,
    });
    expect(result.overallStatus).toBe("failed");
    expect(result.checks.some((c) => c.checkId === "file_exists" && c.status === "failed")).toBe(true);
  });

  it("fails decodable check for non-media file", async () => {
    const tmpFile = path.join(os.tmpdir(), `muxi-qa-test-${Date.now()}.txt`);
    fs.writeFileSync(tmpFile, "not a video");
    try {
      const result = await runQaChecks({ outputPath: tmpFile, expectedDurationMs: 5000 });
      expect(result.overallStatus).toBe("failed");
      expect(result.checks.some((c) => c.checkId === "decodable" && c.status === "failed")).toBe(true);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });

  it("parses blackdetect segments", () => {
    const stderr = [
      "[blackdetect @ 000001] black_start:0 black_end:2.5 black_duration:2.5",
      "[blackdetect @ 000001] black_start:8.25 black_end:9 black_duration:0.75",
    ].join("\n");
    expect(parseBlackDetect(stderr)).toEqual([
      { startMs: 0, endMs: 2500 },
      { startMs: 8250, endMs: 9000 },
    ]);
  });

  it("parses silencedetect segments", () => {
    const stderr = [
      "[silencedetect @ 000001] silence_start: 0",
      "[silencedetect @ 000001] silence_end: 1.5 | silence_duration: 1.5",
      "[silencedetect @ 000001] silence_start: 6.25",
      "[silencedetect @ 000001] silence_end: 10 | silence_duration: 3.75",
    ].join("\n");
    expect(parseSilenceDetect(stderr)).toEqual([
      { startMs: 0, endMs: 1500 },
      { startMs: 6250, endMs: 10000 },
    ]);
  });

  it("parses volumedetect mean and max", () => {
    const stderr = [
      "[Parsed_volumedetect_0 @ 000001] mean_volume: -23.4 dB",
      "[Parsed_volumedetect_0 @ 000001] max_volume: -0.0 dB",
    ].join("\n");
    expect(parseVolumeDetect(stderr)).toEqual({ meanDb: -23.4, maxDb: -0 });
  });

  it("parses per-frame luma samples from signalstats metadata", () => {
    const output = [
      "frame:0    pts:0       pts_time:0",
      "lavfi.signalstats.YMIN=16",
      "lavfi.signalstats.YAVG=40",
      "frame:1    pts:1       pts_time:0.04",
      "lavfi.signalstats.YAVG=235",
    ].join("\n");
    expect(parseSignalStats(output)).toEqual([
      { timeMs: 0, yavg: 40 },
      { timeMs: 40, yavg: 235 },
    ]);
  });

  it("detects isolated flash frames but not a hard cut", () => {
    expect(detectFlashFrames([200, 200, 200, 12, 200, 200, 200])).toEqual([3]);
    expect(detectFlashFrames([40, 40, 200, 200, 200])).toEqual([]);
    expect(detectFlashFrames([50, 50, 50, 50])).toEqual([]);
  });

  it("flags a black gap at a planned join and passes continuous joins", () => {
    const samples = [
      { timeMs: 0, yavg: 80 },
      { timeMs: 400, yavg: 80 },
      { timeMs: 800, yavg: 80 },
      { timeMs: 1000, yavg: 16 },
      { timeMs: 1200, yavg: 80 },
      { timeMs: 1600, yavg: 80 },
    ];
    const issues = analyzeJoinIntegrity(samples, [1000]);
    expect(issues.some((issue) => issue.kind === "black_gap")).toBe(true);
    expect(analyzeJoinIntegrity(samples, [600])).toEqual([]);
  });

  it("measures subtitle bottom margin from sampled gray frames", () => {
    const width = 64;
    const height = 36;
    const frameSize = width * height;
    const build = (topRow: number): GrayFrames => {
      const buffer = Buffer.alloc(frameSize, 20);
      for (let y = topRow; y <= topRow + 2; y += 1) {
        for (let x = 20; x <= 43; x += 1) {
          if ((x + y) % 2 === 0) buffer[y * width + x] = 255;
        }
      }
      return { width, height, frameSize, frames: [buffer, buffer] };
    };

    const edge = analyzeSubtitleMargin(build(height - 3), 1080);
    expect(edge.textFrames).toBe(2);
    expect(edge.minBottomMarginRatio).not.toBeNull();
    expect(edge.minBottomMarginRatio!).toBeLessThan(0.03);

    const safe = analyzeSubtitleMargin(build(height - 8), 1080);
    expect(safe.textFrames).toBe(2);
    expect(safe.minBottomMarginRatio!).toBeGreaterThan(0.03);
    expect(safe.minBottomMarginPx).toBeGreaterThan(100);
  });
});

