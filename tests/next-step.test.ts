import { describe, expect, it } from "vitest";
import {
  buildGuideSteps,
  nextStepAction,
  productionStages,
  STAGE_PAGE_ROUTES,
  type AssistantOverview,
} from "../src/renderer/src/lib/next-step";

const empty: AssistantOverview = {
  asset_count: 0,
  analyzed_count: 0,
  pending_candidates: 0,
  approved_candidates: 0,
  completed_renders: 0,
  export_count: 0,
  assets_ready: 0,
  last_export_at: null,
};

const full: AssistantOverview = {
  asset_count: 3,
  analyzed_count: 2,
  pending_candidates: 1,
  approved_candidates: 2,
  completed_renders: 1,
  export_count: 1,
  assets_ready: 3,
  last_export_at: "2026-11-22T00:00:00",
};

function stageMap(overview: AssistantOverview) {
  return Object.fromEntries(productionStages(overview).map((row) => [row.key, row.state]));
}

describe("productionStages 阶段推导", () => {
  it("空项目：素材为当前阶段，其余 pending", () => {
    const map = stageMap(empty);
    expect(map.assets).toBe("active");
    expect(map.analysis).toBe("pending");
    expect(map.review).toBe("pending");
    expect(map.render).toBe("pending");
    expect(map.export).toBe("pending");
  });

  it("素材已入库：素材完成，识别为当前阶段", () => {
    const map = stageMap({ ...empty, asset_count: 2 });
    expect(map.assets).toBe("done");
    expect(map.analysis).toBe("active");
  });

  it("识别完成：审核成为当前阶段", () => {
    const map = stageMap({ ...empty, asset_count: 2, analyzed_count: 1 });
    expect(map.analysis).toBe("done");
    expect(map.review).toBe("active");
  });

  it("审核通过：渲染成为当前阶段", () => {
    const map = stageMap({ ...empty, asset_count: 2, analyzed_count: 1, approved_candidates: 1 });
    expect(map.review).toBe("done");
    expect(map.render).toBe("active");
  });

  it("渲染完成：导出成为当前阶段", () => {
    const map = stageMap({ ...empty, asset_count: 2, analyzed_count: 1, approved_candidates: 1, completed_renders: 1 });
    expect(map.render).toBe("done");
    expect(map.export).toBe("active");
  });

  it("导出完成：全链 done，无 active", () => {
    const map = stageMap(full);
    expect(Object.values(map).every((state) => state === "done")).toBe(true);
  });

  it("阶段 key 与页面路由一一对应", () => {
    expect(Object.keys(STAGE_PAGE_ROUTES)).toEqual(["assets", "analysis", "review", "render", "export"]);
    for (const pageKey of Object.values(STAGE_PAGE_ROUTES)) {
      expect(pageKey).not.toContain(":projectId");
    }
  });
});

describe("buildGuideSteps 引导推导（与阶段推导同源）", () => {
  it("空项目：创建完成、素材 active、云端可选、后续 pending", () => {
    const steps = buildGuideSteps(empty);
    const byKey = Object.fromEntries(steps.map((step) => [step.key, step]));
    expect(byKey.create.state).toBe("done");
    expect(byKey.assets.state).toBe("active");
    expect(byKey["cloud-analysis"].state).toBe("optional");
    expect(byKey.review.state).toBe("pending");
    expect(byKey.export.state).toBe("pending");
  });

  it("候选出现后云端可选步骤标记完成，不阻塞后续", () => {
    const steps = buildGuideSteps({ ...empty, asset_count: 1, analyzed_count: 1, pending_candidates: 2 });
    const byKey = Object.fromEntries(steps.map((step) => [step.key, step]));
    expect(byKey["cloud-analysis"].state).toBe("done");
    expect(byKey.review.state).toBe("active");
  });

  it("引导与阶段条在相同 overview 下推导一致", () => {
    // 引导的素材/识别/审核/渲染/导出步骤状态必须与 productionStages 同名阶段一致。
    for (const overview of [empty, { ...empty, asset_count: 1 }, { ...empty, asset_count: 1, analyzed_count: 1 }, { ...empty, asset_count: 1, analyzed_count: 1, approved_candidates: 1 }, { ...empty, asset_count: 1, analyzed_count: 1, approved_candidates: 1, completed_renders: 1 }, full] as AssistantOverview[]) {
      const stages = stageMap(overview);
      const guide = Object.fromEntries(buildGuideSteps(overview).map((step) => [step.key, step.state]));
      expect(guide.assets).toBe(stages.assets);
      expect(guide.review).toBe(stages.review);
      expect(guide.render).toBe(stages.render);
      expect(guide.export).toBe(stages.export);
      // 识别阶段：分析完成时，引导的 local-analysis 步骤与阶段条都必须为 done。
      if (overview.analyzed_count > 0) {
        expect(guide["local-analysis"]).toBe("done");
        expect(stages.analysis).toBe("done");
      }
    }
  });
});

describe("nextStepAction 判定链", () => {
  it("与阶段推导一致：空项目先去扫描素材", () => {
    expect(nextStepAction(empty)).toEqual({ label: "去扫描素材", route: "assets" });
    expect(nextStepAction({ ...empty, asset_count: 1 })).toEqual({ label: "去 AI 识别", route: "analysis" });
    expect(nextStepAction({ ...empty, asset_count: 1, analyzed_count: 1, pending_candidates: 2 })).toEqual({ label: "去审核候选", route: "candidates" });
    expect(nextStepAction({ ...empty, asset_count: 1, analyzed_count: 1, approved_candidates: 1 })).toEqual({ label: "去组合编排", route: "composition" });
    expect(nextStepAction({ ...empty, asset_count: 1, analyzed_count: 1, approved_candidates: 1, completed_renders: 1 })).toEqual({ label: "去导出成片", route: "export" });
    // full 状态仍有待审候选：判定链优先指向审核（与 assistantMessage 同链同序）。
    expect(nextStepAction(full)?.route).toBe("candidates");
    // 全链已完成且无待审候选：指向任务中心。
    const cleanChain: AssistantOverview = { ...empty, asset_count: 3, analyzed_count: 2, approved_candidates: 2, completed_renders: 1, export_count: 1, assets_ready: 3, last_export_at: "2026-11-22T00:00:00" };
    expect(nextStepAction(cleanChain)?.route).toBe("tasks");
    expect(nextStepAction(null)).toBeNull();
  });
});
