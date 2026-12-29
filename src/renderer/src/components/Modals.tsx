import {
  BarChart3,
  ChevronRight,
  Cpu,
  FileDown,
  Film,
  FolderOpen,
  HardDrive,
  History,
  KeyRound,
  Keyboard,
  RefreshCw,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AiProviderRegistryDto,
  AppSettingsDto,
  AppStartPage,
  EnvironmentStatusDto,
  HookPerformanceGeneDto,
  RecentSessionSummaryDto,
  StorageHealthDto,
} from "../../../shared/duanju-ipc";
import { toSafeUiError } from "../../../shared/ui-error";
import { AppleSheet } from "./AppleUi";
import { ProviderRegistryPanel } from "./ProviderRegistryPanel";
import { RuntimePerformance } from "./RuntimePerformance";
import type { ToastTone } from "./ToastHost";

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export type SettingsTabId = "ai" | "paths" | "prefs" | "analytics";

interface SettingsSheetProps {
  open: boolean;
  initialTab?: SettingsTabId;
  onClose: () => void;
  env: EnvironmentStatusDto | null;
  settings: AppSettingsDto | null;
  providerRegistry: AiProviderRegistryDto | null;
  onRegistryUpdated: (next: AiProviderRegistryDto) => void;
  onOpenUpdateCenter?: () => void;
  onToast?: (message: string, tone?: ToastTone) => void;
  cfgDraftsRoot: string;
  setCfgDraftsRoot: (v: string) => void;
  cfgOutrosDir: string;
  setCfgOutrosDir: (v: string) => void;
  cfgPortraitOutrosDir: string;
  setCfgPortraitOutrosDir: (v: string) => void;
  cfgLandscapeOutrosDir: string;
  setCfgLandscapeOutrosDir: (v: string) => void;
  cfgMaxAiJobs: number;
  setCfgMaxAiJobs: (n: number) => void;
  cfgMaxMediaJobs: number;
  setCfgMaxMediaJobs: (n: number) => void;
  cfgEnableHardwareAccel: boolean;
  setCfgEnableHardwareAccel: (b: boolean) => void;
  cfgExportAuditByDefault: boolean;
  setCfgExportAuditByDefault: (b: boolean) => void;
  cfgFileNamingTemplate: string;
  setCfgFileNamingTemplate: (v: string) => void;
  cfgDefaultStartPage: AppStartPage;
  setCfgDefaultStartPage: (v: AppStartPage) => void;
  cfgMashupNamingTemplate: string;
  setCfgMashupNamingTemplate: (v: string) => void;
  cfgHttpProxyUrl?: string;
  setCfgHttpProxyUrl?: (v: string) => void;
  aiTestStatus: string | null;
  onPickDraftsRoot: () => Promise<void>;
  onPickOutrosDir: () => Promise<void>;
  onPickPortraitOutros: (kind: "file" | "dir") => Promise<void>;
  onPickLandscapeOutros: (kind: "file" | "dir") => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  onSaveSettings: () => Promise<void>;
}

export function SettingsSheet({
  open,
  initialTab,
  onClose,
  env,
  providerRegistry,
  onRegistryUpdated,
  onOpenUpdateCenter,
  onToast,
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
  cfgDefaultStartPage,
  setCfgDefaultStartPage,
  cfgMashupNamingTemplate,
  setCfgMashupNamingTemplate,
  cfgHttpProxyUrl,
  setCfgHttpProxyUrl,
  aiTestStatus,
  onPickDraftsRoot,
  onPickOutrosDir,
  onPickPortraitOutros,
  onPickLandscapeOutros,
  onExportDiagnostics,
  onSaveSettings,
}: SettingsSheetProps) {
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab ?? "ai");

  useEffect(() => {
    if (open) setActiveTab(initialTab ?? "ai");
  }, [open, initialTab]);
  const [storageHealth, setStorageHealth] = useState<StorageHealthDto | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [clearingScope, setClearingScope] = useState<"previews" | "all" | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [backupBusy, setBackupBusy] = useState<"export" | "import" | null>(null);
  const [hookGenes, setHookGenes] = useState<HookPerformanceGeneDto[]>([]);
  const [genesBusy, setGenesBusy] = useState(false);
  const clearReason = clearingScope === "previews" ? "正在清理临时预览，请稍候"
    : clearingScope === "all" ? "正在清理全部缓存，请稍候" : undefined;
  const backupReason = backupBusy === "export" ? "正在加密导出迁移包，请稍候"
    : backupBusy === "import" ? "正在解密还原迁移包，请稍候" : undefined;
  const genesReason = genesBusy ? "正在处理投流基因库任务，请稍候" : undefined;

  const refreshHookGenes = async () => {
    try {
      const list = await window.muxi.listHookGenes(50);
      setHookGenes(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (open && activeTab === "analytics") {
      void refreshHookGenes();
    }
  }, [open, activeTab]);

  const handleImportAnalyticsCsvFile = async () => {
    setGenesBusy(true);
    try {
      const res = await window.muxi.importAnalyticsCsv({ filePath: "__PICK__" });
      setHookGenes(res.topGenes);
      onToast?.(
        `已导入 ${res.importedCount} 条投流复盘数据（关联钩子 ${res.matchedHooksCount} 条），现已自动反哺 AI 导演！`,
        "success",
      );
    } catch (err) {
      const msg = toSafeUiError(err).safeMessage;
      if (!msg.includes("已取消")) onToast?.(msg, "warn");
    } finally {
      setGenesBusy(false);
    }
  };

  const handleImportDemoAnalytics = async () => {
    setGenesBusy(true);
    try {
      const sampleCsv = [
        "剧名,视频名称,开头台词,钩子类型,3秒留存率,完播率,点击率,播放量",
        "豪门真千金,01_真千金硬刚假千金,你一个乡下来的保姆女儿也配进我陆家大门？,身份羞辱,58.6%,26.4%,6.8%,32万",
        "豪门真千金,02_遗产遗嘱反转,老爷子把十六亿全留给了病床边的哑巴孙女！,利益炸弹,62.1%,29.2%,7.4%,48万",
        "豪门真千金,03_平淡寒暄开场,大家好今天是个好日子欢迎各位来参加宴会,铺垫寒暄,18.2%,6.5%,1.4%,1.2万",
      ].join("\n");
      const res = await window.muxi.importAnalyticsCsv({ csvText: sampleCsv });
      setHookGenes(res.topGenes);
      onToast?.(`已导入 ${res.importedCount} 条示例投流基因，AI 导演将优先选高留存句式`, "success");
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setGenesBusy(false);
    }
  };

  const handleClearHookGenes = async () => {
    setGenesBusy(true);
    try {
      const res = await window.muxi.clearHookGenes();
      setHookGenes([]);
      onToast?.(`已清空投流基因库（${res.cleared} 条）`, "info");
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setGenesBusy(false);
    }
  };

  const handleSeedHookGenes = async () => {
    setGenesBusy(true);
    try {
      const res = await window.muxi.seedHookGenes();
      setHookGenes(res.topGenes);
      onToast?.(`已从本地历史高分/锁定成片提炼 ${res.importedCount} 条种子基因，已同步反哺 AI 与本地规则！`, "success");
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setGenesBusy(false);
    }
  };

  const handleExportAnalyticsTemplate = async () => {
    setGenesBusy(true);
    try {
      const res = await window.muxi.exportAnalyticsTemplate("__PICK__");
      onToast?.(`已导出含追踪码的回填模板（${res.rowCount} 条）：${res.filePath}`, "success");
    } catch (err) {
      const msg = toSafeUiError(err).safeMessage;
      if (!msg.includes("已取消")) onToast?.(msg, "warn");
    } finally {
      setGenesBusy(false);
    }
  };

  const handleExportEncryptedBackup = async () => {
    if (backupPassphrase.trim().length < 4) {
      onToast?.("请先输入至少 4 位加密口令（换机导入时需要同一口令）", "warn");
      return;
    }
    setBackupBusy("export");
    try {
      const res = await window.muxi.exportEncryptedBackup({
        passphrase: backupPassphrase.trim(),
        filePath: "__PICK__",
      });
      onToast?.(
        `加密迁移包已导出（含 ${res.providerCount} 个 AI 站点与 ${res.kvCount} 项配置）`,
        "success",
      );
    } catch (err) {
      const msg = toSafeUiError(err).safeMessage;
      if (!msg.includes("已取消")) onToast?.(msg, "warn");
    } finally {
      setBackupBusy(null);
    }
  };

  const handleImportEncryptedBackup = async () => {
    if (backupPassphrase.trim().length < 4) {
      onToast?.("请先输入导出迁移包时设置的口令（至少 4 位）", "warn");
      return;
    }
    setBackupBusy("import");
    try {
      const res = await window.muxi.importEncryptedBackup({
        passphrase: backupPassphrase.trim(),
        filePath: "__PICK__",
      });
      const freshReg = await window.muxi.getAiProviderRegistry();
      onRegistryUpdated(freshReg);
      onToast?.(
        `换机迁移还原成功！已用本机加密恢复 ${res.providerCount} 个 AI 站点与 ${res.kvCount} 项配置`,
        "success",
      );
    } catch (err) {
      const msg = toSafeUiError(err).safeMessage;
      if (!msg.includes("已取消")) onToast?.(msg, "warn");
    } finally {
      setBackupBusy(null);
    }
  };

  const refreshStorageHealth = async () => {
    setLoadingStorage(true);
    try {
      const h = await window.muxi.getStorageHealth();
      setStorageHealth(h);
    } catch {
      // ignore
    } finally {
      setLoadingStorage(false);
    }
  };

  useEffect(() => {
    if (open && activeTab === "prefs") {
      void refreshStorageHealth();
    }
  }, [open, activeTab]);

  const handleClearCache = async (scope: "previews" | "all") => {
    setClearingScope(scope);
    try {
      const res = await window.muxi.clearAppCaches(scope);
      setStorageHealth(res.health);
      onToast?.(
        res.removedFiles > 0
          ? `已清理 ${res.removedFiles} 个缓存文件，释放 ${fmtBytes(res.freedBytes)}`
          : "当前缓存已非常干净，无需释放空间",
        "success",
      );
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setClearingScope(null);
    }
  };

  const tabs: Array<{ id: SettingsTabId; label: string; desc: string; icon: typeof Cpu }> = [
    { id: "ai", label: "AI 模型中心", desc: "多中转站 · Magpie 导入", icon: Cpu },
    { id: "paths", label: "片尾与目录", desc: "竖/横屏片尾 · 草稿路径", icon: Film },
    { id: "prefs", label: "并发与系统", desc: "性能监控 · 硬编 · 备份", icon: Sliders },
    { id: "analytics", label: "投流数据飞轮", desc: "CSV 复盘 · 爆款基因库", icon: BarChart3 },
  ];

  return (
    <AppleSheet
      open={open}
      onClose={onClose}
      title="偏好设置与 AI 模型中心"
      subtitle="管理模型、素材目录、导出性能与投流复盘。调整通用偏好后请保存。"
      widthClass="settings-sheet"
      footer={
        <>
          <button
            type="button"
            onClick={() => void onExportDiagnostics()}
            className="ios-btn-glass ios-press mr-auto px-3 py-2 text-[12px] font-medium flex items-center gap-1.5"
            title="导出自动脱敏的诊断日志 JSON（绝不含 API Key），用于快速排查故障"
          >
            <FileDown size={13} />
            <span>导出诊断包</span>
          </button>
          <button
            type="button"
            disabled={saving}
            title={saving ? "正在保存设置，请稍候" : undefined}
            aria-busy={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSaveSettings();
              } finally {
                setSaving(false);
              }
            }}
            className="ios-btn-primary ios-press px-6 py-2 text-[13px] font-semibold"
          >
            {saving ? "正在保存…" : "保存通用偏好"}
          </button>
        </>
      }
    >
      <div className="settings-layout">
        {/* Left macOS-style Settings Navigation Rail */}
        <nav className="settings-nav" aria-label="设置分类">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                aria-current={active ? "page" : undefined}
                aria-controls="settings-page"
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className="w-full ios-press text-left px-3 py-2.5 rounded-2xl flex items-center gap-2.5 transition-all"
                style={
                  active
                    ? {
                        background: "var(--ios-blue-tint)",
                        color: "var(--ios-blue-text)",
                        boxShadow: "inset 0 0 0 1px var(--ios-blue)",
                      }
                    : {
                        background: "var(--ios-inset)",
                        color: "var(--ios-label)",
                      }
                }
              >
                <div
                  className="w-7 h-7 rounded-xl flex items-center justify-center shrink-0"
                  style={
                    active
                      ? { background: "var(--ios-blue)", color: "#fff" }
                      : { background: "var(--ios-card)", color: "var(--ios-label-2)" }
                  }
                >
                  <Icon size={14} />
                </div>
                <div className="min-w-0">
                  <div className="text-[12.5px] font-bold truncate">{tab.label}</div>
                  <div className="settings-description">{tab.desc}</div>
                </div>
              </button>
            );
          })}

          {aiTestStatus && (
            <div role="status"
              className="mt-3 rounded-xl px-3 py-2 text-[11px] leading-relaxed font-medium"
              style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
            >
              {aiTestStatus}
            </div>
          )}
        </nav>

        {/* Right Content Pane */}
        <div className="settings-content space-y-4" id="settings-page" role="region" aria-label={tabs.find((tab) => tab.id === activeTab)?.label}>
          {activeTab === "ai" && (
            <ProviderRegistryPanel
              registry={providerRegistry}
              onRegistryUpdated={onRegistryUpdated}
            />
          )}

          {activeTab === "paths" && (
            <div className="space-y-3">
              <div className="ios-subcard p-4 space-y-3 text-[12px]">
                <div className="text-[13px] font-bold">剪映草稿根目录</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={cfgDraftsRoot}
                    title={cfgDraftsRoot}
                    onChange={(e) => setCfgDraftsRoot(e.target.value)}
                    className="ios-input flex-1 min-w-0 px-3 py-1.5 text-[12px] font-mono select-text"
                  />
                  <button
                    type="button"
                    onClick={() => void onPickDraftsRoot()}
                    className="ios-btn-tinted ios-press px-3 py-1.5 text-[12px] font-semibold flex items-center gap-1 shrink-0"
                  >
                    <FolderOpen size={13} />
                    <span>浏览</span>
                  </button>
                </div>
              </div>

              <div className="ios-subcard p-4 space-y-3.5 text-[12px]">
                <div>
                  <div className="text-[13px] font-bold">默认自有片尾配置（支持竖屏 / 横屏自动匹配）</div>
                  <div className="text-[11px] mt-0.5" style={{ color: "var(--ios-label-3)" }}>
                    分别指定竖屏 (9:16) 与横屏 (16:9) 片尾视频或文件夹后，混剪会自动按原片方向选择对应片尾，也支持随时关闭片尾。
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11.5px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                      竖屏片尾默认路径 (9:16)
                    </label>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void onPickPortraitOutros("file")}
                        className="ios-btn-tinted ios-press px-2.5 py-0.5 text-[11px] font-semibold"
                      >
                        选视频文件
                      </button>
                      <button
                        type="button"
                        onClick={() => void onPickPortraitOutros("dir")}
                        className="ios-btn-glass ios-press px-2.5 py-0.5 text-[11px] font-medium"
                      >
                        选文件夹
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={cfgPortraitOutrosDir}
                    title={cfgPortraitOutrosDir}
                    onChange={(e) => setCfgPortraitOutrosDir(e.target.value)}
                    placeholder="如 D:\片尾\竖屏片尾.mp4 或 D:\片尾\竖屏"
                    className="ios-input w-full px-3 py-1.5 text-[11.5px] font-mono select-text"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11.5px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                      横屏片尾默认路径 (16:9)
                    </label>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void onPickLandscapeOutros("file")}
                        className="ios-btn-tinted ios-press px-2.5 py-0.5 text-[11px] font-semibold"
                      >
                        选视频文件
                      </button>
                      <button
                        type="button"
                        onClick={() => void onPickLandscapeOutros("dir")}
                        className="ios-btn-glass ios-press px-2.5 py-0.5 text-[11px] font-medium"
                      >
                        选文件夹
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={cfgLandscapeOutrosDir}
                    title={cfgLandscapeOutrosDir}
                    onChange={(e) => setCfgLandscapeOutrosDir(e.target.value)}
                    placeholder="如 D:\片尾\横屏片尾.mp4 或 D:\片尾\横屏"
                    className="ios-input w-full px-3 py-1.5 text-[11.5px] font-mono select-text"
                  />
                </div>

                <div className="ios-grouped-divider" />

                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                    通用自有片尾池目录（短剧切片与混剪共用，自动扫描内含竖/横子目录）
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={cfgOutrosDir}
                      title={cfgOutrosDir}
                      onChange={(e) => setCfgOutrosDir(e.target.value)}
                      className="ios-input flex-1 min-w-0 px-3 py-1.5 text-[11.5px] font-mono select-text"
                    />
                    <button
                      type="button"
                      onClick={() => void onPickOutrosDir()}
                      className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1 shrink-0"
                    >
                      <FolderOpen size={12} />
                      <span>浏览</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === "prefs" && (
            <div className="space-y-3">
              <div className="ios-subcard p-4 space-y-3.5 text-[12px]">
                <h3 className="text-[14px] font-bold">任务并发与启动行为</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="text-[11.5px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                      云端 AI 并发（1–4）
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={4}
                      value={cfgMaxAiJobs}
                      onChange={(e) => setCfgMaxAiJobs(Math.max(1, Math.min(4, Number(e.target.value) || 3)))}
                      className="ios-input w-full px-3 py-1.5 text-[12px] tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11.5px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                      本地媒体并发（1–4）
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={4}
                      value={cfgMaxMediaJobs}
                      onChange={(e) => setCfgMaxMediaJobs(Math.max(1, Math.min(4, Number(e.target.value) || 2)))}
                      className="ios-input w-full px-3 py-1.5 text-[12px] tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11.5px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                      启动默认进入
                    </span>
                    <select
                      value={cfgDefaultStartPage}
                      onChange={(e) => setCfgDefaultStartPage(e.target.value as AppStartPage)}
                      className="ios-input w-full px-3 py-1.5 text-[12px]"
                    >
                      <option value="home">双入口开始页（默认）</option>
                      <option value="last">记住上次工作流</option>
                    </select>
                  </label>
                </div>
                <div className="muxi-divider" />
                <RuntimePerformance
                  ffmpegAvailable={env?.ffmpegAvailable}
                  mediaJobs={cfgMaxMediaJobs}
                  onApplyMediaJobs={setCfgMaxMediaJobs}
                  hardwareEnabled={cfgEnableHardwareAccel}
                  onHardwareChange={setCfgEnableHardwareAccel}
                />
              </div>

              <div className="ios-subcard p-4 space-y-3.5 text-[12px]">
                <div className="text-[13px] font-bold">成片文件命名模板与审计交付</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[11.5px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                      短剧切片命名模板
                    </span>
                    <input
                      type="text"
                      value={cfgFileNamingTemplate}
                      onChange={(e) => setCfgFileNamingTemplate(e.target.value)}
                      className="ios-input w-full px-3 py-1.5 text-[11.5px] font-mono select-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11.5px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                      多源混剪命名模板
                    </span>
                    <input
                      type="text"
                      value={cfgMashupNamingTemplate}
                      onChange={(e) => setCfgMashupNamingTemplate(e.target.value)}
                      className="ios-input w-full px-3 py-1.5 text-[11.5px] font-mono select-text"
                    />
                  </label>
                </div>

                <div className="ios-grouped-divider" />

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                    默认同步生成交付审计包（完整运行日志 .md + QC 联系表 + 原始记录 ZIP）
                  </span>
                  <input
                    type="checkbox"
                    checked={cfgExportAuditByDefault}
                    onChange={(e) => setCfgExportAuditByDefault(e.target.checked)}
                    aria-label="默认同步生成交付审计包"
                  />
                </label>
              </div>

              {/* v1.0 Storage & Cache Health Center */}
              <div className="ios-subcard p-4 space-y-3 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <HardDrive size={14} style={{ color: "var(--ios-blue-text)" }} />
                    <span className="text-[13px] font-bold">存储与缓存健康中心</span>
                    {storageHealth && (
                      <span className="text-[11px] tabular-nums" style={{ color: "var(--ios-label-3)" }}>
                        共占 {fmtBytes(storageHealth.totalSizeBytes)} · {storageHealth.sessionCount} 个历史项目 · {storageHealth.jobHistoryCount} 条任务记录
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={loadingStorage}
                    title={loadingStorage ? "正在刷新存储与缓存信息，请稍候" : undefined}
                    onClick={() => void refreshStorageHealth()}
                    className="ios-btn-glass px-2.5 py-1 text-[11px] flex items-center gap-1"
                  >
                    <RefreshCw size={11} className={loadingStorage ? "animate-spin" : ""} />
                    <span>刷新</span>
                  </button>
                </div>

                {storageHealth && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
                    <div className="rounded-xl px-2.5 py-2" style={{ background: "var(--ios-inset)" }}>
                      <div style={{ color: "var(--ios-label-3)" }}>配置与历史库</div>
                      <div className="font-bold tabular-nums mt-0.5">{fmtBytes(storageHealth.dbSizeBytes)}</div>
                    </div>
                    <div className="rounded-xl px-2.5 py-2" style={{ background: "var(--ios-inset)" }}>
                      <div style={{ color: "var(--ios-label-3)" }}>临时预览/蒙版</div>
                      <div className="font-bold tabular-nums mt-0.5">{fmtBytes(storageHealth.previewsSizeBytes)}</div>
                    </div>
                    <div className="rounded-xl px-2.5 py-2" style={{ background: "var(--ios-inset)" }}>
                      <div style={{ color: "var(--ios-label-3)" }}>音视频分析缓存</div>
                      <div className="font-bold tabular-nums mt-0.5">{fmtBytes(storageHealth.cacheSizeBytes)}</div>
                    </div>
                    <div className="rounded-xl px-2.5 py-2" style={{ background: "var(--ios-inset)" }}>
                      <div style={{ color: "var(--ios-label-3)" }}>诊断日志</div>
                      <div className="font-bold tabular-nums mt-0.5">{fmtBytes(storageHealth.logsSizeBytes)}</div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(clearingScope)}
                    title={clearReason}
                    onClick={() => void handleClearCache("previews")}
                    className="ios-btn-glass ios-press px-3 py-1.5 text-[11.5px] font-medium flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <Trash2 size={12} />
                    <span>{clearingScope === "previews" ? "清理中…" : "清理临时预览"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(clearingScope)}
                    title={clearReason}
                    onClick={() => void handleClearCache("all")}
                    className="danger-action ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <Trash2 size={12} />
                    <span>{clearingScope === "all" ? "清理中…" : "清理全部缓存（保留历史与配置）"}</span>
                  </button>
                </div>
              </div>

              {/* v1.2 AES-256-GCM Encrypted Machine-Migration Backup */}
              <div className="ios-subcard p-4 space-y-3 text-[12px]">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 font-bold text-[13px]">
                    <KeyRound size={14} style={{ color: "var(--ios-ai-text)" }} />
                    <span>一键换机加密迁移包（AES-256-GCM · .muxi-backup）</span>
                  </div>
                  <p className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                    将本机全部 AI 中转站/Key、片尾目录、命名模板与资产库用口令加密打包；换新电脑输入同一口令 10 秒无缝还原并自动重新绑定新机 DPAPI 加密。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={backupPassphrase}
                    onChange={(e) => setBackupPassphrase(e.target.value)}
                    placeholder="输入迁移加密口令（至少 4 位）"
                    className="ios-input flex-1 min-w-[180px] px-3 py-1.5 text-[12px] select-text"
                  />
                  <button
                    type="button"
                    disabled={Boolean(backupBusy)}
                    title={backupReason}
                    onClick={() => void handleExportEncryptedBackup()}
                    className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <FileDown size={12} />
                    <span>{backupBusy === "export" ? "加密导出中…" : "导出迁移包"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(backupBusy)}
                    title={backupReason}
                    onClick={() => void handleImportEncryptedBackup()}
                    className="ios-btn-glass ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <Upload size={12} />
                    <span>{backupBusy === "import" ? "解密还原中…" : "导入还原"}</span>
                  </button>
                </div>
              </div>

              {/* v1.3 Optional Custom Network Proxy (defaults to inheriting Windows System Proxy) */}
              {setCfgHttpProxyUrl && (
                <div className="ios-subcard p-4 space-y-2 text-[12px]">
                  <div className="font-bold text-[13px]">网络代理（AI 接口 & GitHub 更新）</div>
                  <p className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                    留空时默认自动继承 Windows 系统代理（如 Clash / v2ray 系统代理）；仅在需要强制指定独立代理时填写（例：http://127.0.0.1:7890）。
                  </p>
                  <input
                    type="text"
                    value={cfgHttpProxyUrl ?? ""}
                    onChange={(e) => setCfgHttpProxyUrl(e.target.value)}
                    placeholder="留空 = 自动继承系统代理（或填 http://127.0.0.1:7890）"
                    className="ios-input w-full px-3 py-1.5 text-[12px] font-mono select-text"
                  />
                </div>
              )}

              {/* v1.2 About & GitHub Version Update Center */}
              {onOpenUpdateCenter && (
                <div className="ios-subcard px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <div>
                    <span className="font-bold">MUXI 短剧快剪 v{env?.appVersion || "2.0.0"}</span>
                    <span className="ml-2 text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                      支持通过 GitHub Releases 检查更新与查看历代大版本更新说明
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenUpdateCenter}
                    className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold"
                  >
                    检查更新 / 更新日志
                  </button>
                </div>
              )}

              {/* v1.0 Keyboard Shortcuts Legend */}
              <div
                className="rounded-2xl px-3.5 py-2.5 text-[11px] flex flex-wrap items-center gap-x-4 gap-y-1.5"
                style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
              >
                <span className="font-semibold flex items-center gap-1" style={{ color: "var(--ios-label)" }}>
                  <Keyboard size={12} />
                  <span>全局快捷键</span>
                </span>
                <span><kbd className="font-mono font-semibold">Ctrl+K</kbd> 命令面板</span>
                <span><kbd className="font-mono font-semibold">Ctrl+,</kbd> 偏好设置</span>
                <span><kbd className="font-mono font-semibold">Ctrl+L</kbd> 运行日志</span>
                <span><kbd className="font-mono font-semibold">Ctrl+H</kbd> 历史记录</span>
                <span><kbd className="font-mono font-semibold">↑/↓ + Space/L/R</kbd> 审片切条/试听/锁/修</span>
                <span><kbd className="font-mono font-semibold">Esc</kbd> 关闭浮层</span>
              </div>
            </div>
          )}

          {activeTab === "analytics" && (
            <div className="space-y-4">
              <div className="ios-subcard p-4 space-y-3 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="font-bold text-[13.5px] flex items-center gap-1.5">
                      <Sparkles size={14} style={{ color: "var(--ios-ai-text)" }} />
                      <span>用投流数据复盘开头表现</span>
                    </div>
                    <p className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                      导入投流报表后，按 3 秒留存率与完播率整理样本，为后续 AI 排片提供参考。
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={genesBusy}
                    title={genesReason}
                    onClick={() => void handleImportAnalyticsCsvFile()}
                    className="ios-btn-primary ios-press px-3.5 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <Upload size={12} />
                    <span>导入投流 CSV / TSV 报表</span>
                  </button>
                  <button
                    type="button"
                    disabled={genesBusy}
                    title={genesReason}
                    onClick={() => void handleSeedHookGenes()}
                    className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold disabled:opacity-40"
                  >
                    从历史高分成片提炼种子
                  </button>
                  <button
                    type="button"
                    disabled={genesBusy}
                    title={genesReason}
                    onClick={() => void handleExportAnalyticsTemplate()}
                    className="ios-btn-glass ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1 disabled:opacity-40"
                  >
                    <FileDown size={12} />
                    <span>导出回填模板 CSV</span>
                  </button>
                  <button
                    type="button"
                    disabled={genesBusy}
                    title={genesReason}
                    onClick={() => void handleImportDemoAnalytics()}
                    className="ios-btn-glass ios-press px-3 py-1.5 text-[11.5px] font-medium disabled:opacity-40"
                  >
                    示例数据
                  </button>
                  {hookGenes.length > 0 && (
                    <button
                      type="button"
                      disabled={genesBusy}
                      title={genesReason}
                      onClick={() => void handleClearHookGenes()}
                      className="danger-action ios-press px-3 py-1.5 text-[11.5px] ml-auto disabled:opacity-40"
                    >
                      清空基因库 ({hookGenes.length})
                    </button>
                  )}
                </div>
              </div>

              {hookGenes.length === 0 ? (
                <div className="muxi-empty">
                  <div className="font-semibold" style={{ color: "var(--ios-label-2)" }}>
                    暂无投流基因样本（未导入时不占用任何 AI Token）
                  </div>
                  <p>支持任意含「视频名称/标题、3秒留存率、完播率、点击率、开头台词」列的 UTF-8 CSV/TSV 文件。</p>
                </div>
              ) : (
                <div className="ios-subcard p-3 space-y-2 max-h-[300px] overflow-y-auto">
                  <div className="sample-summary">
                    <span>本次载入 <strong>{hookGenes.length}</strong> 条</span>
                    <span className="tone-good">高留存 <strong>{hookGenes.filter((g) => g.score >= 58).length}</strong> 条</span>
                    <span className="tone-warn">低分样本 <strong>{hookGenes.filter((g) => g.score < 42).length}</strong> 条</span>
                    {hookGenes.length > 15 && <span>显示前 15 条</span>}
                  </div>
                  {hookGenes.slice(0, 15).map((g) => (
                    <div
                      key={g.id}
                      className="rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
                      style={{ background: "var(--ios-inset)" }}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-semibold truncate" title={g.hookText}>
                          「{g.hookText}」
                        </div>
                        <div className="text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>
                          {g.dramaTitle} · {g.hookCategory}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10.5px]">
                        <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}>
                          3s留存 {g.threeSecRetentionPct}%
                        </span>
                        <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}>
                          完播 {g.completionRatePct}%
                        </span>
                        <span
                          className="px-2 py-0.5 rounded-full font-bold"
                          style={
                            g.score >= 58
                              ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                              : g.score < 42
                              ? { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
                              : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                          }
                        >
                          {g.score}分
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </AppleSheet>
  );
}

interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  recentSessions: RecentSessionSummaryDto[];
  onLoadRecent: (item: RecentSessionSummaryDto) => Promise<void>;
}

export function HistorySheet({
  open,
  onClose,
  recentSessions,
  onLoadRecent,
}: HistorySheetProps) {
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  const term = query.trim().toLowerCase();
  const visible = recentSessions.filter((item) => [item.dramaTitle, item.episodesDir,
    item.workflowKind === "mashup" ? "多源混剪" : "短剧切片",
  ].some((text) => text?.toLowerCase().includes(term)));
  return (
    <AppleSheet
      open={open}
      onClose={onClose}
      title="最近项目记录"
      subtitle="选择项目可继续审片或导出"
      widthClass="max-w-lg"
    >
      {recentSessions.length > 0 && (
        <div className="history-search">
          <input type="search" aria-label="搜索项目" className="ios-input flex-1 px-3"
            value={query} onChange={(event) => setQuery(event.target.value)} placeholder="按剧名、目录或工作流搜索…" />
          <span role="status">{visible.length} / {recentSessions.length}</span>
        </div>
      )}
      {visible.length === 0 ? (
        <div className="muxi-empty">
          <div
            className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
          >
            <History size={22} />
          </div>
          <p className="text-[13px] font-medium" style={{ color: "var(--ios-label-2)" }}>
            {recentSessions.length ? "没有匹配的项目" : "还没有历史项目记录"}
          </p>
        </div>
      ) : (
        <div className="ios-subcard overflow-hidden">
          {visible.map((item, idx) => {
            const isMashup = item.workflowKind === "mashup";
            return (
              <div key={item.sessionId}>
                {idx > 0 && <div className="ios-grouped-divider" />}
                <button
                  type="button"
                  onClick={() => void onLoadRecent(item)}
                  className="w-full text-left px-4 py-3.5 flex items-center justify-between gap-3 transition-colors hover:bg-[var(--ios-inset)]"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                        style={
                          isMashup
                            ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                            : { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                        }
                      >
                        {isMashup ? "多源混剪" : "短剧切片"}
                      </span>
                      <span className="font-semibold text-[14px] truncate">
                        《{item.dramaTitle}》
                      </span>
                      <span
                        className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 tabular-nums"
                        style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                      >
                        {item.clipCount} 条
                      </span>
                    </div>
                    <div
                      className="text-[11.5px] font-mono truncate"
                      style={{ color: "var(--ios-label-3)" }}
                    >
                      {item.episodesDir}
                    </div>
                    <div className="text-[11px] tabular-nums" style={{ color: "var(--ios-label-4)" }}>
                      {new Date(item.updatedAt).toLocaleString()}
                    </div>
                  </div>
                  <ChevronRight size={16} style={{ color: "var(--ios-label-3)" }} className="shrink-0" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </AppleSheet>
  );
}
