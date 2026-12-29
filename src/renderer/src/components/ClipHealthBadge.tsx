import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import { useId } from "react";
import type {
  BatchHealthSummaryDto,
  ClipHealthGateCode,
  ClipHealthReportDto,
} from "../../../shared/duanju-ipc";

const gateLabels: Record<ClipHealthGateCode, string> = {
  splice_continuity: "换源连续性",
  seam_repeat: "接缝重复",
  tail_silence_black: "片尾静音与黑帧",
  loudness_jump: "响度突变",
  duration_bounds: "时长范围",
  audio_cut_clean: "人声切点",
  source_integrity: "素材完整性",
};

function GateReport({ summary }: { summary: BatchHealthSummaryDto }) {
  const rows = Object.entries(summary.gatePassRates ?? {})
    .map(([gate, counts]) => ({
      gate, ...counts, total: counts.passed + counts.repaired + counts.blocked,
    }))
    .filter((row) => row.total > 0)
    .sort((a, b) => b.blocked - a.blocked || b.repaired - a.repaired);
  if (!rows.length) return null;
  return (
    <details className="quality-report">
      <summary>分项通过率 · {rows.length} 项检查</summary>
      <div className="overflow-x-auto ios-scroll">
        <table>
          <caption className="sr-only">各项检查按实际检测次数统计，未复检不计入分母</caption>
          <thead>
            <tr><th>检查项</th><th>通过 / 已检查</th><th>待确认</th><th>拦截</th><th>通过率</th></tr>
          </thead>
          <tbody>
            {rows.map(({ gate, passed, repaired, blocked, total }) => (
              <tr key={gate}>
                <th scope="row">{gateLabels[gate as ClipHealthGateCode] ?? gate}</th>
                <td>{passed} / {total}</td>
                <td className={repaired ? "tone-warn" : undefined}>{repaired}</td>
                <td className={blocked ? "tone-danger" : undefined}>{blocked}</td>
                <td>{Math.round((passed / total) * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function BatchHealthBanner({
  summary,
  uncheckedCount: uncheckedCountFallback,
  onFilterBlocked,
  onFilterRepaired,
  onRepairAll,
  repairingAll,
  mutationBusy = false,
  disabledReason,
  repairableCount,
}: {
  summary?: BatchHealthSummaryDto;
  uncheckedCount?: number;
  onFilterBlocked?: () => void;
  onFilterRepaired?: () => void;
  onRepairAll?: () => void;
  repairingAll?: boolean;
  mutationBusy?: boolean;
  disabledReason?: string;
  repairableCount?: number;
}) {
  const reasonId = useId();
  const uncheckedCount = summary?.uncheckedCount ?? uncheckedCountFallback ?? 0;
  const readyCount = summary?.readyCount ?? 0;
  const repairedWarnCount = summary?.repairedWarnCount ?? 0;
  const blockedCount = summary?.blockedCount ?? 0;
  const hasBlocked = blockedCount > 0;
  const hasRepaired = repairedWarnCount > 0;
  const hasUnchecked = uncheckedCount > 0;
  const pendingCount = blockedCount + repairedWarnCount + uncheckedCount;
  const reason = disabledReason ?? (repairingAll ? "正在批量修复和复检，请等待完成。"
    : mutationBusy ? "正在更新方案，请等待完成。"
    : repairableCount === 0 ? "待复检成片均已锁定，请先解锁。" : undefined);
  const checkedCount = Math.max(0, (summary?.total ?? uncheckedCount) - uncheckedCount);

  return (
    <div
      data-testid="batch-health-banner"
      className="rounded-2xl px-4 py-3 text-[12px] flex flex-wrap items-center justify-between gap-3"
      style={
        hasBlocked
          ? {
              background: "var(--ios-red-tint)",
              border: "1px solid var(--ios-red-border)",
              color: "var(--ios-red-text)",
            }
          : hasRepaired
          ? {
              background: "var(--ios-orange-tint)",
              border: "1px solid var(--ios-orange-border)",
              color: "var(--ios-orange-text)",
            }
          : hasUnchecked
          ? {
              background: "var(--ios-inset)",
              border: "1px solid var(--ios-separator)",
              color: "var(--ios-label-2)",
            }
          : {
              background: "var(--ios-green-tint)",
              border: "1px solid var(--ios-green-border)",
              color: "var(--ios-green-text)",
            }
      }
    >
      <div className="flex items-center gap-2.5 flex-wrap">
        {hasBlocked || hasUnchecked ? (
          <ShieldAlert size={16} className="shrink-0" />
        ) : (
          <ShieldCheck size={16} className="shrink-0" />
        )}
        <span className="font-bold">成片体检官：</span>
        <span className="font-semibold">体检通过 {readyCount} 条</span>
        <span>·</span>
        <span className="font-semibold">自动修复待确认 {repairedWarnCount} 条</span>
        <span>·</span>
        <span className="font-semibold">拦截 {blockedCount} 条</span>
        {hasUnchecked && (
          <>
            <span>·</span>
            <span data-testid="batch-health-unchecked" className="font-bold">
              未按新规则复检 {uncheckedCount} 条
            </span>
          </>
        )}
        {summary && checkedCount > 0 && (
          <span className="opacity-80">（已复检均分 {summary.avgHealthScore}/100）</span>
        )}
        <span>是否可直接发还需核对硬规则。</span>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {pendingCount > 0 && onRepairAll && (
          <button
            type="button"
            disabled={Boolean(reason)}
            title={reason}
            aria-describedby={reason ? reasonId : undefined}
            onClick={onRepairAll}
            data-testid="batch-repair-all-btn"
            className="ios-press px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50"
            style={
              hasBlocked
                ? { background: "var(--ios-red)", color: "#FFFFFF" }
                : { background: "var(--ios-blue)", color: "#FFFFFF" }
            }
          >
            {repairingAll ? <Loader2 size={11} className="animate-spin" /> : <Wrench size={11} />}
            <span>
              {repairingAll
                ? "批量处理中…"
                : repairableCount != null && repairableCount < pendingCount
                ? `修复/复检未锁定项 (${repairableCount})`
                : hasBlocked
                ? `一键修复/复检全部 (${pendingCount})`
                : hasUnchecked
                ? `一键复检全部 (${pendingCount})`
                : `一键复检确认全部 (${pendingCount})`}
            </span>
          </button>
        )}
        {pendingCount > 0 && onRepairAll && reason && <span id={reasonId}>{reason}</span>}
        {hasBlocked && onFilterBlocked && (
          <button
            type="button"
            onClick={onFilterBlocked}
            className="ios-press px-2.5 py-1 rounded-full text-[11px] font-bold"
            style={{ background: "var(--ios-red)", color: "#FFFFFF" }}
          >
            只看被拦截 ({blockedCount})
          </button>
        )}
        {hasRepaired && onFilterRepaired && (
          <button
            type="button"
            onClick={onFilterRepaired}
            className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold"
            style={{ background: "var(--ios-card)", color: "var(--ios-orange-text)" }}
          >
            查看已自动修复 ({repairedWarnCount})
          </button>
        )}
      </div>
      {summary && checkedCount > 0 && <GateReport summary={summary} />}
    </div>
  );
}

export function ClipHealthBadge({
  health,
  repairing,
  onRepair,
  mutationBusy = false,
  disabledReason,
  disabledReasonId,
  needsReview,
}: {
  health?: ClipHealthReportDto;
  repairing?: boolean;
  onRepair?: () => void;
  mutationBusy?: boolean;
  disabledReason?: string;
  disabledReasonId?: string;
  needsReview?: boolean;
}) {
  const reasonId = useId();
  const reason = disabledReason ?? (repairing ? "正在修复和复检，请等待完成。"
    : mutationBusy ? "正在更新方案，请等待完成。" : undefined);
  const showRepair = onRepair && (needsReview || health?.status !== "pass");
  const style =
    !health
      ? { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
      : health.status === "blocked"
      ? { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
      : health.status === "repaired_warn"
      ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
      : { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" };

  const label =
    !health
      ? "未按新规则复检"
      : health.status === "blocked"
      ? `已拦截 · ${health.score}分`
      : health.status === "repaired_warn"
      ? `自动修复待确认 · ${health.score}分`
      : `体检通过 · ${health.score}分`;

  const tooltip = health
    ? [
        ...health.blockedReasons.map((r) => `❌ ${r}`),
        ...health.warnings.map((w) => `⚠ ${w}`),
        ...health.checks
          .filter((c) => c.status === "pass")
          .map((c) => `✓ ${c.label}: ${c.metric || c.message}`),
      ].join("\n")
    : "旧会话尚未按当前体检规则复检；未复检不代表通过，也不会显示虚构的 100 分。";

  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap">
      <span
        data-testid="clip-health-badge"
        data-health-status={health?.status ?? "unchecked"}
        className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
        style={style}
        title={tooltip}
      >
        {!health ? (
          <AlertTriangle size={11} />
        ) : health.status === "blocked" ? (
          <ShieldAlert size={11} />
        ) : health.status === "repaired_warn" ? (
          <AlertTriangle size={11} />
        ) : (
          <CheckCircle2 size={11} />
        )}
        <span>{label}</span>
      </span>
      {showRepair && (
        <button
          type="button"
          disabled={Boolean(reason)}
          aria-describedby={reason ? disabledReasonId ?? reasonId : undefined}
          onClick={(e) => {
            e.stopPropagation();
            onRepair();
          }}
          className="ios-press text-[10.5px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1 disabled:opacity-50"
          style={
            health?.status === "blocked"
              ? { background: "var(--ios-red)", color: "#FFFFFF" }
              : { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
          }
          title={reason ?? (
            !health
              ? "按当前成片体检规则重新检测这条旧会话内容"
              : health.status === "blocked"
              ? "调用成片体检官重新检测并尝试一键自动修复"
              : "重新执行成片体检官完整复检并尝试优化提醒项"
          )}
        >
          {repairing ? <Loader2 size={10} className="animate-spin" /> : <Wrench size={10} />}
          <span>
            {repairing
              ? health?.status === "blocked"
                ? "修复中…"
                : "复检中…"
              : !health
              ? "一键复检"
              : health.status === "blocked"
              ? "一键修复"
              : "复检确认"}
          </span>
        </button>
      )}
      {showRepair && reason && !disabledReasonId && <span id={reasonId} className="text-[11px]">{reason}</span>}
    </span>
  );
}

export function ClipHealthChecklist({ health }: { health?: ClipHealthReportDto }) {
  if (!health || health.checks.length === 0) return null;
  if (health.status === "pass") return null;

  return (
    <div
      className="rounded-xl px-3 py-2 text-[11px] space-y-1"
      style={
        health.status === "blocked"
          ? {
              background: "var(--ios-red-tint)",
              border: "1px solid var(--ios-red-border)",
              color: "var(--ios-red-text)",
            }
          : {
              background: "var(--ios-orange-tint)",
              border: "1px solid var(--ios-orange-border)",
              color: "var(--ios-orange-text)",
            }
      }
    >
      {health.checks
        .filter((c) => c.status !== "pass")
        .map((c, idx) => (
          <div key={`${c.gate}-${idx}`} className="flex items-start gap-1.5 leading-snug">
            <span className="font-bold shrink-0">
              {c.status === "blocked" ? "[拦截]" : "[已修/提醒]"} {c.label}：
            </span>
            <span className="break-words">
              {c.message}
              {c.metric ? ` (${c.metric})` : ""}
            </span>
          </div>
        ))}
    </div>
  );
}

export function ExportBlockedAlert({
  blockedItems,
  onBackToFix,
}: {
  blockedItems: Array<{ no: number; title: string; health?: ClipHealthReportDto }>;
  onBackToFix: () => void;
}) {
  if (blockedItems.length === 0) return null;
  return (
    <div
      data-testid="export-blocked-alert"
      className="rounded-2xl p-4 space-y-2 text-[12px]"
      style={{
        background: "var(--ios-red-tint)",
        border: "1px solid var(--ios-red-border)",
        color: "var(--ios-red-text)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-bold flex items-center gap-1.5">
          <ShieldAlert size={16} />
          <span>成片体检官已拦截导出：当前包含 {blockedItems.length} 条存在严重缺陷的成片</span>
        </div>
        <button
          type="button"
          onClick={onBackToFix}
          className="ios-press px-3 py-1 rounded-full text-[11.5px] font-bold"
          style={{ background: "var(--ios-red)", color: "#FFFFFF" }}
        >
          返回第 2 步修复拦截条
        </button>
      </div>
      <div className="space-y-0.5 text-[11.5px] opacity-95">
        {blockedItems.slice(0, 5).map((item) => (
          <div key={item.no}>
            • #{String(item.no).padStart(2, "0")} {item.title}：{item.health?.blockedReasons.join("；")}
          </div>
        ))}
      </div>
    </div>
  );
}
