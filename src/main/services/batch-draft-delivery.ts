import { createHash } from "node:crypto";
import path from "node:path";
import { getDatabase } from "../database/connection";
import { DeliveryError } from "../edit-plan/errors";
import { getEditPlan, listEditPlans, type EditPlanView } from "./edit-plan-service";
import { buildNativeDraftVariant } from "./delivery-jianying-input";
import {
  createDraftCliRunner,
  defaultCapcutCliPath,
  probeDraftLibrary,
  summarizeDraftLibrary,
} from "./draft-library-probe";
import {
  createNativeJianyingDrafts,
  resolveJianyingDraftsDir,
} from "../workflows/short-drama-batch/jianying-adapter";
import type { BatchDraftExportResultDto } from "../../shared/schemas/delivery-ipc";

export interface ExportBatchJianyingDraftInput {
  projectId: string;
  batchId: string;
  /** 可选指定要装入同一条草稿的 CEP 列表；省略时自动挑选该批次每条变体的最新已校验版本。 */
  editPlanIds?: string[];
  /** true 时强制输出到项目内独立剪映草稿目录，不触碰系统草稿库。 */
  preferPortableBundle?: boolean;
}

interface ProjectRow {
  id: string;
  name: string;
  root_path: string;
}

/** 挑出同批次里可交付的最新版本计划（与前端 batchDeliverablePlans 同源口径）。 */
function pickBatchDeliverablePlans(projectId: string, batchId: string, editPlanIds?: string[]): EditPlanView[] {
  if (editPlanIds && editPlanIds.length > 0) {
    const uniqueIds = [...new Set(editPlanIds)];
    const selected: EditPlanView[] = [];
    for (const planId of uniqueIds) {
      const plan = getEditPlan(planId);
      if (plan.projectId !== projectId) {
        throw new DeliveryError("invalid_input", `计划不属于当前项目：${planId}`, { planId });
      }
      if (plan.batchId !== batchId) {
        throw new DeliveryError("invalid_input", `计划不属于指定批次：${planId}`, { planId, batchId });
      }
      if (plan.status !== "validated" && plan.status !== "locked") {
        throw new DeliveryError("invalid_state", `计划状态为 ${plan.status}，不可交付：${planId}`, { planId });
      }
      selected.push(plan);
    }
    return selected;
  }

  const all = listEditPlans({ projectId, limit: 200 }).plans.filter(
    (plan) => plan.batchId === batchId && (plan.status === "validated" || plan.status === "locked"),
  );
  const byVariant = new Map<string, EditPlanView>();
  for (const plan of all) {
    const key = plan.variantId ?? plan.id;
    const prev = byVariant.get(key);
    if (!prev || plan.planVersion > prev.planVersion) {
      byVariant.set(key, plan);
    }
  }
  return [...byVariant.values()];
}

/**
 * 批次级「一草稿多时间线」剪映交付服务（SPEC-10 §26.5 / §26.149）。
 *
 * - 将同一批次的多个已校验 CEP 一次性装配到同一条剪映草稿的多条时间线里，支持剪映内横向对比；
 * - 若系统剪映草稿库满足 5.9.x 可写条件且未强制便携模式，先备份 root_meta_info.json 后直写系统库；
 * - 若系统库为剪映 11.x 加密库或无 5.9.x 种子，自动安全落盘到 `<projectRoot>/exports/jianying-drafts`
 *   并使用内置 5.9.0 合规骨架，绝不触碰或污染用户高版本草稿库。
 */
export async function exportBatchJianyingDraft(
  input: ExportBatchJianyingDraftInput,
): Promise<BatchDraftExportResultDto> {
  const db = getDatabase();
  const project = db
    .prepare("SELECT id, name, root_path FROM projects WHERE id = ?")
    .get(input.projectId) as ProjectRow | undefined;
  if (!project) {
    throw new DeliveryError("project_missing", `项目不存在：${input.projectId}`, { projectId: input.projectId });
  }
  const batch = db
    .prepare("SELECT id, name FROM batches WHERE id = ? AND project_id = ?")
    .get(input.batchId, input.projectId) as { id: string; name: string } | undefined;
  if (!batch) {
    throw new DeliveryError("invalid_input", `批次不存在或不属于该项目：${input.batchId}`, { batchId: input.batchId });
  }

  const plans = pickBatchDeliverablePlans(input.projectId, input.batchId, input.editPlanIds);
  if (plans.length === 0) {
    throw new DeliveryError("invalid_state", "该批次暂无已校验（validated/locked）的 CEP 方案，请先生成并校验 CEP");
  }

  const variants = plans.map((plan) => buildNativeDraftVariant(plan, project.root_path));
  const fingerprintSeed = plans
    .map((plan) => `${plan.id}:${plan.planVersion}:${plan.specSha256}`)
    .sort()
    .join("|");
  const sourceFingerprint = createHash("sha256").update(fingerprintSeed).digest("hex");

  let deliveryMode: "system_library" | "portable_bundle" = "portable_bundle";
  let modeNote = "已按用户选择输出到项目独立剪映草稿目录（未修改系统草稿库）";
  let targetDraftsDir = path.join(project.root_path, "exports", "jianying-drafts");
  let allowBundledSeed = true;

  if (!input.preferPortableBundle) {
    try {
      const systemDir = resolveJianyingDraftsDir();
      const probe = await probeDraftLibrary({
        draftsDir: systemDir,
        run: createDraftCliRunner(defaultCapcutCliPath()),
      });
      if (probe.ok) {
        deliveryMode = "system_library";
        modeNote = `本机剪映 5.9.x 草稿库体检通过，已直写系统草稿库（${systemDir}）`;
        targetDraftsDir = systemDir;
        allowBundledSeed = false;
      } else {
        modeNote = `本机系统草稿库暂不可直写（${summarizeDraftLibrary(probe)}），已安全降级为项目独立多时间线草稿包，未修改系统草稿库`;
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      modeNote = `无法访问系统草稿库（${reason}），已安全降级为项目独立多时间线草稿包`;
    }
  }

  const result = await createNativeJianyingDrafts({
    projectId: input.projectId,
    projectName: `${project.name}-${batch.name}`,
    workflowRunId: `batch-draft:${input.batchId}`,
    sourceFingerprint,
    variants,
    signal: new AbortController().signal,
    draftsDir: targetDraftsDir,
    allowBundledSeed,
  });

  return {
    batchId: input.batchId,
    deliveryMode,
    modeNote,
    draftName: result.multiTimeline.draftName,
    draftPath: result.multiTimeline.draftPath,
    mainTimelineId: result.multiTimeline.mainTimelineId,
    timelineCount: result.multiTimeline.timelineCount,
    planIds: plans.map((plan) => plan.id),
    capcutCliVersion: result.adapterVersion,
    estimatedMediaCopyBytes: result.estimatedMediaCopyBytes,
    lintExitCode: result.drafts[0]?.lintExitCode ?? 0,
    timelines: result.drafts.map((draft) => ({
      timelineId: draft.timelineId,
      timelineName: draft.timelineName,
      variantId: draft.variantId,
    })),
    checksPassed: result.checks.filter((check) => check.passed).length,
    checksTotal: result.checks.length,
    warnings: [...new Set(result.drafts.flatMap((draft) => draft.warnings))],
  };
}
