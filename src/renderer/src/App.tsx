import { toSafeUiError } from "../../shared/ui-error";
import { getScenarioPreset } from "../../shared/studio-presets";
import {
  AlertTriangle,
  Command,
  Copy,
  FileText,
  History,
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
  BatchExportCompletedInputDto,
  BatchExportCompletedResultDto,
  ExportMp4ResultDto,
  RecentSessionSummaryDto,
  UpdateCheckResultDto,
} from "../../shared/duanju-ipc";
import muxiAppIcon from "./assets/muxi-app-icon.png";
import { AppleProgressHud } from "./components/AppleUi";
import { buildEnvironmentIssues } from "./components/GateBlockerBanner";
import { MuxiSplashScreen } from "./components/CinematicLoader";
import { CommandPaletteModal, type CommandPaletteAction } from "./components/CommandPaletteModal";
import { EnvSetupModal } from "./components/EnvSetupModal";
import { HomeLaunchpad } from "./components/HomeLaunchpad";
import { batchSelectionIssue, completedPlanSessions, JobDock } from "./components/JobDock";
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
import { WorkflowShell } from "./components/WorkflowShell";
import { useMashupWorkflow } from "./hooks/useMashupWorkflow";
import { useMuxiWorkflow } from "./hooks/useMuxiWorkflow";
import { selectCurrentInspection } from "./hooks/useUnifiedProjectState";

type AppToast = Omit<ToastItem, "tone"> & { tone: ToastTone | "error" };

export function batchExportToast(result: BatchExportCompletedResultDto): Pick<AppToast, "message" | "tone"> {
  const { successCount, failedCount } = result;
  // 旧版批量结果和剪映草稿没有逐剧 MP4 质检摘要。
  const items: Array<typeof result.results[number] & Pick<ExportMp4ResultDto, "qcSummary">> = result.results;
  const warned = items.reduce((sum, item) => sum + (item.qcSummary?.warned ?? 0), 0);
  const tone = successCount === 0 ? "error" : failedCount > 0 || warned > 0 ? "info" : "success";
  const warningText = warned > 0 ? `，质检警告 ${warned} 条` : "";
  return {
    tone,
    message: `批量交付${tone === "error" ? "失败" : "完成"}：成功 ${successCount} 部，失败 ${failedCount} 部${warningText}`,
  };
}

export function AppToastHost({ toasts }: { toasts: AppToast[] }) {
  const errors = toasts.filter((toast) => toast.tone === "error");
  const standard = toasts.filter((toast): toast is ToastItem => toast.tone !== "error");
  return (
    <>
      <ToastHost toasts={standard} />
      {errors.length > 0 && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[75] flex flex-col items-center gap-2 pointer-events-none">
          {errors.map((toast) => (
            <div
              key={toast.id}
              role="alert"
              className="ios-page-enter px-4 py-2 rounded-full text-[12.5px] font-semibold flex items-center gap-2 shadow-lg"
              style={{
                background: "var(--ios-card-solid)",
                border: "1px solid var(--ios-red-border)",
                color: "var(--ios-red-text)",
              }}
            >
              <AlertTriangle size={14} className="shrink-0" />
              {toast.message}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function App() {
  let loadMashupById: ((sid: string) => Promise<boolean>) | null = null;

  const wf = useMuxiWorkflow({
    onMashupJobCompleted: (sessionId) => {
      void (async () => {
        try {
          if (loadMashupById) {
            const ok = await loadMashupById(sessionId);
            if (ok) wf.setActiveView("mashup");
          }
        } catch (error) {
          wf.setErrorBanner(toSafeUiError(error).safeMessage);
        }
      })();
    },
  });

  const mashup = useMashupWorkflow({
    jobs: wf.jobs,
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

  const activeFlow = wf.activeView === "mashup" ? mashup : wf;
  const seriesInspection = selectCurrentInspection(wf.episodesDir, wf.inspection);
  const mashupInspection = selectCurrentInspection(mashup.sourcesDir, mashup.inspection);
  const projectName = activeFlow.step === 1
    ? activeFlow.customDramaTitle.trim() || (wf.activeView === "mashup" ? mashupInspection?.dramaTitle : wf.project.title)
    : activeFlow.session?.dramaTitle;
  const mediaReady = wf.env?.ffmpegAvailable && wf.env.ffprobeAvailable;

  const reviewingMashup = wf.activeView === "mashup" && mashup.step === 2;
  useEffect(() => {
    if (!reviewingMashup) mashup.closeVideoPreview();
  }, [reviewingMashup, mashup.closeVideoPreview]);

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
  const [toasts, setToasts] = useState<AppToast[]>([]);

  const openSettingsAtTab = useCallback(
    (tab?: SettingsTabId) => {
      setSettingsInitialTab(tab);
      wf.setSettingsOpen(true);
    },
    [wf],
  );

  const closeSettings = useCallback(() => {
    setSettingsInitialTab(undefined);
    wf.setSettingsOpen(false);
  }, [wf.setSettingsOpen]);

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

  const pushToast = useCallback((message: string, tone: AppToast["tone"] = "info") => {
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
        if (reviewingMashup && (mashup.videoPreview || mashup.loadingVideoPreview)) {
          e.preventDefault();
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
          closeSettings();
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
        if (wf.settingsOpen) closeSettings();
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
    reviewingMashup,
    mashup.loadingVideoPreview,
    mashup.videoPreview,
    mashup.closeVideoPreview,
    openSettingsAtTab,
    closeSettings,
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
        subtitle: "批量选择高光开头与悬念结尾，在句尾停顿处切片",
        group: "工作流",
        keywords: "series 短剧 切片 原片 排片",
        onSelect: () => wf.setActiveView("series"),
      },
      {
        id: "go-mashup",
        label: "进入「多源爆款混剪」工作流",
        subtitle: "拼接多段素材，平衡音量并添加配乐和配音",
        group: "工作流",
        keywords: "mashup 混剪 二创 过原创 配音",
        onSelect: () => wf.setActiveView("mashup"),
      },
      {
        id: "open-analytics",
        label: "打开投流复盘与高光开头库",
        subtitle: `导入抖音或快手报表，复盘 ${hookGeneCount} 条开头的投放效果`,
        group: "工具与设置",
        keywords: "analytics csv 飞轮 基因 投流 复盘 抖音 快手",
        onSelect: () => openSettingsAtTab("analytics"),
      },
      {
        id: "open-settings",
        label: "打开偏好设置与 AI 模型中心",
        subtitle: "管理 AI 服务、横竖屏片尾、网络代理和换机备份",
        group: "工具与设置",
        keywords: "settings 设置 ai 模型 备份 代理 proxy",
        shortcut: "Ctrl+,",
        onSelect: () => openSettingsAtTab("ai"),
      },
      {
        id: "open-runlog",
        label: "查看运行日志与改动记录",
        subtitle: "查看选片理由和音频修正记录，导出审计包",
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
        subtitle: "检查媒体引擎、语音识别、字幕识别与硬件加速",
        group: "工具与设置",
        keywords: "env 环境 ffmpeg whisper ocr 安装",
        onSelect: () => setEnvModalOpen(true),
      },
      {
        id: "open-update",
        label: "检查新版本与更新日志",
        subtitle: wf.env?.appVersion ? `当前版本 v${wf.env.appVersion}` : "查看可用更新",
        group: "工具与设置",
        keywords: "update 更新 版本 changelog github release",
        onSelect: () => setUpdateModalOpen(true),
      },
      {
        id: "theme-light",
        label: "切换为浅色外观",
        group: "外观主题",
        keywords: "light 浅色 白色 主题 theme",
        onSelect: () => wf.setTheme("light"),
      },
      {
        id: "theme-dark",
        label: "切换为深色外观",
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

  const handleBatchExportCompleted = async (
    target: "jianying" | "mp4",
    items: BatchExportCompletedInputDto["items"] = completedPlanSessions(wf.jobs),
  ) => {
    const issue = batchSelectionIssue(items);
    if (issue) {
      pushToast(issue, "warn");
      return;
    }

    setBatchExporting(true);
    wf.setErrorBanner(null);
    try {
      let outputDir: string | undefined;
      if (target === "mp4") {
        const picked = await window.muxi.pickDirectory("选择批量交付总输出目录（每部剧自动创建子文件夹）");
        if (!picked) return;
        outputDir = picked;
      }
      const res = await window.muxi.batchExportCompletedJobs({
        items,
        target,
        outputDir,
        draftsRoot: wf.draftsRootInput || undefined,
        includeAuditBundle: wf.includeAuditBundle,
      });
      setBatchExportResult(res);
      const toast = batchExportToast(res);
      pushToast(toast.message, toast.tone);
      await wf.refreshRecents();
    } catch (err) {
      wf.setErrorBanner(toSafeUiError(err).safeMessage);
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

  const openEnvSetup = () => setEnvModalOpen(true);
  // 第一步由表单根据实际选用的分析模式展示门禁，避免同一个问题播报两次。
  const notices = wf.env && (wf.activeView === "home" || activeFlow.step !== 1)
    ? buildEnvironmentIssues({ env: wf.env, onOpenEnvSetup: openEnvSetup, skipSubtitles: wf.activeView !== "home" })
    : undefined;
  const tasks = (
    <>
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
        onRetryJob={wf.handleRetryJob}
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
    </>
  );

  return (
    <div
      data-maximized={wf.isMaximized ? "true" : "false"}
      className="ios-window-shell ios-app-canvas h-screen flex flex-col overflow-hidden select-none"
    >
      <MuxiSplashScreen ready={Boolean(wf.env)} />
      {/* Apple Unified Frosted Glass 顶部一体导航栏 */}
      <header className="ios-toolbar muxi-toolbar ios-window-drag relative shrink-0 flex items-center justify-between px-3 gap-2 z-30">
        <div className="toolbar-identity ios-no-drag flex items-center gap-1.5 max-[1110px]:gap-1 min-w-0">
          <button
            type="button"
            onClick={() => wf.setActiveView("home")}
            className="muxi-toolbar-brand ios-press flex items-center gap-1.5 pr-1 py-0.5 transition-colors"
            title="返回 MUXI 双入口开始页"
          >
            <img
              src={muxiAppIcon}
              alt="MUXI 图标"
              className="w-7 h-7 rounded-[9px] shrink-0 object-cover shadow-sm"
              draggable={false}
            />
            {wf.activeView === "home" && (
              <span className="font-bold text-[14.5px] tracking-[-0.02em] whitespace-nowrap">
                MUXI<span className="max-[1110px]:sr-only"> 短剧快剪</span>
              </span>
            )}
          </button>

          {wf.env && (
            <>
              <button
                type="button"
                onClick={openEnvSetup}
                className="muxi-badge toolbar-env ios-press cursor-pointer"
                aria-label={mediaReady ? "内置媒体引擎就绪" : "环境缺失 · 点此自动安装"}
                title="点击打开运行环境体检与一键自动安装中心"
                style={
                  mediaReady
                    ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                    : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: mediaReady ? "var(--ios-green)" : "var(--ios-red)" }}
                />
                <span>{mediaReady ? "内置媒体引擎就绪" : "环境缺失 · 点此自动安装"}</span>
              </button>

              <button
                type="button"
                onClick={() => setUpdateModalOpen(true)}
                className="muxi-badge ios-press font-mono cursor-pointer"
                title={
                  updateCheckResult?.hasUpdate
                    ? `发现新版本 v${updateCheckResult.latestVersion}，点击查看更新内容并升级`
                    : `当前版本 v${wf.env.appVersion}，点击检查更新或查看更新日志`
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

        <div className="toolbar-tools ios-no-drag flex max-w-full items-center gap-2 max-[1110px]:gap-1 shrink-0">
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
            <kbd className="max-[620px]:sr-only font-mono text-[10.5px] opacity-80">Ctrl+K</kbd>
          </button>

          <button
            type="button"
            onClick={() => void wf.handleOpenRunLog(activeSessionId)}
            disabled={!activeSessionId}
            className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[12px] font-medium flex items-center gap-1 disabled:opacity-40"
            title={activeSessionId ? "查看运行日志、改动记录与 AI 选片理由 (Ctrl+L)" : "请先生成方案或打开历史项目以查看运行日志"}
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
            onClick={() => openSettingsAtTab()}
            className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[12px] font-medium flex items-center gap-1"
            title="偏好设置与 AI 模型中心 (Ctrl+,)"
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
                  ? { background: "var(--ios-segment-thumb)", color: "var(--ios-ai-text)", boxShadow: "var(--ios-segment-shadow)" }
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

      <WorkflowShell
        activeView={wf.activeView}
        step={activeFlow.step}
        projectName={projectName}
        inspected={Boolean(wf.activeView === "mashup" ? mashupInspection : seriesInspection)}
        hasSession={Boolean(activeFlow.session)}
        onStepChange={activeFlow.setStep}
        onHome={() => wf.setActiveView("home")}
        errorBanner={wf.errorBanner}
        onClearError={() => wf.setErrorBanner(null)}
        notices={notices}
        tasks={tasks}
      >
        {/* View 0: Dual-Entry Home Launchpad */}
        {wf.activeView === "home" && (
          <HomeLaunchpad
            env={wf.env}
            recentSessions={wf.recentSessions}
            jobs={wf.jobs}
            hookGeneCount={hookGeneCount}
            seriesResume={wf.session ? { title: wf.session.dramaTitle, step: wf.step } : undefined}
            mashupResume={mashup.session ? { title: mashup.session.dramaTitle, step: mashup.step } : undefined}
            onEnterSeries={() => wf.setActiveView("series")}
            onEnterMashup={() => wf.setActiveView("mashup")}
            onStartWithPreset={(id) => {
              const preset = getScenarioPreset(id);
              if (!preset) return;
              wf.applyScenarioPreset(preset.id);
              wf.setActiveView("series");
              wf.setStep(1);
            }}
            onOpenRecent={(item) => void handleOpenRecentItem(item)}
            onOpenSettings={() => openSettingsAtTab("ai")}
            onOpenAnalytics={() => openSettingsAtTab("analytics")}
            onOpenCommandPalette={() => setCmdPaletteOpen(true)}
            onOpenEnvSetup={openEnvSetup}
            onOpenUpdateCenter={() => setUpdateModalOpen(true)}
            hasUpdateAvailable={Boolean(updateCheckResult?.hasUpdate)}
          />
        )}

        {/* View 1: Original Short Drama Slicer */}
        {wf.activeView === "series" && wf.step === 1 && (
          <Step1Inputs
            activePresetId={wf.scenarioPresetId}
            onApplyScenarioPreset={wf.applyScenarioPreset}
            packagingConfig={wf.packagingConfig}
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
            inspection={seriesInspection}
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
            onOpenEnvSetup={openEnvSetup}
            onOpenSettings={() => wf.setSettingsOpen(true)}
            onToast={pushToast}
          />
        )}

        {wf.activeView === "series" && wf.step === 2 && wf.session && (
          <Step2Review
            key={wf.session.sessionId}
            session={wf.session}
            packagingConfig={wf.packagingConfig}
            onUpdatePackaging={wf.handleUpdateSeriesPackaging}
            onLoadTranscriptWindow={wf.loadClipTranscriptWindow}
            onUpdateAnchorText={wf.handleUpdateAnchorText}
            onJumpClipToAnchor={wf.handleJumpClipToAnchor}
            onBackToStep1={() => wf.setStep(1)}
            onNextToStep3={() => wf.setStep(3)}
            rerunningAi={wf.rerunningSeriesAi}
            onRerunAi={wf.handleRerunSeriesAi}
            onUpdateRows={wf.handleUpdateRows}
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
            staleTargets={wf.staleTargets}
            mp4Result={wf.mp4Result}
            mp4QueuedNotice={wf.pendingExport}
            onExportMp4={wf.handleExportMp4}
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
            activePresetId={mashup.mashupPresetId}
            onApplyScenarioPreset={mashup.applyMashupScenarioPreset}
            env={wf.env}
            busyLabel={wf.busyLabel}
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
            inspection={mashupInspection}
            inspecting={mashup.inspecting}
            batchFolders={mashup.batchFolders}
            selectedBatchPaths={mashup.selectedBatchPaths}
            setSelectedBatchPaths={mashup.setSelectedBatchPaths}
            batchMessage={mashup.batchMessage}
            assetBank={mashup.assetBank}
            selectedExtraHookIds={mashup.selectedExtraHookIds}
            setSelectedExtraHookIds={mashup.setSelectedExtraHookIds}
            onRefreshAssetBank={mashup.refreshAssetBank}
            batchEnqueueBusy={mashup.batchEnqueueBusy}
            batchEnqueueResult={mashup.batchEnqueueResult}
            onInspect={mashup.triggerInspect}
            onPickSourcesDir={mashup.handlePickSourcesDir}
            onPickBatchRootDir={mashup.handlePickBatchRootDir}
            onPickOutrosDir={mashup.handlePickOutrosDir}
            onPickPortraitOutros={mashup.handlePickPortraitOutros}
            onPickLandscapeOutros={mashup.handlePickLandscapeOutros}
            onGeneratePlan={mashup.handleGenerateMashupPlan}
            onEnqueueBatchJobs={mashup.handleEnqueueBatchJobs}
            onAddAssetToBank={mashup.handleAddAssetToBank}
            onDeleteAssetFromBank={mashup.handleDeleteAssetFromBank}
            onOpenEnvSetup={openEnvSetup}
            onOpenSettings={() => wf.setSettingsOpen(true)}
          />
        )}

        {wf.activeView === "mashup" && mashup.step === 2 && mashup.session && (
          <MashupStep2Review
            key={mashup.session.sessionId}
            initialSafeZonePlatform={mashup.mashupSafeZonePlatform}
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
            staleTargets={mashup.staleTargets}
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
      </WorkflowShell>

      <SettingsSheet
        open={wf.settingsOpen}
        initialTab={settingsInitialTab}
        onClose={closeSettings}
        env={wf.env}
        settings={wf.settings}
        providerRegistry={wf.providerRegistry}
        onRegistryUpdated={(next) => void wf.handleRegistryUpdated(next)}
        onOpenUpdateCenter={() => {
          closeSettings();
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
          const saved = await wf.handleSaveSettings();
          if (saved) pushToast("通用偏好设置已保存", "success");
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

      <AppToastHost toasts={toasts} />
    </div>
  );
}
