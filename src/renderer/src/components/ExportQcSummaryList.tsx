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
  const allPass = qcSummary.failed === 0 && qcSummary.warned === 0;
  return (
    <span
      className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
      style={
        qcSummary.failed > 0
          ? { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
          : qcSummary.warned > 0
          ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
          : { background: passBg, color: "var(--ios-green-text)" }
      }
    >
      <ShieldCheck size={11} />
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
  if (!files.some((f) => Boolean(f.qc))) return null;
  return (
    <div className={`${maxHeightClass} overflow-y-auto ios-scroll space-y-1 pr-0.5`}>
      {files.map((f) => {
        const qc = f.qc;
        const baseName = f.filePath.split(/[/\\]/).pop() || f.filePath;
        const sizeMb = qc ? (qc.fileSizeBytes / (1024 * 1024)).toFixed(1) : "";
        return (
          <div
            key={`${keyPrefix}-qc-${f.clipNo}`}
            className="rounded-xl px-2.5 py-1.5 text-[11px] space-y-0.5"
            style={{ background: itemBg }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium truncate" title={baseName}>
                #{String(f.clipNo).padStart(2, "0")} {baseName}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>
                  {formatDuration(f.durationSec)}
                  {sizeMb ? ` · ${sizeMb}MB` : ""}
                </span>
                {qc && (
                  <span
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                    style={
                      qc.status === "pass"
                        ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                        : qc.status === "warn"
                        ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                        : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
                    }
                  >
                    {qc.status === "pass" ? (
                      <CheckCircle2 size={10} />
                    ) : qc.status === "warn" ? (
                      <AlertTriangle size={10} />
                    ) : (
                      <XCircle size={10} />
                    )}
                    <span>
                      {qc.status === "pass"
                        ? "质检通过"
                        : qc.status === "warn"
                        ? "轻微告警"
                        : "异常需重导"}
                    </span>
                  </span>
                )}
              </div>
            </div>
            {qc && qc.issues.length > 0 && (
              <div className="text-[10.5px]" style={{ color: "var(--ios-orange-text)" }}>
                {qc.issues.join("；")}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
