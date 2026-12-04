import type { DeliveryAuditDto, DeliveryInconsistencyDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 自检结果的展示层模型。
 *
 * 三类不一致的「用户说法」与「见到后该做什么」分开：卡片上只放前者，
 * 后者只在展开时出现——一条自检结果不该把整块面板撑满。
 */

export interface AuditKindCopy {
  label: string;
  hint: string;
}

const KIND_COPY: Record<string, AuditKindCopy> = {
  cancelled_with_artifact: {
    label: "已取消却有产物",
    hint: "任务被取消，但它的产物行还挂着。打开产物不会有害，但别把这份产物当成有效交付。",
  },
  succeeded_without_artifact: {
    label: "已完成却没有产物",
    hint: "任务说完成了，但成片与草稿都找不到。重新生成一次，或导出诊断包反馈。",
  },
  dangling_reference: {
    label: "产物行已丢失",
    hint: "任务指向的记录不存在，通常来自手工改库或外键被关掉的历史数据。",
  },
};

export function auditKindCopy(kind: string): AuditKindCopy {
  return KIND_COPY[kind] ?? { label: kind, hint: "未登记的不一致类型，请连同诊断包一起反馈。" };
}

/** 严重程度：说「已完成」却没有东西最误导，排前面。 */
const ORDER: Record<string, number> = {
  succeeded_without_artifact: 0,
  cancelled_with_artifact: 1,
  dangling_reference: 2,
};

export function sortAuditIssues(issues: DeliveryInconsistencyDto[]): DeliveryInconsistencyDto[] {
  return [...issues].sort((left, right) => {
    const byKind = (ORDER[left.kind] ?? 9) - (ORDER[right.kind] ?? 9);
    if (byKind !== 0) return byKind;
    return left.jobId.localeCompare(right.jobId);
  });
}

export function auditSummary(audit: DeliveryAuditDto): string {
  if (audit.checked === 0) return "还没有交付任务可供自检";
  if (audit.issues.length === 0) return `检查 ${audit.checked} 条交付任务，没有发现不一致`;
  return `检查 ${audit.checked} 条交付任务，发现 ${audit.issues.length} 项不一致`;
}

export function auditIssueLine(issue: DeliveryInconsistencyDto): string {
  const copy = auditKindCopy(issue.kind);
  const target = issue.target === "mp4" ? "MP4" : "剪映";
  return `${copy.label}·${target}·${issue.jobId.slice(0, 12)}：${issue.detail}`;
}
