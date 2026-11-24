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

// ---- A-07：全局统一的阶段推导（唯一来源） ----
// productionStages（五段阶段条）与 buildGuideSteps（七步引导）共享同一组 done 布尔，
// 阶段 key 与页面 key 一一对应，保证项目总览、顶部导航和引导卡的说法永远一致。

// 阶段 key → 业务页面 key（ProjectsPage / AppShell 阶段导航拼接 /project/<id>/<key>）。
export const STAGE_PAGE_ROUTES: Record<StageKey, string> = {
  assets: "assets",
  analysis: "analysis",
  review: "candidates",
  render: "composition",
  export: "export",
};

export type GuideStepState = "done" | "active" | "pending" | "optional";

export interface GuideStep {
  key: string;
  title: string;
  description: string;
  state: GuideStepState;
  route?: string;
  routeLabel?: string;
  optional?: boolean;
}

// 七步首次制作引导：云端分析为可选步骤（未完成不阻塞，手工片段路径可绕过）；
// 当前活跃步骤 = 第一个未完成的必需步骤。
export function buildGuideSteps(overview: StageOverview): GuideStep[] {
  const done = {
    assets: overview.asset_count > 0,
    localAnalysis: overview.analyzed_count > 0,
    candidates: overview.pending_candidates + overview.approved_candidates > 0,
    review: overview.approved_candidates > 0,
    render: overview.completed_renders > 0,
    export: overview.export_count > 0,
  };
  const steps: Array<{ key: string; title: string; description: string; optional?: boolean; doneFlag?: boolean; route?: string; routeLabel?: string }> = [
    {
      key: "create",
      title: "创建项目",
      description: "选择工作目录并确认素材授权；创建后会自动扫描。",
      doneFlag: true,
    },
    {
      key: "assets",
      title: "扫描 / 导入素材",
      description: "素材管理页扫描项目目录，或导入单个视频。",
      doneFlag: done.assets,
      route: "assets",
      routeLabel: "去素材管理",
    },
    {
      key: "local-analysis",
      title: "本地识别（场景切分 + 转写）",
      description: "AI 识别页执行本地场景切分与对白转写；未安装 ASR 时该阶段自动跳过。",
      doneFlag: done.localAnalysis,
      route: "analysis",
      routeLabel: "去 AI 识别",
    },
    {
      key: "cloud-analysis",
      title: "云端分析生成候选（可选）",
      description: "需要已配置并测试过的 Provider；也可以改用剪辑片段页的手工片段路径。",
      optional: true,
      doneFlag: done.candidates,
      route: "analysis",
      routeLabel: "去 AI 识别",
    },
    {
      key: "review",
      title: "审核高光候选",
      description: "逐条核对证据后保留候选；保留的候选才能进入组合。",
      doneFlag: done.review,
      route: "candidates",
      routeLabel: "去高光审核",
    },
    {
      key: "render",
      title: "组合编排并渲染",
      description: "片段加入时间线、校验通过后启动渲染；QA 在任务中心查看。",
      doneFlag: done.render,
      route: "composition",
      routeLabel: "去组合编排",
    },
    {
      key: "export",
      title: "批准并导出",
      description: "QA 与人工批准满足后，在导出成片页完成交付并核对 SHA-256 记录。",
      doneFlag: done.export,
      route: "export",
      routeLabel: "去导出成片",
    },
  ];

  let activeAssigned = false;
  return steps.map((step) => {
    if (step.doneFlag) return { ...step, state: "done" as const };
    if (step.optional) {
      // 可选步骤永远标注「可选」，不占用当前步骤位（手工片段路径可完全绕过云端分析）。
      return { ...step, state: "optional" as const };
    }
    if (!activeAssigned) {
      activeAssigned = true;
      return { ...step, state: "active" as const };
    }
    return { ...step, state: "pending" as const };
  });
}


export type StageReadiness = { level: "ready" | "attention" | "blocked"; message: string };

// Readiness is guidance from persisted project aggregates, not a replacement for
// the authoritative page-level validation, QA, or human approval gates.
export function stageReadiness(overview: StageOverview & {
  root_status?: string;
  rights_confirmed_at?: string | null;
}, key: StageKey): StageReadiness {
  if (key === "assets") {
    if (!overview.rights_confirmed_at) return { level: "blocked", message: "扫描前先记录素材授权。" };
    if (overview.root_status && !["available", "empty"].includes(overview.root_status)) return { level: "blocked", message: "项目目录不可用；先修复目录或权限。" };
    return { level: "ready", message: "可登记本地素材；扫描不会上传媒体文件。" };
  }
  if (key === "analysis") {
    return overview.asset_count > 0
      ? { level: "ready", message: "已有素材，可执行本地识别；云端分析仍需单独预览并确认。" }
      : { level: "blocked", message: "尚无已登记素材；先完成素材准备。" };
  }
  if (key === "review") {
    if (overview.pending_candidates > 0) return { level: "ready", message: `有 ${overview.pending_candidates} 个候选待人工核对。` };
    if (overview.approved_candidates > 0) return { level: "ready", message: `已有 ${overview.approved_candidates} 个已批准候选。` };
    return { level: "attention", message: "暂无候选；先运行内容理解，也可从剪辑片段页建立手工片段。" };
  }
  if (key === "render") {
    return overview.approved_candidates > 0
      ? { level: "ready", message: "已有已批准候选；仍需检查时间线并通过组合校验。" }
      : { level: "attention", message: "尚无已批准候选；可先审核候选，或建立有效手工片段。" };
  }
  if (overview.completed_renders === 0) return { level: "blocked", message: "尚无已完成渲染；先完成组合编排和渲染。" };
  return { level: "attention", message: "导出前仍须核对该成片的 QA 结果与人工批准记录。" };
}

export function workflowProgress(overview: StageOverview): { completed: number; total: number; next: StageKey | null } {
  const stages = productionStages(overview);
  return {
    completed: stages.filter((stage) => stage.state === "done").length,
    total: stages.length,
    next: stages.find((stage) => stage.state !== "done")?.key || null,
  };
}
