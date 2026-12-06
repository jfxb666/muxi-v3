import { CheckCircle2, Download, RefreshCw, Trash2, Zap } from "lucide-react";
import { formatDateTime } from "../ui";

export type SettingsUpdatePhase =
  | "disabled" | "idle" | "checking" | "available"
  | "not-available" | "downloading" | "downloaded" | "error";

export interface SettingsUpdateStatusData {
  currentVersion: string;
  isPackaged: boolean;
  hasToken: boolean;
  phase: SettingsUpdatePhase;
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

export interface SettingsAutoDriverConfigData {
  enabled: boolean;
  intervalMs: number;
  maxRunsPerRound: number;
  maxStagesPerRun: number;
  failureCooldownMs: number;
}

export interface SettingsAutoDriverStatusData {
  config: SettingsAutoDriverConfigData;
  timerActive: boolean;
  lastRound: {
    roundAt: string;
    picks: Array<{ runId: string; mode: string }>;
    skipped: Array<{ runId: string; reason: string }>;
    executed: Array<{ runId: string; outcome: string; status: string; message: string }>;
  } | null;
  cooldowns: Array<{ runId: string; untilMs: number }>;
}

export interface SettingsSystemTabProps {
  updateStatus: SettingsUpdateStatusData | null;
  updateBusy: string | null;
  updateToken: string;
  setUpdateToken: (value: string) => void;
  updateMessage: string | null;
  updateError: string | null;
  handleCheckUpdate: () => void;
  handleDownloadUpdate: () => void;
  handleInstallUpdate: () => void;
  handleSaveUpdateToken: () => void;
  handleClearUpdateToken: () => void;
  autoDriver: SettingsAutoDriverStatusData | null;
  autoDriverBusy: boolean;
  autoDriverMessage: string | null;
  updateAutoDriver: (patch: Partial<SettingsAutoDriverConfigData>) => Promise<void>;
  runAutoDriverOnce: () => Promise<void>;
  dbPath: string;
  toolPaths: { ffmpeg: string; ffprobe: string } | null;
  formatBytes: (bytes: number) => string;
}

/** 设置页：应用更新、自动调度、存储与媒体工具标签页。 */
export function SettingsSystemTab({
  updateStatus,
  updateBusy,
  updateToken,
  setUpdateToken,
  updateMessage,
  updateError,
  handleCheckUpdate,
  handleDownloadUpdate,
  handleInstallUpdate,
  handleSaveUpdateToken,
  handleClearUpdateToken,
  autoDriver,
  autoDriverBusy,
  autoDriverMessage,
  updateAutoDriver,
  runAutoDriverOnce,
  dbPath,
  toolPaths,
  formatBytes,
}: SettingsSystemTabProps) {
  return (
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
  );
}
