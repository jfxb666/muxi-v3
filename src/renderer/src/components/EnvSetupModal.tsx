import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  EnvAuditReportDto,
  EnvComponentId,
  EnvInstallProgressDto,
} from "../../../shared/duanju-ipc";
import { redactUiMessage, toSafeUiError } from "../../../shared/ui-error";
import { AppleSheet } from "./AppleUi";
import type { ToastTone } from "./ToastHost";

interface EnvSetupModalProps {
  open: boolean;
  onClose: () => void;
  onEnvironmentUpdated: () => Promise<void>;
  onToast?: (message: string, tone?: ToastTone) => void;
}

export function EnvSetupModal({
  open,
  onClose,
  onEnvironmentUpdated,
  onToast,
}: EnvSetupModalProps) {
  const [report, setReport] = useState<EnvAuditReportDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const installReason = installing ? "正在安装运行环境组件，请稍候" : undefined;
  const [progress, setProgress] = useState<EnvInstallProgressDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runAudit = async () => {
    setChecking(true);
    setErrorMsg(null);
    try {
      const r = await window.muxi.auditRuntimeEnvironment();
      setReport(r);
    } catch (err) {
      setErrorMsg(toSafeUiError(err).safeMessage);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void runAudit();
    const unsub = window.muxi.onEnvInstallProgress((evt) => {
      setProgress(evt);
    });
    return () => unsub();
  }, [open]);

  const handleInstall = async (components?: Array<"ffmpeg" | "whisper" | "win_ocr">) => {
    setInstalling(true);
    setErrorMsg(null);
    setProgress({
      componentId: components?.[0] ?? "all",
      stage: "checking",
      percent: 4,
      message: "正在准备自动下载并配置运行环境…",
    });
    try {
      const res = await window.muxi.installRuntimeEnvironment(
        components ? { components } : undefined,
      );
      setReport(res.report);
      await onEnvironmentUpdated();
      if (res.ok) {
        onToast?.(
          res.installed.length > 0
            ? `环境自动安装成功（已补齐 ${res.installed.length} 项）`
            : "全部可自动安装的运行环境已就绪",
          "success",
        );
      } else {
        const failedText = res.failed.map((f) => `${f.id}: ${redactUiMessage(f.error)}`).join("；");
        setErrorMsg(failedText);
        onToast?.(`部分组件未能自动安装，请查看详情`, "warn");
      }
    } catch (err) {
      const msg = toSafeUiError(err).safeMessage;
      setErrorMsg(msg);
      onToast?.(msg, "warn");
    } finally {
      setInstalling(false);
    }
  };

  const handleOpenJianying = async () => {
    try {
      await window.muxi.openOfficialJianyingDownload();
      onToast?.("已打开剪映专业版官网下载页", "info");
    } catch {
      // ignore
    }
  };

  const renderBadge = (status: EnvAuditReportDto["components"][number]["status"]) => {
    if (status === "ready") {
      return (
        <span
          className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
          style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
        >
          <CheckCircle2 size={11} />
          <span>已就绪</span>
        </span>
      );
    }
    if (status === "missing") {
      return (
        <span
          className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
          style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
        >
          <AlertTriangle size={11} />
          <span>缺失 · 可自动安装</span>
        </span>
      );
    }
    if (status === "manual_required") {
      return (
        <span
          className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
        >
          <ExternalLink size={11} />
          <span>需自行下载（可选）</span>
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
        style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
      >
        <Cpu size={11} />
        <span>自动自适应</span>
      </span>
    );
  };

  const isAutoInstallId = (id: EnvComponentId): id is "ffmpeg" | "whisper" | "win_ocr" =>
    id === "ffmpeg" || id === "whisper" || id === "win_ocr";

  return (
    <AppleSheet
      open={open}
      onClose={() => {
        if (!installing) onClose();
      }}
      title="运行环境体检与一键自动安装"
      subtitle="换新电脑开箱即用：除剪映专业版需自行下载外，FFmpeg、离线 Whisper 与中文 OCR 均可一键全自动安装并即时生效"
      widthClass="max-w-2xl"
      footer={
        <>
          <button
            type="button"
            disabled={checking || installing}
            title={installReason ?? (checking ? "正在检测运行环境，请稍候" : undefined)}
            onClick={() => void runAudit()}
            className="ios-btn-glass ios-press mr-auto px-3 py-2 text-[12px] font-medium flex items-center gap-1.5 disabled:opacity-40"
          >
            <RefreshCw size={13} className={checking ? "animate-spin" : ""} />
            <span>重新检测环境</span>
          </button>

          {report && report.missingAutoCount > 0 && (
            <button
              type="button"
              disabled={installing}
              title={installReason}
              onClick={() => void handleInstall()}
              className="ios-btn-primary ios-press px-4 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
            >
              {installing ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span>
                {installing
                  ? "正在全自动安装…"
                  : `一键自动安装全部缺失项 (${report.missingAutoCount})`}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={installing}
            title={installReason}
            onClick={onClose}
            className="ios-btn-glass ios-press px-4 py-2 text-[12.5px] font-semibold disabled:opacity-40"
          >
            完成
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {/* Top Summary Card */}
        {report && (
          <div
            className="rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"
            style={
              report.allAutoReady
                ? {
                    background: "var(--ios-green-tint)",
                    border: "1px solid var(--ios-green-border)",
                  }
                : {
                    background: "var(--ios-orange-tint)",
                    border: "1px solid var(--ios-orange-border)",
                  }
            }
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {report.allAutoReady ? (
                <ShieldCheck size={20} style={{ color: "var(--ios-green-text)" }} className="shrink-0" />
              ) : (
                <Wrench size={20} style={{ color: "var(--ios-orange-text)" }} className="shrink-0" />
              )}
              <div className="min-w-0">
                <div
                  className="text-[13.5px] font-bold"
                  style={{
                    color: report.allAutoReady ? "var(--ios-green-text)" : "var(--ios-orange-text)",
                  }}
                >
                  {report.allAutoReady
                    ? "全部可自动安装的运行环境已就绪，开箱直接出片！"
                    : `检测到 ${report.missingAutoCount} 项核心组件缺失，点击下方即可全自动下载配置`}
                </div>
                <div className="text-[11px] truncate mt-0.5" style={{ color: "var(--ios-label-2)" }}>
                  自动补装目录：{report.runtimeDir}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Live Install Progress */}
        {installing && progress && (
          <div className="ios-subcard p-3.5 space-y-2 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                <Sparkles size={13} style={{ color: "var(--ios-blue-text)" }} />
                <span>{progress.message}</span>
              </span>
              <span className="font-mono font-bold tabular-nums">{progress.percent}%</span>
            </div>
            <div className="w-full h-2 rounded-full overflow-hidden" style={{ background: "var(--ios-inset)" }}>
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.max(4, Math.min(100, progress.percent))}%`,
                  background: "var(--ios-blue)",
                }}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div
            className="rounded-2xl px-3.5 py-2.5 text-[12px] flex items-start gap-2 select-text"
            style={{
              background: "var(--ios-red-tint)",
              border: "1px solid var(--ios-red-border)",
              color: "var(--ios-red-text)",
            }}
          >
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Component List */}
        {checking && !report ? (
          <div className="py-10 flex items-center justify-center gap-2 text-[13px]" style={{ color: "var(--ios-label-2)" }}>
            <Loader2 size={16} className="animate-spin" />
            <span>正在全面扫描本机运行环境…</span>
          </div>
        ) : (
          <div className="space-y-2.5">
            {(report?.components ?? []).map((comp) => (
              <div
                key={comp.id}
                className="ios-subcard p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] font-bold">{comp.name}</span>
                    {renderBadge(comp.status)}
                  </div>
                  <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                    {comp.detail}
                  </p>
                  {comp.path && (
                    <div
                      className="text-[10.5px] font-mono truncate select-text"
                      style={{ color: "var(--ios-label-3)" }}
                      title={comp.path}
                    >
                      {comp.path}
                    </div>
                  )}
                </div>

                <div className="shrink-0">
                  {comp.status === "missing" && comp.autoInstallable && isAutoInstallId(comp.id) && (
                    <button
                      type="button"
                      disabled={installing}
                      title={installReason}
                      onClick={() => {
                        if (isAutoInstallId(comp.id)) void handleInstall([comp.id]);
                      }}
                      className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1 disabled:opacity-40"
                    >
                      <Download size={12} />
                      <span>自动安装</span>
                    </button>
                  )}
                  {comp.id === "jianying" && comp.status === "manual_required" && (
                    <button
                      type="button"
                      onClick={() => void handleOpenJianying()}
                      className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1"
                    >
                      <ExternalLink size={12} />
                      <span>前往剪映官网</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </AppleSheet>
  );
}
