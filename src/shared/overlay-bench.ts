import type { DatabaseSync } from "node:sqlite";

/**
 * 「素材没登记进 assets」的代价（§26.83）。
 *
 * 片尾/模板绑定的素材若没在 `assets` 里登记，生成 CEP 时会被**跳过并告警**（§26.3）。
 * 那句告警一直是文字，没人知道它到底会影响多少方案——于是把它数成数字：
 * 有多少条绑定、其中多少条会被跳过。
 */

export interface OverlayBindingBench {
  /** 项目内的片尾绑定数（只算 image/video，纯文本不参与）。 */
  outroBindings: number;
  outroUnregistered: number;
  templateBindings: number;
  templateUnregistered: number;
}

export interface OverlayBindingRow {
  path: string;
}

/** 一条没登记的绑定：告诉用户该去登记哪一个（§26.84）。 */
export interface UnregisteredOverlay {
  kind: "outro" | "template";
  name: string;
  path: string;
}

/** 与 `from-variant.ts` 的 `findOverlayAsset` 同口径：正反斜杠两种写法都算登记过。 */
export function isRegistered(path: string, registered: Set<string>): boolean {
  return registered.has(path);
}

export function overlayBindingBench(db: DatabaseSync, projectId?: string): OverlayBindingBench {
  const assetsQuery = `SELECT source_path FROM assets${projectId ? " WHERE project_id = ?" : ""}`;
  const assets = (projectId ? db.prepare(assetsQuery).all(projectId) : db.prepare(assetsQuery).all()) as unknown as Array<{
    source_path: string;
  }>;
  const registered = new Set(assets.map((row) => row.source_path));

  const outroQuery = `SELECT l.asset_path AS path, l.name AS name
     FROM variant_outro_assignments a
     JOIN outro_library l ON l.id = a.outro_id
     JOIN variants v ON v.id = a.variant_id
     JOIN batches b ON b.id = v.batch_id
     WHERE l.asset_path IS NOT NULL${projectId ? " AND b.project_id = ?" : ""}`;
  const outro = (projectId ? db.prepare(outroQuery).all(projectId) : db.prepare(outroQuery).all()) as unknown as Array<OverlayBindingRow & { name: string }>;

  const templateQuery = `SELECT t.asset_path AS path, t.name AS name
     FROM variant_template_assignments a
     JOIN presentation_templates t ON t.id = a.template_id
     JOIN variants v ON v.id = a.variant_id
     JOIN batches b ON b.id = v.batch_id
     WHERE 1 = 1${projectId ? " AND b.project_id = ?" : ""}`;
  const template = (projectId ? db.prepare(templateQuery).all(projectId) : db.prepare(templateQuery).all()) as unknown as Array<OverlayBindingRow & { name: string }>;

  return {
    outroBindings: outro.length,
    outroUnregistered: outro.filter((row) => !isRegistered(row.path, registered)).length,
    templateBindings: template.length,
    templateUnregistered: template.filter((row) => !isRegistered(row.path, registered)).length,
  };
}

/** 一句话说清「跳过+告警」会漏掉多少东西；没有绑定返回 null。 */
export function overlayBindingText(bench: OverlayBindingBench): string | null {
  const total = bench.outroBindings + bench.templateBindings;
  if (total === 0) return null;
  const skipped = bench.outroUnregistered + bench.templateUnregistered;
  if (skipped === 0) return `片尾/模板绑定 ${total} 条，素材都已登记，不会跳过`;
  return `片尾/模板绑定 ${total} 条，其中 ${skipped} 条的素材没登记进项目，生成 CEP 时会被跳过并告警`;
}

/**
 * 没登记的绑定明细（§26.84）。
 *
 * 汇总说「2 条会被跳过」还不够——用户要知道是哪两个，才能去登记。
 * 按 kind 分组、组内按名称排序，最多给 20 条：清单是行动指引，不是导出工具。
 */
export function unregisteredOverlays(
  db: DatabaseSync,
  projectId?: string,
  limit = 20
): UnregisteredOverlay[] {
  const assetsQuery = `SELECT source_path FROM assets${projectId ? " WHERE project_id = ?" : ""}`;
  const assets = (projectId ? db.prepare(assetsQuery).all(projectId) : db.prepare(assetsQuery).all()) as unknown as Array<{
    source_path: string;
  }>;
  const registered = new Set(assets.map((row) => row.source_path));

  const outroQuery = `SELECT l.asset_path AS path, l.name AS name
     FROM variant_outro_assignments a
     JOIN outro_library l ON l.id = a.outro_id
     JOIN variants v ON v.id = a.variant_id
     JOIN batches b ON b.id = v.batch_id
     WHERE l.asset_path IS NOT NULL${projectId ? " AND b.project_id = ?" : ""}`;
  const outro = (projectId ? db.prepare(outroQuery).all(projectId) : db.prepare(outroQuery).all()) as unknown as Array<{
    path: string;
    name: string;
  }>;

  const templateQuery = `SELECT t.asset_path AS path, t.name AS name
     FROM variant_template_assignments a
     JOIN presentation_templates t ON t.id = a.template_id
     JOIN variants v ON v.id = a.variant_id
     JOIN batches b ON b.id = v.batch_id
     WHERE 1 = 1${projectId ? " AND b.project_id = ?" : ""}`;
  const template = (projectId ? db.prepare(templateQuery).all(projectId) : db.prepare(templateQuery).all()) as unknown as Array<{
    path: string;
    name: string;
  }>;

  const rows: UnregisteredOverlay[] = [
    ...outro
      .filter((row) => !isRegistered(row.path, registered))
      .map((row) => ({ kind: "outro" as const, name: row.name, path: row.path })),
    ...template
      .filter((row) => !isRegistered(row.path, registered))
      .map((row) => ({ kind: "template" as const, name: row.name, path: row.path })),
  ];
  rows.sort((left, right) => (left.kind === right.kind ? left.name.localeCompare(right.name) : left.kind.localeCompare(right.kind)));
  return rows.slice(0, Math.max(0, limit));
}
