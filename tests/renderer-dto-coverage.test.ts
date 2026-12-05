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
const UNKNOWN_RETURN_BASELINE = 138;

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
    expect(block).toContain("ScanResult<ScanRunDto | null>");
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
    expect(block).toContain("ScanResult<ProjectRowDto[]>");
    expect(block).toContain("ScanResult<ProjectRelocationPlanDto>"); // 迁移计划要能读 digest
    expect(block).toContain("ScanResult<SampleProjectDto>");
  });

  it("assets 区分「列表行」与「单行」", () => {
    const block = blockOf("assets", "scan");
    // 注释里提到 Promise<unknown> 是说明文字，只断言返回值本身。
    expect(block).not.toMatch(/=>\s*Promise<unknown>/);
    // list 带 analysis_status/pending_candidates 等派生列，单行没有：混用会读到 undefined。
    expect(block).toContain("ScanResult<AssetListRowDto[]>");
    expect(block).toContain("ScanResult<AssetRowDto>");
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
