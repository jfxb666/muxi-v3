import { AlertTriangle, CheckCircle2, ShieldCheck, XCircle } from "lucide-react";
import type { ExportMp4ResultDto } from "../../../shared/duanju-ipc";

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
}: {
  files: ExportMp4ResultDto["exportedFiles"];
  keyPrefix: string;
  itemBg?: string;
  maxHeightClass?: string;
}) {
  if (!files.length) return null;
  const rank = { fail: 0, warn: 1, unchecked: 2, pass: 3 };
  const ordered = [...files].sort((a, b) =>
    rank[a.qc?.status ?? "unchecked"] - rank[b.qc?.status ?? "unchecked"],
  );
  return (
    <ul aria-label="逐条质检结果" className={`qc-list ${maxHeightClass} overflow-y-auto ios-scroll`}>
      {ordered.map(({ qc, clipNo, filePath, durationSec, reused }) => {
        const name = filePath.split(/[/\\]/).pop() || filePath;
        const status = qc?.status ?? "unchecked";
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

export function Mp4DeliveryReport({ result, onOpenPath, workflow }: {
  result: ExportMp4ResultDto;
  onOpenPath: (path: string) => Promise<void>;
  workflow: "series" | "mashup";
}) {
  const { exportedFiles: files, qcSummary, outputDir, auditBundleDir } = result;
  const failed = Boolean(qcSummary?.failed) || files.some((f) => f.qc?.status === "fail");
  const warnings = Boolean(qcSummary?.warned) || files.some((f) => f.qc?.status === "warn");
  const unchecked = files.some((f) => !f.qc) || !files.length;
  const tone = failed ? "fail" : warnings ? "warn" : unchecked ? "unchecked" : "pass";
  return (
    <section className="delivery-report" data-status={tone} aria-label="MP4 交付结果">
      <div className="qc-file" role="status">
        <strong>已输出 {files.length} 条 MP4</strong>
        <ExportQcSummaryBadge qcSummary={qcSummary} />
      </div>
      {(failed || warnings) && (
        <p>{failed ? "请先检查异常文件，修正后单独重导。" : "请复看告警片段，确认音画符合预期。"}</p>
      )}
      <ExportQcSummaryList files={files} keyPrefix={workflow} maxHeightClass="max-h-64" itemBg="var(--ios-card-solid)" />
      <div title={outputDir} className="font-mono truncate select-text">{outputDir}</div>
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
