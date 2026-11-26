import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";
import {
  assignOutrosToBatch, assignTemplatesToBatch, createOutro, createTemplate, listBatchPackagingAssignments,
  listOutrosForVariants, listTemplatesForVariants,
  updateTemplate, updateOutro,
} from "../src/main/services/template-library-service";

let db: InstanceType<typeof DatabaseSync>;
let tempDir: string;
let assetPath: string;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-template-test-"));
  assetPath = path.join(tempDir, "overlay.png");
  fs.writeFileSync(assetPath, Buffer.from("test-image"));
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '短剧甲', 'C:\\tmp\\p1'), ('p2', '短剧乙', 'C:\\tmp\\p2')").run();
  db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count) VALUES ('b1', 'p1', 'batch', 2, 1, 2)").run();
  db.prepare("INSERT INTO variants (id, batch_id, strategy_type, title, hook) VALUES ('v1', 'b1', '冲突爆发', '第一条', '当场对质'), ('v2', 'b1', '悬念递进', '第二条', '秘密曝光')").run();
});

afterEach(() => {
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("local template and outro library", () => {
  it("assigns selected templates by rotation and snapshots project-name bindings", () => {
    const first = createTemplate({ projectId: "p1", name: "模板A", assetPath, assetKind: "image" }, db);
    const second = createTemplate({ projectId: null, name: "模板B", assetPath, assetKind: "image" }, db);
    const result = assignTemplatesToBatch("b1", [first, second], "balanced_rotation", db);
    expect(result).toMatchObject({ variantCount: 2, selectedTemplateCount: 2, strategy: "balanced_rotation" });
    const assignments = db.prepare("SELECT template_id, template_version, snapshot_json FROM variant_template_assignments ORDER BY variant_id").all() as Array<{ template_id: string; template_version: number; snapshot_json: string }>;
    expect(assignments.map((item) => item.template_id)).toEqual([first, second]);
    expect(JSON.parse(assignments[0].snapshot_json)).toMatchObject({
      templateVersion: 1, displayMode: "persistent", variableBindings: { project_name: "短剧甲" },
    });
    updateTemplate({ projectId: "p1", templateId: first, name: "模板A新版", assetPath, assetKind: "image" }, db);
    const snapshot = db.prepare("SELECT template_version, snapshot_json FROM variant_template_assignments WHERE template_id = ?").get(first) as { template_version: number; snapshot_json: string };
    expect(snapshot.template_version).toBe(1);
    expect(JSON.parse(snapshot.snapshot_json).templateVersion).toBe(1);
  });

  it("assigns one outro per variant while rotating across a selected pool", () => {
    const ids = [
      createOutro({ projectId: "p1", name: "片尾一", contentText: "点击下方链接观看完整版" }, db),
      createOutro({ projectId: "p1", name: "片尾二", contentText: "更多精彩内容持续更新" }, db),
      createOutro({ projectId: null, name: "片尾三", contentText: "继续观看下一集" }, db),
    ];
    const result = assignOutrosToBatch("b1", ids, "balanced_rotation", db);
    expect(result).toMatchObject({ variantCount: 2, selectedOutroCount: 3 });
    const assignments = db.prepare("SELECT outro_id, snapshot_json FROM variant_outro_assignments ORDER BY variant_id").all() as Array<{ outro_id: string; snapshot_json: string }>;
    expect(assignments).toHaveLength(2);
    expect(assignments.map((item) => item.outro_id)).toEqual(ids.slice(0, 2));
    expect(JSON.parse(assignments[0].snapshot_json).contentText).toBe("点击下方链接观看完整版");
  });

  it("rejects cross-project templates and missing local media files", () => {
    const foreign = createTemplate({ projectId: "p2", name: "外部模板", assetPath, assetKind: "image" }, db);
    expect(() => assignTemplatesToBatch("b1", [foreign], "balanced_rotation", db)).toThrow(/不属于当前项目/);
    expect(() => updateTemplate({ projectId: "p1", templateId: foreign, name: "越权修改", assetPath, assetKind: "image" }, db)).toThrow(/不属于当前项目/);
    const foreignOutro = createOutro({ projectId: "p2", name: "外部片尾", contentText: "外部项目" }, db);
    expect(() => updateOutro({ projectId: "p1", outroId: foreignOutro, name: "越权片尾", contentText: "修改" , assetKind: "text" }, db)).toThrow(/不属于当前项目/);
    expect(() => createTemplate({ name: "缺失素材", assetPath: path.join(tempDir, "missing.png"), assetKind: "image" }, db)).toThrow(/文件不存在/);
  });

  it("returns the current per-variant packaging assignments", () => {
    const template = createTemplate({ name: "全局模板", assetPath, assetKind: "image" }, db);
    const outro = createOutro({ name: "全局片尾", contentText: "完整版见链接" }, db);
    assignTemplatesToBatch("b1", [template], "brand_consistency", db);
    assignOutrosToBatch("b1", [outro], "brand_consistency", db);
    const assignments = listBatchPackagingAssignments("b1", "p1", db);
    expect(assignments.templates).toHaveLength(2);
    expect(assignments.outros).toHaveLength(2);
  });

  it("resolves draft-stage packaging per variant and drops cross-project assets", () => {
    const local = createTemplate({ projectId: "p1", name: "本地模板", assetPath, assetKind: "image" }, db);
    const otherProject = createTemplate({ projectId: "p2", name: "乙项目模板", assetPath, assetKind: "image" }, db);
    const outro = createOutro({ projectId: "p1", name: "本地片尾", assetPath, assetKind: "image" }, db);
    assignTemplatesToBatch("b1", [local], "brand_consistency", db);
    assignOutrosToBatch("b1", [outro], "brand_consistency", db);
    // A second variant whose assignment points at another project must not leak into p1.
    db.prepare("INSERT INTO variant_template_assignments (id, variant_id, template_id, assignment_strategy, template_version, snapshot_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run("x1", "v1", otherProject, "brand_consistency", 1, "{}");
    const templates = listTemplatesForVariants("p1", ["v1", "v2"], db);
    expect(templates.get("v1")?.templateId).toBe(local);
    expect(templates.get("v2")?.name).toBe("本地模板");
    const outros = listOutrosForVariants("p1", ["v1", "v2"], db);
    expect(outros.get("v1")).toMatchObject({ name: "本地片尾", assetKind: "image", assetPath });
    expect(outros.get("v2")?.outroId).toBe(outro);
    expect(listTemplatesForVariants("p1", [], db).size).toBe(0);
  });
});
