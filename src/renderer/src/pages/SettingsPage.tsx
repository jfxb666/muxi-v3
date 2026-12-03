import { useEffect, useState } from "react";
import {
  Archive, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Cpu, Download, FlaskConical, FolderOpen,
  Plus, RefreshCw, Settings, ShieldCheck, Trash2, Wifi, XCircle, Zap,
} from "lucide-react";
import { ConfirmDialog, ErrorBanner, formatDateTime, NoticeBanner, PageHeader, useConfirmRequest } from "../components/ui";

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface Provider {
  id: string; display_name: string; base_url: string; default_model: string;
  hasKey: boolean; last_test_ok: number | null; enabled: number;
  input_price_per_million: number | null; output_price_per_million: number | null;
  last_test_at: string | null;
}

interface ProviderModel {
  provider_id: string;
  model_id: string;
  display_name: string | null;
  source: string;
  fetched_at: string;
}

interface ConnectionResult {
  ok: boolean;
  latencyMs: number;
  httpStatus: number;
  mode: "models" | "chat";
  modelsSupported: boolean;
  modelCount?: number;
  errorCode?: string;
  errorSummary?: string;
}

interface ModelTestOutcome {
  ok: boolean;
  model: string;
  latencyMs: number;
  httpStatus: number;
  content: string;
  usage?: { promptTokens?: number; completionTokens?: number };
  jsonMode: boolean;
  errorSummary?: string;
}

interface ProviderTestRow {
  id: string;
  provider_id: string;
  model_id: string | null;
  kind: string;
  ok: number;
  latency_ms: number | null;
  http_status: number | null;
  error_code: string | null;
  error_summary: string | null;
  created_at: string;
}

type ModelRole = "story_analysis" | "variant_planning" | "quality_review";
interface RoleBinding {
  providerId: string;
  model: string;
}

interface AutoDriverConfigData {
  enabled: boolean;
  intervalMs: number;
  maxRunsPerRound: number;
  maxStagesPerRun: number;
  failureCooldownMs: number;
}

interface AutoDriverRoundData {
  roundAt: string;
  picks: Array<{ runId: string; mode: string }>;
  skipped: Array<{ runId: string; reason: string }>;
  executed: Array<{ runId: string; outcome: string; status: string; message: string }>;
}

interface AutoDriverStatusData {
  config: AutoDriverConfigData;
  timerActive: boolean;
  lastRound: AutoDriverRoundData | null;
  cooldowns: Array<{ runId: string; untilMs: number }>;
}

/** 跳过原因是内部枚举，界面上必须换成人话。 */
const AUTO_DRIVER_SKIP_LABELS: Record<string, string> = {
  finished: "工作流已结束",
  already_running: "正在被手动推进",
  stage_failed: "有失败阶段，需先重试",
  awaiting_approval: "停在高风险阶段，等你批准",
  stage_blocked: "阶段被阻止",
  no_ready_stage: "没有依赖就绪的阶段",
  cooldown: "失败后冷却中",
  round_limit: "超出本轮上限",
};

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
  warnings: string[];
  included: string[];
  excluded: string[];
}

type UpdatePhase = "disabled" | "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error";

interface UpdateStatusData {
  currentVersion: string;
  isPackaged: boolean;
  hasToken: boolean;
  phase: UpdatePhase;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  progressPercent: number | null;
  transferredBytes: number | null;
  totalBytes: number | null;
  message: string;
  error: string | null;
  canCheck: boolean;
  canDownload: boolean;
  canInstall: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function SettingsPage() {
  const { confirm, dialog } = useConfirmRequest();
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
  // B-06：备份/恢复流程的独立错误态，帮助链接指向备份恢复说明而非 Provider 连接。
  const [backupError, setBackupError] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [connectionResults, setConnectionResults] = useState<Record<string, ConnectionResult | { error: string }>>({});
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, ProviderModel[]>>({});
  const [modelsLoading, setModelsLoading] = useState<string | null>(null);
  const [modelsMessage, setModelsMessage] = useState<Record<string, string>>({});
  const [expandedProvider, setExpandedProvider] = useState<string | null>(null);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [manualModels, setManualModels] = useState<Record<string, string>>({});
  const [roleTestModel, setRoleTestModel] = useState<Partial<Record<ModelRole, string>>>({});
  const [providerModelChoice, setProviderModelChoice] = useState<Record<string, string>>({});
  const [modelTests, setModelTests] = useState<Record<string, ModelTestOutcome | { error: string }>>({});
  const [testingModel, setTestingModel] = useState<string | null>(null);
  const [jsonMode, setJsonMode] = useState(false);
  const [testHistory, setTestHistory] = useState<Record<string, ProviderTestRow[]>>({});
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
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
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusData | null>(null);
  const [updateToken, setUpdateToken] = useState("");
  const [updateBusy, setUpdateBusy] = useState<string | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [autoDriver, setAutoDriver] = useState<AutoDriverStatusData | null>(null);
  const [autoDriverBusy, setAutoDriverBusy] = useState(false);
  const [autoDriverMessage, setAutoDriverMessage] = useState<string | null>(null);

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

  const loadUpdateStatus = async () => {
    const res = (await window.muxi.update.status()) as IpcResult;
    if (res.ok) setUpdateStatus(res.data as UpdateStatusData);
    else setUpdateError(res.error || "更新状态读取失败");
  };

  const loadAutoDriver = async () => {
    const res = (await window.muxi.workflowAuto.status()) as IpcResult;
    if (res.ok) setAutoDriver(res.data as AutoDriverStatusData);
    else setError(res.error || "自动调度状态读取失败");
  };

  const updateAutoDriver = async (patch: Partial<AutoDriverConfigData>) => {
    setAutoDriverBusy(true);
    setAutoDriverMessage(null);
    try {
      const res = (await window.muxi.workflowAuto.update(patch)) as IpcResult;
      if (!res.ok) throw new Error(res.error || "自动调度设置保存失败");
      const data = res.data as { config: AutoDriverConfigData; timerActive: boolean };
      setAutoDriver((current) => (current
        ? { ...current, config: data.config, timerActive: data.timerActive }
        : { config: data.config, timerActive: data.timerActive, lastRound: null, cooldowns: [] }));
      setAutoDriverMessage(data.config.enabled
        ? "已开启：高风险阶段仍会停下等确认，出现失败阶段会立即停止并冷却。"
        : "已关闭：不会自动推进；重启后工作流停在上次阶段，需要手动「继续调度」。");
    } catch (cause) {
      setAutoDriverMessage(cause instanceof Error ? cause.message : "自动调度设置保存失败");
    } finally {
      setAutoDriverBusy(false);
    }
  };

  const runAutoDriverOnce = async () => {
    setAutoDriverBusy(true);
    setAutoDriverMessage(null);
    try {
      const res = (await window.muxi.workflowAuto.runOnce()) as IpcResult;
      if (!res.ok) throw new Error(res.error || "手动推进失败");
      const round = res.data as AutoDriverRoundData | null;
      if (!round) {
        setAutoDriverMessage("已有一轮推进正在进行，请稍后刷新状态。");
      } else if (round.executed.length === 0) {
        const reasons = [...new Set(round.skipped.map((item) => item.reason))]
          .map((reason) => AUTO_DRIVER_SKIP_LABELS[reason] ?? reason);
        setAutoDriverMessage(reasons.length > 0
          ? `本轮没有可推进的工作流（原因：${reasons.join("、")}）。`
          : "本轮没有可推进的工作流。");
      } else {
        setAutoDriverMessage(`本轮推进了 ${round.executed.length} 个工作流：${round.executed.map((item) => item.message).join("；")}`);
      }
      await loadAutoDriver();
    } catch (cause) {
      setAutoDriverMessage(cause instanceof Error ? cause.message : "手动推进失败");
    } finally {
      setAutoDriverBusy(false);
    }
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
      loadUpdateStatus();
      loadAutoDriver();
    })();
  }, []);

  useEffect(() => {
    if (!updateStatus) return;
    if (updateStatus.phase !== "checking" && updateStatus.phase !== "downloading") return;
    const timer = setInterval(() => { void loadUpdateStatus(); }, 1200);
    return () => clearInterval(timer);
  }, [updateStatus?.phase]);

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
      const created = res.data as { id?: string } | undefined;
      setForm({ displayName: "", baseUrl: "", apiKey: "", defaultModel: "", inputPrice: "", outputPrice: "" });
      if (created?.id) {
        setJustAddedId(created.id);
      } else {
        setShowAdd(false);
      }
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
    const data = res.data as ConnectionResult | undefined;
    if (res.ok && data) {
      setConnectionResults((current) => ({ ...current, [providerId]: data }));
      setTestResult(data.ok
        ? `连接成功 · ${data.mode === "models" ? `模型列表可用（${data.modelCount ?? 0} 个）` : "聊天接口可用"} · ${data.latencyMs}ms`
        : `连接失败：${data.errorSummary || data.errorCode || "未知错误"}`);
    } else {
      setConnectionResults((current) => ({ ...current, [providerId]: { error: res.error || "测试失败" } }));
      setTestResult(res.error || "测试失败");
    }
    loadProviders();
  };

  const loadTestHistory = async (providerId: string) => {
    const res = (await window.muxi.providers.tests({ providerId })) as IpcResult;
    if (res.ok) setTestHistory((current) => ({ ...current, [providerId]: (res.data as ProviderTestRow[]) || [] }));
  };

  const loadModels = async (providerId: string, refresh: boolean) => {
    if (refresh) { setModelsLoading(providerId); setModelsMessage((current) => ({ ...current, [providerId]: "" })); }
    const res = (await window.muxi.providers.models({ providerId, refresh })) as IpcResult;
    if (refresh) setModelsLoading(null);
    if (!res.ok) {
      setModelsMessage((current) => ({ ...current, [providerId]: res.error || "获取模型失败" }));
      return;
    }
    const data = res.data as {
      ok?: boolean; models?: Array<{ id: string; name: string }>; stored?: ProviderModel[];
      modelsSupported?: boolean; errorSummary?: string; errorCode?: string;
    };
    setModelsByProvider((current) => ({ ...current, [providerId]: data.stored ?? [] }));
    if (refresh) {
      setModelsMessage((current) => ({
        ...current,
        [providerId]: data.ok
          ? `已获取 ${data.models?.length ?? 0} 个模型`
          : data.errorCode === "endpoint_unsupported"
          ? "该 Provider 不支持 /models，请手动输入模型 ID"
          : `获取失败：${data.errorSummary || data.errorCode || "未知错误"}`,
      }));
    }
  };

  const handleAddManualModel = async (providerId: string) => {
    const modelId = (manualModels[providerId] || "").trim();
    if (!modelId) return;
    const res = (await window.muxi.providers.addModel({ providerId, modelId })) as IpcResult;
    if (!res.ok) {
      setModelsMessage((current) => ({ ...current, [providerId]: res.error || "添加失败" }));
      return;
    }
    setManualModels((current) => ({ ...current, [providerId]: "" }));
    await loadModels(providerId, false);
  };

  const handleTestModel = async (key: string, providerId: string, modelId: string) => {
    if (!providerId || !modelId.trim()) {
      setModelTests((current) => ({ ...current, [key]: { error: "请先选择 Provider 与模型" } }));
      return;
    }
    setTestingModel(key);
    const res = (await window.muxi.providers.testModel({ providerId, modelId: modelId.trim(), jsonMode })) as IpcResult;
    setTestingModel(null);
    if (res.ok) setModelTests((current) => ({ ...current, [key]: res.data as ModelTestOutcome }));
    else setModelTests((current) => ({ ...current, [key]: { error: res.error || "模型测试失败" } }));
    loadProviders();
  };

  // C-01：删除 Provider 改用共享 ConfirmDialog（原 window.confirm）。取消无副作用。
  const [providerDeleteConfirm, setProviderDeleteConfirm] = useState<{ providerId: string; name: string } | null>(null);
  const [providerDeleteBusy, setProviderDeleteBusy] = useState(false);

  const requestDeleteProvider = (providerId: string) => {
    const provider = providers.find((item) => item.id === providerId);
    setError(null);
    setProviderDeleteConfirm({ providerId, name: provider?.display_name || providerId.slice(0, 8) });
    setProviderDeleteBusy(false);
  };

  const handleDelete = async (providerId: string) => {
    if (providerDeleteBusy) return;
    setProviderDeleteBusy(true);
    const res = (await window.muxi.providers.delete({ providerId })) as IpcResult;
    setProviderDeleteBusy(false);
    setProviderDeleteConfirm(null);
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
    setBackupError(null);
    setDataMessage(null);
    if (!selectedProjectId) { setBackupError("请先选择要备份的项目"); return; }
    setOperation("backup");
    const res = (await window.muxi.backup.create({ projectId: selectedProjectId, targetDir: backupDir.trim() || undefined, includeMedia })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setBackupError(res.error || "备份失败"); return; }
    const data = res.data as { backupPath: string; manifest: { counts: Record<string, number> } };
    setBackupPath(data.backupPath);
    setDataMessage(`备份完成：${data.backupPath}`);
  };

  const handlePreviewBackup = async () => {
    setError(null);
    setBackupError(null);
    setDataMessage(null);
    if (!backupPath) { setBackupError("请选择备份目录"); return; }
    setOperation("preview");
    const res = (await window.muxi.backup.preview({ backupPath })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setBackupPreview(null); setBackupError(res.error || "备份预览失败"); return; }
    setBackupPreview(res.data as BackupPreviewData);
  };

  const restoreBackup = async () => {
    setOperation("restore");
    const res = (await window.muxi.backup.restore({ backupPath, targetDir: restoreDir.trim() || undefined })) as IpcResult;
    setOperation(null);
    if (!res.ok) { setBackupError(res.error || "恢复失败"); return; }
    const data = res.data as { projectName: string; rootPath: string; counts: Record<string, number> };
    setDataMessage(`已恢复项目「${data.projectName}」到 ${data.rootPath}；素材 ${data.counts.assets}，候选 ${data.counts.candidates}，渲染任务 ${data.counts.renderJobs}`);
    loadProjects();
  };

  // C-01：恢复备份前用共享确认弹窗（原 window.confirm），取消无副作用。
  const handleRestoreBackup = () => {
    setError(null);
    setBackupError(null);
    setDataMessage(null);
    if (!backupPreview?.valid) { setBackupError("请先预览并通过备份校验"); return; }
    confirm({
      title: "恢复备份",
      confirmLabel: "恢复为新项目",
      description: "将备份恢复为一个新项目，不会覆盖现有项目。",
      run: restoreBackup,
    });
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

  const handleSaveUpdateToken = async () => {
    setUpdateError(null);
    setUpdateMessage(null);
    const token = updateToken.trim();
    if (token.length < 20) { setUpdateError("GitHub Token 长度不正确，请粘贴完整 Token。"); return; }
    setUpdateBusy("token");
    const res = (await window.muxi.update.setToken({ token })) as IpcResult;
    setUpdateBusy(null);
    if (!res.ok) { setUpdateError(res.error || "Token 保存失败"); return; }
    setUpdateStatus(res.data as UpdateStatusData);
    setUpdateToken("");
    setUpdateMessage("Token 已加密保存到本机，可用于检查私有仓库更新。");
  };

  const handleClearUpdateToken = async () => {
    setUpdateError(null);
    setUpdateMessage(null);
    setUpdateBusy("token");
    const res = (await window.muxi.update.clearToken()) as IpcResult;
    setUpdateBusy(null);
    if (!res.ok) { setUpdateError(res.error || "Token 清除失败"); return; }
    setUpdateStatus(res.data as UpdateStatusData);
    setUpdateMessage("已清除本机保存的 GitHub Token。");
  };

  const handleCheckUpdate = async () => {
    setUpdateError(null);
    setUpdateMessage(null);
    setUpdateBusy("check");
    const res = (await window.muxi.update.check()) as IpcResult;
    setUpdateBusy(null);
    if (!res.ok) { setUpdateError(res.error || "检查更新失败"); return; }
    const data = res.data as UpdateStatusData;
    setUpdateStatus(data);
    if (data.phase === "error" && data.error) setUpdateError(data.error);
  };

  const handleDownloadUpdate = async () => {
    setUpdateError(null);
    setUpdateMessage(null);
    setUpdateBusy("download");
    const res = (await window.muxi.update.download()) as IpcResult;
    setUpdateBusy(null);
    if (!res.ok) { setUpdateError(res.error || "下载更新失败"); return; }
    const data = res.data as UpdateStatusData;
    setUpdateStatus(data);
    if (data.phase === "error" && data.error) setUpdateError(data.error);
  };

  const installUpdate = async () => {
    setUpdateBusy("install");
    const res = (await window.muxi.update.install()) as IpcResult;
    setUpdateBusy(null);
    if (!res.ok) { setUpdateError(res.error || "启动安装失败"); return; }
    setUpdateStatus(res.data as UpdateStatusData);
    setUpdateMessage("安装程序正在启动，应用即将退出。");
  };

  const handleInstallUpdate = () => {
    setUpdateError(null);
    setUpdateMessage(null);
    confirm({
      title: "安装更新",
      confirmLabel: "启动安装程序",
      tone: "primary",
      description: "安装更新会关闭当前应用并启动安装程序。",
      run: installUpdate,
    });
  };

  const renderProviderVerification = (providerId: string, testidSuffix = "") => (
    <div className="mt-2 p-3 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
      <div className="flex items-center gap-2 text-xs">
        <Wifi size={13} style={{ color: "var(--color-mint)" }} />
        <span style={{ color: "var(--color-text-muted)" }}>连接测试</span>
        {connectionResults[providerId] && "error" in connectionResults[providerId] ? (
          <span style={{ color: "var(--color-error)" }}>{(connectionResults[providerId] as { error: string }).error}</span>
        ) : connectionResults[providerId] ? (
          <span data-testid={`provider-connection-result-${providerId}${testidSuffix}`} style={{ color: (connectionResults[providerId] as ConnectionResult).ok ? "var(--color-mint)" : "var(--color-error)" }}>
            {(connectionResults[providerId] as ConnectionResult).ok
              ? `通过 · ${(connectionResults[providerId] as ConnectionResult).mode === "models" ? "模型列表" : "聊天接口"} · ${(connectionResults[providerId] as ConnectionResult).latencyMs}ms`
              : (connectionResults[providerId] as ConnectionResult).errorSummary || "失败"}
          </span>
        ) : <span style={{ color: "var(--color-text-muted)" }}>尚未执行</span>}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2 items-end">
        <div>
          <label className="block text-[11px] mb-1" style={{ color: "var(--color-text-muted)" }}>模型列表</label>
          <select
            data-testid={`provider-model-select-${providerId}${testidSuffix}`}
            className="w-full px-2.5 py-1.5 rounded text-xs"
            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
            value={providerModelChoice[providerId] || ""}
            onChange={(event) => setProviderModelChoice((current) => ({ ...current, [providerId]: event.target.value }))}
          >
            <option value="">选择模型进行推理测试</option>
            {(modelsByProvider[providerId] || []).map((model) => (
              <option key={model.model_id} value={model.model_id}>
                {model.model_id}{model.source === "manual" ? "（手动）" : ""}
              </option>
            ))}
          </select>
        </div>
        <button data-testid={`provider-test-model-${providerId}${testidSuffix}`} className="flex items-center gap-1 px-3 py-1.5 rounded text-xs text-white" style={{ background: "var(--color-primary-strong)" }}
          onClick={() => handleTestModel(`provider:${providerId}`, providerId, providerModelChoice[providerId] || "")}
          disabled={testingModel === `provider:${providerId}`}>
          <FlaskConical size={12} /> {testingModel === `provider:${providerId}` ? "推理中…" : "测试模型"}
        </button>
        <button className="px-2.5 py-1.5 rounded text-xs" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
          onClick={() => void loadModels(providerId, true)} disabled={modelsLoading === providerId}>
          <RefreshCw size={12} />
        </button>
      </div>
      <label className="flex items-center gap-2 text-[11px] cursor-pointer" style={{ color: "var(--color-text-muted)" }}>
        <input type="checkbox" checked={jsonMode} onChange={(event) => setJsonMode(event.target.checked)} />
        使用 JSON 结构化输出测试（模型不支持时会明确报错）
      </label>
      {modelsMessage[providerId] && (
        <div className="text-[11px]" style={{ color: modelsMessage[providerId].startsWith("已获取") ? "var(--color-mint)" : "var(--color-warning)" }}>
          {modelsMessage[providerId]}
        </div>
      )}
      <div className="flex gap-2">
        <input
          className="flex-1 px-2.5 py-1.5 rounded text-xs"
          style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
          placeholder="模型不在列表中？手动输入模型 ID"
          value={manualModels[providerId] || ""}
          onChange={(event) => setManualModels((current) => ({ ...current, [providerId]: event.target.value }))}
        />
        <button className="px-3 py-1.5 rounded text-xs" style={{ border: "1px solid var(--color-border)", color: "var(--color-text)" }}
          onClick={() => handleAddManualModel(providerId)}>添加</button>
      </div>
      {modelTests[`provider:${providerId}`] && ("error" in modelTests[`provider:${providerId}`]! ? (
        <div data-testid={`provider-model-result-${providerId}${testidSuffix}`} className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-surface)", color: "var(--color-error)" }}>
          {(modelTests[`provider:${providerId}`] as { error: string }).error}
        </div>
      ) : (
        <div data-testid={`provider-model-result-${providerId}${testidSuffix}`} className="px-3 py-2 rounded text-xs space-y-1" style={{ background: "var(--color-surface)" }}>
          {(() => {
            const outcome = modelTests[`provider:${providerId}`] as ModelTestOutcome;
            return (
              <>
                <div style={{ color: outcome.ok ? "var(--color-mint)" : "var(--color-error)" }}>
                  {outcome.ok ? "推理成功" : "推理失败"} · {outcome.model} · {outcome.latencyMs}ms · HTTP {outcome.httpStatus}
                  {outcome.usage?.promptTokens !== undefined ? ` · ${outcome.usage.promptTokens}/${outcome.usage.completionTokens ?? 0} tokens` : ""}
                </div>
                {outcome.content && <div className="break-all" style={{ color: "var(--color-text-muted)" }}>返回：{outcome.content}</div>}
                {outcome.errorSummary && <div style={{ color: "var(--color-error)" }}>{outcome.errorSummary}</div>}
              </>
            );
          })()}
        </div>
      ))}
    </div>
  );

  return (
    <div className="mui-page max-w-4xl mx-auto">
      <PageHeader
        eyebrow="应用配置"
        icon={Settings}
        title="设置"
        subtitle="系统与存储、AI 模型接入、备份与诊断。所有配置都保存在本机。"
        helpArticleId="settings-guide"
      />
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

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="troubleshooting-provider-connection">{error}</ErrorBanner>}
      {backupError && <ErrorBanner onClose={() => setBackupError(null)} helpArticleId="settings-guide">{backupError}</ErrorBanner>}
      {dataMessage && <NoticeBanner><span className="break-all">{dataMessage}</span></NoticeBanner>}

      {tab === "ai" && (
        <div>
          <div className="mb-4 p-3 rounded-lg" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
            <div className="text-xs font-medium mb-2" style={{ color: "var(--color-text)" }}>配置步骤</div>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-[11px]">
              {["添加 Provider", "获取模型", "测试连接", "测试推理", "分配模型角色"].map((step, index) => (
                <span key={step} className="inline-flex items-center gap-1.5">
                  {index > 0 && <ChevronRight size={11} style={{ color: "var(--color-text-dim)" }} aria-hidden="true" />}
                  <span className="inline-flex items-center gap-1">
                    <span className="w-4 h-4 rounded-full grid place-items-center text-[9px] font-semibold flex-shrink-0"
                      style={{ background: "var(--step-dot-bg)", color: "var(--color-primary-soft)", border: "1px solid var(--step-dot-border)" }}>
                      {index + 1}
                    </span>
                    <span style={{ color: "var(--color-text-muted)" }}>{step}</span>
                  </span>
                </span>
              ))}
            </div>
            <p className="text-[10px] mt-2" style={{ color: "var(--color-text-dim)" }}>
              未配置剧情分析角色时不能启动 AI 识别；手工剪辑与本地渲染不依赖云端模型。
            </p>
          </div>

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
                  <input data-testid="provider-name" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="例如：OpenAI 兼容" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>Base URL</label>
                  <input data-testid="provider-base-url" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>模型 ID</label>
                  <input data-testid="provider-model-id" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.defaultModel} onChange={(e) => setForm({ ...form, defaultModel: e.target.value })} placeholder="gpt-4o-mini" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>API Key（仅存系统加密存储）</label>
                  <input data-testid="provider-api-key" type="password" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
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
                <button className="px-4 py-2 rounded text-sm" onClick={() => { setShowAdd(false); setJustAddedId(null); }} style={{ color: "var(--color-text-muted)" }}>取消</button>
                <button data-testid="provider-save" className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={handleCreate}>保存</button>
              </div>
              {justAddedId && (
                <div className="pt-1 space-y-2">
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                    已保存。可以立即获取模型列表、测试连接，并对单个模型做真实推理验证。
                  </div>
                  {renderProviderVerification(justAddedId, "-new")}
                  <div className="flex gap-2 justify-end">
                    <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }}
                      onClick={() => { setShowAdd(false); setJustAddedId(null); }}>完成</button>
                  </div>
                </div>
              )}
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
                  <div data-testid={`provider-row-${p.id}`} className="flex items-center justify-between px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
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
                      <button className="text-xs px-2 py-1 rounded flex items-center gap-1" style={{ border: "1px solid var(--color-primary)", color: "var(--color-primary)" }}
                        onClick={() => { void loadModels(p.id, true); setExpandedProvider(p.id); setJustAddedId(null); }}
                        disabled={modelsLoading === p.id}>
                        <Cpu size={12} /> {modelsLoading === p.id ? "获取中…" : "获取模型"}
                      </button>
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
                        {testing === p.id ? "测试中…" : "测试连接"}
                      </button>
                      <button className="p-1.5 rounded" style={{ color: "var(--color-text-muted)" }}
                        onClick={() => {
                          const next = expandedProvider === p.id ? null : p.id;
                          setExpandedProvider(next);
                          setJustAddedId(null);
                          if (next) void loadModels(p.id, false);
                        }} title="模型与推理测试">
                        {expandedProvider === p.id ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                      <button className="p-1.5 rounded" style={{ color: "var(--color-error)" }} onClick={() => requestDeleteProvider(p.id)} data-testid="provider-delete">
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
                  {expandedProvider === p.id && (
                    <>
                      {renderProviderVerification(p.id)}
                      <div className="mt-2">
                        <button
                          className="text-xs px-2 py-1 rounded flex items-center gap-1"
                          data-testid={`provider-history-${p.id}`}
                          aria-expanded={historyOpenId === p.id}
                          style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                          onClick={() => {
                            const next = historyOpenId === p.id ? null : p.id;
                            setHistoryOpenId(next);
                            if (next) void loadTestHistory(p.id);
                          }}
                        >
                          测试历史 {historyOpenId === p.id ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                        </button>
                        {historyOpenId === p.id && (
                          <div className="mt-2 p-3 rounded-lg space-y-1.5" style={{ background: "var(--color-surface-raised)" }}>
                            {(testHistory[p.id] || []).length === 0 ? (
                              <div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                                暂无测试记录。执行「测试连接」或「测试模型」后会保留真实结果（最近 20 条）。
                              </div>
                            ) : testHistory[p.id].slice(0, 5).map((row) => (
                              <div key={row.id} className="flex items-center gap-2 text-[11px]">
                                <span className="flex-shrink-0" style={{ color: row.ok ? "var(--color-mint)" : "var(--color-error)" }}>
                                  {row.ok ? "✓" : "✗"}
                                </span>
                                <span className="flex-shrink-0" style={{ color: "var(--color-text-muted)" }}>
                                  {row.kind === "connection" ? "连接测试" : "模型推理"}{row.model_id ? ` · ${row.model_id}` : ""}
                                </span>
                                <span className="flex-shrink-0" style={{ color: "var(--color-text-dim)" }}>
                                  {row.latency_ms !== null ? `${row.latency_ms}ms` : ""}{row.http_status !== null ? ` · HTTP ${row.http_status}` : ""}
                                </span>
                                {row.error_summary && (
                                  <span className="truncate min-w-0 flex-1" style={{ color: "var(--color-error)" }} title={row.error_summary}>
                                    {row.error_summary}
                                  </span>
                                )}
                                <span className="ml-auto flex-shrink-0" style={{ color: "var(--color-text-dim)" }}>
                                  {formatDateTime(row.created_at)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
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
                  const models = binding?.providerId ? modelsByProvider[binding.providerId] || [] : [];
                  const outcome = modelTests[meta.key];
                  return (
                    <div key={meta.key} className="rounded-lg p-2.5" style={{ background: "var(--color-surface-raised)" }}>
                      <div className="mui-settings-budget-row grid grid-cols-[160px_180px_1fr_auto_auto] gap-2 items-end">
                        <div className="mui-settings-budget-label">
                          <div className="text-sm">{meta.label}
                            {/* 方案规划/质量复核当前没有生产消费链路（只有 story_analysis 被 AI 调用消费），如实标注为预留。 */}
                            {meta.key !== "story_analysis" && (
                              <span className="ml-1.5 text-[9px] px-1.5 py-0.5 rounded-full align-middle"
                                style={{ border: "1px solid var(--color-border-strong)", color: "var(--color-text-dim)" }}>
                                预留
                              </span>
                            )}
                          </div>
                          <div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>{meta.description}</div>
                        </div>
                        <select data-testid={`role-provider-${meta.key}`} className="px-2 py-1.5 rounded text-xs" value={binding?.providerId || ""}
                          onChange={(event) => {
                            const provider = providers.find((item) => item.id === event.target.value);
                            updateRole(meta.key, { providerId: event.target.value, model: provider?.default_model || "" });
                            if (event.target.value) void loadModels(event.target.value, false);
                          }}
                          style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                          <option value="">选择 Provider</option>
                          {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.display_name}</option>)}
                        </select>
                        <div className="flex gap-1">
                          {models.length > 0 && (
                            <select data-testid={`role-model-select-${meta.key}`} className="min-w-0 flex-1 px-2 py-1.5 rounded text-xs"
                              value={models.some((model) => model.model_id === binding?.model) ? binding?.model : ""}
                              onChange={(event) => { if (event.target.value) updateRole(meta.key, { model: event.target.value }); }}
                              style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                              <option value="">选择已获取模型</option>
                              {models.map((model) => <option key={model.model_id} value={model.model_id}>{model.model_id}</option>)}
                            </select>
                          )}
                          <input className="min-w-0 flex-1 px-2 py-1.5 rounded text-xs" value={binding?.model || ""}
                            onChange={(event) => updateRole(meta.key, { model: event.target.value })}
                            placeholder="模型 ID"
                            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
                        </div>
                        <button className="flex items-center gap-1 px-2 py-1.5 rounded text-xs"
                          style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                          onClick={() => handleTestModel(meta.key, binding?.providerId || "", binding?.model || "")}
                          disabled={testingModel === meta.key}>
                          <FlaskConical size={12} /> {testingModel === meta.key ? "推理中…" : "测试模型"}
                        </button>
                        <button data-testid={`role-save-${meta.key}`} className="px-3 py-1.5 rounded text-xs text-white" onClick={() => handleSetRole(meta.key)}
                          style={{ background: binding?.providerId && binding.model?.trim() ? "var(--color-primary-strong)" : "var(--color-border)" }}>
                          保存
                        </button>
                      </div>
                      {outcome && ("error" in outcome ? (
                        <div className="mt-1.5 text-[11px]" style={{ color: "var(--color-error)" }}>{outcome.error}</div>
                      ) : (
                        <div className="mt-1.5 text-[11px]" style={{ color: outcome.ok ? "var(--color-mint)" : "var(--color-error)" }}>
                          {outcome.ok ? "推理通过" : "推理失败"} · {outcome.model} · {outcome.latencyMs}ms
                          {outcome.content ? ` · ${outcome.content.slice(0, 80)}` : ""}
                          {outcome.errorSummary ? ` · ${outcome.errorSummary}` : ""}
                        </div>
                      ))}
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
                {(diagnostics.warnings ?? []).length > 0 && (
                  <div className="p-2 rounded space-y-1" style={{ background: "var(--color-surface-raised)", color: "var(--color-error)" }}>
                    <div className="font-medium">注意</div>
                    {(diagnostics.warnings ?? []).map((warning, index) => (
                      <div key={index}>{warning}</div>
                    ))}
                  </div>
                )}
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
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-medium flex items-center gap-2"><Download size={15} /> 应用更新</h2>
              <span className="text-xs" style={{
                color: updateStatus?.phase === "error" ? "var(--color-error)"
                  : updateStatus?.phase === "available" || updateStatus?.phase === "downloaded" ? "var(--color-mint)"
                    : updateStatus?.phase === "checking" || updateStatus?.phase === "downloading" ? "var(--color-primary)"
                      : "var(--color-text-muted)",
              }}>
                {updateStatus?.phase === "disabled" ? "开发模式"
                  : updateStatus?.phase === "idle" ? "待检查"
                    : updateStatus?.phase === "checking" ? "检查中"
                      : updateStatus?.phase === "available" ? "有可用更新"
                        : updateStatus?.phase === "not-available" ? "已是最新"
                          : updateStatus?.phase === "downloading" ? "下载中"
                            : updateStatus?.phase === "downloaded" ? "待安装"
                              : updateStatus?.phase === "error" ? "更新失败" : "读取中"}
              </span>
            </div>
            {updateStatus ? (
              <>
                <div className="text-sm space-y-1">
                  <div className="flex justify-between gap-3">
                    <span style={{ color: "var(--color-text-muted)" }}>当前版本</span>
                    <span>v{updateStatus.currentVersion}{updateStatus.isPackaged ? "" : " · 开发模式"}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span style={{ color: "var(--color-text-muted)" }}>更新源</span>
                    <span className="text-xs text-right break-all">github.com/jfxb666/muxi-v3（私有仓库）</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span style={{ color: "var(--color-text-muted)" }}>GitHub Token</span>
                    <span style={{ color: updateStatus.hasToken ? "var(--color-mint)" : "var(--color-warning)" }}>
                      {updateStatus.hasToken ? "已配置" : "未配置"}
                    </span>
                  </div>
                </div>

                <div data-testid="update-status" className="mt-3 px-3 py-2 rounded text-xs"
                  style={{ background: "var(--color-surface-raised)", color: updateStatus.phase === "error" ? "var(--color-error)" : "var(--color-text-muted)" }}>
                  {updateStatus.message}
                  {updateStatus.availableVersion && updateStatus.phase !== "not-available" ? ` 目标版本 v${updateStatus.availableVersion}` : ""}
                </div>

                {updateStatus.phase === "downloading" && (
                  <div className="mt-2">
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--color-border)" }}>
                      <div style={{ width: `${Math.max(0, Math.min(100, updateStatus.progressPercent ?? 0))}%`, height: "100%", background: "var(--color-primary-strong)", transition: "width 200ms ease" }} />
                    </div>
                    <div className="text-[11px] mt-1" style={{ color: "var(--color-text-muted)" }}>
                      {updateStatus.progressPercent === null ? "正在下载…" : `${Math.round(updateStatus.progressPercent)}%`}
                      {updateStatus.transferredBytes !== null && updateStatus.totalBytes !== null
                        ? ` · ${formatBytes(updateStatus.transferredBytes)} / ${formatBytes(updateStatus.totalBytes)}` : ""}
                    </div>
                  </div>
                )}

                {updateStatus.releaseNotes && updateStatus.phase !== "not-available" && (
                  <div className="mt-2 px-3 py-2 rounded text-xs whitespace-pre-wrap max-h-32 overflow-auto"
                    style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
                    {updateStatus.releaseNotes}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 mt-3">
                  <button data-testid="update-check" className="px-3 py-1.5 rounded text-sm flex items-center gap-1"
                    disabled={!updateStatus.canCheck || updateBusy !== null} onClick={handleCheckUpdate}
                    style={{ border: "1px solid var(--color-border)", color: updateStatus.canCheck ? "var(--color-text)" : "var(--color-text-dim)" }}>
                    <RefreshCw size={13} /> {updateBusy === "check" ? "检查中…" : "检查更新"}
                  </button>
                  <button data-testid="update-download" className="px-3 py-1.5 rounded text-sm flex items-center gap-1"
                    disabled={!updateStatus.canDownload || updateBusy !== null} onClick={handleDownloadUpdate}
                    style={{ border: "1px solid var(--color-border)", color: updateStatus.canDownload ? "var(--color-text)" : "var(--color-text-dim)" }}>
                    <Download size={13} /> {updateBusy === "download" ? "下载中…" : "下载更新"}
                  </button>
                  <button data-testid="update-install" className="px-3 py-1.5 rounded text-sm flex items-center gap-1 text-white"
                    disabled={!updateStatus.canInstall || updateBusy !== null} onClick={handleInstallUpdate}
                    style={{ background: updateStatus.canInstall ? "var(--color-primary-strong)" : "var(--color-border)" }}>
                    <CheckCircle2 size={13} /> {updateBusy === "install" ? "启动中…" : "安装并重启"}
                  </button>
                </div>

                <div className="mt-4 pt-3" style={{ borderTop: "1px solid var(--color-border)" }}>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>
                    GitHub Release Token（仅用于读取私有 Release，需 repo 读取权限）
                  </label>
                  <div className="flex gap-1">
                    <input data-testid="update-token-input" type="password" className="flex-1 min-w-0 px-3 py-2 rounded text-xs"
                      value={updateToken} onChange={(event) => setUpdateToken(event.target.value)}
                      placeholder="粘贴 GitHub Token"
                      style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
                    <button data-testid="update-token-save" className="px-3 rounded text-xs text-white"
                      disabled={updateBusy !== null || updateToken.trim().length === 0} onClick={handleSaveUpdateToken}
                      style={{ background: updateToken.trim().length > 0 ? "var(--color-primary-strong)" : "var(--color-border)" }}>
                      {updateBusy === "token" ? "保存中…" : "保存"}
                    </button>
                    <button data-testid="update-token-clear" className="px-3 rounded text-xs flex items-center gap-1"
                      disabled={updateBusy !== null || !updateStatus.hasToken} onClick={handleClearUpdateToken}
                      style={{ border: "1px solid var(--color-border)", color: updateStatus.hasToken ? "var(--color-error)" : "var(--color-text-dim)" }}>
                      <Trash2 size={12} /> 清除
                    </button>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
                    Token 通过系统安全存储（Electron safeStorage / Windows DPAPI）加密保存在本机，不会写入日志、数据库明文、诊断包或 Git。
                    默认仅自动检查更新；下载与安装都需要你手动确认。
                  </p>
                </div>

                {updateMessage && <div className="mt-2 text-xs" style={{ color: "var(--color-mint)" }}>{updateMessage}</div>}
                {updateError && <div className="mt-2 text-xs" style={{ color: "var(--color-error)" }}>{updateError}</div>}
              </>
            ) : (
              <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>读取更新状态…</div>
            )}
          </section>

          <section data-testid="settings-auto-driver" className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-medium flex items-center gap-2"><Zap size={15} /> 自动调度</h2>
              <span className="text-xs" style={{
                color: autoDriver?.config.enabled
                  ? autoDriver.timerActive ? "var(--color-mint)" : "var(--color-primary)"
                  : "var(--color-text-muted)",
              }}>
                {!autoDriver ? "读取中…" : autoDriver.config.enabled
                  ? autoDriver.timerActive ? "已开启 · 运行中" : "已开启"
                  : "未开启（默认）"}
              </span>
            </div>
            <p className="text-xs mb-3" style={{ color: "var(--color-text-muted)" }}>
              开启后按间隔自动推进未结束的工作流。默认关闭：关闭时重启后工作流停在上次阶段，需要到工作流页点「继续调度」。
              你亲手确认创建的短剧工作流仍会立即开始，这个开关只管后台按间隔续跑。
            </p>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                data-testid="auto-driver-toggle"
                checked={autoDriver?.config.enabled ?? false}
                disabled={!autoDriver || autoDriverBusy}
                onChange={(event) => void updateAutoDriver({ enabled: event.target.checked })}
              />
              启用自动调度
            </label>
            <div className="grid grid-cols-3 gap-3 mt-3">
              <label className="block text-xs space-y-1">
                <span style={{ color: "var(--color-text-muted)" }}>轮次间隔</span>
                <select
                  className="w-full px-2 py-1.5 rounded text-xs"
                  data-testid="auto-driver-interval"
                  value={autoDriver?.config.intervalMs ?? 30000}
                  disabled={!autoDriver || autoDriverBusy}
                  onChange={(event) => void updateAutoDriver({ intervalMs: Number(event.target.value) })}
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                >
                  {[15000, 30000, 60000, 300000].map((ms) => <option key={ms} value={ms}>{ms / 1000} 秒</option>)}
                </select>
              </label>
              <label className="block text-xs space-y-1">
                <span style={{ color: "var(--color-text-muted)" }}>每轮工作流数</span>
                <select
                  className="w-full px-2 py-1.5 rounded text-xs"
                  value={autoDriver?.config.maxRunsPerRound ?? 1}
                  disabled={!autoDriver || autoDriverBusy}
                  onChange={(event) => void updateAutoDriver({ maxRunsPerRound: Number(event.target.value) })}
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                >
                  {[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count} 个</option>)}
                </select>
              </label>
              <label className="block text-xs space-y-1">
                <span style={{ color: "var(--color-text-muted)" }}>单次最多阶段</span>
                <select
                  className="w-full px-2 py-1.5 rounded text-xs"
                  value={autoDriver?.config.maxStagesPerRun ?? 8}
                  disabled={!autoDriver || autoDriverBusy}
                  onChange={(event) => void updateAutoDriver({ maxStagesPerRun: Number(event.target.value) })}
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                >
                  {[4, 8, 16, 32].map((count) => <option key={count} value={count}>{count} 个</option>)}
                </select>
              </label>
            </div>
            <ul className="mt-3 text-xs space-y-1" style={{ color: "var(--color-text-muted)" }}>
              <li>· 高风险阶段永不自动批准，会停在那里等你确认。</li>
              <li>· 出现失败阶段立即停止该工作流并冷却 {Math.round((autoDriver?.config.failureCooldownMs ?? 300000) / 60000)} 分钟，不自动重试。</li>
              <li>· 只推进属于你自己项目、且已经停在可继续状态的工作流；不会新建工作流。</li>
            </ul>
            <div className="flex flex-wrap items-center gap-2 mt-3">
              <button
                type="button"
                className="px-3 py-1.5 rounded text-xs"
                data-testid="auto-driver-run-once"
                disabled={autoDriverBusy}
                onClick={() => void runAutoDriverOnce()}
                style={{ border: "1px solid var(--color-border)", color: "var(--color-text)" }}
              >
                {autoDriverBusy ? "处理中…" : "立即推进一轮"}
              </button>
              {autoDriver && !autoDriver.config.enabled && (
                <span className="text-xs" style={{ color: "var(--color-text-dim)" }}>
                  开关关闭时点它也会真的推进一轮（仅此一次，同样遵守审批与失败即停）。
                </span>
              )}
              {autoDriver?.lastRound && (
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  上次轮次 {formatDateTime(autoDriver.lastRound.roundAt)} · 推进 {autoDriver.lastRound.executed.length} 个 · 跳过 {autoDriver.lastRound.skipped.length} 个
                </span>
              )}
            </div>
            {autoDriverMessage && <div className="mt-2 text-xs" style={{ color: "var(--color-text-muted)" }} role="status">{autoDriverMessage}</div>}
          </section>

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
      {providerDeleteConfirm && (
        <ConfirmDialog
          open
          onCancel={() => { if (!providerDeleteBusy) setProviderDeleteConfirm(null); }}
          onConfirm={() => void handleDelete(providerDeleteConfirm.providerId)}
          busy={providerDeleteBusy}
          title="删除 Provider"
          confirmLabel="删除 Provider"
          busyLabel="删除中…"
          description={<>确定删除 Provider「{providerDeleteConfirm.name}」吗？该 Provider 的配置、模型测试历史将被移除，可重新添加；已配置的角色绑定需要重新设置。该操作无法撤销。</>}
        />
      )}
      {dialog}
    </div>
  );
}