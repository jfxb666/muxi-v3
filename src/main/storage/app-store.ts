import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AI_VENDOR_PRESETS,
  type AiVendorId,
  type AiVendorProfileDto,
  type AnalysisMode,
  type AppSettingsDto,
  type CutPlanSessionDto,
  type PacingStrategy,
  type RecentSessionSummaryDto,
  type SaveSettingsInputDto,
  type ThinkingDepth,
  type VisionQualityMode,
} from "../../shared/duanju-ipc";
import { classifyAiModel } from "../duanju/ai-models";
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
    CREATE TABLE IF NOT EXISTS kv_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plan_sessions (
      session_id TEXT PRIMARY KEY,
      drama_title TEXT NOT NULL,
      episodes_dir TEXT NOT NULL,
      clip_count INTEGER NOT NULL,
      planner_used TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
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

  return {
    draftsRoot: getKv("drafts_root") || detectJianyingDraftsRoot(),
    defaultOutrosDir: getKv("default_outros_dir") ?? detectDefaultOutrosDir(),
    defaultClipCount: Number(getKv("default_clip_count") || 15),
    defaultMinDurationSec: Number(getKv("default_min_dur_sec") || 180),
    defaultMaxDurationSec: Number(getKv("default_max_dur_sec") || 300),
    enableTemplateByDefault: getKv("enable_template_default") === "1",
    enableOutroByDefault: getKv("enable_outro_default") === "1",
    defaultAnalysisMode,
    defaultThinkingDepth,
    defaultVisionQuality,
    defaultPacingStrategy,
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
    `INSERT INTO plan_sessions (session_id, drama_title, episodes_dir, clip_count, planner_used, payload_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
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

export function loadPlanSession(sessionId: string): CutPlanSessionDto | null {
  const db = getAppStoreDb();
  const row = db
    .prepare("SELECT payload_json FROM plan_sessions WHERE session_id = ?")
    .get(sessionId) as { payload_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.payload_json) as CutPlanSessionDto;
  } catch {
    return null;
  }
}

export function listRecentPlanSessions(limit = 12): RecentSessionSummaryDto[] {
  const db = getAppStoreDb();
  const rows = db
    .prepare(
      `SELECT session_id, drama_title, episodes_dir, clip_count, planner_used, updated_at
       FROM plan_sessions
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all(limit) as Array<{
    session_id: string;
    drama_title: string;
    episodes_dir: string;
    clip_count: number;
    planner_used: "local_rules" | "cloud_ai";
    updated_at: string;
  }>;

  return rows.map((r) => ({
    sessionId: r.session_id,
    dramaTitle: r.drama_title,
    episodesDir: r.episodes_dir,
    clipCount: r.clip_count,
    plannerUsed: r.planner_used,
    updatedAt: r.updated_at,
  }));
}
