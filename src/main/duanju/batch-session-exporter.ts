import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AssetBankEntryDto,
  BatchExportCompletedInputDto,
  BatchExportCompletedResultDto,
  CutPlanSessionDto,
  ExportMp4ResultDto,
  MashupPlanSessionDto,
  ProgressEventDto,
} from "../../shared/duanju-ipc";
import { probeMedia } from "../media/ffmpeg";
import {
  getAppSettings,
  listAssetBankEntries,
  loadMashupSession,
  loadPlanSession,
  resolveDataDir,
  saveAssetBankEntries,
} from "../storage/app-store";
import { redactSensitiveText } from "../storage/diagnostic-log";
import { exportSessionToJianyingDraft, exportSessionToMp4 } from "./cut-series";
import { exportQcStatus, summarizeExportQc } from "./export-qc";
import { sanitizeJianyingDraftName } from "./jianying-draft-verifier";
import {
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
} from "./mashup-series";

/**
 * 后台队列跨模式一键批量交付（短剧切片 + 多源混剪）与本地素材资产库管理模块。
 */

function resolveBatchMp4Directory(
  outputRoot: string,
  ses: CutPlanSessionDto | MashupPlanSessionDto,
  label: "短剧" | "混剪",
): string {
  const safeFolder = sanitizeJianyingDraftName(ses.draftName, ses.sessionId);
  const rootPrefix = outputRoot.endsWith(path.sep) ? outputRoot : outputRoot + path.sep;
  const subOut = path.resolve(outputRoot, safeFolder);
  if (subOut === outputRoot || !subOut.startsWith(rootPrefix)) {
    throw new Error(`${label}批量交付输出目录越界，已拒绝导出：${subOut}`);
  }
  return subOut;
}

/**
 * 批量队列一键交付：一次性把后台队列里所有已完成的剧目（支持混剪与短剧切片混合）
 * 统一写入剪映草稿或逐部建子目录导出 MP4，并产出总汇总报告 Markdown。
 */
export async function batchExportCompletedSessions(
  input: BatchExportCompletedInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<BatchExportCompletedResultDto> {
  const settings = getAppSettings();
  const draftsRoot = input.draftsRoot?.trim() || settings.draftsRoot;
  const includeAuditBundle = input.includeAuditBundle ?? settings.exportAuditBundleByDefault;
  const outputRoot =
    input.target === "mp4"
      ? path.resolve(input.outputDir?.trim() || path.join(resolveDataDir(), "deliverables", "batch-mp4"))
      : path.resolve(draftsRoot);

  if (input.target === "mp4") {
    fs.mkdirSync(outputRoot, { recursive: true });
  }

  type BatchItem = BatchExportCompletedResultDto["results"][number] & Pick<ExportMp4ResultDto, "qcSummary">;
  const results: BatchItem[] = [];
  const reportRows: string[] = [];
  const qcDetails: string[] = [];

  function recordMp4(ses: CutPlanSessionDto | MashupPlanSessionDto, res: ExportMp4ResultDto) {
    const qcSummary = res.qcSummary ?? summarizeExportQc(res.exportedFiles);
    const { failed, warned = 0, passed } = qcSummary;
    const counts = `${failed} 条失败 / ${warned} 条警告 / ${passed} 条通过`;
    const ok = failed === 0;
    const mashup = "clips" in ses;
    const quality = mashup
      ? `导演 ${ses.validation.avgDirectorQualityScore ?? "-"} / 原创 ${ses.validation.avgOriginalityScore} / 违规 ${ses.validation.durationViolations ?? 0}`
      : `音频 ${ses.validation.audioPassCount}/${ses.rows.length}`;
    let status = mashup && ses.aiDegradedReason ? "⚠ 降级导出" : "✅ 成功";
    if (!ok) status = "❌ 失败（MP4 质检未通过）";
    else if (warned > 0) status = "⚠ 质检警告";

    for (const { clipNo, filePath, qc } of res.exportedFiles) {
      // 仅有汇总时不能推断具体异常文件。
      const fileStatus = exportQcStatus(qc);
      if (fileStatus === "pass" || (!qc && res.qcSummary)) continue;
      const label = fileStatus === "fail" ? "失败" : "警告";
      const reason = qc ? qc.issues?.join("，") || "请复查此文件" : "未核验，请人工复看";
      qcDetails.push(`- ${label} · 《${ses.dramaTitle}》第 ${clipNo} 条 · \`${filePath}\` · ${reason}`);
    }

    results.push({
      sessionId: ses.sessionId,
      dramaTitle: ses.dramaTitle,
      ok,
      targetPath: res.outputDir,
      clipCount: res.exportedFiles.length,
      qcSummary,
      ...(!ok && { error: `MP4 质检未通过：${counts}，请打开单剧详情定位异常文件` }),
    });
    reportRows.push(
      `| ${results.length} | 《${ses.dramaTitle}》 | ${mashup ? "多源混剪" : "短剧切片"} | ${res.exportedFiles.length} 条 | ${quality} · 质检 ${counts} | ${status} | \`${res.outputDir}\` |`,
    );
  }

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const pct = Math.round((i / Math.max(1, input.items.length)) * 95);

    if (item.workflowKind === "mashup") {
      const ses = loadMashupSession(item.sessionId);
      if (!ses) {
        results.push({
          sessionId: item.sessionId,
          dramaTitle: item.sessionId,
          ok: false,
          error: "找不到混剪会话记录",
        });
        reportRows.push(`| ${i + 1} | ${item.sessionId} | 多源混剪 | - | - | ❌ 失败 | 找不到混剪会话记录 |`);
        continue;
      }
      onProgress?.({
        stage: input.target === "mp4" ? "mp4" : "draft",
        percent: pct,
        message: `批量交付 (${i + 1}/${input.items.length})：《${ses.dramaTitle}》`,
      });
      try {
        if (input.target === "jianying") {
          const res = await exportMashupSessionToJianyingDraft({
            sessionId: ses.sessionId,
            draftName: ses.draftName,
            draftsRoot,
            includeAuditBundle,
          });
          results.push({
            sessionId: ses.sessionId,
            dramaTitle: ses.dramaTitle,
            ok: true,
            targetPath: res.draftPath,
            clipCount: res.timelineCount,
          });
          reportRows.push(
            `| ${i + 1} | 《${ses.dramaTitle}》 | 多源混剪 | ${ses.clips.length} 条 | 导演 ${ses.validation.avgDirectorQualityScore ?? "-"} / 原创 ${ses.validation.avgOriginalityScore} / 违规 ${ses.validation.durationViolations ?? 0} | ${ses.aiDegradedReason ? "⚠ 降级导出" : "✅ 成功"} | \`${res.draftPath}\` |`,
          );
        } else {
          const subOut = resolveBatchMp4Directory(outputRoot, ses, "混剪");
          const res = await exportMashupSessionToMp4({
            sessionId: ses.sessionId,
            outputDir: subOut,
            includeAuditBundle,
          });
          recordMp4(ses, res);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ sessionId: ses.sessionId, dramaTitle: ses.dramaTitle, ok: false, error: msg });
        reportRows.push(`| ${i + 1} | 《${ses.dramaTitle}》 | 多源混剪 | ${ses.clips.length} 条 | - | ❌ 失败 | ${msg.slice(0, 160)} |`);
      }
    } else {
      const ses = loadPlanSession(item.sessionId);
      if (!ses) {
        results.push({
          sessionId: item.sessionId,
          dramaTitle: item.sessionId,
          ok: false,
          error: "找不到短剧切片会话记录",
        });
        reportRows.push(`| ${i + 1} | ${item.sessionId} | 短剧切片 | - | - | ❌ 失败 | 找不到短剧切片会话记录 |`);
        continue;
      }
      onProgress?.({
        stage: input.target === "mp4" ? "mp4" : "draft",
        percent: pct,
        message: `批量交付 (${i + 1}/${input.items.length})：《${ses.dramaTitle}》`,
      });
      try {
        if (input.target === "jianying") {
          const res = await exportSessionToJianyingDraft({
            sessionId: ses.sessionId,
            draftName: ses.draftName,
            draftsRoot,
            includeAuditBundle,
          });
          results.push({
            sessionId: ses.sessionId,
            dramaTitle: ses.dramaTitle,
            ok: true,
            targetPath: res.draftPath,
            clipCount: res.timelineCount,
          });
          reportRows.push(
            `| ${i + 1} | 《${ses.dramaTitle}》 | 短剧切片 | ${res.timelineCount} 条 | 音频 ${ses.validation.audioPassCount}/${ses.rows.length} | ✅ 成功 | \`${res.draftPath}\` |`,
          );
        } else {
          const subOut = resolveBatchMp4Directory(outputRoot, ses, "短剧");
          const res = await exportSessionToMp4({
            sessionId: ses.sessionId,
            outputDir: subOut,
            includeAuditBundle,
          });
          recordMp4(ses, res);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ sessionId: ses.sessionId, dramaTitle: ses.dramaTitle, ok: false, error: msg });
        reportRows.push(`| ${i + 1} | 《${ses.dramaTitle}》 | 短剧切片 | ${ses.rows.length} 条 | - | ❌ 失败 | ${msg.slice(0, 160)} |`);
      }
    }
  }

  const now = new Date();
  // M9: 汇总表文件名精确到秒，并自动递增 -2/-3 后缀，杜绝同秒/同分钟两次批量交付互相覆盖历史汇总表
  const stamp = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  // Never write non-draft files inside JianYing's draftsRoot; store JianYing batch summary under deliverables/!
  const summaryDir =
    input.target === "mp4"
      ? outputRoot
      : path.join(resolveDataDir(), "deliverables");
  fs.mkdirSync(summaryDir, { recursive: true });
  let summaryReportPath = path.join(summaryDir, `批量交付总汇总表-${stamp}.md`);
  for (let seq = 2; fs.existsSync(summaryReportPath); seq++) {
    summaryReportPath = path.join(summaryDir, `批量交付总汇总表-${stamp}-${seq}.md`);
  }

  const successCount = results.filter((r) => r.ok).length;
  const failedCount = results.length - successCount;
  const warned = results.reduce((sum, item) => sum + (item.qcSummary?.warned ?? 0), 0);
  const warningText = warned > 0 ? ` · 质检警告 ${warned} 条` : "";
  const md = [
    `# MUXI 批量交付总汇总表（${input.target === "mp4" ? "批量成品 MP4" : "剪映多时间线草稿"}）`,
    "",
    `> 生成时间：${now.toISOString()} · 总计 **${results.length}** 部剧 · 成功 **${successCount}** · 失败 **${failedCount}**${warningText}`,
    `> 输出根目录：\`${outputRoot}\``,
    "",
    "| # | 剧名 | 模式 | 产出条数 | 质量摘要 | 状态 | 交付路径 / 说明 |",
    "|---|---|---|---|---|---|---|",
    ...reportRows,
    "",
    ...(qcDetails.length ? ["## MP4 质检异常明细", "", ...qcDetails, ""] : []),
  ].join("\n");
  fs.writeFileSync(summaryReportPath, redactSensitiveText(md), "utf8");

  onProgress?.({
    stage: input.target === "mp4" ? "mp4" : "draft",
    percent: 100,
    message: `批量交付完成：成功 ${successCount} 部 · 失败 ${failedCount} 部${warningText}`,
  });

  return {
    totalCount: results.length,
    successCount,
    failedCount,
    summaryReportPath,
    outputRoot,
    results,
  };
}

export async function saveNewAssetBankEntry(input: {
  id?: string;
  kind: "outro" | "hook" | "bgm";
  label: string;
  filePath: string;
  orientation?: "portrait" | "landscape";
  durationSec?: number;
  trimStartSec?: number;
  trimEndSec?: number;
  dramaTitle?: string;
  tags?: string[];
}): Promise<AssetBankEntryDto[]> {
  const resolved = path.resolve(input.filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`找不到素材文件：${resolved}`);
  }
  let orientation = input.orientation;
  let durationSec = input.durationSec;
  if (!orientation || !durationSec) {
    const meta = await probeMedia(resolved);
    orientation = orientation ?? (meta.width >= meta.height ? "landscape" : "portrait");
    durationSec = durationSec ?? Math.round(meta.durationSec * 100) / 100;
  }

  const list = listAssetBankEntries();
  const entry: AssetBankEntryDto = {
    id: input.id || `ast_${crypto.randomBytes(4).toString("hex")}`,
    kind: input.kind,
    label: input.label.trim(),
    filePath: resolved,
    orientation,
    durationSec,
    trimStartSec: input.trimStartSec,
    trimEndSec: input.trimEndSec,
    dramaTitle: input.dramaTitle,
    tags: input.tags ?? [],
    createdAt: new Date().toISOString(),
  };

  const idx = list.findIndex((e) => e.id === entry.id);
  if (idx >= 0) list[idx] = entry;
  else list.unshift(entry);
  return saveAssetBankEntries(list);
}

export function removeAssetBankEntry(id: string): AssetBankEntryDto[] {
  const next = listAssetBankEntries().filter((e) => e.id !== id);
  return saveAssetBankEntries(next);
}

// Re-export CutPlanSessionDto type usage helper to keep lint quiet
export type _AnySession = CutPlanSessionDto | MashupPlanSessionDto;

