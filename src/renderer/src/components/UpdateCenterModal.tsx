import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  Tag,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  UpdateCheckResultDto,
  UpdateDownloadProgressDto,
} from "../../../shared/duanju-ipc";
import { MUXI_RELEASE_HISTORY, type ReleaseTier } from "../../../shared/release-notes";
import { redactUiMessage, toSafeUiError } from "../../../shared/ui-error";
import { AppleSheet } from "./AppleUi";
import type { ToastTone } from "./ToastHost";

interface UpdateCenterModalProps {
  open: boolean;
  onClose: () => void;
  currentVersion: string;
  initialCheckResult: UpdateCheckResultDto | null;
  onUpdateCheckResult: (res: UpdateCheckResultDto) => void;
  onToast?: (message: string, tone?: ToastTone) => void;
}

function tierBadge(tier: ReleaseTier): { label: string; bg: string; color: string } {
  if (tier === "major") {
    return { label: "大版本更新", bg: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" };
  }
  if (tier === "minor") {
    return { label: "功能版本", bg: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" };
  }
  return { label: "维护优化", bg: "var(--ios-inset)", color: "var(--ios-label-2)" };
}

function fmtSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdateCenterModal({
  open,
  onClose,
  currentVersion,
  initialCheckResult,
  onUpdateCheckResult,
  onToast,
}: UpdateCenterModalProps) {
  const [checkResult, setCheckResult] = useState<UpdateCheckResultDto | null>(initialCheckResult);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const downloadReason = downloading ? "正在下载更新包，请稍候" : undefined;
  const [dlProgress, setDlProgress] = useState<UpdateDownloadProgressDto | null>(null);
  const [expandedVersions, setExpandedVersions] = useState<Record<string, boolean>>({
    [MUXI_RELEASE_HISTORY[0]?.version ?? "1.2.0"]: true,
  });

  useEffect(() => {
    if (initialCheckResult) setCheckResult(initialCheckResult);
  }, [initialCheckResult]);

  useEffect(() => {
    if (!open) return;
    const unsub = window.muxi.onUpdateDownloadProgress((evt) => {
      setDlProgress(evt);
    });
    return () => unsub();
  }, [open]);

  const handleCheckUpdates = async () => {
    setChecking(true);
    try {
      const res = await window.muxi.checkForUpdates();
      setCheckResult(res);
      onUpdateCheckResult(res);
      if (res.status === "update_available") {
        onToast?.(`发现新版本 v${res.latestVersion}！`, "info");
      } else if (res.status === "up_to_date") {
        onToast?.(`当前 v${res.currentVersion} 已是最新正式版本`, "success");
      }
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setChecking(false);
    }
  };

  const handleDownloadAndInstall = async () => {
    if (!checkResult?.installerAsset) return;
    setDownloading(true);
    setDlProgress({
      percent: 2,
      downloadedBytes: 0,
      totalBytes: checkResult.installerAsset.sizeBytes,
      message: `正在准备下载 ${checkResult.installerAsset.name}…`,
    });
    try {
      const res = await window.muxi.downloadAndInstallUpdate({
        downloadUrl: checkResult.installerAsset.downloadUrl,
        fileName: checkResult.installerAsset.name,
        expectedSha256: checkResult.installerAsset.expectedSha256 ?? null,
      });
      onToast?.(redactUiMessage(res.message), res.ok ? "success" : "warn");
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setDownloading(false);
    }
  };

  const toggleVersion = (ver: string) => {
    setExpandedVersions((prev) => ({ ...prev, [ver]: !prev[ver] }));
  };

  return (
    <AppleSheet
      open={open}
      onClose={() => {
        if (!downloading) onClose();
      }}
      title={`MUXI 版本更新与更新日志 · v${currentVersion}`}
      subtitle="通过 GitHub Releases (jfxb666/muxi-v3) 检查并一键下载安装最新版，查看历代大版本与功能更新详情"
      widthClass="max-w-2xl"
      footer={
        <>
          <button
            type="button"
            onClick={() => void window.muxi.openReleasePage(checkResult?.releasePageUrl)}
            className="ios-btn-glass ios-press mr-auto px-3 py-2 text-[12px] font-medium flex items-center gap-1.5"
          >
            <ExternalLink size={13} />
            <span>前往 GitHub Releases</span>
          </button>
          <button
            type="button"
            disabled={checking || downloading}
            title={downloadReason ?? (checking ? "正在检查更新，请稍候" : undefined)}
            onClick={() => void handleCheckUpdates()}
            className="ios-btn-tinted ios-press px-4 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
          >
            <RefreshCw size={13} className={checking ? "animate-spin" : ""} />
            <span>{checking ? "正在连接 GitHub…" : "检查 GitHub 更新"}</span>
          </button>
          <button
            type="button"
            disabled={downloading}
            title={downloadReason}
            onClick={onClose}
            className="ios-btn-glass ios-press px-4 py-2 text-[12.5px] font-semibold disabled:opacity-40"
          >
            关闭
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {/* Current Version & Live GitHub Check Banner */}
        <div
          className="rounded-2xl p-4 space-y-3"
          style={
            checkResult?.status === "update_available"
              ? { background: "var(--ios-ai-tint)", border: "1px solid var(--ios-purple)" }
              : checkResult?.status === "error"
              ? { background: "var(--ios-orange-tint)", border: "1px solid var(--ios-orange-border)" }
              : { background: "var(--ios-green-tint)", border: "1px solid var(--ios-green-border)" }
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {checkResult?.status === "update_available" ? (
                <Sparkles size={17} style={{ color: "var(--ios-ai-text)" }} />
              ) : checkResult?.status === "error" ? (
                <AlertTriangle size={17} style={{ color: "var(--ios-orange-text)" }} />
              ) : (
                <CheckCircle2 size={17} style={{ color: "var(--ios-green-text)" }} />
              )}
              <div>
                <div className="text-[13.5px] font-bold">
                  {checkResult?.status === "update_available"
                    ? `发现新版本：v${checkResult.latestVersion}（当前 v${currentVersion}）`
                    : checkResult?.status === "no_release_yet"
                    ? `当前运行版本 v${currentVersion}（GitHub 暂未发布远程 Release 安装包）`
                    : checkResult?.status === "error"
                    ? redactUiMessage(checkResult.errorMessage || "检查 GitHub 更新失败")
                    : `当前运行版本 v${currentVersion}${checkResult ? " · 已是最新正式版本" : ""}`}
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">
                  更新源：github.com/jfxb666/muxi-v3
                  {checkResult?.publishedAt
                    ? ` · 发布时间 ${new Date(checkResult.publishedAt).toLocaleDateString("zh-CN")}`
                    : ""}
                </div>
              </div>
            </div>

            {checkResult?.status === "update_available" && (
              <span
                className="text-[10.5px] font-bold px-2.5 py-0.5 rounded-full"
                style={{
                  background: tierBadge(checkResult.updateTier).bg,
                  color: tierBadge(checkResult.updateTier).color,
                }}
              >
                {tierBadge(checkResult.updateTier).label}
              </span>
            )}
          </div>

          {checkResult?.status === "update_available" && (
            <div className="space-y-2.5 pt-1">
              {checkResult.releaseNotes && (
                <div
                  className="rounded-xl p-3 text-[11.5px] whitespace-pre-wrap leading-relaxed max-h-44 overflow-y-auto ios-scroll select-text"
                  style={{ background: "var(--ios-card-solid)", color: "var(--ios-label)" }}
                >
                  {checkResult.releaseNotes}
                </div>
              )}

              {downloading && dlProgress && (
                <div className="space-y-1.5 text-[11.5px]">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{redactUiMessage(dlProgress.message)}</span>
                    <span className="font-mono font-bold">{dlProgress.percent}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full overflow-hidden" style={{ background: "var(--ios-inset)" }}>
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{ width: `${Math.max(4, dlProgress.percent)}%`, background: "var(--ios-blue)" }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {checkResult.installerAsset?.expectedSha256 ? (
                  <button
                    type="button"
                    disabled={downloading}
                    title={downloadReason}
                    onClick={() => void handleDownloadAndInstall()}
                    className="ios-btn-primary ios-press px-4 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                    <span>
                      {downloading
                        ? "正在下载更新包…"
                        : `一键下载并安装 ${checkResult.installerAsset.name}${
                            checkResult.installerAsset.sizeBytes > 0
                              ? ` (${fmtSizeMb(checkResult.installerAsset.sizeBytes)})`
                              : ""
                          }`}
                    </span>
                  </button>
                ) : checkResult.installerAsset ? (
                  <div
                    className="rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
                    style={{
                      background: "var(--ios-orange-tint)",
                      color: "var(--ios-orange-text)",
                      border: "1px solid var(--ios-orange-border)",
                    }}
                  >
                    已找到安装包，但 Release 没有可验证的 SHA-256。为保护本机安全，自动安装已停用，请在浏览器中确认官方资产后手动安装。
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => void window.muxi.openReleasePage(checkResult.releasePageUrl)}
                  className="ios-btn-glass ios-press px-3 py-2 text-[12px] font-medium flex items-center gap-1"
                >
                  <ExternalLink size={12} />
                  <span>浏览器查看 Release</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Local Version Changelog Timeline */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <div className="text-[13px] font-bold flex items-center gap-1.5">
              <Tag size={13} style={{ color: "var(--ios-blue-text)" }} />
              <span>版本更新日志（大版本详述 · 每次升级一目了然）</span>
            </div>
            <span className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
              共记录 {MUXI_RELEASE_HISTORY.length} 个里程碑版本
            </span>
          </div>

          <div className="space-y-2">
            {MUXI_RELEASE_HISTORY.map((entry) => {
              const badge = tierBadge(entry.tier);
              const isExpanded = Boolean(expandedVersions[entry.version]);
              const isCurrent = entry.version === currentVersion;
              return (
                <div key={entry.version} className="ios-subcard overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleVersion(entry.version)}
                    className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-black/[0.02] transition-colors"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-[13.5px]">v{entry.version}</span>
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: badge.bg, color: badge.color }}
                        >
                          {badge.label}
                        </span>
                        {isCurrent && (
                          <span
                            className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                            style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                          >
                            当前版本
                          </span>
                        )}
                        <span className="text-[11px] font-mono" style={{ color: "var(--ios-label-3)" }}>
                          {entry.date}
                        </span>
                      </div>
                      <div className="text-[12.5px] font-semibold truncate">{entry.title}</div>
                    </div>
                    {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>

                  {isExpanded && (
                    <div
                      className="px-4 pb-4 pt-2 space-y-3 border-t text-[12px]"
                      style={{ borderColor: "var(--ios-separator)" }}
                    >
                      <p className="leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                        {entry.summary}
                      </p>
                      {entry.sections.map((sec, idx) => (
                        <div key={idx} className="space-y-1">
                          <div className="font-bold text-[12px]" style={{ color: "var(--ios-blue-text)" }}>
                            {sec.heading}
                          </div>
                          <ul className="space-y-1 pl-3.5 list-disc text-[11.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                            {sec.items.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </AppleSheet>
  );
}
