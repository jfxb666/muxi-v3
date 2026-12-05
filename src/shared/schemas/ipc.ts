import { z } from "zod";

import { CHAT_HISTORY_CONTENT_MAX, CHAT_HISTORY_LIMIT } from "../chat-limits";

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

export const agentModelRoleSchema = z.enum([
  "story_analysis",
  "variant_planning",
  "quality_review",
  "agent_production_primary",
  "agent_production_vision",
  "agent_production_fast",
  "agent_developer_primary",
  "agent_developer_code",
  "agent_developer_fast",
]);

export const providerCreateSchema = z.object({
  displayName: z.string().min(1).max(100),
  baseUrl: z.string().min(1).max(500),
  apiKey: z.string().min(1).max(500),
  defaultModel: z.string().min(1).max(100),
  timeoutMs: z.number().int().min(5000).max(300000).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  inputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
  outputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
});

export const providerUpdateSchema = z.object({
  providerId: z.string().uuid(),
  displayName: z.string().min(1).max(100).optional(),
  baseUrl: z.string().min(1).max(500).optional(),
  apiKey: z.string().min(1).max(500).optional(),
  defaultModel: z.string().min(1).max(100).optional(),
  timeoutMs: z.number().int().min(5000).max(300000).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  inputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
  outputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
});

export const providerIdOnlySchema = z.object({ providerId: z.string().uuid() });

export const providerModelsSchema = z.object({
  providerId: z.string().uuid(),
  refresh: z.boolean().optional(),
});

export const providerAddModelSchema = z.object({
  providerId: z.string().uuid(),
  modelId: z.string().min(1).max(150),
  displayName: z.string().max(150).optional(),
});

export const providerTestModelSchema = z.object({
  providerId: z.string().uuid(),
  modelId: z.string().max(150).optional(),
  jsonMode: z.boolean().optional(),
  prompt: z.string().max(2000).optional(),
});

export const providerSetRoleSchema = z.object({
  role: agentModelRoleSchema,
  providerId: z.string().uuid(),
  model: z.string().min(1).max(100),
});

// getRole 一直用 z.string().min(1)：角色名打错一个字，返回的是「未配置」而不是参数错误，
// 界面会把「拼错」当成「没设」。这里与 setRole 共用同一个枚举（§25.164）。
export const providerGetRoleSchema = z.object({ role: agentModelRoleSchema });

export { CHAT_HISTORY_CONTENT_MAX, CHAT_HISTORY_LIMIT };

const chatHistoryShape = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(CHAT_HISTORY_CONTENT_MAX),
});

export const chatHistoryEntrySchema = chatHistoryShape;

export const aiAnalyzeSchema = z.object({
  projectId: z.string().uuid(),
  assetId: z.string().uuid(),
  userHint: z.string().max(2000).optional(),
  targetCount: z.number().int().min(1).max(20).default(5),
  includeVisualEvidence: z.boolean().default(false),
});

export const aiRequestPreviewSchema = z.object({
  userHint: z.string().max(2000).optional(),
  assetId: z.string().uuid().optional(),
  targetCount: z.number().int().min(1).max(20).optional(),
  includeVisualEvidence: z.boolean().default(false),
});

export const portfolioKnowledgeSearchSchema = z.object({
  query: z.string().trim().min(1).max(80),
  limit: z.number().int().min(1).max(50).optional(),
});

export const portfolioChatSchema = z.object({
  message: z.string().trim().min(1).max(3000),
  history: z.array(chatHistoryEntrySchema).max(CHAT_HISTORY_LIMIT).optional(),
});

export const agentChatSchema = z.object({
  projectId: z.string().uuid(),
  message: z.string().trim().min(1).max(2000),
  history: z.array(chatHistoryEntrySchema).max(CHAT_HISTORY_LIMIT).optional(),
});

export const agentRunStartSchema = z.object({
  projectId: z.string().uuid(),
  tool: z.enum(["scan_project", "prepare_local_evidence"]),
  approved: z.literal(true),
});

export const agentRunIdSchema = z.object({ runId: z.string().uuid() });
export const agentRunListSchema = z.object({ projectId: z.string().uuid() });

// 开发者对话曾用 z.string().max(2000) 的历史内容上限，与 AI 聊天的 1600 是第三个数；
// 同一个「历史消息」概念只该有一个上限（§25.166）。
export const developerChatSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  history: z.array(chatHistoryEntrySchema).max(CHAT_HISTORY_LIMIT).optional(),
});

export const developerPatchIdSchema = z.object({ patchId: z.string().uuid() });

export const developerCheckSchema = z.object({
  command: z.enum(["typecheck", "test", "build"]),
});

/**
 * 剧情知识图谱的入参（§25.167）。
 *
 * 这组的错位比别处更隐蔽：实体、事件、关系、线索四张表通过 uuid 互相引用，
 * 字段写错不会报错——只会把「张三」写成「张二」，或者把线索挂到另一个事件上。
 */
export const storyItemTypeSchema = z.enum([
  "entity",
  "relation",
  "event",
  "event_link",
  "thread",
  "candidate_link",
]);

export const storyReviewStatusSchema = z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]);
export const storyReviewTargetSchema = z.enum(["needs_review", "human_confirmed", "rejected"]);
export const storyConfidenceSchema = z.enum(["low", "medium", "high"]);

export const storyReviewSchema = z.object({
  projectId: z.string().uuid(),
  itemType: storyItemTypeSchema,
  itemId: z.string().uuid(),
  reviewStatus: storyReviewTargetSchema,
});

export const storyReviewImpactSchema = z.object({
  projectId: z.string().uuid(),
  itemType: storyItemTypeSchema,
  itemId: z.string().uuid(),
});

export const storyEntityCreateSchema = z.object({
  projectId: z.string().uuid(),
  entityType: z.enum(["person", "place", "organization", "object", "unknown"]),
  name: z.string().trim().min(1).max(200),
  canonicalName: z.string().max(200).optional(),
  aliases: z.array(z.string().max(200)).max(50).optional(),
  description: z.string().max(4000).optional(),
  confidence: storyConfidenceSchema.optional(),
  reviewStatus: storyReviewStatusSchema.optional(),
  evidenceIds: z.array(z.string().uuid()).max(100).optional(),
});

export const storyEventCreateSchema = z.object({
  projectId: z.string().uuid(),
  sourceAssetId: z.string().uuid(),
  episodeOrder: z.number().int().min(0),
  sourceStartMs: z.number().int().min(0),
  sourceEndMs: z.number().int().min(1),
  eventOrder: z.number().int().min(0),
  eventType: z.string().max(80).optional(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(8000).optional(),
  confidence: storyConfidenceSchema.optional(),
  reviewStatus: storyReviewStatusSchema.optional(),
  participantIds: z
    .array(z.object({ entityId: z.string().uuid(), role: z.string().max(100).optional() }))
    .max(100)
    .optional(),
  evidenceIds: z.array(z.string().uuid()).max(100).optional(),
});

export const storyRelationCreateSchema = z.object({
  projectId: z.string().uuid(),
  subjectEntityId: z.string().uuid(),
  objectEntityId: z.string().uuid(),
  relationType: z.string().trim().min(1).max(100),
  description: z.string().max(4000).optional(),
  confidence: storyConfidenceSchema.optional(),
  reviewStatus: storyReviewStatusSchema.optional(),
  evidenceIds: z.array(z.string().uuid()).max(100).optional(),
});

export const storyEventLinkCreateSchema = z.object({
  projectId: z.string().uuid(),
  fromEventId: z.string().uuid(),
  toEventId: z.string().uuid(),
  linkType: z.enum(["causes", "precedes", "enables", "reveals", "contradicts", "related"]),
  description: z.string().max(4000).optional(),
  confidence: storyConfidenceSchema.optional(),
  reviewStatus: storyReviewStatusSchema.optional(),
  evidenceIds: z.array(z.string().uuid()).max(100).optional(),
});

export const storyThreadCreateSchema = z.object({
  projectId: z.string().uuid(),
  threadType: z.enum(["conflict", "emotion", "suspense"]),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(8000).optional(),
  confidence: storyConfidenceSchema.optional(),
  reviewStatus: storyReviewStatusSchema.optional(),
  events: z
    .array(z.object({ eventId: z.string().uuid(), role: z.string().max(100).optional() }))
    .max(500)
    .optional(),
  evidenceIds: z.array(z.string().uuid()).max(100).optional(),
});

export const storyCandidateLinkSchema = z.object({
  projectId: z.string().uuid(),
  candidateId: z.string().uuid(),
  eventId: z.string().uuid(),
  threadId: z.string().uuid().optional(),
  role: z.enum(["hook", "body", "ending", "supporting"]),
  confidence: storyConfidenceSchema.optional(),
  reviewStatus: storyReviewStatusSchema.optional(),
  rationale: z.string().max(2000).optional(),
});

/**
 * 扫描、素材证据、候选审阅、模板/片尾库、备份与诊断（§25.169）。
 *
 * 这组的共同点是**都指向本机文件**：素材路径、模板资源、备份包、诊断导出目录。
 * 路径类字段用错不会报错——只会把草稿指向别的项目的素材，或者把备份写进正在被读的目录。
 */
export const scanStartSchema = z.object({
  projectId: z.string().uuid(),
  mode: z.enum(["incremental", "full"]).optional(),
});

export const scanIdSchema = z.object({ scanId: z.string().uuid() });
export const actionIdSchema = z.object({ actionId: z.string().uuid() });

export const agentActivityLimitSchema = z.object({
  limit: z.number().int().min(1).max(100).optional(),
});

export const metricsDaysSchema = z.object({
  days: z.number().int().min(1).max(365).optional(),
});

export const agentActionListSchema = z.object({
  projectId: z.string().uuid(),
  limit: z.number().int().min(1).max(50).optional(),
});

/** 只允许「选模板」或「选片尾」两种用途：对话框不该被别的调用方借去选任意文件。 */
export const packagingChooseAssetSchema = z.object({ kind: z.enum(["template", "outro"]) });

export const templateListSchema = z.object({ projectId: z.string().uuid().optional() });

export const templateCreateSchema = z.object({
  projectId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  assetPath: z.string().min(1).max(2000),
  assetKind: z.enum(["image", "video"]),
  contentTags: z.array(z.string().max(100)).max(50).optional(),
  definition: z.record(z.string(), z.unknown()).optional(),
});

export const templateUpdateSchema = templateCreateSchema
  .omit({ projectId: true })
  .extend({
    projectId: z.string().uuid(),
    templateId: z.string().uuid(),
    enabled: z.boolean().optional(),
  });

export const outroListSchema = z.object({ projectId: z.string().uuid().optional() });

export const outroCreateSchema = z.object({
  projectId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  contentText: z.string().max(2000).optional(),
  assetPath: z.string().max(2000).nullable().optional(),
  assetKind: z.enum(["text", "image", "video"]).optional(),
  contentTags: z.array(z.string().max(100)).max(50).optional(),
});

export const outroUpdateSchema = outroCreateSchema
  .omit({ projectId: true, assetKind: true })
  .extend({
    projectId: z.string().uuid(),
    outroId: z.string().uuid(),
    assetKind: z.enum(["text", "image", "video"]),
    enabled: z.boolean().optional(),
  });

export const backupCreateSchema = z.object({
  projectId: z.string().uuid(),
  targetDir: z.string().max(1000).optional(),
  includeMedia: z.boolean().optional(),
});

export const backupPreviewSchema = z.object({ backupPath: z.string().min(1).max(1000) });

export const backupRestoreSchema = z.object({
  backupPath: z.string().min(1).max(1000),
  targetDir: z.string().max(1000).optional(),
});

export const diagnosticsExportSchema = z.object({ targetDir: z.string().min(1).max(1000) });

export const candidateReviewSchema = z.object({
  candidateId: z.string().uuid(),
  decision: z.enum(["approved", "rejected", "pending"]),
  reviewerNote: z.string().max(500).optional(),
});

export const candidateEvidenceSchema = z.object({
  candidateId: z.string().uuid(),
  note: z.string().max(500).optional(),
});

export const evidenceAssetSchema = z.object({
  projectId: z.string().uuid(),
  assetId: z.string().uuid(),
  force: z.boolean().optional(),
});

export const updateSetTokenSchema = z.object({ token: z.string().min(20).max(500) });

/** 三条聊天入口共用：协议作用域只有三种，`developer` 不带项目。 */
export const chatScopeSchema = z.object({
  scope: z.enum(["production_portfolio", "production_project", "developer"]),
  projectId: z.string().uuid().optional(),
});

export const candidateIdSchema = z.object({ candidateId: z.string().uuid() });

export const approvalCreateSchema = z.object({
  renderJobId: z.string().uuid(),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().max(500).optional(),
  reviewerLabel: z.string().max(80).optional(),
});

export const exportRenderSchema = z.object({
  renderJobId: z.string().uuid(),
  targetDir: z.string().min(1).max(1000),
  fileName: z.string().min(1).max(200),
  overwrite: z.boolean().optional(),
});
