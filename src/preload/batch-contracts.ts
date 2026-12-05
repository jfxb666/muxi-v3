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
