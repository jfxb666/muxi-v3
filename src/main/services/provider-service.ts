import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { setSecret, getSecret, hasSecret, deleteSecret } from "./secret-store";
import { validateBaseUrl, chatCompletion, type ProviderConfig } from "../ai/provider-adapter";

export interface ProviderRow {
  id: string;
  display_name: string;
  adapter_type: string;
  base_url: string;
  default_model: string;
  enabled: number;
  timeout_ms: number;
  max_retries: number;
  input_price_per_million: number | null;
  output_price_per_million: number | null;
  last_test_at: string | null;
  last_test_ok: number | null;
  created_at: string;
  updated_at: string;
}

export interface CreateProviderInput {
  displayName: string;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  timeoutMs?: number;
  maxRetries?: number;
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
}

function validatePrice(value: number | null | undefined, label: string): void {
  if (value === null || value === undefined) return;
  if (!Number.isFinite(value) || value < 0 || value > 10_000) {
    throw new Error(`${label}必须是 0–10000 之间的数字（美元 / 百万 token）`);
  }
}

export function createProvider(input: CreateProviderInput): ProviderRow {
  const db = getDatabase();
  if (!input.displayName.trim()) throw new Error("Provider 名称不能为空");
  const urlCheck = validateBaseUrl(input.baseUrl);
  if (!urlCheck.ok) throw new Error(urlCheck.error);
  if (!input.apiKey.trim()) throw new Error("API Key 不能为空");
  if (!input.defaultModel.trim()) throw new Error("模型 ID 不能为空");
  validatePrice(input.inputPricePerMillion, "输入单价");
  validatePrice(input.outputPricePerMillion, "输出单价");

  const id = randomUUID();
  let secretWritten = false;
  try {
    setSecret(id, input.apiKey);
    secretWritten = true;
    db.prepare(
      `INSERT INTO providers
         (id, display_name, base_url, default_model, timeout_ms, max_retries, input_price_per_million, output_price_per_million)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, input.displayName.trim(), input.baseUrl.trim(), input.defaultModel.trim(),
      input.timeoutMs ?? 60000, input.maxRetries ?? 2,
      input.inputPricePerMillion ?? null, input.outputPricePerMillion ?? null
    );
  } catch (error) {
    if (secretWritten) {
      try { deleteSecret(id); }
      catch { throw new Error("Provider 创建失败，且临时密钥清理失败；请保留本地数据目录并联系支持人员"); }
    }
    throw error;
  }
  const created = getProviderById(id);
  if (!created) throw new Error("Provider 已写入，但读取记录失败；请重新加载设置");
  return created;
}

export function getProviderById(id: string): ProviderRow | undefined {
  const db = getDatabase();
  return db.prepare("SELECT * FROM providers WHERE id = ?").get(id) as ProviderRow | undefined;
}

export function listProviders(): Array<ProviderRow & { hasKey: boolean }> {
  const db = getDatabase();
  const rows = db.prepare("SELECT * FROM providers ORDER BY created_at ASC").all() as unknown as ProviderRow[];
  return rows.map((r) => ({ ...r, hasKey: hasSecret(r.id) }));
}

export function updateProvider(id: string, input: Partial<CreateProviderInput>): ProviderRow {
  const db = getDatabase();
  const existing = getProviderById(id);
  if (!existing) throw new Error(`Provider 不存在: ${id}`);
  if (input.baseUrl !== undefined) {
    const urlCheck = validateBaseUrl(input.baseUrl);
    if (!urlCheck.ok) throw new Error(urlCheck.error);
  }
  if (input.displayName !== undefined && !input.displayName.trim()) throw new Error("Provider 名称不能为空");
  if (input.defaultModel !== undefined && !input.defaultModel.trim()) throw new Error("模型 ID 不能为空");
  if (input.apiKey !== undefined && !input.apiKey.trim()) throw new Error("API Key 不能为空");
  validatePrice(input.inputPricePerMillion, "输入单价");
  validatePrice(input.outputPricePerMillion, "输出单价");

  const nextInputPrice = input.inputPricePerMillion !== undefined ? input.inputPricePerMillion : existing.input_price_per_million;
  const nextOutputPrice = input.outputPricePerMillion !== undefined ? input.outputPricePerMillion : existing.output_price_per_million;
  const shouldRotateKey = input.apiKey !== undefined;
  const previousSecret = shouldRotateKey ? getSecret(id) : null;
  const hadPreviousSecret = shouldRotateKey ? hasSecret(id) : false;

  try {
    if (shouldRotateKey) setSecret(id, input.apiKey!);
    db.prepare(
      `UPDATE providers SET
         display_name = COALESCE(?, display_name),
         base_url = COALESCE(?, base_url),
         default_model = COALESCE(?, default_model),
         timeout_ms = COALESCE(?, timeout_ms),
         max_retries = COALESCE(?, max_retries),
         input_price_per_million = ?,
         output_price_per_million = ?,
         updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      input.displayName?.trim() ?? null,
      input.baseUrl?.trim() ?? null,
      input.defaultModel?.trim() ?? null,
      input.timeoutMs ?? null,
      input.maxRetries ?? null,
      nextInputPrice,
      nextOutputPrice,
      id
    );
  } catch (error) {
    if (shouldRotateKey) {
      try {
        if (hadPreviousSecret && previousSecret) setSecret(id, previousSecret);
        else deleteSecret(id);
      } catch {
        throw new Error("Provider 更新失败，且 API Key 回滚失败；请保留本地数据目录并重新配置该 Provider");
      }
    }
    throw error;
  }
  const updated = getProviderById(id);
  if (!updated) throw new Error("Provider 更新后读取失败");
  return updated;
}

export function deleteProvider(id: string): void {
  const db = getDatabase();
  const referenced = db.prepare("SELECT role FROM provider_roles WHERE provider_id = ?").get(id);
  if (referenced) throw new Error("该 Provider 仍被模型角色引用，请先解除引用");
  const previousSecret = getSecret(id);
  const hadSecret = previousSecret !== null;
  if (hadSecret) deleteSecret(id);
  try {
    const result = db.prepare("DELETE FROM providers WHERE id = ?").run(id);
    if (result.changes === 0) throw new Error(`Provider 不存在: ${id}`);
  } catch (error) {
    if (hadSecret) {
      try { setSecret(id, previousSecret!); }
      catch { throw new Error("Provider 删除失败，且 API Key 恢复失败；请保留本地数据目录并重新配置该 Provider"); }
    }
    throw error;
  }
}

export function setProviderRole(role: string, providerId: string, model: string): void {
  const db = getDatabase();
  const provider = getProviderById(providerId);
  if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
  if (!model.trim()) throw new Error("模型 ID 不能为空");
  db.prepare(
    "INSERT INTO provider_roles (role, provider_id, model) VALUES (?, ?, ?) ON CONFLICT(role) DO UPDATE SET provider_id = excluded.provider_id, model = excluded.model"
  ).run(role, providerId, model.trim());
}

export function getRoleConfig(role: string): { providerId: string; model: string } | null {
  const db = getDatabase();
  const row = db.prepare("SELECT provider_id, model FROM provider_roles WHERE role = ?").get(role) as
    | { provider_id: string; model: string }
    | undefined;
  return row ? { providerId: row.provider_id, model: row.model } : null;
}

export function getProviderForRole(role: string): ProviderConfig | null {
  const roleRow = getRoleConfig(role);
  if (!roleRow) return null;
  const provider = getProviderById(roleRow.providerId);
  if (!provider || !provider.enabled) return null;
  return {
    id: provider.id,
    displayName: provider.display_name,
    baseUrl: provider.base_url,
    defaultModel: roleRow.model,
    timeoutMs: provider.timeout_ms,
    maxRetries: provider.max_retries,
  };
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  httpStatus: number;
  errorSummary?: string;
  model?: string;
}

export async function testProviderConnection(id: string): Promise<ConnectionTestResult> {
  const provider = getProviderById(id);
  if (!provider) throw new Error(`Provider 不存在: ${id}`);
  const config: ProviderConfig = {
    id: provider.id,
    displayName: provider.display_name,
    baseUrl: provider.base_url,
    defaultModel: provider.default_model,
    timeoutMs: provider.timeout_ms,
    maxRetries: provider.max_retries,
  };
  const started = Date.now();
  const result = await chatCompletion(config, [{ role: "user", content: "Reply with the single word: ok" }], { maxTokens: 10, temperature: 0 });
  const latencyMs = Date.now() - started;
  db_prepareTestResult(id, result.ok);
  return { ok: result.ok, latencyMs, httpStatus: result.httpStatus, errorSummary: result.errorSummary, model: provider.default_model };
}

function db_prepareTestResult(id: string, ok: boolean): void {
  const db = getDatabase();
  db.prepare("UPDATE providers SET last_test_at = datetime('now'), last_test_ok = ?, updated_at = datetime('now') WHERE id = ?").run(ok ? 1 : 0, id);
}
