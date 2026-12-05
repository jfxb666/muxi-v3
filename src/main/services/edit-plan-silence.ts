import path from "node:path";
import type { CepSpec } from "../edit-plan/schemas";
import type { SnapChange, SnapResult } from "../edit-plan/audio-snap";
import { snapSpecToSilence, type SilenceRange } from "../edit-plan/audio-snap";
import { getEditPlan } from "./edit-plan-service";
import { getProjectById } from "./project-service";
import { detectSilence } from "../media/silence-probe";

/**
 * 音频落点吸附（SPEC §26.7）：旧版 `audio-snap` 阶段的等价物。
 *
 * 只产出建议，不写库——吸附会改段时长，而批次有 2–8 分钟的预算窗口，
 * 悄悄改时长可能把一条本来合法的计划变成超预算（这是 SPEC §25.8 的坑）。
 * 所以调用方拿到的是「如果按这个吸，会变成什么样」。
 */

export type SilenceDetector = (filePath: string, signal?: AbortSignal) => Promise<SilenceRange[]>;

export interface SnapEditPlanResult {
  editPlanId: string;
  /** 吸附后的 spec（未落库）。 */
  spec: CepSpec;
  changes: SnapChange[];
  skipped: SnapResult["skipped"];
  expectedDurationMs: number;
  /** 探测过的素材数（没有音轨/读不到的不算）。 */
  probedAssets: number;
}

export interface SnapEditPlanInput {
  editPlanId: string;
  toleranceMs?: number;
  minSegmentMs?: number;
  signal?: AbortSignal;
  /** 测试用替身；生产走 `detectSilence`。 */
  detect?: SilenceDetector;
}

export async function snapEditPlanToSilence(input: SnapEditPlanInput): Promise<SnapEditPlanResult> {
  const plan = readPlan(input.editPlanId);
  if (plan.status === "superseded") throw new Error("交付计划已被新版本取代，请按最新版本操作");

  const detect = input.detect ?? ((filePath, signal) => detectSilence(filePath, { signal }));
  const rootPath = projectRootPath(plan.projectId);

  const used = new Set(plan.spec.segments.map((segment) => segment.assetId));
  const silences: Record<string, SilenceRange[]> = {};
  let probedAssets = 0;
  for (const source of plan.spec.sources) {
    if (!used.has(source.assetId)) continue;
    if (!source.hasAudio) continue;
    const absolute = path.resolve(rootPath, source.relPath);
    const found = await detect(absolute, input.signal);
    if (found.length > 0) silences[source.assetId] = found;
    probedAssets += 1;
  }

  const result = snapSpecToSilence(plan.spec, silences, {
    toleranceMs: input.toleranceMs,
    minSegmentMs: input.minSegmentMs,
  });
  const expectedDurationMs = result.spec.segments.reduce(
    (total, segment) => total + Math.round((segment.srcOutMs - segment.srcInMs) / (segment.speed ?? 1)),
    0,
  ) + (result.spec.outro?.durationMs ?? 0);

  return {
    editPlanId: plan.id,
    spec: result.spec,
    changes: result.changes,
    skipped: result.skipped,
    expectedDurationMs,
    probedAssets,
  };
}

function readPlan(editPlanId: string): NonNullable<ReturnType<typeof getEditPlan>> {
  try {
    return getEditPlan(editPlanId);
  } catch {
    // getEditPlan 对不存在的计划直接抛错；这里换成一句用户能看懂的话。
    throw new Error("交付计划不存在");
  }
}

function projectRootPath(projectId: string): string {
  const project = getProjectById(projectId);
  if (!project) throw new Error("项目不存在");
  return project.root_path;
}
