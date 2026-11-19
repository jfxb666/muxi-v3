import { ffprobeMedia, type ProbeResult } from "./ffmpeg";
import fs from "node:fs";

export interface QaCheck {
  checkId: string;
  category: string;
  severity: "blocker" | "warning" | "info";
  status: "passed" | "warning" | "failed" | "needs_review";
  observedValue: string;
  expectedRange: string;
  message: string;
  recommendedAction: string;
}

export interface QaResult {
  overallStatus: "passed" | "warning" | "failed" | "needs_review";
  checks: QaCheck[];
  probe: ProbeResult | null;
}

export interface QaInput {
  outputPath: string;
  expectedDurationMs: number;
  expectedMinWidth?: number;
  expectedMinHeight?: number;
  requiresAudio?: boolean;
}

export async function runQaChecks(input: QaInput): Promise<QaResult> {
  const checks: QaCheck[] = [];
  let probe: ProbeResult | null = null;

  const exists = fs.existsSync(input.outputPath);
  checks.push({
    checkId: "file_exists",
    category: "file",
    severity: "blocker",
    status: exists ? "passed" : "failed",
    observedValue: exists ? "存在" : "不存在",
    expectedRange: "文件存在",
    message: exists ? "输出文件存在" : `输出文件不存在: ${input.outputPath}`,
    recommendedAction: exists ? "" : "重新渲染或检查输出路径",
  });

  if (!exists) {
    return { overallStatus: "failed", checks, probe: null };
  }

  const stat = fs.statSync(input.outputPath);
  checks.push({
    checkId: "file_size",
    category: "file",
    severity: "blocker",
    status: stat.size > 0 ? "passed" : "failed",
    observedValue: `${stat.size} bytes`,
    expectedRange: "> 0",
    message: stat.size > 0 ? `文件大小 ${stat.size} bytes` : "文件大小为 0，可能渲染不完整",
    recommendedAction: stat.size > 0 ? "" : "重新渲染",
  });

  try {
    probe = await ffprobeMedia(input.outputPath);
    checks.push({
      checkId: "decodable",
      category: "media",
      severity: "blocker",
      status: "passed",
      observedValue: "可探测",
      expectedRange: "可解码",
      message: "FFprobe 成功解析输出文件",
      recommendedAction: "",
    });

    if (probe.durationMs !== null) {
      const toleranceMs = Math.max(500, input.expectedDurationMs * 0.05);
      const durationOk = Math.abs(probe.durationMs - input.expectedDurationMs) <= toleranceMs;
      checks.push({
        checkId: "duration_match",
        category: "media",
        severity: "blocker",
        status: durationOk ? "passed" : "failed",
        observedValue: `${probe.durationMs} ms`,
        expectedRange: `${input.expectedDurationMs}±${toleranceMs} ms`,
        message: durationOk
          ? `输出时长 ${probe.durationMs} ms 与预期 ${input.expectedDurationMs} ms 一致`
          : `输出时长 ${probe.durationMs} ms 偏离预期 ${input.expectedDurationMs} ms`,
        recommendedAction: durationOk ? "" : "检查裁剪参数或重新渲染",
      });
    }

    if (input.expectedMinWidth && probe.width) {
      const widthOk = probe.width >= input.expectedMinWidth;
      checks.push({
        checkId: "resolution_min",
        category: "media",
        severity: "warning",
        status: widthOk ? "passed" : "warning",
        observedValue: `${probe.width}×${probe.height}`,
        expectedRange: `≥ ${input.expectedMinWidth}px 宽`,
        message: widthOk ? `分辨率 ${probe.width}×${probe.height}` : `分辨率低于预期: ${probe.width}×${probe.height}`,
        recommendedAction: widthOk ? "" : "检查源素材分辨率或渲染设置",
      });
    }

    if (input.requiresAudio) {
      checks.push({
        checkId: "audio_present",
        category: "media",
        severity: "blocker",
        status: probe.hasAudio ? "passed" : "failed",
        observedValue: probe.hasAudio ? "有音轨" : "无音轨",
        expectedRange: "有音轨",
        message: probe.hasAudio ? "音轨存在" : "策略要求保留原声但输出无音轨",
        recommendedAction: probe.hasAudio ? "" : "检查源素材是否含音轨或调整渲染参数",
      });
    }
  } catch (err) {
    checks.push({
      checkId: "decodable",
      category: "media",
      severity: "blocker",
      status: "failed",
      observedValue: "无法解析",
      expectedRange: "可解码",
      message: `FFprobe 无法解析输出文件: ${err instanceof Error ? err.message : String(err)}`,
      recommendedAction: "文件可能损坏，请重新渲染",
    });
  }

  const hasBlocker = checks.some((c) => c.severity === "blocker" && c.status === "failed");
  const hasWarning = checks.some((c) => c.status === "warning" || c.status === "needs_review");
  const overall: QaResult["overallStatus"] = hasBlocker ? "failed" : hasWarning ? "warning" : "passed";

  return { overallStatus: overall, checks, probe };
}

