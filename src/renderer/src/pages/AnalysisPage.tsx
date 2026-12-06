import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronUp, Cloud, Eye, Film, Info, Loader2, Lock, RefreshCw,
  Mic, Play, Scissors, ShieldCheck, Sparkles, Square, Subtitles, XCircle,
} from "lucide-react";
import {
  Chip, EmptyState, ErrorBanner, Field, InlineNote, NoticeBanner, PageHeader,
  Panel, PanelHead, ProgressBar, Toggle, cx, timecode, fileNameOf,
} from "../components/ui";

import { WorkflowStageFrame } from "../components/WorkflowStageFrame";
import { WorkflowModeDetail } from "../components/WorkflowModeDetail";
import { invokeWithTimeout } from "../lib/ipc-timeout";
interface Asset {
  id: string;
  source_path: string;
  duration_ms: number | null;
  availability_status: string;
  thumbnail_path: string | null;
  analysis_status: string | null;
  analysis_error: string | null;
  has_audio: number;
  width: number | null;
  height: number | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface PreviewData {
  providerName: string;
  model: string;
  purpose: string;
  fields: Array<{ name: string; included: boolean; note: string }>;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsdMin: number | null;
  estimatedCostUsdMax: number | null;
  costNote: string;
  visualFrameCount?: number;
}

interface AsrStatus {
  ready: boolean;
  cliPath: string;
  modelPath: string;
  modelName: string;
  error?: string;
}

interface TranscriptRow {
  id: string;
  start_ms: number;
  end_ms: number;
  text: string;
  source: string;
}

interface TranscriptionData {
  created: number;
  cached: boolean;
  language: string;
  model: string;
  elapsedMs: number;
  segments: Array<{ id: string; startMs: number; endMs: number; text: string }>;
  warning?: string;
}

interface RoleBinding {
  providerId: string;
  model: string;
  providerName?: string;
  enabled?: boolean;
  hasApiKey?: boolean;
  ready?: boolean;
  reason?: string | null;
}

type StageState = "idle" | "running" | "done" | "failed" | "skipped";
interface AssetStages {
  scene: StageState;
  asr: StageState;
  analyze: StageState;
}

interface LogRow {
  id: number;
  time: string;
  text: string;
  tone: "info" | "ok" | "warn" | "error";
}

const EMPTY_STAGES: AssetStages = { scene: "idle", asr: "idle", analyze: "idle" };

// 识别管线运行状态保存在模块级：切换页面后返回时仍能显示真实进度（后台流程继续执行）。
const pipelineRun: {
  running: boolean;
  runStartedAt: number | null;
  runIds: string[];
  runOptions: { scene: boolean; asr: boolean; analyze: boolean; visual: boolean };
  stages: Record<string, AssetStages>;
  logs: LogRow[];
} = {
  running: false,
  runStartedAt: null,
  runIds: [],
  runOptions: { scene: true, asr: true, analyze: false, visual: false },
  stages: {},
  logs: [],
};

export function AnalysisPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeAssetId, setActiveAssetId] = useState("");
  const [query, setQuery] = useState("");
  const [userHint, setUserHint] = useState("");
  const [targetCount, setTargetCount] = useState(5);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(pipelineRun.running);
  const [detecting, setDetecting] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [sceneInfo, setSceneInfo] = useState<string | null>(null);
  const [transcriptInfo, setTranscriptInfo] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<TranscriptRow[]>([]);
  /** 读取中 / 读取失败 / 确实没有，必须在界面上区分开，不能都渲染成"还没有转写"。 */
  const [transcriptStatus, setTranscriptStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [transcriptError, setTranscriptError] = useState("");
  const [transcriptReloadToken, setTranscriptReloadToken] = useState(0);
  const [asrStatus, setAsrStatus] = useState<AsrStatus | null>(null);
  const [role, setRole] = useState<RoleBinding | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stages, setStages] = useState<Record<string, AssetStages>>({ ...pipelineRun.stages });
  const [logs, setLogs] = useState<LogRow[]>([...pipelineRun.logs]);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(pipelineRun.runStartedAt);
  const [options, setOptions] = useState({ scene: true, asr: true, analyze: false, visual: false });
  const [inactiveOpen, setInactiveOpen] = useState(false);
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [, setTick] = useState(0);

  // 从模块级 store 恢复运行中/刚结束一轮的真实状态（页面切换后返回）。
  useEffect(() => {
    setRunning(pipelineRun.running);
    setRunStartedAt(pipelineRun.runStartedAt);
    setStages({ ...pipelineRun.stages });
    setLogs([...pipelineRun.logs]);
  }, []);

  // 运行中每秒刷新一次，让「运行 Xs」计时持续走动。
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const addLog = useCallback((text: string, tone: LogRow["tone"] = "info") => {
    const row: LogRow = { id: Date.now() + Math.floor(Math.random() * 1000), time: new Date().toLocaleTimeString("zh-CN", { hour12: false }), text, tone };
    pipelineRun.logs = [...pipelineRun.logs, row].slice(-80);
    setLogs((current) => [...current, row].slice(-80));
  }, []);

  const loadRequestRef = useRef(0);

  const load = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++loadRequestRef.current;
    const [assetsResult, asrResult, roleResult] = await Promise.all([
      window.muxi.assets.list({ projectId }) as Promise<IpcResult>,
      window.muxi.system.asrStatus() as Promise<IpcResult>,
      window.muxi.providers.getRole({ role: "story_analysis" }) as Promise<IpcResult>,
    ]);
    if (requestId !== loadRequestRef.current) return;
    if (assetsResult.ok) {
      const list = ((assetsResult.data as Asset[]) || []).filter((asset) => asset.availability_status === "available");
      setAssets(list);
      setStages((current) => {
        const next = { ...current };
        for (const asset of list) if (!next[asset.id]) next[asset.id] = { ...EMPTY_STAGES };
        return next;
      });
      const saved = (() => {
        try {
          const raw = sessionStorage.getItem("muxi.analysis.selection");
          sessionStorage.removeItem("muxi.analysis.selection");
          return raw ? (JSON.parse(raw) as string[]) : [];
        } catch {
          return [];
        }
      })();
      const validSaved = saved.filter((id) => list.some((asset) => asset.id === id));
      if (validSaved.length > 0) {
        setSelectedIds(new Set(validSaved));
        setActiveAssetId((current) => validSaved.includes(current) ? current : validSaved[0]);
      } else if (list.length > 0) {
        setSelectedIds((current) => current.size > 0 ? current : new Set([list[0].id]));
        setActiveAssetId((current) => current || list[0].id);
      }
    } else {
      setError(assetsResult.error || "加载素材失败");
    }
    if (asrResult.ok) setAsrStatus(asrResult.data as AsrStatus);
    if (roleResult.ok) {
      const configuredRole = (roleResult.data as RoleBinding | null) || null;
      setRole(configuredRole);
      setOptions((current) => ({
        ...current,
        analyze: configuredRole?.ready === true ? true : false,
      }));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => { loadRequestRef.current += 1; };
  }, [load]);

  useEffect(() => {
    if (!activeAssetId) {
      setTranscripts([]);
      setTranscriptStatus("idle");
      setTranscriptError("");
      return;
    }
    let cancelled = false;
    // 先清空再请求：否则请求失败时会继续显示上一个素材的对白，等于给出错误数据。
    setTranscripts([]);
    setTranscriptStatus("loading");
    setTranscriptError("");
    void (async () => {
      try {
        const result = (await invokeWithTimeout(
          "evidence.transcripts",
          () => window.muxi.evidence.transcripts({ assetId: activeAssetId }),
          { timeoutMs: 8000, slowMs: 1500 }
        )) as IpcResult;
        if (cancelled) return;
        if (!result.ok) {
          // 读取失败不能伪装成"没有转写"——两者对用户的含义完全不同。
          setTranscriptStatus("error");
          setTranscriptError(result.error || "转写读取失败");
          return;
        }
        const rows = (result.data as TranscriptRow[]) || [];
        setTranscripts(rows);
        setTranscriptStatus("ready");
        if (rows.length > 0 && !transcriptInfo) setTranscriptInfo(`已有本地转写：${rows.length} 段`);
      } catch (cause) {
        if (cancelled) return;
        setTranscriptStatus("error");
        setTranscriptError(cause instanceof Error ? cause.message : "转写读取失败");
      }
    })();
    return () => { cancelled = true; };
  }, [activeAssetId, transcriptReloadToken]);

  const filteredAssets = useMemo(() => assets.filter((asset) => {
    if (!query.trim()) return true;
    return fileNameOf(asset.source_path).toLowerCase().includes(query.trim().toLowerCase());
  }), [assets, query]);

  const activeAsset = assets.find((asset) => asset.id === activeAssetId) || null;
  const primaryAssetId = [...selectedIds][0] || activeAssetId;
  const primaryAsset = assets.find((asset) => asset.id === primaryAssetId) || activeAsset;

  const setStage = (assetId: string, stage: keyof AssetStages, status: StageState) => {
    pipelineRun.stages = {
      ...pipelineRun.stages,
      [assetId]: { ...(pipelineRun.stages[assetId] || EMPTY_STAGES), [stage]: status },
    };
    setStages((current) => ({
      ...current,
      [assetId]: { ...(current[assetId] || EMPTY_STAGES), [stage]: status },
    }));
  };

  // 运行中进度按本轮真正执行的范围计算（切换页面返回后依然正确）。
  const runScopeIds = running && pipelineRun.runIds.length > 0 ? pipelineRun.runIds : [...selectedIds];
  const runScopeOptions = running ? pipelineRun.runOptions : options;
  const totalSteps = runScopeIds.length * ((runScopeOptions.scene ? 1 : 0) + (runScopeOptions.asr ? 1 : 0) + (runScopeOptions.analyze ? 1 : 0));
  const completedSteps = runScopeIds.reduce((sum, id) => {
    const row = stages[id] || EMPTY_STAGES;
    return sum
      + (runScopeOptions.scene && row.scene === "done" ? 1 : 0)
      + (runScopeOptions.asr && (row.asr === "done" || row.asr === "skipped") ? 1 : 0)
      + (runScopeOptions.analyze && (row.analyze === "done" || row.analyze === "skipped") ? 1 : 0);
  }, 0);
  const runProgress = totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0;

  const toggleAsset = (assetId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
    setActiveAssetId(assetId);
    setPreview(null);
    setConsent(false);
  };

  const loadPreview = async (assetId = primaryAssetId) => {
    if (!assetId) {
      setError("请先选择素材");
      return;
    }
    setError(null);
    const result = (await window.muxi.ai.requestPreview({
      userHint: userHint || undefined,
      assetId,
      targetCount,
      includeVisualEvidence: options.visual,
    })) as IpcResult;
    if (result.ok) {
      setPreview(result.data as PreviewData);
      setConsent(false);
      addLog("已生成云端请求预览，等待确认发送范围", "info");
    } else {
      setError(result.error || "获取请求预览失败");
    }
  };

  const handleEnsureEvidence = async (assetId = primaryAssetId) => {
    if (!projectId || !assetId) return;
    setError(null);
    setDetecting(true);
    setSceneInfo(null);
    const result = (await window.muxi.evidence.ensure({ projectId, assetId })) as IpcResult;
    setDetecting(false);
    const data = result.data as { created: number; sceneCount: number; frameCount: number; warning?: string } | undefined;
    if (result.ok && data) {
      const info = `本地场景切分完成：${data.sceneCount} 个场景，${data.frameCount} 张关键帧${data.warning ? `（${data.warning}）` : ""}`;
      setSceneInfo(info);
      addLog(info, "ok");
      setStage(assetId, "scene", "done");
    } else {
      setStage(assetId, "scene", "failed");
      setError(result.error || "场景切分失败");
      addLog(result.error || "场景切分失败", "error");
    }
  };

  const handleTranscribe = async (assetId = activeAssetId || primaryAssetId) => {
    if (!projectId || !assetId) return;
    setError(null);
    setTranscribing(true);
    setTranscriptInfo(null);
    setStage(assetId, "asr", "running");
    addLog(`开始本地 ASR：${fileNameOf(assets.find((asset) => asset.id === assetId)?.source_path)}`, "info");
    const result = (await window.muxi.evidence.transcribe({ projectId, assetId })) as IpcResult;
    setTranscribing(false);
    const data = result.data as TranscriptionData | undefined;
    if (!result.ok || !data) {
      setStage(assetId, "asr", "failed");
      setError(result.error || "本地转写失败");
      addLog(result.error || "本地转写失败", "error");
      return;
    }
    setTranscripts(data.segments.map((segment) => ({
      id: segment.id,
      start_ms: segment.startMs,
      end_ms: segment.endMs,
      text: segment.text,
      source: "whisper.cpp",
    })));
    const info = data.warning
      ? data.warning
      : `本地转写完成：${data.created} 段 · 模型 ${data.model} · 语言 ${data.language} · ${(data.elapsedMs / 1000).toFixed(1)} 秒`;
    setTranscriptInfo(info);
    setStage(assetId, "asr", data.warning ? "skipped" : "done");
    addLog(data.warning ? `ASR 提示：${data.warning}` : `ASR 完成：${data.created} 段 · ${(data.elapsedMs / 1000).toFixed(1)} 秒`, data.warning ? "warn" : "ok");
  };

  const handleAnalyzeOne = async (assetId: string) => {
    if (!projectId || !assetId) return { ok: false, candidates: 0 };
    const result = (await window.muxi.ai.analyze({
      projectId,
      assetId,
      userHint: userHint || undefined,
      targetCount,
      includeVisualEvidence: options.visual,
    })) as IpcResult;
    const data = result.data as {
      ok: boolean; errorSummary?: string; warning?: string; candidatesCreated?: number; rejectedCount?: number;
      summary?: string; sceneCount?: number; transcriptCount?: number; transcriptTruncated?: boolean; visualFrameCount?: number;
      evidencedCount?: number; inferredCount?: number; inputTokens?: number; outputTokens?: number;
      storyGraphCounts?: { entities: number; events: number; relations: number; eventLinks: number; threads: number };
      usageEstimated?: boolean; estimatedCostUsd?: number;
    } | undefined;
    if (result.ok && data?.ok) {
      const line =
        `分析完成：生成 ${data.candidatesCreated ?? 0} 条候选，越界拒绝 ${data.rejectedCount ?? 0} 条。` +
        `场景 ${data.sceneCount ?? 0} 个，对白 ${data.transcriptCount ?? 0} 段，有证据 ${data.evidencedCount ?? 0} 条，模型推断 ${data.inferredCount ?? 0} 条。` +
        `${data.transcriptTruncated ? " 对白过多，发送时已截断。" : ""}` +
        `${data.visualFrameCount ? ` 视觉关键帧 ${data.visualFrameCount} 张。` : ""}` +
        `${data.storyGraphCounts ? ` 剧情结构：人物/实体 ${data.storyGraphCounts.entities}，事件 ${data.storyGraphCounts.events}，关系 ${data.storyGraphCounts.relations}，事件关联 ${data.storyGraphCounts.eventLinks}，剧情线 ${data.storyGraphCounts.threads}。` : ""}` +
        `${data.inputTokens !== undefined ? ` Token ${data.inputTokens} 输入 / ${data.outputTokens ?? 0} 输出${data.usageEstimated ? "（估算）" : ""}。` : ""}` +
        `${data.estimatedCostUsd !== undefined ? ` 估算成本 $${data.estimatedCostUsd.toFixed(4)}。` : ""}` +
        `${data.warning ? ` 注意：${data.warning}` : ""}${data.summary ? ` 剧情摘要：${data.summary}` : ""}`;
      setResult(line);
      setStage(assetId, "analyze", "done");
      addLog(line, data.warning ? "warn" : "ok");
      void load();
      return { ok: true, candidates: data.candidatesCreated ?? 0 };
    }
    const message = data?.errorSummary || result.error || "分析失败";
    setError(message);
    setStage(assetId, "analyze", "failed");
    addLog(message, "error");
    void load();
    return { ok: false, candidates: 0 };
  };

  const handleAnalyze = async () => {
    if (options.analyze && options.visual && (preview?.visualFrameCount ?? 0) <= 0) {
      setError("视觉分析没有可发送的关键帧。请先执行本地场景切分，再重新生成请求预览。");
      return;
    }
    if (!consent) {
      setError("请先确认云端请求预览");
      return;
    }
    setError(null);
    setResult(null);
    pipelineRun.running = true;
    pipelineRun.runStartedAt = Date.now();
    pipelineRun.runIds = primaryAssetId ? [primaryAssetId] : [];
    pipelineRun.runOptions = { ...options };
    setRunning(true);
    setRunStartedAt(Date.now());
    addLog("开始云端剧情分析", "info");
    await handleAnalyzeOne(primaryAssetId);
    pipelineRun.running = false;
    setRunning(false);
  };

  const runPipeline = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) {
      setError("请至少选择一个素材");
      return;
    }
    if (options.analyze && options.visual && ids.length > 1) {
      setError("视觉关键帧分析当前按单个素材逐一确认发送范围；请一次选择一个素材，完成预览和确认后再分析。");
      return;
    }
    if (options.visual && (preview?.visualFrameCount ?? 0) <= 0) {
      setError("视觉分析没有可发送的关键帧。请先执行本地场景切分，再重新生成请求预览。");
      return;
    }
    if (options.analyze && !consent) {
      setError("已勾选云端剧情分析。请先点击「请求预览」并确认发送范围，或取消该选项只跑本地预处理。");
      return;
    }
    setError(null);
    setResult(null);
    pipelineRun.running = true;
    pipelineRun.runStartedAt = Date.now();
    pipelineRun.runIds = ids;
    pipelineRun.runOptions = { ...options };
    setRunning(true);
    setRunStartedAt(Date.now());
    addLog(`开始识别 ${ids.length} 个素材`, "info");
    for (const id of ids) {
      const name = fileNameOf(assets.find((asset) => asset.id === id)?.source_path);
      if (options.scene) {
        setStage(id, "scene", "running");
        addLog(`${name}：场景切分`, "info");
        await handleEnsureEvidence(id);
      }
      if (options.asr) {
        if (!asrStatus?.ready) {
          setStage(id, "asr", "skipped");
          addLog(`${name}：本地 ASR 未安装，跳过`, "warn");
        } else {
          await handleTranscribe(id);
        }
      }
      if (options.analyze) {
        setStage(id, "analyze", "running");
        addLog(`${name}：云端剧情与高光分析`, "info");
        await handleAnalyzeOne(id);
      }
    }
    addLog("本轮识别流程结束", "ok");
    pipelineRun.running = false;
    setRunning(false);
  };

  const elapsed = runStartedAt ? Math.max(0, Math.round((Date.now() - runStartedAt) / 1000)) : 0;

  return (
    <WorkflowStageFrame stageKey="analysis">
    <div className="mui-page mui-page-tight">
      <PageHeader
        helpArticleId="analysis-review"
        eyebrow="识别工作台"
        icon={Sparkles}
        title="AI 识别"
        subtitle="本地场景切分与 ASR 先跑；云端分析可选择发送文本，或在单独授权后发送少量压缩关键帧，不上传原始视频。 "
        actions={(
          <>
            <Chip tone={asrStatus?.ready ? "mint" : "warning"}>
              {asrStatus?.ready ? <CheckCircle2 size={10} /> : <AlertTriangle size={10} />}
              {asrStatus?.ready ? "本地 ASR 就绪" : "本地 ASR 不可用"}
            </Chip>
            <button className="mui-btn mui-btn-primary" onClick={runPipeline} disabled={running || selectedIds.size === 0}>
              {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              {running ? "识别进行中…" : "开始识别"}
            </button>
          </>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="troubleshooting-provider-connection">{error}</ErrorBanner>}
      {asrStatus && !asrStatus.ready && (
        <InlineNote tone="warning" icon={AlertTriangle}>{asrStatus.error || "本地 ASR 未就绪，仍可运行场景切分；转写阶段会被跳过。"}</InlineNote>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[252px_minmax(0,1fr)_280px] gap-3 items-start mt-3">
        <Panel className="xl:sticky xl:top-3">
          <PanelHead
            title="选择视频素材"
            icon={Film}
            meta={`${selectedIds.size}/${assets.length}`}
            actions={(
              <div className="flex gap-1.5">
                <button
                  className="mui-btn !px-2 !py-1 !text-[10px]"
                  onClick={() => setSelectedIds(new Set(assets.map((asset) => asset.id)))}
                  disabled={assets.length === 0}
                >
                  全选
                </button>
                <button
                  className="mui-btn !px-2 !py-1 !text-[10px]"
                  onClick={() => setSelectedIds(new Set())}
                  disabled={selectedIds.size === 0}
                >
                  清空
                </button>
              </div>
            )}
          />
          <div className="p-2.5">
            <input
              className="mui-input !py-1.5 !text-[11px]"
              placeholder="搜索素材"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="px-2 pb-2.5 max-h-[330px] overflow-auto mui-scroll space-y-1">
            {assets.length === 0 ? (
              <EmptyState icon={Film} title="没有可用素材" hint="先在素材管理扫描项目目录或导入视频。" />
            ) : filteredAssets.map((asset) => {
              const checked = selectedIds.has(asset.id);
              const active = activeAssetId === asset.id;
              return (
                <button
                  key={asset.id}
                  className={cx("w-full flex items-center gap-2 rounded-lg p-1.5 text-left transition-colors", active && "ring-1 ring-[var(--color-primary)]")}
                  style={{ background: active ? "var(--workspace-tint)" : "transparent" }}
                  onClick={() => { setActiveAssetId(asset.id); setPreview(null); setConsent(false); }}
                >
                  <span
                    className="w-5 h-5 rounded-md flex-shrink-0 flex items-center justify-center"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={`${checked ? "取消选择" : "选择"} ${fileNameOf(asset.source_path)}`}
                    style={{
                      background: checked ? "var(--color-primary)" : "var(--color-surface-raised)",
                      border: `1px solid ${checked ? "var(--color-primary)" : "var(--color-border-strong)"}`,
                      color: checked ? "var(--color-primary-fg)" : "var(--color-text)",
                    }}
                    onClick={(event) => { event.stopPropagation(); toggleAsset(asset.id); }}
                  >
                    {checked && <Check size={11} />}
                  </span>
                  <span className="w-[62px] h-[36px] rounded-md overflow-hidden flex-shrink-0" style={{ background: "var(--color-surface-raised)" }}>
                    {asset.thumbnail_path
                      ? <img src={`muxi-media://thumbnail/${asset.id}`} alt="" className="w-full h-full object-cover" />
                      : <Film size={14} className="m-auto" style={{ color: "var(--color-text-dim)" }} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10.5px] truncate" style={{ color: "var(--color-text)" }} title={asset.source_path}>{fileNameOf(asset.source_path)}</span>
                    <span
                      className="block text-[9px] mt-0.5"
                      style={{ color: asset.analysis_status === "failed" ? "var(--color-error)" : "var(--color-text-dim)" }}
                      title={asset.analysis_error || undefined}
                    >
                      {timecode(asset.duration_ms)} · {asset.has_audio ? "有声" : "无声"} · {
                        asset.analysis_status === "completed" ? "已识别"
                          : asset.analysis_status === "failed" ? "识别失败"
                            : asset.analysis_status === "running" ? "识别中"
                              : "待识别"
                      }
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="border-t px-3 py-2.5 text-[10px] flex items-center justify-between"
            style={{ borderColor: "var(--color-border)", color: "var(--color-text-dim)" }}>
            <span>已选择 {selectedIds.size} 个</span>
            <span>
              {assets.filter((asset) => asset.analysis_status === "completed").length} 个已识别
              {assets.some((asset) => asset.analysis_status === "failed")
                ? ` · ${assets.filter((asset) => asset.analysis_status === "failed").length} 个失败`
                : ""}
            </span>
          </div>
        </Panel>

        <div className="space-y-3 min-w-0">
          <Panel>
            <PanelHead
              title="识别能力与模型"
              icon={Sparkles}
              actions={(
                <div className="flex items-center gap-1.5">
                  <Chip tone={role?.ready ? "mint" : "warning"}>
                    {role ? `${role.model}${role.ready ? "" : " · 不可用"}` : "未配置剧情分析模型"}
                  </Chip>
                  {!role?.ready && (
                    <button className="mui-btn !px-2 !py-1 !text-[10px]" onClick={() => navigate("/settings")}>
                      去配置
                    </button>
                  )}
                  <button className="mui-icon-btn !w-6 !h-6" title="重新检测模型角色" onClick={() => void load()}>
                    <RefreshCw size={11} />
                  </button>
                </div>
              )}
            />
            <div className="p-3.5 space-y-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                <span className="mui-eyebrow">执行顺序</span>
                {[
                  { label: "场景切分", hint: "本地 FFmpeg" },
                  { label: "本地转写", hint: "whisper.cpp" },
                  { label: "云端分析（可选）", hint: "需确认发送范围" },
                ].map((step, index) => (
                  <span key={step.label} className="inline-flex items-center gap-1.5">
                    {index > 0 && <span aria-hidden="true">→</span>}
                    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                      style={{
                        border: index === 2 ? "1px dashed var(--color-border)" : "1px solid var(--color-border)",
                        background: "var(--glass-bg-soft)",
                        color: "var(--color-text-muted)",
                      }}
                      title={step.hint}>
                      <span className="w-3.5 h-3.5 rounded-full grid place-items-center text-[8.5px] font-semibold flex-shrink-0"
                        style={{ background: "var(--step-dot-bg)", color: "var(--color-primary-soft)" }}>{index + 1}</span>
                      {step.label}
                    </span>
                  </span>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="rounded-xl p-3" style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <Toggle
                    checked={options.scene}
                    onChange={(value) => setOptions((current) => ({ ...current, scene: value }))}
                    label={<span className="flex items-center gap-1.5"><Scissors size={11} /> 场景切分</span>}
                    hint="FFmpeg 镜头边界 + 关键帧，本地执行"
                    ariaLabel="场景切分"
                  />
                </div>
                <div className="rounded-xl p-3" style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <Toggle
                    checked={options.asr}
                    onChange={(value) => setOptions((current) => ({ ...current, asr: value }))}
                    label={<span className="flex items-center gap-1.5"><Mic size={11} /> 本地语音转写</span>}
                    hint={asrStatus?.ready ? `whisper.cpp · ${asrStatus.modelName}` : "未安装，运行时会跳过"}
                    disabled={!asrStatus?.ready}
                    ariaLabel="本地语音转写"
                  />
                </div>
                <div className="rounded-xl p-3 md:col-span-2" style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <Toggle
                    checked={options.analyze}
                    onChange={(value) => {
                      setOptions((current) => ({ ...current, analyze: value }));
                      if (value) void loadPreview(primaryAssetId);
                    }}
                    label={<span className="flex items-center gap-1.5"><Cloud size={11} /> 剧情与高光分析（可选 · 云端）</span>}
                    hint={role?.ready
                      ? `云端 ${role.model} · ${options.visual ? "文本 + 最多 8 张本地关键帧图片" : "仅文本与时间码"}；发送前展示数据范围`
                      : role?.reason || "未配置剧情分析角色，无法启用"}
                    disabled={!role?.ready}
                    ariaLabel="剧情与高光分析"
                  />
                </div>
                <div className="rounded-xl p-3 md:col-span-2" style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <Toggle
                    checked={options.visual}
                    onChange={(value) => {
                      setOptions((current) => ({ ...current, visual: value }));
                      setPreview(null);
                      setConsent(false);
                    }}
                    label={<span className="flex items-center gap-1.5"><Eye size={11} /> 发送视觉关键帧（可选）</span>}
                    hint="最多发送 8 张本地压缩关键帧；不上传原视频。需要模型支持图片输入；开启后必须重新预览并确认，当前一次处理一个素材。"
                    disabled={!role?.ready || running}
                    ariaLabel="发送视觉关键帧"
                  />
                </div>
              </div>

              <div className="rounded-xl" style={{ border: "1px dashed var(--color-border-strong)" }}>
                <button
                  type="button"
                  className="flex items-center justify-between w-full px-3 py-2 text-[11px]"
                  aria-expanded={inactiveOpen}
                  onClick={() => setInactiveOpen((value) => !value)}
                >
                  <span className="flex items-center gap-1.5" style={{ color: "var(--color-text-muted)" }}>
                    <Info size={11} /> 当前不可用能力（1）
                  </span>
                  {inactiveOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
                {inactiveOpen && (
                  <div className="px-3 pb-3 space-y-2">
                    <div className="text-[11px] flex items-start gap-1.5" style={{ color: "var(--color-text-muted)" }}>
                      <Subtitles size={11} className="mt-0.5 flex-shrink-0" />
                      <span><span className="font-medium">OCR 字幕识别</span> <Chip>未启用</Chip><br />
                        <span className="mui-hint">未安装 OCR 引擎；不会把 ASR 对白冒充画面文字。</span></span>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-[1fr_180px] gap-3">
                <Field label="剧情提示（可选，会发送给云端模型）" hint="例如：都市爱情短剧，重点找冲突和反转。">
                  <textarea
                    className="mui-input !min-h-[58px]"
                    rows={2}
                    value={userHint}
                    onChange={(event) => { setUserHint(event.target.value); setPreview(null); setConsent(false); }}
                    placeholder="描述题材、节奏或需要保留的情绪点"
                  />
                </Field>
                <Field label={`候选数量：${targetCount}`} hint="模型会在证据范围内挑选候选。">
                  <input
                    type="range"
                    min={1}
                    max={20}
                    value={targetCount}
                    onChange={(event) => { setTargetCount(Number(event.target.value)); setPreview(null); setConsent(false); }}
                    className="w-full"
                  />
                </Field>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button className="mui-btn" onClick={() => handleEnsureEvidence()} disabled={detecting || !primaryAssetId}>
                  <Scissors size={13} /> {detecting ? "场景切分中…" : "本地场景切分"}
                </button>
                <button className="mui-btn" onClick={() => handleTranscribe()} disabled={transcribing || !primaryAssetId || asrStatus?.ready === false}>
                  <Mic size={13} /> {transcribing ? "本地转写中…" : "本地转写"}
                </button>
                <button className="mui-btn" onClick={() => loadPreview()} disabled={!primaryAssetId}>
                  <Eye size={13} /> 请求预览
                </button>
                <button className="mui-btn" onClick={handleAnalyze} disabled={running || !consent || !primaryAssetId}>
                  <Sparkles size={13} /> 开始分析
                </button>
                <span className="ml-auto text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                  {running ? `运行 ${elapsed}s` : `${totalSteps} 个步骤 · 已完成 ${completedSteps}`}
                </span>
              </div>
            </div>
          </Panel>

          {preview && (
            <Panel>
              <PanelHead
                title="云端请求预览"
                icon={ShieldCheck}
                meta={`${preview.providerName} · ${preview.model}`}
                actions={<Chip tone="warning">需要确认</Chip>}
              />
              <div className="p-3.5 space-y-2.5">
                <div className="grid grid-cols-3 gap-2 text-[10px]">
                  <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--glass-bg-soft)" }}>
                    <div style={{ color: "var(--color-text-dim)" }}>输入 Token</div>
                    <div className="text-[13px] font-semibold mt-0.5">{preview.estimatedInputTokens}</div>
                  </div>
                  <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--glass-bg-soft)" }}>
                    <div style={{ color: "var(--color-text-dim)" }}>输出 Token</div>
                    <div className="text-[13px] font-semibold mt-0.5">{preview.estimatedOutputTokens}</div>
                  </div>
                  <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--glass-bg-soft)" }}>
                    <div style={{ color: "var(--color-text-dim)" }}>预估成本</div>
                    <div className="text-[13px] font-semibold mt-0.5">
                      {preview.estimatedCostUsdMin !== null && preview.estimatedCostUsdMax !== null
                        ? `$${preview.estimatedCostUsdMin.toFixed(4)}–$${preview.estimatedCostUsdMax.toFixed(4)}`
                        : "未知"}
                    </div>
                  </div>
                </div>
                <div className="space-y-1">
                  {preview.fields.map((field) => (
                    <div key={field.name} className="flex items-start gap-2 text-[10.5px]">
                      <span style={{ color: field.included ? "var(--color-warning)" : "var(--color-mint)" }}>
                        {field.included ? "发送" : "不上传"}
                      </span>
                      <span style={{ color: "var(--color-text-muted)" }}>{field.name}</span>
                      <span className="ml-auto text-right max-w-[54%]" style={{ color: "var(--color-text-dim)" }}>{field.note}</span>
                    </div>
                  ))}
                </div>
                <div className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>{preview.costNote}</div>
                <label className="flex items-center gap-2 text-[11px] cursor-pointer" style={{ color: "var(--color-text-muted)" }}>
                  <input type="checkbox" checked={consent} disabled={options.visual && (preview.visualFrameCount ?? 0) <= 0} onChange={(event) => setConsent(event.target.checked)} />
                  我确认按上述范围发送数据，仅用于本次剧情与高光分析
                </label>
              </div>
            </Panel>
          )}

          {result && <NoticeBanner>{result}</NoticeBanner>}

          <Panel>
            <PanelHead
              title="识别任务"
              icon={Play}
              meta={running ? "运行中" : completedSteps > 0 ? "已结束" : "等待开始"}
              actions={<span className="text-[10px] font-normal" style={{ color: "var(--color-text-dim)" }}>{runProgress}%</span>}
            />
            <div className="p-3.5">
              <ProgressBar value={runProgress} tone={running ? "primary" : runProgress === 100 ? "mint" : "primary"} ariaLabel="素材识别进度" />
              <div className="mt-3 space-y-1.5">
                {runScopeIds.length === 0 ? (
                  <EmptyState title="尚未选择素材" hint="勾选左侧视频后开始识别。" />
                ) : runScopeIds.map((id) => {
                  const asset = assets.find((row) => row.id === id);
                  const row = stages[id] || EMPTY_STAGES;
                  const done = [runScopeOptions.scene && row.scene === "done", runScopeOptions.asr && (row.asr === "done" || row.asr === "skipped"), runScopeOptions.analyze && row.analyze === "done"].filter(Boolean).length;
                  const total = (runScopeOptions.scene ? 1 : 0) + (runScopeOptions.asr ? 1 : 0) + (runScopeOptions.analyze ? 1 : 0);
                  return (
                    <div key={id} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2"
                      style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                      <span className="w-[54px] h-[31px] rounded-md overflow-hidden flex-shrink-0" style={{ background: "var(--color-surface-raised)" }}>
                        {asset?.thumbnail_path && <img src={`muxi-media://thumbnail/${asset.id}`} alt="" className="w-full h-full object-cover" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[10.5px] truncate">{fileNameOf(asset?.source_path)}</div>
                        <div className="flex items-center gap-1.5 mt-1">
                          <StagePill label="场景" state={row.scene} />
                          <StagePill label="ASR" state={row.asr} />
                          <StagePill label="分析" state={row.analyze} />
                        </div>
                      </div>
                      <span className="text-[10px] font-semibold" style={{ color: done === total && total > 0 ? "var(--color-mint)" : "var(--color-text-muted)" }}>
                        {done}/{total}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel>
            <PanelHead title="隐私与本地状态" icon={Lock} />
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between text-[10.5px]">
                <span style={{ color: "var(--color-text-muted)" }}>原始视频</span>
                <Chip tone="mint">只在本机</Chip>
              </div>
              <div className="flex items-center justify-between text-[10.5px]">
                <span style={{ color: "var(--color-text-muted)" }}>场景与关键帧</span>
                <Chip tone="mint">本地处理</Chip>
              </div>
              <div className="flex items-center justify-between text-[10.5px]">
                <span style={{ color: "var(--color-text-muted)" }}>云端模型</span>
                <Chip tone={consent ? "warning" : "neutral"}>{consent ? "已确认发送" : "未发送"}</Chip>
              </div>
              <div className="flex items-center justify-between text-[10.5px]">
                <span style={{ color: "var(--color-text-muted)" }}>OCR / 视觉</span>
                <Chip>未启用</Chip>
              </div>
            </div>
          </Panel>

          <WorkflowModeDetail testId="analysis-evidence-detail">
          <Panel>
            <PanelHead
              title="本地对白"
              icon={Mic}
              meta={transcriptStatus === "error" ? "读取失败" : transcriptStatus === "loading" ? "读取中…" : `${transcripts.length} 段`}
            />
            <div className="p-2.5 max-h-[230px] overflow-auto mui-scroll">
              {transcriptInfo && <div className="text-[10px] px-1.5 pb-2" style={{ color: "var(--color-mint)" }}>{transcriptInfo}</div>}
              {transcriptStatus === "loading" ? (
                <div className="text-[10.5px] px-1.5 py-3" style={{ color: "var(--color-text-dim)" }}>
                  正在读取本地转写…
                </div>
              ) : transcriptStatus === "error" ? (
                <div className="text-[10.5px] px-1.5 py-3" role="status" data-testid="transcript-error" style={{ color: "var(--color-error)" }}>
                  <div>本地转写读取失败：{transcriptError}</div>
                  <button
                    type="button"
                    className="mui-btn !px-2 !py-1 !text-[10px] mt-1.5"
                    onClick={() => setTranscriptReloadToken((value) => value + 1)}
                  >
                    重试
                  </button>
                </div>
              ) : transcripts.length === 0 ? (
                <div className="text-[10.5px] px-1.5 py-3" style={{ color: "var(--color-text-dim)" }}>
                  当前素材还没有本地转写。点击「本地转写」后会写入证据库。
                </div>
              ) : transcripts.map((row) => (
                <div key={row.id} className="px-1.5 py-1.5 border-b last:border-b-0" style={{ borderColor: "var(--color-border)" }}>
                  <div className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>{timecode(row.start_ms)} - {timecode(row.end_ms)}</div>
                  <div className="text-[10.5px] mt-0.5">{row.text}</div>
                </div>
              ))}
            </div>
          </Panel>
          </WorkflowModeDetail>

          <Panel>
            <PanelHead
              title="处理日志"
              icon={Square}
              meta={logsExpanded ? `${logs.length} 条` : logs.length > 3 ? `最近 ${Math.min(3, logs.length)} 条 · 共 ${logs.length} 条` : `${logs.length} 条`}
              actions={logs.length > 3 && (
                <button
                  className="mui-btn !px-2 !py-1 !text-[10px]"
                  aria-expanded={logsExpanded}
                  onClick={() => setLogsExpanded((value) => !value)}
                >
                  {logsExpanded ? "收起日志" : "展开完整日志"}
                </button>
              )}
            />
            <div className="p-2.5 max-h-[300px] overflow-auto mui-scroll space-y-1">
              {logs.length === 0 ? (
                <div className="text-[10px] py-2" style={{ color: "var(--color-text-dim)" }}>尚未开始。日志只记录真实阶段结果。</div>
              ) : (logsExpanded ? logs.slice().reverse() : logs.slice().reverse().slice(0, 3)).map((row) => (
                <div key={row.id} className="flex gap-2 text-[9.5px] leading-relaxed">
                  <span className="flex-shrink-0" style={{ color: "var(--color-text-dim)" }}>{row.time}</span>
                  <span style={{
                    color: row.tone === "ok" ? "var(--color-mint)"
                      : row.tone === "warn" ? "var(--color-warning)"
                      : row.tone === "error" ? "var(--color-error)"
                      : "var(--color-text-muted)",
                  }}>{row.text}</span>
                </div>
              ))}
            </div>
          </Panel>

          {sceneInfo && <InlineNote tone="mint" icon={CheckCircle2}>{sceneInfo}</InlineNote>}
        </div>
      </div>
    </div>
    </WorkflowStageFrame>
  );
}

function StagePill({ label, state }: { label: string; state: StageState }) {
  const color =
    state === "done" ? "var(--color-mint)"
    : state === "running" ? "var(--color-primary)"
    : state === "failed" ? "var(--color-error)"
    : state === "skipped" ? "var(--color-warning)"
    : "var(--color-text-dim)";
  return (
    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[8.5px]"
      style={{ color, border: `1px solid ${color}33`, background: `${color}10` }}>
      {state === "running" && <Loader2 size={7} className="animate-spin" />}
      {state === "done" && <Check size={7} />}
      {state === "failed" && <XCircle size={7} />}
      {label}
    </span>
  );
}
