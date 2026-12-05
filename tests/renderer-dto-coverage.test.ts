import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 渲染层出参类型的棘轮（SPEC-10 §25.170）。
 *
 * `global.d.ts` 里每个 `Promise<unknown>` 都是一处「界面自己断言返回值」的地方：
 * 断错了编译器一句话不说，运行时才在某个字段上崩。这批从 155 处开始，只许减少。
 *
 * 数字是精确值而不是上限：降了却不更新，说明有人绕过了这条记录。
 */
const ROOT = join(__dirname, "..");
const SOURCE = readFileSync(join(ROOT, "src", "renderer", "src", "types", "global.d.ts"), "utf8");
const UNKNOWN_RETURN_BASELINE = 118;

function unknownReturns(): number {
  return [...SOURCE.matchAll(/=>\s*Promise<unknown>/g)].length;
}

describe("渲染层出参类型只减不增", () => {
  it("Promise<unknown> 的数量等于基线", () => {
    expect(unknownReturns()).toBe(UNKNOWN_RETURN_BASELINE);
  });

  it("扫描分组已经类型化，不再出现 unknown", () => {
    const start = SOURCE.indexOf("      scan: {");
    const end = SOURCE.indexOf("      clips: {", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = SOURCE.slice(start, end);
    expect(block).not.toContain("Promise<unknown>");
    expect(block).toContain("IpcResult<ScanRunDto | null>");
  });

  it("行类型只有一份定义：shared/dto 提供，main 转出，界面引用", () => {
    // 曾经把 d.ts 指向 main/services 的 ScanRunRow，`npm run build` 立刻报 TS6059：
    // preload 的 rootDir 是 src/preload，类型 import 也受编译边界约束。
    // 所以定义放在 shared，main 用 re-export 保持原有引用路径不变。
    const dto = readFileSync(join(ROOT, "src", "shared", "dto", "scan.ts"), "utf8");
    expect(dto).toContain("export interface ScanRunRow");
    expect(SOURCE).toContain('import("../../../shared/dto/scan").ScanRunRow');

    const service = readFileSync(join(ROOT, "src", "main", "services", "scan-service.ts"), "utf8");
    expect(service).toContain('import type { ScanRunRow } from "../../shared/dto/scan";');
    expect(service).toContain("export type { ScanRunRow };");
    expect(service).not.toContain("export interface ScanRunRow {");
  });
});

describe("工程与素材分组也已类型化", () => {
  function blockOf(name: string, nextName: string): string {
    const start = SOURCE.indexOf("      " + name + ": {");
    const end = SOURCE.indexOf("      " + nextName + ": {", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return SOURCE.slice(start, end);
  }

  it("projects 不再有 unknown 或 IpcResponse", () => {
    const block = blockOf("projects", "assets");
    expect(block).not.toMatch(/=>\s*Promise<unknown>/);
    expect(block).not.toContain("IpcResponse");
    expect(block).toContain("IpcResult<ProjectRowDto[]>");
    expect(block).toContain("IpcResult<ProjectRelocationPlanDto>"); // 迁移计划要能读 digest
    expect(block).toContain("IpcResult<SampleProjectDto>");
  });

  it("assets 区分「列表行」与「单行」", () => {
    const block = blockOf("assets", "scan");
    // 注释里提到 Promise<unknown> 是说明文字，只断言返回值本身。
    expect(block).not.toMatch(/=>\s*Promise<unknown>/);
    // list 带 analysis_status/pending_candidates 等派生列，单行没有：混用会读到 undefined。
    expect(block).toContain("IpcResult<AssetListRowDto[]>");
    expect(block).toContain("IpcResult<AssetRowDto>");
  });

  it("行类型来自 shared/dto，main 只是转出", () => {
    const projectDto = readFileSync(join(ROOT, "src", "shared", "dto", "project.ts"), "utf8");
    expect(projectDto).toContain("export interface ProjectRow");
    expect(projectDto).toContain("export interface ProjectOverviewRow");
    expect(projectDto).toContain("export interface RelocationPlanRow");
    const assetDto = readFileSync(join(ROOT, "src", "shared", "dto", "asset.ts"), "utf8");
    expect(assetDto).toContain("export interface AssetRow");
    expect(assetDto).toContain("export interface AssetListRow extends AssetRow");

    const projectService = readFileSync(join(ROOT, "src", "main", "services", "project-service.ts"), "utf8");
    expect(projectService).toContain("export type { ProjectOverviewRow, ProjectRow, ProjectRootStatus };");
    expect(projectService).not.toContain("export interface ProjectOverview {");
    const assetService = readFileSync(join(ROOT, "src", "main", "services", "asset-service.ts"), "utf8");
    expect(assetService).not.toContain("export interface AssetRow {");
  });
});

describe("模板、片尾、备份与诊断也已类型化", () => {
  function blockOf(name: string, nextName: string): string {
    const start = SOURCE.indexOf("      " + name + ": {");
    const end = SOURCE.indexOf("      " + nextName + ": {", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return SOURCE.slice(start, end);
  }

  it("templates / outros 不再有 unknown，写入返回 id 而不是整行", () => {
    const templates = blockOf("templates", "outros");
    expect(templates).not.toMatch(/=>\s*Promise<unknown>/);
    // create 返回的是新行 id（服务层 return id），界面过去要自己去猜拿到的到底是什么。
    expect(templates).toContain("IpcResult<string>");
    expect(templates).toContain("IpcResult<PresentationTemplateRow[]>");
    expect(templates).toContain("IpcResult<void>");

    const outros = blockOf("outros", "batches");
    expect(outros).not.toMatch(/=>\s*Promise<unknown>/);
    expect(outros).toContain("IpcResult<OutroRow[]>");
    expect(outros).toContain("IpcResult<string>");
  });

  it("backup / diagnostics 用共享结构，且恢复结果能读到新工程 id", () => {
    const backup = blockOf("backup", "diagnostics");
    expect(backup).not.toMatch(/=>\s*Promise<unknown>/);
    expect(backup).toContain("IpcResult<BackupCreateResult>");
    expect(backup).toContain("IpcResult<BackupPreviewRow>");
    expect(backup).toContain("IpcResult<BackupRestoreResult>");

    const diagnostics = blockOf("diagnostics", "update");
    expect(diagnostics).not.toMatch(/=>\s*Promise<unknown>/);
    expect(diagnostics).toContain("IpcResult<DiagnosticsInfoRow>");
    expect(diagnostics).toContain("IpcResult<DiagnosticsExportRow>");
  });

  it("服务层的结构体与共享 DTO 等价（同一个形状不许写两份走样）", () => {
    const maintenance = readFileSync(join(ROOT, "src", "shared", "dto", "maintenance.ts"), "utf8");
    for (const name of ["BackupManifestRow", "BackupCreateResult", "BackupPreviewRow", "BackupRestoreResult", "DiagnosticsInfoRow", "DiagnosticsExportRow"]) {
      expect(maintenance).toContain("export interface " + name);
    }
    // 服务层保留自己的名字，但字段必须一致：这里靠类型断言而不是字符串比对。
    const service = readFileSync(join(ROOT, "src", "main", "services", "backup-service.ts"), "utf8");
    // 服务层不再自己声明形状，只留别名：改共享 DTO 就是改服务层。
    expect(service).toContain("export type BackupManifest = BackupManifestRow;");
    expect(service).toContain("export type BackupPreview = BackupPreviewRow;");
    expect(service).not.toContain("export interface BackupManifest {");

    const diagnostics = readFileSync(join(ROOT, "src", "main", "services", "diagnostics-service.ts"), "utf8");
    expect(diagnostics).toContain("export type DiagnosticsInfo = DiagnosticsInfoRow;");
    expect(diagnostics).toContain("export type DiagnosticsExportResult = DiagnosticsExportRow;");
    expect(diagnostics).not.toContain("export interface DiagnosticsInfo {");
  });

  it("模板与片尾的行定义在 shared，main 只是转出", () => {
    const presentation = readFileSync(join(ROOT, "src", "shared", "dto", "presentation.ts"), "utf8");
    expect(presentation).toContain("export interface PresentationTemplateRow");
    expect(presentation).toContain("export interface OutroRow");
    const service = readFileSync(join(ROOT, "src", "main", "services", "template-library-service.ts"), "utf8");
    expect(service).toContain("export type { OutroRow, PresentationTemplateRow };");
    expect(service).toContain("as unknown as PresentationTemplateRow[]");
  });
});

describe("批次分组：估算、校验、相似度与分配都已类型化", () => {
  function blockOf(name: string, nextName: string): string {
    const start = SOURCE.indexOf("      " + name + ": {");
    const end = SOURCE.indexOf("      " + nextName + ": {", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return SOURCE.slice(start, end);
  }

  it("预算与行结构用共享 DTO，创建/列表带预算状态", () => {
    const batch = blockOf("batches", "approvals");
    expect(batch).toContain("IpcResult<BatchWithBudgetRow>");
    expect(batch).toContain("IpcResult<BatchWithBudgetRow[]>");
    expect(batch).toContain("IpcResult<BatchEstimateRow>");
    // 校验与相似度过去也是 unknown：界面拿到结论却不知道字段名。
    expect(batch).toContain("IpcResult<VariantValidationRow>");
    expect(batch).toContain("IpcResult<VariantSimilarityRow[]>");
    expect(batch).toContain("IpcResult<TemplateAssignmentRow>");
    expect(batch).toContain("IpcResult<BatchPackagingAssignmentsRow>");
  });

  it("预算状态与校验结论在服务层只剩别名", () => {
    const budget = readFileSync(join(ROOT, "src", "main", "services", "budget-service.ts"), "utf8");
    expect(budget).toContain("export type BudgetStatus = BudgetStatusRow;");
    expect(budget).not.toContain("export interface BudgetStatus {");

    const validator = readFileSync(join(ROOT, "src", "main", "services", "variant-validator.ts"), "utf8");
    expect(validator).toContain("export type VariantValidation = VariantValidationRow;");
    expect(validator).not.toContain("export interface VariantValidation {");
  });

  it("batch dto 覆盖预算 severity 的五个取值", () => {
    const dto = readFileSync(join(ROOT, "src", "shared", "dto", "batch.ts"), "utf8");
    for (const severity of ["unset", "ok", "at_limit", "over", "unknown"]) {
      expect(dto).toContain("\"" + severity + "\"");
    }
    expect(dto).toContain("export interface BatchEstimateRow");
    expect(dto).toContain("assumptions: string[];");
  });
});
