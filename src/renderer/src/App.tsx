import {
  AlertTriangle,
  History,
  Moon,
  Scissors,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AiModelInfoDto,
  AiVendorId,
  AnalysisMode,
  AppSettingsDto,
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
} from "../../shared/duanju-ipc";
import { AppleProgressHud, AppleSegmentedControl } from "./components/AppleUi";
import { HistorySheet, SettingsSheet } from "./components/Modals";
import { Step1Inputs } from "./components/Step1Inputs";
import { Step2Review } from "./components/Step2Review";
import { Step3Deliver } from "./components/Step3Deliver";

type StepId = 1 | 2 | 3;

export function App() {
  const [step, setStep] = useState<StepId>(1);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      return localStorage.getItem("muxi:theme-mode") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });

  const [env, setEnv] = useState<EnvironmentStatusDto | null>(null);
  const [settings, setSettings] = useState<AppSettingsDto | null>(null);
  const [recentSessions, setRecentSessions] = useState<RecentSessionSummaryDto[]>([]);

  // Step 1 Inputs (模板与片尾默认关闭，绝不私自替用户塞入！)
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
    const unsub = window.muxi.onProgress((evt) => {
      setProgress(evt);
    });
    return unsub;
  }, []);

  // Auto-refresh JianYing running status when entering Step 3
  useEffect(() => {
    if (step === 3) {
      void handleRefreshJianyingStatus(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

    // Persist user's switch & duration preferences smoothly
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
      setAiTestStatus("设置已保存");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setAiTestStatus("正在拉取远端可用模型并识别视频理解能力…");
    try {
      const res = await window.muxi.fetchAiModels({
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

  return (
    <div className="ios-app-canvas h-screen flex flex-col overflow-hidden select-none">
      {/* Apple Unified Frosted Glass 顶部一体导航栏（宽屏光学居中） */}
      <header className="ios-toolbar ios-window-drag relative shrink-0 flex items-center justify-between pl-5 pr-[146px] gap-3 z-30">
        {/* 左：Apple 超椭圆 App Icon + 品牌与引擎状态点 */}
        <div className="ios-no-drag flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 ios-squircle ios-icon-brand flex items-center justify-center shrink-0">
            <Scissors size={16} />
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-[15px] tracking-tight whitespace-nowrap">
              MUXI 短剧快剪
            </span>
            {env && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full whitespace-nowrap"
                style={
                  env.ffmpegAvailable
                    ? {
                        background: "var(--ios-green-tint)",
                        color: "var(--ios-green-text)",
                      }
                    : {
                        background: "var(--ios-red-tint)",
                        color: "var(--ios-red-text)",
                      }
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    background: env.ffmpegAvailable ? "var(--ios-green)" : "var(--ios-red)",
                  }}
                />
                <span>{env.ffmpegAvailable ? "内置媒体引擎就绪" : "媒体引擎缺失"}</span>
              </span>
            )}
          </div>
        </div>

        {/* 中：纯正 iOS Segmented Control 三步弹簧导航 */}
        <nav
          aria-label="剪辑步骤"
          className="ios-no-drag shrink-0 xl:absolute xl:left-1/2 xl:-translate-x-1/2"
        >
          <AppleSegmentedControl<StepId>
            ariaLabel="剪辑步骤"
            value={step}
            onChange={(next) => {
              if (next === 1 || session) setStep(next);
            }}
            options={[
              { value: 1, label: "1. 放入素材", done: Boolean(inspection) },
              {
                value: 2,
                label: "2. 预览与微调排片",
                disabled: !session,
                done: Boolean(session && step === 3),
              },
              { value: 3, label: "3. 导入剪映 / 导出视频", disabled: !session },
            ]}
          />
        </nav>

        {/* 右：精致 Apple Toolbar 操作组 */}
        <div className="ios-no-drag flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="ios-btn-glass ios-press h-8 px-3 rounded-full text-[12px] font-medium flex items-center gap-1.5"
            title="查看最近排片记录"
          >
            <History size={13} />
            <span className="tabular-nums">记录 ({recentSessions.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="ios-btn-glass ios-press h-8 px-3 rounded-full text-[12px] font-medium flex items-center gap-1.5"
            title="设置与 AI 增强"
          >
            <Settings size={13} />
            <span>设置</span>
            {env?.aiConfigured && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: "var(--ios-purple)" }}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="ios-btn-glass ios-press w-8 h-8 rounded-full flex items-center justify-center"
            aria-label="切换亮暗主题"
            title={theme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </header>

      {/* 主内容流 */}
      <main className="flex-1 overflow-y-auto ios-scroll px-6 py-6">
        <div className="max-w-5xl mx-auto space-y-5">
          {errorBanner && (
            <div
              className="rounded-2xl px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ios-page-enter"
              style={{
                background: "var(--ios-red-tint)",
                border: "1px solid var(--ios-red-border)",
                color: "var(--ios-red-text)",
              }}
            >
              <div className="flex items-center gap-2 select-text">
                <AlertTriangle size={15} className="shrink-0" />
                <span>{errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="p-1 rounded-full hover:bg-black/5"
                aria-label="关闭错误提示"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {step === 1 && (
            <Step1Inputs
              env={env}
              episodesDir={episodesDir}
              setEpisodesDir={setEpisodesDir}
              templatePngPath={templatePngPath}
              setTemplatePngPath={setTemplatePngPath}
              enableTemplate={enableTemplate}
              setEnableTemplate={setEnableTemplate}
              outrosDir={outrosDir}
              setOutrosDir={setOutrosDir}
              enableOutro={enableOutro}
              setEnableOutro={setEnableOutro}
              clipCount={clipCount}
              setClipCount={setClipCount}
              minDurationMin={minDurationMin}
              setMinDurationMin={setMinDurationMin}
              maxDurationMin={maxDurationMin}
              setMaxDurationMin={setMaxDurationMin}
              analysisMode={analysisMode}
              setAnalysisMode={setAnalysisMode}
              thinkingDepth={thinkingDepth}
              setThinkingDepth={setThinkingDepth}
              visionQuality={visionQuality}
              setVisionQuality={setVisionQuality}
              pacingStrategy={pacingStrategy}
              setPacingStrategy={setPacingStrategy}
              inspection={inspection}
              inspecting={inspecting}
              overlayPreview={overlayPreview}
              previewingOverlay={previewingOverlay}
              busyLabel={busyLabel}
              onInspect={triggerInspect}
              onPreviewOverlay={(p) => triggerOverlayPreview(p)}
              onClearOverlay={() => {
                setTemplatePngPath("");
                setOverlayPreview(null);
              }}
              onPickEpisodesDir={handlePickEpisodesDir}
              onPickTemplatePng={handlePickTemplatePng}
              onPickOutrosDir={handlePickOutrosDir}
              onCreateDemo={handleCreateDemo}
              onGeneratePlan={handleGeneratePlan}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}

          {step === 2 && session && (
            <Step2Review
              session={session}
              onBackToStep1={() => setStep(1)}
              onNextToStep3={() => setStep(3)}
              onNudge={handleNudge}
              onTitleBlur={handleTitleBlur}
              onSpawnVariant={handleSpawnVariant}
              onDeleteClip={handleDeleteClip}
              onExportSingleMp4={(no) => handleExportMp4([no])}
            />
          )}

          {step === 3 && session && (
            <Step3Deliver
              session={session}
              env={env}
              draftNameInput={draftNameInput}
              setDraftNameInput={setDraftNameInput}
              draftsRootInput={draftsRootInput}
              setDraftsRootInput={setDraftsRootInput}
              draftResult={draftResult}
              mp4Result={mp4Result}
              busyLabel={busyLabel}
              jianyingNotice={jianyingNotice}
              refreshingJianying={refreshingJianying}
              closingJianying={closingJianying}
              onRefreshJianyingStatus={() => handleRefreshJianyingStatus(false)}
              onCloseJianying={handleCloseJianying}
              onLaunchJianying={handleLaunchJianying}
              onBackToStep2={() => setStep(2)}
              onPickDraftsRoot={async () => {
                const p = await window.muxi.pickDirectory(
                  "选择剪映 JianyingPro Drafts 目录",
                  draftsRootInput,
                );
                if (p) setDraftsRootInput(p);
              }}
              onExportJianying={handleExportJianying}
              onExportAllMp4={() => handleExportMp4()}
              onOpenPath={async (target) => {
                await window.muxi.openPath(target);
              }}
            />
          )}
        </div>
      </main>

      {/* 任务进度 HUD */}
      <AppleProgressHud
        busyLabel={busyLabel}
        progress={progress}
        onCancel={() => void window.muxi.cancelActiveTask()}
      />

      {/* 偏好设置与 AI 增强 Modal Sheet */}
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        cfgDraftsRoot={cfgDraftsRoot}
        setCfgDraftsRoot={setCfgDraftsRoot}
        cfgOutrosDir={cfgOutrosDir}
        setCfgOutrosDir={setCfgOutrosDir}
        cfgVendor={cfgVendor}
        setCfgVendor={setCfgVendor}
        cfgBaseUrl={cfgBaseUrl}
        setCfgBaseUrl={setCfgBaseUrl}
        cfgModel={cfgModel}
        setCfgModel={setCfgModel}
        cfgApiKey={cfgApiKey}
        setCfgApiKey={setCfgApiKey}
        aiTestStatus={aiTestStatus}
        fetchedModels={fetchedModels}
        fetchingModels={fetchingModels}
        onFetchModels={handleFetchModels}
        onPickDraftsRoot={async () => {
          const p = await window.muxi.pickDirectory("选择剪映草稿根目录", cfgDraftsRoot);
          if (p) setCfgDraftsRoot(p);
        }}
        onPickOutrosDir={async () => {
          const p = await window.muxi.pickDirectory("选择常用片尾目录", cfgOutrosDir);
          if (p) setCfgOutrosDir(p);
        }}
        onClearApiKey={async () => {
          const s = await window.muxi.saveSettings({ apiKey: "__CLEAR__" });
          setSettings(s);
          setFetchedModels([]);
          setEnv(await window.muxi.getEnvironment());
          setAiTestStatus("已清除 API Key");
        }}
        onTestAi={handleTestAi}
        onSaveSettings={handleSaveSettings}
      />

      {/* 最近排片记录 Modal Sheet */}
      <HistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        recentSessions={recentSessions}
        onLoadRecent={handleLoadRecent}
      />
    </div>
  );
}
