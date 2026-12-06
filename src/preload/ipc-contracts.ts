/**
 * 交付类 IPC 的**入参**契约。
 *
 * 放在 src/preload 而不是 src/shared：preload 的 tsconfig rootDir 是 src/preload，
 * 引用该目录之外的文件会触发 TS6059，而这份契约恰恰需要被 preload 引用。
 *
 * 之前每个入参形状都在三处各写一遍：preload 的内联类型、global.d.ts 的内联类型、
 * 主进程 register-delivery-ipc.ts 里的 zod schema。三处不一致时编译器不会说话，
 * 只会表现为「界面上传了、主进程收不到」——第 52 轮的 `preflight` 就是这样丢的。
 *
 * 现在 preload 与 global.d.ts 都用这里的类型；主进程的 zod schema 通过
 * `z.input<typeof schema>` 与它们做编译期比对（见 register-delivery-ipc.ts 末尾），
 * 于是「多传一个字段」会在 tsc 阶段就报错，而不是被 zod 静默丢掉。
 *
 * 这个文件**刻意不 import delivery-ipc.ts**：preload 的 tsconfig rootDir 是 src/preload，
 * 引用 src/shared/schemas 下带 import 的模块会触发 TS6059。所以目标/状态两个联合类型
 * 在这里重述一份，并由 tests/delivery-ipc-input.test.ts 与主进程 zod schema 做编译期比对
 * 来保证不会漂。
 */

export type DeliveryTargetInput = "mp4" | "jianying";
export type DeliveryStatusInput = "queued" | "running" | "verifying" | "succeeded" | "failed" | "cancelled";

export interface EditPlanSnapInput {
  editPlanId: string;
  toleranceMs?: number;
  minSegmentMs?: number;
}

export interface EditPlanRefInput {
  editPlanId: string;
}

export interface EditPlanCreateInput {
  projectId: string;
  batchId?: string | null;
  variantId?: string | null;
  spec: unknown;
  createdBy: string;
}

export interface EditPlanListInput {
  projectId: string;
  variantId?: string | null;
  limit?: number;
  offset?: number;
}

export interface EditPlanRegenerateInput {
  editPlanId: string;
  createdBy: string;
}

export interface EditPlanDiffInput {
  leftPlanId: string;
  rightPlanId: string;
}

export interface ReviseSegmentInputDto {
  assetId: string;
  srcInMs: number;
  srcOutMs: number;
  role?: "hook" | "body" | "ending" | "outro";
  audioMode?: "source" | "mute";
}

export interface EditPlanReviseInput {
  editPlanId: string;
  segments: ReviseSegmentInputDto[];
  createdBy: string;
}

export interface EditPlanSupersedeInput {
  editPlanId: string;
  spec: unknown;
  createdBy: string;
}

export interface EditPlanFromBatchInput {
  batchId: string;
  createdBy: string;
}

export interface EditPlanFromVariantInput {
  variantId: string;
  createdBy: string;
  supersedesPlanId?: string | null;
  burnCaptions?: boolean;
}

export interface DeliveryPreflightInput {
  editPlanId: string;
  targets?: DeliveryTargetInput[];
}

export interface DeliveryStartInput {
  editPlanId: string;
  targets?: DeliveryTargetInput[];
  mode?: "ensure" | "recreate";
  /** 用户看过预检提醒后仍要开始；不传则遇到 warn 直接拒绝。 */
  acknowledgeWarnings?: boolean;
}

/** 批量交付（§25.132）：一次起多条计划，逐条核对版本指纹。 */
/** 批次足迹入参（§26.11）：只读，用来给「一草稿多时间线」的取舍提供数字。 */
export interface DeliveryFootprintInput {
  batchId: string;
}

/** 批次级一草稿多时间线导出入参（§26.5 / §26.149）。 */
export interface DeliveryExportBatchDraftInput {
  projectId: string;
  batchId: string;
  editPlanIds?: string[];
  preferPortableBundle?: boolean;
}

export interface DeliveryStartManyInput {
  editPlanIds: string[];
  /** 必填：每条计划的版本指纹（§25.133）。 */
  expectedSpecSha256: Record<string, string>;
  targets?: DeliveryTargetInput[];
  mode?: "ensure" | "recreate";
  acknowledgeWarnings?: boolean;
}

export interface DeliveryGetInput {
  jobId: string;
}

export interface DeliveryListInput {
  projectId: string;
  editPlanId?: string | null;
  statuses?: DeliveryStatusInput[];
  targets?: DeliveryTargetInput[];
  limit?: number;
}

export interface DeliveryAggregateInput {
  editPlanId: string;
}

export interface DeliveryCancelInput {
  jobId: string;
}

export interface DeliveryRetryInput {
  jobId: string;
}

export interface DeliveryRetryFailedInput {
  /** 被环境挡住的错误码：服务端据此跳过，不白重跑（§26.30）。 */
  skipCodes?: string[];
  projectId: string;
  editPlanId?: string | null;
}

export interface DeliveryDiagnoseInput {
  jobId: string;
}

export interface DeliveryExportDiagnosticsInput {
  jobId: string;
}

/** 交付数据自洽审计：只读，可按项目缩小范围。 */
export interface DeliveryOverviewInput {
  projectId: string;
  editPlanId?: string | null;
  queueLimit?: number;
}

export interface DeliveryHealthInput {
  projectId: string;
}

/** 扫描可清理项。 */
export interface DeliveryReclaimablesInput {
  projectId: string;
}

/** 清理审计：最近若干次清理。 */
export interface DeliveryReclaimHistoryInput {
  projectId: string;
  limit?: number;
}

/** 执行清理：token 来自上一次扫描，paths 是用户逐项勾选的路径。 */
export interface DeliveryReclaimInput {
  projectId: string;
  token: string;
  paths: string[];
  /** 归因（§25.136）：留空则由主进程按系统账户与主机名补齐。 */
  requestedBy?: string;
}

export interface DeliveryDiskUsageInput {
  projectId: string;
}

export interface DeliveryPlanHistoryInput {
  projectId: string;
  editPlanIds?: string[];
}

export interface DeliveryChainHistoryInput {
  editPlanId: string;
  limit?: number;
}

export interface DeliveryStatsInput {
  projectId: string;
  editPlanId?: string | null;
  target?: "mp4" | "jianying";
  /** 只看最近 N 天（按 created_at）；给了才返回 window。 */
  sinceDays?: number;
}

export interface DeliveryBaselineInput {
  projectId: string;
  target: "mp4" | "jianying";
}

export interface DeliveryAuditInput {
  projectId?: string;
}
