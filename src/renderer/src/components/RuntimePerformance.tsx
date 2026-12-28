import { Activity } from "lucide-react";
import { useEffect, useState } from "react";
import type { RuntimePerformanceDto } from "../../../shared/duanju-ipc";

interface RuntimePerformanceProps {
  ffmpegAvailable?: boolean;
  mediaJobs: number;
  onApplyMediaJobs: (jobs: number) => void;
  hardwareEnabled: boolean;
  onHardwareChange: (enabled: boolean) => void;
}

function inGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

function encoderStatus(sample: RuntimePerformanceDto | null, enabled: boolean, ffmpegAvailable?: boolean): string {
  if (!enabled) return "已选择 CPU 软编 (libx264)。保存后，新建的 H.264 导出将跳过硬件编码。";
  if (ffmpegAvailable === false) return "FFmpeg 就绪后可检测硬件编码能力";
  if (!sample) return "正在检测 H.264 编码能力…";
  if (!sample.gpuEncoderLabel) return "未检测到可用的 H.264 硬编，导出使用 CPU 软编 (libx264)";
  return `${sample.gpuEncoderLabel} 通过 H.264 单帧检测。硬编失败时改用 CPU 重试。`;
}

export function RuntimePerformance({
  ffmpegAvailable, mediaJobs, onApplyMediaJobs, hardwareEnabled, onHardwareChange,
}: RuntimePerformanceProps) {
  const [sample, setSample] = useState<RuntimePerformanceDto | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: number;
    const refresh = async () => {
      if (!document.hidden) {
        try {
          const snapshot = await window.muxi.getRuntimePerformance();
          if (disposed) return;
          setSample(snapshot);
          setFailed(false);
        } catch {
          if (disposed) return;
          setSample(null);
          setFailed(true);
        }
      }
      timer = window.setTimeout(refresh, 2000);
    };
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, []);

  const metrics = sample ? [
    ["系统 CPU", sample.systemCpuPercent === null ? "采样中…" : `${sample.systemCpuPercent}%`],
    ["可用 / 总内存", `${inGiB(sample.freeMemoryBytes)} / ${inGiB(sample.totalMemoryBytes)} GiB`],
    ["主进程常驻内存", `${Math.round(sample.mainProcessRssBytes / 1024 ** 2)} MiB`],
    ["运行及排队任务", `${sample.activeJobs} 个`],
  ] : [];
  return (
    <section data-testid="runtime-performance" className="performance-panel space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Activity size={14} style={{ color: "var(--ios-blue-text)" }} />
        <h4 className="text-[13px] font-bold shrink-0">性能监控</h4>
        {sample && (
          <span className="truncate text-[11px]" style={{ color: "var(--ios-label-2)" }} title={sample.cpuModel}>
            {sample.cpuModel || "CPU"} · {sample.cpuThreads} 个可用线程
          </span>
        )}
      </div>
      <span className="sample-caption">系统负载每 2 秒更新 · 窗口隐藏时暂停采样</span>
      {sample ? (
        <>
          <dl className="runtime-metrics">
            {metrics.map(([name, value]) => (
              <div key={name} className="runtime-reading">
                <dt style={{ color: "var(--ios-label-2)" }}>{name}</dt>
                <dd>{value}</dd>
                {name === "系统 CPU" && sample.systemCpuPercent !== null && (
                  <meter min={0} max={100} value={sample.systemCpuPercent} aria-label="系统 CPU 占用" />
                )}
                {name === "可用 / 总内存" && sample.totalMemoryBytes > 0 && (
                  <meter min={0} max={sample.totalMemoryBytes} value={sample.freeMemoryBytes} aria-label="可用内存" />
                )}
              </div>
            ))}
          </dl>
          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <span>建议本地媒体并发 <strong>{sample.recommendedMediaJobs}</strong> · 当前设置 {mediaJobs}</span>
            {mediaJobs !== sample.recommendedMediaJobs && (
              <button
                type="button"
                onClick={() => onApplyMediaJobs(sample.recommendedMediaJobs)}
                className="ios-btn-tinted ios-press px-2.5 py-1 font-semibold shrink-0"
              >
                使用建议值
              </button>
            )}
          </div>
        </>
      ) : (
        <p role="status" className="text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
          {failed ? "暂时无法读取性能数据，正在重试…" : "正在读取本机负载与编码能力…"}
        </p>
      )}
      <details className="resource-budget">
        <summary>并发建议如何计算</summary>
        <p>为系统预留 2 GiB 内存，每个本地任务按 4 个线程和 4 GiB 内存估算，建议范围为 1–4。硬件编码仍需 CPU 处理解码和对齐。</p>
      </details>
      <div className="muxi-divider" />
      <label className="hardware-choice">
        <span className="space-y-0.5">
          <span className="block font-semibold">GPU 硬件编码 · {hardwareEnabled ? "优先硬编" : "已关闭"}</span>
          <span className="text-[11px] block" style={{ color: "var(--ios-label-2)" }}>
            {encoderStatus(sample, hardwareEnabled, ffmpegAvailable)}
          </span>
        </span>
        <input
          type="checkbox"
          checked={hardwareEnabled}
          onChange={(e) => onHardwareChange(e.target.checked)}
          aria-label="启用 GPU 硬件编码加速"
        />
      </label>
      <p className="sample-caption">仅影响新建的 MP4 导出。单帧检测用于判断兼容性，实际耗时取决于素材、滤镜与显卡负载。</p>
    </section>
  );
}
