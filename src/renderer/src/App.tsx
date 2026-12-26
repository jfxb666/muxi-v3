import {
  AlertTriangle,
  Command,
  Copy,
  FileText,
  History,
  Home,
  Minus,
  Moon,
  Settings,
  Sparkles,
  Square,
  Sun,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  BatchExportCompletedResultDto,
  RecentSessionSummaryDto,
  UpdateCheckResultDto,
} from "../../shared/duanju-ipc";
import muxiAppIcon from "./assets/muxi-app-icon.png";
import { AppleProgressHud, AppleSegmentedControl } from "./components/AppleUi";
import { MuxiSplashScreen } from "./components/CinematicLoader";
import { CommandPaletteModal, type CommandPaletteAction } from "./components/CommandPaletteModal";
import { EnvSetupModal } from "./components/EnvSetupModal";
import { HomeLaunchpad } from "./components/HomeLaunchpad";
import { JobDock } from "./components/JobDock";
import { MashupStep1Inputs } from "./components/MashupStep1Inputs";
import { MashupStep2Review } from "./components/MashupStep2Review";
import { MashupStep3Deliver } from "./components/MashupStep3Deliver";
import { HistorySheet, SettingsSheet, type SettingsTabId } from "./components/Modals";
import { QuickModelSwitcher } from "./components/QuickModelSwitcher";
import { RunLogDrawer } from "./components/RunLogDrawer";
import { Step1Inputs } from "./components/Step1Inputs";
import { Step2Review } from "./components/Step2Review";
import { Step3Deliver } from "./components/Step3Deliver";
import { ToastHost, type ToastItem, type ToastTone } from "./components/ToastHost";
import { UpdateCenterModal } from "./components/UpdateCenterModal";
import { type MashupStepId, useMashupWorkflow } from "./hooks/useMashupWorkflow";
import { type StepId, useMuxiWorkflow } from "./hooks/useMuxiWorkflow";

export function App() {
  let loadMashupById: ((sid: string) => Promise<boolean>) | null = null;

  const wf = useMuxiWorkflow({
    onMashupJobCompleted: (sessionId) => {
      void (async () => {
        if (loadMashupById) {
          const ok = await loadMashupById(sessionId);
          if (ok) wf.setActiveView("mashup");
        }
      })();
    },
  });

  const mashup = useMashupWorkflow({
    onStartBackgroundJob: (jobId, label) => wf.startForegroundBackgroundJob(jobId, label),
    onError: (msg) => wf.setErrorBanner(msg),
    onRefreshRecents: () => wf.refreshRecents(),
  });
  loadMashupById = mashup.loadExistingSession;

  // Auto-hydrate Mashup outro paths from persisted Settings once settings finish loading
  useEffect(() => {
    if (!wf.settings) return;
    if (!mashup.outrosDir && wf.settings.defaultOutrosDir) {
      mashup.setOutrosDir(wf.settings.defaultOutrosDir);
    }
    if (!mashup.portraitOutrosDir && wf.settings.portraitOutrosDir) {
      mashup.setPortraitOutrosDir(wf.settings.portraitOutrosDir);
    }
    if (!mashup.landscapeOutrosDir && wf.settings.landscapeOutrosDir) {
      mashup.setLandscapeOutrosDir(wf.settings.landscapeOutrosDir);
    }
  }, [wf.settings?.defaultOutrosDir, wf.settings?.portraitOutrosDir, wf.settings?.landscapeOutrosDir]);

  const activeSessionId =
    wf.activeView === "mashup"
      ? mashup.session?.sessionId ?? wf.session?.sessionId
      : wf.session?.sessionId ?? mashup.session?.sessionId;

  const [batchExporting, setBatchExporting] = useState(false);
  const [batchExportResult, setBatchExportResult] = useState<BatchExportCompletedResultDto | null>(null);
  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateCheckResult, setUpdateCheckResult] = useState<UpdateCheckResultDto | null>(null);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId | undefined>(undefined);
  const [hookGeneCount, setHookGeneCount] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const openSettingsAtTab = useCallback(
    (tab?: SettingsTabId) => {
      setSettingsInitialTab(tab);
      wf.setSettingsOpen(true);
    },
    [wf],
  );

  const refreshHookGeneCount = useCallback(async () => {
    try {
      const genes = await window.muxi.listHookGenes?.(100);
      if (Array.isArray(genes)) setHookGeneCount(genes.length);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshHookGeneCount();
  }, [refreshHookGeneCount, wf.settingsOpen]);

  const pushToast = useCallback((message: string, tone: ToastTone = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 2800);
  }, []);

  // Silent non-blocking GitHub release check 4s after startup
  useEffect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await window.muxi.checkForUpdates?.();
          if (res) {
            setUpdateCheckResult(res);
            if (res.hasUpdate) {
              pushToast(`发现 GitHub 新版本 v${res.latestVersion}，点击顶部版本号查看更新`, "info");
            }
          }
        } catch {
          // silently ignore offline/startup network errors
        }
      })();
    }, 4000);
    return () => clearTimeout(timer);
  }, [pushToast]);

  // v1.0 Global keyboard shortcuts (Escape / Ctrl+, / Ctrl+L / Ctrl+H)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        if (cmdPaletteOpen) {
          setCmdPaletteOpen(false);
          return;
        }
        if (mashup.videoPreview) {
          mashup.closeVideoPreview();
          return;
        }
        if (envModalOpen || updateModalOpen) {
          // Handled inside modal's own AppleSheet so mid-download/install close guards are respected
          return;
        }
        if (wf.runLogOpen) {
          wf.setRunLogOpen(false);
          return;
        }
        if (wf.settingsOpen) {
          wf.setSettingsOpen(false);
          return;
        }
        if (wf.historyOpen) {
          wf.setHistoryOpen(false);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdPaletteOpen((v) => !v);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        if (wf.settingsOpen) wf.setSettingsOpen(false);
        else openSettingsAtTab("ai");
        return;
      }

      if (!isEditingInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
        if (activeSessionId) {
          e.preventDefault();
          void wf.handleOpenRunLog(activeSessionId);
        }
        return;
      }

      if (!isEditingInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "h") {
        e.preventDefault();
        wf.setHistoryOpen(!wf.historyOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeSessionId,
    cmdPaletteOpen,
    envModalOpen,
    updateModalOpen,
    mashup.videoPreview,
    mashup.closeVideoPreview,
    openSettingsAtTab,
    wf.runLogOpen,
    wf.settingsOpen,
    wf.historyOpen,
  ]);

  const commandActions = useMemo<CommandPaletteAction[]>(
    () => [
      {
        id: "go-home",
        label: "返回首页驾驶舱",
        subtitle: "双工作流入口与历史项目总览",
        group: "工作流",
        keywords: "home 首页 开始页 launchpad",
        onSelect: () => wf.setActiveView("home"),
      },
      {
        id: "go-series",
        label: "进入「原片短剧切片」工作流",
        subtitle: "高光开头 + 悬念结尾 + 04 静音闸门批量出片",
        group: "工作流",
        keywords: "series 短剧 切片 原片 排片",
        onSelect: () => wf.setActiveView("series"),
      },
      {
        id: "go-mashup",
        label: "进入「多源爆款混剪」工作流",
        subtitle: "深度过原创三板斧 + 跨源响度 + 自动闪避 BGM + 3秒配音",
        group: "工作流",
        keywords: "mashup 混剪 二创 过原创 配音",
        onSelect: () => wf.setActiveView("mashup"),
      },
      {
        id: "open-analytics",
        label: "打开「投流数据飞轮 & 爆款钩子基因库」",
        subtitle: `导入抖音/快手 CSV 复盘反哺 AI 导演（当前 ${hookGeneCount} 条基因）`,
        group: "工具与设置",
        keywords: "analytics csv 飞轮 基因 投流 复盘 抖音 快手",
        onSelect: () => openSettingsAtTab("analytics"),
      },
      {
        id: "open-settings",
        label: "打开偏好设置 & AI 模型中心",
        subtitle: "管理多中转站、竖横双片尾、代理与 AES-256-GCM 换机备份",
        group: "工具与设置",
        keywords: "settings 设置 ai 模型 备份 代理 proxy",
        shortcut: "Ctrl+,",
        onSelect: () => openSettingsAtTab("ai"),
      },
      {
        id: "open-runlog",
        label: "查看当前会话完整运行日志与 Diff",
        subtitle: "审阅 AI 决策判词、04 音频修正记录与打包导出审计包",
        group: "工具与设置",
        keywords: "log 日志 diff 审计",
        shortcut: "Ctrl+L",
        disabled: !activeSessionId,
        onSelect: () => void wf.handleOpenRunLog(activeSessionId),
      },
      {
        id: "open-history",
        label: "打开最近项目历史记录",
        subtitle: `共 ${wf.recentSessions.length} 条历史切片与混剪记录`,
        group: "工具与设置",
        keywords: "history 历史 记录 项目",
        shortcut: "Ctrl+H",
        onSelect: () => wf.setHistoryOpen(true),
      },
      {
        id: "open-env",
        label: "运行环境体检与一键自动安装",
        subtitle: "检查 FFmpeg / Whisper / WinOCR / GPU 硬编组件",
        group: "工具与设置",
        keywords: "env 环境 ffmpeg whisper ocr 安装",
        onSelect: () => setEnvModalOpen(true),
      },
      {
        id: "open-update",
        label: "检查 GitHub 新版本与更新日志",
        subtitle: `当前版本 v${wf.env?.appVersion || "2.0.0"}`,
        group: "工具与设置",
        keywords: "update 更新 版本 changelog github release",
        onSelect: () => setUpdateModalOpen(true),
      },
      {
        id: "theme-light",
        label: "切换为「浅色液态玻璃」外观",
        group: "外观主题",
        keywords: "light 浅色 白色 主题 theme",
        onSelect: () => wf.setTheme("light"),
      },
      {
        id: "theme-dark",
        label: "切换为「深色 OLED」外观",
        group: "外观主题",
        keywords: "dark 深色 暗黑 主题 theme",
        onSelect: () => wf.setTheme("dark"),
      },
      {
        id: "theme-anime",
        label: "切换为「黄昏星海」二次元主题",
        group: "外观主题",
        keywords: "anime 星海 二次元 主题 theme",
        onSelect: () => wf.setTheme("anime"),
      },
    ],
    [activeSessionId, hookGeneCount, openSettingsAtTab, wf],
  );

  const handleBatchExportCompleted = async (target: "jianying" | "mp4") => {
    const doneMap = new Map<string, { sessionId: string; workflowKind: "series" | "mashup" }>();
    for (const job of wf.jobs) {
      if (job.status === "completed" && job.sessionId && (job.kind === "generate_plan" || job.kind === "mashup_plan")) {
        doneMap.set(job.sessionId, {
          sessionId: job.sessionId,
          workflowKind: job.kind === "mashup_plan" ? "mashup" : "series",
        });
      }
    }
    const items = [...doneMap.values()];
    if (items.length === 0) return;

    let outputDir: string | undefined;
    if (target === "mp4") {
      const picked = await window.muxi.pickDirectory("选择批量交付总输出目录（每部剧自动创建子文件夹）");
      if (!picked) return;
      outputDir = picked;
    }

    setBatchExporting(true);
    wf.setErrorBanner(null);
    try {
      const res = await window.muxi.batchExportCompletedJobs({
        items,
        target,
        outputDir,
        draftsRoot: wf.draftsRootInput || undefined,
        includeAuditBundle: wf.includeAuditBundle,
      });
      setBatchExportResult(res);
      pushToast(`批量交付完成：成功 ${res.successCount}/${res.totalCount} 部短剧`, "success");
      await wf.refreshRecents();
    } catch (err) {
      wf.setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchExporting(false);
    }
  };

  const handleOpenRecentItem = async (item: RecentSessionSummaryDto) => {
    wf.setHistoryOpen(false);
    if (item.workflowKind === "mashup") {
      const ok = await mashup.loadExistingSession(item.sessionId);
      if (ok) wf.setActiveView("mashup");
    } else {
      await wf.handleLoadRecent(item.sessionId);
      wf.setActiveView("series");
    }
  };

  return (
    <div
      data-maximized={wf.isMaximized ? "true" : "false"}
      className="ios-window-shell ios-app-canvas h-screen flex flex-col overflow-hidden select-none"
    >
      <MuxiSplashScreen ready={Boolean(wf.env)} />
      {/* Apple Unified Frosted Glass 顶部一体导航栏 */}
      <header className="ios-toolbar ios-window-drag relative shrink-0 flex items-center justify-between px-3 gap-2 z-30">
        <div className="ios-no-drag flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => wf.setActiveView("home")}
            className="ios-press flex items-center gap-1.5 rounded-xl pr-1 py-0.5 hover:bg-black/5 transition-colors"
            title="返回 MUXI 双入口开始页"
          >
            <img
              src={muxiAppIcon}
              alt="MUXI 图标"
              className="w-7 h-7 rounded-[8px] shrink-0 object-cover shadow-sm"
              draggable={false}
            />
            {wf.activeView === "home" && (
              <span className="font-bold text-[14.5px] tracking-tight whitespace-nowrap">
                MUXI 短剧快剪
              </span>
            )}
          </button>

          {wf.activeView !== "home" && (
            <button
              type="button"
              onClick={() => wf.setActiveView("home")}
              className="ios-btn-glass ios-press h-7 px-2.5 rounded-full text-[11px] font-semibold flex items-center gap-1 shrink-0"
              title="返回双入口开始页"
            >
              <Home size={11} />
              <span>首页</span>
            </button>
          )}

          {wf.env && (
            <>
              <button
                type="button"
                onClick={() => setEnvModalOpen(true)}
                className="ios-press inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 cursor-pointer"
                title="点击打开运行环境体检与一键自动安装中心"
                style={
                  wf.env.ffmpegAvailable
                    ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                    : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: wf.env.ffmpegAvailable ? "var(--ios-green)" : "var(--ios-red)" }}
                />
                <span>{wf.env.ffmpegAvailable ? "内置媒体引擎就绪" : "环境缺失 · 点此自动安装"}</span>
              </button>

              <button
                type="button"
                onClick={() => setUpdateModalOpen(true)}
                className="ios-btn-glass ios-press inline-flex items-center gap-1 text-[10.5px] font-mono font-semibold px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 cursor-pointer"
                title={
                  updateCheckResult?.hasUpdate
                    ? `发现新版本 v${updateCheckResult.latestVersion}，点击查看更新内容并升级`
                    : `当前版本 v${wf.env.appVersion}，点击检查 GitHub 更新或查看更新日志`
                }
              >
                <span>v{wf.env.appVersion}</span>
                {updateCheckResult?.hasUpdate && (
                  <span
                    className="w-1.5 h-1.5 rounded-full animate-pulse"
                    style={{ background: "var(--ios-purple)" }}
                  />
                )}
              </button>
            </>
          )}
        </div>

        {/* 中央上下文导航：工作流内显示紧凑三步导航，确保 1320px 下绝不挤压左右按钮 */}
        <nav aria-label="工作流步骤" className="ios-no-drag shrink-0">
          {wf.activeView === "series" && (
            <AppleSegmentedControl<StepId>
              ariaLabel="剪辑步骤"
              value={wf.step}
              onChange={(next) => {
                if (next === 1 || wf.session) wf.setStep(next);
              }}
              options={[
                { value: 1, label: "1. 放入素材", done: Boolean(wf.inspection) },
                {
                  value: 2,
                  label: "2. 预览微调",
                  disabled: !wf.session,
                  done: Boolean(wf.session && wf.step === 3),
                },
                { value: 3, label: "3. 剪映/导出", disabled: !wf.session },
              ]}
            />
          )}
          {wf.activeView === "mashup" && (
            <AppleSegmentedControl<MashupStepId>
              ariaLabel="混剪步骤"
              value={mashup.step}
              onChange={(next) => {
                if (next === 1 || mashup.session) mashup.setStep(next);
              }}
              options={[
                { value: 1, label: "1. 混剪素材", done: Boolean(mashup.inspection) },
                {
                  value: 2,
                  label: "2. 矩阵体检",
                  disabled: !mashup.session,
                  done: Boolean(mashup.session && mashup.step === 3),
                },
                { value: 3, label: "3. 剪映/导出", disabled: !mashup.session },
              ]}
            />
          )}
        </nav>

        <div className="ios-no-drag flex items-center gap-1.5 shrink-0">
          <QuickModelSwitcher
            registry={wf.providerRegistry}
            onSelectPrimaryModel={async (ref) => {
              await wf.handleQuickSwitchModel(ref);
              const modelLabel = ref.includes("::") ? ref.split("::").slice(1).join("::") : ref;
              pushToast(`已切换主力模型：${modelLabel}`, "success");
            }}
            onOpenSettings={() => wf.setSettingsOpen(true)}
          />

          <button
            type="button"
            onClick={() => setCmdPaletteOpen(true)}
            className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[11.5px] font-medium flex items-center gap-1"
            title="打开全局快速命令面板与最近项目搜索 (Ctrl+K)"
          >
            <Command size={12} />
            <kbd className="font-mono text-[10.5px] opacity-80">Ctrl+K</kbd>
          </button>

          <button
            type="button"
            onClick={() => void wf.handleOpenRunLog(activeSessionId)}
            disabled={!activeSessionId}
            className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[12px] font-medium flex items-center gap-1 disabled:opacity-40"
            title="查看完整运行日志、改动前后 Diff 与 AI 选点审计 (Ctrl+L)"
          >
            <FileText size={13} />
            <span>运行日志</span>
          </button>

          <button
            type="button"
            onClick={() => wf.setHistoryOpen(true)}
            className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[12px] font-medium flex items-center gap-1"
            title="查看最近短剧切片与多源混剪记录 (Ctrl+H)"
          >
            <History size={13} />
            <span className="tabular-nums">记录 ({wf.recentSessions.length})</span>
          </button>

          <button
            type="button"
            onClick={() => wf.setSettingsOpen(true)}
            className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[12px] font-medium flex items-center gap-1"
            title="设置与 Magpie 多自定义 AI 模型中心 (Ctrl+,)"
          >
            <Settings size={13} />
            <span>设置</span>
            {wf.env?.aiConfigured && (
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--ios-purple)" }} />
            )}
          </button>

          {/* 3 模式主题切换胶囊 */}
          <div
            role="group"
            aria-label="外观主题切换"
            className="inline-flex items-center p-0.5 rounded-full gap-0.5"
            style={{ background: "var(--ios-inset)", border: "1px solid var(--ios-separator)" }}
          >
            <button
              type="button"
              onClick={() => wf.setTheme("light")}
              aria-label="浅色外观"
              aria-pressed={wf.theme === "light"}
              className="ios-press w-7 h-7 rounded-full flex items-center justify-center transition-all"
              style={
                wf.theme === "light"
                  ? { background: "var(--ios-segment-thumb)", color: "var(--ios-blue-text)", boxShadow: "var(--ios-segment-shadow)" }
                  : { color: "var(--ios-label-3)" }
              }
            >
              <Sun size={13} />
            </button>
            <button
              type="button"
              onClick={() => wf.setTheme("dark")}
              aria-label="深色外观"
              aria-pressed={wf.theme === "dark"}
              className="ios-press w-7 h-7 rounded-full flex items-center justify-center transition-all"
              style={
                wf.theme === "dark"
                  ? { background: "var(--ios-segment-thumb)", color: "var(--ios-blue-text)", boxShadow: "var(--ios-segment-shadow)" }
                  : { color: "var(--ios-label-3)" }
              }
            >
              <Moon size={13} />
            </button>
            <button
              type="button"
              onClick={() => wf.setTheme("anime")}
              aria-label="二次元黄昏星海主题"
              aria-pressed={wf.theme === "anime"}
              className="ios-press h-7 px-2 rounded-full flex items-center gap-1 text-[11px] font-semibold transition-all"
              style={
                wf.theme === "anime"
                  ? { background: "linear-gradient(135deg, #38BDF8 0%, #8B5CF6 55%, #EC4899 100%)", color: "#FFFFFF", boxShadow: "0 2px 8px rgba(236, 72, 153, 0.36)" }
                  : { color: "var(--ios-label-2)" }
              }
            >
              <Sparkles size={11} />
              <span>星海</span>
            </button>
          </div>

          <span className="w-px h-4 mx-0.5" style={{ background: "var(--ios-separator-strong)" }} aria-hidden="true" />

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void wf.handleWindowControl("minimize")}
              aria-label="最小化窗口"
              className="ios-win-ctrl ios-press"
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              onClick={() => void wf.handleWindowControl("toggleMaximize")}
              aria-label={wf.isMaximized ? "还原窗口" : "最大化窗口"}
              className="ios-win-ctrl ios-press"
            >
              {wf.isMaximized ? <Copy size={11} /> : <Square size={11} />}
            </button>
            <button
              type="button"
              onClick={() => void wf.handleWindowControl("close")}
              aria-label="关闭窗口"
              className="ios-win-ctrl ios-win-ctrl-close ios-press"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      </header>

      {/* 主内容流 */}
      <main className="flex-1 overflow-y-auto ios-scroll px-6 py-6">
        <div className="max-w-5xl mx-auto space-y-5">
          {wf.errorBanner && (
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
                <span>{wf.errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => wf.setErrorBanner(null)}
                className="p-1 rounded-full hover:bg-black/5"
                aria-label="关闭错误提示"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {wf.env && (!wf.env.ffmpegAvailable || !wf.env.whisperAvailable) && (
            <div
              className="rounded-2xl px-4 py-3 text-[12.5px] flex flex-wrap items-center justify-between gap-3 ios-page-enter"
              style={{
                background: "var(--ios-orange-tint)",
                border: "1px solid var(--ios-orange-border)",
                color: "var(--ios-orange-text)",
              }}
            >
              <div className="flex items-center gap-2">
                <AlertTriangle size={15} className="shrink-0" />
                <span>
                  检测到新电脑缺少部分本地媒体/语音组件（除剪映外其余均可自动下载安装）。
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEnvModalOpen(true)}
                className="ios-btn-primary ios-press px-3 py-1 text-[11.5px] font-semibold"
              >
                一键自动安装环境
              </button>
            </div>
          )}

          {/* View 0: Dual-Entry Home Launchpad */}
          {wf.activeView === "home" && (
            <HomeLaunchpad
              env={wf.env}
              recentSessions={wf.recentSessions}
              jobs={wf.jobs}
              hookGeneCount={hookGeneCount}
              onEnterSeries={() => wf.setActiveView("series")}
              onEnterMashup={() => wf.setActiveView("mashup")}
              onOpenRecent={(item) => void handleOpenRecentItem(item)}
              onOpenSettings={() => openSettingsAtTab("ai")}
              onOpenAnalytics={() => openSettingsAtTab("analytics")}
              onOpenCommandPalette={() => setCmdPaletteOpen(true)}
              onOpenEnvSetup={() => setEnvModalOpen(true)}
              onOpenUpdateCenter={() => setUpdateModalOpen(true)}
              hasUpdateAvailable={Boolean(updateCheckResult?.hasUpdate)}
            />
          )}

          {/* View 1: Original Short Drama Slicer */}
          {wf.activeView === "series" && wf.step === 1 && (
            <Step1Inputs
              env={wf.env}
              episodesDir={wf.episodesDir}
              setEpisodesDir={wf.setEpisodesDir}
              customDramaTitle={wf.customDramaTitle}
              setCustomDramaTitle={wf.setCustomDramaTitle}
              templatePngPath={wf.templatePngPath}
              setTemplatePngPath={wf.setTemplatePngPath}
              enableTemplate={wf.enableTemplate}
              setEnableTemplate={wf.setEnableTemplate}
              outrosDir={wf.outrosDir}
              setOutrosDir={wf.setOutrosDir}
              enableOutro={wf.enableOutro}
              setEnableOutro={wf.setEnableOutro}
              clipCount={wf.clipCount}
              setClipCount={wf.setClipCount}
              minDurationMin={wf.minDurationMin}
              setMinDurationMin={wf.setMinDurationMin}
              maxDurationMin={wf.maxDurationMin}
              setMaxDurationMin={wf.setMaxDurationMin}
              analysisMode={wf.analysisMode}
              setAnalysisMode={wf.setAnalysisMode}
              thinkingDepth={wf.thinkingDepth}
              setThinkingDepth={wf.setThinkingDepth}
              visionQuality={wf.visionQuality}
              setVisionQuality={wf.setVisionQuality}
              pacingStrategy={wf.pacingStrategy}
              setPacingStrategy={wf.setPacingStrategy}
              inspection={wf.inspection}
              inspecting={wf.inspecting}
              overlayPreview={wf.overlayPreview}
              previewingOverlay={wf.previewingOverlay}
              busyLabel={wf.busyLabel}
              onInspect={wf.triggerInspect}
              onPreviewOverlay={(p) => wf.triggerOverlayPreview(p)}
              onClearOverlay={wf.clearOverlay}
              onPickEpisodesDir={wf.handlePickEpisodesDir}
              onPickTemplatePng={wf.handlePickTemplatePng}
              onPickOutrosDir={wf.handlePickOutrosDir}
              onCreateDemo={wf.handleCreateDemo}
              onGeneratePlan={wf.handleGeneratePlan}
              onOpenSettings={() => wf.setSettingsOpen(true)}
              onToast={pushToast}
            />
          )}

          {wf.activeView === "series" && wf.step === 2 && wf.session && (
            <Step2Review
              session={wf.session}
              onBackToStep1={() => wf.setStep(1)}
              onNextToStep3={() => wf.setStep(3)}
              rerunningAi={wf.rerunningSeriesAi}
              onRerunAi={wf.handleRerunSeriesAi}
              onNudge={wf.handleNudge}
              onTitleBlur={wf.handleTitleBlur}
              onAudioGainChange={wf.handleAudioGainChange}
              onBatchAudioGainChange={wf.handleBatchAudioGainChange}
              onSpawnVariant={wf.handleSpawnVariant}
              onSwapEnding={wf.handleSwapEnding}
              onSwitchOpenAnchor={wf.handleSwitchOpenAnchor}
              onExactTrim={wf.handleExactTrim}
              onOpenRunLog={() => void wf.handleOpenRunLog(wf.session?.sessionId)}
              onDeleteClip={wf.handleDeleteClip}
              onRepairClipHealth={wf.handleRepairClipHealth}
              onRepairAllHealth={wf.handleRepairAllHealth}
              onExportSingleMp4={(no) => wf.handleExportMp4([no])}
              onToast={pushToast}
            />
          )}

          {wf.activeView === "series" && wf.step === 3 && wf.session && (
            <Step3Deliver
              session={wf.session}
              env={wf.env}
              draftNameInput={wf.draftNameInput}
              setDraftNameInput={wf.setDraftNameInput}
              draftsRootInput={wf.draftsRootInput}
              setDraftsRootInput={wf.setDraftsRootInput}
              includeAuditBundle={wf.includeAuditBundle}
              setIncludeAuditBundle={wf.setIncludeAuditBundle}
              onOpenRunLog={() => void wf.handleOpenRunLog(wf.session?.sessionId)}
              draftResult={wf.draftResult}
              mp4Result={wf.mp4Result}
              busyLabel={wf.busyLabel}
              jianyingNotice={wf.jianyingNotice}
              refreshingJianying={wf.refreshingJianying}
              closingJianying={wf.closingJianying}
              onRefreshJianyingStatus={() => wf.handleRefreshJianyingStatus(false)}
              onCloseJianying={wf.handleCloseJianying}
              onLaunchJianying={wf.handleLaunchJianying}
              onBackToStep2={() => wf.setStep(2)}
              onPickDraftsRoot={async () => {
                const p = await window.muxi.pickDirectory("选择剪映 JianyingPro Drafts 目录", wf.draftsRootInput);
                if (p) wf.setDraftsRootInput(p);
              }}
              onExportJianying={(includeSub) => wf.handleExportJianying(includeSub)}
              onExportAllMp4={() => wf.handleExportMp4()}
              onOpenPath={async (target) => {
                await window.muxi.openPath(target);
              }}
              onToast={pushToast}
            />
          )}

          {/* View 2: Multi-Source Mashup Remixer */}
          {wf.activeView === "mashup" && mashup.step === 1 && (
            <MashupStep1Inputs
              env={wf.env}
              sourcesDir={mashup.sourcesDir}
              setSourcesDir={mashup.setSourcesDir}
              customDramaTitle={mashup.customDramaTitle}
              setCustomDramaTitle={mashup.setCustomDramaTitle}
              outrosDir={mashup.outrosDir}
              setOutrosDir={mashup.setOutrosDir}
              portraitOutrosDir={mashup.portraitOutrosDir}
              setPortraitOutrosDir={mashup.setPortraitOutrosDir}
              landscapeOutrosDir={mashup.landscapeOutrosDir}
              setLandscapeOutrosDir={mashup.setLandscapeOutrosDir}
              enableOutro={mashup.enableOutro}
              setEnableOutro={mashup.setEnableOutro}
              outroSelectionMode={mashup.outroSelectionMode}
              setOutroSelectionMode={mashup.setOutroSelectionMode}
              depthMode={mashup.depthMode}
              setDepthMode={mashup.setDepthMode}
              orientationMode={mashup.orientationMode}
              setOrientationMode={mashup.setOrientationMode}
              aiQualityMode={mashup.aiQualityMode}
              setAiQualityMode={mashup.setAiQualityMode}
              splicePolicy={mashup.splicePolicy}
              setSplicePolicy={mashup.setSplicePolicy}
              durationMode={mashup.durationMode}
              setDurationMode={mashup.setDurationMode}
              clipCount={mashup.clipCount}
              setClipCount={mashup.setClipCount}
              minDurationSec={mashup.minDurationSec}
              setMinDurationSec={mashup.setMinDurationSec}
              maxDurationSec={mashup.maxDurationSec}
              setMaxDurationSec={mashup.setMaxDurationSec}
              softMaxOverrunSec={mashup.softMaxOverrunSec}
              setSoftMaxOverrunSec={mashup.setSoftMaxOverrunSec}
              targetDurationSec={mashup.targetDurationSec}
              setTargetDurationSec={mashup.setTargetDurationSec}
              durationToleranceSec={mashup.durationToleranceSec}
              setDurationToleranceSec={mashup.setDurationToleranceSec}
              enableTransitionWhoosh={mashup.enableTransitionWhoosh}
              setEnableTransitionWhoosh={mashup.setEnableTransitionWhoosh}
              useAiRanking={mashup.useAiRanking}
              setUseAiRanking={mashup.setUseAiRanking}
              inspection={mashup.inspection}
              inspecting={mashup.inspecting}
              batchFolders={mashup.batchFolders}
              selectedBatchPaths={mashup.selectedBatchPaths}
              setSelectedBatchPaths={mashup.setSelectedBatchPaths}
              batchMessage={mashup.batchMessage}
              assetBank={mashup.assetBank}
              selectedExtraHookIds={mashup.selectedExtraHookIds}
              setSelectedExtraHookIds={mashup.setSelectedExtraHookIds}
              onRefreshAssetBank={mashup.refreshAssetBank}
              onInspect={(dir) => mashup.triggerInspect(dir)}
              onPickSourcesDir={mashup.handlePickSourcesDir}
              onPickBatchRootDir={mashup.handlePickBatchRootDir}
              onPickOutrosDir={mashup.handlePickOutrosDir}
              onPickPortraitOutros={mashup.handlePickPortraitOutros}
              onPickLandscapeOutros={mashup.handlePickLandscapeOutros}
              onGeneratePlan={mashup.handleGenerateMashupPlan}
              onEnqueueBatchJobs={mashup.handleEnqueueBatchJobs}
              onAddAssetToBank={mashup.handleAddAssetToBank}
              onDeleteAssetFromBank={mashup.handleDeleteAssetFromBank}
              onOpenSettings={() => wf.setSettingsOpen(true)}
            />
          )}

          {wf.activeView === "mashup" && mashup.step === 2 && mashup.session && (
            <MashupStep2Review
              session={mashup.session}
              playingNote={mashup.playingNote}
              videoPreview={mashup.videoPreview}
              loadingVideoPreview={mashup.loadingVideoPreview}
              rerunningAi={mashup.rerunningAi}
              onBackToStep1={() => mashup.setStep(1)}
              onNextToStep3={() => mashup.setStep(3)}
              onOpenRunLog={() => void wf.handleOpenRunLog(mashup.session?.sessionId)}
              onRerunAi={mashup.handleRerunMashupAi}
              onUpdateSourceBoundary={mashup.handleUpdateSourceBoundary}
              onUpdateClip={mashup.handleUpdateClip}
              onRepairClipHealth={mashup.handleRepairClipHealth}
              onRepairAllHealth={mashup.handleRepairAllHealth}
              onRepairAllClipsHealth={mashup.handleRepairAllHealth}
              onBatchUpdateClips={mashup.handleBatchUpdateMashupClips}
              onSynthesizeVoiceover={mashup.handleSynthesizeVoiceover}
              onPreviewAudio={mashup.handlePreviewAudio}
              onPreviewVideo={mashup.handlePreviewVideo}
              onCloseVideoPreview={mashup.closeVideoPreview}
              onToast={pushToast}
            />
          )}

          {wf.activeView === "mashup" && mashup.step === 3 && mashup.session && (
            <MashupStep3Deliver
              session={mashup.session}
              env={wf.env}
              draftNameInput={mashup.draftNameInput}
              setDraftNameInput={mashup.setDraftNameInput}
              draftsRootInput={wf.draftsRootInput}
              setDraftsRootInput={wf.setDraftsRootInput}
              includeAuditBundle={wf.includeAuditBundle}
              setIncludeAuditBundle={wf.setIncludeAuditBundle}
              draftResult={mashup.draftResult}
              mp4Result={mashup.mp4Result}
              mp4QueuedNotice={mashup.mp4QueuedNotice}
              exporting={mashup.exporting}
              onBackToStep2={() => mashup.setStep(2)}
              onPickDraftsRoot={async () => {
                const p = await window.muxi.pickDirectory("选择剪映 JianyingPro Drafts 目录", wf.draftsRootInput);
                if (p) wf.setDraftsRootInput(p);
              }}
              onRefreshJianying={() => wf.handleRefreshJianyingStatus(false)}
              onCloseJianying={wf.handleCloseJianying}
              onLaunchJianying={wf.handleLaunchJianying}
              onExportJianying={(includeSub) =>
                mashup.handleExportJianying(wf.draftsRootInput, wf.includeAuditBundle, includeSub)
              }
              onExportMp4={(clipNos) => mashup.handleExportMp4(wf.includeAuditBundle, clipNos)}
              onOpenPath={async (target) => {
                await window.muxi.openPath(target);
              }}
              onRepairAllClipsHealth={mashup.handleRepairAllHealth}
              repairingAll={mashup.sessionMutationBusy}
              onToast={pushToast}
            />
          )}
        </div>
      </main>

      <AppleProgressHud
        busyLabel={wf.busyLabel}
        progress={wf.progress}
        dramaTitle={wf.jobs.find((j) => j.jobId === wf.foregroundJobId)?.dramaTitle || wf.customDramaTitle || mashup.customDramaTitle || undefined}
        onCancel={() => void wf.handleCancelForegroundJob()}
        onMinimize={
          wf.foregroundJobId
            ? () => {
                wf.handleMinimizeForegroundJob();
                pushToast("任务已转入后台运行，可继续开启下一部短剧", "info");
              }
            : undefined
        }
      />

      <JobDock
        jobs={wf.jobs}
        hiddenWhileHudOpen={Boolean(wf.busyLabel)}
        batchExporting={batchExporting}
        batchExportResult={batchExportResult}
        onOpenSession={(sid, kind) => {
          if (kind === "mashup_plan" || kind === "mashup_mp4") {
            void (async () => {
              const ok = await mashup.loadExistingSession(sid);
              if (ok) wf.setActiveView("mashup");
            })();
          } else {
            void (async () => {
              await wf.handleLoadRecent(sid);
              wf.setActiveView("series");
            })();
          }
        }}
        onOpenLog={(sid) => void wf.handleOpenRunLog(sid)}
        onCancelJob={wf.handleCancelJob}
        onDismissJob={wf.handleDismissJob}
        onBatchExportCompleted={handleBatchExportCompleted}
        onOpenPath={async (target) => {
          await window.muxi.openPath(target);
        }}
      />

      <RunLogDrawer
        open={wf.runLogOpen}
        onClose={() => wf.setRunLogOpen(false)}
        ledger={wf.runLedger}
        loading={wf.loadingRunLedger}
        exporting={wf.exportingBundle}
        exportMessage={wf.bundleExportMessage}
        onExportBundle={wf.handleExportAuditBundle}
      />

      <SettingsSheet
        open={wf.settingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => wf.setSettingsOpen(false)}
        env={wf.env}
        settings={wf.settings}
        providerRegistry={wf.providerRegistry}
        onRegistryUpdated={(next) => void wf.handleRegistryUpdated(next)}
        onOpenUpdateCenter={() => {
          wf.setSettingsOpen(false);
          setUpdateModalOpen(true);
        }}
        onToast={pushToast}
        cfgDraftsRoot={wf.cfgDraftsRoot}
        setCfgDraftsRoot={wf.setCfgDraftsRoot}
        cfgOutrosDir={wf.cfgOutrosDir}
        setCfgOutrosDir={wf.setCfgOutrosDir}
        cfgPortraitOutrosDir={wf.cfgPortraitOutrosDir}
        setCfgPortraitOutrosDir={wf.setCfgPortraitOutrosDir}
        cfgLandscapeOutrosDir={wf.cfgLandscapeOutrosDir}
        setCfgLandscapeOutrosDir={wf.setCfgLandscapeOutrosDir}
        cfgMaxAiJobs={wf.cfgMaxAiJobs}
        setCfgMaxAiJobs={wf.setCfgMaxAiJobs}
        cfgMaxMediaJobs={wf.cfgMaxMediaJobs}
        setCfgMaxMediaJobs={wf.setCfgMaxMediaJobs}
        cfgEnableHardwareAccel={wf.cfgEnableHardwareAccel}
        setCfgEnableHardwareAccel={wf.setCfgEnableHardwareAccel}
        cfgExportAuditByDefault={wf.cfgExportAuditByDefault}
        setCfgExportAuditByDefault={wf.setCfgExportAuditByDefault}
        cfgFileNamingTemplate={wf.cfgFileNamingTemplate}
        setCfgFileNamingTemplate={wf.setCfgFileNamingTemplate}
        cfgDefaultStartPage={wf.cfgDefaultStartPage}
        setCfgDefaultStartPage={wf.setCfgDefaultStartPage}
        cfgMashupNamingTemplate={wf.cfgMashupNamingTemplate}
        setCfgMashupNamingTemplate={wf.setCfgMashupNamingTemplate}
        cfgHttpProxyUrl={wf.cfgHttpProxyUrl}
        setCfgHttpProxyUrl={wf.setCfgHttpProxyUrl}
        aiTestStatus={wf.aiTestStatus}
        onPickDraftsRoot={async () => {
          const p = await window.muxi.pickDirectory("选择剪映草稿根目录", wf.cfgDraftsRoot);
          if (p) wf.setCfgDraftsRoot(p);
        }}
        onPickOutrosDir={async () => {
          const p = await window.muxi.pickDirectory("选择常用片尾目录", wf.cfgOutrosDir);
          if (p) wf.setCfgOutrosDir(p);
        }}
        onPickPortraitOutros={async (kind) => {
          const p =
            kind === "file"
              ? await window.muxi.pickFile("选择默认竖屏 (9:16) 片尾视频", ["mp4", "mov", "mkv"])
              : await window.muxi.pickDirectory("选择默认竖屏 (9:16) 片尾文件夹", wf.cfgPortraitOutrosDir);
          if (p) wf.setCfgPortraitOutrosDir(p);
        }}
        onPickLandscapeOutros={async (kind) => {
          const p =
            kind === "file"
              ? await window.muxi.pickFile("选择默认横屏 (16:9) 片尾视频", ["mp4", "mov", "mkv"])
              : await window.muxi.pickDirectory("选择默认横屏 (16:9) 片尾文件夹", wf.cfgLandscapeOutrosDir);
          if (p) wf.setCfgLandscapeOutrosDir(p);
        }}
        onExportDiagnostics={wf.handleExportDiagnostics}
        onSaveSettings={async () => {
          await wf.handleSaveSettings();
          pushToast("通用偏好设置已保存", "success");
        }}
      />

      <HistorySheet
        open={wf.historyOpen}
        onClose={() => wf.setHistoryOpen(false)}
        recentSessions={wf.recentSessions}
        onLoadRecent={handleOpenRecentItem}
      />

      <EnvSetupModal
        open={envModalOpen}
        onClose={() => setEnvModalOpen(false)}
        onEnvironmentUpdated={wf.refreshEnvironment}
        onToast={pushToast}
      />

      <UpdateCenterModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        currentVersion={wf.env?.appVersion || "2.0.0"}
        initialCheckResult={updateCheckResult}
        onUpdateCheckResult={setUpdateCheckResult}
        onToast={pushToast}
      />

      <CommandPaletteModal
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        actions={commandActions}
        recentSessions={wf.recentSessions}
        onOpenRecent={(item) => void handleOpenRecentItem(item)}
      />

      <ToastHost toasts={toasts} />
    </div>
  );
}
