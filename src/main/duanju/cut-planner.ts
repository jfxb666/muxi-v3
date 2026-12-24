/**
 * 选片与排片唯一对外接缝（CutPlanner Seam）：
 * - Adapter 1 (`planner-local.ts`)：零配置离线双语规则 + 静音约束求解器；
 * - Adapter 2 (`planner-text-ai.ts`)：纯文本大模型两阶段导演思考链；
 * - Adapter 3 (`planner-vision-ai.ts`)：多模态视觉直看双档引擎（含分批断点续跑缓存与二次画面复核）。
 */

export {
  buildRowFromAnchors,
  clampQualityScore,
  pacingPromptHint,
  totalFootageUnderMin,
  validateCutPlan,
  verifyAndEnrichRationales,
  type AiPlanResult,
  type PlannerConfig,
} from "./planner-shared";
export { solveOptimalClipPairs } from "./dp-pair-solver";
export { computeIdealStartForSlot, planWithLocalRules } from "./planner-local";
export { planWithCloudAi } from "./planner-text-ai";
export { planWithVisionVideoAi } from "./planner-vision-ai";
