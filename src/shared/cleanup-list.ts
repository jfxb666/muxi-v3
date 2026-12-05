import type { DeliveryAuditDto, DeliveryInconsistencyDto } from "./schemas/delivery-ipc";
import { formatBytes } from "./bytes";

/** 哪些条目「自己就能清」：指向磁盘上一个草稿目录，而不是任务的状态矛盾。 */
const CLEANABLE_KINDS = new Set(["draft_failed_orphan", "plan_draft_orphan", "mp4_orphan"]);

const KIND_HEADING: Record<string, string> = {
  draft_failed_orphan: "失败时留下的草稿目录（没通过检查，剪映里打不开）",
  plan_draft_orphan: "被取代版本留下的草稿目录（内容已过期）",
  mp4_orphan: "被取代版本渲染出的成片（谁都点不到）",
};

/**
 * 哪些不一致「有路径可指、自己就能清」。
 *
 * 清理清单与自检报告都要按同一口径数，否则报告说「3 项可清」而清单列 2 条（§26.113）。
 */
export function cleanableIssues(audit: DeliveryAuditDto): DeliveryInconsistencyDto[] {
  return audit.issues.filter((issue) => CLEANABLE_KINDS.has(issue.kind) && issue.path);
}

function sizeText(issue: DeliveryInconsistencyDto): string {
  if (typeof issue.bytes !== "number") return "大小未知";
  const suffix = typeof issue.files === "number" ? `，${issue.files} 个文件` : "";
  return `${formatBytes(issue.bytes)}${suffix}`;
}

/**
 * 清理清单（§26.73）。
 *
 * 只列**有路径可指**的残留，按类型分组、组内按路径排序；MUXI 不执行删除，
 * 这份清单是给人拿去用的（粘进脚本、或照着在文件管理器里删）。
 * 没有可清的条目时返回 null——不打印一份「没什么可清」的空清单。
 */
export function buildCleanupList(audit: DeliveryAuditDto, now: Date = new Date()): string | null {
  const cleanable = cleanableIssues(audit);
  if (cleanable.length === 0) return null;

  let bytes = 0;
  let unknown = 0;
  for (const issue of cleanable) {
    if (typeof issue.bytes === "number") bytes += issue.bytes;
    else unknown += 1;
  }

  const lines: string[] = [
    "[CEP 可清理的草稿目录]",
    `生成时间: ${now.toISOString()}`,
    `共 ${cleanable.length} 个目录，合计 ${formatBytes(bytes)}${unknown > 0 ? `（另有 ${unknown} 个大小未知）` : ""}`,
    "只列出目录路径；MUXI 不会替你删除，删之前请确认剪映里不再需要它们。",
    "删完之后回到面板点「重新自检」——自检不会自己重跑，旧结论会一直摆在那里。",
  ];

  for (const kind of Object.keys(KIND_HEADING)) {
    const group = cleanable
      .filter((issue) => issue.kind === kind)
      .sort((left, right) => (left.path ?? "").localeCompare(right.path ?? ""));
    if (group.length === 0) continue;
    lines.push("", `## ${KIND_HEADING[kind]}`);
    for (const issue of group) {
      lines.push(`${issue.path}（${sizeText(issue)}）`);
    }
  }

  return lines.join("\n");
}
