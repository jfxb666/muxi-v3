import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { app } from "electron";
import { getDatabase } from "../database/connection";
import { resolveFfmpegPath, resolveFfprobePath } from "../media/ffmpeg";
import { getWhisperStatus } from "../media/whisper";
import { sanitizeLogMessage } from "./logger";
import { APP_VERSION } from "../../shared/app-meta";
import { actionableFsError, fsFailureReason } from "./fs-error";

const MAX_LOG_BYTES = 1024 * 1024;
const TOOL_PROBE_TIMEOUT_MS = 12_000;
const execFileAsync = promisify(execFile);

export interface ToolDiagnostic {
  available: boolean;
  version: string | null;
}

export interface DiagnosticsInfo {
  generatedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  runtime: Record<string, string>;
  schemaVersion: number;
  tableCounts: Record<string, number>;
  failedJobs: number;
  tools: { ffmpeg: ToolDiagnostic; ffprobe: ToolDiagnostic; whisper: ToolDiagnostic };
  logFiles: Array<{ name: string; bytes: number }>;
  warnings: string[];
  included: string[];
  excluded: string[];
}

export interface DiagnosticsExportResult {
  folderPath: string;
  info: DiagnosticsInfo;
  files: string[];
}

export interface SystemHealth {
  appVersion: string;
  ffmpeg: ToolDiagnostic;
  ffprobe: ToolDiagnostic;
  whisper: ToolDiagnostic;
}

function logDirectory(): string {
  return path.join(app.getPath("userData"), "logs");
}

function scanLogFiles(): { files: Array<{ name: string; filePath: string; bytes: number }>; warnings: string[] } {
  const directory = logDirectory();
  if (!fs.existsSync(directory)) return { files: [], warnings: [] };

  let stat: fs.Stats;
  try {
    stat = fs.statSync(directory);
  } catch (err) {
    return { files: [], warnings: [`日志目录不可用：${fsFailureReason(err)}。诊断包将不包含日志。`] };
  }
  if (!stat.isDirectory()) {
    return { files: [], warnings: ["日志目录不可用：路径不是文件夹。诊断包将不包含日志。"] };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (err) {
    return { files: [], warnings: [`无法读取日志目录：${fsFailureReason(err)}。诊断包将不包含日志。`] };
  }

  const files: Array<{ name: string; filePath: string; bytes: number }> = [];
  const warnings: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
    try {
      const filePath = path.join(directory, entry.name);
      files.push({ name: entry.name, filePath, bytes: fs.statSync(filePath).size });
    } catch (err) {
      warnings.push(`日志 ${entry.name} 无法读取：${fsFailureReason(err)}。`);
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { files, warnings };
}

export function sanitizeDiagnosticText(input: string): string {
  const sanitized = sanitizeLogMessage(input)
    .replace(/\b[A-Za-z]:\\(?:[^\\\r\n:*?"<>|]+\\)*[^\\\r\n:*?"<>|]*/g, "[local-path]")
    .replace(/\\\\[^\\\r\n\s]+\\(?:[^\\\r\n\s]+\\)*[^\\\r\n\s]*/g, "[local-path]")
    .replace(/\b(?:file:\/\/\/)?(?:[A-Za-z]:\/)(?:[^\s"'<>]+)/g, "[local-path]")
    .replace(/\/(?:Users|home|root)\/[^\s"'<>]+/g, "[local-path]");
  return sanitized.length > MAX_LOG_BYTES ? sanitized.slice(-MAX_LOG_BYTES) : sanitized;
}

function readLogExcerpt(filePath: string): string {
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch (err) {
    throw actionableFsError(err, `无法读取日志 ${path.basename(filePath)}`);
  }
  const excerpt = buffer.subarray(Math.max(0, buffer.length - MAX_LOG_BYTES)).toString("utf8");
  return sanitizeDiagnosticText(excerpt);
}

async function toolDiagnostic(command: string): Promise<ToolDiagnostic> {
  try {
    const result = await execFileAsync(command, ["-version"], {
      windowsHide: true,
      timeout: TOOL_PROBE_TIMEOUT_MS,
      encoding: "utf8",
      maxBuffer: 256 * 1024,
    });
    const output = sanitizeDiagnosticText(`${result.stdout || ""}\n${result.stderr || ""}`).trim();
    const firstLine = output.split(/\r?\n/).find((line) => line.trim().length > 0) || "";
    return { available: true, version: firstLine.slice(0, 160) || null };
  } catch {
    return { available: false, version: null };
  }
}

function tableCount(table: string): number {
  const db = getDatabase();
  return (db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as { c: number }).c;
}

export async function getSystemHealth(): Promise<SystemHealth> {
  const whisper = getWhisperStatus();
  return {
    appVersion: APP_VERSION,
    ffmpeg: await toolDiagnostic(resolveFfmpegPath()),
    ffprobe: await toolDiagnostic(resolveFfprobePath()),
    whisper: {
      available: whisper.ready,
      version: whisper.ready ? whisper.modelName : whisper.error ?? "未找到",
    },
  };
}

export async function getDiagnosticsInfo(): Promise<DiagnosticsInfo> {
  const db = getDatabase();
  const schema = db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  const failedJobs = db.prepare(
    "SELECT count(*) AS c FROM render_jobs WHERE status IN ('failed', 'cancelled', 'qa_failed')"
  ).get() as { c: number };
  const health = await getSystemHealth();
  const logs = scanLogFiles();

  return {
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    platform: process.platform,
    arch: process.arch,
    runtime: {
      electron: process.versions.electron || "unknown",
      node: process.versions.node || "unknown",
      chrome: process.versions.chrome || "unknown",
    },
    schemaVersion: schema.version,
    tableCounts: {
      projects: tableCount("projects"),
      assets: tableCount("assets"),
      candidates: tableCount("candidates"),
      evidence: tableCount("evidence"),
      batches: tableCount("batches"),
      variants: tableCount("variants"),
      renderJobs: tableCount("render_jobs"),
      taskEvents: tableCount("task_events"),
    },
    failedJobs: failedJobs.c,
    tools: {
      ffmpeg: health.ffmpeg,
      ffprobe: health.ffprobe,
      whisper: health.whisper,
    },
    logFiles: logs.files.map(({ name, bytes }) => ({ name, bytes })),
    warnings: logs.warnings,
    included: ["应用与运行时版本", "数据库 schema 版本与记录数", "失败任务数量", "媒体工具与本地 ASR 可用性", "脱敏后的应用日志"],
    excluded: ["API Key 与 Provider 密钥", "原始视频、音频与成片", "项目文件绝对路径", "数据库文件本身"],
  };
}

export async function exportDiagnostics(targetDir: string): Promise<DiagnosticsExportResult> {
  const outputDir = targetDir.trim();
  if (!outputDir) throw new Error("请选择诊断包输出目录。");
  if (!fs.existsSync(outputDir)) throw new Error("诊断输出目录不存在，请重新选择文件夹。");
  let outputStat: fs.Stats;
  try {
    outputStat = fs.statSync(outputDir);
  } catch (err) {
    throw actionableFsError(err, "无法检查诊断输出目录");
  }
  if (!outputStat.isDirectory()) throw new Error("诊断输出路径不是文件夹，请重新选择。");

  const logs = scanLogFiles();
  const info = await getDiagnosticsInfo();
  info.warnings = [...new Set([...info.warnings, ...logs.warnings])];
  const folderName = `MUXI-diagnostics-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-")}`;
  const folderPath = path.join(outputDir, folderName);

  const files: string[] = [];
  let folderCreated = false;
  try {
    try {
      fs.mkdirSync(folderPath, { recursive: false });
      folderCreated = true;
    } catch (err) {
      throw actionableFsError(err, "无法创建诊断包目录");
    }

    const logsPath = path.join(folderPath, "logs");
    try {
      fs.mkdirSync(logsPath, { recursive: true });
    } catch (err) {
      throw actionableFsError(err, "无法创建诊断日志目录");
    }
    for (const logFile of logs.files) {
      const destination = path.join(logsPath, logFile.name);
      try {
        fs.writeFileSync(destination, readLogExcerpt(logFile.filePath), "utf8");
        files.push(path.relative(folderPath, destination).replace(/\\/g, "/"));
      } catch {
        info.warnings.push(`日志 ${logFile.name} 无法读取或写入，已跳过。`);
      }
    }

    const reportPath = path.join(folderPath, "diagnostics.json");
    try {
      fs.writeFileSync(reportPath, JSON.stringify(info, null, 2), "utf8");
    } catch (err) {
      throw actionableFsError(err, "写入诊断报告失败");
    }
    files.unshift("diagnostics.json");

    const readmePath = path.join(folderPath, "README.txt");
    try {
      fs.writeFileSync(
        readmePath,
        [
          "MUXI 诊断包",
          "",
          "包含：应用与运行时版本、数据库计数、失败任务数量、媒体工具状态、脱敏日志。",
          "不包含：API Key、原始媒体、成片、项目绝对路径、数据库文件。",
          "日志中的本地路径与密钥模式已替换为占位符。",
          "若 diagnostics.json 的 warnings 非空，表示部分日志或目录不可读，诊断包可能不完整。",
        ].join("\r\n"),
        "utf8"
      );
    } catch (err) {
      throw actionableFsError(err, "写入诊断说明失败");
    }
    files.unshift("README.txt");

    return { folderPath, info, files };
  } catch (err) {
    if (folderCreated) {
      try { fs.rmSync(folderPath, { recursive: true, force: true }); } catch { /* keep original error */ }
    }
    throw err;
  }
}
