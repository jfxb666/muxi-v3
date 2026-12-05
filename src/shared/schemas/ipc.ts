import { z } from "zod";

export type IpcResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
export type IpcResponse = IpcResult;

export const createProjectSchema = z.object({
  name: z.string().min(1).max(200),
  rootPath: z.string().min(1).max(1000),
  rightsConfirmed: z.literal(true),
  rightsScope: z.string().max(500).optional(),
});

export const renameProjectSchema = z.object({
  projectId: z.string().uuid(),
  newName: z.string().min(1).max(200),
});

export const relinkProjectRootSchema = z.object({
  projectId: z.string().uuid(),
  rootPath: z.string().min(1).max(1000),
});

export const planRelocationSchema = z.object({
  projectId: z.string().uuid(),
  rootPath: z.string().min(1).max(1000),
});

export const applyRelocationSchema = z.object({
  projectId: z.string().uuid(),
  plan: z.object({
    projectId: z.string().uuid(),
    oldRoot: z.string().min(1),
    newRoot: z.string().min(1),
    generatedAt: z.string(),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    entries: z.array(z.object({
      assetId: z.string(),
      oldPath: z.string(),
      relativePath: z.string().nullable(),
      status: z.enum(["relocatable", "outside_root", "no_relative_path"]),
    })),
  }),
  confirmation: z.literal("确认迁移素材路径"),
});

export const batchIdSchema = z.object({ batchId: z.string().uuid() });
export const runIdOnlySchema = z.object({ runId: z.string().uuid() });
export const projectIdSchema = z.object({ projectId: z.string().uuid() });
export const assetIdSchema = z.object({ assetId: z.string().uuid() });
export const clipIdSchema = z.object({ clipId: z.string().uuid() });
export const jobIdSchema = z.object({ jobId: z.string().uuid() });
export const taskListSchema = z.object({
  projectId: z.string().uuid(),
  filter: z.enum(["all", "active", "failed", "done"]).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export const taskDetailSchema = z.object({ taskId: z.string().uuid() });

export const importAssetSchema = z.object({
  projectId: z.string().uuid(),
  filePath: z.string().min(1).max(1000),
});

export const createClipSchema = z.object({
  projectId: z.string().uuid(),
  assetId: z.string().uuid(),
  name: z.string().max(200).optional(),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
});

export const updateClipRangeSchema = z.object({
  clipId: z.string().uuid(),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
});

export const startRenderSchema = z.object({
  clipId: z.string().uuid(),
  outputDir: z.string().max(1000).optional(),
  workflow: z
    .object({
      runId: z.string().uuid(),
      stageId: z.string().min(1).max(64),
      idempotencyKey: z.string().min(1).max(128).optional(),
    })
    .optional(),
});

export const workflowStageRenderJobsSchema = z.object({
  projectId: z.string().uuid(),
  runId: z.string().uuid(),
  stageId: z.string().min(1).max(64).optional(),
});

export const assignTemplatesSchema = z.object({
  batchId: z.string().uuid(),
  templateIds: z.array(z.string().uuid()).min(1).max(100),
  strategy: z.enum(["balanced_rotation", "random", "content_match", "brand_consistency", "grouped_batch"]).optional(),
});

export const assignOutrosSchema = z.object({
  batchId: z.string().uuid(),
  outroIds: z.array(z.string().uuid()).min(1).max(100),
  strategy: z.enum(["balanced_rotation", "random", "content_match", "brand_consistency", "grouped_batch"]).optional(),
});

export const packagingAssignmentsSchema = z.object({
  batchId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const savePlanSchema = z.object({
  variantId: z.string().uuid(),
  segments: z.array(z.object({
    // SPEC-09：中间整集段没有候选，只带 assetId。
    candidateId: z.string().uuid().nullable(),
    assetId: z.string().uuid().optional(),
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(1),
    role: z.string().max(20).optional(),
  })).min(1).max(40),
  label: z.string().max(100).optional(),
});

export const workflowCreateSchema = z.object({
  projectId: z.string().uuid(),
  workflowId: z.literal("short-drama.batch-edit"),
});

export const workflowDispatchSchema = z.object({
  projectId: z.string().uuid(),
  runId: z.string().uuid(),
  approvedStageId: z.string().min(2).max(64).optional(),
});

export const workflowEventsSchema = z.object({
  runId: z.string().uuid(),
  afterSequence: z.number().int().min(0).optional(),
});

export const workflowStageRefSchema = z.object({
  runId: z.string().uuid(),
  stageId: z.string().min(2).max(64),
});

export const workflowInvalidateStageSchema = z.object({
  runId: z.string().uuid(),
  stageId: z.string().min(2).max(64),
  reason: z.string().trim().min(1).max(1000),
  previewToken: z.string().uuid(),
});

export const workflowGcRunSchema = z.object({
  confirm: z.literal(true),
  token: z.string().uuid(),
});

export const renderWorkflowContextSchema = z.object({
  runId: z.string().uuid(),
  stageId: z.string().min(1).max(64),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

export const batchCreateSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().max(100).optional(),
  targetCount: z.number().int().min(1).max(100),
  minCount: z.number().int().min(1).max(100),
  maxCount: z.number().int().min(1).max(100),
  durationMinSec: z.number().int().min(5).max(600),
  durationMaxSec: z.number().int().min(10).max(900),
  durationToleranceSec: z.number().int().min(0).max(600).optional(),
  maxHookReuse: z.number().int().min(1).max(20).optional(),
  maxEndingReuse: z.number().int().min(1).max(20).optional(),
  qualityThreshold: z.enum(["low", "medium", "high"]),
  dedupeThreshold: z.number().min(0).max(1),
  strategy: z.string().max(50),
  platform: z.enum(["generic", "douyin", "kuaishou", "wechat_channels", "xiaohongshu", "youtube_shorts"]).optional(),
  aspectRatio: z.enum(["original", "9:16", "16:9", "1:1", "4:5"]).optional(),
  apiBudgetUsd: z.number().min(0).max(10_000).nullable().optional(),
  renderPreset: z.object({
    width: z.number().int().min(16).max(7680).optional(),
    height: z.number().int().min(16).max(7680).optional(),
    fps: z.number().int().min(1).max(120).optional(),
    crf: z.number().int().min(0).max(51).optional(),
    preset: z.string().max(20).optional(),
  }).optional(),
});

export const batchUpdateBudgetSchema = z.object({
  batchId: z.string().uuid(),
  apiBudgetUsd: z.number().min(0).max(10_000).nullable(),
});

export const batchEstimateSchema = z.object({
  projectId: z.string().uuid(),
  durationMinSec: z.number().int(),
  durationMaxSec: z.number().int(),
});

export const batchIdOnlySchema = z.object({ batchId: z.string().uuid() });
export const variantIdOnlySchema = z.object({ variantId: z.string().uuid() });

export const batchRestoreVersionSchema = z.object({ variantId: z.string().uuid(), versionId: z.string().uuid() });

export const batchStartRenderSchema = z.object({
  projectId: z.string().uuid(),
  batchId: z.string().uuid(),
  variantId: z.string().uuid(),
  outputDir: z.string().max(1000).optional(),
  workflow: renderWorkflowContextSchema.optional(),
});
