import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { setSecret, getSecret, hasSecret, deleteSecret } from "./secret-store";
import {
  validateBaseUrl,
  chatCompletion,
  listModels,
  type ProviderConfig,
  type ListModelsResult,
} from "../ai/provider-adapter";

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

export interface RoleStatus {
  providerId: string;
  providerName: string;
  model: string;
  enabled: boolean;
  hasApiKey: boolean;
  ready: boolean;
  reason: string | null;
}

export function getRoleStatus(role: string): RoleStatus | null {
  const roleRow = getRoleConfig(role);
  if (!roleRow) return null;
  const provider = getProviderById(roleRow.providerId);
  if (!provider) {
    return {
      providerId: roleRow.providerId,
      providerName: roleRow.providerId,
      model: roleRow.model,
      enabled: false,
      hasApiKey: false,
      ready: false,
      reason: "模型角色引用的 Provider 已不存在，请重新分配",
    };
  }
  const enabled = provider.enabled === 1;
  const hasApiKey = hasSecret(provider.id);
  let reason: string | null = null;
  if (!enabled) reason = "Provider 已停用，请启用或重新分配模型角色";
  else if (!hasApiKey) reason = "Provider 缺少 API Key，请在设置中重新保存密钥";
  return {
    providerId: provider.id,
    providerName: provider.display_name,
    model: roleRow.model,
    enabled,
    hasApiKey,
    ready: enabled && hasApiKey,
    reason,
  };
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
  mode: "models" | "chat";
  modelsSupported: boolean;
  modelCount?: number;
  errorCode?: string;
  errorSummary?: string;
  model?: string;
}

export interface ProviderModelRow {
  provider_id: string;
  model_id: string;
  display_name: string | null;
  source: string;
  fetched_at: string;
}

export interface ProviderTestRow {
  id: string;
  provider_id: string;
  model_id: string | null;
  kind: string;
  ok: number;
  latency_ms: number | null;
  http_status: number | null;
  error_code: string | null;
  error_summary: string | null;
  response_excerpt: string | null;
  usage_json: string | null;
  created_at: string;
}

function providerConfig(provider: ProviderRow, model?: string): ProviderConfig {
  return {
    id: provider.id,
    displayName: provider.display_name,
    baseUrl: provider.base_url,
    defaultModel: model || provider.default_model,
    timeoutMs: provider.timeout_ms,
    maxRetries: provider.max_retries,
  };
}

function persistTest(input: {
  providerId: string;
  modelId?: string | null;
  kind: string;
  ok: boolean;
  latencyMs?: number;
  httpStatus?: number;
  errorCode?: string;
  errorSummary?: string;
  responseExcerpt?: string;
  usage?: unknown;
}): void {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO provider_tests (id, provider_id, model_id, kind, ok, latency_ms, http_status,
       error_code, error_summary, response_excerpt, usage_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    randomUUID(), input.providerId, input.modelId ?? null, input.kind, input.ok ? 1 : 0,
    input.latencyMs ?? null, input.httpStatus ?? null,
    input.errorCode ?? null, input.errorSummary?.slice(0, 1000) ?? null,
    input.responseExcerpt?.slice(0, 500) ?? null,
    input.usage ? JSON.stringify(input.usage) : null
  );
}

function markProviderTested(id: string, ok: boolean): void {
  const db = getDatabase();
  db.prepare("UPDATE providers SET last_test_at = datetime('now'), last_test_ok = ?, updated_at = datetime('now') WHERE id = ?").run(ok ? 1 : 0, id);
}

export async function refreshProviderModels(id: string): Promise<ListModelsResult & { stored: ProviderModelRow[] }> {
  const provider = getProviderById(id);
  if (!provider) throw new Error(`Provider 不存在: ${id}`);
  const result = await listModels(providerConfig(provider));
  persistTest({
    providerId: id,
    kind: "list_models",
    ok: result.ok,
    latencyMs: result.latencyMs,
    httpStatus: result.httpStatus,
    errorCode: result.errorCode,
    errorSummary: result.errorSummary,
    responseExcerpt: result.ok ? `${result.models.length} models` : undefined,
  });
  if (result.ok) {
    const db = getDatabase();
    const keep = new Set(result.models.map((model) => model.id));
    db.prepare("DELETE FROM provider_models WHERE provider_id = ? AND source = 'api'").run(id);
    const insert = db.prepare(
      "INSERT INTO provider_models (provider_id, model_id, display_name, source, fetched_at) VALUES (?, ?, ?, 'api', datetime('now')) ON CONFLICT(provider_id, model_id) DO UPDATE SET display_name = excluded.display_name, source = 'api', fetched_at = datetime('now')"
    );
    for (const model of result.models) {
      if (keep.has(model.id)) insert.run(id, model.id, model.name);
    }
  }
  return { ...result, stored: listProviderModels(id) };
}

export function listProviderModels(providerId: string): ProviderModelRow[] {
  const db = getDatabase();
  return db.prepare(
    "SELECT * FROM provider_models WHERE provider_id = ? ORDER BY source = 'manual' DESC, model_id ASC"
  ).all(providerId) as unknown as ProviderModelRow[];
}

export function addManualProviderModel(providerId: string, modelId: string, displayName?: string): ProviderModelRow {
  const provider = getProviderById(providerId);
  if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
  if (!modelId.trim()) throw new Error("模型 ID 不能为空");
  const db = getDatabase();
  db.prepare(
    "INSERT INTO provider_models (provider_id, model_id, display_name, source, fetched_at) VALUES (?, ?, ?, 'manual', datetime('now')) ON CONFLICT(provider_id, model_id) DO UPDATE SET display_name = excluded.display_name, source = 'manual', fetched_at = datetime('now')"
  ).run(providerId, modelId.trim(), (displayName || modelId).trim());
  return db.prepare("SELECT * FROM provider_models WHERE provider_id = ? AND model_id = ?").get(providerId, modelId.trim()) as unknown as ProviderModelRow;
}

export function listProviderTests(providerId: string, limit = 20): ProviderTestRow[] {
  const db = getDatabase();
  return db.prepare(
    "SELECT * FROM provider_tests WHERE provider_id = ? ORDER BY created_at DESC LIMIT ?"
  ).all(providerId, limit) as unknown as ProviderTestRow[];
}

export async function testProviderConnection(id: string): Promise<ConnectionTestResult> {
  const provider = getProviderById(id);
  if (!provider) throw new Error(`Provider 不存在: ${id}`);

  const models = await listModels(providerConfig(provider));
  if (models.ok || (models.httpStatus > 0 && models.httpStatus !== 404)) {
    persistTest({
      providerId: id,
      kind: "connection",
      ok: models.ok,
      latencyMs: models.latencyMs,
      httpStatus: models.httpStatus,
      errorCode: models.errorCode,
      errorSummary: models.errorSummary,
      responseExcerpt: models.ok ? `models:${models.models.length}` : undefined,
    });
    markProviderTested(id, models.ok);
    return {
      ok: models.ok,
      latencyMs: models.latencyMs,
      httpStatus: models.httpStatus,
      mode: "models",
      modelsSupported: models.modelsSupported,
      modelCount: models.models.length,
      errorCode: models.errorCode,
      errorSummary: models.errorSummary,
      model: provider.default_model,
    };
  }

  const started = Date.now();
  const result = await chatCompletion(providerConfig(provider), [
    { role: "user", content: "Reply with the single word: ok" },
  ], { maxTokens: 5, temperature: 0 });
  const latencyMs = Date.now() - started;
  persistTest({
    providerId: id,
    modelId: provider.default_model,
    kind: "connection",
    ok: result.ok,
    latencyMs,
    httpStatus: result.httpStatus,
    errorCode: result.errorCode,
    errorSummary: result.errorSummary,
    responseExcerpt: result.content,
  });
  markProviderTested(id, result.ok);
  return {
    ok: result.ok,
    latencyMs,
    httpStatus: result.httpStatus,
    mode: "chat",
    modelsSupported: false,
    errorCode: result.errorCode,
    errorSummary: result.errorSummary,
    model: provider.default_model,
  };
}

export interface ModelTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  httpStatus: number;
  content: string;
  usage?: { promptTokens?: number; completionTokens?: number };
  jsonMode: boolean;
  errorCode?: string;
  errorSummary?: string;
}

export async function testProviderModel(input: {
  providerId: string;
  modelId?: string;
  jsonMode?: boolean;
  prompt?: string;
}): Promise<ModelTestResult> {
  const provider = getProviderById(input.providerId);
  if (!provider) throw new Error(`Provider 不存在: ${input.providerId}`);
  const model = (input.modelId || provider.default_model || "").trim();
  if (!model) throw new Error("请选择或输入要测试的模型 ID");
  const jsonMode = input.jsonMode === true;
  const prompt = input.prompt?.trim()
    || (jsonMode ? 'Return JSON only: {"ok": true}' : "用一句中文回答：连接正常。");
  const started = Date.now();
  const result = await chatCompletion(
    providerConfig(provider, model),
    [{ role: "user", content: prompt }],
    { maxTokens: jsonMode ? 40 : 30, temperature: 0, jsonMode }
  );
  const latencyMs = Date.now() - started;
  const errorSummary = result.ok || !jsonMode
    ? result.errorSummary
    : `${result.errorSummary ?? "JSON 模式失败"}（若该模型不支持 response_format，请关闭 JSON 模式后再测）`;
  persistTest({
    providerId: input.providerId,
    modelId: model,
    kind: jsonMode ? "json_inference" : "inference",
    ok: result.ok,
    latencyMs,
    httpStatus: result.httpStatus,
    errorCode: result.errorCode,
    errorSummary,
    responseExcerpt: result.content,
    usage: result.usage,
  });
  markProviderTested(input.providerId, result.ok);
  return {
    ok: result.ok,
    model,
    latencyMs,
    httpStatus: result.httpStatus,
    content: result.content.slice(0, 500),
    usage: result.usage,
    jsonMode,
    errorCode: result.errorCode,
    errorSummary,
  };
}
