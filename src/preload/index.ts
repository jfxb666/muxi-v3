import { contextBridge, ipcRenderer } from "electron";
import type {
  DeliveryAggregateInput, DeliveryAuditInput, DeliveryBaselineInput, DeliveryHealthInput, DeliveryOverviewInput, DeliveryStatsInput,
  DeliveryReclaimHistoryInput, DeliveryReclaimInput, DeliveryReclaimablesInput, DeliveryDiskUsageInput, DeliveryPlanHistoryInput, DeliveryChainHistoryInput, DeliveryCancelInput, DeliveryDiagnoseInput, DeliveryExportDiagnosticsInput,
  DeliveryGetInput, DeliveryListInput, DeliveryPreflightInput, DeliveryRetryFailedInput,
  DeliveryRetryInput, DeliveryStartInput, DeliveryStartManyInput, EditPlanCreateInput, EditPlanDiffInput,
  EditPlanFromBatchInput, EditPlanFromVariantInput, EditPlanListInput, EditPlanRefInput, EditPlanRegenerateInput,
  EditPlanReviseInput, EditPlanSupersedeInput,
} from "./ipc-contracts";
import type {
  ProjectApplyRelocationInput, ProjectCreateInput, ProjectDeleteInput, ProjectIdInput,
  ProjectRelinkInput, ProjectRelocationPlanInput, ProjectRenameInput,
} from "./project-contracts";

type IpcResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export interface WorkflowRenderContextInput {
  runId: string;
  stageId: string;
  idempotencyKey?: string;
}

/**
 * 交付类 IPC 的信封比通用 `{ok,data}` 多带 `code` / `retryable`。
 *
 * 这里只声明形状、不 import `src/shared`：`tsconfig.preload.json` 的 rootDir 是 `src/preload`，
 * 跨目录 import 会让 `tsc -p tsconfig.preload.json` 直接 TS6059 失败。渲染层看到的类型来自
 * `src/renderer/src/types/global.d.ts`（那里用 shared DTO 完整声明），preload 侧保持结构即可。
 */
type DeliveryEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> };

function invokeDelivery(channel: string, payload?: unknown): Promise<DeliveryEnvelope<unknown>> {
  return ipcRenderer.invoke(channel, payload) as Promise<DeliveryEnvelope<unknown>>;
}
function invoke<T>(channel: string, payload?: unknown): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, payload);
}

const api = {
  projects: {
    list: () => invoke("muxi:projects:list"),
    overviews: () => invoke("muxi:projects:overviews"),
    create: (input: ProjectCreateInput) => invoke("muxi:projects:create", input),
    get: (input: ProjectIdInput) => invoke("muxi:projects:get", input),
    rename: (input: ProjectRenameInput) => invoke("muxi:projects:rename", input),
    relinkRoot: (input: ProjectRelinkInput) => invoke("muxi:projects:relinkRoot", input),
    planRelocation: (input: ProjectRelocationPlanInput) => invoke("muxi:projects:planRelocation", input),
    applyRelocation: (input: ProjectApplyRelocationInput) => invoke("muxi:projects:applyRelocation", input),
    delete: (input: ProjectDeleteInput) => invoke("muxi:projects:delete", input),
    createSample: () => invoke("muxi:projects:createSample"),
  },
  assets: {
    import: (input: { projectId: string; filePath: string }) => invoke("muxi:assets:import", input),
    list: (input: { projectId: string }) => invoke("muxi:assets:list", input),
    remove: (input: { assetId: string }) => invoke("muxi:assets:remove", input),
    recheck: (input: { assetId: string }) => invoke("muxi:assets:recheck", input),
  },
  scan: {
    start: (input: { projectId: string; mode?: "incremental" | "full" }) => invoke("muxi:scan:start", input),
    status: (input: { scanId: string }) => invoke("muxi:scan:status", input),
    latest: (input: { projectId: string }) => invoke("muxi:scan:latest", input),
    list: (input: { projectId: string }) => invoke("muxi:scan:list", input),
    cancel: (input: { scanId: string }) => invoke("muxi:scan:cancel", input),
  },
  clips: {
    create: (input: { projectId: string; assetId: string; name?: string; startMs: number; endMs: number }) =>
      invoke("muxi:clips:create", input),
    list: (input: { projectId: string }) => invoke("muxi:clips:list", input),
    updateRange: (input: { clipId: string; startMs: number; endMs: number }) => invoke("muxi:clips:updateRange", input),
    delete: (input: { clipId: string }) => invoke("muxi:clips:delete", input),
  },
  render: {
    start: (input: { clipId: string; outputDir?: string; workflow?: WorkflowRenderContextInput }) => invoke("muxi:render:start", input),
    list: (input: { projectId: string }) => invoke("muxi:render:list", input),
    get: (input: { jobId: string }) => invoke("muxi:render:get", input),
    cancel: (input: { jobId: string }) => invoke("muxi:render:cancel", input),
    pause: (input: { jobId: string }) => invoke("muxi:render:pause", input),
    resume: (input: { jobId: string }) => invoke("muxi:render:resume", input),
    retry: (input: { jobId: string }) => invoke("muxi:render:retry", input),
  },
  tasks: {
    list: (input: { projectId: string; filter?: "all" | "active" | "failed" | "done"; limit?: number }) => invoke("muxi:tasks:list", input),
    detail: (input: { taskId: string }) => invoke("muxi:tasks:detail", input),
    events: (input: { jobId: string }) => invoke("muxi:tasks:events", input),
  },
  system: {
    dbPath: () => invoke("muxi:system:dbPath"),
    toolPaths: () => invoke("muxi:system:toolPaths"),
    asrStatus: () => invoke("muxi:system:asrStatus"),
    health: () => invoke("muxi:system:health"),
    environmentCheck: () => invoke("muxi:system:environmentCheck"),
  },
  providers: {
    list: () => invoke("muxi:providers:list"),
    create: (input: {
      displayName: string; baseUrl: string; apiKey: string; defaultModel: string;
      timeoutMs?: number; maxRetries?: number;
      inputPricePerMillion?: number | null; outputPricePerMillion?: number | null;
    }) => invoke("muxi:providers:create", input),
    update: (input: {
      providerId: string; displayName?: string; baseUrl?: string; apiKey?: string; defaultModel?: string;
      timeoutMs?: number; maxRetries?: number;
      inputPricePerMillion?: number | null; outputPricePerMillion?: number | null;
    }) => invoke("muxi:providers:update", input),
    delete: (input: { providerId: string }) => invoke("muxi:providers:delete", input),
    test: (input: { providerId: string }) => invoke("muxi:providers:test", input),
    models: (input: { providerId: string; refresh?: boolean }) => invoke("muxi:providers:models", input),
    addModel: (input: { providerId: string; modelId: string; displayName?: string }) => invoke("muxi:providers:addModel", input),
    testModel: (input: { providerId: string; modelId?: string; jsonMode?: boolean; prompt?: string }) => invoke("muxi:providers:testModel", input),
    tests: (input: { providerId: string }) => invoke("muxi:providers:tests", input),
    setRole: (input: { role: string; providerId: string; model: string }) => invoke("muxi:providers:setRole", input),
    getRole: (input: { role: string }) => invoke("muxi:providers:getRole", input),
  },
  agentActivity: {
    list: (input: { limit?: number }) => invoke("muxi:agentActivity:list", input),
  },
  agentUsage: {
    summary: (input: { days?: number }) => invoke("muxi:agentUsage:summary", input),
  },
  agentActions: {
    list: (input: { projectId: string; limit?: number }) => invoke("muxi:agentAction:list", input),
    planUndo: (input: { actionId: string }) => invoke("muxi:agentAction:planUndo", input),
    applyUndo: (input: { actionId: string; confirm: string }) => invoke("muxi:agentAction:applyUndo", input),
  },
  agentMetrics: {
    summary: (input: { days?: number }) => invoke("muxi:agentMetrics:summary", input),
  },
  agentConversation: {
    get: (input: { scope: "production_portfolio" | "production_project" | "developer"; projectId?: string }) => invoke("muxi:agentConversation:get", input),
    clear: (input: { scope: "production_portfolio" | "production_project" | "developer"; projectId?: string }) => invoke("muxi:agentConversation:clear", input),
  },
  developerAgent: {
    selectWorkspace: () => invoke("muxi:developerAgent:selectWorkspace"),
    workspace: () => invoke("muxi:developerAgent:workspace"),
    chat: (input: { message: string; history?: Array<{ role: "user" | "assistant"; content: string }> }) => invoke("muxi:developerAgent:chat", input),
    getPatch: (input: { patchId: string }) => invoke("muxi:developerAgent:getPatch", input),
    discardPatch: (input: { patchId: string }) => invoke("muxi:developerAgent:discardPatch", input),
    applyPatch: (input: { patchId: string }) => invoke("muxi:developerAgent:applyPatch", input),
    runCheck: (input: { command: "typecheck" | "test" | "build" }) => invoke("muxi:developerAgent:runCheck", input),
    cancelCheck: () => invoke("muxi:developerAgent:cancelCheck"),
    audit: () => invoke("muxi:developerAgent:audit"),
  },
  ai: {
    portfolioKnowledgeSearch: (input: { query: string; limit?: number }) => invoke("muxi:ai:portfolioKnowledgeSearch", input),
    portfolioChat: (input: { message: string; history?: Array<{ role: "user" | "assistant"; content: string }> }) => invoke("muxi:ai:portfolioChat", input),
    analyze: (input: { projectId: string; assetId: string; userHint?: string; targetCount?: number; includeVisualEvidence?: boolean }) => invoke("muxi:ai:analyze", input),
    requestPreview: (input: { userHint?: string; assetId?: string; targetCount?: number; includeVisualEvidence?: boolean }) => invoke("muxi:ai:requestPreview", input),
    agentChat: (input: {
      projectId: string;
      message: string;
      history?: Array<{ role: "user" | "assistant"; content: string }>;
    }) => invoke("muxi:ai:agentChat", input),
    startRun: (input: { projectId: string; tool: "scan_project" | "prepare_local_evidence"; approved: true }) =>
      invoke("muxi:ai:agentRunStart", input),
    getRun: (input: { runId: string }) => invoke("muxi:ai:agentRunGet", input),
    listRuns: (input: { projectId: string }) => invoke("muxi:ai:agentRunList", input),
    listAllRuns: () => invoke("muxi:ai:agentRunListAll"),
    cancelRun: (input: { runId: string }) => invoke("muxi:ai:agentRunCancel", input),
  },
  workflows: {
    create: (input: { projectId: string; workflowId: "short-drama.batch-edit" }) => invoke("muxi:workflows:create", input),
    list: (input: { projectId: string }) => invoke("muxi:workflows:list", input),
    get: (input: { runId: string }) => invoke("muxi:workflows:get", input),
    events: (input: { runId: string; afterSequence?: number }) => invoke("muxi:workflows:events", input),
    stageRenderJobs: (input: { projectId: string; runId: string; stageId?: string }) => invoke("muxi:workflows:stageRenderJobs", input),
    dispatch: (input: { projectId: string; runId: string; approvedStageId?: string }) => invoke("muxi:workflows:dispatch", input),
    retryStage: (input: { runId: string; stageId: string }) => invoke("muxi:workflows:retryStage", input),
    previewInvalidateStage: (input: { runId: string; stageId: string }) => invoke("muxi:workflows:previewInvalidateStage", input),
    invalidateStage: (input: { runId: string; stageId: string; reason: string; previewToken: string }) => invoke("muxi:workflows:invalidateStage", input),
    maintenanceSummary: (input: { projectId: string }) => invoke("muxi:workflows:maintenanceSummary", input),
    artifactGcPreview: () => invoke("muxi:workflows:artifactGcPreview"),
    artifactGcRun: (input: { confirm: true; token: string }) => invoke("muxi:workflows:artifactGcRun", input),
  },
  workflowAuto: {
    status: () => invoke("muxi:workflowAuto:status"),
    update: (input: {
      enabled?: boolean;
      intervalMs?: number;
      maxRunsPerRound?: number;
      maxStagesPerRun?: number;
      failureCooldownMs?: number;
    }) => invoke("muxi:workflowAuto:update", input),
    runOnce: () => invoke("muxi:workflowAuto:runOnce"),
  },
  candidates: {
    list: (input: { projectId: string }) => invoke("muxi:candidates:list", input),
    review: (input: { candidateId: string; decision: string; reviewerNote?: string }) => invoke("muxi:candidates:review", input),
    updateRange: (input: { clipId: string; startMs: number; endMs: number }) => invoke("muxi:candidates:updateRange", input),
    delete: (input: { clipId: string }) => invoke("muxi:candidates:delete", input),
    confirmEvidence: (input: { candidateId: string; note?: string }) => invoke("muxi:candidates:confirmEvidence", input),
  },
  evidence: {
    ensure: (input: { projectId: string; assetId: string; force?: boolean }) => invoke("muxi:evidence:ensure", input),
    list: (input: { assetId: string }) => invoke("muxi:evidence:list", input),
    transcribe: (input: { projectId: string; assetId: string; force?: boolean }) => invoke("muxi:evidence:transcribe", input),
    transcripts: (input: { assetId: string }) => invoke("muxi:evidence:transcripts", input),
    forCandidate: (input: { candidateId: string }) => invoke("muxi:evidence:forCandidate", input),
  },
  storyKnowledge: {
    list: (input: { projectId: string }) => invoke("muxi:storyKnowledge:list", input),
    review: (input: { projectId: string; itemType: "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link"; itemId: string; reviewStatus: "needs_review" | "human_confirmed" | "rejected" }) => invoke("muxi:storyKnowledge:review", input),
    reviewImpact: (input: { projectId: string; itemType: "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link"; itemId: string }) => invoke("muxi:storyKnowledge:reviewImpact", input),
    createEntity: (input: { projectId: string; entityType: "person" | "place" | "organization" | "object" | "unknown"; name: string; canonicalName?: string; aliases?: string[]; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; evidenceIds?: string[] }) => invoke("muxi:storyKnowledge:createEntity", input),
    createEvent: (input: { projectId: string; sourceAssetId: string; episodeOrder: number; sourceStartMs: number; sourceEndMs: number; eventOrder: number; eventType?: string; title: string; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; participantIds?: Array<{ entityId: string; role?: string }>; evidenceIds?: string[] }) => invoke("muxi:storyKnowledge:createEvent", input),
    createRelation: (input: { projectId: string; subjectEntityId: string; objectEntityId: string; relationType: string; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; evidenceIds?: string[] }) => invoke("muxi:storyKnowledge:createRelation", input),
    createEventLink: (input: { projectId: string; fromEventId: string; toEventId: string; linkType: "causes" | "precedes" | "enables" | "reveals" | "contradicts" | "related"; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; evidenceIds?: string[] }) => invoke("muxi:storyKnowledge:createEventLink", input),
    createThread: (input: { projectId: string; threadType: "conflict" | "emotion" | "suspense"; title: string; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; events?: Array<{ eventId: string; role?: string }>; evidenceIds?: string[] }) => invoke("muxi:storyKnowledge:createThread", input),
    linkCandidate: (input: { projectId: string; candidateId: string; eventId: string; threadId?: string; role: "hook" | "body" | "ending" | "supporting"; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; rationale?: string }) => invoke("muxi:storyKnowledge:linkCandidate", input),
    candidateLinks: (input: { projectId: string }) => invoke("muxi:storyKnowledge:candidateLinks", input),
  },
  packaging: {
    chooseAsset: (input: { kind: "template" | "outro" }) => invoke("muxi:packaging:chooseAsset", input),
  },
  templates: {
    list: (input?: { projectId?: string }) => invoke("muxi:templates:list", input ?? {}),
    create: (input: { projectId?: string | null; name: string; description?: string; assetPath: string; assetKind: "image" | "video"; contentTags?: string[]; definition?: Record<string, unknown> }) => invoke("muxi:templates:create", input),
    update: (input: { projectId: string; templateId: string; name: string; description?: string; assetPath: string; assetKind: "image" | "video"; contentTags?: string[]; definition?: Record<string, unknown>; enabled?: boolean }) => invoke("muxi:templates:update", input),
  },
  outros: {
    list: (input?: { projectId?: string }) => invoke("muxi:outros:list", input ?? {}),
    create: (input: { projectId?: string | null; name: string; contentText?: string; assetPath?: string | null; assetKind?: "text" | "image" | "video"; contentTags?: string[] }) => invoke("muxi:outros:create", input),
    update: (input: { projectId: string; outroId: string; name: string; contentText?: string; assetPath?: string | null; assetKind: "text" | "image" | "video"; contentTags?: string[]; enabled?: boolean }) => invoke("muxi:outros:update", input),
  },
  batches: {
    create: (input: { projectId: string; name?: string; targetCount: number; minCount: number; maxCount: number; durationMinSec: number; durationMaxSec: number; durationToleranceSec?: number; qualityThreshold: string; dedupeThreshold: number; strategy: string; platform?: string; aspectRatio?: string; apiBudgetUsd?: number | null; renderPreset?: { width?: number; height?: number; fps?: number; crf?: number; preset?: string } }) => invoke("muxi:batches:create", input),
    updateBudget: (input: { batchId: string; apiBudgetUsd: number | null }) => invoke("muxi:batches:updateBudget", input),
    list: (input: { projectId: string }) => invoke("muxi:batches:list", input),
    estimate: (input: { projectId: string; durationMinSec: number; durationMaxSec: number }) => invoke("muxi:batches:estimate", input),
    generatePlan: (input: { batchId: string }) => invoke("muxi:batches:generatePlan", input),
    generateStoryPlan: (input: { batchId: string }) => invoke("muxi:batches:generateStoryPlan", input),
    assignTemplates: (input: { batchId: string; templateIds: string[]; strategy?: "balanced_rotation" | "random" | "content_match" | "brand_consistency" | "grouped_batch" }) => invoke("muxi:batches:assignTemplates", input),
    assignOutros: (input: { batchId: string; outroIds: string[]; strategy?: "balanced_rotation" | "random" | "content_match" | "brand_consistency" | "grouped_batch" }) => invoke("muxi:batches:assignOutros", input),
    packagingAssignments: (input: { batchId: string; projectId: string }) => invoke("muxi:batches:packagingAssignments", input),
    variants: (input: { batchId: string }) => invoke("muxi:batches:variants", input),
    segments: (input: { variantId: string }) => invoke("muxi:batches:segments", input),
    validate: (input: { variantId: string }) => invoke("muxi:batches:validate", input),
    similarities: (input: { batchId: string }) => invoke("muxi:batches:similarities", input),
    savePlan: (input: { variantId: string; segments: Array<{ candidateId: string | null; assetId?: string; startMs: number; endMs: number; role?: string }>; label?: string }) => invoke("muxi:batches:savePlan", input),
    versions: (input: { variantId: string }) => invoke("muxi:batches:versions", input),
    restoreVersion: (input: { variantId: string; versionId: string }) => invoke("muxi:batches:restoreVersion", input),
    startRender: (input: { projectId: string; batchId: string; variantId: string; outputDir?: string; workflow?: WorkflowRenderContextInput }) => invoke("muxi:batches:startRender", input),
  },
  approvals: {
    create: (input: { renderJobId: string; decision: string; reason?: string; reviewerLabel?: string }) => invoke("muxi:approvals:create", input),
    list: (input: { projectId: string }) => invoke("muxi:approvals:list", input),
  },
  exports: {
    candidates: (input: { projectId: string }) => invoke("muxi:exports:candidates", input),
    list: (input: { projectId: string }) => invoke("muxi:exports:list", input),
    export: (input: { renderJobId: string; targetDir: string; fileName: string; overwrite?: boolean }) =>
      invoke("muxi:exports:export", input),
  },
  quality: {
    baseline: (input: { batchId: string }) => invoke("muxi:quality:baseline", input),
  },
  reports: {
    batch: (input: { batchId: string }) => invoke("muxi:reports:batch", input),
    list: (input: { projectId: string }) => invoke("muxi:reports:list", input),
  },
  backup: {
    create: (input: { projectId: string; targetDir?: string; includeMedia?: boolean }) => invoke("muxi:backup:create", input),
    preview: (input: { backupPath: string }) => invoke("muxi:backup:preview", input),
    restore: (input: { backupPath: string; targetDir?: string }) => invoke("muxi:backup:restore", input),
  },
  diagnostics: {
    info: () => invoke("muxi:diagnostics:info"),
    export: (input: { targetDir: string }) => invoke("muxi:diagnostics:export", input),
  },
  update: {
    status: () => invoke("muxi:update:status"),
    check: () => invoke("muxi:update:check"),
    download: () => invoke("muxi:update:download"),
    install: () => invoke("muxi:update:install"),
    setToken: (input: { token: string }) => invoke("muxi:update:setToken", input),
    clearToken: () => invoke("muxi:update:clearToken"),
  },
  dialog: {
    selectDirectory: () => invoke<string | null>("muxi:dialog:selectDirectory"),
    selectFile: () => invoke<string | null>("muxi:dialog:selectFile"),
  },
  shell: {
    showItemInFolder: (path: string) => invoke("muxi:shell:showItemInFolder", path),
  },
  // 交付类 IPC 的信封比其他分组更宽（带机器可读的 code），所以用专门的 invokeDelivery。
  editPlans: {
    create: (input: EditPlanCreateInput) =>
      invokeDelivery("muxi:editPlans:create", input),
    validate: (input: EditPlanRefInput) => invokeDelivery("muxi:editPlans:validate", input),
    get: (input: EditPlanRefInput) => invokeDelivery("muxi:editPlans:get", input),
    list: (input: EditPlanListInput) =>
      invokeDelivery("muxi:editPlans:list", input),
    regenerate: (input: EditPlanRegenerateInput) =>
      invokeDelivery("muxi:editPlans:regenerate", input),
    chain: (input: EditPlanRefInput) =>
      invokeDelivery("muxi:editPlans:chain", input),
    diff: (input: EditPlanDiffInput) =>
      invokeDelivery("muxi:editPlans:diff", input),
    revise: (input: EditPlanReviseInput) => invokeDelivery("muxi:editPlans:revise", input),
    lock: (input: EditPlanRefInput) => invokeDelivery("muxi:editPlans:lock", input),
    supersede: (input: EditPlanSupersedeInput) =>
      invokeDelivery("muxi:editPlans:supersede", input),
    createFromBatch: (input: EditPlanFromBatchInput) =>
      invokeDelivery("muxi:editPlans:createFromBatch", input),
    createFromVariant: (input: EditPlanFromVariantInput) =>
      invokeDelivery("muxi:editPlans:createFromVariant", input),
  },
  delivery: {
    preflight: (input: DeliveryPreflightInput) =>
      invokeDelivery("muxi:delivery:preflight", input),
    start: (input: DeliveryStartInput) =>
      invokeDelivery("muxi:delivery:start", input),
    startMany: (input: DeliveryStartManyInput) =>
      invokeDelivery("muxi:delivery:startMany", input),
    get: (input: DeliveryGetInput) => invokeDelivery("muxi:delivery:get", input),
    list: (input: DeliveryListInput) =>
      invokeDelivery("muxi:delivery:list", input),
    aggregate: (input: DeliveryAggregateInput) =>
      invokeDelivery("muxi:delivery:aggregate", input),
    cancel: (input: DeliveryCancelInput) => invokeDelivery("muxi:delivery:cancel", input),
    retry: (input: DeliveryRetryInput) => invokeDelivery("muxi:delivery:retry", input),
    retryFailed: (input: DeliveryRetryFailedInput) =>
      invokeDelivery("muxi:delivery:retryFailed", input),
    diagnose: (input: DeliveryDiagnoseInput) => invokeDelivery("muxi:delivery:diagnose", input),
    exportDiagnostics: (input: DeliveryExportDiagnosticsInput) => invokeDelivery("muxi:delivery:exportDiagnostics", input),
    audit: (input: DeliveryAuditInput) => invokeDelivery("muxi:delivery:audit", input),
    baseline: (input: DeliveryBaselineInput) => invokeDelivery("muxi:delivery:baseline", input),
    stats: (input: DeliveryStatsInput) => invokeDelivery("muxi:delivery:stats", input),
    health: (input: DeliveryHealthInput) => invokeDelivery("muxi:delivery:health", input),
    overview: (input: DeliveryOverviewInput) => invokeDelivery("muxi:delivery:overview", input),
    reclaimables: (input: DeliveryReclaimablesInput) => invokeDelivery("muxi:delivery:reclaimables", input),
    reclaim: (input: DeliveryReclaimInput) => invokeDelivery("muxi:delivery:reclaim", input),
    reclaimHistory: (input: DeliveryReclaimHistoryInput) => invokeDelivery("muxi:delivery:reclaimHistory", input),
    diskUsage: (input: DeliveryDiskUsageInput) => invokeDelivery("muxi:delivery:diskUsage", input),
    planHistory: (input: DeliveryPlanHistoryInput) => invokeDelivery("muxi:delivery:planHistory", input),
    chainHistory: (input: DeliveryChainHistoryInput) => invokeDelivery("muxi:delivery:chainHistory", input),
  },
  appVersion: "0.2.3",
};

contextBridge.exposeInMainWorld("muxi", api);

export type MuxiApi = typeof api;
