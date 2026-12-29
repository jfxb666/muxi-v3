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
): Promise<{ ok: boolean; stderr: string; timedOut: boolean; truncated: boolean }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stderr: "", timedOut: false, truncated: false });
      return;
    }
    let settled = false;
    let stderr = "";
    let truncated = false;
    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });

    const finish = (ok: boolean, timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ ok, stderr, timedOut, truncated });
    };

    const stop = (timedOut: boolean) => {
      // 先记录终止原因，避免 kill 引发的 error / close 事件覆盖超时。
      finish(false, timedOut);
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    };
    const onAbort = () => stop(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => stop(true), timeoutMs);

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 96_000) {
        truncated = true;
        stderr = stderr.slice(-64_000);
      }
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
  if (!Number.isFinite(actualDurationSec) || actualDurationSec <= 0) {
    status = elevateStatus(status, "warn");
    issues.push("无法读取成片时长，未完成时长核验，请人工复看");
  } else if (expectedDurationSec > 0 && Math.abs(durationDeltaSec) > 3.5) {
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
      if (scan.truncated) {
        status = elevateStatus(status, "warn");
        issues.push("黑屏扫描日志过长被截断，未完成全片核验，请人工复看");
      }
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
    } else {
      status = elevateStatus(status, "warn");
      const reason = scan.timedOut ? "超时" : options.signal?.aborted ? "已取消" : "失败";
      issues.push(`黑屏扫描${reason}，未完成全片核验，请人工复看`);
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

const UNVERIFIED_QC_ISSUE_RE = /未完成|超时|失败|已取消|截断|跳过|无法读取|未读到|未核验/;

export function exportQcStatus(qc?: ExportedFileQcDto): ExportedFileQcDto["status"] {
  // 历史回执可能把扫描跳过写进 issues，却仍保存了 pass。
  if (!qc || (qc.status === "pass" && qc.issues?.length)) return "warn";
  return qc.status;
}

/**
 * Only persist/reuse receipts for completed QC checks.
 * Failed clips are blocked; legacy pass+issues and incomplete/timed-out scans must re-run;
 * deterministic completed warnings (e.g. a real dark outro) stay reusable to avoid -2.mp4 duplicates.
 */
export function isReusableExportQc(qc?: ExportedFileQcDto): boolean {
  if (!qc) return false;
  const status = exportQcStatus(qc);
  if (status === "fail") return false;
  if (status === "pass") return true;
  if (qc.status === "pass" && qc.issues?.length) return false;
  return Boolean(qc.hasVideo) && qc.actualDurationSec > 0
    && qc.issues.every((issue) => !UNVERIFIED_QC_ISSUE_RE.test(issue));
}

export function summarizeExportQc(
  files: Array<{ qc?: ExportedFileQcDto }>,
): ExportQcSummary {
  let passed = 0;
  let warned = 0;
  let failed = 0;
  for (const f of files) {
    const status = exportQcStatus(f.qc);
    if (status === "pass") passed++;
    else if (status === "warn") warned++;
    else failed++;
  }
  return {
    total: files.length,
    passed,
    warned,
    failed,
  };
}
