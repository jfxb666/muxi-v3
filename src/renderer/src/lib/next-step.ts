// 真实数据驱动的项目生产阶段与下一步建议。
// 数据来源：window.muxi.projects.overviews() 返回的项目统计（register-ipc.ts → project-service）。
// 阶段状态只由已有真实字段推导，不使用伪造进度或百分比。

export type StageKey = "assets" | "analysis" | "review" | "render" | "export";
export type StageState = "done" | "active" | "pending";

export interface StageRow {
  key: StageKey;
  label: string;
  state: StageState;
}

export interface StageOverview {
  asset_count: number;
  analyzed_count: number;
  pending_candidates: number;
  approved_candidates: number;
  completed_renders: number;
  export_count: number;
}

// 轻量生产阶段条：素材 → 识别 → 审核 → 渲染 → 导出。
// 「done」= 该阶段已有真实产出；「active」= 前序完成、本阶段待推进；「pending」= 尚未到达。
// 说明：overview 没有按项目汇总的 QA/人工批准字段，因此渲染/QA/批准合并为一个「渲染」阶段。
export function productionStages(overview: StageOverview): StageRow[] {
  const done: Record<StageKey, boolean> = {
    assets: overview.asset_count > 0,
    analysis: overview.analyzed_count > 0,
    review: overview.approved_candidates > 0,
    render: overview.completed_renders > 0,
    export: overview.export_count > 0,
  };
  const rows: Array<{ key: StageKey; label: string }> = [
    { key: "assets", label: "素材" },
    { key: "analysis", label: "识别" },
    { key: "review", label: "审核" },
    { key: "render", label: "渲染" },
    { key: "export", label: "导出" },
  ];
  let reachedPending = false;
  return rows.map((row) => {
    if (done[row.key]) return { ...row, state: "done" as const };
    if (!reachedPending) {
      reachedPending = true;
      return { ...row, state: "active" as const };
    }
    return { ...row, state: "pending" as const };
  });
}

export interface AssistantOverview extends StageOverview {
  assets_ready: number;
  last_export_at: string | null;
}

// 从 AppShell 原样迁移的助手建议文案：根据真实项目统计生成，判定顺序保持逐字一致。
export function assistantMessage(route: string, overview: AssistantOverview | null): string {
  if (!overview) return "先选择一个项目，我会根据本机数据库告诉你下一步。";
  if (overview.asset_count === 0) return "素材库还是空的。到素材管理扫描项目目录，我会把视频逐个登记好。";
  if (overview.analyzed_count === 0) return "素材已就位，下一步去 AI 识别。先跑场景切分和本地 ASR，再决定是否调用云端模型。";
  if (overview.pending_candidates > 0) return `有 ${overview.pending_candidates} 个候选待审核，建议逐条核对时间码和证据。`;
  if (overview.approved_candidates === 0) return "还没有通过的候选。完成审核后才能进入组合编排。";
  if (overview.completed_renders === 0) return "审核已通过。到组合编排保存并校验方案，然后渲染成片。";
  if (overview.export_count === 0) return "渲染完成，还差 QA 与人工批准。确认后到导出成片完成交付。";
  if (route.includes("/export")) return `已完成 ${overview.export_count} 次导出，最近一次在 ${overview.last_export_at?.slice(0, 16) || "本机记录中"}。`;
  return "这条生产链已经跑通。可以继续生产下一批，或回到总览检查任务状态。";
}

export type NextStepRoute = "assets" | "analysis" | "candidates" | "composition" | "export" | "tasks";

export interface NextStepAction {
  label: string;
  route: NextStepRoute;
}

// 与 assistantMessage 同一条判定链映射出的跳转动作。
// 目录不可用、未记录授权、扫描失败等异常优先级更高，由调用方（项目总览）优先处理。
export function nextStepAction(overview: AssistantOverview | null): NextStepAction | null {
  if (!overview) return null;
  if (overview.asset_count === 0) return { label: "去扫描素材", route: "assets" };
  if (overview.analyzed_count === 0) return { label: "去 AI 识别", route: "analysis" };
  if (overview.pending_candidates > 0) return { label: "去审核候选", route: "candidates" };
  if (overview.approved_candidates === 0) return { label: "去审核候选", route: "candidates" };
  if (overview.completed_renders === 0) return { label: "去组合编排", route: "composition" };
  if (overview.export_count === 0) return { label: "去导出成片", route: "export" };
  return { label: "查看任务中心", route: "tasks" };
}
