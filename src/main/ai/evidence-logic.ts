export type CandidateEvidenceStatus =
  | "verified"
  | "scene_supported"
  | "transcript_supported"
  | "visual_supported"
  | "inferred"
  | "manual"
  | "human_verified"
  // SPEC-09 连续成片：中间整集段来自原片本身，不是模型推断的高光，因此不需要候选证据。
  | "continuous";

export const AUTO_RENDER_ALLOWED_STATUSES: CandidateEvidenceStatus[] = [
  "verified",
  "scene_supported",
  "transcript_supported",
  "visual_supported",
  "manual",
  "human_verified",
  "continuous",
];

export interface SceneRef {
  index: number;
  id: string;
  startMs: number;
  endMs: number;
}

export interface EvidenceClassification {
  status: "verified" | "inferred";
  evidenceIds: string[];
  issues: string[];
}

export function isAutoRenderEligible(status: string): boolean {
  return AUTO_RENDER_ALLOWED_STATUSES.includes(status as CandidateEvidenceStatus);
}

export function assertVariantEvidenceReady(statuses: string[]): void {
  if (statuses.length === 0) throw new Error("方案没有片段");
  const blocked = statuses.filter((status) => !isAutoRenderEligible(status));
  if (blocked.length > 0) {
    throw new Error(`方案包含 ${blocked.length} 段无证据候选（模型推断），已阻止自动渲染；请先人工核实或重新分析`);
  }
}

function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

export function classifyCandidateEvidence(
  sceneIds: number[],
  scenes: SceneRef[],
  startMs: number,
  endMs: number,
  minOverlapMs = 200
): EvidenceClassification {
  const uniqueIds = Array.from(new Set(sceneIds));
  if (uniqueIds.length === 0) {
    return {
      status: "inferred",
      evidenceIds: [],
      issues: ["模型推断：未引用任何本地场景证据，需人工核实"],
    };
  }

  const byIndex = new Map(scenes.map((scene) => [scene.index, scene]));
  const invalidIds = uniqueIds.filter((id) => !byIndex.has(id));
  if (invalidIds.length > 0) {
    return {
      status: "inferred",
      evidenceIds: [],
      issues: [`模型推断：引用了不存在的场景编号 ${invalidIds.join(", ")}`],
    };
  }

  const referenced = uniqueIds.map((id) => byIndex.get(id)!);
  const overlapping = referenced.filter(
    (scene) => overlapMs(startMs, endMs, scene.startMs, scene.endMs) >= minOverlapMs
  );
  if (overlapping.length === 0) {
    return {
      status: "inferred",
      evidenceIds: [],
      issues: ["模型推断：引用的场景与候选时间码不重叠，证据无效"],
    };
  }

  return {
    status: "verified",
    evidenceIds: overlapping.map((scene) => scene.id),
    issues: [],
  };
}
