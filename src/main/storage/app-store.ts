import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  mergeExportGateViolations,
  normalizeSharedOpeningTexts,
} from "../../shared/series-validation";
import {
  AI_VENDOR_PRESETS,
  ipcRequestSchemas,
  type AiVendorId,
  type AiVendorProfileDto,
  type AnalysisMode,
  type AppSettingsDto,
  type AppStartPage,
  type AppWorkflowKind,
  type AssetBankEntryDto,
  type BackgroundJobDto,
  type ClearCacheResultDto,
  type CutPlanSessionDto,
  type HookPerformanceGeneDto,
  type MashupDepthMode,
  type MashupOrientationMode,
  type MashupPlanSessionDto,
  type PacingStrategy,
  type PublishedFingerprintRecordDto,
  type RecentSessionSummaryDto,
  type SaveSettingsInputDto,
  type StorageHealthDto,
  type ThinkingDepth,
  type VisionQualityMode,
} from "../../shared/duanju-ipc";
import { classifyAiModel } from "../duanju/ai-models";
import { restoreJobState, type JobInput } from "../duanju/job-manager";
import { detectDefaultOutrosDir, detectJianyingDraftsRoot } from "../media/bundled-paths";

let dbInstance: DatabaseSync | null = null;
let customUserDataDir: string | null = null;

export function resolveDataDir(): string {
  if (customUserDataDir) return customUserDataDir;
  if (process.env.MUXI_USER_DATA_DIR) {
    return path.resolve(process.env.MUXI_USER_DATA_DIR);
  }
  try {
    // Dynamically access electron.app when running inside Electron main process
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as { app?: { isReady?: () => boolean; getPath: (name: string) => string } };
    if (electron?.app && typeof electron.app.getPath === "function") {
      return electron.app.getPath("userData");
    }
  } catch {
    // Running inside Vitest / pure Node
  }
  return path.join(os.tmpdir(), "muxi-simple-dev-data");
}

export function setStoreDataDirForTests(dirPath: string | null): void {
  closeAppStore();
  customUserDataDir = dirPath ? path.resolve(dirPath) : null;
}

export function getAppStoreDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const baseDir = resolveDataDir();
  const dbDir = path.join(baseDir, "data");
  fs.mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, "muxi-v4.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS kv_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plan_sessions (
      session_id TEXT PRIMARY KEY,
      workflow_kind TEXT NOT NULL DEFAULT 'series',
      drama_title TEXT NOT NULL,
      episodes_dir TEXT NOT NULL,
      clip_count INTEGER NOT NULL,
      planner_used TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_history (
      job_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      drama_title TEXT NOT NULL,
      episodes_dir TEXT NOT NULL,
      session_id TEXT,
      payload_json TEXT NOT NULL,
      recovery_json TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS published_fingerprints (
      id TEXT PRIMARY KEY,
      drama_key TEXT NOT NULL,
      workflow_kind TEXT NOT NULL,
      hook_sig TEXT NOT NULL,
      end_sig TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hook_performance_genes (
      id TEXT PRIMARY KEY,
      drama_title TEXT NOT NULL,
      clip_title TEXT NOT NULL,
      hook_text TEXT NOT NULL,
      hook_category TEXT NOT NULL,
      three_sec_retention_pct REAL NOT NULL,
      completion_rate_pct REAL NOT NULL,
      ctr_pct REAL NOT NULL,
      views_or_spend REAL NOT NULL,
      score REAL NOT NULL,
      imported_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_call_telemetry (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      workflow_kind TEXT NOT NULL DEFAULT 'system',
      task_kind TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      model TEXT NOT NULL,
      ok INTEGER NOT NULL,
      finish_reason TEXT,
      error_category TEXT NOT NULL,
      error_message TEXT,
      json_repaired INTEGER NOT NULL DEFAULT 0,
      retried_compact INTEGER NOT NULL DEFAULT 0,
      fallback_used INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
  // Safe additive migration for pre-v0.6 SQLite databases missing workflow_kind
  try {
    const cols = db.prepare("PRAGMA table_info(plan_sessions)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "workflow_kind")) {
      db.exec("ALTER TABLE plan_sessions ADD COLUMN workflow_kind TEXT NOT NULL DEFAULT 'series'");
    }
  } catch {
    // ignore if already migrated
  }
  const jobColumns = db.prepare("PRAGMA table_info(job_history)").all();
  if (!jobColumns.some((column) => column.name === "recovery_json")) {
    db.exec("ALTER TABLE job_history ADD COLUMN recovery_json TEXT");
  }
  dbInstance = db;
  return db;
}

export function closeAppStore(): void {
  if (dbInstance) {
    try { dbInstance.close(); } catch { /* ignore */ }
    dbInstance = null;
  }
}

function getKv(key: string): string | null {
  const db = getAppStoreDb();
  const row = db.prepare("SELECT value FROM kv_settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

function setKv(key: string, value: string): void {
  const db = getAppStoreDb();
  db.prepare(
    "INSERT INTO kv_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

function deleteKv(key: string): void {
  const db = getAppStoreDb();
  db.prepare("DELETE FROM kv_settings WHERE key = ?").run(key);
}

function encryptSecret(plain: string): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as {
      safeStorage?: { isEncryptionAvailable: () => boolean; encryptString: (s: string) => Buffer };
    };
    if (electron?.safeStorage?.isEncryptionAvailable()) {
      return `dpapi:${electron.safeStorage.encryptString(plain).toString("base64")}`;
    }
  } catch {
    // Fallback in non-Electron test runner
  }
  return `b64:${Buffer.from(plain, "utf8").toString("base64")}`;
}

function decryptSecret(stored: string | null): string {
  if (!stored) return "";
  try {
    if (stored.startsWith("dpapi:")) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require("electron") as {
        safeStorage?: { decryptString: (b: Buffer) => string };
      };
      if (electron?.safeStorage) {
        return electron.safeStorage.decryptString(Buffer.from(stored.slice(6), "base64"));
      }
    }
    if (stored.startsWith("b64:")) {
      return Buffer.from(stored.slice(4), "base64").toString("utf8");
    }
  } catch {
    return "";
  }
  return "";
}

function maskApiKey(rawKey: string): string {
  if (rawKey.length > 8) return `${rawKey.slice(0, 4)}••••${rawKey.slice(-4)}`;
  return rawKey.length > 0 ? "••••••••" : "";
}

export function getStoreKv(key: string): string | null {
  return getKv(key);
}

export function setStoreKv(key: string, value: string): void {
  setKv(key, value);
}

export function deleteStoreKv(key: string): void {
  deleteKv(key);
}

export function listAllStoreKvEntries(): Array<{ key: string; value: string }> {
  const db = getAppStoreDb();
  return db.prepare("SELECT key, value FROM kv_settings ORDER BY key ASC").all() as Array<{
    key: string;
    value: string;
  }>;
}

export function encryptStoreSecret(plain: string): string {
  return encryptSecret(plain);
}

export function decryptStoreSecret(stored: string | null): string {
  return decryptSecret(stored);
}

export function maskStoreSecret(rawKey: string): string {
  return maskApiKey(rawKey);
}

function getActiveVendorId(): AiVendorId {
  const raw = (getKv("ai_vendor") ?? "deepseek") as AiVendorId;
  return AI_VENDOR_PRESETS.some((p) => p.id === raw) ? raw : "deepseek";
}

function readVendorRawKey(vendor: AiVendorId, activeVendor: AiVendorId): string {
  const perVendor = getKv(`ai_vendor_key:${vendor}`);
  if (perVendor !== null) return decryptSecret(perVendor);
  // Seamless migration from single-key legacy storage
  if (vendor === activeVendor) {
    return decryptSecret(getKv("ai_api_key"));
  }
  return "";
}

function readVendorProfile(vendor: AiVendorId, activeVendor: AiVendorId): AiVendorProfileDto {
  const preset = AI_VENDOR_PRESETS.find((p) => p.id === vendor) ?? AI_VENDOR_PRESETS[0];
  const rawKey = readVendorRawKey(vendor, activeVendor);

  const savedBase = getKv(`ai_vendor_base_url:${vendor}`);
  const legacyBase = vendor === activeVendor ? getKv("ai_base_url") : null;
  const baseUrl = (savedBase ?? legacyBase) || preset.baseUrl;

  const savedModel = getKv(`ai_vendor_model:${vendor}`);
  const legacyModel = vendor === activeVendor ? getKv("ai_model") : null;
  const model = (savedModel ?? legacyModel) || preset.defaultModel;

  const savedVis = getKv(`ai_vendor_vision_verified:${vendor}`);
  const legacyVis = vendor === activeVendor ? getKv("ai_vision_verified") : null;
  const visRaw = savedVis ?? legacyVis;
  const visionVerified = visRaw === "1" ? true : visRaw === "0" ? false : null;

  const modelInfo = classifyAiModel(model);
  return {
    vendor: preset.id,
    label: preset.label,
    baseUrl,
    model,
    capability: modelInfo.capability,
    visionVerified,
    hasApiKey: rawKey.length > 0,
    apiKeyMasked: maskApiKey(rawKey),
  };
}

export function getRawApiKey(vendor?: AiVendorId): string {
  const activeVendor = getActiveVendorId();
  const target = vendor ?? activeVendor;
  return readVendorRawKey(target, activeVendor);
}

export function getAppSettings(): AppSettingsDto {
  const activeVendor = getActiveVendorId();
  const vendorProfiles = AI_VENDOR_PRESETS.map((p) => readVendorProfile(p.id, activeVendor));
  const activeProfile =
    vendorProfiles.find((p) => p.vendor === activeVendor) ?? vendorProfiles[0];

  const analysisModeRaw = getKv("default_analysis_mode");
  const defaultAnalysisMode: AnalysisMode =
    analysisModeRaw === "vision_direct" ||
    analysisModeRaw === "text_ai" ||
    analysisModeRaw === "local_offline" ||
    analysisModeRaw === "auto"
      ? analysisModeRaw
      : "auto";

  const thinkingDepthRaw = getKv("default_thinking_depth");
  const defaultThinkingDepth: ThinkingDepth =
    thinkingDepthRaw === "fast" ? "fast" : "deep";

  const visionQualityRaw = getKv("default_vision_quality");
  const defaultVisionQuality: VisionQualityMode =
    visionQualityRaw === "fast" ? "fast" : "director";

  const pacingRaw = getKv("default_pacing_strategy");
  const defaultPacingStrategy: PacingStrategy =
    pacingRaw === "front_60_40" || pacingRaw === "front_70_30" ? pacingRaw : "balanced";

  const maxAiRaw = Number(getKv("max_concurrent_ai_jobs") || 3);
  const maxConcurrentAiJobs = Math.max(1, Math.min(4, Number.isFinite(maxAiRaw) ? Math.round(maxAiRaw) : 3));
  const maxMediaRaw = Number(getKv("max_concurrent_media_jobs") || 2);
  const maxConcurrentMediaJobs = Math.max(1, Math.min(4, Number.isFinite(maxMediaRaw) ? Math.round(maxMediaRaw) : 2));
  const exportAuditRaw = getKv("export_audit_bundle_default");
  const exportAuditBundleByDefault = exportAuditRaw === null ? true : exportAuditRaw === "1";
  const hwAccelRaw = getKv("enable_hardware_accel");
  const enableHardwareAccel = hwAccelRaw === null ? true : hwAccelRaw === "1";
  const fileNamingTemplate = getKv("file_naming_template") || "{MMDD}-{drama}-{no}-{title}";
  const startPageRaw = getKv("default_start_page");
  const defaultStartPage: AppStartPage = startPageRaw === "last" ? "last" : "home";
  const mashupDepthRaw = getKv("mashup_default_depth");
  const mashupDefaultDepth: MashupDepthMode =
    mashupDepthRaw === "hook_swap" || mashupDepthRaw === "long_mine" ? mashupDepthRaw : "deep_remix";
  const mashupOrientRaw = getKv("mashup_default_orientation");
  const mashupDefaultOrientation: MashupOrientationMode =
    mashupOrientRaw === "force_portrait" || mashupOrientRaw === "force_landscape"
      ? mashupOrientRaw
      : "auto_group";
  const mashupNamingTemplate = getKv("mashup_naming_template") || "{drama}-{MMDD}-原创-达-{no}";

  return {
    draftsRoot: getKv("drafts_root") || detectJianyingDraftsRoot(),
    defaultOutrosDir: getKv("default_outros_dir") ?? detectDefaultOutrosDir(),
    portraitOutrosDir: getKv("portrait_outros_dir") ?? "",
    landscapeOutrosDir: getKv("landscape_outros_dir") ?? "",
    defaultClipCount: Number(getKv("default_clip_count") || 15),
    defaultMinDurationSec: Number(getKv("default_min_dur_sec") || 180),
    defaultMaxDurationSec: Number(getKv("default_max_dur_sec") || 300),
    enableTemplateByDefault: getKv("enable_template_default") === "1",
    enableOutroByDefault: getKv("enable_outro_default") === "1",
    defaultAnalysisMode,
    defaultThinkingDepth,
    defaultVisionQuality,
    defaultPacingStrategy,
    maxConcurrentAiJobs,
    maxConcurrentMediaJobs,
    enableHardwareAccel,
    exportAuditBundleByDefault,
    fileNamingTemplate,
    defaultStartPage,
    mashupDefaultDepth,
    mashupDefaultOrientation,
    mashupNamingTemplate,
    httpProxyUrl: getKv("http_proxy_url") ?? "",
    aiVendor: activeProfile.vendor,
    aiBaseUrl: activeProfile.baseUrl,
    aiModel: activeProfile.model,
    aiModelCapability: activeProfile.capability,
    aiVisionVerified: activeProfile.visionVerified,
    hasApiKey: activeProfile.hasApiKey,
    apiKeyMasked: activeProfile.apiKeyMasked,
    vendorProfiles,
  };
}

/**
 * I7: 成片命名模板防批量静默覆盖 —— 非空模板若缺少 {no}/{no2} 序号占位符，自动在末尾追加 `-{no}`；
 * 空模板回退默认值（默认值本身已带 `{no}`）。与 renderer 的兜底规则保持一致。
 */
function normalizeNamingTemplate(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/\{no\}|\{no2\}/.test(trimmed)) return trimmed;
  return `${trimmed}-{no}`;
}

export function saveAppSettings(input: SaveSettingsInputDto): AppSettingsDto {
  const prevActiveVendor = getActiveVendorId();
  // Before switching vendors, migrate any legacy single key into the previous active vendor slot so it is never lost!
  const legacyKey = getKv("ai_api_key");
  if (legacyKey && getKv(`ai_vendor_key:${prevActiveVendor}`) === null) {
    setKv(`ai_vendor_key:${prevActiveVendor}`, legacyKey);
    const legacyBase = getKv("ai_base_url");
    if (legacyBase && getKv(`ai_vendor_base_url:${prevActiveVendor}`) === null) {
      setKv(`ai_vendor_base_url:${prevActiveVendor}`, legacyBase);
    }
    const legacyModel = getKv("ai_model");
    if (legacyModel && getKv(`ai_vendor_model:${prevActiveVendor}`) === null) {
      setKv(`ai_vendor_model:${prevActiveVendor}`, legacyModel);
    }
    const legacyVis = getKv("ai_vision_verified");
    if (legacyVis !== null && getKv(`ai_vendor_vision_verified:${prevActiveVendor}`) === null) {
      setKv(`ai_vendor_vision_verified:${prevActiveVendor}`, legacyVis);
    }
    deleteKv("ai_api_key");
  }

  if (input.draftsRoot !== undefined) setKv("drafts_root", input.draftsRoot.trim());
  if (input.defaultOutrosDir !== undefined) setKv("default_outros_dir", input.defaultOutrosDir.trim());
  if (input.portraitOutrosDir !== undefined) setKv("portrait_outros_dir", input.portraitOutrosDir.trim());
  if (input.landscapeOutrosDir !== undefined) setKv("landscape_outros_dir", input.landscapeOutrosDir.trim());
  if (input.defaultClipCount !== undefined) setKv("default_clip_count", String(input.defaultClipCount));
  if (input.defaultMinDurationSec !== undefined) setKv("default_min_dur_sec", String(input.defaultMinDurationSec));
  if (input.defaultMaxDurationSec !== undefined) setKv("default_max_dur_sec", String(input.defaultMaxDurationSec));
  if (input.enableTemplateByDefault !== undefined) {
    setKv("enable_template_default", input.enableTemplateByDefault ? "1" : "0");
  }
  if (input.enableOutroByDefault !== undefined) {
    setKv("enable_outro_default", input.enableOutroByDefault ? "1" : "0");
  }
  if (input.defaultAnalysisMode !== undefined) {
    setKv("default_analysis_mode", input.defaultAnalysisMode);
  }
  if (input.defaultThinkingDepth !== undefined) {
    setKv("default_thinking_depth", input.defaultThinkingDepth);
  }
  if (input.defaultVisionQuality !== undefined) {
    setKv("default_vision_quality", input.defaultVisionQuality);
  }
  if (input.defaultPacingStrategy !== undefined) {
    setKv("default_pacing_strategy", input.defaultPacingStrategy);
  }
  if (input.maxConcurrentAiJobs !== undefined) {
    setKv("max_concurrent_ai_jobs", String(Math.max(1, Math.min(4, Math.round(input.maxConcurrentAiJobs)))));
  }
  if (input.maxConcurrentMediaJobs !== undefined) {
    setKv("max_concurrent_media_jobs", String(Math.max(1, Math.min(4, Math.round(input.maxConcurrentMediaJobs)))));
  }
  if (input.enableHardwareAccel !== undefined) {
    setKv("enable_hardware_accel", input.enableHardwareAccel ? "1" : "0");
  }
  if (input.exportAuditBundleByDefault !== undefined) {
    setKv("export_audit_bundle_default", input.exportAuditBundleByDefault ? "1" : "0");
  }
  if (input.fileNamingTemplate !== undefined) {
    setKv("file_naming_template", normalizeNamingTemplate(input.fileNamingTemplate, "{MMDD}-{drama}-{no}-{title}"));
  }
  if (input.defaultStartPage !== undefined) {
    setKv("default_start_page", input.defaultStartPage);
  }
  if (input.mashupDefaultDepth !== undefined) {
    setKv("mashup_default_depth", input.mashupDefaultDepth);
  }
  if (input.mashupDefaultOrientation !== undefined) {
    setKv("mashup_default_orientation", input.mashupDefaultOrientation);
  }
  if (input.mashupNamingTemplate !== undefined) {
    setKv(
      "mashup_naming_template",
      normalizeNamingTemplate(input.mashupNamingTemplate, "{drama}-{MMDD}-原创-达-{no}"),
    );
  }
  if (input.httpProxyUrl !== undefined) {
    setKv("http_proxy_url", input.httpProxyUrl.trim());
  }

  const targetVendor: AiVendorId = input.aiVendor ?? prevActiveVendor;
  if (input.aiVendor !== undefined) {
    setKv("ai_vendor", targetVendor);
  }

  let modelChanged = false;
  if (input.aiBaseUrl !== undefined) {
    const trimmed = input.aiBaseUrl.trim();
    const prevBase = getKv(`ai_vendor_base_url:${targetVendor}`);
    if (trimmed !== (prevBase ?? "")) modelChanged = true;
    setKv(`ai_vendor_base_url:${targetVendor}`, trimmed);
    setKv("ai_base_url", trimmed);
  }
  if (input.aiModel !== undefined) {
    const trimmed = input.aiModel.trim();
    const prevModel = getKv(`ai_vendor_model:${targetVendor}`);
    if (trimmed !== (prevModel ?? "")) modelChanged = true;
    setKv(`ai_vendor_model:${targetVendor}`, trimmed);
    setKv("ai_model", trimmed);
  }

  if (input.aiVisionVerified !== undefined) {
    if (input.aiVisionVerified === null) {
      deleteKv(`ai_vendor_vision_verified:${targetVendor}`);
      deleteKv("ai_vision_verified");
    } else {
      const flag = input.aiVisionVerified ? "1" : "0";
      setKv(`ai_vendor_vision_verified:${targetVendor}`, flag);
      setKv("ai_vision_verified", flag);
    }
  } else if (modelChanged) {
    deleteKv(`ai_vendor_vision_verified:${targetVendor}`);
    deleteKv("ai_vision_verified");
  }

  if (input.apiKey === "__CLEAR__") {
    deleteKv(`ai_vendor_key:${targetVendor}`);
    deleteKv(`ai_vendor_vision_verified:${targetVendor}`);
    deleteKv("ai_vision_verified");
  } else if (input.apiKey && input.apiKey.trim().length > 0) {
    setKv(`ai_vendor_key:${targetVendor}`, encryptSecret(input.apiKey.trim()));
  }

  return getAppSettings();
}

export function savePlanSession(session: CutPlanSessionDto): void {
  const db = getAppStoreDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO plan_sessions (session_id, workflow_kind, drama_title, episodes_dir, clip_count, planner_used, payload_json, updated_at)
     VALUES (?, 'series', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       workflow_kind = 'series',
       drama_title = excluded.drama_title,
       episodes_dir = excluded.episodes_dir,
       clip_count = excluded.clip_count,
       planner_used = excluded.planner_used,
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
  ).run(
    session.sessionId,
    session.dramaTitle,
    session.episodesDir,
    session.rows.length,
    session.plannerUsed,
    JSON.stringify(session),
    now,
  );
}

export function saveMashupSession(session: MashupPlanSessionDto): void {
  const db = getAppStoreDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO plan_sessions (session_id, workflow_kind, drama_title, episodes_dir, clip_count, planner_used, payload_json, updated_at)
     VALUES (?, 'mashup', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       workflow_kind = 'mashup',
       drama_title = excluded.drama_title,
       episodes_dir = excluded.episodes_dir,
       clip_count = excluded.clip_count,
       planner_used = excluded.planner_used,
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
  ).run(
    session.sessionId,
    session.dramaTitle,
    session.sourcesDir,
    session.clips.length,
    session.plannerUsed,
    JSON.stringify(session),
    now,
  );
}

export function loadPlanSession(sessionId: string): CutPlanSessionDto | null {
  const db = getAppStoreDb();
  const row = db
    .prepare("SELECT payload_json, workflow_kind FROM plan_sessions WHERE session_id = ?")
    .get(sessionId) as { payload_json: string; workflow_kind?: string } | undefined;
  if (!row || row.workflow_kind === "mashup") return null;
  try {
    const session = JSON.parse(row.payload_json) as CutPlanSessionDto;
    if (!Array.isArray(session.rows)) return session;
    const normalized = normalizeSharedOpeningTexts(session.rows);
    let changed = normalized.changes.length > 0;
    if (changed) {
      session.rows = normalized.rows;
      if (session.validation) {
        const openCounts = new Map<string, number>();
        for (const item of session.rows) {
          const key = item.openText.trim();
          openCounts.set(key, (openCounts.get(key) ?? 0) + 1);
        }
        session.validation = {
          ...session.validation,
          uniqueOpenings: openCounts.size,
          maxOpeningReuse: Math.max(0, ...openCounts.values()),
        };
      }
    }
    if (session.validation) {
      const merged = mergeExportGateViolations(session.validation, session.rows);
      if (merged !== session.validation) {
        session.validation = merged;
        changed = true;
      }
    }
    if (!changed) return session;
    // 无痛自愈历史会话，不改变 updated_at，避免“最近项目”排序跳动。
    db.prepare("UPDATE plan_sessions SET payload_json = ? WHERE session_id = ?")
      .run(JSON.stringify(session), sessionId);
    return session;
  } catch {
    return null;
  }
}

export function loadMashupSession(sessionId: string): MashupPlanSessionDto | null {
  const db = getAppStoreDb();
  const row = db
    .prepare("SELECT payload_json, workflow_kind FROM plan_sessions WHERE session_id = ?")
    .get(sessionId) as { payload_json: string; workflow_kind?: string } | undefined;
  if (!row || row.workflow_kind !== "mashup") return null;
  try {
    return JSON.parse(row.payload_json) as MashupPlanSessionDto;
  } catch {
    return null;
  }
}

export function listRecentPlanSessions(limit = 16): RecentSessionSummaryDto[] {
  const db = getAppStoreDb();
  const rows = db
    .prepare(
      `SELECT session_id, workflow_kind, drama_title, episodes_dir, clip_count, planner_used, updated_at
       FROM plan_sessions
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all(limit) as Array<{
    session_id: string;
    workflow_kind?: string;
    drama_title: string;
    episodes_dir: string;
    clip_count: number;
    planner_used: "local_rules" | "cloud_ai";
    updated_at: string;
  }>;

  return rows.map((r) => ({
    sessionId: r.session_id,
    workflowKind: (r.workflow_kind === "mashup" ? "mashup" : "series") as AppWorkflowKind,
    dramaTitle: r.drama_title,
    episodesDir: r.episodes_dir,
    clipCount: r.clip_count,
    plannerUsed: r.planner_used,
    updatedAt: r.updated_at,
  }));
}

export function listAssetBankEntries(): AssetBankEntryDto[] {
  const raw = getKv("asset_bank_v1");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AssetBankEntryDto[]) : [];
  } catch {
    return [];
  }
}

export function saveAssetBankEntries(entries: AssetBankEntryDto[]): AssetBankEntryDto[] {
  setKv("asset_bank_v1", JSON.stringify(entries));
  return entries;
}

// ---------------- v1.0 Job History Persistence & Storage Health ----------------

// Recovery parameters are main-process only. Reuse the IPC parsers to discard unrelated fields.
const recoverySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("generate_plan"), input: ipcRequestSchemas.enqueuePlanJob }),
  z.object({ kind: z.literal("mashup_plan"), input: ipcRequestSchemas.enqueueMashupPlanJob }),
  z.object({ kind: z.literal("export_mp4"), input: ipcRequestSchemas.enqueueExportMp4Job, sessionDigest: z.string() }),
  z.object({ kind: z.literal("mashup_mp4"), input: ipcRequestSchemas.enqueueMashupMp4Job, sessionDigest: z.string() }),
]);

function exportSessionDigest(sessionId: string, kind: BackgroundJobDto["kind"]): string {
  const row = getAppStoreDb().prepare(
    "SELECT payload_json FROM plan_sessions WHERE session_id = ? AND workflow_kind = ?",
  ).get(sessionId, kind === "mashup_mp4" ? "mashup" : "series");
  if (typeof row?.payload_json !== "string") throw new Error("找不到原排片会话，请重新排片后再导出");
  return crypto.createHash("sha256").update(row.payload_json).digest("hex");
}

export function upsertJobHistory(job: BackgroundJobDto, input?: JobInput): void {
  const db = getAppStoreDb();
  const now = new Date().toISOString();
  const request = input ? recoverySchema.parse({
    kind: job.kind,
    input: { ...input, jobId: undefined },
    sessionDigest: "sessionId" in input ? exportSessionDigest(input.sessionId, job.kind) : undefined,
  }) : null;
  let payload = job;
  if (!job.mp4Result && (job.kind === "export_mp4" || job.kind === "mashup_mp4")) {
    const row = db.prepare("SELECT payload_json FROM job_history WHERE job_id = ?").get(job.jobId);
    if (typeof row?.payload_json === "string") {
      try {
        const previous = JSON.parse(row.payload_json) as BackgroundJobDto;
        if (previous.kind === job.kind && previous.mp4Result) {
          payload = { ...job, mp4Result: previous.mp4Result };
        }
      } catch {
        // Replace a damaged record with the latest job status.
      }
    }
  }
  db.prepare(
    `INSERT INTO job_history (job_id, kind, status, drama_title, episodes_dir, session_id, payload_json, recovery_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(job_id) DO UPDATE SET
       kind = excluded.kind,
       status = excluded.status,
       drama_title = excluded.drama_title,
       episodes_dir = excluded.episodes_dir,
       session_id = excluded.session_id,
       payload_json = excluded.payload_json,
       recovery_json = CASE WHEN excluded.status IN ('completed', 'cancelled') THEN NULL
                            ELSE COALESCE(excluded.recovery_json, job_history.recovery_json) END,
       updated_at = excluded.updated_at`,
  ).run(
    job.jobId,
    job.kind,
    job.status,
    job.dramaTitle,
    job.episodesDir,
    job.sessionId ?? null,
    JSON.stringify(payload),
    request ? JSON.stringify(request) : null,
    now,
  );
  // Cap terminal history only. Pending and interrupted jobs survive arbitrarily large batches.
  if (job.status === "queued" || job.status === "running" || job.status === "interrupted") return;
  db.prepare(
    `DELETE FROM job_history
     WHERE job_id IN (
       SELECT job_id FROM job_history WHERE status NOT IN ('queued', 'running', 'interrupted')
       ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET 50
     )`,
  ).run();
}

function parseRecoveryRequest(raw: string) {
  try {
    return recoverySchema.safeParse(JSON.parse(raw)).data;
  } catch {
    // A damaged request must not hide a readable job summary on restart.
    return undefined;
  }
}

export function listJobHistory(limit = 30): BackgroundJobDto[] {
  const db = getAppStoreDb();
  const rows = db
    .prepare(
      `SELECT job_id, payload_json, recovery_json FROM job_history
       WHERE status IN ('queued', 'running', 'interrupted') OR job_id IN (
         SELECT job_id FROM job_history WHERE status NOT IN ('queued', 'running', 'interrupted')
         ORDER BY updated_at DESC, rowid DESC LIMIT ?
       ) ORDER BY updated_at DESC, rowid DESC`,
    )
    .all(limit) as Array<{ job_id: string; payload_json: string; recovery_json: string | null }>;

  const result: BackgroundJobDto[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.payload_json) as BackgroundJobDto;
      if (parsed.jobId !== row.job_id) continue;
      if (row.recovery_json) {
        const request = parseRecoveryRequest(row.recovery_json);
        parsed.canRetry = request?.kind === parsed.kind;
      } else {
        delete parsed.canRetry;
      }
      const normalized = restoreJobState(parsed);
      if (normalized.status !== parsed.status) upsertJobHistory(normalized);
      result.push(normalized);
    } catch {
      // ignore corrupted row
    }
  }
  return result;
}

export function deleteJobHistory(jobId: string): void {
  const db = getAppStoreDb();
  db.prepare("DELETE FROM job_history WHERE job_id = ?").run(jobId);
}

export function loadJobRecovery(jobId: string): z.infer<typeof recoverySchema> {
  const row = getAppStoreDb().prepare(
    "SELECT kind, recovery_json FROM job_history WHERE job_id = ? AND status IN ('interrupted', 'failed')",
  ).get(jobId);
  if (typeof row?.recovery_json !== "string") throw new Error("任务已运行、已移除或缺少重试参数");
  const job = parseRecoveryRequest(row.recovery_json);
  if (!job || job.kind !== row.kind) throw new Error("任务参数已失效，请重新提交");
  if ("sessionDigest" in job && job.sessionDigest !== exportSessionDigest(job.input.sessionId, job.kind)) {
    throw new Error("排片方案已变更，请重新审片后导出");
  }
  return job;
}

function measurePathBytes(targetPath: string): number {
  if (!fs.existsSync(targetPath)) return 0;
  try {
    const st = fs.statSync(targetPath);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
      const full = path.join(targetPath, entry.name);
      if (entry.isDirectory()) {
        total += measurePathBytes(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore locked/vanished files
        }
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function clearDirectoryContents(dirPath: string): { freedBytes: number; removedFiles: number } {
  if (!fs.existsSync(dirPath)) return { freedBytes: 0, removedFiles: 0 };
  let freedBytes = 0;
  let removedFiles = 0;
  const walkCount = (p: string) => {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) {
        freedBytes += st.size;
        removedFiles += 1;
      } else if (st.isDirectory()) {
        for (const e of fs.readdirSync(p)) {
          walkCount(path.join(p, e));
        }
      }
    } catch {
      // ignore
    }
  };
  try {
    for (const entry of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, entry);
      walkCount(full);
      try {
        fs.rmSync(full, { recursive: true, force: true });
      } catch {
        // ignore locked files
      }
    }
  } catch {
    // ignore
  }
  return { freedBytes, removedFiles };
}

export function getStorageHealth(): StorageHealthDto {
  const dataDir = resolveDataDir();
  const db = getAppStoreDb();

  const dbBase = path.join(dataDir, "data", "muxi-v4.db");
  const dbSizeBytes =
    measurePathBytes(dbBase) +
    measurePathBytes(`${dbBase}-wal`) +
    measurePathBytes(`${dbBase}-shm`);

  const previewsSizeBytes =
    measurePathBytes(path.join(dataDir, "previews")) +
    measurePathBytes(path.join(dataDir, "overlays")) +
    measurePathBytes(path.join(dataDir, "tmp"));

  const cacheSizeBytes =
    measurePathBytes(path.join(dataDir, "analysis-cache")) +
    measurePathBytes(path.join(dataDir, "cache"));

  const logsSizeBytes =
    measurePathBytes(path.join(dataDir, "logs")) +
    measurePathBytes(path.join(dataDir, "diagnostics"));

  const sessionCount = Number(
    (db.prepare("SELECT COUNT(*) AS cnt FROM plan_sessions").get() as { cnt?: number } | undefined)?.cnt ?? 0,
  );
  const jobHistoryCount = Number(
    (db.prepare("SELECT COUNT(*) AS cnt FROM job_history").get() as { cnt?: number } | undefined)?.cnt ?? 0,
  );

  return {
    dataDir,
    dbSizeBytes,
    previewsSizeBytes,
    cacheSizeBytes,
    logsSizeBytes,
    totalSizeBytes: dbSizeBytes + previewsSizeBytes + cacheSizeBytes + logsSizeBytes,
    sessionCount,
    jobHistoryCount,
  };
}

export function clearAppCaches(scope: "previews" | "analysis" | "all"): ClearCacheResultDto {
  const dataDir = resolveDataDir();
  const targets: string[] = [];
  if (scope === "previews" || scope === "all") {
    targets.push(
      path.join(dataDir, "previews"),
      path.join(dataDir, "overlays"),
      path.join(dataDir, "tmp"),
    );
  }
  if (scope === "analysis" || scope === "all") {
    targets.push(
      path.join(dataDir, "analysis-cache"),
      path.join(dataDir, "cache"),
    );
  }

  let freedBytes = 0;
  let removedFiles = 0;
  for (const dir of targets) {
    // Safety belt: never allow touching data/ (SQLite DB) or anything outside dataDir
    const rel = path.relative(dataDir, dir);
    if (!rel || rel.startsWith("..") || rel.toLowerCase() === "data") continue;
    const res = clearDirectoryContents(dir);
    freedBytes += res.freedBytes;
    removedFiles += res.removedFiles;
  }

  return {
    scope,
    freedBytes,
    removedFiles,
    health: getStorageHealth(),
  };
}

// ---------------- v1.2 Cross-Batch Anti-Collision Fingerprints ----------------

function normalizeDramaKey(dramaTitle: string): string {
  const normalized = (dramaTitle || "default")
    .toLowerCase()
    .replace(/[\s\-_《》「」【】()（）·]+/g, "");
  if (!normalized) return "default";
  // M8: 短剧名（≤48 字符）保持与旧版完全一致的 key（100% 兼容存量指纹）；
  // 超长剧名保留前 40 字符 + `_` + 7 位 SHA-1 短哈希，避免前 48 字相同的两部剧共用同一指纹池。
  if (normalized.length <= 48) return normalized;
  const shortHash = crypto.createHash("sha1").update(normalized, "utf8").digest("hex").slice(0, 7);
  return `${normalized.slice(0, 40)}_${shortHash}`;
}

export function recordPublishedFingerprints(
  dramaTitle: string,
  workflowKind: AppWorkflowKind,
  pairs: Array<{ hookSig: string; endSig: string }>,
): number {
  if (pairs.length === 0) return 0;
  const db = getAppStoreDb();
  const dramaKey = normalizeDramaKey(dramaTitle);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO published_fingerprints (id, drama_key, workflow_kind, hook_sig, end_sig, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let inserted = 0;
  for (const p of pairs) {
    const h = (p.hookSig || "").trim().slice(0, 80);
    const e = (p.endSig || "").trim().slice(0, 80);
    if (!h && !e) continue;
    const id = `${dramaKey}:${workflowKind}:${h}=>${e}`;
    stmt.run(id, dramaKey, workflowKind, h, e, now);
    inserted++;
  }
  return inserted;
}

export function listPublishedFingerprints(
  dramaTitle: string,
  limit = 2000,
): PublishedFingerprintRecordDto[] {
  const db = getAppStoreDb();
  const dramaKey = normalizeDramaKey(dramaTitle);
  const rows = db
    .prepare(
      `SELECT id, drama_key, workflow_kind, hook_sig, end_sig, created_at
       FROM published_fingerprints
       WHERE drama_key = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(dramaKey, limit) as Array<{
    id: string;
    drama_key: string;
    workflow_kind: string;
    hook_sig: string;
    end_sig: string;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    dramaKey: r.drama_key,
    workflowKind: (r.workflow_kind === "mashup" ? "mashup" : "series") as AppWorkflowKind,
    hookSig: r.hook_sig,
    endSig: r.end_sig,
    createdAt: r.created_at,
  }));
}

export function clearPublishedFingerprints(
  dramaTitle: string,
  workflowKind?: AppWorkflowKind,
): number {
  const db = getAppStoreDb();
  const dramaKey = normalizeDramaKey(dramaTitle);
  const res = workflowKind
    ? db
        .prepare("DELETE FROM published_fingerprints WHERE drama_key = ? AND workflow_kind = ?")
        .run(dramaKey, workflowKind)
    : db.prepare("DELETE FROM published_fingerprints WHERE drama_key = ?").run(dramaKey);
  return Number(res.changes ?? 0);
}

export function upsertHookPerformanceGenes(genes: HookPerformanceGeneDto[]): number {
  if (genes.length === 0) return 0;
  const db = getAppStoreDb();
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO hook_performance_genes (
      id, drama_title, clip_title, hook_text, hook_category,
      three_sec_retention_pct, completion_rate_pct, ctr_pct, views_or_spend, score, imported_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let n = 0;
  for (const g of genes) {
    stmt.run(
      g.id,
      g.dramaTitle,
      g.clipTitle,
      g.hookText,
      g.hookCategory,
      g.threeSecRetentionPct,
      g.completionRatePct,
      g.ctrPct,
      g.viewsOrSpend,
      g.score,
      g.importedAt,
    );
    n++;
  }
  return n;
}

export function listHookPerformanceGenes(limit = 100): HookPerformanceGeneDto[] {
  const db = getAppStoreDb();
  const rows = db
    .prepare(
      `SELECT id, drama_title, clip_title, hook_text, hook_category,
              three_sec_retention_pct, completion_rate_pct, ctr_pct, views_or_spend, score, imported_at
       FROM hook_performance_genes
       ORDER BY score DESC, imported_at DESC
       LIMIT ?`,
    )
    .all(limit) as Array<{
    id: string;
    drama_title: string;
    clip_title: string;
    hook_text: string;
    hook_category: string;
    three_sec_retention_pct: number;
    completion_rate_pct: number;
    ctr_pct: number;
    views_or_spend: number;
    score: number;
    imported_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    dramaTitle: r.drama_title,
    clipTitle: r.clip_title,
    hookText: r.hook_text,
    hookCategory: r.hook_category,
    threeSecRetentionPct: Number(r.three_sec_retention_pct) || 0,
    completionRatePct: Number(r.completion_rate_pct) || 0,
    ctrPct: Number(r.ctr_pct) || 0,
    viewsOrSpend: Number(r.views_or_spend) || 0,
    score: Number(r.score) || 0,
    importedAt: r.imported_at,
  }));
}

export function clearHookPerformanceGenes(): number {
  const db = getAppStoreDb();
  const res = db.prepare("DELETE FROM hook_performance_genes").run();
  return Number(res.changes ?? 0);
}
