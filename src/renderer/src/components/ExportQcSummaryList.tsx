import { AlertTriangle, CheckCircle2, ShieldCheck, XCircle } from "lucide-react";
import type { ExportMp4ResultDto } from "../../../shared/duanju-ipc";

type OutputFile = ExportMp4ResultDto["exportedFiles"][number];

function qcStatus({ qc }: OutputFile) {
  if (!qc) return "unchecked";
  // Older scans sometimes marked a timeout as passed despite recording an issue.
  return qc.status === "pass" && qc.issues?.length ? "warn" : qc.status;
}

export function summarizeDeliveryQc(result: ExportMp4ResultDto) {
  const { exportedFiles, qcSummary } = result;
  const counts = { pass: 0, fail: 0, warn: 0, unchecked: 0, reused: 0 };
  for (const file of exportedFiles) {
    counts[qcStatus(file)]++;
    if (file.reused) counts.reused++;
  }
  const total = Math.max(exportedFiles.length, qcSummary?.total ?? 0);
  const failed = Math.max(counts.fail, qcSummary?.failed ?? 0);
  // A missing per-file result is not proof of a pass, even with an all-green legacy summary.
  const warned = Math.max(counts.warn, (qcSummary?.warned ?? 0) - counts.unchecked);
  const passed = Math.max(0, Math.min(counts.pass, total - failed - warned - counts.unchecked));
  return {
    summary: { total, failed, warned, passed },
    unchecked: counts.unchecked, reused: counts.reused, missingFailures: failed - counts.fail,
  };
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function ExportQcSummaryBadge({
  qcSummary,
  label = "成片质检",
  passBg = "var(--ios-green-tint)",
}: {
  qcSummary?: ExportMp4ResultDto["qcSummary"];
  label?: string;
  passBg?: string;
}) {
  if (!qcSummary || qcSummary.total <= 0) return null;
  const allPass = qcSummary.passed === qcSummary.total && qcSummary.failed === 0 && qcSummary.warned === 0;
  return (
    <span
      className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
      style={
        qcSummary.failed > 0
          ? { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
          : !allPass
          ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
          : { background: passBg, color: "var(--ios-green-text)" }
      }
    >
      {allPass ? <ShieldCheck size={13} /> : <AlertTriangle size={13} />}
      <span>
        {allPass
          ? `${label}全通过 ${qcSummary.passed}/${qcSummary.total}`
          : `通过 ${qcSummary.passed} · 告警 ${qcSummary.warned} · 异常 ${qcSummary.failed}`}
      </span>
    </span>
  );
}

export function ExportQcSummaryList({
  files,
  keyPrefix,
  itemBg = "var(--ios-inset)",
  maxHeightClass = "max-h-40",
  onLocateClip,
}: {
  files: ExportMp4ResultDto["exportedFiles"];
  keyPrefix: string;
  itemBg?: string;
  maxHeightClass?: string;
  onLocateClip?: (clipNo: number) => void;
}) {
  if (!files.length) return null;
  const rank = { fail: 0, warn: 1, unchecked: 2, pass: 3 };
  const ordered = [...files].sort((a, b) =>
    rank[qcStatus(a)] - rank[qcStatus(b)],
  );
  return (
    <ul aria-label="逐条质检结果" className={`qc-list ${maxHeightClass} overflow-y-auto ios-scroll`}>
      {ordered.map((file) => {
        const { qc, clipNo, filePath, durationSec, reused } = file;
        const name = filePath.split(/[/\\]/).pop() || filePath;
        const status = qcStatus(file);
        const labels = { pass: "质检通过", warn: "轻微告警", fail: "异常需重导", unchecked: "未质检" };
        const Icon = status === "pass" ? CheckCircle2 : status === "fail" ? XCircle : AlertTriangle;
        return (
          <li key={`${keyPrefix}-qc-${clipNo}`} data-status={status} style={{ background: itemBg }}>
            <div className="qc-file">
              <span className="truncate font-semibold" title={filePath}>
                #{String(clipNo).padStart(2, "0")} {name}
              </span>
              <strong><Icon size={13} />{labels[status]}</strong>
            </div>
            <div className="qc-dimensions">
              {reused && <span className="muxi-badge">已复用</span>}
              <span>{formatDuration(qc?.actualDurationSec ?? durationSec)}</span>
              {qc && <span>{(qc.fileSizeBytes / (1024 * 1024)).toFixed(1)} MiB</span>}
              {qc && <span>时长偏差 {qc.durationDeltaSec.toFixed(2)}s</span>}
            </div>
            {status === "fail" && onLocateClip && (
              <button
                type="button" className="ios-btn-tinted ios-press px-3 py-1"
                onClick={() => onLocateClip(clipNo)}
              >
                定位第 {clipNo} 条
              </button>
            )}
            {qc && (
              <>
                {qc.issues.length > 0 && <p>{qc.issues.join("；")}</p>}
                <details>
                  <summary>音画检查明细</summary>
                  <div className="qc-dimensions">
                    <span>{qc.hasVideo ? "含视频" : "无视频"}</span>
                    <span>{qc.hasAudio ? "含音频" : "无音频"}</span>
                    <span>黑帧 {qc.blackFrameCount} 处 · {qc.blackDurationSec.toFixed(2)}s</span>
                    <span>长静音 {qc.longSilenceCount} 处</span>
                  </div>
                </details>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Mp4DeliveryReport({ result, onOpenPath, workflow, onLocateClip }: {
  onLocateClip?: (clipNo: number) => void;
  result: ExportMp4ResultDto;
  onOpenPath: (path: string) => Promise<void>;
  workflow: "series" | "mashup";
}) {
  const { exportedFiles: files, outputDir, auditBundleDir } = result;
  const { summary, unchecked, reused, missingFailures } = summarizeDeliveryQc(result);
  const failed = summary.failed > 0;
  const warnings = summary.warned > 0;
  const tone = failed ? "fail" : warnings ? "warn" : unchecked || !files.length ? "unchecked" : "pass";
  return (
    <section tabIndex={-1} className="delivery-report" data-status={tone} aria-label="MP4 交付结果">
      <div className="qc-file" role="status">
        <strong>已输出 {files.length} 条 MP4</strong>
        <ExportQcSummaryBadge qcSummary={summary} />
        <span>其中复用 {reused} · 未质检 {unchecked}</span>
      </div>
      {(failed || warnings) && (
        <p>{failed ? "请先检查异常文件，修正后单独重导。" : "请复看告警片段，确认音画符合预期。"}</p>
      )}
      {missingFailures > 0 && <p>汇总中另有 {missingFailures} 条异常缺少明细，请核对输出目录或重新质检。</p>}
      <ExportQcSummaryList
        files={files} keyPrefix={workflow} maxHeightClass="max-h-64" itemBg="var(--ios-card-solid)"
        onLocateClip={onLocateClip}
      />
      <div className="font-mono select-text [overflow-wrap:anywhere]">{outputDir}</div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ios-btn-glass px-3" onClick={() => void onOpenPath(outputDir)}>
          {workflow === "series" ? "打开视频输出目录" : "打开成片目录"}
        </button>
        {auditBundleDir && (
          <button type="button" className="ios-btn-glass px-3" onClick={() => void onOpenPath(auditBundleDir)}>
            打开交付审计包
          </button>
        )}
      </div>
    </section>
  );
}
