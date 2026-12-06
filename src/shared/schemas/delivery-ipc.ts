import type { FailureDraftFacts } from "../draft-failure";
/**
 * 交付错误码：主进程抛、渲染层用它选文案，所以放在 shared。
 *
 * 放在这里而不是 `src/main/edit-plan/errors.ts`，是为了让渲染层的文案表能写成
 * `Record<DeliveryErrorCode, …>`——新增一个码而忘了写文案时，tsc 直接报错，
 * 而不是悄悄落到「交付失败」的兜底文案上（这个坑踩过一次：
 * `capcut_unsupported_library` 加了两轮，面板还显示通用失败）。
 */
export const DELIVERY_ERROR_CODES = [
  "spec_invalid",
  "unsupported_schema",
  "source_missing",
  "source_hash_mismatch",
  "budget_exceeded",
  "ffmpeg_exit",
  "io_transient",
  "disk_full",
  "capcut_spawn_failed",
  "capcut_lint_failed",
  "capcut_structure_failed",
  "stale_reclaim_list",
  "capcut_unsupported_library",
  "recovered_interrupted",
  "qa_failed",
  "qa_timeout",
  "locked_plan_immutable",
  "not_retryable",
  "attempts_exhausted",
  "plan_not_found",
  "delivery_not_found",
  "invalid_state",
  "invalid_input",
  "preflight_failed",
  "preflight_needs_ack",
  "preflight_stale",
  "job_version_drift",
  "project_missing",
  "draft_name_invalid",
  "internal_error",
] as const;

export type DeliveryErrorCode = (typeof DELIVERY_ERROR_CODES)[number];;

/**
 * CEP / 双交付的**跨进程线协议类型**（SPEC-10 §15）。
 *
 * 为什么单独一份：主进程里 `EditPlanView` / `DeliveryJobView` 是服务实现类型，渲染层看不到它；
 * 而 preload 之前把返回值写成 `Promise<unknown>`，于是面板只能手写 `as` 断言，改一个字段
 * 两边都不报错——这正是"能跑但脆"的典型。这里把**线上形状**集中定义，主进程侧用
 * `tests/delivery-ipc-types.test.ts` 的类型断言锁住"服务类型可赋给 DTO"，任何一侧漂移都会编译失败。
 *
 * 只放 JSON 可序列化的结构：IPC 走 structured clone，函数、Date、Map 都过不来。
 */

export type DeliveryTargetDto = "mp4" | "jianying";
export type DeliveryStatusDto = "queued" | "running" | "verifying" | "succeeded" | "failed" | "cancelled";
export type DeliveryModeDto = "ensure" | "recreate";
export type PlanStatusDto = "draft" | "validated" | "rejected" | "locked" | "superseded";

/** 吸附建议的入参（§26.7）：只算建议，不写库。 */
export interface EditPlanSnapInput {
  editPlanId: string;
  toleranceMs?: number;
  minSegmentMs?: number;
}

export interface SnapChangeDto {
  segmentIndex: number;
  edge: "in" | "out";
  fromMs: number;
  toMs: number;
  deltaMs: number;
  silence: { startMs: number; endMs: number };
}

export interface SnapSkipDto {
  segmentIndex: number;
  edge: "in" | "out";
  reason: string;
}

export interface SnapEditPlanResultDto {
  editPlanId: string;
  /** 吸附后的 spec（未落库），界面只用来展示差别。 */
  spec: Record<string, unknown>;
  changes: SnapChangeDto[];
  skipped: SnapSkipDto[];
  expectedDurationMs: number;
  probedAssets: number;
}

/** 交付类 IPC 统一信封：与既有 `{ok,data}` / `{ok:false,error}` 兼容，额外带机器可读的 code。 */
export type DeliveryEnvelope<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: string;
      code: string;
      message: string;
      retryable: boolean;
      details?: Record<string, unknown>;
    };

export interface PlanCheckDto {
  id: string;
  level: string;
  status: string;
  message: string;
  evidence?: Record<string, unknown>;
}

export interface DeliveryCheckDto {
  id: string;
  level: string;
  status: string;
  message: string;
  evidence?: Record<string, unknown>;
}

export interface EditPlanViewDto {
  id: string;
  projectId: string;
  batchId: string | null;
  variantId: string | null;
  schemaVersion: number;
  planVersion: number;
  specSha256: string;
  expectedDurationMs: number;
  status: PlanStatusDto;
  /** CEP 信封与正文原样透传，渲染层只读展示，不参与计算。 */
  envelope: Record<string, unknown>;
  spec: Record<string, unknown>;
  checks: PlanCheckDto[];
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  supersedesPlanId: string | null;
  /** 链头：没有任何行取代它。列表平铺时靠它区分「当前版本」与「历史」。 */
  isHead: boolean;
}

/**
 * 批量交付（§25.132）：一次起多条计划。
 *
 * `expectedSpecSha256` 是前端展示每一行时看到的版本指纹；服务端逐条核对，
 * 对不上的那条不启动并报 `preflight_stale`，其余照常。
 */
export interface DeliveryStartManyInput {
  editPlanIds: string[];
  /** 必填：每条计划的版本指纹（§25.133）。 */
  expectedSpecSha256: Record<string, string>;
  targets?: DeliveryTargetDto[];
  mode?: DeliveryModeDto;
  acknowledgeWarnings?: boolean;
}

/** 开始交付的返回：两条目标各自的任务行，以及复用/重排的 id（§25.158）。 */
export interface DeliveryStartResultDto {
  jobs: DeliveryJobViewDto[];
  reused: string[];
  revived: string[];
}

/** 批量生成 CEP 的结果：成功的、因状态跳过、因素材问题失败。 */
export interface BatchPlanSkipDto {
  variantId: string;
  reason: "already_planned" | "variant_not_ready";
  detail: string;
}

export interface BatchPlanFailureDto {
  variantId: string;
  code: string;
  message: string;
}

export interface EditPlanFromBatchResultDto {
  created: EditPlanViewDto[];
  skipped: BatchPlanSkipDto[];
  failed: BatchPlanFailureDto[];
}

/** 导出诊断包只回路径（内容在文件里，不进 IPC）。 */
export interface DeliveryExportResultDto {
  path: string;
}

/** 批次内「可交付方案」的磁盘足迹（SPEC §26.11）：用来给「一草稿多时间线」的取舍提供数字。 */
export interface DraftFootprintDto {
  batchId: string;
  plans: number;
  currentDrafts: number;
  mergedDrafts: number;
  currentMediaBytes: number;
  mergedMediaBytes: number;
  savedBytes: number;
  savedRatio: number;
  sharingRatio: number;
  missingSizeAssets: number;
  empty: boolean;
  /** 合并草稿后要面对几条时间线（§26.85）。 */
  timelines: { timelines: number; totalMs: number; longestMs: number; shortestMs: number };
}

export interface DeliveryStartManyResultDto {
  started: Array<{ editPlanId: string; jobIds: string[] }>;
  failed: Array<{ editPlanId: string; code: string; message: string }>;
}

/** 批量重试时被跳过的原因（服务端与界面共用，避免枚举各写一份）。 */
export type DeliveryRetrySkipReason =
  | "attempts_exhausted"
  | "not_retryable"
  | "plan_changed"
  /** 环境项没解决：重试只会得到同一个错（§26.30）。 */
  | "blocked_by_environment";

export interface DeliveryRetryFailedResultDto {
  retried: string[];
  skipped: Array<{ jobId: string; reason: DeliveryRetrySkipReason }>;
}

export interface DeliveryJobViewDto {
  id: string;
  projectId: string;
  editPlanId: string;
  target: DeliveryTargetDto;
  status: DeliveryStatusDto;
  mode: DeliveryModeDto;
  attempt: number;
  maxAttempts: number;
  deliveryKey: string;
  specSha256: string;
  profileVersion: number;
  renderJobId: string | null;
  draftExportId: string | null;
  checks: DeliveryCheckDto[];
  facts: Record<string, unknown> | null;
  error: { code: string; message: string; retryable: boolean } | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progress: { stage: string; percent: number | null; at: string } | null;
  /** 端口耗时与一致性检查耗时；没有终态事件时为 null。 */
  timings: { portMs: number; qaMs: number } | null;
  /** 最近一次心跳；只对 running/verifying 有意义（SPEC-10 §25.104）。 */
  heartbeatAt: string | null;
  /** 这条任务属于计划的哪一版，以及那一版现在还是不是链头（`null` = 计划行已不在）。 */
  planVersion: number | null;
  planIsHead: boolean | null;
}

export interface DeliveryAggregateDto {
  editPlanId: string;
  overall: string;
  /** 两条轨道各自的状态（aggregateDelivery 的真实返回）。 */
  mp4: DeliveryStatusDto | null;
  jianying: DeliveryStatusDto | null;
  /** 真实任务行（含 checks/facts/error/进度），UI 用它画卡片。 */
  jobs: DeliveryJobViewDto[];
}

export interface CreateEditPlanFromVariantResultDto {
  plan: EditPlanViewDto;
  warnings: string[];
}
export interface EditPlanListDto {
  plans: EditPlanViewDto[];
  total: number;
}

export interface DiffSegmentRefDto {
  index: number;
  assetId: string;
  srcInMs: number;
  srcOutMs: number;
  role: string;
  audioMode: string;
}

export interface ChangedSegmentDto {
  leftIndex: number;
  rightIndex: number;
  fields: string[];
}

export interface EditPlanDiffDto {
  left: { planId: string; planVersion: number; expectedDurationMs: number; specSha256: string };
  right: { planId: string; planVersion: number; expectedDurationMs: number; specSha256: string };
  identicalContent: boolean;
  duration: { leftMs: number; rightMs: number; deltaMs: number };
  segments: {
    added: DiffSegmentRefDto[];
    removed: DiffSegmentRefDto[];
    changed: ChangedSegmentDto[];
    reordered: boolean;
    unchanged: number;
  };
  styleChanged: boolean;
  deliveryChanged: boolean;
}

export interface PlanChainEntryDto {
  planId: string;
  planVersion: number;
  status: string;
  expectedDurationMs: number;
  createdAt: string;
  supersedesPlanId: string | null;
  isHead: boolean;
}

export interface PlanChainDto {
  plans: PlanChainEntryDto[];
}

/** 磁盘占用（SPEC-10 §25.115）：只扫、不删，有界扫描。 */
export interface DiskUsageAreaDto {
  path: string;
  bytes: number;
  files: number;
  missing: boolean;
}

export interface DiskUsageReportDto {
  projectId: string;
  renders: DiskUsageAreaDto;
  drafts: DiskUsageAreaDto & { drafts: number };
  databaseBytes: number;
  totalBytes: number;
  warnings: string[];
  at: string;
}

/** 可清理清单（SPEC-10 §25.116）：只报无引用项，不实现删除。 */
export interface ReclaimItemDto {
  kind: "draft" | "render";
  path: string;
  bytes: number;
  reason: string;
}

export interface ReclaimReportDto {
  projectId: string;
  items: ReclaimItemDto[];
  /** 清单指纹；执行清理时原样带回。 */
  token: string;
  totalBytes: number;
  referenced: number;
  warnings: string[];
  at: string;
}

export interface ReclaimRecordDto {
  id: string;
  projectId: string;
  /** 执行这次删除的操作系统账户与主机（主进程取，渲染层无法伪造）。 */
  requestedBy: string;
  listToken: string;
  removedCount: number;
  removedBytes: number;
  removed: Array<{ path: string; bytes: number }>;
  refused: Array<{ path: string; reason: string }>;
  createdAt: string;
}

export interface ReclaimHistoryDto {
  projectId: string;
  records: ReclaimRecordDto[];
}

export interface ReclaimRunResultDto {
  projectId: string;
  removed: Array<{ path: string; bytes: number }>;
  removedBytes: number;
  refused: Array<{ path: string; reason: string }>;
  at: string;
}

export interface PreflightCheckDto {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  message: string;
  evidence?: Record<string, unknown>;
}

export interface PreflightResultDto {
  editPlanId: string;
  ready: boolean;
  estimatedBytes: number;
  checks: PreflightCheckDto[];
  checkedAt: string;
}

/** 失败诊断包（SPEC-10 §25.19）：只读聚合，供用户导出后附带报障。 */
export interface DeliveryInconsistencyDto {
  kind: string;
  jobId: string;
  editPlanId: string;
  target: string;
  detail: string;
  /** 这一条指向的磁盘位置；没有就是 undefined（§26.72）。 */
  path?: string;
  /** 占用字节数与文件数（只有草稿目录能算，§26.73）。 */
  bytes?: number;
  files?: number;
}

/** 交付历史统计：取消不进分母，样本不足时 `successRate` 为 null。 */
/** 环境健康快照：`unknown` 表示本次会话还没查过，不等于正常。 */
export interface EnvironmentHealthDto {
  state: "unknown" | "ready" | "blocked" | "stale";
  checkedAt: string | null;
  ageMinutes: number | null;
  ready: boolean | null;
  fails: Array<{ id: string; message: string }>;
  warns: Array<{ id: string; message: string }>;
}

/** 时间窗口内的同一套口径（SPEC-10 §25.109）。 */
/** 一条计划的交付足迹（SPEC-10 §25.111）。 */
export interface PlanDeliveryCountDto {
  planId: string;
  total: number;
  succeeded: number;
  failed: number;
  currentVersion: number;
  lastStatus: string | null;
  lastAt: string | null;
}

export interface DeliveryStatsWindowDto {
  days: number;
  total: number;
  decided: number;
  successRate: number | null;
}

export interface DeliveryStatsDto {
  total: number;
  byStatus: Record<string, number>;
  decided: number;
  successRate: number | null;
  medianPortMs: number | null;
  /** 请求的窗口天数；没请求窗口时为 null。 */
  windowDays: number | null;
  /** 窗口内的数字；与总量同一套口径，便于「最近 vs 全部」对照。 */
  window: DeliveryStatsWindowDto | null;
}

/**
 * 交付面板的一次性快照（SPEC-10 §25.107）。
 *
 * 轮询路径用它代替四个独立接口：同一屏上的数字必须来自同一时刻，
 * 否则会看到「MP4 还在跑、队列里那条已成功」这种自相矛盾。
 */
export interface DeliveryOverviewDto {
  projectId: string;
  editPlanId: string | null;
  /** 选中计划的聚合；计划不存在或未选中时为 null，队列与健康仍然有效。 */
  aggregate: DeliveryAggregateDto | null;
  stats: DeliveryStatsDto;
  health: EnvironmentHealthDto;
  queue: DeliveryJobViewDto[];
  at: string;
}

/** 历史耗时基准：诊断包与任务卡共用同一个形状。 */
export interface TimingBaselineDto {
  samples: number;
  medianPortMs: number | null;
  medianQaMs: number | null;
  sufficient: boolean;
}

export interface DeliveryAuditDto {
  checked: number;
  /** 参与素材存在性检查的可交付计划数；旧调用方看不到这个字段时为 undefined。 */
  plansChecked?: number;
  /** 参与「孤儿草稿」检查的草稿行数（§26.49）。 */
  draftsChecked?: number;
  /** 参与「成片文件还在不在」检查的任务数（§26.50）。 */
  rendersChecked?: number;
  /** 没登记的片尾/模板绑定明细（§26.84）。 */
  overlayIssues?: Array<{ kind: "outro" | "template"; name: string; path: string }>;
  /** 片尾/模板绑定的素材登记情况（§26.83）。 */
  overlays?: { outroBindings: number; outroUnregistered: number; templateBindings: number; templateUnregistered: number };
  /** 待定口径的实测：片尾占比与模板缺口（§26.82）。 */
  policy?: { plans: number; withOutro: number; outroMs: number; outroOnMainMs: number; templateShort: number; templateGapMs: number };
  /** 失败草稿残留合计（字节，§26.71）。 */
  failedDraftBytes?: number;
  /** 体量被上限截断：`failedDraftBytes` 只是「至少这么多」。 */
  failedDraftTruncated?: boolean;
  /** 旧版本草稿目录合计（字节，§26.73）。 */
  orphanDraftBytes?: number;
  /** 旧版本成片合计（字节，§26.75）。 */
  orphanMp4Bytes?: number;
  issues: DeliveryInconsistencyDto[];
}

export interface DeliveryFingerprintItemDto {
  id: string;
  status: string;
  message: string;
  expected?: string;
  actual?: string;
}

export interface DeliveryFingerprintDto {
  status: string;
  items: DeliveryFingerprintItemDto[];
}

export interface DeliveryDiagnosticsDto {
  schemaVersion: 1;
  generatedAt: string;
  app: { version: string; platform: string; arch: string; capcutCliVersion: string | null };
  /** 交付指纹核对（§25.126）：任务、计划、可重算结果三者的一致性。 */
  fingerprint: DeliveryFingerprintDto;
  plan: {
    id: string;
    planVersion: number;
    status: string;
    specSha256: string;
    expectedDurationMs: number;
    variantId: string | null;
    batchId: string | null;
  };
  job: {
    id: string;
    target: string;
    status: string;
    mode: string;
    attempt: number;
    maxAttempts: number;
    deliveryKey: string;
    errorCode: string | null;
    errorMessage: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    renderJobId: string | null;
    draftExportId: string | null;
    facts: unknown;
    lastStage: string | null;
  };
  /** 失败任务通常没有 checks（失败发生在端口执行阶段，check 尚未产生）。 */
  checks: unknown[];
  /**
   * `seq` 是事件的写入顺序（SQLite rowid）。同一次交付里多条事件常常同毫秒，
   * `at` 分不出先后，序列号才能。展示层按 `seq` 排，并按它显示「第 N 步」。
   */
  events: Array<{ seq: number; kind: string; at: string; payload: unknown }>;
  /** 同一项目的数据自洽审计：「这条为什么失败」之外，还要能回答「这条数据本身对不对」。 */
  audit: DeliveryAuditDto;
  /** 同项目同目标的历史耗时基准；`sufficient: false` 表示样本不足，不要拿它下结论。 */
  baseline: { samples: number; medianPortMs: number | null; medianQaMs: number | null; sufficient: boolean };
  /** 本次失败归到哪个环境检查项（错误码 → 检查项的单一来源在 `shared/delivery-environment.ts`）。 */
  environment: { id: string; label: string } | null;
  /**
   * 这个项目最近的清理记录（§25.137）。
   *
   * 成片/草稿「不见了」的失败，最常见的原因不是渲染出错，而是有人刚清理过目录。
   * 诊断包里不提这件事，用户就会顺着错误码往编码器方向查。
   */
  reclaim: {
    records: Array<{
      id: string;
      requestedBy: string;
      removedCount: number;
      removedBytes: number;
      createdAt: string;
    }>;
    lastAt: string | null;
  };
  /** 一句话摘要 + 下一步（§26.68）。 */
  summary: import("../diagnostics-summary").DiagnosticsSummary;
  /**
   * 失败时那份草稿的现场（§26.67）：几轨、各多少条、与计划要求差哪条。
   * 只在端口失败且失败详情里带草稿时出现；`gap` 是「少了 template 轨」这类结论。
   */
  failureDraft: (FailureDraftFacts & { gap: string | null }) | null;
  /** 本项目最近一次预检结论；`unknown` 表示没查过，不等于正常。 */
  lastPreflight: EnvironmentHealthDto | null;
}

/** 版本链上的一次交付（SPEC-10 §25.142）。 */
export interface DeliveryChainEntryDto {
  planId: string;
  planVersion: number;
  target: "mp4" | "jianying";
  status: string;
  attempt: number;
  startedAt: string;
  finishedAt: string | null;
  errorCode: string | null;
}

export interface DeliveryChainHistoryDto {
  variantId: string | null;
  /** 出现在返回页里的版本号，升序。 */
  versions: number[];
  /** 最近在前。 */
  entries: DeliveryChainEntryDto[];
}

/** 批次级「一草稿多时间线」剪映交付结果（SPEC-10 §26.5 / §26.149）。 */
export interface BatchDraftExportResultDto {
  batchId: string;
  deliveryMode: "system_library" | "portable_bundle";
  modeNote: string;
  draftName: string;
  draftPath: string;
  mainTimelineId: string;
  timelineCount: number;
  planIds: string[];
  capcutCliVersion: string;
  estimatedMediaCopyBytes: number;
  lintExitCode: number;
  timelines: Array<{ timelineId: string; timelineName: string; variantId: string }>;
  checksPassed: number;
  checksTotal: number;
  warnings: string[];
}
