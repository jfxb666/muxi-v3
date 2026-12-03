import type { ipcMain } from "electron";
import { z } from "zod";
import { MAX_SPEC_BYTES } from "../edit-plan/schemas";
import { createAssetMaterialResolver } from "../edit-plan/materials";
import { DeliveryError, toDeliveryError } from "../edit-plan/errors";
import {
  createEditPlan,
  getEditPlan,
  listEditPlans,
  lockEditPlan,
  supersedeEditPlan,
  validateEditPlan,
} from "../services/edit-plan-service";
import {
  aggregateDelivery,
  cancelDelivery,
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  listDeliveryJobs,
  retryDelivery,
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
const editPlanIdSchema = z.object({ editPlanId: uuid });
const jobIdSchema = z.object({ jobId: uuid });

const createSchema = z.object({
  projectId: uuid,
  batchId: uuid.nullable().optional(),
  variantId: uuid.nullable().optional(),
  spec: z.unknown(),
  createdBy: z.string().min(1).max(120),
});

const supersedeSchema = z.object({
  editPlanId: uuid,
  spec: z.unknown(),
  createdBy: z.string().min(1).max(120),
});

const listSchema = z.object({
  projectId: uuid,
  variantId: uuid.nullable().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const deliveryStartSchema = z.object({
  editPlanId: uuid,
  targets: z.array(z.enum(["mp4", "jianying"])).max(2).optional(),
  mode: z.enum(["ensure", "recreate"]).optional(),
});

const deliveryListSchema = z.object({
  projectId: uuid,
  editPlanId: uuid.nullable().optional(),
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
      const input = createSchema.parse(raw);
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

  handle("muxi:editPlans:validate", (_event, raw: unknown) => {
    try {
      const { editPlanId } = editPlanIdSchema.parse(raw);
      const plan = getEditPlan(editPlanId);
      return ok(validateEditPlan({ editPlanId, resolver: createAssetMaterialResolver(plan.projectId) }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:get", (_event, raw: unknown) => {
    try {
      const { editPlanId } = editPlanIdSchema.parse(raw);
      return ok(getEditPlan(editPlanId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:list", (_event, raw: unknown) => {
    try {
      const input = listSchema.parse(raw);
      return ok(
        listEditPlans({
          projectId: input.projectId,
          variantId: input.variantId ?? undefined,
          limit: input.limit,
        })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:lock", (_event, raw: unknown) => {
    try {
      const { editPlanId } = editPlanIdSchema.parse(raw);
      return ok(lockEditPlan({ editPlanId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:editPlans:supersede", (_event, raw: unknown) => {
    try {
      const input = supersedeSchema.parse(raw);
      assertSpecSize(input.spec);
      return ok(supersedeEditPlan({ editPlanId: input.editPlanId, spec: input.spec, createdBy: input.createdBy }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:start", (_event, raw: unknown) => {
    try {
      const input = deliveryStartSchema.parse(raw);
      return ok(startDelivery({ editPlanId: input.editPlanId, targets: input.targets, mode: input.mode }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:get", (_event, raw: unknown) => {
    try {
      const { jobId } = jobIdSchema.parse(raw);
      return ok(getDeliveryJob(jobId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:list", (_event, raw: unknown) => {
    try {
      const input = deliveryListSchema.parse(raw);
      return ok(
        listDeliveryJobs({ projectId: input.projectId, editPlanId: input.editPlanId ?? undefined, limit: input.limit })
      );
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:aggregate", (_event, raw: unknown) => {
    try {
      const { editPlanId } = editPlanIdSchema.parse(raw);
      return ok(aggregateDelivery(editPlanId));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:cancel", (_event, raw: unknown) => {
    try {
      const { jobId } = jobIdSchema.parse(raw);
      return ok(cancelDelivery({ jobId }));
    } catch (err) {
      return fail(err);
    }
  });

  handle("muxi:delivery:retry", (_event, raw: unknown) => {
    try {
      const { jobId } = jobIdSchema.parse(raw);
      return ok(retryDelivery({ jobId }));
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
