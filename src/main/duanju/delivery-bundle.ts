import fs from "node:fs";
import path from "node:path";
import type {
  CutPlanSessionDto,
  ExportDeliveryBundleResultDto,
} from "../../shared/duanju-ipc";
import { redactSensitiveText } from "../storage/diagnostic-log";
import { sanitizeJianyingDraftName } from "./jianying-draft-verifier";
import { generateQcContactSheets } from "./qc-contact-sheet";
import { loadRunLedger, renderRunLedgerMarkdown } from "./run-ledger";
import { writeZipArchive, type ZipEntryInput } from "./zip-writer";

/**
 * 豆包同级一键交付审计包导出器：
 * 产出完整目录：
 * - {draftName}-完整运行日志.md
 * - {draftName}-排片表.md
 * - {draftName}-plan.tsv
 * - qc/contact_A.png, contact_B.png（当原片存在且 includeContactSheets !== false）
 * - {draftName}-原始记录.zip（脱敏后的 run-ledger.json / plan.tsv / anchors.tsv / director-report.json / qc 联系表）
 */

function fmtMmSs(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function buildPlanTsv(session: CutPlanSessionDto): string {
  const header = "no\tstart\tend\ttail\ttitle\topen\tendq\topen_zh\tend_zh\torigin\tgap";
  const rows = session.rows.map((r) => {
    const clean = (s: string | undefined) => (s || "").replace(/[\t\r\n]+/g, " ").trim();
    return [
      r.no,
      r.startAbsSec.toFixed(2),
      r.endAbsSec.toFixed(2),
      r.outroId || "",
      clean(r.title),
      clean(r.openText),
      clean(r.endText),
      clean(r.openZh),
      clean(r.endZh),
      r.origin || "ai_selected",
      r.postSpeechGapSec.toFixed(2),
    ].join("\t");
  });
  return [header, ...rows].join("\n") + "\n";
}

function buildAnchorsTsv(session: CutPlanSessionDto): string {
  const header = "id\tepisode\tabs_start\tabs_end\tpost_silence\thook_score\tcliff_score\ttext";
  const rows = session.anchors.map((a) =>
    [
      a.id,
      a.episodeNum,
      a.absStartSec.toFixed(2),
      a.absEndSec.toFixed(2),
      a.postSilenceSec.toFixed(2),
      a.hookScore.toFixed(1),
      a.cliffhangerScore.toFixed(1),
      a.text.replace(/[\t\r\n]+/g, " ").trim(),
    ].join("\t"),
  );
  return [header, ...rows].join("\n") + "\n";
}

function buildScheduleMarkdown(session: CutPlanSessionDto): string {
  const lines: string[] = [];
  lines.push(`# ${session.draftName} · 排片表与选点依据`);
  lines.push("");
  lines.push(
    `- 剧名：《${session.dramaTitle}》 · 共 **${session.rows.length} 条** · 单条 **${fmtMmSs(session.validation.minTotalSec)}–${fmtMmSs(session.validation.maxTotalSec)}** · 开头唯一 **${session.validation.uniqueOpenings}/${session.rows.length}** · 结尾唯一 **${session.validation.uniqueEndings}/${session.rows.length}** · 峰值覆盖 **${session.validation.peakSecondCoverage}**`,
  );
  lines.push(
    `- 04 音频复核：**${session.validation.audioPassCount}/${session.rows.length}** 通过戛然而止`,
  );
  lines.push("");
  lines.push("| # | 标题 | 区间 | 时长 | 尾静音 | 来源 | 开头（原句 / 中文大意） | 结尾（原句 / 中文大意） |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const r of session.rows) {
    const clean = (s: string) => s.replace(/\|/g, "／").replace(/\r?\n/g, " ");
    const origin =
      r.origin === "local_fallback"
        ? "本地兜底"
        : r.origin === "audio_gate_repaired"
        ? "闸门精修"
        : r.origin === "user_edited"
        ? "人工微调"
        : "AI 严选";
    lines.push(
      `| ${String(r.no).padStart(2, "0")} | ${clean(r.title)} | EP${r.startEpisodeNum}@${r.startLocalSec.toFixed(1)}s → EP${r.endEpisodeNum}@${r.endLocalSec.toFixed(1)}s | ${fmtMmSs(r.totalDurationSec)} | +${r.postSpeechGapSec.toFixed(2)}s | ${origin} | ${clean(r.openText.slice(0, 60))}${r.openZh ? `<br>${clean(r.openZh)}` : ""} | ${clean(r.endText.slice(0, 60))}${r.endZh ? `<br>${clean(r.endZh)}` : ""} |`,
    );
  }
  lines.push("");
  lines.push("## 逐条入选理由与落选候选对比");
  lines.push("");
  for (const r of session.rows) {
    lines.push(`### #${String(r.no).padStart(2, "0")} ${r.title}`);
    if (r.rationale) {
      lines.push(`- **钩子类型**：${r.rationale.hookCategory}（开头 ${r.openScore ?? "—"} 分 / 结尾 ${r.endScore ?? "—"} 分）`);
      lines.push(`- **为什么开头好**：${r.rationale.whyOpenWorks}`);
      if (r.rationale.whyBetterThanAlternatives) {
        lines.push(`- **为什么比别的好**：${r.rationale.whyBetterThanAlternatives}`);
      }
      for (const rej of r.rationale.rejectedOpenCandidates) {
        lines.push(
          `  - 落选 \`EP${rej.episodeNum}@${rej.localSec.toFixed(1)}s\`（${rej.score.toFixed(1)}分）：「${rej.quote.slice(0, 60)}」—— ${rej.whyWeaker}`,
        );
      }
      if (r.rationale.whyEndCliffhanger) {
        lines.push(`- **结尾悬念**：${r.rationale.whyEndCliffhanger}`);
      }
      if (r.rationale.crossClipEcho) {
        lines.push(`- **跨条呼应**：${r.rationale.crossClipEcho}`);
      }
    } else {
      lines.push(`- 开头理由：${r.openReason || "—"}；结尾理由：${r.endReason || "—"}`);
    }
    lines.push("");
  }
  return redactSensitiveText(lines.join("\n"));
}

export function deliveryBaseName(session: Pick<CutPlanSessionDto, "draftName" | "sessionId">): string {
  // 草稿名按 UTF-16 限长，Linux 文件名还要给中文后缀预留 UTF-8 字节。
  const name = sanitizeJianyingDraftName(session.draftName, session.sessionId);
  let prefix = "";
  let bytes = 0;
  for (const char of name) {
    // The upstream 80-code-unit limit can leave a lone high surrogate.
    if (/^[\uD800-\uDFFF]$/u.test(char)) continue;
    bytes += Buffer.byteLength(char, "utf8");
    if (bytes > 150) break;
    prefix += char;
  }
  return prefix.trimEnd() || "未命名草稿";
}

export async function exportSessionDeliveryBundle(options: {
  session: CutPlanSessionDto;
  targetDir: string;
  includeContactSheets?: boolean;
  signal?: AbortSignal;
}): Promise<ExportDeliveryBundleResultDto> {
  const { session, includeContactSheets = true, signal } = options;
  const bundleDir = path.resolve(options.targetDir);
  fs.mkdirSync(bundleDir, { recursive: true });
  const baseName = deliveryBaseName(session);

  const ledgerObj = loadRunLedger(session.sessionId);
  const runLogMd = ledgerObj
    ? redactSensitiveText(ledgerObj.markdownReport)
    : renderRunLedgerMarkdown(
        {
          sessionId: session.sessionId,
          jobId: `export_${session.sessionId}`,
          dramaTitle: session.dramaTitle,
          startedAt: session.createdAt,
          finishedAt: new Date().toISOString(),
          totalElapsedMs: session.runLedgerSummary?.totalElapsedMs ?? 0,
          stages: [],
          coverageAudit: {
            totalEpisodes: session.inspection.episodes.length,
            aiReadEpisodes: session.runLedgerSummary?.aiReadEpisodes ?? session.inspection.episodes.length,
            totalAnchors: session.anchors.length,
            cjkNoiseFilteredCount: 0,
            fallbackRowNumbers: session.runLedgerSummary?.fallbackRows ?? [],
            audioGateRounds: session.runLedgerSummary?.audioGateRounds ?? 0,
            audioGateViolationsLeft: session.runLedgerSummary?.audioGateViolationsLeft ?? 0,
          },
          diffs: [],
          warnings: [],
        },
        session,
      );

  const scheduleMd = buildScheduleMarkdown(session);
  const planTsv = buildPlanTsv(session);
  const anchorsTsv = buildAnchorsTsv(session);

  const runLogPath = path.join(bundleDir, `${baseName}-完整运行日志.md`);
  const schedulePath = path.join(bundleDir, `${baseName}-排片表.md`);
  const planTsvPath = path.join(bundleDir, `${baseName}-plan.tsv`);

  fs.writeFileSync(runLogPath, runLogMd, "utf8");
  fs.writeFileSync(schedulePath, scheduleMd, "utf8");
  fs.writeFileSync(planTsvPath, redactSensitiveText(planTsv), "utf8");

  const files: string[] = [runLogPath, schedulePath, planTsvPath];
  const contactSheets: string[] = [];
  let darkFrameWarnings: string[] = [];
  const zipEntries: ZipEntryInput[] = [
    { name: "README.txt", content: `${baseName} 交付审计原始记录（全部密钥已自动脱敏）。\n` },
    { name: "plan.tsv", content: redactSensitiveText(planTsv) },
    { name: "anchors.tsv", content: redactSensitiveText(anchorsTsv) },
    {
      name: "run-ledger.json",
      content: redactSensitiveText(JSON.stringify(ledgerObj ?? { sessionId: session.sessionId, note: "legacy session without detailed ledger" }, null, 2)),
    },
    {
      name: "director-report.json",
      content: redactSensitiveText(
        JSON.stringify(
          {
            dramaTitle: session.dramaTitle,
            aiSummary: session.aiSummary,
            directorReport: session.directorReport ?? null,
            validation: session.validation,
          },
          null,
          2,
        ),
      ),
    },
  ];

  if (includeContactSheets) {
    const qcDir = path.join(bundleDir, "qc");
    const qcRes = await generateQcContactSheets({
      episodes: session.inspection.episodes,
      rows: session.rows,
      outDir: qcDir,
      signal,
    });
    contactSheets.push(...qcRes.sheetPaths);
    darkFrameWarnings = qcRes.darkFrameWarnings;
    files.push(...qcRes.sheetPaths);
    for (const sp of qcRes.sheetPaths) {
      zipEntries.push({
        name: `qc/${path.basename(sp)}`,
        content: fs.readFileSync(sp),
      });
    }
  }

  const zipPath = writeZipArchive(path.join(bundleDir, `${baseName}-原始记录.zip`), zipEntries);
  files.push(zipPath);

  return {
    bundleDir,
    files,
    contactSheets,
    zipPath,
    darkFrameWarnings,
  };
}
