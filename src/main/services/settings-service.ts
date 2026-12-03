import { getDatabase } from "../database/connection";

/**
 * 应用级设置的键名集中在这里登记。
 * 不做"任意键可写"的通用 API：键名写错只会静默读到 null，
 * 集中登记能让调用方和测试引用同一个常量，也方便审计有哪些持久化偏好。
 */
export const SETTING_KEYS = {
  workflowAutoDriver: "workflow.auto_driver",
  agentStarterGuide: "agent.starter_guide",
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];

const MAX_KEY_LENGTH = 120;
const MAX_VALUE_LENGTH = 20_000;

export function readSetting(key: SettingKey): string | null {
  const row = getDatabase().prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function writeSetting(key: SettingKey, value: string): void {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) throw new Error("设置键名非法");
  if (value.length > MAX_VALUE_LENGTH) throw new Error("设置值过长");
  getDatabase()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .run(key, value);
}

export function deleteSetting(key: SettingKey): void {
  getDatabase().prepare("DELETE FROM app_settings WHERE key = ?").run(key);
}

/** 读 JSON 设置。值损坏（手工改库、旧版本格式）时回退默认值，不让一条坏记录卡住启动。 */
export function readJsonSetting<T>(key: SettingKey, fallback: T): T {
  const raw = readSetting(key);
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonSetting(key: SettingKey, value: unknown): void {
  writeSetting(key, JSON.stringify(value));
}
