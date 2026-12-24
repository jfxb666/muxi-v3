import { spawn } from "node:child_process";
import fs from "node:fs";
import type { ExportedFileQcDto } from "../../shared/duanju-ipc";
import { resolveFfmpegPath } from "../media/bundled-paths";
import { probeMedia } from "../media/ffmpeg";

export interface ExportQcSummary {
  total: number;
  passed: number;
  warned: number;
  failed: number;
}

function runQcScanStderr(
  args: string[],
  timeoutMs = 15_000,
  signal?: AbortSignal,
): Promise<{ ok: boolean; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stderr: "", timedOut: false });
      return;
    }
    let settled = false;
    let stderr = "";
    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });

    const finish = (ok: boolean, timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ ok, stderr, timedOut });
    };

    const onAbort = () => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(false, false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(false, true);
    }, timeoutMs);

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 96_000) stderr = stderr.slice(-64_000);
    });
    proc.on("error", () => finish(false, false));
    proc.on("close", (code) => finish(code === 0, false));
  });
}

function elevateStatus(
  current: ExportedFileQcDto["status"],
  next: ExportedFileQcDto["status"],
): ExportedFileQcDto["status"] {
  const rank = { pass: 0, warn: 1, fail: 2 };
  return rank[next] > rank[current] ? next : current;
}

/**
 * 成片自动质检门禁（Post-Render Export QC Oracle）：
 * - 快速校验文件完整性、音画流、时长偏差、黑屏闪黑与长静音；
 * - 单次流式 FFmpeg 扫描带 15 秒超时上限，绝不卡死主流程。
 */
export async function auditExportedMp4(options: {
  filePath: string;
  expectedDurationSec: number;
  signal?: AbortSignal;
}): Promise<ExportedFileQcDto> {
  const checkedAt = new Date().toISOString();
  const expectedDurationSec = Math.max(0, Number(options.expectedDurationSec.toFixed(2)));

  if (!fs.existsSync(options.filePath)) {
    return {
      status: "fail",
      actualDurationSec: 0,
      expectedDurationSec,
      durationDeltaSec: Number((-expectedDurationSec).toFixed(2)),
      fileSizeBytes: 0,
      hasVideo: false,
      hasAudio: false,
      blackFrameCount: 0,
      blackDurationSec: 0,
      longSilenceCount: 0,
      issues: ["成片文件缺失，未能落盘"],
      checkedAt,
    };
  }

  let fileSizeBytes = 0;
  try {
    fileSizeBytes = fs.statSync(options.filePath).size;
  } catch {
    fileSizeBytes = 0;
  }

  if (fileSizeBytes < 1024) {
    return {
      status: "fail",
      actualDurationSec: 0,
      expectedDurationSec,
      durationDeltaSec: Number((-expectedDurationSec).toFixed(2)),
      fileSizeBytes,
      hasVideo: false,
      hasAudio: false,
      blackFrameCount: 0,
      blackDurationSec: 0,
      longSilenceCount: 0,
      issues: [`成片文件体积异常过小 (${fileSizeBytes} B)`],
      checkedAt,
    };
  }

  let probe: Awaited<ReturnType<typeof probeMedia>>;
  try {
    probe = await probeMedia(options.filePath);
  } catch {
    return {
      status: "fail",
      actualDurationSec: 0,
      expectedDurationSec,
      durationDeltaSec: Number((-expectedDurationSec).toFixed(2)),
      fileSizeBytes,
      hasVideo: false,
      hasAudio: false,
      blackFrameCount: 0,
      blackDurationSec: 0,
      longSilenceCount: 0,
      issues: ["成片容器损坏或无法被 FFprobe 解析"],
      checkedAt,
    };
  }

  const hasVideo = probe.width > 0 && probe.height > 0;
  const hasAudio = probe.hasAudio;
  const actualDurationSec = Number(probe.durationSec.toFixed(2));
  const durationDeltaSec = Number((actualDurationSec - expectedDurationSec).toFixed(2));
  const issues: string[] = [];
  let status: ExportedFileQcDto["status"] = "pass";

  if (!hasVideo) {
    status = elevateStatus(status, "fail");
    issues.push("未检测到有效视频轨");
  }
  if (!hasAudio) {
    status = elevateStatus(status, "warn");
    issues.push("成片缺少音轨");
  }
  if (expectedDurationSec > 0 && Math.abs(durationDeltaSec) > 3.5) {
    status = elevateStatus(status, "warn");
    issues.push(
      `时长偏差 ${durationDeltaSec > 0 ? "+" : ""}${durationDeltaSec.toFixed(1)}s（预期 ${expectedDurationSec.toFixed(1)}s）`,
    );
  }

  let blackFrameCount = 0;
  let blackDurationSec = 0;
  let longSilenceCount = 0;

  if (hasVideo) {
    const args = ["-v", "info", "-i", options.filePath, "-vf", "blackdetect=d=0.45:pix_th=0.10"];
    if (hasAudio) {
      args.push("-af", "silencedetect=n=-45dB:d=2.8");
    } else {
      args.push("-an");
    }
    args.push("-f", "null", "-");

    const scan = await runQcScanStderr(args, 15_000, options.signal);
    if (scan.ok) {
      for (const m of scan.stderr.matchAll(/black_duration:(\d+(?:\.\d+)?)/g)) {
        const dur = Number(m[1]);
        if (Number.isFinite(dur) && dur > 0) {
          blackFrameCount++;
          blackDurationSec += dur;
        }
      }
      blackDurationSec = Number(blackDurationSec.toFixed(2));

      for (const m of scan.stderr.matchAll(/silence_duration:\s*(\d+(?:\.\d+)?)/g)) {
        const dur = Number(m[1]);
        if (Number.isFinite(dur) && dur >= 2.8) {
          longSilenceCount++;
        }
      }

      if (actualDurationSec > 0 && blackDurationSec >= actualDurationSec * 0.5) {
        status = elevateStatus(status, "fail");
        issues.push(`疑似大面积黑屏（累计 ${blackDurationSec.toFixed(1)}s）`);
      } else if (blackDurationSec >= 1.5 || blackFrameCount >= 2) {
        status = elevateStatus(status, "warn");
        issues.push(`检测到 ${blackFrameCount} 处黑屏片段（共 ${blackDurationSec.toFixed(1)}s）`);
      }

      if (longSilenceCount >= 1) {
        status = elevateStatus(status, "warn");
        issues.push(`检测到 ${longSilenceCount} 处长静音（≥2.8s）`);
      }
    } else if (!options.signal?.aborted) {
      issues.push(scan.timedOut ? "轻量画面扫描超时已跳过" : "轻量画面扫描已跳过");
    }
  }

  return {
    status,
    actualDurationSec,
    expectedDurationSec,
    durationDeltaSec,
    fileSizeBytes,
    hasVideo,
    hasAudio,
    blackFrameCount,
    blackDurationSec,
    longSilenceCount,
    issues,
    checkedAt,
  };
}

export function summarizeExportQc(
  files: Array<{ qc?: ExportedFileQcDto }>,
): ExportQcSummary {
  let passed = 0;
  let warned = 0;
  let failed = 0;
  for (const f of files) {
    if (!f.qc) continue;
    if (f.qc.status === "pass") passed++;
    else if (f.qc.status === "warn") warned++;
    else failed++;
  }
  return {
    total: files.length,
    passed,
    warned,
    failed,
  };
}
