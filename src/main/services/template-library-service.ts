import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import type { OutroRow, PresentationTemplateRow } from "../../shared/dto/presentation";

export type { OutroRow, PresentationTemplateRow };

export type AssignmentStrategy = "balanced_rotation" | "random" | "content_match" | "brand_consistency" | "grouped_batch";

function assertLocalFile(filePath: string) {
  if (!filePath.trim()) throw new Error("素材路径不能为空");
  let stat: fs.Stats;
  try { stat = fs.statSync(filePath); } catch { throw new Error("模板或片尾素材文件不存在"); }
  if (!stat.isFile()) throw new Error("模板或片尾素材路径必须指向文件");
}

function assertProjectScope(db: ReturnType<typeof getDatabase>, projectId: string, resourceProjectId: string | null) {
  if (resourceProjectId !== null && resourceProjectId !== projectId) {
    throw new Error("模板或片尾不属于当前项目");
  }
}

function stableIndex(value: string, length: number): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % length;
}

function tagsOf(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function chooseResourceIndex(
  strategy: AssignmentStrategy,
  variant: { id: string; title: string; hook: string; strategy_type: string },
  tags: string[][],
  variantIndex: number,
  groupOffsets: Map<string, number>
): number {
  if (strategy === "brand_consistency") return 0;
  if (strategy === "random") return stableIndex(variant.id, tags.length);
  if (strategy === "content_match") {
    const haystack = `${variant.title} ${variant.hook} ${variant.strategy_type}`.toLowerCase();
    const scores = tags.map((items) => items.reduce((score, tag) => score + (haystack.includes(tag.toLowerCase()) ? 1 : 0), 0));
    const max = Math.max(...scores);
    if (max > 0) return scores.findIndex((score) => score === max);
    return variantIndex % tags.length;
  }
  if (strategy === "grouped_batch") {
    const offset = groupOffsets.get(variant.strategy_type) ?? 0;
    groupOffsets.set(variant.strategy_type, offset + 1);
    return offset % tags.length;
  }
  return variantIndex % tags.length;
}

export function createTemplate(input: {
  projectId?: string | null;
  name: string;
  description?: string;
  assetPath: string;
  assetKind: "image" | "video";
  contentTags?: string[];
  definition?: Record<string, unknown>;
}, db = getDatabase()) {
  if (!input.name.trim()) throw new Error("模板名称不能为空");
  assertLocalFile(input.assetPath);
  if (input.projectId && !db.prepare("SELECT id FROM projects WHERE id = ?").get(input.projectId)) throw new Error("项目不存在");
  const id = randomUUID();
  db.prepare(`INSERT INTO presentation_templates
    (id, project_id, name, description, asset_path, asset_kind, content_tags_json, definition_json, variables_json, display_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'persistent')`).run(
    id, input.projectId ?? null, input.name.trim(), input.description?.trim() ?? "",
    input.assetPath, input.assetKind, JSON.stringify(input.contentTags ?? []),
    JSON.stringify(input.definition ?? {}), JSON.stringify([{ key: "project_name", source: "project.name" }])
  );
  return id;
}

export function updateTemplate(input: {
  projectId: string; templateId: string; name: string; description?: string; assetPath: string; assetKind: "image" | "video";
  contentTags?: string[]; definition?: Record<string, unknown>; enabled?: boolean;
}, db = getDatabase()) {
  if (!input.name.trim()) throw new Error("模板名称不能为空");
  assertLocalFile(input.assetPath);
  const current = db.prepare("SELECT project_id FROM presentation_templates WHERE id = ?").get(input.templateId) as { project_id: string | null } | undefined;
  if (!current) throw new Error("模板不存在");
  assertProjectScope(db, input.projectId, current.project_id);
  const result = db.prepare(`UPDATE presentation_templates SET
    name = ?, description = ?, asset_path = ?, asset_kind = ?, content_tags_json = ?, definition_json = ?,
    version = version + 1, enabled = ?, updated_at = datetime('now') WHERE id = ?`).run(
    input.name.trim(), input.description?.trim() ?? "", input.assetPath, input.assetKind,
    JSON.stringify(input.contentTags ?? []), JSON.stringify(input.definition ?? {}),
    input.enabled === false ? 0 : 1, input.templateId
  );
  if (result.changes === 0) throw new Error("模板不存在");
}

export function listTemplates(projectId?: string, db = getDatabase()): PresentationTemplateRow[] {
  if (projectId) {
    return db.prepare(`SELECT * FROM presentation_templates
      WHERE enabled = 1 AND (project_id IS NULL OR project_id = ?)
      ORDER BY project_id IS NOT NULL DESC, name`).all(projectId) as unknown as PresentationTemplateRow[];
  }
  return db.prepare("SELECT * FROM presentation_templates WHERE enabled = 1 ORDER BY name").all() as unknown as PresentationTemplateRow[];
}

export function createOutro(input: {
  projectId?: string | null; name: string; contentText?: string; assetPath?: string | null;
  assetKind?: "text" | "image" | "video"; contentTags?: string[];
}, db = getDatabase()) {
  if (!input.name.trim()) throw new Error("片尾名称不能为空");
  const contentText = input.contentText?.trim() ?? "";
  const assetPath = input.assetPath?.trim() || null;
  if (!contentText && !assetPath) throw new Error("片尾至少需要文案或一个素材文件");
  if (assetPath) assertLocalFile(assetPath);
  if (input.projectId && !db.prepare("SELECT id FROM projects WHERE id = ?").get(input.projectId)) throw new Error("项目不存在");
  const id = randomUUID();
  db.prepare(`INSERT INTO outro_library
    (id, project_id, name, content_text, asset_path, asset_kind, content_tags_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    id, input.projectId ?? null, input.name.trim(), contentText, assetPath,
    input.assetKind ?? (assetPath ? "video" : "text"), JSON.stringify(input.contentTags ?? [])
  );
  return id;
}

export function updateOutro(input: {
  projectId: string; outroId: string; name: string; contentText?: string; assetPath?: string | null;
  assetKind: "text" | "image" | "video"; contentTags?: string[]; enabled?: boolean;
}, db = getDatabase()) {
  if (!input.name.trim()) throw new Error("片尾名称不能为空");
  const contentText = input.contentText?.trim() ?? "";
  const assetPath = input.assetPath?.trim() || null;
  if (!contentText && !assetPath) throw new Error("片尾至少需要文案或一个素材文件");
  if (assetPath) assertLocalFile(assetPath);
  const current = db.prepare("SELECT project_id FROM outro_library WHERE id = ?").get(input.outroId) as { project_id: string | null } | undefined;
  if (!current) throw new Error("片尾不存在");
  assertProjectScope(db, input.projectId, current.project_id);
  const result = db.prepare(`UPDATE outro_library SET
    name = ?, content_text = ?, asset_path = ?, asset_kind = ?, content_tags_json = ?,
    version = version + 1, enabled = ?, updated_at = datetime('now') WHERE id = ?`).run(
    input.name.trim(), contentText, assetPath, input.assetKind, JSON.stringify(input.contentTags ?? []),
    input.enabled === false ? 0 : 1, input.outroId
  );
  if (result.changes === 0) throw new Error("片尾不存在");
}

export function listOutros(projectId?: string, db = getDatabase()): OutroRow[] {
  if (projectId) {
    return db.prepare(`SELECT * FROM outro_library
      WHERE enabled = 1 AND (project_id IS NULL OR project_id = ?)
      ORDER BY project_id IS NOT NULL DESC, name`).all(projectId) as unknown as OutroRow[];
  }
  return db.prepare("SELECT * FROM outro_library WHERE enabled = 1 ORDER BY name").all() as unknown as OutroRow[];
}

export function assignTemplatesToBatch(
  batchId: string,
  templateIds: string[],
  strategy: AssignmentStrategy = "balanced_rotation",
  db = getDatabase()
) {
  const batch = db.prepare("SELECT project_id FROM batches WHERE id = ?").get(batchId) as { project_id: string } | undefined;
  if (!batch) throw new Error("批次不存在");
  const uniqueIds = [...new Set(templateIds)];
  if (uniqueIds.length === 0) throw new Error("请至少选择一个模板");
  const project = db.prepare("SELECT name FROM projects WHERE id = ?").get(batch.project_id) as { name: string };
  const templates = uniqueIds.map((id) => {
    const row = db.prepare("SELECT * FROM presentation_templates WHERE id = ? AND enabled = 1").get(id) as
      | { id: string; project_id: string | null; name: string; description: string; asset_path: string; asset_kind: string; content_tags_json: string; definition_json: string; variables_json: string; display_mode: string; version: number }
      | undefined;
    if (!row) throw new Error(`模板不存在或已停用: ${id}`);
    assertProjectScope(db, batch.project_id, row.project_id);
    return row;
  });
  const variants = db.prepare("SELECT id, title, hook, strategy_type FROM variants WHERE batch_id = ? ORDER BY created_at, rowid").all(batchId) as
    Array<{ id: string; title: string; hook: string; strategy_type: string }>;
  if (variants.length === 0) throw new Error("批次尚无成片方案，不能分配模板");

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM variant_template_assignments WHERE variant_id IN (SELECT id FROM variants WHERE batch_id = ?)").run(batchId);
    db.prepare("DELETE FROM batch_template_selections WHERE batch_id = ?").run(batchId);
    const selection = db.prepare("INSERT INTO batch_template_selections (batch_id, template_id, assignment_strategy, selection_order) VALUES (?, ?, ?, ?)");
    templates.forEach((template, index) => selection.run(batchId, template.id, strategy, index));
    const groupOffsets = new Map<string, number>();
    const insert = db.prepare(`INSERT INTO variant_template_assignments
      (id, variant_id, template_id, assignment_strategy, assignment_order, template_version, snapshot_json)
      VALUES (?, ?, ?, ?, 0, ?, ?)`);
    for (const [index, variant] of variants.entries()) {
      const selectedIndex = chooseResourceIndex(strategy, variant, templates.map((item) => tagsOf(item.content_tags_json)), index, groupOffsets);
      const template = templates[selectedIndex];
      const snapshot = {
        templateId: template.id, templateName: template.name, templateVersion: template.version,
        assetPath: template.asset_path, assetKind: template.asset_kind, displayMode: "persistent",
        definition: JSON.parse(template.definition_json || "{}"),
        variableBindings: { project_name: project.name },
      };
      insert.run(randomUUID(), variant.id, template.id, strategy, template.version, JSON.stringify(snapshot));
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { variantCount: variants.length, selectedTemplateCount: templates.length, strategy };
}

export function assignOutrosToBatch(
  batchId: string,
  outroIds: string[],
  strategy: AssignmentStrategy = "balanced_rotation",
  db = getDatabase()
) {
  const batch = db.prepare("SELECT project_id FROM batches WHERE id = ?").get(batchId) as { project_id: string } | undefined;
  if (!batch) throw new Error("批次不存在");
  const uniqueIds = [...new Set(outroIds)];
  if (uniqueIds.length === 0) throw new Error("请至少选择一个片尾");
  const outros = uniqueIds.map((id) => {
    const row = db.prepare("SELECT * FROM outro_library WHERE id = ? AND enabled = 1").get(id) as
      | { id: string; project_id: string | null; name: string; content_text: string; asset_path: string | null; asset_kind: string; content_tags_json: string; version: number }
      | undefined;
    if (!row) throw new Error(`片尾不存在或已停用: ${id}`);
    assertProjectScope(db, batch.project_id, row.project_id);
    return row;
  });
  const variants = db.prepare("SELECT id, title, hook, strategy_type FROM variants WHERE batch_id = ? ORDER BY created_at, rowid").all(batchId) as
    Array<{ id: string; title: string; hook: string; strategy_type: string }>;
  if (variants.length === 0) throw new Error("批次尚无成片方案，不能分配片尾");

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM variant_outro_assignments WHERE variant_id IN (SELECT id FROM variants WHERE batch_id = ?)").run(batchId);
    db.prepare("DELETE FROM batch_outro_selections WHERE batch_id = ?").run(batchId);
    const selection = db.prepare("INSERT INTO batch_outro_selections (batch_id, outro_id, assignment_strategy, selection_order) VALUES (?, ?, ?, ?)");
    outros.forEach((outro, index) => selection.run(batchId, outro.id, strategy, index));
    const groupOffsets = new Map<string, number>();
    const insert = db.prepare(`INSERT INTO variant_outro_assignments
      (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json)
      VALUES (?, ?, ?, ?, ?, ?)`);
    for (const [index, variant] of variants.entries()) {
      const selectedIndex = chooseResourceIndex(strategy, variant, outros.map((item) => tagsOf(item.content_tags_json)), index, groupOffsets);
      const outro = outros[selectedIndex];
      const snapshot = {
        outroId: outro.id, outroName: outro.name, outroVersion: outro.version,
        contentText: outro.content_text, assetPath: outro.asset_path, assetKind: outro.asset_kind,
      };
      insert.run(randomUUID(), variant.id, outro.id, strategy, outro.version, JSON.stringify(snapshot));
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { variantCount: variants.length, selectedOutroCount: outros.length, strategy };
}

export interface VariantOutroAssignment {
  outroId: string;
  name: string;
  assetPath: string | null;
  assetKind: string;
  contentText: string;
  version: number;
}

/**
 * Reads the outro assigned to each variant, scoped to one project. Batch-scoped lookups
 * are not enough: the draft stage works from variant ids, and a variant from another
 * project must never contribute an outro here.
 */
export function listOutrosForVariants(projectId: string, variantIds: string[], db = getDatabase()): Map<string, VariantOutroAssignment> {
  const assigned = new Map<string, VariantOutroAssignment>();
  if (variantIds.length === 0) return assigned;
  const placeholders = variantIds.map(() => "?").join(",");
  const rows = db.prepare(`SELECT a.variant_id, o.id AS outro_id, o.name, o.asset_path, o.asset_kind, o.content_text, o.version
    FROM variant_outro_assignments a
    JOIN outro_library o ON o.id = a.outro_id
    JOIN variants v ON v.id = a.variant_id
    JOIN batches b ON b.id = v.batch_id
    WHERE b.project_id = ? AND v.id IN (${placeholders}) AND o.enabled = 1
      AND (o.project_id IS NULL OR o.project_id = ?)`).all(projectId, ...variantIds, projectId) as
    Array<{ variant_id: string; outro_id: string; name: string; asset_path: string | null; asset_kind: string; content_text: string; version: number }>;
  for (const row of rows) {
    assigned.set(row.variant_id, {
      outroId: row.outro_id,
      name: row.name,
      assetPath: row.asset_path,
      assetKind: row.asset_kind,
      contentText: row.content_text,
      version: row.version,
    });
  }
  return assigned;
}

export interface VariantTemplateAssignment {
  templateId: string;
  name: string;
  assetPath: string;
  assetKind: string;
  version: number;
}

/** Project-scoped template assignment per variant, used when building the draft overlay track. */
export function listTemplatesForVariants(projectId: string, variantIds: string[], db = getDatabase()): Map<string, VariantTemplateAssignment> {
  const assigned = new Map<string, VariantTemplateAssignment>();
  if (variantIds.length === 0) return assigned;
  const placeholders = variantIds.map(() => "?").join(",");
  const rows = db.prepare(`SELECT a.variant_id, t.id AS template_id, t.name, t.asset_path, t.asset_kind, t.version
    FROM variant_template_assignments a
    JOIN presentation_templates t ON t.id = a.template_id
    JOIN variants v ON v.id = a.variant_id
    JOIN batches b ON b.id = v.batch_id
    WHERE b.project_id = ? AND v.id IN (${placeholders}) AND t.enabled = 1
      AND (t.project_id IS NULL OR t.project_id = ?)`).all(projectId, ...variantIds, projectId) as
    Array<{ variant_id: string; template_id: string; name: string; asset_path: string; asset_kind: string; version: number }>;
  for (const row of rows) {
    assigned.set(row.variant_id, {
      templateId: row.template_id,
      name: row.name,
      assetPath: row.asset_path,
      assetKind: row.asset_kind,
      version: row.version,
    });
  }
  return assigned;
}

export function listBatchPackagingAssignments(batchId: string, projectId: string, db = getDatabase()) {
  const batch = db.prepare("SELECT project_id FROM batches WHERE id = ?").get(batchId) as { project_id: string } | undefined;
  if (!batch || batch.project_id !== projectId) throw new Error("批次不存在或不属于当前项目");
  return {
    templates: db.prepare(`SELECT a.*, v.title AS variant_title FROM variant_template_assignments a
      JOIN variants v ON v.id = a.variant_id WHERE v.batch_id = ? ORDER BY v.created_at, a.assignment_order`).all(batchId),
    outros: db.prepare(`SELECT a.*, v.title AS variant_title FROM variant_outro_assignments a
      JOIN variants v ON v.id = a.variant_id WHERE v.batch_id = ? ORDER BY v.created_at`).all(batchId),
  };
}
