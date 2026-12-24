import fs from "node:fs";
import path from "node:path";
import type {
  AppSettingsDto,
  EnvironmentStatusDto,
  ExportDiagnosticsResultDto,
} from "../../shared/duanju-ipc";
import { resolveDataDir } from "./app-store";

/**
 * 零外部依赖脱敏诊断日志模块：
 * - 自动轮转（单文件 ≤ 512 KB），始终写入 `<userData>/logs/muxi.log`（测试隔离自动生效）；
 * - 所有写入与导出经过正则脱敏，绝不泄露 `sk-*` / `Bearer` / `apiKey` 等凭证。
 */

export type LogLevel = "info" | "warn" | "error";

export interface DiagnosticLogEntry {
  ts: string;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

const MAX_LOG_BYTES = 512 * 1024;

export function redactSensitiveText(input: string): string {
  return input
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/\b((?:sk|rk|pk)[-_][A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{8,})\b/g, "[REDACTED]")
    .replace(/("(?:apiKey|api_key|authorization|token|secret)"\s*:\s*")[^"]+(")/gi, "$1[REDACTED]$2");
}

function redactValue(val: unknown): unknown {
  if (typeof val === "string") return redactSensitiveText(val);
  if (Array.isArray(val)) return val.map(redactValue);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (/apikey|api_key|token|secret|password|authorization/i.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v);
      }
    }
    return out;
  }
  return val;
}

function getLogFilePath(): string {
  const dir = path.join(resolveDataDir(), "logs");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "muxi.log");
}

export function logDiagnostic(
  level: LogLevel,
  scope: string,
  message: string,
  meta?: Record<string, unknown>,
): void {
  try {
    const filePath = getLogFilePath();
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > MAX_LOG_BYTES) {
      const backup = `${filePath}.prev`;
      try {
        if (fs.existsSync(backup)) fs.unlinkSync(backup);
        fs.renameSync(filePath, backup);
      } catch {
        // ignore rotation race
      }
    }
    const entry: DiagnosticLogEntry = {
      ts: new Date().toISOString(),
      level,
      scope,
      message: redactSensitiveText(message),
      ...(meta ? { meta: redactValue(meta) as Record<string, unknown> } : {}),
    };
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Never break business flow due to logging IO failure
  }
}

export function readRecentDiagnosticLogs(maxLines = 200): DiagnosticLogEntry[] {
  try {
    const filePath = getLogFilePath();
    if (!fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .slice(-maxLines);
    const entries: DiagnosticLogEntry[] = [];
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line) as DiagnosticLogEntry);
      } catch {
        // ignore malformed line
      }
    }
    return entries;
  } catch {
    return [];
  }
}

export function exportDiagnosticBundle(options: {
  targetDir?: string;
  env: EnvironmentStatusDto;
  settings: AppSettingsDto;
}): ExportDiagnosticsResultDto {
  const outDir = options.targetDir
    ? path.resolve(options.targetDir)
    : path.join(resolveDataDir(), "diagnostics");
  fs.mkdirSync(outDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const filePath = path.join(outDir, `muxi-diagnostics-${stamp}.json`);
  const recentLogs = readRecentDiagnosticLogs(250);

  const sanitizedSettings = {
    ...options.settings,
    apiKeyMasked: options.settings.hasApiKey ? "[CONFIGURED_REDACTED]" : "",
    vendorProfiles: (options.settings.vendorProfiles ?? []).map((vp) => ({
      ...vp,
      apiKeyMasked: vp.hasApiKey ? "[CONFIGURED_REDACTED]" : "",
    })),
  };

  const payload = {
    exportedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    environment: options.env,
    settings: sanitizedSettings,
    recentLogs,
  };

  const serialized = redactSensitiveText(JSON.stringify(payload, null, 2));
  fs.writeFileSync(filePath, serialized, "utf8");

  return {
    filePath,
    entryCount: recentLogs.length,
    message: `已导出脱敏诊断包（含 ${recentLogs.length} 条运行日志，已自动剔除全部密钥）`,
  };
}
