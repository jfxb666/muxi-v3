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
  mp4_output_missing: {
    label: "成片文件不在了",
    hint: "任务显示已完成，但成片文件不在磁盘上（被清理、被移走、或换了机器）。重新生成一次，或把文件放回原路径。",
  },
  plan_draft_orphan: {
    label: "草稿目录属于旧版本",
    hint: "这一版已经被新版本取代，但它生成的草稿目录还在，剪映里会多出一份过期的草稿。确认不再需要后自行删除目录；自检不替你做破坏性动作。",
  },
  mp4_orphan: {
    label: "旧版本的成片",
    hint: "这一版已被新版本取代，但它渲染出的成片还在磁盘上——界面已经找不到入口，只剩文件本身。确认不再需要后自行删除；自检不替你做破坏性动作。",
  },
  draft_failed_orphan: {
    label: "失败时留下的草稿目录",
    hint: "那一版没通过检查，但草稿目录还留在剪映草稿库里：占空间，剪映里也会多一份打不开的草稿。确认不再需要后自行删除目录；自检不替你做破坏性动作。",
  },
  plan_superseded_broken: {
    label: "取代关系只剩一半",
    hint: "已被取代的状态与版本链对不上：要么有后继却没标成取代（会被当成可用版本交付旧内容），要么标了却找不到后继。别手动改状态，从方案重新生成一版即可重建链条。",
  },
  plan_source_missing: {
    label: "素材已不在磁盘上",
    hint: "这份计划校验时素材还在。文件被挪走、删掉或换了机器之后，计划本身不会自动重验，交付会在渲染那一刻才失败。把素材放回原处，或从方案重新生成计划。",
  },
};

export function auditKindCopy(kind: string): AuditKindCopy {
  return KIND_COPY[kind] ?? { label: kind, hint: "未登记的不一致类型，请连同诊断包一起反馈。" };
}

/** 严重程度：说「已完成」却没有东西最误导，排前面。 */
const ORDER: Record<string, number> = {
  succeeded_without_artifact: 0,
  plan_superseded_broken: 1,
  plan_source_missing: 2,
  mp4_output_missing: 2,
  draft_failed_orphan: 4,
  plan_draft_orphan: 4,
  cancelled_with_artifact: 2,
  dangling_reference: 3,
};

export function sortAuditIssues(issues: DeliveryInconsistencyDto[]): DeliveryInconsistencyDto[] {
  return [...issues].sort((left, right) => {
    const byKind = (ORDER[left.kind] ?? 9) - (ORDER[right.kind] ?? 9);
    if (byKind !== 0) return byKind;
    // 计划级问题的 jobId 是空串，按计划 id 排；否则同级别内部会退化成「全部相等」。
    return (left.jobId || left.editPlanId).localeCompare(right.jobId || right.editPlanId);
  });
}

import { formatBytes } from "../../../shared/bytes";
import { cleanableIssues } from "../../../shared/cleanup-list";

export function auditSummary(audit: DeliveryAuditDto): string {
  const plans = audit.plansChecked ?? 0;
  const drafts = audit.draftsChecked ?? 0;
  const renders = audit.rendersChecked ?? 0;
  // 自检的范围要说全：只报「几条任务」会让人以为草稿与成片也一起查过了（§26.108）。
  const scope = [
    `${audit.checked} 条交付任务`,
    plans > 0 ? `${plans} 份可交付计划` : null,
    drafts > 0 ? `${drafts} 份草稿导出` : null,
    renders > 0 ? `${renders} 个成片` : null,
  ]
    .filter((part): part is string => part !== null)
    .join("、");
  if (audit.checked === 0 && plans === 0) return "还没有交付任务可供自检";
  if (audit.issues.length === 0) return `检查 ${scope}，没有发现不一致`;
  const size = residueNote(audit);
  return `检查 ${scope}，发现 ${audit.issues.length} 项不一致${size}`;
}

/**
 * 残留体量：失败草稿、旧版本草稿、旧版本成片三类都算（§26.109）。
 *
 * 只报其中一类，会让「值不值得清」这个判断建立在半个数字上——旧版本成片往往比
 * 失败草稿大一个量级，恰好被漏掉的那类最可能是决定性的。
 */
function residueNote(audit: DeliveryAuditDto): string {
  const parts: Array<[string, number, boolean]> = [
    ["失败草稿", audit.failedDraftBytes ?? 0, audit.failedDraftTruncated === true],
    ["旧版本草稿", audit.orphanDraftBytes ?? 0, false],
    ["旧版本成片", audit.orphanMp4Bytes ?? 0, false],
  ];
  const present = parts.filter(([, bytes]) => bytes > 0);
  if (present.length === 0) return "";
  const total = present.reduce((sum, [, bytes]) => sum + bytes, 0);
  const detail = present
    .map(([label, bytes, truncated]) => `${label} ${formatBytes(bytes)}${truncated ? " 以上" : ""}`)
    .join(" · ");
  // 只有一类时不必再列一遍明细：「（残留 2.0 KB：失败草稿 2.0 KB）」是自我重复。
  return present.length === 1
    ? `（残留 ${formatBytes(total)}${present[0]![2] ? " 以上" : ""}）`
    : `（残留合计 ${formatBytes(total)}：${detail}）`;
}

/**
 * 残留体量的逐类明细（§26.111）。
 *
 * 摘要行只够判断「值不值得清」，不够判断「怎么清」：草稿类能一键删，成片文件不在清理
 * 清单里。这两件事必须写在报告里，否则用户按「清一下」的预期操作，成片会一直留着。
 */
function residueLines(audit: DeliveryAuditDto): string[] {
  const parts: Array<[string, number, boolean]> = [
    ["失败草稿", audit.failedDraftBytes ?? 0, audit.failedDraftTruncated === true],
    ["旧版本草稿", audit.orphanDraftBytes ?? 0, false],
    ["旧版本成片", audit.orphanMp4Bytes ?? 0, false],
  ];
  const present = parts.filter(([, bytes]) => bytes > 0);
  if (present.length === 0) return [];
  const detail = present
    .map(([label, bytes, truncated]) => `${label} ${formatBytes(bytes)}${truncated ? " 以上" : ""}`)
    .join(" · ");
  const lines = [`残留：${detail}`];
  const hasDraft = present.some(([label]) => label.endsWith("草稿"));
  const hasMp4 = present.some(([label]) => label.endsWith("成片"));
  const actions: string[] = [];
  if (hasDraft) actions.push("草稿类可用「清理清单」删");
  if (hasMp4) actions.push("成片文件不在清理清单里，需要自己删");
  lines.push(`处置：${actions.join("；")}。`);
  return lines;
}

export function auditIssueLine(issue: DeliveryInconsistencyDto): string {
  const copy = auditKindCopy(issue.kind);
  // 计划级问题没有任务也没有目标：硬套「剪映/MP4」会把它说成另一个任务的问题。
  if (!issue.jobId) return `${copy.label}·计划 ${issue.editPlanId.slice(0, 12)}：${issue.detail}`;
  const target = issue.target === "mp4" ? "MP4" : "剪映";
  return `${copy.label}·${target}·${issue.jobId.slice(0, 12)}：${issue.detail}`;
}

/**
 * 自检结果的可复制文本（SPEC-10 §26.51）。
 *
 * 界面上的清单适合看，不适合转述：验收时要贴给别人的是「现在有什么不对」，
 * 而不是「你去看那个面板」。所以给一段固定格式的纯文本——和检查报告（§25.x）同一思路。
 *
 * 空清单也给一行结论，不输出空段落：空白看起来像没跑过。
 */
export function buildAuditReport(audit: DeliveryAuditDto, now: Date = new Date()): string {
  const lines: string[] = [`[CEP 自检报告] ${now.toISOString()}`];
  const issues = sortAuditIssues(audit.issues);
  lines.push(`范围：${auditSummary(audit)}`);
  // 残留与「有没有不一致」是两件事：零问题也可能躺着几百 MB 旧成片（§26.111）。
  lines.push(...residueLines(audit));
  // 「能不能一键清」决定用户下一步去哪：能清的去点清理清单，不能清的逐条看（§26.113）。
  const cleanable = cleanableIssues(audit);
  if (cleanable.length > 0) {
    const drafts = cleanable.filter((issue) => issue.kind.endsWith("_orphan") && issue.kind !== "mp4_orphan").length;
    const mp4 = cleanable.length - drafts;
    const parts = [drafts > 0 ? `草稿目录 ${drafts} 项` : null, mp4 > 0 ? `旧成片 ${mp4} 项` : null]
      .filter((part): part is string => part !== null)
      .join("、");
    lines.push(`可清理：${cleanable.length} 项（${parts}）——「清理清单」会把它们的路径列全。`);
    if (cleanable.length < issues.length) lines.push(`其余 ${issues.length - cleanable.length} 项需要逐条处理。`);
  } else if (issues.length > 0) {
    lines.push("可清理：没有——以下各项都需要逐条处理。");
  }
  if (issues.length === 0) return lines.join("\n");
  // 按类型分组：同类问题连着读，比按严重程度交叉排更容易核对。
  const groups = new Map<string, DeliveryInconsistencyDto[]>();
  for (const issue of issues) {
    const list = groups.get(issue.kind) ?? [];
    list.push(issue);
    groups.set(issue.kind, list);
  }
  for (const [kind, list] of groups) {
    lines.push("", `${auditKindCopy(kind).label}（${list.length} 条）`);
    lines.push(`  处置：${auditKindCopy(kind).hint}`);
    list.forEach((issue, index) => lines.push(`  ${index + 1}) ${auditIssueLine(issue)}`));
  }
  return lines.join("\n");
}
