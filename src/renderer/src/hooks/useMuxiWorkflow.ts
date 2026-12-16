import { useEffect, useState } from "react";
import type {
  AiModelInfoDto,
  AiVendorId,
  AnalysisMode,
  AppSettingsDto,
  AppThemeMode,
  CutPlanSessionDto,
  EnvironmentStatusDto,
  ExportJianyingDraftResultDto,
  ExportMp4ResultDto,
  InputInspectionDto,
  OverlayPreviewDto,
  PacingStrategy,
  ProgressEventDto,
  RecentSessionSummaryDto,
  ThinkingDepth,
  VisionQualityMode,
} from "../../../shared/duanju-ipc";

export type StepId = 1 | 2 | 3;

/**
 * 渲染层唯一工作流状态机 Hook：
 * 集中收敛三步流程状态、剪映进程联动、设置管理与 IPC 编排，让 App.tsx 回归纯声明式布局外壳。
 */
export function useMuxiWorkflow() {
  const [step, setStep] = useState<StepId>(1);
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

  // Active session & progress
  const [session, setSession] = useState<CutPlanSessionDto | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressEventDto | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Step 3 Delivery & JianYing process states
  const [draftNameInput, setDraftNameInput] = useState("");
  const [draftsRootInput, setDraftsRootInput] = useState("");
  const [draftResult, setDraftResult] = useState<ExportJianyingDraftResultDto | null>(null);
  const [mp4Result, setMp4Result] = useState<ExportMp4ResultDto | null>(null);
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

  const refreshBootState = async () => {
    try {
      const [envRes, cfgRes, recents] = await Promise.all([
        window.muxi.getEnvironment(),
        window.muxi.getSettings(),
        window.muxi.listRecentSessions(),
      ]);
      setEnv(envRes);
      setSettings(cfgRes);
      setRecentSessions(recents);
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
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refreshBootState();
    const unsubProgress = window.muxi.onProgress((evt) => {
      setProgress(evt);
    });
    const unsubWin = window.muxi.onWindowState?.((st) => {
      setIsMaximized(Boolean(st.maximized));
    });
    return () => {
      unsubProgress();
      unsubWin?.();
    };
  }, []);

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

    setBusyLabel("正在按所选模式分析短剧并对齐句尾静音…");
    setProgress({ stage: "probe", percent: 3, message: "准备分析短剧素材…" });
    setErrorBanner(null);
    setDraftResult(null);
    setMp4Result(null);
    setJianyingNotice(null);
    try {
      const res = await window.muxi.generatePlan({
        episodesDir: episodesDir.trim(),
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
      });
      setSession(res);
      setDraftNameInput(res.draftName);
      setStep(2);
      const recents = await window.muxi.listRecentSessions();
      setRecentSessions(recents);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("TASK_CANCELLED")) {
        setErrorBanner(msg);
      }
    } finally {
      setBusyLabel(null);
      setProgress(null);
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

  const handleExportJianying = async () => {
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
    const outDir = await window.muxi.pickDirectory("选择 MP4 成片保存文件夹");
    if (!outDir) return;
    setBusyLabel(
      clipNumbers?.length === 1
        ? `正在渲染第 ${clipNumbers[0]} 条成片 MP4…`
        : `正在批量渲染 ${session.rows.length} 条成片 MP4…`,
    );
    setErrorBanner(null);
    try {
      const res = await window.muxi.exportMp4Clips({
        sessionId: session.sessionId,
        outputDir: outDir,
        clipNumbers,
      });
      setMp4Result(res);
      if (clipNumbers?.length !== 1) {
        setStep(3);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("TASK_CANCELLED")) {
        setErrorBanner(msg);
      }
    } finally {
      setBusyLabel(null);
      setProgress(null);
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
        aiVendor: cfgVendor,
        aiBaseUrl: cfgBaseUrl,
        aiModel: cfgModel,
        apiKey: cfgApiKey,
      });
      setSettings(saved);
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
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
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
    const loaded = await window.muxi.loadSession(sessionId);
    if (loaded) {
      setSession(loaded);
      setEpisodesDir(loaded.episodesDir);
      setTemplatePngPath(loaded.templatePngPath ?? "");
      setEnableTemplate(Boolean(loaded.templatePngPath));
      setOutrosDir(loaded.outrosDir ?? "");
      setEnableOutro(Boolean(loaded.outrosDir));
      setInspection(loaded.inspection);
      setOverlayPreview(loaded.overlay);
      setDraftNameInput(loaded.draftName);
      setMinDurationMin(Math.round((loaded.minDurationSec / 60) * 10) / 10);
      setMaxDurationMin(Math.round((loaded.maxDurationSec / 60) * 10) / 10);
      if (loaded.visionQualityUsed) setVisionQuality(loaded.visionQualityUsed);
      if (loaded.pacingStrategyUsed) setPacingStrategy(loaded.pacingStrategyUsed);
      setDraftResult(null);
      setMp4Result(null);
      setHistoryOpen(false);
      setStep(2);
    }
  };

  return {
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
    errorBanner,
    setErrorBanner,
    draftNameInput,
    setDraftNameInput,
    draftsRootInput,
    setDraftsRootInput,
    draftResult,
    mp4Result,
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
    handleNudge,
    handleTitleBlur,
    handleSpawnVariant,
    handleSwapEnding,
    handleDeleteClip,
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
