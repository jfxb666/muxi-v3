import { useEffect, useState } from "react";
import { Archive, CheckCircle2, Download, FolderOpen, Plus, RefreshCw, ShieldCheck, Trash2, XCircle } from "lucide-react";

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface Provider {
  id: string; display_name: string; base_url: string; default_model: string;
  hasKey: boolean; last_test_ok: number | null; enabled: number;
  input_price_per_million: number | null; output_price_per_million: number | null;
}

type ModelRole = "story_analysis" | "variant_planning" | "quality_review";

interface RoleBinding {
  providerId: string;
  model: string;
}

const ROLE_META: Array<{ key: ModelRole; label: string; description: string }> = [
  { key: "story_analysis", label: "剧情分析", description: "场景理解、剧情摘要与高光候选" },
  { key: "variant_planning", label: "方案规划", description: "片段组合、节奏与差异化成片策略" },
  { key: "quality_review", label: "质量复核", description: "成片质量与叙事完整性复核" },
];

interface ProjectOption {
  id: string;
  name: string;
}

interface BackupPreviewData {
  valid: boolean;
  projectName: string;
  counts: Record<string, number>;
  hasMedia: boolean;
  totalBytes: number;
  warning?: string;
  manifest: { createdAt: string; includeMedia: boolean };
}

interface DiagnosticsInfoData {
  generatedAt: string;
  appVersion: string;
  platform: string;
  schemaVersion: number;
  failedJobs: number;
  tableCounts: Record<string, number>;
  tools: {
    ffmpeg: { available: boolean; version: string | null };
    ffprobe: { available: boolean; version: string | null };
    whisper: { available: boolean; version: string | null };
  };
  logFiles: Array<{ name: string; bytes: number }>;
  included: string[];
  excluded: string[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function SettingsPage() {
  const [tab, setTab] = useState<"system" | "ai" | "data">("system");
  const [dbPath, setDbPath] = useState("");
  const [toolPaths, setToolPaths] = useState<{ ffmpeg: string; ffprobe: string } | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [roles, setRoles] = useState<Partial<Record<ModelRole, RoleBinding>>>({});
  const [roleMessage, setRoleMessage] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({
    displayName: "", baseUrl: "", apiKey: "", defaultModel: "", inputPrice: "", outputPrice: "",
  });
  const [priceEditId, setPriceEditId] = useState<string | null>(null);
  const [priceForm, setPriceForm] = useState({ input: "", output: "" });
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [backupDir, setBackupDir] = useState("");
  const [includeMedia, setIncludeMedia] = useState(true);
  const [backupPath, setBackupPath] = useState("");
  const [backupPreview, setBackupPreview] = useState<BackupPreviewData | null>(null);
  const [restoreDir, setRestoreDir] = useState("");
  const [operation, setOperation] = useState<string | null>(null);
  const [dataMessage, setDataMessage] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfoData | null>(null);
  const [diagnosticsDir, setDiagnosticsDir] = useState("");

  const loadProviders = async () => {
    const res = (await window.muxi.providers.list()) as IpcResult;
    if (res.ok) setProviders((res.data as Provider[]) || []);
  };

  const loadRoles = async () => {
    const entries = await Promise.all(ROLE_META.map(async ({ key }) => {
      const res = (await window.muxi.providers.getRole({ role: key })) as IpcResult;
      return [key, res.ok ? (res.data as RoleBinding | null) : null] as const;
    }));
    const next: Partial<Record<ModelRole, RoleBinding>> = {};
    for (const [key, value] of entries) {
      if (value) next[key] = value;
    }
    setRoles(next);
  };

  const loadProjects = async () => {
    const res = (await window.muxi.projects.list()) as IpcResult;
    if (!res.ok) return;
    const rows = (res.data as ProjectOption[]) || [];
    setProjects(rows);
    setSelectedProjectId((current) => current || rows[0]?.id || "");
  };

  const loadDiagnostics = async () => {
    const res = (await window.muxi.diagnostics.info()) as IpcResult;
    if (res.ok) setDiagnostics(res.data as DiagnosticsInfoData);
    else setError(res.error || "诊断信息加载失败");
  };

  useEffect(() => {
    (async () => {
      const dbRes = (await window.muxi.system.dbPath()) as IpcResult;
      if (dbRes.ok) setDbPath(dbRes.data as string);
      const toolRes = (await window.muxi.system.toolPaths()) as IpcResult;
      if (toolRes.ok) setToolPaths(toolRes.data as { ffmpeg: string; ffprobe: string });
      loadProviders();
      loadRoles();
      loadProjects();
      loadDiagnostics();
    })();
  }, []);

  const handleCreate = async () => {
    setError(null);
    const inputPrice = form.inputPrice.trim() === "" ? null : Number(form.inputPrice);
    const outputPrice = form.outputPrice.trim() === "" ? null : Number(form.outputPrice);
    if ((inputPrice !== null && !Number.isFinite(inputPrice)) || (outputPrice !== null && !Number.isFinite(outputPrice))) {
      setError("单价必须是数字，或留空");
      return;
    }
    const res = (await window.muxi.providers.create({
      displayName: form.displayName,
      baseUrl: form.baseUrl,
      apiKey: form.apiKey,
      defaultModel: form.defaultModel,
      inputPricePerMillion: inputPrice,
      outputPricePerMillion: outputPrice,
    })) as IpcResult;
    if (res.ok) {
      setShowAdd(false);
      setForm({ displayName: "", baseUrl: "", apiKey: "", defaultModel: "", inputPrice: "", outputPrice: "" });
      loadProviders();
    }
    else setError(res.error || "创建失败");
  };

  const handleSavePrices = async (providerId: string) => {
    setError(null);
    const inputPrice = priceForm.input.trim() === "" ? null : Number(priceForm.input);
    const outputPrice = priceForm.output.trim() === "" ? null : Number(priceForm.output);
    if ((inputPrice !== null && !Number.isFinite(inputPrice)) || (outputPrice !== null && !Number.isFinite(outputPrice))) {
      setError("单价必须是数字，或留空");
      return;
    }
    const res = (await window.muxi.providers.update({
      providerId,
      inputPricePerMillion: inputPrice,
      outputPricePerMillion: outputPrice,
    })) as IpcResult;
    if (!res.ok) { setError(res.error || "保存单价失败"); return; }
    setPriceEditId(null);
    loadProviders();
  };

  const handleTest = async (providerId: string) => {
    setTesting(providerId); setTestResult(null);
    const res = (await window.muxi.providers.test({ providerId })) as IpcResult;
    setTesting(null);
    const data = res.data as { ok: boolean; latencyMs: number; errorSummary?: string } | undefined;
    if (res.ok && data) setTestResult(data.ok ? `连接成功 (${data.latencyMs}ms)` : `连接失败: ${data.errorSummary}`);
    else setTestResult(res.error || "测试失败");
    loadProviders();
  };

  const handleDelete = async (providerId: string) => {
    if (!window.confirm("确定删除该 Provider 吗？")) return;
    const res = (await window.muxi.providers.delete({ providerId })) as IpcResult;
    if (!res.ok) setError(res.error || "删除失败");
    loadProviders();
  };

  const handleSetRole = async (role: ModelRole) => {
    setError(null);
    setRoleMessage(null);
    const binding = roles[role];
    if (!binding?.providerId || !binding.model.trim()) {
      setError("请选择 Provider 并填写模型 ID");
      return;
    }
    const res = (await window.muxi.providers.setRole({
      role,
      providerId: binding.providerId,
      model: binding.model.trim(),
    })) as IpcResult;
    if (!res.ok) {
      setError(res.error || "保存模型角色失败");
      return;
    }
    setRoleMessage(`${ROLE_META.find((item) => item.key === role)?.label || role} 角色已保存`);
    loadRoles();
  };

  const updateRole = (role: ModelRole, patch: Partial<RoleBinding>) => {
    setRoles((current) => ({
      ...current,
      [role]: { providerId: "", model: "", ...current[role], ...patch },
    }));
  };

  const chooseDirectory = async (setter: (value: string) => void) => {
    const res = (await window.muxi.dialog.selectDirectory()) as IpcResult;
    if (res.ok && res.data) setter(res.data as string);
  };

  const handleCreateBackup = async () => {
    setError(null);
    setDataMessage(null);
    if (!selectedProjectId) { setError("请先选择要备份的项目"); return; }
    setOperation("backup");
    const res = (await window.muxi.backup.create({ projectId: selectedProjectId, targetDir: backupDir.trim() || undefined, includeMedia })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setError(res.error || "备份失败"); return; }
    const data = res.data as { backupPath: string; manifest: { counts: Record<string, number> } };
    setBackupPath(data.backupPath);
    setDataMessage(`备份完成：${data.backupPath}`);
  };

  const handlePreviewBackup = async () => {
    setError(null);
    setDataMessage(null);
    if (!backupPath) { setError("请选择备份目录"); return; }
    setOperation("preview");
    const res = (await window.muxi.backup.preview({ backupPath })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setBackupPreview(null); setError(res.error || "备份预览失败"); return; }
    setBackupPreview(res.data as BackupPreviewData);
  };

  const handleRestoreBackup = async () => {
    setError(null);
    setDataMessage(null);
    if (!backupPreview?.valid) { setError("请先预览并通过备份校验"); return; }
    if (!window.confirm("将备份恢复为一个新项目，不会覆盖现有项目。继续吗？")) return;
    setOperation("restore");
    const res = (await window.muxi.backup.restore({ backupPath, targetDir: restoreDir.trim() || undefined })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setError(res.error || "恢复失败"); return; }
    const data = res.data as { projectName: string; rootPath: string; counts: Record<string, number> };
    setDataMessage(`已恢复项目「${data.projectName}」到 ${data.rootPath}；素材 ${data.counts.assets}，候选 ${data.counts.candidates}，渲染任务 ${data.counts.renderJobs}`);
    loadProjects();
  };

  const handleExportDiagnostics = async () => {
    setError(null);
    setDataMessage(null);
    if (!diagnosticsDir) { setError("请选择诊断包输出目录"); return; }
    setOperation("diagnostics");
    const res = (await window.muxi.diagnostics.export({ targetDir: diagnosticsDir })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setError(res.error || "诊断包导出失败"); return; }
    const data = res.data as { folderPath: string; files: string[] };
    setDataMessage(`诊断包已导出：${data.folderPath}（${data.files.length} 个文件）`);
    loadDiagnostics();
  };

  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-bold mb-4">设置</h1>
      <div className="flex gap-2 mb-6">
        <button className="px-3 py-1.5 rounded text-sm" onClick={() => setTab("system")}
          style={{ background: tab === "system" ? "var(--color-primary-strong)" : "var(--color-surface-raised)", color: tab === "system" ? "white" : "var(--color-text-muted)" }}>
          系统与存储
        </button>
        <button className="px-3 py-1.5 rounded text-sm" onClick={() => setTab("ai")}
          style={{ background: tab === "ai" ? "var(--color-primary-strong)" : "var(--color-surface-raised)", color: tab === "ai" ? "white" : "var(--color-text-muted)" }}>
          AI 模型接入
        </button>
        <button className="px-3 py-1.5 rounded text-sm" onClick={() => setTab("data")}
          style={{ background: tab === "data" ? "var(--color-primary-strong)" : "var(--color-surface-raised)", color: tab === "data" ? "white" : "var(--color-text-muted)" }}>
          备份与诊断
        </button>
      </div>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}
      {dataMessage && <div className="mb-4 px-4 py-3 rounded text-sm break-all" style={{ background: "var(--color-mint)", color: "#062a20" }}>{dataMessage}</div>}

      {tab === "ai" && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-medium">Provider 管理</h2>
            <button className="flex items-center gap-1 px-3 py-1.5 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={() => setShowAdd(true)}>
              <Plus size={13} /> 添加
            </button>
          </div>

          {showAdd && (
            <div className="mb-4 p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>名称</label>
                  <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="例如：OpenAI 兼容" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>Base URL</label>
                  <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>模型 ID</label>
                  <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.defaultModel} onChange={(e) => setForm({ ...form, defaultModel: e.target.value })} placeholder="gpt-4o-mini" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>API Key（仅存系统加密存储）</label>
                  <input type="password" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="sk-..." />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>输入单价（$ / 百万 token，可空）</label>
                  <input type="number" min={0} step="0.0001" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.inputPrice} onChange={(e) => setForm({ ...form, inputPrice: e.target.value })} placeholder="例如 2.5" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>输出单价（$ / 百万 token，可空）</label>
                  <input type="number" min={0} step="0.0001" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.outputPrice} onChange={(e) => setForm({ ...form, outputPrice: e.target.value })} placeholder="例如 10" />
                </div>
              </div>
              <div className="flex gap-2 justify-end">
                <button className="px-4 py-2 rounded text-sm" onClick={() => setShowAdd(false)} style={{ color: "var(--color-text-muted)" }}>取消</button>
                <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={handleCreate}>保存</button>
              </div>
            </div>
          )}

          {providers.length === 0 ? (
            <div className="text-center py-8 text-sm" style={{ color: "var(--color-text-muted)" }}>
              尚未配置 Provider。添加一个 OpenAI 兼容 API 以启用 AI 分析。
            </div>
          ) : (
            <div className="space-y-2">
              {providers.map((p) => (
                <div key={p.id}>
                  <div className="flex items-center justify-between px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                    <div>
                      <div className="text-sm font-medium flex items-center gap-2">
                        {p.display_name}
                        {p.hasKey
                          ? <CheckCircle2 size={13} style={{ color: "var(--color-mint)" }} />
                          : <XCircle size={13} style={{ color: "var(--color-error)" }} />}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>
                        {p.base_url} · {p.default_model}
                        {p.last_test_ok !== null && (p.last_test_ok === 1 ? " · 最近测试通过" : " · 最近测试失败")}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: "var(--color-text-muted)" }}>
                        {p.input_price_per_million === null && p.output_price_per_million === null
                          ? "未设置 API 单价"
                          : `输入 $${p.input_price_per_million ?? "—"} / 输出 $${p.output_price_per_million ?? "—"} 每百万 token`}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button className="text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                        onClick={() => {
                          setPriceEditId(priceEditId === p.id ? null : p.id);
                          setPriceForm({
                            input: p.input_price_per_million === null ? "" : String(p.input_price_per_million),
                            output: p.output_price_per_million === null ? "" : String(p.output_price_per_million),
                          });
                        }}>
                        单价
                      </button>
                      <button className="text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                        onClick={() => handleTest(p.id)} disabled={testing === p.id}>
                        {testing === p.id ? "测试中…" : "测试"}
                      </button>
                      <button className="p-1.5 rounded" style={{ color: "var(--color-error)" }} onClick={() => handleDelete(p.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  {priceEditId === p.id && (
                    <div className="mt-2 p-3 rounded-lg space-y-2" style={{ background: "var(--color-surface-raised)" }}>
                      <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                        用于请求预览与批次报表的成本估算；留空表示未知，不显示金额。
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] mb-1" style={{ color: "var(--color-text-muted)" }}>输入单价（$ / 百万 token）</label>
                          <input type="number" min={0} step="0.0001" className="w-full px-2.5 py-1.5 rounded text-xs"
                            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                            value={priceForm.input} onChange={(e) => setPriceForm({ ...priceForm, input: e.target.value })} />
                        </div>
                        <div>
                          <label className="block text-[11px] mb-1" style={{ color: "var(--color-text-muted)" }}>输出单价（$ / 百万 token）</label>
                          <input type="number" min={0} step="0.0001" className="w-full px-2.5 py-1.5 rounded text-xs"
                            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                            value={priceForm.output} onChange={(e) => setPriceForm({ ...priceForm, output: e.target.value })} />
                        </div>
                      </div>
                      <div className="flex gap-2 justify-end">
                        <button className="px-3 py-1 rounded text-xs" style={{ color: "var(--color-text-muted)" }} onClick={() => setPriceEditId(null)}>取消</button>
                        <button className="px-3 py-1 rounded text-xs text-white" style={{ background: "var(--color-primary-strong)" }} onClick={() => handleSavePrices(p.id)}>保存单价</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {testResult && <div className="mt-3 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)" }}>{testResult}</div>}

          <div className="mt-6 p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-1">模型角色分配</h2>
            <p className="text-xs mb-3" style={{ color: "var(--color-text-muted)" }}>
              每个角色可以绑定不同 Provider 与模型。未配置剧情分析角色时不能启动 AI 识别。
            </p>
            {providers.length === 0 ? (
              <div className="text-xs py-3" style={{ color: "var(--color-text-muted)" }}>先添加至少一个 Provider。</div>
            ) : (
              <div className="space-y-3">
                {ROLE_META.map((meta) => {
                  const binding = roles[meta.key];
                  return (
                    <div key={meta.key} className="grid grid-cols-[1fr_1fr_140px_auto] gap-2 items-end">
                      <div>
                        <div className="text-sm">{meta.label}</div>
                        <div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>{meta.description}</div>
                      </div>
                      <select className="px-2 py-1.5 rounded text-xs" value={binding?.providerId || ""}
                        onChange={(event) => {
                          const provider = providers.find((item) => item.id === event.target.value);
                          updateRole(meta.key, { providerId: event.target.value, model: provider?.default_model || binding?.model || "" });
                        }}
                        style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                        <option value="">选择 Provider</option>
                        {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.display_name}</option>)}
                      </select>
                      <input className="px-2 py-1.5 rounded text-xs" value={binding?.model || ""}
                        onChange={(event) => updateRole(meta.key, { model: event.target.value })}
                        placeholder="模型 ID"
                        style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
                      <button className="px-3 py-1.5 rounded text-xs text-white" onClick={() => handleSetRole(meta.key)}
                        style={{ background: binding?.providerId && binding.model.trim() ? "var(--color-primary-strong)" : "var(--color-border)" }}>
                        保存
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {roleMessage && <div className="mt-3 text-xs" style={{ color: "var(--color-mint)" }}>{roleMessage}</div>}
          </div>

          <div className="mt-6 p-4 rounded-lg text-xs" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
            <p className="mb-1 font-medium" style={{ color: "var(--color-text)" }}>隐私说明</p>
            <p>MUXI 使用你配置的 API 模型进行剧情与剪辑策略分析。默认只发送必要的文本和场景元数据；不会自动上传原始视频、音频或导出成片。API Key 通过系统加密存储保存，不写入日志、数据库明文或诊断包。</p>
          </div>
        </div>
      )}

      {tab === "data" && (
        <div className="space-y-4">
          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-medium flex items-center gap-2"><Archive size={15} /> 项目备份</h2>
              <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>备份包含数据库记录、审核与任务历史</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>项目</label>
                <select className="w-full px-3 py-2 rounded text-sm" value={selectedProjectId}
                  onChange={(event) => setSelectedProjectId(event.target.value)}
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                  {projects.length === 0 && <option value="">暂无项目</option>}
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>备份输出目录</label>
                <div className="flex gap-1">
                  <input className="flex-1 min-w-0 px-3 py-2 rounded text-xs" value={backupDir}
                    onChange={(event) => setBackupDir(event.target.value)} placeholder="留空使用默认备份目录"
                    style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
                  <button className="px-2 rounded" title="选择目录" onClick={() => chooseDirectory(setBackupDir)}
                    style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                    <FolderOpen size={14} />
                  </button>
                </div>
              </div>
            </div>
            <label className="flex items-center gap-2 mt-3 text-xs" style={{ color: "var(--color-text-muted)" }}>
              <input type="checkbox" checked={includeMedia} onChange={(event) => setIncludeMedia(event.target.checked)} />
              同时打包原始素材与证据关键帧（体积更大，恢复后可独立打开）
            </label>
            <div className="flex gap-2 mt-3">
              <button className="px-3 py-1.5 rounded text-sm text-white" disabled={operation === "backup"}
                onClick={handleCreateBackup} style={{ background: "var(--color-primary-strong)" }}>
                {operation === "backup" ? "备份中…" : "创建备份"}
              </button>
            </div>
            {backupPath && (
              <div className="mt-3 p-3 rounded text-xs break-all" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
                最近备份：{backupPath}
              </div>
            )}
          </section>

          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3 flex items-center gap-2"><RefreshCw size={15} /> 校验与恢复</h2>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>备份目录</label>
              <div className="flex gap-1">
                <input className="flex-1 min-w-0 px-3 py-2 rounded text-xs" value={backupPath}
                  onChange={(event) => { setBackupPath(event.target.value); setBackupPreview(null); }}
                  placeholder="选择包含 manifest.json 的备份目录"
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
                <button className="px-2 rounded" title="选择备份目录" onClick={() => chooseDirectory((value) => { setBackupPath(value); setBackupPreview(null); })}
                  style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                  <FolderOpen size={14} />
                </button>
                <button className="px-3 py-1 rounded text-xs" disabled={operation === "preview"} onClick={handlePreviewBackup}
                  style={{ border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                  {operation === "preview" ? "校验中…" : "校验"}
                </button>
              </div>
            </div>
            {backupPreview && (
              <div className="mt-3 p-3 rounded text-xs space-y-1" style={{ background: "var(--color-surface-raised)" }}>
                <div className={backupPreview.valid ? "" : "font-medium"} style={{ color: backupPreview.valid ? "var(--color-mint)" : "var(--color-error)" }}>
                  {backupPreview.valid ? "校验通过" : backupPreview.warning}
                </div>
                <div style={{ color: "var(--color-text-muted)" }}>
                  {backupPreview.projectName} · {formatBytes(backupPreview.totalBytes)} · {backupPreview.hasMedia ? "含媒体" : "仅元数据"}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1" style={{ color: "var(--color-text-muted)" }}>
                  <span>素材 {backupPreview.counts.assets ?? 0}</span>
                  <span>候选 {backupPreview.counts.candidates ?? 0}</span>
                  <span>证据 {backupPreview.counts.evidence ?? 0}</span>
                  <span>批次 {backupPreview.counts.batches ?? 0}</span>
                  <span>任务 {backupPreview.counts.renderJobs ?? 0}</span>
                </div>
              </div>
            )}
            <div className="mt-3">
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>恢复到新目录</label>
              <div className="flex gap-1">
                <input className="flex-1 min-w-0 px-3 py-2 rounded text-xs" value={restoreDir}
                  onChange={(event) => setRestoreDir(event.target.value)} placeholder="留空使用默认恢复目录"
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
                <button className="px-2 rounded" title="选择恢复目录" onClick={() => chooseDirectory(setRestoreDir)}
                  style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>
            <button className="mt-3 px-3 py-1.5 rounded text-sm text-white" disabled={!backupPreview?.valid || operation === "restore"}
              onClick={handleRestoreBackup} style={{ background: backupPreview?.valid ? "var(--color-primary-strong)" : "var(--color-border)" }}>
              {operation === "restore" ? "恢复中…" : "恢复为新项目"}
            </button>
            <p className="mt-2 text-xs" style={{ color: "var(--color-text-muted)" }}>
              恢复不会覆盖现有项目；未完成渲染任务会标为可重试失败，并清空断点与暂停状态。
            </p>
          </section>

          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-medium flex items-center gap-2"><ShieldCheck size={15} /> 诊断包</h2>
              <button className="text-xs px-2 py-1 rounded flex items-center gap-1" onClick={loadDiagnostics}
                style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                <RefreshCw size={12} /> 刷新
              </button>
            </div>
            {diagnostics ? (
              <div className="text-xs space-y-2">
                <div className="grid grid-cols-2 gap-2" style={{ color: "var(--color-text-muted)" }}>
                  <span>版本 {diagnostics.appVersion} · schema v{diagnostics.schemaVersion}</span>
                  <span>{diagnostics.platform}</span>
                  <span>失败任务 {diagnostics.failedJobs}</span>
                  <span>日志 {diagnostics.logFiles.length} 个</span>
                  <span>FFmpeg {diagnostics.tools.ffmpeg.available ? "可用" : "不可用"}</span>
                  <span>FFprobe {diagnostics.tools.ffprobe.available ? "可用" : "不可用"}</span>
                  <span>本地 ASR {diagnostics.tools.whisper.available ? "可用" : "不可用"}</span>
                </div>
                <div className="p-2 rounded" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
                  <div className="mb-1" style={{ color: "var(--color-text)" }}>包含</div>
                  <div>{diagnostics.included.join(" · ")}</div>
                  <div className="mt-2 mb-1" style={{ color: "var(--color-text)" }}>默认排除</div>
                  <div>{diagnostics.excluded.join(" · ")}</div>
                </div>
              </div>
            ) : <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>加载中…</div>}
            <div className="flex gap-1 mt-3">
              <input className="flex-1 min-w-0 px-3 py-2 rounded text-xs" value={diagnosticsDir}
                onChange={(event) => setDiagnosticsDir(event.target.value)} placeholder="选择诊断包输出目录"
                style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
              <button className="px-2 rounded" title="选择目录" onClick={() => chooseDirectory(setDiagnosticsDir)}
                style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                <FolderOpen size={14} />
              </button>
              <button className="px-3 rounded text-xs text-white flex items-center gap-1" disabled={operation === "diagnostics"}
                onClick={handleExportDiagnostics} style={{ background: "var(--color-primary-strong)" }}>
                <Download size={13} /> {operation === "diagnostics" ? "导出中…" : "导出"}
              </button>
            </div>
          </section>
        </div>
      )}

      {tab === "system" && (
        <div className="space-y-4">
          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3">本地存储</h2>
            <div className="text-sm space-y-1">
              <div style={{ color: "var(--color-text-muted)" }}>数据库路径</div>
              <div className="text-xs break-all" style={{ color: "var(--color-text)" }}>{dbPath || "加载中…"}</div>
            </div>
          </section>

          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3">媒体工具</h2>
            <div className="text-sm space-y-2">
              <div className="flex justify-between">
                <span style={{ color: "var(--color-text-muted)" }}>FFmpeg</span>
                <span>{toolPaths?.ffmpeg || "检测中…"}</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "var(--color-text-muted)" }}>FFprobe</span>
                <span>{toolPaths?.ffprobe || "检测中…"}</span>
              </div>
              <p className="text-xs mt-2" style={{ color: "var(--color-text-muted)" }}>
                MUXI 通过系统 PATH 或环境变量 MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 查找媒体工具。
              </p>
            </div>
          </section>

          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3">隐私与安全</h2>
            <div className="text-sm space-y-1.5" style={{ color: "var(--color-text-muted)" }}>
              <p>· 原始视频、音频和导出成片默认留在本机，不上传。</p>
              <p>· API Key 通过系统加密存储保存，不写入日志、数据库明文或诊断包。</p>
              <p>· Renderer 不直接访问文件系统或数据库，所有操作经受控 IPC。</p>
              <p>· AI 剧情理解通过「AI 模型接入」配置 Provider；每次请求前可预览发送范围。</p>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
