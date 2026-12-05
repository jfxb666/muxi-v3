/**
 * 批次类 IPC 的**入参**契约（纯类型、无 import，理由见 `ipc-contracts.ts`）。
 *
 * 这四个形状此前以匿名 `z.object({...})` 的形式直接写在 `register-ipc.ts` 的 handler 里：
 * 界面那边各写一份内联类型，两边不一致时没有编译器说话（§25.160）。
 */

export type PackagingStrategy =
  | "balanced_rotation"
  | "random"
  | "content_match"
  | "brand_consistency"
  | "grouped_batch";

export interface BatchAssignTemplatesInput {
  batchId: string;
  templateIds: string[];
  strategy?: PackagingStrategy;
}

export interface BatchAssignOutrosInput {
  batchId: string;
  outroIds: string[];
  strategy?: PackagingStrategy;
}

export interface BatchPackagingAssignmentsInput {
  batchId: string;
  projectId: string;
}

export interface BatchPlanSegmentInput {
  /** SPEC-09：中间整集段没有候选，只带 assetId。 */
  candidateId: string | null;
  assetId?: string;
  startMs: number;
  endMs: number;
  role?: string;
}

export interface BatchSavePlanInput {
  variantId: string;
  segments: BatchPlanSegmentInput[];
  label?: string;
}

export type QualityThreshold = "low" | "medium" | "high";

export type BatchPlatform =
  | "generic"
  | "douyin"
  | "kuaishou"
  | "wechat_channels"
  | "xiaohongshu"
  | "youtube_shorts";

export type BatchAspectRatio = "original" | "9:16" | "16:9" | "1:1" | "4:5";

export interface BatchRenderPresetInput {
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  preset?: string;
}

/**
 * 创建批次。
 *
 * `maxHookReuse` / `maxEndingReuse` 是本次补上的**真漂移**：服务端 zod 一直支持这两个上限
 * （钩子/结尾复用次数），但界面侧的内联类型里没有，界面根本传不进去，于是调度只能落默认值
 * （§25.163）。类型收敛到这一份之后，再缺字段就是编译错误。
 */
export interface BatchCreateInput {
  projectId: string;
  name?: string;
  targetCount: number;
  minCount: number;
  maxCount: number;
  durationMinSec: number;
  durationMaxSec: number;
  durationToleranceSec?: number;
  maxHookReuse?: number;
  maxEndingReuse?: number;
  qualityThreshold: QualityThreshold;
  dedupeThreshold: number;
  strategy: string;
  platform?: BatchPlatform;
  aspectRatio?: BatchAspectRatio;
  apiBudgetUsd?: number | null;
  renderPreset?: BatchRenderPresetInput;
}

export interface BatchUpdateBudgetInput {
  batchId: string;
  apiBudgetUsd: number | null;
}

export interface BatchEstimateInput {
  projectId: string;
  durationMinSec: number;
  durationMaxSec: number;
}

export interface BatchIdInput {
  batchId: string;
}

export interface VariantIdInput {
  variantId: string;
}

export interface BatchRestoreVersionInput {
  variantId: string;
  versionId: string;
}

export interface BatchRenderWorkflowInput {
  runId: string;
  stageId: string;
  idempotencyKey?: string;
}

export interface BatchStartRenderInput {
  projectId: string;
  batchId: string;
  variantId: string;
  outputDir?: string;
  workflow?: BatchRenderWorkflowInput;
}

