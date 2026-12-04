/**
 * 交付完成后「下一步做什么」的交接说明（SPEC-10 §25.122）。
 *
 * 面板到终态时会把按钮铺满：打开成片、打开草稿、复制检查报告、诊断包、重试、
 * 时间线。单看每个按钮都清楚，合起来没人知道**先做哪件**。而真实的下游动作往往
 * 发生在面板之外——把成片交给剪辑、把草稿导入剪映、把失败件丢回队列。
 *
 * 所以这里不新增操作，只做「收束」：把当前状态翻译成两三句可执行的话，并允许一次
 * 复制带走（贴进群里、贴进交接文档）。判断顺序固定：先说产物在哪，再说检查结论，
 * 最后说下一步；没有问题的地方**不占行**。
 */
import type { DeliveryJobViewDto, DeliveryStatusDto } from "../../../shared/schemas/delivery-ipc";

export interface HandoffInput {
  planId: string;
  planVersion: number;
  /** 聚合状态：`aggregateDelivery` 的 `overall`，含 `partial` / `not_started`，所以是宽类型。 */
  overall: string | null;
  mp4: DeliveryStatusDto | null;
  jianying: DeliveryStatusDto | null;
  jobs: DeliveryJobViewDto[];
}

export interface HandoffSection {
  title: string;
  lines: string[];
}

function factPath(job: DeliveryJobViewDto, key: "outputPath" | "draftPath"): string | null {
  if (job.status !== "succeeded") return null;
  const facts = job.facts;
  if (!facts || typeof facts !== "object") return null;
  const value = (facts as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function latestJob(jobs: DeliveryJobViewDto[], target: "mp4" | "jianying"): DeliveryJobViewDto | null {
  const matching = jobs.filter((job) => job.target === target);
  if (matching.length === 0) return null;
  return [...matching].sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1))[0]!;
}

function failedChecks(job: DeliveryJobViewDto | null): string[] {
  if (!job) return [];
  return job.checks.filter((check) => check.status === "fail").map((check) => check.id);
}

/**
 * 交接说明的分节结果。没有内容的节不返回——空标题比没有标题更像故障。
 */
export function handoffSections(input: HandoffInput): HandoffSection[] {
  const sections: HandoffSection[] = [];
  const mp4Job = latestJob(input.jobs, "mp4");
  const jianyingJob = latestJob(input.jobs, "jianying");

  const artifacts: string[] = [];
  const mp4Path = mp4Job ? factPath(mp4Job, "outputPath") : null;
  const draftPath = jianyingJob ? factPath(jianyingJob, "draftPath") : null;
  if (mp4Path) artifacts.push(`成片：${mp4Path}`);
  if (draftPath) artifacts.push(`剪映草稿：${draftPath}`);
  if (artifacts.length > 0) {
    artifacts.push(`计划：${input.planId} · v${input.planVersion}`);
    sections.push({ title: "产物", lines: artifacts });
  }

  const checks: string[] = [];
  for (const [label, job] of [
    ["MP4", mp4Job],
    ["剪映", jianyingJob],
  ] as const) {
    if (!job || job.status !== "succeeded") continue;
    const failed = failedChecks(job);
    const passed = job.checks.filter((check) => check.status === "pass").length;
    const warned = job.checks.filter((check) => check.status === "warn").length;
    checks.push(
      failed.length === 0
        ? `${label}：${passed} 项通过${warned > 0 ? `、${warned} 项提醒` : ""}`
        : `${label}：${failed.length} 项未通过（${failed.slice(0, 3).join("、")}${failed.length > 3 ? "…" : ""}）`,
    );
  }
  if (checks.length > 0) sections.push({ title: "检查", lines: checks });

  const next: string[] = [];
  if (input.overall === "succeeded") {
    next.push("两个目标都已交付：成片可直接进入剪辑，草稿可在剪映里打开继续调。");
    next.push("若还要改内容，先回计划里改片段并锁存新版本，再重新交付——不要在旧版本上反复重试。");
  } else if (input.overall === "partial") {
    const failedTarget = input.mp4 === "failed" ? "MP4" : input.jianying === "failed" ? "剪映" : null;
    next.push(`一侧已成功${failedTarget ? `、${failedTarget} 失败` : ""}：先看失败侧的错误码，能重试就重试，不能就先处理环境。`);
    next.push("两侧同时失败且错误码相同，通常指向环境而不是片段，先看诊断包里的环境归因。");
  } else if (input.overall === "failed") {
    next.push("两个目标都失败：先导出诊断包看环境归因，再决定是修环境还是改片段。");
  } else if (input.overall === "cancelled") {
    next.push("已取消：重新开始会从队列重新排队，产物不会复用被取消那一次的结果。");
  } else if (input.overall === "running" || input.overall === "queued") {
    next.push("还在跑：等两个目标都到终态再看结论，中途刷新不会打断执行。");
  }
  if (next.length > 0) sections.push({ title: "下一步", lines: next });

  return sections;
}

/** 可复制的纯文本。用 `-` 而不是 markdown 表格：粘到聊天窗口里表格会散。 */
export function buildHandoffText(input: HandoffInput): string {
  const sections = handoffSections(input);
  if (sections.length === 0) return "";
  const lines = ["【交付交接】"];
  for (const section of sections) {
    lines.push(`${section.title}：`);
    for (const line of section.lines) lines.push(`- ${line}`);
  }
  return lines.join("\n");
}
