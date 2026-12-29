import fs from "node:fs";
import path from "node:path";
import type {
  AiRunTelemetryDto,
  CutMutationDiffDto,
  CutPlanSessionDto,
  RunLedgerCoverageAuditDto,
  RunLedgerDto,
  RunLedgerStageKey,
  RunLedgerSummaryDto,
  RunStageRecordDto,
} from "../../shared/duanju-ipc";
import { resolveDataDir } from "../storage/app-store";
import { logDiagnostic, redactSensitiveText } from "../storage/diagnostic-log";
import { renderAiTelemetryMarkdownLines } from "./ai-telemetry";
import { expandContinuousRangeToClips } from "./timeline-probe";

/**
 * 任务级执行溯源与改动账本（RunLedger）：
 * - 按 sessionId 持久化 `<userData>/run-logs/<sessionId>.json` 与 `.md`；
 * - 记录每个阶段耗时、覆盖率审计、AI/音频闸门/人工微调的全部修改前后 Diff 表；
 * - 全部落盘文本 100% 经过 `redactSensitiveText` 脱敏，绝不泄露 API Key。
 */

const STAGE_LABELS: Record<RunLedgerStageKey, string> = {
  probe: "阶段 1 · 素材盘点与时间轴",
  overlay: "阶段 1b · 模板像素去黑边",
  ocr: "阶段 2 · 字幕识别与语种探测",
  whisper: "阶段 2b · 内置离线 Whisper 语音转写",
  audio: "阶段 3 · 20ms RMS 自适应人声包络",
  ai_pass1_chunks: "阶段 4 · 全剧分层通读（Map-Reduce）",
  ai_pass2_rank: "阶段 5 · 导演总纲与深度判词精排",
  dp_pair: "阶段 5b · 确定性 DP 全局配对求解",
  audio_gate_04: "阶段 6 · 独立 04 原片 PCM 音频复核闸门",
  thumbs: "阶段 7 · 首尾封面缩略图抽取",
  export: "阶段 8 · 交付导出",
};

const ROUND_LABELS: Record<string, string> = {
  ai_initial: "AI 初选入围",
  rms_snap: "人声静音吸附",
  gate_round_1: "04 闸门第 1 轮修正",
  gate_round_2: "04 闸门第 2 轮修正",
  gate_round_3: "04 闸门第 3 轮修正",
  local_fallback: "本地规则兜底",
  user_nudge: "用户手动微调句点",
  user_swap_ending: "用户换结尾",
  user_spawn_variant: "用户衍生变体",
  user_delete: "用户删除成片",
  user_edit: "用户手动编辑",
};

function fmtMmSs(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function redactRecord<T>(value: T): T {
  const raw = JSON.stringify(value);
  return JSON.parse(redactSensitiveText(raw)) as T;
}

function getRunLogsDir(): string {
  const dir = path.join(resolveDataDir(), "run-logs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getLedgerPaths(sessionId: string): { jsonPath: string; mdPath: string } {
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = getRunLogsDir();
  return {
    jsonPath: path.join(dir, `${safeId}.json`),
    mdPath: path.join(dir, `${safeId}.md`),
  };
}

export function renderRunLedgerMarkdown(
  ledger: Omit<RunLedgerDto, "markdownReport">,
  session: CutPlanSessionDto,
): string {
  const totalBodySec = session.rows.reduce((acc, r) => acc + r.bodyDurationSec, 0);
  const totalOutSec = session.rows.reduce((acc, r) => acc + r.totalDurationSec, 0);
  const srcTotalSec = Math.max(1, session.inspection.totalDurationSec);
  const reuseRatio = (totalBodySec / srcTotalSec).toFixed(2);
  const epCount = session.inspection.episodes.length;
  const fallbackRows = ledger.coverageAudit.fallbackRowNumbers;

  const lines: string[] = [];
  lines.push(`# ${session.draftName} · 完整运行日志`);
  lines.push("");
  lines.push(
    `> 生成时间：${ledger.finishedAt || ledger.startedAt}；会话 \`${session.sessionId}\`；任务 \`${ledger.jobId}\`；总耗时 **${(ledger.totalElapsedMs / 1000).toFixed(1)}s**；`,
  );
  lines.push(`> 源素材：\`${session.episodesDir}\`（${epCount} 集，合计 ${srcTotalSec.toFixed(2)}s / ${fmtMmSs(srcTotalSec)}）。`);
  lines.push("");

  lines.push("## 一、结果总览");
  lines.push("");
  lines.push("| 项目 | 数值/结论 |");
  lines.push("|---|---|");
  lines.push(
    `| 剧名 / 规格 | 《${session.dramaTitle}》· ${epCount} 集，${session.inspection.dominantWidth}×${session.inspection.dominantHeight}@${session.inspection.dominantFps}fps，总长 **${fmtMmSs(srcTotalSec)}** |`,
  );
  lines.push(
    `| 成片产出 | **${session.rows.length} 条**，单条 **${fmtMmSs(session.validation.minTotalSec)}–${fmtMmSs(session.validation.maxTotalSec)}**，合计 **${totalOutSec.toFixed(2)}s（${fmtMmSs(totalOutSec)}）**，素材复用率 **${reuseRatio}×** |`,
  );
  lines.push(
    `| 分析链路 | \`${session.analysisModeUsed || session.plannerUsed}\`${session.aiModelUsed ? ` · 模型 \`${session.aiModelUsed}\`` : ""} · 字幕源 \`${session.subtitleSource}\`${ledger.coverageAudit.subtitleLanguage ? ` (${ledger.coverageAudit.subtitleLanguage})` : ""} |`,
  );
  lines.push(
    `| 全剧覆盖审计 | AI 实读 **${ledger.coverageAudit.aiReadEpisodes}/${ledger.coverageAudit.totalEpisodes} 集** · 锚点 **${ledger.coverageAudit.totalAnchors}** · 清洗假汉字噪点 **${ledger.coverageAudit.cjkNoiseFilteredCount}** |`,
  );
  lines.push(
    `| 唯一性与重叠 | 开头唯一 **${session.validation.uniqueOpenings}/${session.rows.length}**（最大复用 ${session.validation.maxOpeningReuse} 次）· 结尾唯一 **${session.validation.uniqueEndings}/${session.rows.length}** · 秒钟峰值覆盖 **${session.validation.peakSecondCoverage}** |`,
  );
  lines.push(
    `| 04 音频复核闸门 | 迭代 **${ledger.coverageAudit.audioGateRounds}** 轮 · 通过 **${session.validation.audioPassCount}/${session.rows.length}** · 残余违规 **${ledger.coverageAudit.audioGateViolationsLeft}** |`,
  );
  lines.push(
    `| 本地兜底标记 | ${fallbackRows.length > 0 ? `⚠ 第 ${fallbackRows.join(", ")} 条使用了本地规则兜底` : "0 条兜底（全部来自主链路）"} |`,
  );
  lines.push(
    `| 模板 / 片尾 | 模板：${session.overlay ? "已开启（外圈 10px α=0 零黑边）" : "未启用"} · 片尾：${session.rows.some((r) => Boolean(r.outroId)) ? "已开启轮换" : "未启用"} |`,
  );
  lines.push("");

  if (ledger.aiTelemetry && ledger.aiTelemetry.calls > 0) {
    lines.push(...renderAiTelemetryMarkdownLines(ledger.aiTelemetry));
  }

  lines.push("## 二、分阶段执行记录（AI 与系统实际做了什么）");
  lines.push("");
  if (ledger.stages.length === 0) {
    lines.push("- （暂无阶段记录）");
  } else {
    lines.push("| 阶段 | 状态 | 耗时 | 执行摘要与关键指标 |");
    lines.push("|---|---|---|---|");
    for (const st of ledger.stages) {
      const label = STAGE_LABELS[st.stage] || st.stage;
      const statusText =
        st.status === "done"
          ? "✅ 完成"
          : st.status === "skipped_cache"
          ? "⚡ 命中缓存"
          : st.status === "fallback"
          ? "⚠ 降级兜底"
          : "❌ 失败";
      const metricsStr = st.metrics
        ? " · " +
          Object.entries(st.metrics)
            .map(([k, v]) => `${k}=${v}`)
            .join(", ")
        : "";
      lines.push(
        `| ${label} | ${statusText} | ${(st.elapsedMs / 1000).toFixed(2)}s | ${st.summary.replace(/\|/g, "／")}${metricsStr.replace(/\|/g, "／")} |`,
      );
    }
  }
  lines.push("");

  lines.push("## 三、AI 初选 / 音频闸门 / 人工微调 修改前后 Diff 账本");
  lines.push("");
  if (ledger.diffs.length === 0) {
    lines.push("- 本次未触发切点修正或手动微调，初选切点直接全部通过 04 音频复核。");
  } else {
    lines.push("| 轮次 | 条号 | 字段 | 修正前 | 修正后 | 原因 |");
    lines.push("|---|---|---|---|---|---|");
    for (const d of ledger.diffs) {
      const roundLabel = ROUND_LABELS[d.round] || d.round;
      lines.push(
        `| ${roundLabel} | #${String(d.clipNo).padStart(2, "0")} | \`${d.field}\` | ${d.beforeValue.replace(/\|/g, "／")} | ${d.afterValue.replace(/\|/g, "／")} | ${d.reason.replace(/\|/g, "／")} |`,
      );
    }
  }
  lines.push("");

  if (session.directorReport || session.aiSummary) {
    lines.push("## 四、AI 剧情总纲与排片思考");
    lines.push("");
    if (session.directorReport) {
      const dr = session.directorReport;
      if (dr.detectedTitle) lines.push(`- **识别剧名**：《${dr.detectedTitle}》`);
      if (dr.logline) lines.push(`- **一句话主线**：${dr.logline}`);
      if (dr.mainPlot) lines.push(`- **剧情脉络**：${dr.mainPlot}`);
      if (dr.characterConflicts.length > 0) {
        lines.push(`- **核心人物冲突**：${dr.characterConflicts.join("；")}`);
      }
      if (dr.climaxMap.length > 0) {
        lines.push(`- **高潮爽点分布**：${dr.climaxMap.join("；")}`);
      }
      if (dr.pacingRationale) lines.push(`- **本批排布逻辑**：${dr.pacingRationale}`);
    } else if (session.aiSummary) {
      lines.push(session.aiSummary);
    }
    lines.push("");
  }

  lines.push("## 五、每条成片的精确源片段与选点依据");
  lines.push("");
  for (const row of session.rows) {
    const originTag =
      row.origin === "local_fallback"
        ? "本地兜底"
        : row.origin === "audio_gate_repaired"
        ? "04 闸门精修"
        : row.origin === "user_edited"
        ? "人工微调"
        : "AI 严选";
    lines.push(
      `### 第 ${String(row.no).padStart(2, "0")} 条 · ${row.title}（${originTag} · ${fmtMmSs(row.totalDurationSec)}）`,
    );
    lines.push("");
    try {
      const slices = expandContinuousRangeToClips(
        session.inspection.episodes,
        row.startAbsSec,
        row.endAbsSec,
      );
      const chain = slices
        .map(
          (s) =>
            `F${s.episodeNum} ${s.sourceStartSec.toFixed(1)}–${(s.sourceStartSec + s.durationSec).toFixed(1)}（${s.durationSec.toFixed(1)}s）`,
        )
        .join(" → ");
      lines.push(
        `- **全局区间**：${row.startAbsSec.toFixed(2)}–${row.endAbsSec.toFixed(2)}s，正片 ${row.bodyDurationSec.toFixed(2)}s，尾静音 +${row.postSpeechGapSec.toFixed(2)}s（${row.audioCheckOk ? "✓ 戛然而止" : "⚠ 需微调"}）；源片段：${chain}。`,
      );
    } catch {
      lines.push(
        `- **全局区间**：${row.startAbsSec.toFixed(2)}–${row.endAbsSec.toFixed(2)}s，EP${row.startEpisodeNum}@${row.startLocalSec.toFixed(1)}s → EP${row.endEpisodeNum}@${row.endLocalSec.toFixed(1)}s。`,
      );
    }
    lines.push(
      `- **开头**（${row.openScore ?? "—"} 分）：「${row.openText}」${row.openZh ? ` —— ${row.openZh}` : ""}`,
    );
    lines.push(
      `- **结尾**（${row.endScore ?? "—"} 分）：「${row.endText}」${row.endZh ? ` —— ${row.endZh}` : ""}`,
    );
    if (row.rationale) {
      const rt = row.rationale;
      lines.push(`- **为什么选这个开头**（${rt.hookCategory}）：${rt.whyOpenWorks}`);
      if (rt.whyBetterThanAlternatives) {
        lines.push(`- **为什么比同区间候选好**：${rt.whyBetterThanAlternatives}`);
      }
      for (const rej of rt.rejectedOpenCandidates) {
        lines.push(
          `  - 落选对比 \`EP${rej.episodeNum}@${rej.localSec.toFixed(1)}s\`（${rej.score.toFixed(1)} 分）：「${rej.quote.slice(0, 60)}」${rej.zhTranslation ? `（${rej.zhTranslation}）` : ""} —— ${rej.whyWeaker}`,
        );
      }
      if (rt.whyEndCliffhanger) {
        lines.push(`- **结尾悬念依据**：${rt.whyEndCliffhanger}`);
      }
      if (rt.crossClipEcho) {
        lines.push(`- **跨条呼应**：${rt.crossClipEcho}`);
      }
    } else if (row.openReason || row.endReason) {
      lines.push(`- **判词**：开头「${row.openReason || "—"}」；结尾「${row.endReason || "—"}」`);
    }
    lines.push("");
  }

  if (ledger.warnings.length > 0 || session.validation.warnings.length > 0 || session.validation.violations.length > 0) {
    lines.push("## 六、异常、降级与校验提醒");
    lines.push("");
    for (const v of session.validation.violations) lines.push(`- ❌ 违规：${v}`);
    for (const w of ledger.warnings) lines.push(`- ⚠ 运行告警：${w}`);
    for (const w of session.validation.warnings) lines.push(`- ⚠ 校验提醒：${w}`);
    lines.push("");
  }

  return redactSensitiveText(lines.join("\n"));
}

export class RunLedgerBuilder {
  public readonly jobId: string;
  public readonly startedAt: string;
  private readonly startMs: number;
  private readonly stageStarts = new Map<RunLedgerStageKey, number>();
  private readonly stages: RunStageRecordDto[] = [];
  private readonly diffs: CutMutationDiffDto[] = [];
  private readonly warnings: string[] = [];
  private aiTelemetry: AiRunTelemetryDto | undefined;
  private coverageAudit: RunLedgerCoverageAuditDto = {
    totalEpisodes: 0,
    aiReadEpisodes: 0,
    totalAnchors: 0,
    cjkNoiseFilteredCount: 0,
    fallbackRowNumbers: [],
    audioGateRounds: 0,
    audioGateViolationsLeft: 0,
  };

  constructor(jobId?: string) {
    this.jobId = jobId || `job_${Date.now().toString(36)}`;
    this.startMs = Date.now();
    this.startedAt = new Date(this.startMs).toISOString();
  }

  startStage(stage: RunLedgerStageKey): void {
    this.stageStarts.set(stage, Date.now());
  }

  endStage(
    stage: RunLedgerStageKey,
    status: RunStageRecordDto["status"],
    summary: string,
    metrics?: Record<string, string | number | boolean>,
  ): void {
    const t0 =
      this.stageStarts.get(stage) ??
      (stage === "whisper" ? this.stageStarts.get("ocr") : undefined) ??
      Date.now();
    const elapsedMs = Math.max(0, Date.now() - t0);
    this.stages.push({
      stage,
      status,
      elapsedMs,
      summary: redactSensitiveText(summary),
      ...(metrics ? { metrics: redactRecord(metrics) } : {}),
    });
    this.stageStarts.delete(stage);
    if (stage === "whisper") this.stageStarts.delete("ocr");
  }

  addDiff(diff: CutMutationDiffDto): void {
    this.diffs.push({
      ...diff,
      ts: diff.ts || new Date().toISOString(),
      beforeValue: redactSensitiveText(diff.beforeValue),
      afterValue: redactSensitiveText(diff.afterValue),
      reason: redactSensitiveText(diff.reason),
    });
  }

  addDiffs(diffs: CutMutationDiffDto[]): void {
    for (const d of diffs) this.addDiff(d);
  }

  addWarning(warning: string): void {
    const clean = redactSensitiveText(warning);
    this.warnings.push(clean);
    logDiagnostic("warn", "run.ledger", clean, { jobId: this.jobId });
  }

  patchCoverageAudit(patch: Partial<RunLedgerCoverageAuditDto>): void {
    this.coverageAudit = { ...this.coverageAudit, ...patch };
  }

  setAiTelemetry(telemetry: AiRunTelemetryDto): void {
    this.aiTelemetry = telemetry;
  }

  finalize(session: CutPlanSessionDto): { ledger: RunLedgerDto; summary: RunLedgerSummaryDto } {
    const finishedAt = new Date().toISOString();
    const totalElapsedMs = Math.max(0, Date.now() - this.startMs);
    const effectiveAiTelemetry = this.aiTelemetry ?? session.aiTelemetry;
    const baseLedger: Omit<RunLedgerDto, "markdownReport"> = {
      sessionId: session.sessionId,
      jobId: this.jobId,
      dramaTitle: session.dramaTitle,
      startedAt: this.startedAt,
      finishedAt,
      totalElapsedMs,
      stages: redactRecord(this.stages),
      coverageAudit: redactRecord(this.coverageAudit),
      diffs: redactRecord(this.diffs),
      warnings: redactRecord(this.warnings),
      ...(effectiveAiTelemetry ? { aiTelemetry: redactRecord(effectiveAiTelemetry) } : {}),
    };
    const markdownReport = renderRunLedgerMarkdown(baseLedger, session);
    const ledger: RunLedgerDto = { ...baseLedger, markdownReport };
    saveRunLedger(ledger);
    return {
      ledger,
      summary: {
        totalElapsedMs,
        aiReadEpisodes: ledger.coverageAudit.aiReadEpisodes,
        totalEpisodes: ledger.coverageAudit.totalEpisodes,
        diffCount: ledger.diffs.length,
        fallbackRows: [...ledger.coverageAudit.fallbackRowNumbers],
        audioGateRounds: ledger.coverageAudit.audioGateRounds,
        audioGateViolationsLeft: ledger.coverageAudit.audioGateViolationsLeft,
        ...(effectiveAiTelemetry ? { aiTelemetry: redactRecord(effectiveAiTelemetry) } : {}),
      },
    };
  }
}

export function saveRunLedger(ledger: RunLedgerDto): void {
  try {
    const { jsonPath, mdPath } = getLedgerPaths(ledger.sessionId);
    const safeJson = redactSensitiveText(JSON.stringify(ledger, null, 2));
    const safeMd = redactSensitiveText(ledger.markdownReport);
    fs.writeFileSync(jsonPath, safeJson, "utf8");
    fs.writeFileSync(mdPath, safeMd, "utf8");
  } catch {
    // Logging IO must never crash planning workflow
  }
}

export function loadRunLedger(sessionId: string): RunLedgerDto | null {
  try {
    const { jsonPath } = getLedgerPaths(sessionId);
    if (!fs.existsSync(jsonPath)) return null;
    return JSON.parse(fs.readFileSync(jsonPath, "utf8")) as RunLedgerDto;
  } catch {
    return null;
  }
}

export function appendUserMutationDiff(
  session: CutPlanSessionDto,
  diff: CutMutationDiffDto,
): void {
  try {
    const existing = loadRunLedger(session.sessionId);
    const base: Omit<RunLedgerDto, "markdownReport"> = existing
      ? {
          sessionId: existing.sessionId,
          jobId: existing.jobId,
          dramaTitle: session.dramaTitle,
          startedAt: existing.startedAt,
          finishedAt: new Date().toISOString(),
          totalElapsedMs: existing.totalElapsedMs,
          stages: existing.stages,
          coverageAudit: existing.coverageAudit,
          diffs: [...existing.diffs],
          warnings: existing.warnings,
          ...(existing.aiTelemetry ? { aiTelemetry: existing.aiTelemetry } : {}),
        }
      : {
          sessionId: session.sessionId,
          jobId: `legacy_${session.sessionId}`,
          dramaTitle: session.dramaTitle,
          startedAt: session.createdAt,
          finishedAt: new Date().toISOString(),
          totalElapsedMs: 0,
          stages: [],
          coverageAudit: {
            totalEpisodes: session.inspection.episodes.length,
            aiReadEpisodes: session.inspection.episodes.length,
            totalAnchors: session.anchors.length,
            cjkNoiseFilteredCount: 0,
            fallbackRowNumbers: [],
            audioGateRounds: 0,
            audioGateViolationsLeft: session.rows.filter((r) => !r.audioCheckOk).length,
          },
          diffs: [],
          warnings: [],
        };
    base.diffs.push({
      ...diff,
      ts: diff.ts || new Date().toISOString(),
      beforeValue: redactSensitiveText(diff.beforeValue),
      afterValue: redactSensitiveText(diff.afterValue),
      reason: redactSensitiveText(diff.reason),
    });
    const markdownReport = renderRunLedgerMarkdown(base, session);
    saveRunLedger({ ...base, markdownReport });
  } catch {
    // ignore
  }
}
