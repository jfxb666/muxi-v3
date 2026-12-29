import {
  Check,
  Download,
  Eye,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  AiCustomModelEntryDto,
  AiModelInfoDto,
  AiModelRoutingDto,
  AiProviderConfigDto,
  AiProviderRegistryDto,
  AiTelemetrySummaryDto,
  MagpieDetectResultDto,
} from "../../../shared/duanju-ipc";
import { redactUiMessage, toSafeUiError } from "../../../shared/ui-error";
import { DisabledReasonHint } from "./GateBlockerBanner";

interface ProviderRegistryPanelProps {
  registry: AiProviderRegistryDto | null;
  onRegistryUpdated: (next: AiProviderRegistryDto) => void;
}

export function ProviderRegistryPanel({
  registry,
  onRegistryUpdated,
}: ProviderRegistryPanelProps) {
  const providers = registry?.providers ?? [];
  const routing: AiModelRoutingDto = registry?.routing ?? {
    primaryText: null,
    primaryVision: null,
    fallbackChain: [],
  };

  const [selectedId, setSelectedId] = useState<string>("");
  const [editName, setEditName] = useState("");
  const [editBaseUrl, setEditBaseUrl] = useState("");
  const [newKeyLabel, setNewKeyLabel] = useState("默认密钥");
  const [newKeySecret, setNewKeySecret] = useState("");
  const [manualModelsInput, setManualModelsInput] = useState("");
  const [headersJson, setHeadersJson] = useState("");
  const [extraBodyJson, setExtraBodyJson] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [fetchedRemote, setFetchedRemote] = useState<AiModelInfoDto[]>([]);
  const [fetchingRemote, setFetchingRemote] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Local Magpie import preview modal-in-sheet
  const [magpiePreview, setMagpiePreview] = useState<MagpieDetectResultDto | null>(null);
  const [magpieCheckedIds, setMagpieCheckedIds] = useState<string[]>([]);

  // Link / JSON import box
  const [showPayloadImport, setShowPayloadImport] = useState(false);
  const [payloadText, setPayloadText] = useState("");
  const [aiTelemetry, setAiTelemetry] = useState<AiTelemetrySummaryDto | null>(null);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const magpieHintId = useId();
  const payloadHintId = useId();
  const busyReason = busyAction ? "正在处理提供商配置，请稍候" : undefined;
  const magpieReason = busyReason ?? (magpieCheckedIds.length === 0 ? "请先勾选至少 1 个提供商" : undefined);
  const payloadReason = busyReason ?? (!payloadText.trim() ? "请先粘贴导入内容" : undefined);
  const reportError = (err: unknown) => setStatusMsg(toSafeUiError(err).safeMessage);

  const loadAiTelemetry = async () => {
    try {
      const summary = await window.muxi.getAiTelemetry({ sinceDays: 30 });
      setAiTelemetry(summary);
    } catch {
      // ignore if preload unavailable in unit smoke
    }
  };

  useEffect(() => {
    void loadAiTelemetry();
  }, []);

  useEffect(() => {
    if (!selectedId && providers.length > 0) {
      const firstConfigured = providers.find((p) => p.keys.some((k) => k.hasKey)) ?? providers[0];
      setSelectedId(firstConfigured.id);
    }
  }, [providers, selectedId]);

  const selected: AiProviderConfigDto | undefined =
    providers.find((p) => p.id === selectedId) ?? providers[0];

  useEffect(() => {
    if (!selected) return;
    setEditName(selected.name);
    setEditBaseUrl(selected.baseUrl);
    setNewKeySecret("");
    setNewKeyLabel(selected.keys.length === 0 ? "主密钥" : `备用密钥 ${selected.keys.length + 1}`);
    setHeadersJson(
      selected.customHeaders && Object.keys(selected.customHeaders).length > 0
        ? JSON.stringify(selected.customHeaders, null, 2)
        : "",
    );
    setExtraBodyJson(selected.extraBodyJson || "");
    setFetchedRemote([]);
    setRemoteSearch("");
  }, [selected?.id]);

  const handleCreateCustomProvider = async () => {
    setBusyAction(true);
    setStatusMsg(null);
    try {
      const next = await window.muxi.saveAiProvider({
        name: `自定义中转 ${providers.filter((p) => p.kind === "custom").length + 1}`,
        kind: "custom",
        baseUrl: "https://api.example.com/v1",
        models: [],
        enabled: true,
      });
      onRegistryUpdated(next);
      const created = next.providers[next.providers.length - 1];
      if (created) setSelectedId(created.id);
      setStatusMsg("已新增自定义提供商槽位，请填写接口地址、API Key 并导入模型");
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveCurrentProvider = async (overrideModels?: AiCustomModelEntryDto[]) => {
    if (!selected) return;
    setBusyAction(true);
    setStatusMsg(null);
    try {
      let parsedHeaders: Record<string, string> | undefined;
      if (headersJson.trim()) {
        try {
          parsedHeaders = JSON.parse(headersJson.trim()) as Record<string, string>;
        } catch {
          setStatusMsg("自定义 Headers 必须是合法 JSON 对象");
          return;
        }
      }

      const keysPayload = selected.keys.map((k) => ({
        id: k.id,
        label: k.label,
        enabled: k.enabled,
      }));
      if (newKeySecret.trim()) {
        keysPayload.push({
          id: undefined as unknown as string,
          label: newKeyLabel.trim() || "密钥",
          apiKey: newKeySecret.trim(),
          enabled: true,
        } as { id: string; label: string; apiKey?: string; enabled: boolean });
      }

      const next = await window.muxi.saveAiProvider({
        id: selected.id,
        name: editName.trim() || selected.name,
        kind: selected.kind,
        baseUrl: editBaseUrl.trim(),
        keys: keysPayload,
        models: overrideModels ?? selected.models,
        customHeaders: parsedHeaders,
        extraBodyJson: extraBodyJson.trim() || undefined,
        enabled: true,
      });
      onRegistryUpdated(next);
      setNewKeySecret("");
      setStatusMsg(`已保存「${editName.trim() || selected.name}」配置与密钥（DPAPI 加密）`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    if (!selected) return;
    const keysPayload = selected.keys.map((k) => ({
      id: k.id,
      label: k.label,
      apiKey: k.id === keyId ? "__CLEAR__" : undefined,
      enabled: k.enabled,
    }));
    const next = await window.muxi.saveAiProvider({
      id: selected.id,
      name: editName.trim() || selected.name,
      kind: selected.kind,
      baseUrl: editBaseUrl.trim(),
      keys: keysPayload,
      models: selected.models,
    });
    onRegistryUpdated(next);
    setStatusMsg("已移除该 API Key");
  };

  const handleDeleteProvider = async () => {
    if (!selected) return;
    const next = await window.muxi.deleteAiProvider(selected.id);
    onRegistryUpdated(next);
    setSelectedId(next.providers[0]?.id ?? "");
    setStatusMsg(selected.kind === "custom" ? `已删除自定义提供商「${selected.name}」` : `已清空「${selected.name}」密钥`);
  };

  const handleBatchAddManualModels = async () => {
    if (!selected || !manualModelsInput.trim()) return;
    const rawIds = manualModelsInput
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawIds.length === 0) return;

    const existing = new Set(selected.models.map((m) => m.id));
    const added: AiCustomModelEntryDto[] = [];
    for (const id of rawIds) {
      if (existing.has(id)) continue;
      existing.add(id);
      added.push({
        id,
        enabled: true,
        supportsVision: "auto",
        supportsReasoning: "auto",
        reasoningEffort: null,
        visionVerified: null,
      });
    }
    if (added.length === 0) {
      setStatusMsg("输入的模型均已在列表中");
      return;
    }
    await handleSaveCurrentProvider([...selected.models, ...added]);
    setManualModelsInput("");
    setStatusMsg(`已批量导入 ${added.length} 个自定义模型到「${selected.name}」`);
  };

  const handleToggleRemoteModel = async (modelId: string) => {
    if (!selected) return;
    const exists = selected.models.some((m) => m.id === modelId);
    const nextModels = exists
      ? selected.models.filter((m) => m.id !== modelId)
      : [
          ...selected.models,
          {
            id: modelId,
            enabled: true,
            supportsVision: "auto" as const,
            supportsReasoning: "auto" as const,
            reasoningEffort: null,
            visionVerified: null,
          },
        ];
    await handleSaveCurrentProvider(nextModels);
  };

  const handleCycleVisionOverride = async (modelId: string) => {
    if (!selected) return;
    const nextModels = selected.models.map((m) => {
      if (m.id !== modelId) return m;
      const nextVis: boolean | "auto" =
        m.supportsVision === "auto" ? true : m.supportsVision === true ? false : "auto";
      return { ...m, supportsVision: nextVis };
    });
    await handleSaveCurrentProvider(nextModels);
  };

  const handleRemoveModel = async (modelId: string) => {
    if (!selected) return;
    await handleSaveCurrentProvider(selected.models.filter((m) => m.id !== modelId));
  };

  const handleFetchRemoteModels = async () => {
    if (!selected) return;
    setFetchingRemote(true);
    setStatusMsg(null);
    try {
      const res = await window.muxi.fetchProviderModels({
        providerId: selected.id,
        baseUrl: editBaseUrl.trim(),
        apiKey: newKeySecret.trim() || undefined,
      });
      if (res.ok) setFetchedRemote(res.models);
      setStatusMsg(res.message);
    } finally {
      setFetchingRemote(false);
    }
  };

  const handleSetRole = async (role: "text" | "vision" | "fallback", ref: string) => {
    const nextRouting: AiModelRoutingDto = { ...routing };
    if (role === "text") nextRouting.primaryText = ref;
    else if (role === "vision") nextRouting.primaryVision = ref;
    else {
      const has = nextRouting.fallbackChain.includes(ref);
      nextRouting.fallbackChain = has
        ? nextRouting.fallbackChain.filter((x) => x !== ref)
        : [...nextRouting.fallbackChain, ref];
    }
    const next = await window.muxi.saveAiRouting(nextRouting);
    onRegistryUpdated(next);
    setStatusMsg(
      role === "text"
        ? `已将 ${ref} 设为「主文本/混剪导演模型」`
        : role === "vision"
        ? `已将 ${ref} 设为「主视觉直看模型」`
        : `已更新故障转移备用链（共 ${nextRouting.fallbackChain.length} 个备选）`,
    );
  };

  const handleTestModel = async (modelId: string) => {
    if (!selected) return;
    setBusyAction(true);
    setStatusMsg(`正在实测 ${selected.name} / ${modelId} 连通性与视觉能力…`);
    try {
      const res = await window.muxi.testAiProviderModel({
        providerId: selected.id,
        modelId,
      });
      setStatusMsg(res.message);
      const refreshed = await window.muxi.getAiProviderRegistry();
      onRegistryUpdated(refreshed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDetectLocalMagpie = async () => {
    setBusyAction(true);
    setStatusMsg(null);
    try {
      const res = await window.muxi.detectLocalMagpie();
      setMagpiePreview(res);
      setMagpieCheckedIds(res.providers.filter((p) => p.hasKey).map((p) => p.id));
      if (!res.found) setStatusMsg(res.message);
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmMagpieImport = async () => {
    if (magpieCheckedIds.length === 0) return;
    setBusyAction(true);
    try {
      const res = await window.muxi.importLocalMagpie({ providerIds: magpieCheckedIds });
      onRegistryUpdated(res.registry);
      setMagpiePreview(null);
      setStatusMsg(`已从本机 Magpie 安全导入 ${res.importedProviders} 个自定义接口与 ${res.importedModels} 个模型！`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleImportPayload = async () => {
    if (!payloadText.trim()) return;
    setBusyAction(true);
    try {
      const res = await window.muxi.importProvidersPayload(payloadText.trim());
      onRegistryUpdated(res.registry);
      if (res.ok) {
        setShowPayloadImport(false);
        setPayloadText("");
        setStatusMsg(`导入成功：新增 ${res.importedProviders} 个提供商、${res.importedModels} 个模型`);
      } else {
        setStatusMsg(res.warnings.join("；") || "导入失败");
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleExportRedactedJson = async () => {
    const res = await window.muxi.exportProvidersJson();
    try {
      await navigator.clipboard.writeText(res.json);
      setStatusMsg(`已复制脱敏配置 JSON（含 ${res.providerCount} 个接口、${res.modelCount} 个模型，绝无明文密钥）`);
    } catch {
      setPayloadText(res.json);
      setShowPayloadImport(true);
      setStatusMsg(`已生成脱敏 JSON（${res.providerCount} 个接口）`);
    }
  };

  const handleResetAiTelemetry = async () => {
    const res = await window.muxi.resetAiTelemetry();
    setStatusMsg(`已清空 ${res.cleared} 条历史 AI 调用统计记录`);
    await loadAiTelemetry();
  };

  const configuredCount = providers.filter((p) => p.keys.some((k) => k.hasKey)).length;
  const totalModels = providers.reduce((acc, p) => acc + p.models.length, 0);
  const filteredRemote = fetchedRemote.filter((m) =>
    remoteSearch.trim() ? m.id.toLowerCase().includes(remoteSearch.trim().toLowerCase()) : true,
  );

  return (
    <div className="space-y-3" data-testid="magpie-provider-panel">
      {/* Header & Magpie-style 3-way import toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 ios-squircle ios-icon-ai flex items-center justify-center">
            <Sparkles size={13} />
          </div>
          <span className="text-[12.5px] font-semibold">
            多自定义 AI 提供商 & 模型注册中心（Magpie 模式）
          </span>
          <span
            className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
            style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
          >
            {configuredCount} 接口 · {totalModels} 模型
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={busyAction}
            title={busyReason ?? "只读读取本机 ~/.config/magpie/providers.json，勾选后加密导入 MUXI"}
            onClick={() => void handleDetectLocalMagpie().catch(reportError)}
            className="ios-btn-tinted ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1"
          >
            <Download size={11} />
            <span>从本机 Magpie 导入</span>
          </button>
          <button
            type="button"
            onClick={() => setShowPayloadImport((v) => !v)}
            className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1"
          >
            <Link2 size={11} />
            <span>链接 / JSON 导入</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportRedactedJson().catch(reportError)}
            className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
          >
            <Upload size={11} />
            <span>导出脱敏 JSON</span>
          </button>
        </div>
      </div>

      {/* Local Magpie preview drawer */}
      {magpiePreview && magpiePreview.found && (
        <div
          className="ios-subcard p-3 space-y-2.5"
          style={{ border: "1px solid var(--ios-blue)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12px] font-semibold">
              探测到本机 Magpie 共 {magpiePreview.providers.length} 个 HTTP 自定义提供商（勾选导入）
            </div>
            <button
              type="button"
              onClick={() => setMagpiePreview(null)}
              className="text-[11px]"
              style={{ color: "var(--ios-label-3)" }}
            >
              取消
            </button>
          </div>
          <div className="max-h-40 overflow-y-auto ios-scroll space-y-1">
            {magpiePreview.providers.map((item) => {
              const checked = magpieCheckedIds.includes(item.id);
              return (
                <label
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11.5px] cursor-pointer"
                  style={{ background: checked ? "var(--ios-blue-tint)" : "var(--ios-card)" }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const nextChecked = e.target.checked;
                        setMagpieCheckedIds((prev) =>
                          nextChecked ? [...prev, item.id] : prev.filter((x) => x !== item.id),
                        );
                      }}
                    />
                    <span className="font-semibold truncate">{item.name}</span>
                    <span className="font-mono text-[10.5px] truncate" style={{ color: "var(--ios-label-3)" }}>
                      {item.baseUrl}
                    </span>
                  </span>
                  <span className="shrink-0 text-[10.5px]" style={{ color: "var(--ios-label-2)" }}>
                    {item.models.length} 模型 · {item.hasKey ? item.keyMasked : "无密钥"}
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <DisabledReasonHint id={magpieHintId} reason={magpieReason} />
            <button
              type="button"
              disabled={Boolean(magpieReason)}
              title={magpieReason}
              aria-describedby={magpieReason ? magpieHintId : undefined}
              onClick={() => void handleConfirmMagpieImport().catch(reportError)}
              className="ios-btn-primary ios-press px-4 py-1.5 text-[12px] font-semibold disabled:opacity-40"
            >
              确认加密导入已选 ({magpieCheckedIds.length})
            </button>
          </div>
        </div>
      )}

      {/* Link / JSON paste import box */}
      {showPayloadImport && (
        <div className="ios-subcard p-3 space-y-2">
          <div className="text-[11.5px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
            粘贴 Magpie 分享链接（`usemagpie.ai/import#...` / `magpie://import#...`）或 JSON 配置
          </div>
          <textarea
            rows={4}
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            placeholder='https://usemagpie.ai/import#name=中转站&chat=https://api.example.com/v1&key=sk-...&models=model-a,model-b  或粘贴 JSON'
            className="ios-input w-full p-2.5 text-[11.5px] font-mono select-text"
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <DisabledReasonHint id={payloadHintId} reason={payloadReason} />
            <button
              type="button"
              onClick={() => setShowPayloadImport(false)}
              className="ios-btn-glass px-3 py-1 text-[11.5px]"
            >
              收起
            </button>
            <button
              type="button"
              disabled={Boolean(payloadReason)}
              title={payloadReason}
              aria-describedby={payloadReason ? payloadHintId : undefined}
              onClick={() => void handleImportPayload().catch(reportError)}
              className="ios-btn-primary ios-press px-4 py-1 text-[11.5px] font-semibold disabled:opacity-40"
            >
              立即解析并导入
            </button>
          </div>
        </div>
      )}

      {/* Main split pane: Left providers list | Right provider & multi-model editor */}
      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-4 ios-subcard p-2 space-y-1 max-h-[460px] overflow-y-auto ios-scroll">
          <button
            type="button"
            onClick={() => void handleCreateCustomProvider().catch(reportError)}
            className="w-full ios-btn-tinted ios-press px-2.5 py-1.5 rounded-xl text-[11.5px] font-semibold flex items-center justify-center gap-1 mb-1"
          >
            <Plus size={12} />
            <span>添加自定义提供商</span>
          </button>

          {providers.map((p) => {
            const isSel = selected?.id === p.id;
            const hasKey = p.keys.some((k) => k.hasKey);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className="w-full text-left px-2.5 py-2 rounded-xl flex items-center justify-between gap-1.5 transition-all"
                style={
                  isSel
                    ? {
                        background: "var(--ios-blue-tint)",
                        color: "var(--ios-blue-text)",
                        boxShadow: "inset 0 0 0 1px var(--ios-blue)",
                      }
                    : { background: "transparent", color: "var(--ios-label)" }
                }
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ background: hasKey ? "var(--ios-green)" : "var(--ios-separator-strong)" }}
                  />
                  <span className="text-[12px] font-semibold truncate">{p.name}</span>
                </span>
                <span className="text-[10px] shrink-0 tabular-nums" style={{ color: "var(--ios-label-3)" }}>
                  {p.models.length}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right editor */}
        <div className="col-span-8 ios-subcard p-3 space-y-3 max-h-[460px] overflow-y-auto ios-scroll">
          {selected ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="提供商显示名称（如 中转1 / opc）"
                  className="ios-input flex-1 px-2.5 py-1 text-[12.5px] font-semibold select-text"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveCurrentProvider().catch(reportError)}
                  disabled={busyAction}
                  title={busyReason}
                  className="ios-btn-primary ios-press px-3 py-1 text-[11.5px] font-semibold shrink-0"
                >
                  保存此站
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteProvider().catch(reportError)}
                  className="ios-press p-1.5 rounded-lg shrink-0"
                  style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
                  title={selected.kind === "custom" ? "删除此自定义提供商" : "清除此厂商密钥"}
                >
                  <Trash2 size={12} />
                </button>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                  OpenAI 兼容接口地址（以 /v1 结尾）
                </label>
                <input
                  type="text"
                  value={editBaseUrl}
                  onChange={(e) => setEditBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="ios-input w-full px-2.5 py-1.5 text-[11.5px] font-mono select-text"
                />
              </div>

              {/* Multi-key pool */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold flex items-center gap-1" style={{ color: "var(--ios-label-2)" }}>
                  <KeyRound size={11} />
                  <span>API Key 池（支持多把 Key 备用轮换，本机 DPAPI 加密）</span>
                </div>
                {selected.keys.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selected.keys.map((k) => (
                      <span
                        key={k.id}
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px]"
                        style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                      >
                        <ShieldCheck size={10} />
                        <span>{k.label}: {k.keyMasked || "已存"}</span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteKey(k.id).catch(reportError)}
                          className="hover:opacity-70"
                          title="移除此密钥"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newKeyLabel}
                    onChange={(e) => setNewKeyLabel(e.target.value)}
                    placeholder="密钥备注"
                    className="ios-input w-24 px-2 py-1 text-[11px] select-text"
                  />
                  <input
                    type="password"
                    value={newKeySecret}
                    onChange={(e) => setNewKeySecret(e.target.value)}
                    placeholder="粘贴新的 sk-... API Key 后点「保存此站」"
                    className="ios-input flex-1 px-2.5 py-1 text-[11.5px] select-text"
                  />
                </div>
              </div>

              {/* Multi-model pool + batch manual add + remote /models fetch */}
              <div className="space-y-2 pt-1 border-t" style={{ borderColor: "var(--ios-separator)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                    已导入的自定义模型（{selected.models.length} 个）
                  </span>
                  <button
                    type="button"
                    disabled={fetchingRemote}
                    title={fetchingRemote ? "正在拉取远端模型列表，请稍候" : undefined}
                    onClick={() => void handleFetchRemoteModels().catch(reportError)}
                    className="ios-press text-[11px] font-semibold flex items-center gap-1"
                    style={{ color: "var(--ios-blue-text)" }}
                  >
                    {fetchingRemote ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                    <span>拉取远端 /models</span>
                  </button>
                </div>

                {/* Manual batch add custom models */}
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={manualModelsInput}
                    onChange={(e) => setManualModelsInput(e.target.value)}
                    placeholder="手动批量添加模型名（逗号分隔，如 gemini-3.8-flash, deepseek-v4）"
                    className="ios-input flex-1 px-2.5 py-1 text-[11px] font-mono select-text"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleBatchAddManualModels().catch(reportError);
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleBatchAddManualModels().catch(reportError)}
                    className="ios-btn-tinted ios-press px-2.5 py-1 text-[11px] font-semibold shrink-0"
                  >
                    + 添加模型
                  </button>
                </div>

                {/* Enabled models table */}
                {selected.models.length > 0 && (
                  <div className="space-y-1">
                    {selected.models.map((m) => {
                      const ref = `${selected.id}::${m.id}`;
                      const isText = routing.primaryText === ref;
                      const isVis = routing.primaryVision === ref;
                      const isFb = routing.fallbackChain.includes(ref);
                      return (
                        <div
                          key={m.id}
                          className="px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[11px]"
                          style={{ background: "var(--ios-card)", border: "1px solid var(--ios-separator)" }}
                        >
                          <span className="font-mono truncate min-w-0 flex-1" title={m.id}>
                            {m.id}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleCycleVisionOverride(m.id).catch(reportError)}
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold flex items-center gap-0.5"
                              style={
                                m.supportsVision === true || m.visionVerified === true
                                  ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                                  : { background: "var(--ios-inset)", color: "var(--ios-label-3)" }
                              }
                              title="点击切换视觉直看能力（自动/强制视觉/仅文本）"
                            >
                              <Eye size={10} />
                              <span>
                                {m.supportsVision === true
                                  ? "视觉"
                                  : m.supportsVision === false
                                  ? "纯文"
                                  : "自动"}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSetRole("text", ref).catch(reportError)}
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={
                                isText
                                  ? { background: "var(--ios-blue)", color: "#fff" }
                                  : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                              }
                            >
                              主文本
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSetRole("vision", ref).catch(reportError)}
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={
                                isVis
                                  ? { background: "var(--ios-purple)", color: "#fff" }
                                  : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                              }
                            >
                              主视觉
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSetRole("fallback", ref).catch(reportError)}
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={
                                isFb
                                  ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                                  : { background: "var(--ios-inset)", color: "var(--ios-label-3)" }
                              }
                              title="加入/移出 429 自动故障转移备用链"
                            >
                              备用
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleTestModel(m.id).catch(reportError)}
                              className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                              style={{ background: "var(--ios-inset)", color: "var(--ios-blue-text)" }}
                            >
                              测
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRemoveModel(m.id).catch(reportError)}
                              className="px-1 text-[11px]"
                              style={{ color: "var(--ios-label-3)" }}
                              title="移出此模型"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Remote fetched checklist */}
                {fetchedRemote.length > 0 && (
                  <div
                    className="rounded-xl p-2 space-y-1.5"
                    style={{ background: "var(--ios-inset)", border: "1px solid var(--ios-separator)" }}
                  >
                    <div className="relative">
                      <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2" style={{ color: "var(--ios-label-3)" }} />
                      <input
                        type="text"
                        value={remoteSearch}
                        onChange={(e) => setRemoteSearch(e.target.value)}
                        placeholder={`勾选加入模型池（共拉取 ${fetchedRemote.length} 个）…`}
                        className="ios-input w-full pl-6 pr-2 py-1 text-[11px]"
                      />
                    </div>
                    <div className="max-h-28 overflow-y-auto ios-scroll space-y-0.5">
                      {filteredRemote.slice(0, 60).map((rm) => {
                        const added = selected.models.some((x) => x.id === rm.id);
                        return (
                          <button
                            key={rm.id}
                            type="button"
                            onClick={() => void handleToggleRemoteModel(rm.id).catch(reportError)}
                            className="w-full text-left px-2 py-1 rounded-lg flex items-center justify-between text-[11px]"
                            style={{
                              background: added ? "var(--ios-blue-tint)" : "transparent",
                              color: added ? "var(--ios-blue-text)" : "var(--ios-label)",
                            }}
                          >
                            <span className="font-mono truncate flex items-center gap-1.5">
                              {added && <Check size={11} />}
                              <span>{rm.id}</span>
                            </span>
                            <span className="text-[10px] shrink-0" style={{ color: "var(--ios-label-3)" }}>
                              {rm.supportsVision ? "视觉" : "文本"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Optional Headers & Extra Body */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="text-[11px] font-medium"
                  style={{ color: "var(--ios-label-3)" }}
                >
                  {showAdvanced ? "▾ 收起高级请求参数（Headers / Extra Body）" : "▸ 展开高级请求参数（Headers / Extra Body）"}
                </button>
                {showAdvanced && (
                  <div className="grid grid-cols-2 gap-2 mt-1.5">
                    <textarea
                      rows={2}
                      value={headersJson}
                      onChange={(e) => setHeadersJson(e.target.value)}
                      placeholder='{"X-Custom-Header": "val"}'
                      className="ios-input p-2 text-[10.5px] font-mono select-text"
                    />
                    <textarea
                      rows={2}
                      value={extraBodyJson}
                      onChange={(e) => setExtraBodyJson(e.target.value)}
                      placeholder='{"reasoning_effort": "medium"}'
                      className="ios-input p-2 text-[10.5px] font-mono select-text"
                    />
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Role Routing Summary Bar */}
      <div
        className="ios-subcard px-3 py-2 text-[11px] flex flex-wrap items-center gap-x-4 gap-y-1"
        style={{ color: "var(--ios-label-2)" }}
      >
        <span>
          主文本导演：<strong className="font-mono">{routing.primaryText || "未指定（离线模式）"}</strong>
        </span>
        <span>
          主视觉直看：<strong className="font-mono">{routing.primaryVision || "跟随主文本"}</strong>
        </span>
        <span>
          故障备用链：<strong className="tabular-nums">{routing.fallbackChain.length}</strong> 个
        </span>
      </div>

      {/* Historical AI Call Reliability & Token Telemetry (Stage C) */}
      <div className="ios-subcard p-3 space-y-2 text-[11.5px]" data-testid="provider-ai-telemetry">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setTelemetryOpen((v) => !v)}
            className="font-semibold flex items-center gap-1.5 text-left"
            style={{ color: "var(--ios-label)" }}
          >
            <Sparkles size={12} style={{ color: "var(--ios-ai-text)" }} />
            <span>
              近 30 天 AI 调用成功率与 Token 统计：
              {aiTelemetry && aiTelemetry.totalCalls > 0
                ? ` 成功 ${aiTelemetry.succeededCalls}/${aiTelemetry.totalCalls} 次（${aiTelemetry.successRatePct.toFixed(1)}%）· 合计 ${aiTelemetry.totalTokens.toLocaleString()} tokens`
                : " 暂无云端调用记录"}
            </span>
          </button>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadAiTelemetry()}
              className="ios-btn-glass px-2 py-0.5 text-[10.5px] flex items-center gap-1"
            >
              <RefreshCw size={10} />
              <span>刷新</span>
            </button>
            {aiTelemetry && aiTelemetry.totalCalls > 0 && (
              <button
                type="button"
                onClick={() => void handleResetAiTelemetry().catch(reportError)}
                className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
              >
                清空统计
              </button>
            )}
          </div>
        </div>
        {telemetryOpen && aiTelemetry && aiTelemetry.totalCalls > 0 && (
          <div className="space-y-1.5 pt-1 text-[11px]" style={{ color: "var(--ios-label-2)" }}>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>Prompt: {aiTelemetry.promptTokens.toLocaleString()}</span>
              <span>Completion: {aiTelemetry.completionTokens.toLocaleString()}</span>
              <span>截断(length): {aiTelemetry.finishLengthCount}</span>
              <span>JSON自愈: {aiTelemetry.jsonRepairedCount}</span>
              <span>故障转移: {aiTelemetry.fallbackCount}</span>
              <span>均耗时: {(aiTelemetry.avgLatencyMs / 1000).toFixed(2)}s</span>
            </div>
            {aiTelemetry.byModel.length > 0 && (
              <div className="space-y-1">
                {aiTelemetry.byModel.slice(0, 6).map((m) => (
                  <div
                    key={`${m.providerName}::${m.model}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 rounded-lg"
                    style={{ background: "var(--ios-inset)" }}
                  >
                    <span className="font-mono truncate">
                      {m.providerName} / {m.model}
                    </span>
                    <span className="tabular-nums">
                      {m.succeeded}/{m.calls} ({m.successRatePct.toFixed(0)}%) ·{" "}
                      {m.totalTokens.toLocaleString()} tok · {(m.avgLatencyMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {statusMsg && (
        <div
          role="status"
          className="rounded-xl px-3 py-2 text-[11.5px] font-medium"
          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
        >
          {redactUiMessage(statusMsg)}
        </div>
      )}
    </div>
  );
}
