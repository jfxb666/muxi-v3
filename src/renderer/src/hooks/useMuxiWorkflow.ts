import type { PendingExport } from "./session-delivery";
import { useEffect, useRef, useState } from "react";
import type {
  AiModelInfoDto,
  AiProviderRegistryDto,
  AiVendorId,
  AnalysisMode,
  AppSettingsDto,
  AppStartPage,
  AppThemeMode,
  BackgroundJobDto,
  CutPlanSessionDto,
  EnvironmentStatusDto,
  ExportJianyingDraftResultDto,
  InputInspectionDto,
  OverlayPreviewDto,
  PacingStrategy,
  ProgressEventDto,
  RecentSessionSummaryDto,
  RunLedgerDto,
  SeriesClipPatch,
  ThinkingDepth,
  VisionQualityMode,
} from "../../../shared/duanju-ipc";

export type StepId = 1 | 2 | 3;
export type AppViewMode = "home" | "series" | "mashup";

/**
 * 渲染层唯一工作流状态机 Hook：
 * 集中收敛三步流程状态、剪映进程联动、设置管理与 IPC 编排，让 App.tsx 回归纯声明式布局外壳。
 */
export function useMuxiWorkflow(options?: {
  onMashupJobCompleted?: (sessionId: string) => void;
}) {
  const [activeView, setActiveView] = useState<AppViewMode>("home");
  const [step, setStep] = useState<StepId>(1);
  const [providerRegistry, setProviderRegistry] = useState<AiProviderRegistryDto | null>(null);
  const onMashupCompletedRef = useRef(options?.onMashupJobCompleted);
  onMashupCompletedRef.current = options?.onMashupJobCompleted;
  const [isMaximized, setIsMaximized] = useState(false);
  const [theme, setTheme] = useState<AppThemeMode>(() => {
    try {
      const saved = localStorage.getItem("muxi:theme-mode");
      if (saved === "dark" || saved === "anime" || saved === "light") return saved;
      return "light";
    } catch {
      return "light";
    }
  });

  const [env, setEnv] = useState<EnvironmentStatusDto | null>(null);
  const [settings, setSettings] = useState<AppSettingsDto | null>(null);
  const [recentSessions, setRecentSessions] = useState<RecentSessionSummaryDto[]>([]);

  // Step 1 Inputs（模板与片尾默认关闭，绝不私自塞入）
  const [episodesDir, setEpisodesDir] = useState("");
  const [customDramaTitle, setCustomDramaTitle] = useState("");
  const [templatePngPath, setTemplatePngPath] = useState("");
  const [enableTemplate, setEnableTemplate] = useState(false);
  const [outrosDir, setOutrosDir] = useState("");
  const [enableOutro, setEnableOutro] = useState(false);

  const [clipCount, setClipCount] = useState(15);
  const [minDurationMin, setMinDurationMin] = useState(3);
  const [maxDurationMin, setMaxDurationMin] = useState(5);
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>("auto");
  const [thinkingDepth, setThinkingDepth] = useState<ThinkingDepth>("deep");
  const [visionQuality, setVisionQuality] = useState<VisionQualityMode>("director");
  const [pacingStrategy, setPacingStrategy] = useState<PacingStrategy>("balanced");

  const [inspection, setInspection] = useState<InputInspectionDto | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [overlayPreview, setOverlayPreview] = useState<OverlayPreviewDto | null>(null);
  const [previewingOverlay, setPreviewingOverlay] = useState(false);

  // Active session & background concurrent jobs
  const [session, setSession] = useState<CutPlanSessionDto | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressEventDto | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [jobs, setJobs] = useState<BackgroundJobDto[]>([]);
  const [foregroundJobId, setForegroundJobId] = useState<string | null>(null);
  const foregroundJobIdRef = useRef<string | null>(null);
  foregroundJobIdRef.current = foregroundJobId;
  const batchAudioGainInFlightRef = useRef(false);
  const healthRepairInFlightRef = useRef(false);

  // RunLog drawer state
  const [runLogOpen, setRunLogOpen] = useState(false);
  const [runLedger, setRunLedger] = useState<RunLedgerDto | null>(null);
  const [loadingRunLedger, setLoadingRunLedger] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const [bundleExportMessage, setBundleExportMessage] = useState<string | null>(null);
  const [includeAuditBundle, setIncludeAuditBundle] = useState(true);

  // Step 3 Delivery & JianYing process states
  const [draftNameInput, setDraftNameInput] = useState("");
  const [draftsRootInput, setDraftsRootInput] = useState("");
  const [draftResult, setDraftResult] = useState<ExportJianyingDraftResultDto | null>(null);
  const [pendingExport, setPendingExport] = useState<PendingExport | null>(null);
  const [jianyingNotice, setJianyingNotice] = useState<string | null>(null);
  const [refreshingJianying, setRefreshingJianying] = useState(false);
  const [closingJianying, setClosingJianying] = useState(false);

  // Modal Sheets
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Settings form state
  const [cfgVendor, setCfgVendor] = useState<AiVendorId>("deepseek");
  const [cfgBaseUrl, setCfgBaseUrl] = useState("");
  const [cfgModel, setCfgModel] = useState("");
  const [cfgApiKey, setCfgApiKey] = useState("");
  const [cfgDraftsRoot, setCfgDraftsRoot] = useState("");
  const [cfgOutrosDir, setCfgOutrosDir] = useState("");
  const [cfgPortraitOutrosDir, setCfgPortraitOutrosDir] = useState("");
  const [cfgLandscapeOutrosDir, setCfgLandscapeOutrosDir] = useState("");
  const [cfgMaxAiJobs, setCfgMaxAiJobs] = useState(3);
  const [cfgMaxMediaJobs, setCfgMaxMediaJobs] = useState(2);
  const [cfgEnableHardwareAccel, setCfgEnableHardwareAccel] = useState(true);
  const [cfgExportAuditByDefault, setCfgExportAuditByDefault] = useState(true);
  const [rerunningSeriesAi, setRerunningSeriesAi] = useState(false);
  const [cfgFileNamingTemplate, setCfgFileNamingTemplate] = useState("{MMDD}-{drama}-{no}-{title}");
  const [cfgDefaultStartPage, setCfgDefaultStartPage] = useState<AppStartPage>("home");
  const [cfgMashupNamingTemplate, setCfgMashupNamingTemplate] = useState("{drama}-{MMDD}-原创-达-{no}");
  const [cfgHttpProxyUrl, setCfgHttpProxyUrl] = useState("");
  const [aiTestStatus, setAiTestStatus] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<AiModelInfoDto[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.muxiTheme = theme;
    document.documentElement.dataset.resolvedTheme = theme;
    try {
      localStorage.setItem("muxi:theme-mode", theme);
    } catch {
      // ignore
    }
    void window.muxi.setWindowTheme?.(theme);
  }, [theme]);

  const jobListReady = useRef(false);
  const completedJobs = useRef(new Set<string>());

  const refreshBootState = async () => {
    try {
      const [envRes, cfgRes, recents, existingJobs, regRes] = await Promise.all([
        window.muxi.getEnvironment(),
        window.muxi.getSettings(),
        window.muxi.listRecentSessions(),
        window.muxi.listJobs?.() ?? Promise.resolve([]),
        window.muxi.getAiProviderRegistry?.() ?? Promise.resolve(null),
      ]);
      setEnv(envRes);
      setSettings(cfgRes);
      setRecentSessions(recents);
      if (!jobListReady.current) {
        completedJobs.current = new Set(existingJobs.filter((job) => job.status === "completed").map((job) => job.jobId));
        setJobs(existingJobs);
      }
      if (regRes) setProviderRegistry(regRes);
      setCfgDefaultStartPage(cfgRes.defaultStartPage ?? "home");
      setCfgMashupNamingTemplate(cfgRes.mashupNamingTemplate || "{drama}-{MMDD}-原创-达-{no}");
      if (cfgRes.defaultStartPage === "last") {
        try {
          const last = localStorage.getItem("muxi:last-view");
          if (last === "series" || last === "mashup") setActiveView(last);
        } catch {
          // ignore
        }
      }
      setDraftsRootInput((prev) => prev || cfgRes.draftsRoot);
      setOutrosDir((prev) => prev || cfgRes.defaultOutrosDir);
      setEnableTemplate(cfgRes.enableTemplateByDefault);
      setEnableOutro(cfgRes.enableOutroByDefault);
      setClipCount(cfgRes.defaultClipCount || 15);
      setMinDurationMin(Math.round(((cfgRes.defaultMinDurationSec || 180) / 60) * 10) / 10);
      setMaxDurationMin(Math.round(((cfgRes.defaultMaxDurationSec || 300) / 60) * 10) / 10);
      setAnalysisMode(cfgRes.defaultAnalysisMode || "auto");
      setThinkingDepth(cfgRes.defaultThinkingDepth || "deep");
      setVisionQuality(cfgRes.defaultVisionQuality || "director");
      setPacingStrategy(cfgRes.defaultPacingStrategy || "balanced");
      setCfgVendor(cfgRes.aiVendor);
      setCfgBaseUrl(cfgRes.aiBaseUrl);
      setCfgModel(cfgRes.aiModel);
      setCfgDraftsRoot(cfgRes.draftsRoot);
      setCfgOutrosDir(cfgRes.defaultOutrosDir);
      setCfgPortraitOutrosDir(cfgRes.portraitOutrosDir ?? "");
      setCfgLandscapeOutrosDir(cfgRes.landscapeOutrosDir ?? "");
      setCfgMaxAiJobs(cfgRes.maxConcurrentAiJobs ?? 3);
      setCfgMaxMediaJobs(cfgRes.maxConcurrentMediaJobs ?? 2);
      setCfgEnableHardwareAccel(cfgRes.enableHardwareAccel ?? true);
      setCfgExportAuditByDefault(cfgRes.exportAuditBundleByDefault ?? true);
      setIncludeAuditBundle(cfgRes.exportAuditBundleByDefault ?? true);
      setCfgFileNamingTemplate(cfgRes.fileNamingTemplate || "{MMDD}-{drama}-{no}-{title}");
      setCfgHttpProxyUrl(cfgRes.httpProxyUrl ?? "");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refreshBootState();
    const unsubProgress = window.muxi.onProgress((evt) => {
      if (!evt.jobId || evt.jobId === foregroundJobIdRef.current) {
        setProgress(evt);
      }
    });
    const unsubJobs = window.muxi.onJobUpdate?.((nextJobs) => {
      jobListReady.current = true;
      setJobs(nextJobs);
      const completed = nextJobs.filter((job) => job.status === "completed");
      if (completed.some((job) => !completedJobs.current.has(job.jobId))) {
        void refreshRecents().catch((error) => setErrorBanner(String(error)));
      }
      completedJobs.current = new Set(completed.map((job) => job.jobId));
    });
    const unsubWin = window.muxi.onWindowState?.((st) => {
      setIsMaximized(Boolean(st.maximized));
    });
    return () => {
      unsubProgress();
      unsubJobs?.();
      unsubWin?.();
    };
  }, []);

  // A cached export may finish before the enqueue call returns its job id.
  const foregroundJob = jobs.find((job) => job.jobId === foregroundJobId);
  useEffect(() => {
    if (!foregroundJob || foregroundJobIdRef.current !== foregroundJob.jobId) return;
    const job = foregroundJob;
    if (job.status === "running" || job.status === "queued") {
      setProgress({
        jobId: job.jobId,
        stage: job.stage,
        percent: job.percent,
        message: job.message,
        detail: job.detail,
      });
      return;
    }
    foregroundJobIdRef.current = null;
    setForegroundJobId(null);
    setBusyLabel(null);
    setProgress(null);
    if (job.status === "failed") {
      setErrorBanner(job.error || job.message);
    } else if (job.status === "completed" && job.kind === "export_mp4" && job.mp4Result) {
      setPendingExport(null);
    } else if (job.status === "completed" && job.sessionId) {
      if (job.kind === "mashup_plan") onMashupCompletedRef.current?.(job.sessionId);
      if (job.kind === "generate_plan") void handleLoadRecent(job.sessionId);
    }
  }, [foregroundJob]);

  const handleWindowControl = async (action: "minimize" | "toggleMaximize" | "close") => {
    const res = await window.muxi.windowControl?.(action);
    if (res && typeof res.maximized === "boolean") {
      setIsMaximized(res.maximized);
    }
  };

  const handleRefreshJianyingStatus = async (silent = false) => {
    setRefreshingJianying(true);
    try {
      const status = await window.muxi.refreshJianyingStatus();
      setEnv((prev) =>
        prev
          ? {
              ...prev,
              jianyingRunning: status.running,
              jianyingExePath: status.executablePath,
            }
          : prev,
      );
      if (!silent) {
        setJianyingNotice(
          status.running
            ? "刷新完成：检测到剪映专业版仍在运行，建议先点「一键关闭剪映」"
            : "刷新完成：剪映专业版已关闭，可安全写入或重新打开剪映",
        );
      }
    } finally {
      setRefreshingJianying(false);
    }
  };

  useEffect(() => {
    if (step === 3) {
      void handleRefreshJianyingStatus(true);
    }
  }, [step]);

  const triggerInspect = async (
    nextEpisodesDir: string,
    nextOutrosDir: string,
    useOutroFlag: boolean,
  ) => {
    if (!nextEpisodesDir.trim()) {
      setInspection(null);
      return;
    }
    setInspecting(true);
    setErrorBanner(null);
    try {
      const res = await window.muxi.inspectInputs({
        episodesDir: nextEpisodesDir.trim(),
        outrosDir: useOutroFlag && nextOutrosDir.trim() ? nextOutrosDir.trim() : null,
      });
      setInspection(res);
      if (useOutroFlag && res.outrosDir && res.outrosDir !== nextOutrosDir) {
        setOutrosDir(res.outrosDir);
      }
    } catch (err) {
      setInspection(null);
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setInspecting(false);
    }
  };

  const triggerOverlayPreview = async (pngPath: string, sampleVideo?: string | null) => {
    if (!pngPath.trim()) {
      setOverlayPreview(null);
      return;
    }
    setPreviewingOverlay(true);
    setErrorBanner(null);
    try {
      const res = await window.muxi.previewOverlay({
        templatePngPath: pngPath.trim(),
        sampleVideoPath: sampleVideo ?? inspection?.episodes[0]?.filePath ?? null,
      });
      setOverlayPreview(res);
    } catch (err) {
      setOverlayPreview(null);
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewingOverlay(false);
    }
  };

  const handlePickEpisodesDir = async () => {
    const picked = await window.muxi.pickDirectory(
      "选择短剧原片文件夹（含 1.mp4…N.mp4）",
      episodesDir,
    );
    if (picked) {
      setEpisodesDir(picked);
      await triggerInspect(picked, outrosDir, enableOutro);
    }
  };

  const handlePickTemplatePng = async () => {
    const picked = await window.muxi.pickFile("选择 9:16 模板 PNG 图片", ["png", "webp"]);
    if (picked) {
      setEnableTemplate(true);
      setTemplatePngPath(picked);
      await triggerOverlayPreview(picked);
    }
  };

  const handlePickOutrosDir = async () => {
    const picked = await window.muxi.pickDirectory("选择竖屏片尾视频文件夹", outrosDir);
    if (picked) {
      setEnableOutro(true);
      setOutrosDir(picked);
      if (episodesDir.trim()) {
        await triggerInspect(episodesDir, picked, true);
      }
    }
  };

  const handleCreateDemo = async () => {
    setBusyLabel("正在生成 4 集演示短剧、带灰边测试模板与竖屏片尾…");
    setErrorBanner(null);
    try {
      const demo = await window.muxi.createSampleDrama();
      setCustomDramaTitle("");
      setEpisodesDir(demo.episodesDir);
      setTemplatePngPath(demo.templatePngPath);
      setOutrosDir(demo.outrosDir);
      setEnableTemplate(true);
      setEnableOutro(true);
      setClipCount(4);
      const insp = await window.muxi.inspectInputs({
        episodesDir: demo.episodesDir,
        outrosDir: demo.outrosDir,
      });
      setInspection(insp);
      await triggerOverlayPreview(demo.templatePngPath, insp.episodes[0]?.filePath);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  };

  const handleGeneratePlan = async () => {
    if (!episodesDir.trim()) {
      setErrorBanner("请先选择短剧原片文件夹");
      return;
    }
    const minSec = Math.max(15, Math.round(minDurationMin * 60));
    const maxSec = Math.max(minSec + 10, Math.round(maxDurationMin * 60));

    void window.muxi.saveSettings({
      enableTemplateByDefault: enableTemplate,
      enableOutroByDefault: enableOutro,
      defaultMinDurationSec: minSec,
      defaultMaxDurationSec: maxSec,
      defaultAnalysisMode: analysisMode,
      defaultThinkingDepth: thinkingDepth,
      defaultVisionQuality: visionQuality,
      defaultPacingStrategy: pacingStrategy,
    });

    setErrorBanner(null);
    setDraftResult(null);
    setPendingExport(null);
    setJianyingNotice(null);
    try {
      const payload = {
        episodesDir: episodesDir.trim(),
        customDramaTitle: customDramaTitle.trim() || undefined,
        templatePngPath: enableTemplate && templatePngPath.trim() ? templatePngPath.trim() : null,
        outrosDir: enableOutro && outrosDir.trim() ? outrosDir.trim() : null,
        enableTemplate,
        enableOutro,
        clipCount,
        minDurationSec: minSec,
        maxDurationSec: maxSec,
        analysisMode,
        thinkingDepth,
        visionQuality,
        pacingStrategy,
      };
      if (typeof window.muxi.enqueuePlanJob === "function") {
        const { jobId } = await window.muxi.enqueuePlanJob(payload);
        foregroundJobIdRef.current = jobId;
        setForegroundJobId(jobId);
        setBusyLabel("正在后台分析短剧、分层通读并对齐 04 音频闸门…");
        setProgress({ jobId, stage: "probe", percent: 4, message: "已启动后台任务…" });
        return;
      }
      setBusyLabel("正在按所选模式分析短剧并对齐句尾静音…");
      setProgress({ stage: "probe", percent: 3, message: "准备分析短剧素材…" });
      const res = await window.muxi.generatePlan(payload);
      setSession(res);
      setDraftNameInput(res.draftName);
      setStep(2);
      const recents = await window.muxi.listRecentSessions();
      setRecentSessions(recents);
      setBusyLabel(null);
      setProgress(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("TASK_CANCELLED")) {
        setErrorBanner(msg);
      }
      setBusyLabel(null);
      setProgress(null);
    }
  };

  const handleMinimizeForegroundJob = () => {
    foregroundJobIdRef.current = null;
    setForegroundJobId(null);
    setBusyLabel(null);
    setProgress(null);
    if (foregroundJob?.kind === "generate_plan") {
      setEpisodesDir("");
      setCustomDramaTitle("");
      setInspection(null);
      setStep(1);
    }
  };

  const handleCancelForegroundJob = async () => {
    const fgId = foregroundJobIdRef.current;
    if (fgId) await window.muxi.cancelJob(fgId);
  };

  const handleRetryJob = async (jobId: string) => {
    setErrorBanner(null);
    try {
      await window.muxi.retryJob(jobId);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : String(error));
    }
  };

  const handleOpenRunLog = async (targetSessionId?: string) => {
    const sid = targetSessionId || session?.sessionId;
    setRunLogOpen(true);
    setBundleExportMessage(null);
    if (!sid) {
      setRunLedger(null);
      return;
    }
    setLoadingRunLedger(true);
    try {
      const data = await window.muxi.getRunLedger(sid);
      setRunLedger(data);
    } catch {
      setRunLedger(null);
    } finally {
      setLoadingRunLedger(false);
    }
  };

  const handleExportAuditBundle = async () => {
    const sid = runLedger?.sessionId || session?.sessionId;
    if (!sid) return;
    const outDir = await window.muxi.pickDirectory("选择交付审计包导出文件夹");
    if (!outDir) return;
    setExportingBundle(true);
    setBundleExportMessage(null);
    try {
      const res = await window.muxi.exportDeliveryBundle({
        sessionId: sid,
        targetDir: outDir,
        includeContactSheets: true,
      });
      setBundleExportMessage(`已导出 ${res.files.length} 个审计文件${res.contactSheets.length ? "（含 QC 联系表）" : ""} · ${res.zipPath || res.bundleDir}`);
      await window.muxi.openPath(res.bundleDir);
    } catch (err) {
      setBundleExportMessage(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExportingBundle(false);
    }
  };

  const handleRerunSeriesAi = async (lockedRowNos?: number[]) => {
    if (!session || rerunningSeriesAi) return;
    setRerunningSeriesAi(true);
    setErrorBanner(null);
    try {
      const updated = await window.muxi.rerunSeriesAi({
        sessionId: session.sessionId,
        analysisMode: session.plannerUsed === "local_rules" ? "local_offline" : "auto",
        ...(lockedRowNos && lockedRowNos.length > 0 ? { lockedRowNos } : {}),
      });
      setSession(updated);
      setDraftNameInput(updated.draftName);
      setDraftResult(null);
      const recents = await window.muxi.listRecentSessions();
      setRecentSessions(recents);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setRerunningSeriesAi(false);
    }
  };

  const handleUpdateRows = async (patch: SeriesClipPatch) => {
    if (!session) return;
    const updated = await window.muxi.updateClipRow({ sessionId: session.sessionId, ...patch });
    setSession((current) => current?.sessionId === updated.sessionId ? updated : current);
  };

  const handleSwitchOpenAnchor = async (clipNo: number, startAnchorId: string) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const updated = await window.muxi.updateClipRow({
        sessionId: session.sessionId,
        clipNo,
        startAnchorId,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExactTrim = async (clipNo: number, target: "open" | "end", nextAbsSec: number) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const updated = await window.muxi.updateClipRow({
        sessionId: session.sessionId,
        clipNo,
        ...(target === "open" ? { startAbsSec: nextAbsSec } : { endAbsSec: nextAbsSec }),
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleNudge = async (clipNo: number, target: "start" | "end", direction: -1 | 1) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const updated = await window.muxi.nudgeClipSentence({
        sessionId: session.sessionId,
        clipNo,
        target,
        direction,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTitleBlur = async (clipNo: number, newTitle: string) => {
    if (!session) return;
    try {
      const updated = await window.muxi.updateClipRow({
        sessionId: session.sessionId,
        clipNo,
        title: newTitle,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAudioGainChange = async (clipNo: number, audioGainDb: number) => {
    if (!session) return;
    try {
      const updated = await window.muxi.updateClipRow({
        sessionId: session.sessionId,
        clipNo,
        audioGainDb,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBatchAudioGainChange = async (audioGainDb: number) => {
    if (!session || batchAudioGainInFlightRef.current) return;
    batchAudioGainInFlightRef.current = true;
    setErrorBanner(null);
    let latest = session;
    const total = session.rows.length;
    let completed = 0;
    try {
      for (const r of session.rows) {
        try {
          latest = await window.muxi.updateClipRow({
            sessionId: session.sessionId,
            clipNo: r.no,
            audioGainDb,
          });
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          const message = `批量音量已完成 ${completed}/${total} 条，在第 ${r.no} 条失败：${detail}`;
          setErrorBanner(message);
          throw new Error(message);
        }
        completed += 1;
        setSession(latest);
      }
    } finally {
      batchAudioGainInFlightRef.current = false;
    }
  };

  const handleSpawnVariant = async (clipNo: number) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const updated = await window.muxi.spawnClipVariant({
        sessionId: session.sessionId,
        clipNo,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSwapEnding = async (clipNo: number) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const updated = await window.muxi.swapClipEnding({
        sessionId: session.sessionId,
        clipNo,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteClip = async (clipNo: number) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const updated = await window.muxi.deleteClipRow({
        sessionId: session.sessionId,
        clipNo,
      });
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCloseJianying = async () => {
    setClosingJianying(true);
    setJianyingNotice(null);
    try {
      const res = await window.muxi.closeJianying();
      setEnv((prev) => (prev ? { ...prev, jianyingRunning: res.running } : prev));
      setJianyingNotice(res.message);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setClosingJianying(false);
    }
  };

  const handleLaunchJianying = async () => {
    const res = await window.muxi.launchJianying();
    setJianyingNotice(res.message);
    if (res.ok) {
      setTimeout(() => void handleRefreshJianyingStatus(true), 1500);
    }
  };

  const handleExportJianying = async (includeSubtitleTrack = false) => {
    if (!session) return;
    setBusyLabel("正在写出剪映明文多时间线草稿并执行 10 项轨道自检…");
    setErrorBanner(null);
    try {
      const status = await window.muxi.refreshJianyingStatus();
      setEnv((prev) =>
        prev
          ? { ...prev, jianyingRunning: status.running, jianyingExePath: status.executablePath }
          : prev,
      );
      const res = await window.muxi.exportJianyingDraft({
        sessionId: session.sessionId,
        draftName: draftNameInput.trim() || session.draftName,
        draftsRoot: draftsRootInput.trim() || undefined,
        includeAuditBundle,
        includeSubtitleTrack,
      });
      setDraftResult(res);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
      setProgress(null);
    }
  };

  const handleExportMp4 = async (clipNumbers?: number[]) => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const outputDir = await window.muxi.pickDirectory("选择 MP4 成片保存文件夹");
      if (!outputDir) return;
      const count = clipNumbers?.length || session.rows.length;
      const { jobId } = await window.muxi.enqueueExportMp4Job({
        sessionId: session.sessionId,
        outputDir,
        clipNumbers,
        includeAuditBundle: step === 3 && includeAuditBundle,
        fileNamingTemplate: settings?.fileNamingTemplate,
      });
      setPendingExport({ jobId, outputDir, count });
      startForegroundBackgroundJob(jobId, `正在导出《${session.dramaTitle}》的 ${count} 条 MP4…`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectVendor = (vendor: AiVendorId) => {
    setCfgVendor(vendor);
    setCfgApiKey("");
    setFetchedModels([]);
    setAiTestStatus(null);
    const savedProfile = settings?.vendorProfiles?.find((p) => p.vendor === vendor);
    if (savedProfile) {
      setCfgBaseUrl(savedProfile.baseUrl);
      setCfgModel(savedProfile.model);
    }
  };

  const handleSaveSettings = async () => {
    setErrorBanner(null);
    try {
      const saved = await window.muxi.saveSettings({
        draftsRoot: cfgDraftsRoot,
        defaultOutrosDir: cfgOutrosDir,
        portraitOutrosDir: cfgPortraitOutrosDir,
        landscapeOutrosDir: cfgLandscapeOutrosDir,
        maxConcurrentAiJobs: cfgMaxAiJobs,
        maxConcurrentMediaJobs: cfgMaxMediaJobs,
        enableHardwareAccel: cfgEnableHardwareAccel,
        exportAuditBundleByDefault: cfgExportAuditByDefault,
        fileNamingTemplate: cfgFileNamingTemplate,
        defaultStartPage: cfgDefaultStartPage,
        mashupNamingTemplate: cfgMashupNamingTemplate,
        httpProxyUrl: cfgHttpProxyUrl,
        aiVendor: cfgVendor,
        aiBaseUrl: cfgBaseUrl,
        aiModel: cfgModel,
        apiKey: cfgApiKey,
      });
      setSettings(saved);
      setIncludeAuditBundle(saved.exportAuditBundleByDefault);
      setDraftsRootInput(saved.draftsRoot);
      if (!outrosDir && saved.defaultOutrosDir) {
        setOutrosDir(saved.defaultOutrosDir);
      }
      setCfgApiKey("");
      const envLatest = await window.muxi.getEnvironment();
      setEnv(envLatest);
      const savedCount = saved.vendorProfiles.filter((p) => p.hasApiKey).length;
      setAiTestStatus(
        `已保存并切换至 ${envLatest.aiVendorLabel}（当前共保存 ${savedCount} 个供应商密钥，互不覆盖）`,
      );
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorBanner(message);
      setAiTestStatus(message);
      return false;
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setAiTestStatus("正在拉取远端可用模型并识别视频理解能力…");
    try {
      const res = await window.muxi.fetchAiModels({
        vendor: cfgVendor,
        baseUrl: cfgBaseUrl,
        apiKey: cfgApiKey.trim() || undefined,
      });
      setAiTestStatus(res.message);
      if (res.ok) {
        setFetchedModels(res.models);
        if (!cfgModel.trim() && res.recommendedModelId) {
          setCfgModel(res.recommendedModelId);
        }
      }
    } catch (err) {
      setAiTestStatus(`拉取模型失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestAi = async () => {
    setAiTestStatus("正在测试连接并实测接口视觉能力…");
    await window.muxi.saveSettings({
      aiVendor: cfgVendor,
      aiBaseUrl: cfgBaseUrl,
      aiModel: cfgModel,
      ...(cfgApiKey.trim() ? { apiKey: cfgApiKey } : {}),
    });
    if (cfgApiKey.trim()) setCfgApiKey("");

    const res = await window.muxi.testAiConnection();
    setAiTestStatus(res.message);
    const [envLatest, cfgLatest] = await Promise.all([
      window.muxi.getEnvironment(),
      window.muxi.getSettings(),
    ]);
    setEnv(envLatest);
    setSettings(cfgLatest);
  };

  const handleExportDiagnostics = async () => {
    try {
      const res = await window.muxi.exportDiagnostics();
      setAiTestStatus(`${res.message}：${res.filePath}`);
    } catch (err) {
      setAiTestStatus(`导出诊断包失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleClearApiKey = async () => {
    const s = await window.muxi.saveSettings({ aiVendor: cfgVendor, apiKey: "__CLEAR__" });
    setSettings(s);
    setFetchedModels([]);
    setEnv(await window.muxi.getEnvironment());
    setAiTestStatus("已清除当前供应商的 API Key（其他供应商密钥保留不受影响）");
  };

  const handleLoadRecent = async (sessionId: string) => {
    setErrorBanner(null);
    try {
      const loaded = await window.muxi.loadSession(sessionId);
      if (!loaded) throw new Error("找不到这部短剧的排片记录，请重新导入素材。");
      setCustomDramaTitle(loaded.dramaTitle);
      setClipCount(loaded.clipCountTarget || loaded.rows.length);
      setAnalysisMode(loaded.analysisModeUsed ?? "auto");
      setSession(loaded);
      setEpisodesDir(loaded.episodesDir);
      setTemplatePngPath(loaded.templatePngPath ?? "");
      setEnableTemplate(Boolean(loaded.templatePngPath));
      setOutrosDir(loaded.outrosDir ?? "");
      setEnableOutro(Boolean(loaded.outrosDir || loaded.inspection.outros.length));
      setInspection(loaded.inspection);
      setOverlayPreview(loaded.overlay);
      setDraftNameInput(loaded.draftName);
      setMinDurationMin(Math.round((loaded.minDurationSec / 60) * 10) / 10);
      setMaxDurationMin(Math.round((loaded.maxDurationSec / 60) * 10) / 10);
      if (loaded.visionQualityUsed) setVisionQuality(loaded.visionQualityUsed);
      if (loaded.pacingStrategyUsed) setPacingStrategy(loaded.pacingStrategyUsed);
      setDraftResult(null);
      setJianyingNotice(null);
      setHistoryOpen(false);
      navigateToView("series");
      setStep(2);
      return true;
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  const navigateToView = (next: AppViewMode) => {
    setActiveView(next);
    if (next === "series" || next === "mashup") {
      try {
        localStorage.setItem("muxi:last-view", next);
      } catch {
        // ignore
      }
    }
  };

  const handleRegistryUpdated = async (nextReg: AiProviderRegistryDto) => {
    setProviderRegistry(nextReg);
    const [envLatest, cfgLatest] = await Promise.all([
      window.muxi.getEnvironment(),
      window.muxi.getSettings(),
    ]);
    setEnv(envLatest);
    setSettings(cfgLatest);
    setCfgDraftsRoot(cfgLatest.draftsRoot);
    setCfgOutrosDir(cfgLatest.defaultOutrosDir);
    setCfgPortraitOutrosDir(cfgLatest.portraitOutrosDir ?? "");
    setCfgLandscapeOutrosDir(cfgLatest.landscapeOutrosDir ?? "");
    setCfgMaxAiJobs(cfgLatest.maxConcurrentAiJobs ?? 3);
    setCfgMaxMediaJobs(cfgLatest.maxConcurrentMediaJobs ?? 2);
    setCfgEnableHardwareAccel(cfgLatest.enableHardwareAccel ?? true);
    setCfgExportAuditByDefault(cfgLatest.exportAuditBundleByDefault ?? true);
    setCfgFileNamingTemplate(cfgLatest.fileNamingTemplate || "{MMDD}-{drama}-{no}-{title}");
    setCfgDefaultStartPage(cfgLatest.defaultStartPage ?? "home");
    setCfgMashupNamingTemplate(cfgLatest.mashupNamingTemplate || "{drama}-{MMDD}-原创-达-{no}");
    setCfgHttpProxyUrl(cfgLatest.httpProxyUrl ?? "");
  };

  const handleQuickSwitchModel = async (ref: string) => {
    if (!providerRegistry) return;
    const updated = await window.muxi.saveAiRouting({
      ...providerRegistry.routing,
      primaryText: ref,
    });
    await handleRegistryUpdated(updated);
  };

  const startForegroundBackgroundJob = (jobId: string, label: string) => {
    foregroundJobIdRef.current = jobId;
    setForegroundJobId(jobId);
    setBusyLabel(label);
    setProgress({ jobId, stage: "probe", percent: 4, message: label });
  };

  const refreshRecents = async () => {
    const recents = await window.muxi.listRecentSessions();
    setRecentSessions(recents);
  };

  const refreshEnvironment = async () => {
    const envLatest = await window.muxi.getEnvironment();
    setEnv(envLatest);
  };

  const handleRepairClipHealth = async (clipNo: number) => {
    if (!session || healthRepairInFlightRef.current) return;
    healthRepairInFlightRef.current = true;
    setErrorBanner(null);
    try {
      const updated = (await window.muxi.repairClipHealth({
        sessionId: session.sessionId,
        workflowKind: "series",
        clipNo,
      })) as CutPlanSessionDto;
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      healthRepairInFlightRef.current = false;
    }
  };

  const handleRepairAllHealth = async () => {
    if (!session || healthRepairInFlightRef.current) return;
    healthRepairInFlightRef.current = true;
    setErrorBanner(null);
    try {
      const updated = (await window.muxi.repairClipHealth({
        sessionId: session.sessionId,
        workflowKind: "series",
        repairAll: true,
      })) as CutPlanSessionDto;
      setSession(updated);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      healthRepairInFlightRef.current = false;
    }
  };

  return {
    activeView,
    setActiveView: navigateToView,
    providerRegistry,
    handleRegistryUpdated,
    handleQuickSwitchModel,
    startForegroundBackgroundJob,
    refreshRecents,
    refreshEnvironment,
    cfgDefaultStartPage,
    setCfgDefaultStartPage,
    cfgMashupNamingTemplate,
    setCfgMashupNamingTemplate,
    step,
    setStep,
    isMaximized,
    handleWindowControl,
    theme,
    setTheme,
    env,
    settings,
    recentSessions,
    episodesDir,
    setEpisodesDir,
    customDramaTitle,
    setCustomDramaTitle,
    templatePngPath,
    setTemplatePngPath,
    enableTemplate,
    setEnableTemplate,
    outrosDir,
    setOutrosDir,
    enableOutro,
    setEnableOutro,
    clipCount,
    setClipCount,
    minDurationMin,
    setMinDurationMin,
    maxDurationMin,
    setMaxDurationMin,
    analysisMode,
    setAnalysisMode,
    thinkingDepth,
    setThinkingDepth,
    visionQuality,
    setVisionQuality,
    pacingStrategy,
    setPacingStrategy,
    inspection,
    inspecting,
    overlayPreview,
    previewingOverlay,
    session,
    busyLabel,
    progress,
    jobs,
    foregroundJobId,
    foregroundJob,
    runLogOpen,
    setRunLogOpen,
    runLedger,
    loadingRunLedger,
    exportingBundle,
    bundleExportMessage,
    includeAuditBundle,
    setIncludeAuditBundle,
    errorBanner,
    setErrorBanner,
    draftNameInput,
    setDraftNameInput,
    draftsRootInput,
    setDraftsRootInput,
    draftResult,
    pendingExport,
    jianyingNotice,
    refreshingJianying,
    closingJianying,
    settingsOpen,
    setSettingsOpen,
    historyOpen,
    setHistoryOpen,
    cfgVendor,
    setCfgVendor,
    cfgBaseUrl,
    setCfgBaseUrl,
    cfgModel,
    setCfgModel,
    cfgApiKey,
    setCfgApiKey,
    cfgDraftsRoot,
    setCfgDraftsRoot,
    cfgOutrosDir,
    setCfgOutrosDir,
    cfgPortraitOutrosDir,
    setCfgPortraitOutrosDir,
    cfgLandscapeOutrosDir,
    setCfgLandscapeOutrosDir,
    cfgMaxAiJobs,
    setCfgMaxAiJobs,
    cfgMaxMediaJobs,
    setCfgMaxMediaJobs,
    cfgEnableHardwareAccel,
    setCfgEnableHardwareAccel,
    cfgExportAuditByDefault,
    setCfgExportAuditByDefault,
    cfgFileNamingTemplate,
    setCfgFileNamingTemplate,
    cfgHttpProxyUrl,
    setCfgHttpProxyUrl,
    aiTestStatus,
    fetchedModels,
    fetchingModels,
    triggerInspect,
    triggerOverlayPreview,
    clearOverlay: () => {
      setTemplatePngPath("");
      setOverlayPreview(null);
    },
    handlePickEpisodesDir,
    handlePickTemplatePng,
    handlePickOutrosDir,
    handleCreateDemo,
    handleGeneratePlan,
    handleMinimizeForegroundJob,
    handleCancelForegroundJob,
    handleOpenRunLog,
    handleExportAuditBundle,
    rerunningSeriesAi,
    handleRerunSeriesAi,
    handleUpdateRows,
    handleSwitchOpenAnchor,
    handleExactTrim,
    handleCancelJob: (jobId: string) => void window.muxi.cancelJob?.(jobId),
    handleRetryJob,
    handleDismissJob: (jobId: string) => void window.muxi.dismissJob?.(jobId),
    handleNudge,
    handleTitleBlur,
    handleAudioGainChange,
    handleBatchAudioGainChange,
    handleSpawnVariant,
    handleSwapEnding,
    handleDeleteClip,
    handleRepairClipHealth,
    handleRepairAllHealth,
    handleRefreshJianyingStatus,
    handleCloseJianying,
    handleLaunchJianying,
    handleExportJianying,
    handleExportMp4,
    handleSelectVendor,
    handleSaveSettings,
    handleFetchModels,
    handleTestAi,
    handleExportDiagnostics,
    handleClearApiKey,
    handleLoadRecent,
  };
}
