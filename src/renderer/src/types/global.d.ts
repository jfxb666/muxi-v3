export {};

/** 扫描任务行：与 `scan-service` 的 `ScanRunRow` 同一份定义，不再在界面上重写一遍。 */
type ScanRunDto = import("../../../shared/dto/scan").ScanRunRow;
type IpcResult<T> = import("../../../shared/schemas/ipc").IpcResult<T>;
// 工程与素材的行类型来自 shared/dto（§25.171）：主进程返回什么、界面就声明什么。
type ProjectRowDto = import("../../../shared/dto/project").ProjectRow;
type ProjectOverviewDto = import("../../../shared/dto/project").ProjectOverviewRow;
type ProjectRelocationPlanDto = import("../../../shared/dto/project").RelocationPlanRow;
type ProjectRelocationResultDto = import("../../../shared/dto/project").RelocationResultRow;
type SampleProjectDto = import("../../../shared/dto/project").SampleProjectRow;
type AssetRowDto = import("../../../shared/dto/asset").AssetRow;
type AssetListRowDto = import("../../../shared/dto/asset").AssetListRow;
type AssetImportDto = import("../../../shared/dto/asset").AssetImportRow;

type PresentationTemplateRow = import("../../../shared/dto/presentation").PresentationTemplateRow;
type OutroRow = import("../../../shared/dto/presentation").OutroRow;
type BackupCreateResult = import("../../../shared/dto/maintenance").BackupCreateResult;
type BackupPreviewRow = import("../../../shared/dto/maintenance").BackupPreviewRow;
type BackupRestoreResult = import("../../../shared/dto/maintenance").BackupRestoreResult;
type DiagnosticsInfoRow = import("../../../shared/dto/maintenance").DiagnosticsInfoRow;
type DiagnosticsExportRow = import("../../../shared/dto/maintenance").DiagnosticsExportRow;

type BatchWithBudgetRow = import("../../../shared/dto/batch").BatchWithBudgetRow;
type BatchEstimateRow = import("../../../shared/dto/batch").BatchEstimateRow;
type BatchPackagingAssignmentsRow = import("../../../shared/dto/batch").BatchPackagingAssignmentsRow;
type TemplateAssignmentRow = import("../../../shared/dto/batch").TemplateAssignmentRow;
type VariantValidationRow = import("../../../shared/dto/batch").VariantValidationRow;
type VariantSimilarityRow = import("../../../shared/dto/batch").VariantSimilarityRow;

declare global {
import type {
  DeliveryAggregateInput, DeliveryAuditInput, DeliveryCancelInput, DeliveryDiagnoseInput, DeliveryExportDiagnosticsInput,
  DeliveryGetInput, DeliveryListInput, DeliveryPreflightInput, DeliveryRetryFailedInput,
  DeliveryRetryInput, DeliveryStartInput, DeliveryStartManyInput, EditPlanCreateInput, EditPlanDiffInput,
  EditPlanFromBatchInput, EditPlanFromVariantInput, EditPlanListInput, EditPlanRefInput, EditPlanRegenerateInput,
  EditPlanReviseInput, EditPlanSupersedeInput,
} from "../../../preload/ipc-contracts";
  interface Window {
    muxi: {
      projects: {
        list: () => Promise<IpcResult<ProjectRowDto[]>>;
        overviews: () => Promise<IpcResult<ProjectOverviewDto[]>>;
        create: (input: import("../../../preload/project-contracts").ProjectCreateInput) => Promise<IpcResult<ProjectRowDto>>;
        get: (input: import("../../../preload/project-contracts").ProjectIdInput) => Promise<IpcResult<ProjectRowDto>>;
        rename: (input: import("../../../preload/project-contracts").ProjectRenameInput) => Promise<IpcResult<ProjectRowDto>>;
        relinkRoot: (input: import("../../../preload/project-contracts").ProjectRelinkInput) => Promise<IpcResult<ProjectRowDto>>;
        planRelocation: (input: import("../../../preload/project-contracts").ProjectRelocationPlanInput) => Promise<IpcResult<ProjectRelocationPlanDto>>;
        applyRelocation: (input: import("../../../preload/project-contracts").ProjectApplyRelocationInput) => Promise<IpcResult<ProjectRelocationResultDto>>;
        delete: (input: import("../../../preload/project-contracts").ProjectDeleteInput) => Promise<IpcResult<null>>;
        createSample: () => Promise<IpcResult<SampleProjectDto>>;
      };
      assets: {
        import: (input: import("../../../preload/asset-contracts").AssetImportInput) => Promise<IpcResult<AssetImportDto>>;
        list: (input: import("../../../preload/asset-contracts").AssetProjectInput) => Promise<IpcResult<AssetListRowDto[]>>;
        remove: (input: import("../../../preload/asset-contracts").AssetRefInput) => Promise<IpcResult<null>>;
        recheck: (input: import("../../../preload/asset-contracts").AssetRefInput) => Promise<IpcResult<AssetRowDto>>;
      };
      // 扫描是第一批把返回值类型化的分组（§25.170）：状态轮询最容易在形状上犯错，
      // 「还在扫」与「扫完了」共用同一个 Promise<unknown> 时，判空全靠调用方记得。
      scan: {
        start: (input: { projectId: string; mode?: "incremental" | "full" }) => Promise<IpcResult<ScanRunDto>>;
        status: (input: { scanId: string }) => Promise<IpcResult<ScanRunDto | null>>;
        latest: (input: { projectId: string }) => Promise<IpcResult<ScanRunDto | null>>;
        list: (input: { projectId: string }) => Promise<IpcResult<ScanRunDto[]>>;
        cancel: (input: { scanId: string }) => Promise<IpcResult<ScanRunDto>>;
      };
      clips: {
        create: (input: { projectId: string; assetId: string; name?: string; startMs: number; endMs: number }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        updateRange: (input: { clipId: string; startMs: number; endMs: number }) => Promise<IpcResult<null>>;
        delete: (input: { clipId: string }) => Promise<IpcResult<null>>;
      };
      render: {
        start: (input: { clipId: string; outputDir?: string; workflow?: { runId: string; stageId: string; idempotencyKey?: string } }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        get: (input: { jobId: string }) => Promise<unknown>;
        cancel: (input: { jobId: string }) => Promise<unknown>;
        pause: (input: { jobId: string }) => Promise<unknown>;
        resume: (input: { jobId: string }) => Promise<unknown>;
        retry: (input: { jobId: string }) => Promise<unknown>;
      };
      tasks: {
        list: (input: { projectId: string; filter?: "all" | "active" | "failed" | "done"; limit?: number }) => Promise<unknown>;
        detail: (input: { taskId: string }) => Promise<unknown>;
        events: (input: { jobId: string }) => Promise<unknown>;
      };
      system: {
        dbPath: () => Promise<IpcResult<string>>;
        toolPaths: () => Promise<IpcResult<{ ffmpeg: string; ffprobe: string }>>;
        asrStatus: () => Promise<unknown>;
        health: () => Promise<unknown>;
        environmentCheck: () => Promise<unknown>;
      };
      providers: {
        list: () => Promise<unknown>;
        create: (input: {
          displayName: string; baseUrl: string; apiKey: string; defaultModel: string;
          timeoutMs?: number; maxRetries?: number;
          inputPricePerMillion?: number | null; outputPricePerMillion?: number | null;
        }) => Promise<unknown>;
        update: (input: {
          providerId: string; displayName?: string; baseUrl?: string; apiKey?: string; defaultModel?: string;
          timeoutMs?: number; maxRetries?: number;
          inputPricePerMillion?: number | null; outputPricePerMillion?: number | null;
        }) => Promise<unknown>;
        delete: (input: { providerId: string }) => Promise<unknown>;
        test: (input: { providerId: string }) => Promise<unknown>;
        models: (input: { providerId: string; refresh?: boolean }) => Promise<unknown>;
        addModel: (input: { providerId: string; modelId: string; displayName?: string }) => Promise<unknown>;
        testModel: (input: { providerId: string; modelId?: string; jsonMode?: boolean; prompt?: string }) => Promise<unknown>;
        tests: (input: { providerId: string }) => Promise<unknown>;
        setRole: (input: { role: string; providerId: string; model: string }) => Promise<unknown>;
        getRole: (input: { role: string }) => Promise<unknown>;
      };
      ai: {
        portfolioKnowledgeSearch: (input: { query: string; limit?: number }) => Promise<unknown>;
        portfolioChat: (input: { message: string; history?: Array<{ role: "user" | "assistant"; content: string }> }) => Promise<unknown>;
        analyze: (input: { projectId: string; assetId: string; userHint?: string; targetCount?: number; includeVisualEvidence?: boolean }) => Promise<unknown>;
        requestPreview: (input: { userHint?: string; assetId?: string; targetCount?: number; includeVisualEvidence?: boolean }) => Promise<unknown>;
        agentChat: (input: {
          projectId: string;
          message: string;
          history?: Array<{ role: "user" | "assistant"; content: string }>;
        }) => Promise<unknown>;
        startRun: (input: { projectId: string; tool: "scan_project" | "prepare_local_evidence"; approved: true }) => Promise<unknown>;
        getRun: (input: { runId: string }) => Promise<unknown>;
        listRuns: (input: { projectId: string }) => Promise<unknown>;
        listAllRuns: () => Promise<unknown>;
        cancelRun: (input: { runId: string }) => Promise<unknown>;
      };
      agentActivity: {
        list: (input: { limit?: number }) => Promise<unknown>;
      };
      agentUsage: {
        summary: (input: { days?: number }) => Promise<unknown>;
      };
      agentActions: {
        list: (input: { projectId: string; limit?: number }) => Promise<unknown>;
        planUndo: (input: { actionId: string }) => Promise<unknown>;
        applyUndo: (input: { actionId: string; confirm: string }) => Promise<unknown>;
      };
      agentMetrics: {
        summary: (input: { days?: number }) => Promise<unknown>;
      };
      agentConversation: {
        get: (input: { scope: "production_portfolio" | "production_project" | "developer"; projectId?: string }) => Promise<unknown>;
        clear: (input: { scope: "production_portfolio" | "production_project" | "developer"; projectId?: string }) => Promise<unknown>;
      };
      developerAgent: {
        selectWorkspace: () => Promise<unknown>;
        workspace: () => Promise<unknown>;
        chat: (input: { message: string; history?: Array<{ role: "user" | "assistant"; content: string }> }) => Promise<unknown>;
        getPatch: (input: { patchId: string }) => Promise<unknown>;
        discardPatch: (input: { patchId: string }) => Promise<unknown>;
        applyPatch: (input: { patchId: string }) => Promise<unknown>;
        runCheck: (input: { command: "typecheck" | "test" | "build" }) => Promise<unknown>;
        cancelCheck: () => Promise<unknown>;
        audit: () => Promise<unknown>;
      };
      workflows: {
        create: (input: import("../../../preload/workflow-contracts").WorkflowCreateInput) => Promise<unknown>;
        list: (input: import("../../../preload/workflow-contracts").WorkflowProjectInput) => Promise<unknown>;
        get: (input: import("../../../preload/workflow-contracts").WorkflowRunInput) => Promise<unknown>;
        events: (input: import("../../../preload/workflow-contracts").WorkflowEventsInput) => Promise<unknown>;
        dispatch: (input: import("../../../preload/workflow-contracts").WorkflowDispatchInput) => Promise<unknown>;
        retryStage: (input: import("../../../preload/workflow-contracts").WorkflowStageRefInput) => Promise<unknown>;
        previewInvalidateStage: (input: import("../../../preload/workflow-contracts").WorkflowStageRefInput) => Promise<unknown>;
        maintenanceSummary: (input: import("../../../preload/workflow-contracts").WorkflowProjectInput) => Promise<unknown>;
        invalidateStage: (input: import("../../../preload/workflow-contracts").WorkflowInvalidateStageInput) => Promise<unknown>;
        artifactGcPreview: () => Promise<unknown>;
        artifactGcRun: (input: import("../../../preload/workflow-contracts").WorkflowGcRunInput) => Promise<unknown>;
        stageRenderJobs: (input: import("../../../preload/workflow-contracts").WorkflowStageRenderJobsInput) => Promise<unknown>;
      };
      workflowAuto: {
        status: () => Promise<unknown>;
        update: (input: {
          enabled?: boolean;
          intervalMs?: number;
          maxRunsPerRound?: number;
          maxStagesPerRun?: number;
          failureCooldownMs?: number;
        }) => Promise<unknown>;
        runOnce: () => Promise<unknown>;
      };
      candidates: {
        list: (input: { projectId: string }) => Promise<unknown>;
        review: (input: { candidateId: string; decision: string; reviewerNote?: string }) => Promise<IpcResult<null>>;
        updateRange: (input: { clipId: string; startMs: number; endMs: number }) => Promise<IpcResult<null>>;
        delete: (input: { clipId: string }) => Promise<IpcResult<null>>;
        confirmEvidence: (input: { candidateId: string; note?: string }) => Promise<IpcResult<null>>;
      };
      evidence: {
        ensure: (input: { projectId: string; assetId: string; force?: boolean }) => Promise<unknown>;
        list: (input: { assetId: string }) => Promise<unknown>;
        transcribe: (input: { projectId: string; assetId: string; force?: boolean }) => Promise<unknown>;
        transcripts: (input: { assetId: string }) => Promise<unknown>;
        forCandidate: (input: { candidateId: string }) => Promise<unknown>;
      };
      storyKnowledge: {
        list: (input: { projectId: string }) => Promise<unknown>;
        review: (input: { projectId: string; itemType: "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link"; itemId: string; reviewStatus: "needs_review" | "human_confirmed" | "rejected" }) => Promise<unknown>;
        reviewImpact: (input: { projectId: string; itemType: "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link"; itemId: string }) => Promise<unknown>;
        createEntity: (input: { projectId: string; entityType: "person" | "place" | "organization" | "object" | "unknown"; name: string; canonicalName?: string; aliases?: string[]; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; evidenceIds?: string[] }) => Promise<unknown>;
        createEvent: (input: { projectId: string; sourceAssetId: string; episodeOrder: number; sourceStartMs: number; sourceEndMs: number; eventOrder: number; eventType?: string; title: string; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; participantIds?: Array<{ entityId: string; role?: string }>; evidenceIds?: string[] }) => Promise<unknown>;
        createRelation: (input: { projectId: string; subjectEntityId: string; objectEntityId: string; relationType: string; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; evidenceIds?: string[] }) => Promise<unknown>;
        createEventLink: (input: { projectId: string; fromEventId: string; toEventId: string; linkType: "causes" | "precedes" | "enables" | "reveals" | "contradicts" | "related"; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; evidenceIds?: string[] }) => Promise<unknown>;
        createThread: (input: { projectId: string; threadType: "conflict" | "emotion" | "suspense"; title: string; description?: string; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; events?: Array<{ eventId: string; role?: string }>; evidenceIds?: string[] }) => Promise<unknown>;
        linkCandidate: (input: { projectId: string; candidateId: string; eventId: string; threadId?: string; role: "hook" | "body" | "ending" | "supporting"; confidence?: "low" | "medium" | "high"; reviewStatus?: "inferred" | "needs_review" | "human_confirmed" | "rejected"; rationale?: string }) => Promise<unknown>;
        candidateLinks: (input: { projectId: string }) => Promise<unknown>;
      };
      packaging: {
        chooseAsset: (input: { kind: "template" | "outro" }) => Promise<IpcResult<string | null>>;
      };
      templates: {
        list: (input?: { projectId?: string }) => Promise<IpcResult<PresentationTemplateRow[]>>;
        create: (input: { projectId?: string | null; name: string; description?: string; assetPath: string; assetKind: "image" | "video"; contentTags?: string[]; definition?: Record<string, unknown> }) => Promise<IpcResult<string>>;
        update: (input: { projectId: string; templateId: string; name: string; description?: string; assetPath: string; assetKind: "image" | "video"; contentTags?: string[]; definition?: Record<string, unknown>; enabled?: boolean }) => Promise<IpcResult<void>>;
      };
      outros: {
        list: (input?: { projectId?: string }) => Promise<IpcResult<OutroRow[]>>;
        create: (input: { projectId?: string | null; name: string; contentText?: string; assetPath?: string | null; assetKind?: "text" | "image" | "video"; contentTags?: string[] }) => Promise<IpcResult<string>>;
        update: (input: { projectId: string; outroId: string; name: string; contentText?: string; assetPath?: string | null; assetKind: "text" | "image" | "video"; contentTags?: string[]; enabled?: boolean }) => Promise<IpcResult<void>>;
      };
      batches: {
        create: (input: { projectId: string; name?: string; targetCount: number; minCount: number; maxCount: number; durationMinSec: number; durationMaxSec: number; durationToleranceSec?: number; qualityThreshold: string; dedupeThreshold: number; strategy: string; platform?: string; aspectRatio?: string; apiBudgetUsd?: number | null; renderPreset?: { width?: number; height?: number; fps?: number; crf?: number; preset?: string } }) => Promise<IpcResult<BatchWithBudgetRow>>;
        updateBudget: (input: { batchId: string; apiBudgetUsd: number | null }) => Promise<IpcResult<BatchWithBudgetRow>>;
        list: (input: { projectId: string }) => Promise<IpcResult<BatchWithBudgetRow[]>>;
        estimate: (input: { projectId: string; durationMinSec: number; durationMaxSec: number }) => Promise<IpcResult<BatchEstimateRow>>;
        generatePlan: (input: { batchId: string }) => Promise<unknown>;
        generateStoryPlan: (input: { batchId: string }) => Promise<unknown>;
        assignTemplates: (input: import("../../../preload/batch-contracts").BatchAssignTemplatesInput) => Promise<IpcResult<TemplateAssignmentRow>>;
        assignOutros: (input: import("../../../preload/batch-contracts").BatchAssignOutrosInput) => Promise<IpcResult<TemplateAssignmentRow>>;
        packagingAssignments: (input: import("../../../preload/batch-contracts").BatchPackagingAssignmentsInput) => Promise<IpcResult<BatchPackagingAssignmentsRow>>;
        variants: (input: { batchId: string }) => Promise<unknown>;
        segments: (input: { variantId: string }) => Promise<unknown>;
        validate: (input: { variantId: string }) => Promise<IpcResult<VariantValidationRow>>;
        similarities: (input: { batchId: string }) => Promise<IpcResult<VariantSimilarityRow[]>>;
        savePlan: (input: import("../../../preload/batch-contracts").BatchSavePlanInput) => Promise<unknown>;
        versions: (input: { variantId: string }) => Promise<unknown>;
        restoreVersion: (input: { variantId: string; versionId: string }) => Promise<unknown>;
        startRender: (input: { projectId: string; batchId: string; variantId: string; outputDir?: string; workflow?: { runId: string; stageId: string; idempotencyKey?: string } }) => Promise<unknown>;
      };
      approvals: {
        create: (input: { renderJobId: string; decision: string; reason?: string; reviewerLabel?: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
      };
      exports: {
        candidates: (input: { projectId: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        export: (input: { renderJobId: string; targetDir: string; fileName: string; overwrite?: boolean }) => Promise<unknown>;
      };
      quality: {
        baseline: (input: { batchId: string }) => Promise<unknown>;
      };
      reports: {
        batch: (input: { batchId: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
      };
      backup: {
        create: (input: { projectId: string; targetDir?: string; includeMedia?: boolean }) => Promise<IpcResult<BackupCreateResult>>;
        preview: (input: { backupPath: string }) => Promise<IpcResult<BackupPreviewRow>>;
        restore: (input: { backupPath: string; targetDir?: string }) => Promise<IpcResult<BackupRestoreResult>>;
      };
      diagnostics: {
        info: () => Promise<IpcResult<DiagnosticsInfoRow>>;
        export: (input: { targetDir: string }) => Promise<IpcResult<DiagnosticsExportRow>>;
      };
      update: {
        status: () => Promise<unknown>;
        check: () => Promise<unknown>;
        download: () => Promise<unknown>;
        install: () => Promise<unknown>;
        setToken: (input: { token: string }) => Promise<unknown>;
        clearToken: () => Promise<unknown>;
      };
      dialog: {
        selectDirectory: () => Promise<IpcResult<string | null>>;
        selectFile: () => Promise<IpcResult<string | null>>;
      };
      shell: {
        showItemInFolder: (path: string) => Promise<IpcResult<null>>;
      };
      editPlans: {
        create: (input: EditPlanCreateInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanViewDto>>;
        validate: (input: EditPlanRefInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanViewDto>>;
        get: (input: EditPlanRefInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanViewDto>>;
        list: (input: EditPlanListInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanListDto>>;
        regenerate: (input: EditPlanRegenerateInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").CreateEditPlanFromVariantResultDto>>;
        chain: (input: EditPlanRefInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").PlanChainDto>>;
        diff: (input: EditPlanDiffInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanDiffDto>>;
        revise: (input: EditPlanReviseInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanViewDto>>;
        lock: (input: EditPlanRefInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanViewDto>>;
        snap: (input: import("../../../shared/schemas/delivery-ipc").EditPlanSnapInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").SnapEditPlanResultDto>>;
        supersede: (input: EditPlanSupersedeInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanViewDto>>;
        createFromBatch: (input: EditPlanFromBatchInput) =>
          Promise<DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EditPlanFromBatchResultDto>>;
        createFromVariant: (input: EditPlanFromVariantInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").CreateEditPlanFromVariantResultDto>>;
      };
      delivery: {
        preflight: (input: DeliveryPreflightInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").PreflightResultDto>>;
        start: (input: DeliveryStartInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryStartResultDto>>;
        startMany: (input: DeliveryStartManyInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryStartManyResultDto>>;
        get: (input: DeliveryGetInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryJobViewDto>>;
        list: (input: DeliveryListInput) =>
          Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryJobViewDto[]>>;
        aggregate: (input: DeliveryAggregateInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryAggregateDto>>;
        cancel: (input: DeliveryCancelInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryJobViewDto>>;
        retry: (input: DeliveryRetryInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryJobViewDto>>;
        retryFailed: (input: DeliveryRetryFailedInput) => Promise<
          import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryRetryFailedResultDto>
        >;
        diagnose: (input: DeliveryDiagnoseInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryDiagnosticsDto>>;
        exportDiagnostics: (input: DeliveryExportDiagnosticsInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryExportResultDto>>;
        audit: (input: DeliveryAuditInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryAuditDto>>;
        baseline: (input: import("../../../preload/ipc-contracts").DeliveryBaselineInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").TimingBaselineDto>>;
        stats: (input: import("../../../preload/ipc-contracts").DeliveryStatsInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryStatsDto>>;
        health: (input: import("../../../preload/ipc-contracts").DeliveryHealthInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").EnvironmentHealthDto>>;
        overview: (input: import("../../../preload/ipc-contracts").DeliveryOverviewInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryOverviewDto>>;
        reclaimables: (input: import("../../../preload/ipc-contracts").DeliveryReclaimablesInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").ReclaimReportDto>>;
        reclaim: (input: import("../../../preload/ipc-contracts").DeliveryReclaimInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").ReclaimRunResultDto>>;
        reclaimHistory: (input: import("../../../preload/ipc-contracts").DeliveryReclaimHistoryInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").ReclaimHistoryDto>>;
        diskUsage: (input: import("../../../preload/ipc-contracts").DeliveryDiskUsageInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DiskUsageReportDto>>;
        planHistory: (input: import("../../../preload/ipc-contracts").DeliveryPlanHistoryInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").PlanDeliveryCountDto[]>>;
        chainHistory: (input: import("../../../preload/ipc-contracts").DeliveryChainHistoryInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DeliveryChainHistoryDto>>;
        draftFootprint: (input: import("../../../preload/ipc-contracts").DeliveryFootprintInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").DraftFootprintDto>>;
        exportBatchDraft: (input: import("../../../preload/ipc-contracts").DeliveryExportBatchDraftInput) => Promise<import("../../../shared/schemas/delivery-ipc").DeliveryEnvelope<import("../../../shared/schemas/delivery-ipc").BatchDraftExportResultDto>>;
      };
      appVersion: string;
    };
  }
}
