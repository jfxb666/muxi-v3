import type { ipcMain } from "electron";
import { z } from "zod";
import { MAX_SPEC_BYTES } from "../edit-plan/schemas";
import { PLAN_ID_PATTERN } from "../edit-plan/canonical";
import { createAssetMaterialResolver } from "../edit-plan/materials";
import { DeliveryError, toDeliveryError } from "../edit-plan/errors";
import {
  createEditPlan,
  getEditPlan,
  listEditPlans,
  compareEditPlans,
  getPlanChain,
  regenerateEditPlanFromPlan,
  reviseEditPlan,
  lockEditPlan,
  supersedeEditPlan,
  validateEditPlan,
  createEditPlanFromVariant,
  createEditPlansFromBatch,
} from "../services/edit-plan-service";
import { snapEditPlanToSilence } from "../services/edit-plan-silence";
import { batchDraftFootprint } from "../services/draft-footprint-service";
import { exportBatchJianyingDraft } from "../services/batch-draft-delivery";
import { preflightDelivery } from "../services/delivery-preflight";
import { timingBaseline } from "../services/delivery-baseline";
import { deliveryStats, planDeliveryHistory } from "../services/delivery-stats";
import { deliveryChainHistory } from "../services/delivery-chain";
import { deliveryOverview } from "../services/delivery-overview";
import { healthFor, rememberProjectPreflight } from "../services/delivery-health";
import { measureDiskUsage } from "../services/delivery-disk-usage";
import { findReclaimable, listReclaimRecords, reclaimItems } from "../services/delivery-reclaim";
import { auditDeliveryJobs } from "../services/delivery-consistency";
import type {
  DeliveryAggregateInput, DeliveryAuditInput, DeliveryCancelInput, DeliveryDiagnoseInput, DeliveryExportDiagnosticsInput,
  DeliveryGetInput, DeliveryListInput, DeliveryPreflightInput, DeliveryRetryFailedInput,
  DeliveryFootprintInput, DeliveryExportBatchDraftInput, DeliveryRetryInput, DeliveryStartInput, DeliveryStartManyInput, EditPlanCreateInput, EditPlanDiffInput,
  EditPlanFromBatchInput, EditPlanFromVariantInput, EditPlanListInput, EditPlanRefInput, EditPlanRegenerateInput,
  EditPlanReviseInput, EditPlanSupersedeInput,
} from "../../preload/ipc-contracts";
import { buildDeliveryDiagnostics, writeDeliveryDiagnostics } from "../services/delivery-diagnostics";
import {
  aggregateDelivery,
  cancelDelivery,
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  listDeliveryJobs,
  retryDelivery,
  retryFailedDeliveries,
  startDeliveries,
  startDelivery,
} from "../services/delivery-service";
import { createDefaultDeliveryPorts } from "../services/delivery-ports";

/**
 * SPEC-10 §15：CEP + 双交付的 IPC 面。
 *
 * 信封与既有 `ok/fail` 兼容（保留 `error` 字符串），额外带
 * `code` / `message` / `retryable` / `details`，这样渲染层不需要解析错误文本。
 */

type DeliveryEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code: string; message: string; retryable: boolean; details?: Record<string, unknown> };

function ok<T>(data: T): DeliveryEnvelope<T> {
  return { ok: true, data };
}

function fail(error: unknown): DeliveryEnvelope<never> {
  const normalized = toDeliveryError(error);
  return {
    ok: false,
    error: normalized.message,
    code: normalized.code,
    message: normalized.message,
    retryable: normalized.retryable,
    details: normalized.details,
  };
}

const uuid = z.string().uuid();

/**
 * zod 校验失败必须报成可识别的入参错误：裸 ZodError 会被 toDeliveryError 归为
 * internal_error，UI 只能显示"内部错误"，排查方向全错。
 */
function parseInput<TSchema extends z.ZodType>(schema: TSchema, raw: unknown): z.output<TSchema> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new DeliveryError("invalid_input", "IPC 入参不合法", {
      issues: parsed.error.issues.slice(0, 5).map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
const editPlanId = z.string().regex(PLAN_ID_PATTERN, "editPlanId 必须是 plan_<26 base32>");
const editPlanIdSchema = z.object({ editPlanId });
const snapSchema = z.object({
  editPlanId,
  /** 切点最多挪多远；越大越容易把剪辑意图改掉（§26.7）。 */
  toleranceMs: z.number().int().min(50).max(2_000).optional(),
  minSegmentMs: z.number().int().min(100).max(5_000).optional(),
});
type SnapInput = z.infer<typeof snapSchema>;
const jobIdSchema = z.object({ jobId: uuid });
const auditSchema = z.object({ projectId: uuid.optional() });
const baselineSchema = z.object({
  projectId: uuid,
  target: z.enum(["mp4", "jianying"]),
});
type BaselineInput = z.infer<typeof baselineSchema>;
const statsSchema = z.object({
  projectId: uuid,
  editPlanId: editPlanId.nullable().optional(),
  target: z.enum(["mp4", "jianying"]).optional(),
  /** 只看最近 N 天；给了才返回 window。 */
  sinceDays: z.number().int().min(1).max(365).optional(),
});
type StatsInput = z.infer<typeof statsSchema>;
const diskUsageSchema = z.object({ projectId: uuid });
const reclaimablesSchema = z.object({ projectId: uuid });
const reclaimHistorySchema = z.object({
  projectId: uuid,
  limit: z.number().int().min(1).max(200).optional(),
});
const reclaimSchema = z.object({
  projectId: uuid,
  // 指纹：不校验格式细节，交给服务端比对；这里只挡住明显不成形的输入。
  token: z.string().min(16).max(128),
  paths: z.array(z.string().min(1).max(4096)).min(1).max(200),
  // 归因（§25.136）：缺省由主进程按系统账户与主机名补齐，渲染层不需要（也不该）编一个。
  requestedBy: z.string().min(1).max(160).optional(),
});
type ReclaimablesInput = z.infer<typeof reclaimablesSchema>;
type ReclaimInput = z.infer<typeof reclaimSchema>;
type ReclaimHistoryInput = z.infer<typeof reclaimHistorySchema>;
type DiskUsageInput = z.infer<typeof diskUsageSchema>;

const planHistorySchema = z.object({
  projectId: uuid,
  editPlanIds: z.array(editPlanId).min(1).max(200).optional(),
});
type PlanHistoryInput = z.infer<typeof planHistorySchema>;
const healthSchema = z.object({ projectId: uuid });
const chainHistorySchema = z.object({
  editPlanId: editPlanId,
  limit: z.number().int().min(1).max(200).optional(),
});
type ChainHistoryInput = z.infer<typeof chainHistorySchema>;
type HealthInput = z.infer<typeof healthSchema>;
const overviewSchema = z.object({
  projectId: uuid,
  editPlanId: editPlanId.nullable().optional(),
  queueLimit: z.number().int().min(1).max(200).optional(),
});
type OverviewInput = z.infer<typeof overviewSchema>;

const createSchema = z.object({
  projectId: uuid,
  batchId: uuid.nullable().optional(),
  variantId: uuid.nullable().optional(),
  spec: z.unknown(),
  createdBy: z.string().min(1).max(120),
});

const createFromVariantSchema = z.object({
  variantId: uuid,
  createdBy: z.string().min(1).max(120),
  /** 改版：新版本取代这个计划（旧行转 superseded，内容不动）。 */
  supersedesPlanId: editPlanId.nullable().optional(),
  /** 把已有字幕升级为烧录版（§25.125）。 */
  burnCaptions: z.boolean().optional(),
});

const createFromBatchSchema = z.object({
  batchId: uuid,
  createdBy: z.string().min(1).max(120),
});

const supersedeSchema = z.object({
  editPlanId,
  spec: z.unknown(),
  createdBy: z.string().min(1).max(120),
});

const listSchema = z.object({
  projectId: uuid,
  variantId: uuid.nullable().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
});

const reviseSegmentSchema = z.object({
  assetId: uuid,
  srcInMs: z.number().int().min(0),
  srcOutMs: z.number().int().min(1),
  role: z.enum(["hook", "body", "ending", "outro"]).optional(),
  audioMode: z.enum(["source", "mute"]).optional(),
});

const reviseSchema = z.object({
  editPlanId,
  segments: z.array(reviseSegmentSchema).min(1).max(200),
  createdBy: z.string().min(1).max(120),
});

const preflightSchema = z.object({
  editPlanId,
  targets: z.array(z.enum(["mp4", "jianying"])).max(2).optional(),
});
const diffSchema = z.object({ leftPlanId: editPlanId, rightPlanId: editPlanId });
const chainSchema = z.object({ editPlanId });
const regenerateSchema = z.object({ editPlanId, createdBy: z.string().min(1).max(120) });

const deliveryStartSchema = z.object({
  editPlanId,
  targets: z.array(z.enum(["mp4", "jianying"])).max(2).optional(),
  mode: z.enum(["ensure", "recreate"]).optional(),
  /** 用户看过预检提醒后仍要开始（SPEC-10 §25.17）。 */
  acknowledgeWarnings: z.boolean().optional(),
});

const footprintSchema = z.object({
  batchId: z.string().uuid(),
});

const exportBatchDraftSchema = z.object({
  projectId: z.string().uuid(),
  batchId: z.string().uuid(),
  editPlanIds: z.array(editPlanId).min(1).max(50).optional(),
  preferPortableBundle: z.boolean().optional(),
});

const deliveryStartManySchema = z.object({
  editPlanIds: z.array(editPlanId).min(1).max(50),
  // 必填：批量没有「预检快照 sha」这个兜底，缺指纹就等于没核对（§25.133）。
  expectedSpecSha256: z.record(z.string(), z.string().min(8).max(128)),
  targets: z.array(z.enum(["mp4", "jianying"])).min(1).max(2).optional(),
  mode: z.enum(["ensure", "recreate"]).optional(),
  acknowledgeWarnings: z.boolean().optional(),
});

const deliveryStatusSchema = z.enum(["queued", "running", "verifying", "succeeded", "failed", "cancelled"]);

/** 批量重试只针对「还能重试的失败件」；projectId 必填，editPlanId 可选（点面）。 */
const retryFailedSchema = z.object({
  projectId: uuid,
  editPlanId: editPlanId.nullable().optional(),
  /** 被环境挡住的错误码：这些不重试，直接进 skipped 并说明原因。 */
  skipCodes: z.array(z.string().min(1).max(64)).max(20).optional(),
});

const deliveryListSchema = z.object({
  projectId: uuid,
  editPlanId: editPlanId.nullable().optional(),
  statuses: z.array(deliveryStatusSchema).min(1).max(6).optional(),
  targets: z.array(z.enum(["mp4", "jianying"])).min(1).max(2).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

/** 512KiB 上限在 IPC 边界就挡住，避免先反序列化一个巨大的 spec 再报错。 */
function assertSpecSize(spec: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(spec) ?? "", "utf8");
  if (bytes > MAX_SPEC_BYTES) {
    // 用 spec_invalid 而不是裸 Error：否则信封会把可控的输入问题报成 internal_error。
    throw new DeliveryError("spec_invalid", `CEP spec 超过 ${MAX_SPEC_BYTES} 字节（实际 ${bytes}）`, {
      limitBytes: MAX_SPEC_BYTES,
      actualBytes: bytes,
    });
  }
}

export function registerEditPlanAndDeliveryIpc(handle: typeof ipcMain.handle): void {
  handle("muxi:editPlans:create", (_event, raw: unknown) => {
    try {
      const input = parseInput(createSchema, raw);
      assertSpecSize(input.spec);
      return ok(
        createEditPlan({
          projectId: input.projectId,
          batchId: input.batchId ?? null,
          variantId: input.variantId ?? null,
          spec: input.spec,
          createdBy: input.createdBy,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  // 从既有方案推导 CEP：没有这个入口，双交付面板永远是空列表。
  handle("muxi:editPlans:createFromVariant", (_event, raw: unknown) => {
    try {
      const input = parseInput(createFromVariantSchema, raw);
      const { plan, warnings } = createEditPlanFromVariant({
        variantId: input.variantId,
        createdBy: input.createdBy,
        supersedesPlanId: input.supersedesPlanId ?? null,
      });
      return ok({ plan, warnings });
    } catch (err) {
      return fail(err);
    }
  });

  // 整批派生：一次为一批里所有就绪方案生成各自的 CEP。
  handle("muxi:editPlans:createFromBatch", (_event, raw: unknown) => {
    try {
      const input = parseInput(createFromBatchSchema, raw);
      return ok(createEditPlansFromBatch({ batchId: input.batchId, createdBy: input.createdBy }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:validate", async (_event, raw: unknown) => {
    try {
      const { editPlanId } = parseInput(editPlanIdSchema, raw);
      const plan = getEditPlan(editPlanId);
      const result = await validateEditPlan({ editPlanId, resolver: createAssetMaterialResolver(plan.projectId) });
      return ok(result);
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:get", (_event, raw: unknown) => {
    try {
      const { editPlanId } = parseInput(editPlanIdSchema, raw);
      return ok(getEditPlan(editPlanId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:list", (_event, raw: unknown) => {
    try {
      const input = parseInput(listSchema, raw);
      return ok(
        listEditPlans({
          projectId: input.projectId,
          variantId: input.variantId ?? undefined,
          limit: input.limit,
          offset: input.offset,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:regenerate", (_event, raw: unknown) => {
    try {
      const input = parseInput(regenerateSchema, raw);
      return ok(regenerateEditPlanFromPlan({
        editPlanId: input.editPlanId,
        createdBy: input.createdBy,
      }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:chain", (_event, raw: unknown) => {
    try {
      return ok(getPlanChain(parseInput(chainSchema, raw)));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:diff", (_event, raw: unknown) => {
    try {
      const input = parseInput(diffSchema, raw);
      return ok(compareEditPlans({ leftPlanId: input.leftPlanId, rightPlanId: input.rightPlanId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:revise", (_event, raw: unknown) => {
    try {
      const input = parseInput(reviseSchema, raw);
      return ok(
        reviseEditPlan({
          editPlanId: input.editPlanId,
          segments: input.segments,
          createdBy: input.createdBy,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:lock", (_event, raw: unknown) => {
    try {
      const { editPlanId } = parseInput(editPlanIdSchema, raw);
      return ok(lockEditPlan({ editPlanId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:supersede", (_event, raw: unknown) => {
    try {
      const input = parseInput(supersedeSchema, raw);
      assertSpecSize(input.spec);
      return ok(supersedeEditPlan({ editPlanId: input.editPlanId, spec: input.spec, createdBy: input.createdBy }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:snap", async (_event, raw: unknown) => {
    try {
      const input = parseInput(snapSchema, raw);
      return ok(await snapEditPlanToSilence(input));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:preflight", async (_event, raw: unknown) => {
    try {
      const input = parseInput(preflightSchema, raw);
      const result = await preflightDelivery(input);
      // 记住这次结论，供 health 显示「上次检查于…」：用户点过一次预检，就不该再点第二次才看到环境状态。
      rememberProjectPreflight(getEditPlan(input.editPlanId).projectId, result);
      return ok(result);
    } catch (err) {
      return fail(err);
    }
  });

  // 批次级一草稿多时间线交付（§26.5 / §26.149）：支持直写 5.9.x 草稿库或在 11.x 加密环境下安全输出独立多时间线草稿包。
  handle("muxi:delivery:exportBatchDraft", async (_event, raw: unknown) => {
    try {
      const input = parseInput(exportBatchDraftSchema, raw);
      return ok(await exportBatchJianyingDraft(input));
    } catch (err) {
      return fail(err);
    }
  });

  // 批次足迹：只读，回答「这个批次交付时会有几个草稿、素材要复制多少」（§26.11）。
  handle("muxi:delivery:draftFootprint", async (_event, raw: unknown) => {
    try {
      const input = parseInput(footprintSchema, raw);
      const footprint = batchDraftFootprint(input.batchId);
      return ok({
        batchId: footprint.batchId,
        plans: footprint.model.plans,
        currentDrafts: footprint.model.currentDrafts,
        mergedDrafts: footprint.model.mergedDrafts,
        currentMediaBytes: footprint.model.currentMediaBytes,
        mergedMediaBytes: footprint.model.mergedMediaBytes,
        savedBytes: footprint.model.savedBytes,
        savedRatio: footprint.model.savedRatio,
        sharingRatio: footprint.model.sharingRatio,
        missingSizeAssets: footprint.missingSizeAssets,
        empty: footprint.empty,
      });
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:startMany", async (_event, raw: unknown) => {
    try {
      const input = parseInput(deliveryStartManySchema, raw);
      // 预检只算一次：环境级结论对所有条都成立；版本指纹由每条计划自己核对。
      const snapshot = await preflightDelivery({ editPlanId: input.editPlanIds[0], targets: input.targets });
      return ok(
        startDeliveries({
          editPlanIds: input.editPlanIds,
          expectedSpecSha256: input.expectedSpecSha256,
          targets: input.targets,
          mode: input.mode,
          preflight: snapshot,
          acknowledgeWarnings: input.acknowledgeWarnings,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:start", async (_event, raw: unknown) => {
    try {
      const input = parseInput(deliveryStartSchema, raw);
      // 预检在这里算、在服务里判：服务层不能只信 UI。快照同时进 created 事件，
      // 事后能回答「这次交付是在什么环境下被批准的」。
      const snapshot = await preflightDelivery({ editPlanId: input.editPlanId, targets: input.targets });
      return ok(
        startDelivery({
          editPlanId: input.editPlanId,
          targets: input.targets,
          mode: input.mode,
          preflight: snapshot,
          acknowledgeWarnings: input.acknowledgeWarnings,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:get", (_event, raw: unknown) => {
    try {
      const { jobId } = parseInput(jobIdSchema, raw);
      return ok(getDeliveryJob(jobId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:list", (_event, raw: unknown) => {
    try {
      const input = parseInput(deliveryListSchema, raw);
      return ok(
        listDeliveryJobs({
          projectId: input.projectId,
          editPlanId: input.editPlanId ?? undefined,
          statuses: input.statuses,
          targets: input.targets,
          limit: input.limit,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:aggregate", (_event, raw: unknown) => {
    try {
      const { editPlanId } = parseInput(editPlanIdSchema, raw);
      return ok(aggregateDelivery(editPlanId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:cancel", (_event, raw: unknown) => {
    try {
      const { jobId } = parseInput(jobIdSchema, raw);
      return ok(cancelDelivery({ jobId }));
    } catch (err) {
      return fail(err);
    }
  });

  // 失败诊断包：只读聚合，写盘由 exportDiagnostics 负责（诊断包属于这台机器）。
  handle("muxi:delivery:diagnose", (_event, raw: unknown) => {
    try {
      const { jobId } = parseInput(jobIdSchema, raw);
      return ok(buildDeliveryDiagnostics(jobId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:exportDiagnostics", (_event, raw: unknown) => {
    try {
      const { jobId } = parseInput(jobIdSchema, raw);
      const written = writeDeliveryDiagnostics(jobId);
      return ok({ path: written.path });
    } catch (err) {
      return fail(err);
    }
  });

  // 历史耗时基准：按项目 + 目标取中位数，供任务卡把绝对秒数写成倍数。
  // 交付历史统计：这条方案到底稳不稳。取消不计入分母，样本不足时 successRate 为 null。
  // 环境健康：上次预检的结论 + 它有多旧。unknown 必须与 ready 区分——没查过不等于正常。
  handle("muxi:delivery:health", (_event, raw: unknown) => {
    try {
      const input = parseInput(healthSchema, raw);
      return ok(healthFor(input.projectId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:reclaimables", (_event, raw: unknown) => {
    try {
      const input = parseInput(reclaimablesSchema, raw);
      return ok(findReclaimable({ projectId: input.projectId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:reclaim", (_event, raw: unknown) => {
    try {
      const input = parseInput(reclaimSchema, raw);
      return ok(reclaimItems(input));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:reclaimHistory", (_event, raw: unknown) => {
    try {
      const input = parseInput(reclaimHistorySchema, raw);
      return ok({ projectId: input.projectId, records: listReclaimRecords(input.projectId, input.limit ?? 20) });
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:diskUsage", (_event, raw: unknown) => {
    try {
      const input = parseInput(diskUsageSchema, raw);
      return ok(measureDiskUsage({ projectId: input.projectId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:planHistory", (_event, raw: unknown) => {
    try {
      const input = parseInput(planHistorySchema, raw);
      return ok(planDeliveryHistory(input));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:chainHistory", (_event, raw: unknown) => {
    try {
      const input = parseInput(chainHistorySchema, raw);
      return ok(deliveryChainHistory(input));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:stats", (_event, raw: unknown) => {
    try {
      const input = parseInput(statsSchema, raw);
      return ok(
        deliveryStats({
          projectId: input.projectId,
          editPlanId: input.editPlanId ?? undefined,
          target: input.target,
          sinceDays: input.sinceDays,
        }),
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:overview", (_event, raw: unknown) => {
    try {
      const input = parseInput(overviewSchema, raw);
      return ok(
        deliveryOverview({
          projectId: input.projectId,
          editPlanId: input.editPlanId ?? null,
          queueLimit: input.queueLimit,
        }),
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:baseline", (_event, raw: unknown) => {
    try {
      const input = parseInput(baselineSchema, raw);
      return ok(timingBaseline({ projectId: input.projectId, target: input.target }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:audit", (_event, raw: unknown) => {
    try {
      const input = parseInput(auditSchema, raw);
      return ok(auditDeliveryJobs({ projectId: input.projectId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:retry", (_event, raw: unknown) => {
    try {
      const { jobId } = parseInput(jobIdSchema, raw);
      return ok(retryDelivery({ jobId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:retryFailed", (_event, raw: unknown) => {
    try {
      const input = parseInput(retryFailedSchema, raw);
      return ok(
        retryFailedDeliveries({
          projectId: input.projectId,
          editPlanId: input.editPlanId ?? undefined,
          skipCodes: input.skipCodes,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  /**
   * 执行入口（SPEC-10 §15 的 12 个 channel 之外的宿主内部扩展）：
   * 认领一条 queued 任务并跑完（渲染在线程池里，不阻塞 UI 主进程消息循环，
   * 但本调用本身是长任务——宿主 UI 通过 delivery:get 轮询状态）。
   */
  handle("muxi:delivery:executeNext", async () => {
    try {
      const job = claimNextDeliveryJob();
      if (!job) return ok(null);
      const finished = await executeDeliveryJob({ jobId: job.id, ports: createDefaultDeliveryPorts() });
      return ok(finished);
    } catch (err) {
      return fail(err);
    }
  });
}
// ── 编译期入参闸门 ─────────────────────────────────────────────────────────────
// 渲染层（preload / global.d.ts）能传的字段，主进程的 zod schema 必须一个不少地收下。
// zod 的 object 默认**静默丢弃**未知字段，所以「界面上传了、后端没收到」不会报错，
// 只表现为功能不生效（第 52 轮的 preflight 就是这样丢的）。
//
// 注意不能用 `{} as DTO` 赋值：类型断言不触发多余属性检查，多一个字段照样过。
// 这里用双向可赋值性做类型级比较，`true` 赋给 `never` 才会真正报错。
type SchemaInputOf<T extends z.ZodType> = z.input<T>;
/**
 * 双向可赋值性抓不到「DTO 多一个可选字段」——结构子类型允许它。所以先比**键集合**：
 * DTO 有而 schema 没有的键，一律判死；键覆盖之后才比字段类型。
 */
type LockInput<DTO, S> = Exclude<keyof DTO, keyof S> extends never
  ? DTO extends S
    ? true
    : never
  : never;

const _ipcInputLocks: {
  create: LockInput<EditPlanCreateInput, SchemaInputOf<typeof createSchema>>;
  createFromVariant: LockInput<EditPlanFromVariantInput, SchemaInputOf<typeof createFromVariantSchema>>;
  createFromBatch: LockInput<EditPlanFromBatchInput, SchemaInputOf<typeof createFromBatchSchema>>;
  validate: LockInput<EditPlanRefInput, SchemaInputOf<typeof editPlanIdSchema>>;
  lock: LockInput<EditPlanRefInput, SchemaInputOf<typeof editPlanIdSchema>>;
  list: LockInput<EditPlanListInput, SchemaInputOf<typeof listSchema>>;
  regenerate: LockInput<EditPlanRegenerateInput, SchemaInputOf<typeof regenerateSchema>>;
  chain: LockInput<EditPlanRefInput, SchemaInputOf<typeof chainSchema>>;
  diff: LockInput<EditPlanDiffInput, SchemaInputOf<typeof diffSchema>>;
  revise: LockInput<EditPlanReviseInput, SchemaInputOf<typeof reviseSchema>>;
  supersede: LockInput<EditPlanSupersedeInput, SchemaInputOf<typeof supersedeSchema>>;
  snap: LockInput<SnapInput, SchemaInputOf<typeof snapSchema>>;
  preflight: LockInput<DeliveryPreflightInput, SchemaInputOf<typeof preflightSchema>>;
  start: LockInput<DeliveryStartInput, SchemaInputOf<typeof deliveryStartSchema>>;
  startMany: LockInput<DeliveryStartManyInput, SchemaInputOf<typeof deliveryStartManySchema>>;
  draftFootprint: LockInput<DeliveryFootprintInput, SchemaInputOf<typeof footprintSchema>>;
  exportBatchDraft: LockInput<DeliveryExportBatchDraftInput, SchemaInputOf<typeof exportBatchDraftSchema>>;
  get: LockInput<DeliveryGetInput, SchemaInputOf<typeof jobIdSchema>>;
  listJobs: LockInput<DeliveryListInput, SchemaInputOf<typeof deliveryListSchema>>;
  aggregate: LockInput<DeliveryAggregateInput, SchemaInputOf<typeof editPlanIdSchema>>;
  cancel: LockInput<DeliveryCancelInput, SchemaInputOf<typeof jobIdSchema>>;
  retry: LockInput<DeliveryRetryInput, SchemaInputOf<typeof jobIdSchema>>;
  retryFailed: LockInput<DeliveryRetryFailedInput, SchemaInputOf<typeof retryFailedSchema>>;
  diagnose: LockInput<DeliveryDiagnoseInput, SchemaInputOf<typeof jobIdSchema>>;
  exportDiagnostics: LockInput<DeliveryExportDiagnosticsInput, SchemaInputOf<typeof jobIdSchema>>;
  audit: LockInput<DeliveryAuditInput, SchemaInputOf<typeof auditSchema>>;
  baseline: LockInput<BaselineInput, SchemaInputOf<typeof baselineSchema>>;
  stats: LockInput<StatsInput, SchemaInputOf<typeof statsSchema>>;
  health: LockInput<HealthInput, SchemaInputOf<typeof healthSchema>>;
  overview: LockInput<OverviewInput, SchemaInputOf<typeof overviewSchema>>;
  reclaimables: LockInput<ReclaimablesInput, SchemaInputOf<typeof reclaimablesSchema>>;
  reclaim: LockInput<ReclaimInput, SchemaInputOf<typeof reclaimSchema>>;
  reclaimHistory: LockInput<ReclaimHistoryInput, SchemaInputOf<typeof reclaimHistorySchema>>;
  diskUsage: LockInput<DiskUsageInput, SchemaInputOf<typeof diskUsageSchema>>;
  planHistory: LockInput<PlanHistoryInput, SchemaInputOf<typeof planHistorySchema>>;
  chainHistory: LockInput<ChainHistoryInput, SchemaInputOf<typeof chainHistorySchema>>;
} = {
  create: true,
  createFromVariant: true,
  createFromBatch: true,
  validate: true,
  lock: true,
  list: true,
  regenerate: true,
  chain: true,
  diff: true,
  revise: true,
  supersede: true,
  snap: true,
  preflight: true,
  start: true,
  startMany: true,
  get: true,
  listJobs: true,
  aggregate: true,
  cancel: true,
  retry: true,
  retryFailed: true,
  diagnose: true,
  exportDiagnostics: true,
  audit: true,
  baseline: true,
  stats: true,
  health: true,
  overview: true,
  reclaimables: true,
  reclaim: true,
  reclaimHistory: true,
  diskUsage: true,
  planHistory: true,
  chainHistory: true,
  draftFootprint: true,
  exportBatchDraft: true,
};
void _ipcInputLocks;

/**
 * channel → 入参锁键。
 *
 * 上一轮的守卫只比「schema 集合」，粒度停在 schema：`editPlans:lock` 与 `validate` 共用
 * `editPlanIdSchema`，所以少一条锁也能过。这里把粒度落到 channel——键名由
 * `keyof typeof _ipcInputLocks` 约束，写错一个字母 `tsc` 直接报；`null` 只用于宿主内部
 * 且没有入参的 channel（`muxi:delivery:executeNext`）。
 */
export const DELIVERY_CHANNEL_LOCK_KEYS: Record<string, keyof typeof _ipcInputLocks | null> = {
  "muxi:editPlans:create": "create",
  "muxi:editPlans:createFromVariant": "createFromVariant",
  "muxi:editPlans:createFromBatch": "createFromBatch",
  "muxi:editPlans:validate": "validate",
  "muxi:editPlans:lock": "lock",
  "muxi:editPlans:get": "validate",
  "muxi:editPlans:list": "list",
  "muxi:editPlans:regenerate": "regenerate",
  "muxi:editPlans:chain": "chain",
  "muxi:editPlans:diff": "diff",
  "muxi:editPlans:revise": "revise",
  "muxi:editPlans:supersede": "supersede",
  "muxi:editPlans:snap": "snap",
  "muxi:delivery:preflight": "preflight",
  "muxi:delivery:start": "start",
  "muxi:delivery:get": "get",
  "muxi:delivery:list": "listJobs",
  "muxi:delivery:aggregate": "aggregate",
  "muxi:delivery:cancel": "cancel",
  "muxi:delivery:retry": "retry",
  "muxi:delivery:retryFailed": "retryFailed",
  "muxi:delivery:diagnose": "diagnose",
  "muxi:delivery:exportDiagnostics": "exportDiagnostics",
  "muxi:delivery:audit": "audit",
  "muxi:delivery:startMany": "startMany",
  "muxi:delivery:draftFootprint": "draftFootprint",
  "muxi:delivery:exportBatchDraft": "exportBatchDraft",
  "muxi:delivery:baseline": "baseline",
  "muxi:delivery:stats": "stats",
  "muxi:delivery:health": "health",
  "muxi:delivery:overview": "overview",
  "muxi:delivery:reclaimables": "reclaimables",
  "muxi:delivery:reclaim": "reclaim",
  "muxi:delivery:reclaimHistory": "reclaimHistory",
  "muxi:delivery:diskUsage": "diskUsage",
  "muxi:delivery:planHistory": "planHistory",
  "muxi:delivery:chainHistory": "chainHistory",
  "muxi:delivery:executeNext": null,
};
