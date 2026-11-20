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

function listLogFiles(): Array<{ name: string; filePath: string; bytes: number }> {
  const directory = logDirectory();
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".log"))
    .map((entry) => {
      const filePath = path.join(directory, entry.name);
      return { name: entry.name, filePath, bytes: fs.statSync(filePath).size };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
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
  const buffer = fs.readFileSync(filePath);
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
    logFiles: listLogFiles().map(({ name, bytes }) => ({ name, bytes })),
    included: ["应用与运行时版本", "数据库 schema 版本与记录数", "失败任务数量", "媒体工具与本地 ASR 可用性", "脱敏后的应用日志"],
    excluded: ["API Key 与 Provider 密钥", "原始视频、音频与成片", "项目文件绝对路径", "数据库文件本身"],
  };
}

export async function exportDiagnostics(targetDir: string): Promise<DiagnosticsExportResult> {
  if (!fs.existsSync(targetDir)) throw new Error(`诊断目录不存在: ${targetDir}`);
  if (!fs.statSync(targetDir).isDirectory()) throw new Error(`诊断路径不是目录: ${targetDir}`);

  const info = await getDiagnosticsInfo();
  const folderName = `MUXI-diagnostics-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-")}`;
  const folderPath = path.join(targetDir, folderName);
  fs.mkdirSync(folderPath, { recursive: false });

  const files: string[] = [];
  try {
    const logsPath = path.join(folderPath, "logs");
    fs.mkdirSync(logsPath, { recursive: true });
    for (const logFile of listLogFiles()) {
      const destination = path.join(logsPath, logFile.name);
      fs.writeFileSync(destination, readLogExcerpt(logFile.filePath), "utf8");
      files.push(path.relative(folderPath, destination).replace(/\\/g, "/"));
    }

    const reportPath = path.join(folderPath, "diagnostics.json");
    fs.writeFileSync(reportPath, JSON.stringify(info, null, 2), "utf8");
    files.unshift("diagnostics.json");

    const readmePath = path.join(folderPath, "README.txt");
    fs.writeFileSync(
      readmePath,
      [
        "MUXI 诊断包",
        "",
        "包含：应用与运行时版本、数据库计数、失败任务数量、媒体工具状态、脱敏日志。",
        "不包含：API Key、原始媒体、成片、项目绝对路径、数据库文件。",
        "日志中的本地路径与密钥模式已替换为占位符。",
      ].join("\r\n"),
      "utf8"
    );
    files.unshift("README.txt");

    return { folderPath, info, files };
  } catch (err) {
    try { fs.rmSync(folderPath, { recursive: true, force: true }); } catch { /* keep original error */ }
    throw err;
  }
}
