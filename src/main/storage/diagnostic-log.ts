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

const PRIVATE_KEY_BLOCK =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/gi;
const SENSITIVE_JSON_PAIR =
  /("(?:proxy-?authorization|authorization|set-?cookie|cookie|password|passwd|pwd|access[_-]?token|refresh[_-]?token|token|api[_-]?key|apikey|secret|client[_-]?secret)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,}\s]+)/gi;
const SENSITIVE_ASSIGNMENT =
  /\b((?:password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|secret|client[_-]?secret)\s*=\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s&,;，；。)）"']+)/gi;
const SENSITIVE_HEADER = /\b(?:(?:proxy-?)?authorization|(?:set-?)?cookie):[ \t]+[^\r\n]+/gi;
const SENSITIVE_META_KEY =
  /^(?:proxy-?authorization|authorization|set-?cookie|cookie|password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|secret|client[_-]?secret|stack|errorStack|httpProxyUrl|proxyUrl|aiBaseUrl|baseUrl|draftsRoot|ffmpegPath|ffprobePath|detectedDraftsRoot|jianyingExePath)$/i;

export function redactSensitiveText(input: string): string {
  return input
    .replace(PRIVATE_KEY_BLOCK, "[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/\b((?:sk|rk|pk)[-_][A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|AIza[A-Za-z0-9_-]{8,})\b/g, "[REDACTED]")
    // Keep JSON structurally valid: replace only values for sensitive quoted keys.
    .replace(SENSITIVE_JSON_PAIR, '$1"[REDACTED]"')
    .replace(SENSITIVE_ASSIGNMENT, "$1[REDACTED]")
    .replace(SENSITIVE_HEADER, "[REDACTED]");
}

function redactValue(val: unknown): unknown {
  if (typeof val === "string") return redactSensitiveText(val);
  if (Array.isArray(val)) return val.map(redactValue);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_META_KEY.test(k)) continue;
      out[k] = redactValue(v);
    }
    return out;
  }
  return val;
}

const SAFE_ENVIRONMENT_KEYS = [
  "appVersion", "ffmpegAvailable", "ffprobeAvailable", "whisperAvailable", "ocrAvailable",
  "jianyingRunning", "aiConfigured", "aiCapability", "aiVendorLabel", "aiModel", "aiVisionVerified",
  "activeProviderId", "activeProviderName", "totalConfiguredProviders", "totalEnabledModels",
  "localMagpieDetected", "hardwareEncoder", "hardwareEncoderLabel",
] as const;
const SAFE_SETTINGS_KEYS = [
  "defaultClipCount", "defaultMinDurationSec", "defaultMaxDurationSec", "enableTemplateByDefault",
  "enableOutroByDefault", "defaultAnalysisMode", "defaultThinkingDepth", "defaultVisionQuality",
  "defaultPacingStrategy", "maxConcurrentAiJobs", "maxConcurrentMediaJobs", "enableHardwareAccel",
  "exportAuditBundleByDefault", "fileNamingTemplate", "defaultStartPage", "mashupDefaultDepth",
  "mashupDefaultOrientation", "mashupNamingTemplate", "aiVendor", "aiModel", "aiModelCapability",
  "aiVisionVerified", "hasApiKey",
] as const;
const SAFE_LOG_META_KEYS = new Set([
  "channel", "diagnosticId", "code", "safeMessage", "retryable", "jobId", "stage", "phase",
  "exitCode", "clipNo", "episodes", "clipCount", "durationMs", "sessionId", "part",
]);

function pickKeys<T extends object>(source: T, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in source) out[key] = (source as Record<string, unknown>)[key];
  }
  return out;
}

function sanitizeLogEntryForBundle(entry: DiagnosticLogEntry): DiagnosticLogEntry {
  const safe: DiagnosticLogEntry = {
    ts: typeof entry.ts === "string" ? entry.ts : new Date(0).toISOString(),
    level: entry.level === "error" || entry.level === "warn" ? entry.level : "info",
    scope: redactSensitiveText(String(entry.scope ?? "app")),
    message: redactSensitiveText(String(entry.message ?? "")),
  };
  if (entry.meta && typeof entry.meta === "object") {
    const meta: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry.meta)) {
      if (!SAFE_LOG_META_KEYS.has(k) || SENSITIVE_META_KEY.test(k)) continue;
      meta[k] = redactValue(v);
    }
    if (Object.keys(meta).length > 0) safe.meta = meta;
  }
  return safe;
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
        const parsed = JSON.parse(line) as DiagnosticLogEntry;
        entries.push({
          ...parsed,
          message: redactSensitiveText(String(parsed.message ?? "")),
          ...(parsed.meta && typeof parsed.meta === "object"
            ? { meta: redactValue(parsed.meta) as Record<string, unknown> }
            : {}),
        });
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
  const recentLogs = readRecentDiagnosticLogs(250).map(sanitizeLogEntryForBundle);

  const sanitizedSettings = {
    ...pickKeys(options.settings, SAFE_SETTINGS_KEYS),
    apiKeyMasked: options.settings.hasApiKey ? "[CONFIGURED_REDACTED]" : "",
    vendorProfiles: (options.settings.vendorProfiles ?? []).map((vp) => ({
      vendor: vp.vendor,
      label: vp.label,
      model: vp.model,
      capability: vp.capability,
      visionVerified: vp.visionVerified,
      hasApiKey: vp.hasApiKey,
      apiKeyMasked: vp.hasApiKey ? "[CONFIGURED_REDACTED]" : "",
    })),
  };

  const payload = {
    exportedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    environment: pickKeys(options.env, SAFE_ENVIRONMENT_KEYS),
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
