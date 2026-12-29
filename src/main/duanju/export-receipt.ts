import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CutPlanSessionDto,
  ExportJianyingDraftResultDto,
  MashupPlanSessionDto,
} from "../../shared/duanju-ipc";
import { isJianyingRunning } from "../media/bundled-paths";
import { getAppStoreDb } from "../storage/app-store";
import { logDiagnostic } from "../storage/diagnostic-log";
import { exportSourceStats, withExportTarget } from "./export-target";
import { resolveSafeChildDir } from "./jianying-draft-verifier";
import { sha256File } from "./jianying-protocol-builders";
import { getLedgerPaths } from "./run-ledger";
import type { SubtitleLine } from "./subtitle-extractor";

type Session = CutPlanSessionDto | MashupPlanSessionDto;
type AuditBundle = { bundleDir: string; files: string[] };

function inputDigest(session: Session, variant: unknown): string {
  const sources = "rows" in session
    ? [
        ...session.inspection.episodes.map((ep) => ep.filePath),
        ...session.inspection.outros.map((outro) => outro.filePath),
        session.templatePngPath,
        session.overlay?.hardenedPngPath,
      ]
    : session.clips.flatMap((clip) => [
        ...clip.segments.map((seg) => seg.filePath), clip.bgmFilePath, clip.voiceoverFilePath,
      ]);
  return crypto.createHash("sha256").update(JSON.stringify({
    version: 1, session, variant, media: exportSourceStats(sources),
  })).digest("hex");
}

function draftFiles(dir: string): string[] {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("草稿目录已变更");
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(dir, entry.name);
    return entry.isDirectory() ? draftFiles(child) : [child];
  });
}

interface FileReceipt {
  name: string;
  size: number;
  hash: string;
}

// 先比对清单和大小，避免为新增或替换的大文件读取全部内容。草稿包含每条子时间线和模板。
function inspectFiles(root: string, files: string[], expected?: FileReceipt[]): FileReceipt[] | null {
  if (!files.length || (expected && files.length !== expected.length)) return null;
  const records: FileReceipt[] = [];
  for (const file of [...files].sort()) {
    const name = path.relative(root, file);
    if (name.startsWith(".." + path.sep) || path.isAbsolute(name)) return null;
    const stat = fs.lstatSync(file);
    const previous = expected?.[records.length];
    if (!stat.isFile() || (previous && (previous.name !== name || previous.size !== stat.size))) return null;
    const hash = sha256File(file);
    if (previous && previous.hash !== hash) return null;
    records.push({ name, size: stat.size, hash });
  }
  return records;
}

/** 草稿和审计包分别记账。审计包缺失或上次生成失败时，只需重试交付包。 */
function exportWithReceipt<T>(options: {
  kind: "draft" | "audit";
  targetDir: string;
  session: Session;
  variant: unknown;
  write: () => T | Promise<T>;
  files: (result: T) => string[];
  reuse: (result: T) => T;
}): Promise<T> {
  return withExportTarget(options.targetDir, async (destination) => {
    const db = getAppStoreDb();
    db.exec(`CREATE TABLE IF NOT EXISTS export_receipts (
      kind TEXT NOT NULL,
      destination TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      receipt_json TEXT NOT NULL,
      PRIMARY KEY (kind, destination)
    )`);
    const key = inputDigest(options.session, options.variant);
    const row = db.prepare(
      "SELECT receipt_json FROM export_receipts WHERE kind = ? AND destination = ? AND input_hash = ?",
    ).get(options.kind, destination, key);
    if (row) {
      try {
        const receipt = JSON.parse(String(row.receipt_json)) as { result: T; files: FileReceipt[] };
        if (Array.isArray(receipt.files) && inspectFiles(destination, options.files(receipt.result), receipt.files)) {
          return options.reuse(receipt.result);
        }
      } catch {
        // 目录、文件或记录损坏时走原有写入与备份流程。
      }
    }

    const result = await options.write();
    try {
      const files = inspectFiles(destination, options.files(result));
      if (files) {
        db.prepare("INSERT OR REPLACE INTO export_receipts (kind, destination, input_hash, receipt_json) VALUES (?, ?, ?, ?)")
          .run(options.kind, destination, key, JSON.stringify({ result, files }));
      }
    } catch (err) {
      logDiagnostic("warn", "export.receipt", "文件已写出，记录复用信息失败", { error: String(err) });
    }
    return result;
  });
}

export function exportDraftOnce(options: {
  draftsRoot: string;
  draftName: string;
  session: Session;
  includeSubtitleTrack?: boolean;
  subtitlesBySourceId?: Map<string, SubtitleLine[]>;
  write: () => Promise<ExportJianyingDraftResultDto>;
}): Promise<ExportJianyingDraftResultDto> {
  const { fullPath, safeName } = resolveSafeChildDir(options.draftsRoot, options.draftName);
  return exportWithReceipt({
    kind: "draft",
    targetDir: fullPath,
    session: options.session,
    variant: {
      safeName,
      subtitles: Boolean(options.includeSubtitleTrack),
      subtitleLines: options.subtitlesBySourceId && [...options.subtitlesBySourceId],
    },
    write: options.write,
    files: (result) => result.verify.ok && result.draftPath === fullPath ? draftFiles(fullPath) : [],
    reuse: (result) => ({ ...result, reused: true, backedUpEncryptedPath: null, jianyingRunning: isJianyingRunning() }),
  });
}

export function exportAuditOnce(options: {
  session: Session;
  targetDir: string;
  draftName: string;
  write: () => AuditBundle | Promise<AuditBundle>;
}): Promise<AuditBundle> {
  const logs = getLedgerPaths(options.session.sessionId);
  return exportWithReceipt({
    kind: "audit",
    targetDir: options.targetDir,
    session: options.session,
    variant: { draftName: options.draftName, log: exportSourceStats([logs.jsonPath, logs.mdPath]) },
    write: options.write,
    files: (result) => result.files,
    reuse: (result) => result,
  });
}
