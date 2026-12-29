import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AI_VENDOR_PRESETS,
  type AiCapabilityKind,
  type AiCustomModelEntryDto,
  type AiModelRoutingDto,
  type AiProviderConfigDto,
  type AiProviderKeyEntryDto,
  type AiProviderRegistryDto,
  type AiVendorId,
  type FetchAiModelsResultDto,
  type ImportProvidersPayloadResultDto,
  type MagpieDetectResultDto,
  type MagpieImportPreviewItemDto,
  type UpsertAiProviderInputDto,
} from "../../shared/duanju-ipc";
import {
  decryptStoreSecret,
  deleteStoreKv,
  encryptStoreSecret,
  getAppSettings,
  getRawApiKey,
  getStoreKv,
  maskStoreSecret,
  saveAppSettings,
  setStoreKv,
} from "../storage/app-store";
import { aiProbeEndpoint, type AiRouteCandidate } from "./ai-gateway";
import { classifyAiModel, fetchAvailableAiModels, probeModelVisionSupport } from "./ai-models";

/**
 * Magpie 风格多自定义提供商 & 多模型注册中心（AiProviderRegistry）：
 * - 支持无限个自定义提供商（中转站/自建网关/官方预设），每站独立加密保存多把 API Key；
 * - 每站可挂载多个自定义模型（支持 /models 拉取勾选 + 手动批量粘贴模型 ID + 单模型视觉/推理覆写）；
 * - 支持三种一键批量导入：本机 Magpie 配置安全只读导入（用户主动点击确认）、Magpie 分享链接（usemagpie.ai/import#... / magpie://import#...）、JSON 导入/脱敏导出；
 * - 支持按角色路由（primaryText / primaryVision）与 fallbackChain 故障转移，并与旧版 6 槽位无缝双向兼容。
 */

const REGISTRY_PROVIDERS_KEY = "ai_registry_providers_v2";
const REGISTRY_ROUTING_KEY = "ai_registry_routing_v2";
const REGISTRY_MIGRATED_KEY = "ai_registry_migrated_v2";

interface StoredKeyMeta {
  id: string;
  label: string;
  enabled: boolean;
}

interface StoredProviderMeta {
  id: string;
  name: string;
  kind: "preset" | "custom";
  apiFormat: "openai_chat" | "openai_responses";
  baseUrl: string;
  keys: StoredKeyMeta[];
  activeKeyId: string | null;
  models: AiCustomModelEntryDto[];
  pickedFrom?: string[];
  customHeaders?: Record<string, string>;
  extraBodyJson?: string;
  enabled: boolean;
}

function secretKvKey(providerId: string, keyId: string): string {
  return `ai_reg_key:${providerId}:${keyId}`;
}

function readSecret(providerId: string, keyId: string): string {
  return decryptStoreSecret(getStoreKv(secretKvKey(providerId, keyId)));
}

function writeSecret(providerId: string, keyId: string, rawKey: string): void {
  const trimmed = rawKey.trim();
  if (!trimmed) return;
  setStoreKv(secretKvKey(providerId, keyId), encryptStoreSecret(trimmed));
}

function clearSecret(providerId: string, keyId: string): void {
  deleteStoreKv(secretKvKey(providerId, keyId));
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function makeDefaultModelEntry(modelId: string, visionOverride?: boolean | null): AiCustomModelEntryDto {
  const id = modelId.trim();
  return {
    id,
    enabled: true,
    supportsVision: visionOverride === true ? true : visionOverride === false ? false : "auto",
    supportsReasoning: "auto",
    reasoningEffort: null,
    visionVerified: visionOverride ?? null,
  };
}

function defaultLocalMagpieDir(): string {
  return path.join(os.homedir(), ".config", "magpie");
}

function resolveMagpieProvidersPath(overridePath?: string): string | null {
  if (overridePath?.trim()) {
    const p = path.resolve(overridePath.trim());
    if (fs.existsSync(p)) {
      return fs.statSync(p).isDirectory() ? path.join(p, "providers.json") : p;
    }
    return null;
  }
  const candidate = path.join(defaultLocalMagpieDir(), "providers.json");
  return fs.existsSync(candidate) ? candidate : null;
}

function loadStoredProvidersRaw(): StoredProviderMeta[] {
  const raw = getStoreKv(REGISTRY_PROVIDERS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredProviderMeta[]) : [];
  } catch {
    return [];
  }
}

function saveStoredProvidersRaw(list: StoredProviderMeta[]): void {
  setStoreKv(REGISTRY_PROVIDERS_KEY, JSON.stringify(list));
}

function loadStoredRoutingRaw(): AiModelRoutingDto {
  const raw = getStoreKv(REGISTRY_ROUTING_KEY);
  if (raw) {
    try {
      const p = JSON.parse(raw) as Partial<AiModelRoutingDto>;
      return {
        primaryText: typeof p.primaryText === "string" && p.primaryText.includes("::") ? p.primaryText : null,
        primaryVision: typeof p.primaryVision === "string" && p.primaryVision.includes("::") ? p.primaryVision : null,
        fallbackChain: Array.isArray(p.fallbackChain)
          ? p.fallbackChain.filter((x): x is string => typeof x === "string" && x.includes("::"))
          : [],
      };
    } catch {
      // fall through
    }
  }
  return { primaryText: null, primaryVision: null, fallbackChain: [] };
}

function saveStoredRoutingRaw(routing: AiModelRoutingDto): void {
  setStoreKv(REGISTRY_ROUTING_KEY, JSON.stringify(routing));
}

/**
 * 无损迁移 v0.5 的 6 个固定供应商槽位（deepseek/doubao/qwen/kimi/gemini/custom）到多自定义提供商注册表。
 * 同时保持幂等：任何时候如果旧版 saveAppSettings 写了新 Key，也会自动同步进来！
 */
function ensureMigratedAndSynced(): { providers: StoredProviderMeta[]; routing: AiModelRoutingDto } {
  const legacy = getAppSettings();
  let providers = loadStoredProvidersRaw();
  let routing = loadStoredRoutingRaw();
  const alreadyMigrated = getStoreKv(REGISTRY_MIGRATED_KEY) === "1";

  if (!alreadyMigrated || providers.length === 0) {
    const migrated: StoredProviderMeta[] = [];
    for (const preset of AI_VENDOR_PRESETS) {
      const prof = legacy.vendorProfiles.find((p) => p.vendor === preset.id);
      const rawKey = getRawApiKey(preset.id);
      const keyId = "default";
      if (rawKey) {
        writeSecret(preset.id, keyId, rawKey);
      }
      const modelId = (prof?.model || preset.defaultModel || "").trim();
      migrated.push({
        id: preset.id,
        name: preset.label,
        kind: preset.id === "custom" ? "custom" : "preset",
        apiFormat: "openai_chat",
        baseUrl: normalizeBaseUrl(prof?.baseUrl || preset.baseUrl),
        keys: rawKey ? [{ id: keyId, label: "默认密钥", enabled: true }] : [],
        activeKeyId: rawKey ? keyId : null,
        models: modelId ? [makeDefaultModelEntry(modelId, prof?.visionVerified ?? null)] : [],
        enabled: true,
      });
    }
    providers = migrated;
    if (legacy.hasApiKey && legacy.aiModel) {
      const ref = `${legacy.aiVendor}::${legacy.aiModel}`;
      routing.primaryText = routing.primaryText ?? ref;
      const cap = classifyAiModel(legacy.aiModel);
      if (legacy.aiVisionVerified === true || cap.supportsVision) {
        routing.primaryVision = routing.primaryVision ?? ref;
      }
    }
    saveStoredProvidersRaw(providers);
    saveStoredRoutingRaw(routing);
    setStoreKv(REGISTRY_MIGRATED_KEY, "1");
    return { providers, routing };
  }

  // Keep preset slots synced if legacy saveAppSettings updated a vendor key/model directly (e.g. legacy tests)
  let changed = false;
  for (const preset of AI_VENDOR_PRESETS) {
    const legacyKey = getRawApiKey(preset.id);
    const prof = legacy.vendorProfiles.find((p) => p.vendor === preset.id);
    const existing = providers.find((p) => p.id === preset.id);
    if (!existing) continue;
    if (legacyKey) {
      const activeKey = existing.keys.find((k) => k.id === existing.activeKeyId) ?? existing.keys[0];
      const currentRegKey = activeKey ? readSecret(existing.id, activeKey.id) : "";
      if (!currentRegKey) {
        const kid = activeKey?.id ?? "default";
        writeSecret(existing.id, kid, legacyKey);
        if (!activeKey) {
          existing.keys.push({ id: kid, label: "默认密钥", enabled: true });
          existing.activeKeyId = kid;
        }
        changed = true;
      }
    }
    if (prof?.baseUrl && !existing.baseUrl) {
      existing.baseUrl = normalizeBaseUrl(prof.baseUrl);
      changed = true;
    }
    if (prof?.model && !existing.models.some((m) => m.id === prof.model)) {
      existing.models.unshift(makeDefaultModelEntry(prof.model, prof.visionVerified));
      changed = true;
    }
  }
  if (!routing.primaryText && legacy.hasApiKey && legacy.aiModel) {
    routing.primaryText = `${legacy.aiVendor}::${legacy.aiModel}`;
    saveStoredRoutingRaw(routing);
  }
  if (changed) saveStoredProvidersRaw(providers);
  return { providers, routing };
}

function hydrateProvider(meta: StoredProviderMeta): AiProviderConfigDto {
  const keys: AiProviderKeyEntryDto[] = meta.keys.map((k) => {
    const raw = readSecret(meta.id, k.id);
    return {
      id: k.id,
      label: k.label,
      hasKey: raw.length > 0,
      keyMasked: maskStoreSecret(raw),
      enabled: k.enabled,
    };
  });
  return {
    id: meta.id,
    name: meta.name,
    kind: meta.kind,
    apiFormat: meta.apiFormat || "openai_chat",
    baseUrl: meta.baseUrl,
    keys,
    activeKeyId: meta.activeKeyId,
    models: meta.models,
    pickedFrom: meta.pickedFrom,
    customHeaders: meta.customHeaders,
    extraBodyJson: meta.extraBodyJson,
    enabled: meta.enabled,
  };
}

function resolveEffectiveVision(model: AiCustomModelEntryDto): boolean {
  if (model.supportsVision === true) return true;
  if (model.supportsVision === false) return false;
  if (model.visionVerified === true) return true;
  if (model.visionVerified === false) return false;
  return classifyAiModel(model.id).supportsVision;
}

function getActiveRawKeyForProvider(meta: StoredProviderMeta): string {
  if (meta.activeKeyId) {
    const k = meta.keys.find((x) => x.id === meta.activeKeyId && x.enabled);
    if (k) {
      const secret = readSecret(meta.id, k.id);
      if (secret) return secret;
    }
  }
  for (const k of meta.keys) {
    if (!k.enabled) continue;
    const secret = readSecret(meta.id, k.id);
    if (secret) return secret;
  }
  // Fall back to legacy vendor key if preset
  if (AI_VENDOR_PRESETS.some((p) => p.id === meta.id)) {
    return getRawApiKey(meta.id as AiVendorId);
  }
  return "";
}

function syncPrimaryBackToLegacy(providers: StoredProviderMeta[], routing: AiModelRoutingDto): void {
  const ref = routing.primaryText || routing.primaryVision;
  if (!ref) return;
  const sep = ref.indexOf("::");
  if (sep <= 0) return;
  const providerId = ref.slice(0, sep);
  const modelId = ref.slice(sep + 2);
  const prov = providers.find((p) => p.id === providerId);
  if (!prov) return;
  const rawKey = getActiveRawKeyForProvider(prov);
  const vendorSlot: AiVendorId = AI_VENDOR_PRESETS.some((p) => p.id === prov.id)
    ? (prov.id as AiVendorId)
    : "custom";
  const modelEntry = prov.models.find((m) => m.id === modelId);
  const vis = modelEntry
    ? modelEntry.supportsVision === true
      ? true
      : modelEntry.supportsVision === false
      ? false
      : modelEntry.visionVerified ?? null
    : null;
  saveAppSettings({
    aiVendor: vendorSlot,
    aiBaseUrl: prov.baseUrl,
    aiModel: modelId,
    aiVisionVerified: vis,
    ...(rawKey ? { apiKey: rawKey } : {}),
  });
}

export function getAiProviderRegistry(): AiProviderRegistryDto {
  const { providers, routing } = ensureMigratedAndSynced();
  const magpiePath = resolveMagpieProvidersPath();
  return {
    providers: providers.map(hydrateProvider),
    routing,
    localMagpieDetected: magpiePath !== null,
    localMagpiePath: magpiePath,
  };
}

export function upsertAiProvider(input: UpsertAiProviderInputDto): AiProviderRegistryDto {
  const { providers, routing } = ensureMigratedAndSynced();
  const isEdit = Boolean(input.id && providers.some((p) => p.id === input.id));
  const id =
    input.id?.trim() ||
    `custom_${crypto.randomBytes(4).toString("hex")}`;

  const existing = providers.find((p) => p.id === id);
  const nextKeys: StoredKeyMeta[] = [];

  if (input.keys && input.keys.length > 0) {
    for (const k of input.keys) {
      const kid = k.id?.trim() || `key_${crypto.randomBytes(3).toString("hex")}`;
      if (k.apiKey === "__CLEAR__") {
        clearSecret(id, kid);
        continue;
      }
      if (k.apiKey && k.apiKey.trim().length > 0) {
        writeSecret(id, kid, k.apiKey.trim());
      }
      const hasSecret = readSecret(id, kid).length > 0;
      if (hasSecret || k.id) {
        nextKeys.push({
          id: kid,
          label: k.label.trim() || "默认密钥",
          enabled: k.enabled !== false,
        });
      }
    }
  } else if (existing) {
    nextKeys.push(...existing.keys);
  }

  const dedupModels: AiCustomModelEntryDto[] = [];
  const seenModelIds = new Set<string>();
  for (const m of input.models ?? existing?.models ?? []) {
    const mid = m.id.trim();
    if (!mid || seenModelIds.has(mid)) continue;
    seenModelIds.add(mid);
    dedupModels.push({
      id: mid,
      ...(m.alias?.trim() ? { alias: m.alias.trim() } : {}),
      enabled: m.enabled !== false,
      supportsVision: m.supportsVision ?? "auto",
      supportsReasoning: m.supportsReasoning ?? "auto",
      reasoningEffort: m.reasoningEffort ?? null,
      visionVerified: m.visionVerified ?? null,
    });
  }

  const activeKeyId =
    input.activeKeyId && nextKeys.some((k) => k.id === input.activeKeyId)
      ? input.activeKeyId
      : nextKeys.find((k) => k.enabled)?.id ?? nextKeys[0]?.id ?? null;

  const updated: StoredProviderMeta = {
    id,
    name: input.name.trim() || id,
    kind: input.kind ?? existing?.kind ?? (AI_VENDOR_PRESETS.some((p) => p.id === id) && id !== "custom" ? "preset" : "custom"),
    apiFormat: input.apiFormat ?? existing?.apiFormat ?? "openai_chat",
    baseUrl: normalizeBaseUrl(input.baseUrl),
    keys: nextKeys,
    activeKeyId,
    models: dedupModels,
    pickedFrom: input.pickedFrom ?? existing?.pickedFrom,
    customHeaders: input.customHeaders ?? existing?.customHeaders,
    extraBodyJson: input.extraBodyJson !== undefined ? input.extraBodyJson : existing?.extraBodyJson,
    enabled: input.enabled !== undefined ? input.enabled : existing?.enabled ?? true,
  };

  if (isEdit) {
    const idx = providers.findIndex((p) => p.id === id);
    providers[idx] = updated;
  } else {
    providers.push(updated);
  }

  // If no primaryText is configured yet and this provider has a valid key + enabled model, auto-select it!
  const firstEnabledModel = updated.models.find((m) => m.enabled);
  const hasUsableKey = getActiveRawKeyForProvider(updated).length > 0;
  if (hasUsableKey && updated.baseUrl && firstEnabledModel) {
    if (!routing.primaryText) {
      routing.primaryText = `${updated.id}::${firstEnabledModel.id}`;
      saveStoredRoutingRaw(routing);
    }
    if (!routing.primaryVision && resolveEffectiveVision(firstEnabledModel)) {
      routing.primaryVision = `${updated.id}::${firstEnabledModel.id}`;
      saveStoredRoutingRaw(routing);
    }
  }

  saveStoredProvidersRaw(providers);
  syncPrimaryBackToLegacy(providers, routing);
  return getAiProviderRegistry();
}

export function deleteAiProvider(providerId: string): AiProviderRegistryDto {
  const { providers, routing } = ensureMigratedAndSynced();
  const target = providers.find((p) => p.id === providerId);
  if (!target) return getAiProviderRegistry();

  for (const k of target.keys) {
    clearSecret(target.id, k.id);
  }

  const nextProviders =
    target.kind === "preset"
      ? providers.map((p) =>
          p.id === providerId ? { ...p, keys: [], activeKeyId: null } : p,
        )
      : providers.filter((p) => p.id !== providerId);

  const prefix = `${providerId}::`;
  const nextRouting: AiModelRoutingDto = {
    primaryText: routing.primaryText?.startsWith(prefix) ? null : routing.primaryText,
    primaryVision: routing.primaryVision?.startsWith(prefix) ? null : routing.primaryVision,
    fallbackChain: routing.fallbackChain.filter((r) => !r.startsWith(prefix)),
  };

  saveStoredProvidersRaw(nextProviders);
  saveStoredRoutingRaw(nextRouting);
  return getAiProviderRegistry();
}

export function saveAiRouting(nextRouting: AiModelRoutingDto): AiProviderRegistryDto {
  const { providers } = ensureMigratedAndSynced();
  const cleaned: AiModelRoutingDto = {
    primaryText: nextRouting.primaryText?.includes("::") ? nextRouting.primaryText : null,
    primaryVision: nextRouting.primaryVision?.includes("::") ? nextRouting.primaryVision : null,
    fallbackChain: [...new Set(nextRouting.fallbackChain.filter((r) => r.includes("::")))],
  };
  saveStoredRoutingRaw(cleaned);
  syncPrimaryBackToLegacy(providers, cleaned);
  return getAiProviderRegistry();
}

function buildRouteCandidateFromRef(
  ref: string | null,
  providers: StoredProviderMeta[],
): AiRouteCandidate | null {
  if (!ref || !ref.includes("::")) return null;
  const sep = ref.indexOf("::");
  const providerId = ref.slice(0, sep);
  const modelId = ref.slice(sep + 2).trim();
  const prov = providers.find((p) => p.id === providerId && p.enabled);
  if (!prov || !prov.baseUrl) return null;
  const apiKey = getActiveRawKeyForProvider(prov);
  if (!apiKey) return null;
  const modelEntry = prov.models.find((m) => m.id === modelId);
  const supportsVision = modelEntry
    ? resolveEffectiveVision(modelEntry)
    : classifyAiModel(modelId).supportsVision;
  return {
    providerId: prov.id,
    providerName: prov.name,
    baseUrl: prov.baseUrl,
    apiKey,
    model: modelId,
    customHeaders: prov.customHeaders,
    extraBodyJson: prov.extraBodyJson,
    supportsVision,
  };
}

/**
 * 解析当前角色（text / vision）的完整调用候选链（主通道 + fallbackChain + 多 Key 冗余）。
 */
export function resolveAiRouteCandidates(role: "text" | "vision"): AiRouteCandidate[] {
  const { providers, routing } = ensureMigratedAndSynced();
  const refs: string[] = [];
  if (role === "vision" && routing.primaryVision) refs.push(routing.primaryVision);
  if (routing.primaryText) refs.push(routing.primaryText);
  if (role === "text" && routing.primaryVision) refs.push(routing.primaryVision);
  for (const fb of routing.fallbackChain) refs.push(fb);

  const candidates: AiRouteCandidate[] = [];
  const seen = new Set<string>();

  for (const ref of refs) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    const cand = buildRouteCandidateFromRef(ref, providers);
    if (!cand) continue;
    if (role === "vision" && !cand.supportsVision) continue;
    candidates.push(cand);

    // Also append alternate enabled keys from the SAME provider as immediate key-level backup!
    const prov = providers.find((p) => p.id === cand.providerId);
    if (prov && prov.keys.length > 1) {
      for (const k of prov.keys) {
        if (!k.enabled) continue;
        const altKey = readSecret(prov.id, k.id);
        if (altKey && altKey !== cand.apiKey) {
          candidates.push({
            ...cand,
            providerName: `${cand.providerName} (${k.label})`,
            apiKey: altKey,
          });
        }
      }
    }
  }

  // Fallback: if no explicit route is set, find first configured provider + enabled model
  if (candidates.length === 0) {
    for (const prov of providers) {
      if (!prov.enabled || !prov.baseUrl) continue;
      const apiKey = getActiveRawKeyForProvider(prov);
      if (!apiKey) continue;
      const model = prov.models.find(
        (m) => m.enabled && (role === "text" || resolveEffectiveVision(m)),
      );
      if (model) {
        candidates.push({
          providerId: prov.id,
          providerName: prov.name,
          baseUrl: prov.baseUrl,
          apiKey,
          model: model.id,
          customHeaders: prov.customHeaders,
          extraBodyJson: prov.extraBodyJson,
          supportsVision: resolveEffectiveVision(model),
        });
        break;
      }
    }
  }
  return candidates;
}

export function getActiveAiRuntimeSummary(): {
  configured: boolean;
  providerId: string;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  capability: AiCapabilityKind;
  visionVerified: boolean | null;
  totalConfiguredProviders: number;
  totalEnabledModels: number;
  customHeaders?: Record<string, string>;
  extraBodyJson?: string;
} {
  const { providers, routing } = ensureMigratedAndSynced();
  const totalConfiguredProviders = providers.filter(
    (p) => p.enabled && p.baseUrl && getActiveRawKeyForProvider(p).length > 0,
  ).length;
  const totalEnabledModels = providers.reduce(
    (acc, p) =>
      p.enabled && p.baseUrl && getActiveRawKeyForProvider(p).length > 0
        ? acc + p.models.filter((m) => m.enabled).length
        : acc,
    0,
  );

  const primary = resolveAiRouteCandidates("text")[0] ?? resolveAiRouteCandidates("vision")[0] ?? null;
  if (!primary) {
    const legacy = getAppSettings();
    return {
      configured: false,
      providerId: legacy.aiVendor,
      providerName: AI_VENDOR_PRESETS.find((v) => v.id === legacy.aiVendor)?.label ?? "未配置",
      baseUrl: legacy.aiBaseUrl,
      apiKey: "",
      model: legacy.aiModel,
      capability: legacy.aiModelCapability,
      visionVerified: legacy.aiVisionVerified,
      totalConfiguredProviders,
      totalEnabledModels,
    };
  }

  const prov = providers.find((p) => p.id === primary.providerId);
  const modelEntry = prov?.models.find((m) => m.id === primary.model);
  const info = classifyAiModel(primary.model);
  const visionVerified =
    modelEntry?.supportsVision === true
      ? true
      : modelEntry?.supportsVision === false
      ? false
      : modelEntry?.visionVerified ?? null;

  return {
    configured: true,
    providerId: primary.providerId,
    providerName: primary.providerName,
    baseUrl: primary.baseUrl,
    apiKey: primary.apiKey,
    model: primary.model,
    capability: visionVerified === true && !info.supportsVision ? "vision_frames" : info.capability,
    visionVerified,
    totalConfiguredProviders,
    totalEnabledModels,
    customHeaders: primary.customHeaders,
    extraBodyJson: primary.extraBodyJson,
  };
}

export async function fetchModelsForProvider(input: {
  providerId?: string;
  baseUrl?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}): Promise<FetchAiModelsResultDto> {
  const { providers } = ensureMigratedAndSynced();
  const prov = input.providerId ? providers.find((p) => p.id === input.providerId) : undefined;
  const baseUrl = normalizeBaseUrl(input.baseUrl || prov?.baseUrl || "");
  const apiKey = (input.apiKey || "").trim() || (prov ? getActiveRawKeyForProvider(prov) : "");
  const customHeaders = input.customHeaders ?? prov?.customHeaders;
  const res = await fetchAvailableAiModels({ baseUrl, apiKey, customHeaders });
  if (res.ok && prov) {
    prov.pickedFrom = res.models.map((m) => m.id);
    saveStoredProvidersRaw(providers);
  }
  return res;
}

export async function testProviderModelConnection(input: {
  providerId: string;
  modelId: string;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  visionSupported?: boolean | null;
  capability?: AiCapabilityKind;
}> {
  const { providers } = ensureMigratedAndSynced();
  const prov = providers.find((p) => p.id === input.providerId);
  if (!prov) {
    return { ok: false, latencyMs: 0, message: `找不到提供商 ${input.providerId}` };
  }
  const apiKey = getActiveRawKeyForProvider(prov);
  if (!apiKey || !prov.baseUrl) {
    return { ok: false, latencyMs: 0, message: `请先为「${prov.name}」填写接口地址与 API Key` };
  }
  const modelId = input.modelId.trim();
  const info = classifyAiModel(modelId);
  const endpoint = `${prov.baseUrl}/chat/completions`;
  const started = Date.now();

  try {
    const resp = await aiProbeEndpoint({
      url: endpoint,
      method: "POST",
      headers: {
        ...(prov.customHeaders ?? {}),
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 8,
        messages: [{ role: "user", content: "回复OK" }],
      }),
      timeoutMs: 20_000,
      maxRetries: 0,
    });
    const latencyMs = resp.latencyMs;
    if (!resp.ok) {
      return {
        ok: false,
        latencyMs,
        message: `连接失败 (HTTP ${resp.status})：${resp.bodyText.slice(0, 140)}`,
      };
    }

    const probe = await probeModelVisionSupport({
      baseUrl: prov.baseUrl,
      apiKey,
      model: modelId,
      customHeaders: prov.customHeaders,
    });

    const mEntry = prov.models.find((m) => m.id === modelId);
    if (mEntry) {
      mEntry.visionVerified = probe.ok ? probe.visionSupported : null;
      saveStoredProvidersRaw(providers);
    }

    return {
      ok: true,
      latencyMs,
      visionSupported: probe.ok ? probe.visionSupported : null,
      capability: probe.ok && probe.visionSupported && !info.supportsVision ? "vision_frames" : info.capability,
      message: probe.ok
        ? `连接成功 (${latencyMs}ms) · ${prov.name} / ${modelId} · ${probe.detail}`
        : `连接成功 (${latencyMs}ms) · ${prov.name} / ${modelId}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: `网络异常：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

interface RawMagpieProviderJson {
  id?: string;
  name?: string;
  key?: string;
  keyName?: string;
  keys?: Array<{ key?: string; name?: string; label?: string }>;
  chat?: string;
  responses?: string;
  baseUrl?: string;
  url?: string;
  models?: string[];
  pickedFrom?: string[];
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
}

function readMagpieVisionMap(providersFilePath: string): Set<string> {
  const visionSet = new Set<string>();
  const settingsPath = path.join(path.dirname(providersFilePath), "settings.json");
  if (!fs.existsSync(settingsPath)) return visionSet;
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
      modelImages?: Record<string, boolean>;
    };
    for (const [k, v] of Object.entries(parsed.modelImages ?? {})) {
      if (v === true) visionSet.add(k);
    }
  } catch {
    // ignore
  }
  return visionSet;
}

/**
 * 只读扫描本机 Magpie 配置（绝不回写、绝不向渲染层泄露明文 API Key）。
 */
export function detectLocalMagpieConfig(overridePath?: string): MagpieDetectResultDto {
  const filePath = resolveMagpieProvidersPath(overridePath);
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      found: false,
      configPath: null,
      providers: [],
      message: "未在本机探测到 Magpie 配置文件（~/.config/magpie/providers.json），也可直接粘贴 JSON 或分享链接导入",
    };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      providers?: RawMagpieProviderJson[];
    };
    const visionSet = readMagpieVisionMap(filePath);
    const { providers: existing } = ensureMigratedAndSynced();
    const existingIds = new Set(existing.map((p) => p.id));
    const existingUrls = new Set(existing.map((p) => normalizeBaseUrl(p.baseUrl)).filter(Boolean));

    const items: MagpieImportPreviewItemDto[] = [];
    for (const mp of raw.providers ?? []) {
      const baseUrl = normalizeBaseUrl(mp.chat || mp.responses || mp.baseUrl || mp.url || "");
      if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) continue; // skip internal plugin-only entries without HTTP URL
      const firstKey = (mp.key || mp.keys?.find((k) => k.key)?.key || "").trim();
      const pid = (mp.id || "").trim();
      if (!pid) continue;
      const models = [...new Set([...(mp.models ?? []), ...((mp.models?.length ? [] : mp.pickedFrom) ?? [])].filter(Boolean))];
      const visionModels = models.filter((m) => visionSet.has(`${pid}/${m}`));
      items.push({
        id: pid,
        name: (mp.name || pid).trim(),
        baseUrl,
        hasKey: firstKey.length > 0,
        keyMasked: maskStoreSecret(firstKey),
        models,
        visionModels,
        alreadyExists: existingIds.has(`magpie_${pid}`) || existingUrls.has(baseUrl),
      });
    }

    return {
      found: true,
      configPath: filePath,
      providers: items,
      message:
        items.length > 0
          ? `探测到本机 Magpie 共 ${items.length} 个自定义 HTTP 接口，可勾选一键导入（密钥将加密存至 MUXI 本地）`
          : "已找到 Magpie 配置文件，但其中没有带 HTTP 接口地址的自定义提供商",
    };
  } catch (err) {
    return {
      found: false,
      configPath: filePath,
      providers: [],
      message: `解析 Magpie 配置失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function importFromLocalMagpie(
  selectedProviderIds: string[],
  overridePath?: string,
): ImportProvidersPayloadResultDto {
  const filePath = resolveMagpieProvidersPath(overridePath);
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      ok: false,
      importedProviders: 0,
      importedModels: 0,
      warnings: ["未找到本机 Magpie 配置文件"],
      registry: getAiProviderRegistry(),
    };
  }

  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    providers?: RawMagpieProviderJson[];
  };
  const visionSet = readMagpieVisionMap(filePath);
  const wanted = new Set(selectedProviderIds);
  let importedProviders = 0;
  let importedModels = 0;
  const warnings: string[] = [];

  for (const mp of raw.providers ?? []) {
    const pid = (mp.id || "").trim();
    if (!pid || !wanted.has(pid)) continue;
    const baseUrl = normalizeBaseUrl(mp.chat || mp.responses || mp.baseUrl || mp.url || "");
    if (!baseUrl) {
      warnings.push(`跳过 ${pid}：缺少 HTTP 接口地址`);
      continue;
    }

    const keysInput: NonNullable<UpsertAiProviderInputDto["keys"]> = [];
    const seenKeys = new Set<string>();
    if (mp.key?.trim()) {
      seenKeys.add(mp.key.trim());
      keysInput.push({
        id: "k_primary",
        label: mp.keyName?.trim() || "主密钥",
        apiKey: mp.key.trim(),
        enabled: true,
      });
    }
    (mp.keys ?? []).forEach((k, idx) => {
      const secret = (k.key || "").trim();
      if (!secret || seenKeys.has(secret)) return;
      seenKeys.add(secret);
      keysInput.push({
        id: `k_alt_${idx + 1}`,
        label: (k.name || k.label || `备用密钥 ${idx + 1}`).trim(),
        apiKey: secret,
        enabled: true,
      });
    });

    const enabledIds = [...new Set((mp.models ?? []).map((x) => x.trim()).filter(Boolean))];
    const pickedFrom = [...new Set((mp.pickedFrom ?? []).map((x) => x.trim()).filter(Boolean))];
    const modelIds = enabledIds.length > 0 ? enabledIds : pickedFrom.slice(0, 12);
    const models: AiCustomModelEntryDto[] = modelIds.map((mid) => ({
      id: mid,
      enabled: true,
      supportsVision: visionSet.has(`${pid}/${mid}`) ? true : "auto",
      supportsReasoning: "auto",
      reasoningEffort: null,
      visionVerified: visionSet.has(`${pid}/${mid}`) ? true : null,
    }));

    upsertAiProvider({
      id: `magpie_${pid.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
      name: (mp.name || pid).trim(),
      kind: "custom",
      apiFormat: "openai_chat",
      baseUrl,
      keys: keysInput,
      models,
      pickedFrom,
      customHeaders: mp.headers,
      extraBodyJson: mp.extraBody ? JSON.stringify(mp.extraBody, null, 2) : undefined,
      enabled: true,
    });
    importedProviders++;
    importedModels += models.length;
  }

  return {
    ok: importedProviders > 0,
    importedProviders,
    importedModels,
    warnings,
    registry: getAiProviderRegistry(),
  };
}

/**
 * 解析并导入 Magpie 分享链接（`usemagpie.ai/import#...` / `magpie://import#...`）或 JSON 配置（支持单个/多个提供商）。
 */
export function importProvidersFromPayload(rawPayload: string): ImportProvidersPayloadResultDto {
  const text = rawPayload.trim();
  if (!text) {
    return {
      ok: false,
      importedProviders: 0,
      importedModels: 0,
      warnings: ["导入内容为空"],
      registry: getAiProviderRegistry(),
    };
  }

  // Case 1: Magpie import URL (https://usemagpie.ai/import#name=...&chat=...&key=...&models=a,b)
  if (/^(https?:\/\/[^\s]*import|magpie:\/\/import)/i.test(text)) {
    const hashIdx = text.indexOf("#");
    const queryIdx = text.indexOf("?");
    const paramStr =
      hashIdx >= 0 ? text.slice(hashIdx + 1) : queryIdx >= 0 ? text.slice(queryIdx + 1) : "";
    const params = new URLSearchParams(paramStr);
    const name = (params.get("name") || params.get("id") || "导入自定义接口").trim();
    const baseUrl = normalizeBaseUrl(
      params.get("chat") || params.get("url") || params.get("baseUrl") || params.get("responses") || "",
    );
    const key = (params.get("key") || params.get("apiKey") || "").trim();
    const modelsRaw = (params.get("models") || params.get("model") || "").trim();
    const modelIds = modelsRaw
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!baseUrl) {
      return {
        ok: false,
        importedProviders: 0,
        importedModels: 0,
        warnings: ["链接中未包含有效的 chat / url 接口地址"],
        registry: getAiProviderRegistry(),
      };
    }

    upsertAiProvider({
      name,
      kind: "custom",
      apiFormat: "openai_chat",
      baseUrl,
      keys: key ? [{ id: "k_import", label: "导入密钥", apiKey: key, enabled: true }] : [],
      models: modelIds.map((m) => makeDefaultModelEntry(m)),
      enabled: true,
    });

    return {
      ok: true,
      importedProviders: 1,
      importedModels: modelIds.length,
      warnings: [],
      registry: getAiProviderRegistry(),
    };
  }

  // Case 2: JSON payload (MUXI export, Magpie providers.json, array of providers, or single provider object)
  try {
    const parsed = JSON.parse(text) as
      | RawMagpieProviderJson
      | RawMagpieProviderJson[]
      | { providers?: RawMagpieProviderJson[] };
    const list: RawMagpieProviderJson[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { providers?: RawMagpieProviderJson[] }).providers)
      ? (parsed as { providers: RawMagpieProviderJson[] }).providers
      : [parsed as RawMagpieProviderJson];

    let importedProviders = 0;
    let importedModels = 0;
    const warnings: string[] = [];

    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const baseUrl = normalizeBaseUrl(item.chat || item.baseUrl || item.url || item.responses || "");
      if (!baseUrl) {
        warnings.push(`跳过「${item.name || item.id || "未命名"}」：缺少接口地址`);
        continue;
      }
      const keyList: NonNullable<UpsertAiProviderInputDto["keys"]> = [];
      if (item.key && item.key.trim() && !item.key.includes("[REDACTED]") && !item.key.includes("••••")) {
        keyList.push({
          id: "k_1",
          label: item.keyName?.trim() || "默认密钥",
          apiKey: item.key.trim(),
          enabled: true,
        });
      }
      for (const [idx, k] of (item.keys ?? []).entries()) {
        const s = (k.key || "").trim();
        if (!s || s.includes("[REDACTED]") || s.includes("••••")) continue;
        keyList.push({
          id: `k_${idx + 2}`,
          label: (k.label || k.name || `密钥 ${idx + 1}`).trim(),
          apiKey: s,
          enabled: true,
        });
      }

      const rawModels = item.models ?? item.pickedFrom ?? [];
      const models: AiCustomModelEntryDto[] = [];
      for (const m of rawModels as Array<string | AiCustomModelEntryDto>) {
        if (typeof m === "string" && m.trim()) {
          models.push(makeDefaultModelEntry(m.trim()));
        } else if (m && typeof m === "object" && typeof m.id === "string" && m.id.trim()) {
          models.push({
            id: m.id.trim(),
            alias: m.alias,
            enabled: m.enabled !== false,
            supportsVision: m.supportsVision ?? "auto",
            supportsReasoning: m.supportsReasoning ?? "auto",
            reasoningEffort: m.reasoningEffort ?? null,
            visionVerified: m.visionVerified ?? null,
          });
        }
      }

      upsertAiProvider({
        id: item.id?.trim() ? `imp_${item.id.trim().replace(/[^a-zA-Z0-9_-]/g, "_")}` : undefined,
        name: (item.name || item.id || "导入自定义接口").trim(),
        kind: "custom",
        apiFormat: "openai_chat",
        baseUrl,
        keys: keyList,
        models,
        customHeaders: item.headers,
        extraBodyJson: item.extraBody ? JSON.stringify(item.extraBody, null, 2) : undefined,
        enabled: true,
      });
      importedProviders++;
      importedModels += models.length;
    }

    return {
      ok: importedProviders > 0,
      importedProviders,
      importedModels,
      warnings,
      registry: getAiProviderRegistry(),
    };
  } catch (err) {
    return {
      ok: false,
      importedProviders: 0,
      importedModels: 0,
      warnings: [`无法解析导入内容：${err instanceof Error ? err.message : String(err)}`],
      registry: getAiProviderRegistry(),
    };
  }
}

/**
 * 导出脱敏后的提供商与模型配置 JSON（绝不包含任何明文 API Key）。
 */
export function exportProvidersRedactedJson(): {
  json: string;
  providerCount: number;
  modelCount: number;
} {
  const reg = getAiProviderRegistry();
  const exportable = reg.providers.filter((p) => p.baseUrl);
  const payload = {
    schema: "muxi-ai-providers-v1",
    exportedAt: new Date().toISOString(),
    note: "所有 API Key 已自动脱敏清除，导入后填入密钥即可使用。",
    routing: reg.routing,
    providers: exportable.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      chat: p.baseUrl,
      models: p.models.map((m) => ({
        id: m.id,
        alias: m.alias,
        enabled: m.enabled,
        supportsVision: m.supportsVision,
        supportsReasoning: m.supportsReasoning,
        reasoningEffort: m.reasoningEffort,
      })),
      headers: p.customHeaders && Object.fromEntries(
        Object.entries(p.customHeaders).map(([name, value]) => [
          name,
          /(auth|key|token|secret|cookie|signature)/i.test(name) ? "[REDACTED]" : value,
        ]),
      ),
      extraBody: p.extraBodyJson ? (() => { try { return JSON.parse(p.extraBodyJson); } catch { return undefined; } })() : undefined,
    })),
  };
  const modelCount = exportable.reduce((acc, p) => acc + p.models.length, 0);
  return {
    json: JSON.stringify(payload, null, 2),
    providerCount: exportable.length,
    modelCount,
  };
}
