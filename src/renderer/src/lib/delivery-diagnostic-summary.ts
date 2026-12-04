import type { DeliveryDiagnosticsDto } from "../../../shared/schemas/delivery-ipc";
import { reclaimHint } from "./delivery-reclaim-hint";

/**
 * 诊断包的五段摘要：让人不必打开 JSON 就知道该往哪修。
 *
 * 文件仍然要能导出（贴给别人、作为附件），但排障时第一个动作不该是「下载文件再翻」。
 * 五行分别回答：这次怪哪个环境项 / 现在环境还好吗 / 这是哪一版 / 数据本身对不对 / 这次比平时慢多少。
 * 每行都遵守同一条规则：**没有证据就说没有证据**，不说「正常」。
 */

export type SummaryTone = "mint" | "warning" | "danger" | "neutral";

export interface SummaryLine {
  key: "environment" | "preflight" | "fingerprint" | "audit" | "timing" | "reclaim";
  label: string;
  value: string;
  tone: SummaryTone;
}

function ageText(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return "检查时间未知";
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${Math.round(minutes)} 分钟前`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} 小时前` : `${Math.floor(hours / 24)} 天前`;
}

function elapsedSeconds(startedAt: string | null, finishedAt: string | null): number | null {
  if (!startedAt || !finishedAt) return null;
  const started = Date.parse(startedAt);
  const finished = Date.parse(finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) return null;
  return Math.round((finished - started) / 100) / 10;
}

export function diagnosticSummary(
  diagnostics: DeliveryDiagnosticsDto,
  options: { nowMs?: number } = {},
): SummaryLine[] {
  const lines: SummaryLine[] = [];

  // 1) 这次怪哪个环境项
  if (diagnostics.environment) {
    lines.push({
      key: "environment",
      label: "环境归因",
      value: `${diagnostics.environment.label}（${diagnostics.environment.id}）`,
      tone: "danger",
    });
  } else {
    lines.push({
      key: "environment",
      label: "环境归因",
      value: diagnostics.job.errorCode ? `与环境无关（${diagnostics.job.errorCode}）` : "本次没有失败",
      tone: diagnostics.job.errorCode ? "neutral" : "mint",
    });
  }

  // 2) 现在环境还好吗（unknown ≠ 正常）
  const preflight = diagnostics.lastPreflight;
  if (!preflight || preflight.state === "unknown") {
    lines.push({ key: "preflight", label: "当前环境", value: "未检查", tone: "neutral" });
  } else if (preflight.state === "blocked") {
    lines.push({
      key: "preflight",
      label: "当前环境",
      value: `有问题 ${preflight.fails.length} 项 · ${ageText(preflight.ageMinutes)}`,
      tone: "danger",
    });
  } else if (preflight.state === "stale") {
    lines.push({ key: "preflight", label: "当前环境", value: `结论已过期 · ${ageText(preflight.ageMinutes)}`, tone: "warning" });
  } else {
    lines.push({ key: "preflight", label: "当前环境", value: `可用 · ${ageText(preflight.ageMinutes)}`, tone: "mint" });
  }

  // 3) 任务交付的到底是哪一版（§25.127）：先确定结论属于哪一版，再谈这版本身对不对。
  const fingerprint = diagnostics.fingerprint;
  if (!fingerprint || !Array.isArray(fingerprint.items) || fingerprint.items.length === 0) {
    lines.push({ key: "fingerprint", label: "交付指纹", value: "没有可核对的字段", tone: "neutral" });
  } else if (fingerprint.status === "consistent") {
    lines.push({ key: "fingerprint", label: "交付指纹", value: "自洽（任务 = 计划）", tone: "mint" });
  } else {
    const first = fingerprint.items.find((item) => item.status === "fail") ?? fingerprint.items.find((item) => item.status === "warn");
    lines.push({
      key: "fingerprint",
      label: "交付指纹",
      value: fingerprint.status === "drifted" ? `不一致：${first?.message ?? "未知项"}` : `无法核对：${first?.message ?? "缺少可比字段"}` ,
      tone: fingerprint.status === "drifted" ? "danger" : "warning",
    });
  }
  // 3) 数据本身对不对
  const issues = diagnostics.audit?.issues ?? [];
  lines.push({
    key: "audit",
    label: "数据自洽",
    value: issues.length === 0 ? "没有发现问题" : `${issues.length} 处不一致`,
    tone: issues.length === 0 ? "mint" : "danger",
  });

  // 4) 有人刚清理过吗（§25.137）：产物「不见了」的第一嫌疑人，比错误码更靠前。
  const hint = reclaimHint(diagnostics, options.nowMs ?? Date.now());
  if (hint) lines.push({ key: "reclaim", label: "最近清理", value: hint, tone: "warning" });

  // 5) 这次比平时慢多少
  const elapsed = elapsedSeconds(diagnostics.job.startedAt, diagnostics.job.finishedAt);
  const baseline = diagnostics.baseline;
  if (elapsed === null) {
    lines.push({ key: "timing", label: "耗时", value: "没有完整的起止时间", tone: "neutral" });
  } else if (!baseline?.sufficient || baseline.medianPortMs === null) {
    lines.push({ key: "timing", label: "耗时", value: `${elapsed}s · 还没有可比的历史`, tone: "neutral" });
  } else {
    const typical = Math.round(((baseline.medianPortMs + (baseline.medianQaMs ?? 0)) / 1000) * 10) / 10;
    const ratio = typical > 0 ? Math.round((elapsed / typical) * 10) / 10 : null;
    lines.push({
      key: "timing",
      label: "耗时",
      value: ratio === null ? `${elapsed}s · 平时 ${typical}s` : `${elapsed}s · 平时 ${typical}s（${ratio} 倍）`,
      tone: ratio !== null && ratio >= 1.5 ? "warning" : "mint",
    });
  }

  return lines;
}
