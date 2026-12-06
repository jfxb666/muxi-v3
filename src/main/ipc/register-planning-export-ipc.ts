import { app, dialog, ipcMain } from "electron";
import path from "node:path";
import { getDatabase } from "../database/connection";
import * as approvalService from "../services/approval-service";
import * as backupService from "../services/backup-service";
import * as batchService from "../services/batch-service";
import * as diagnosticsService from "../services/diagnostics-service";
import * as exportService from "../services/export-service";
import * as planService from "../services/plan-service";
import * as planningQualityService from "../services/planning-quality-service";
import * as renderService from "../services/render-service";
import * as reportService from "../services/report-service";
import { generateStoryBatchPlan } from "../services/story-batch-planner";
import * as templateLibraryService from "../services/template-library-service";
import { listVariantSimilarities, validateVariant } from "../services/variant-validator";
import {
  approvalCreateSchema,
  assignOutrosSchema,
  assignTemplatesSchema,
  backupCreateSchema,
  backupPreviewSchema,
  backupRestoreSchema,
  batchCreateSchema,
  batchEstimateSchema,
  batchIdOnlySchema,
  batchIdSchema,
  batchRestoreVersionSchema,
  batchStartRenderSchema,
  batchUpdateBudgetSchema,
  diagnosticsExportSchema,
  exportRenderSchema,
  outroCreateSchema,
  outroListSchema,
  outroUpdateSchema,
  packagingAssignmentsSchema,
  packagingChooseAssetSchema,
  projectIdSchema,
  savePlanSchema,
  templateCreateSchema,
  templateListSchema,
  templateUpdateSchema,
  variantIdOnlySchema,
} from "../../shared/schemas/ipc";
import type { CoreIpcHelpers } from "./register-production-ipc";

/** 注册包装、模板/片尾、批次策划、审批、导出、报告、备份与诊断 IPC（调用方已包裹 withTrustedSender）。 */
export function registerPlanningExportIpc({ ok, fail, validate }: CoreIpcHelpers): void {
  ipcMain.handle("muxi:packaging:chooseAsset", async (_event, raw: unknown) => {
    try {
      validate(packagingChooseAssetSchema, raw);
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "图片与视频素材", extensions: ["png", "jpg", "jpeg", "webp", "gif", "mp4", "mov", "m4v"] }],
      });
      return ok(result.canceled ? null : result.filePaths[0] ?? null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:templates:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(templateListSchema, raw);
      return ok(templateLibraryService.listTemplates(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:templates:create", (_event, raw: unknown) => {
    try {
      const input = validate(templateCreateSchema, raw);
      return ok(templateLibraryService.createTemplate(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:templates:update", (_event, raw: unknown) => {
    try {
      const input = validate(templateUpdateSchema, raw);
      templateLibraryService.updateTemplate(input);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:outros:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(outroListSchema, raw);
      return ok(templateLibraryService.listOutros(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:outros:create", (_event, raw: unknown) => {
    try {
      const input = validate(outroCreateSchema, raw);
      return ok(templateLibraryService.createOutro(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:outros:update", (_event, raw: unknown) => {
    try {
      const input = validate(outroUpdateSchema, raw);
      templateLibraryService.updateOutro(input);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:assignTemplates", (_event, raw: unknown) => {
    try {
      const input = validate(assignTemplatesSchema, raw);
      return ok(templateLibraryService.assignTemplatesToBatch(input.batchId, input.templateIds, input.strategy));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:assignOutros", (_event, raw: unknown) => {
    try {
      const input = validate(assignOutrosSchema, raw);
      return ok(templateLibraryService.assignOutrosToBatch(input.batchId, input.outroIds, input.strategy));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:packagingAssignments", (_event, raw: unknown) => {
    try {
      const { batchId, projectId } = validate(packagingAssignmentsSchema, raw);
      return ok(templateLibraryService.listBatchPackagingAssignments(batchId, projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:create", (_event, raw: unknown) => {
    try {
      const input = validate(batchCreateSchema, raw);
      return ok(batchService.createBatch(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:updateBudget", (_event, raw: unknown) => {
    try {
      const input = validate(batchUpdateBudgetSchema, raw);
      return ok(batchService.updateBatchBudget(input.batchId, input.apiBudgetUsd));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(batchService.listBatches(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:estimate", (_event, raw: unknown) => {
    try {
      const input = validate(batchEstimateSchema, raw);
      return ok(batchService.estimateCapacity(input.projectId, input.durationMinSec, input.durationMaxSec));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:generateStoryPlan", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(batchIdOnlySchema, raw);
      return ok(generateStoryBatchPlan(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:generatePlan", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(batchIdOnlySchema, raw);
      return ok(batchService.generateBatchPlan(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:variants", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(batchIdOnlySchema, raw);
      return ok(batchService.listVariants(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:segments", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(variantIdOnlySchema, raw);
      return ok(batchService.listVariantSegments(variantId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:validate", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(variantIdOnlySchema, raw);
      return ok(validateVariant(variantId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:similarities", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(batchIdOnlySchema, raw);
      const batch = batchService.getBatchById(batchId);
      if (!batch) throw new Error("批次不存在");
      return ok(listVariantSimilarities(batchId, batch.dedupe_threshold));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:savePlan", (_event, raw: unknown) => {
    try {
      const input = validate(savePlanSchema, raw);
      return ok(planService.saveVariantPlan(input.variantId, input.segments, input.label));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:versions", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(variantIdOnlySchema, raw);
      return ok(planService.listPlanVersions(variantId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:restoreVersion", (_event, raw: unknown) => {
    try {
      const input = validate(batchRestoreVersionSchema, raw);
      return ok(planService.restorePlanVersion(input.variantId, input.versionId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:startRender", (_event, raw: unknown) => {
    try {
      const input = validate(batchStartRenderSchema, raw);
      return ok(renderService.startVariantRender(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:approvals:create", (_event, raw: unknown) => {
    try {
      const input = validate(approvalCreateSchema, raw);
      return ok(approvalService.createApproval(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:approvals:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      const db = getDatabase();
      return ok(db.prepare(
        "SELECT a.*, rj.output_path FROM approvals a JOIN render_jobs rj ON rj.id = a.render_job_id WHERE rj.project_id = ? ORDER BY a.created_at DESC"
      ).all(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:exports:candidates", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(exportService.listExportCandidates(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:exports:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(exportService.listExportRecords(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:exports:export", async (_event, raw: unknown) => {
    try {
      const input = validate(exportRenderSchema, raw);
      return ok(await exportService.exportRender(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:quality:baseline", (_event, raw: unknown) => {
    try {
      const input = validate(batchIdSchema, raw);
      const report = planningQualityService.buildBatchQualityReport(input.batchId);
      // 保留原有的 baseline 顶层字段（variantCount/metrics/averages），另加门槛与策划快照。
      return ok({ ...report.baseline, threshold: report.threshold, gate: report.gate, stored: report.stored });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:reports:batch", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(batchIdOnlySchema, raw);
      return ok(reportService.getBatchReport(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:reports:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(reportService.listBatchReports(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:backup:create", (_event, raw: unknown) => {
    try {
      const input = validate(backupCreateSchema, raw);
      const targetDir = input.targetDir?.trim() || path.join(app.getPath("userData"), "backups");
      return ok(backupService.createProjectBackup({ ...input, targetDir }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:backup:preview", (_event, raw: unknown) => {
    try {
      const input = validate(backupPreviewSchema, raw);
      return ok(backupService.previewProjectBackup(input.backupPath));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:backup:restore", (_event, raw: unknown) => {
    try {
      const input = validate(backupRestoreSchema, raw);
      const targetDir = input.targetDir?.trim() || path.join(app.getPath("userData"), "restores");
      return ok(backupService.restoreProjectBackup({ ...input, targetDir }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:diagnostics:info", async () => {
    try { return ok(await diagnosticsService.getDiagnosticsInfo()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:diagnostics:export", async (_event, raw: unknown) => {
    try {
      const input = validate(diagnosticsExportSchema, raw);
      return ok(await diagnosticsService.exportDiagnostics(input.targetDir));
    } catch (err) { return fail(err); }
  });
}
