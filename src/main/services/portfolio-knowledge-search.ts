import { getDatabase } from "../database/connection";

export type PortfolioKnowledgeHit = {
  kind: "entity" | "event" | "relation" | "thread";
  projectId: string;
  projectName: string;
  title: string;
  summary: string;
  episodeOrder: number | null;
  sourceStartMs: number | null;
  sourceEndMs: number | null;
  updatedAt: string;
};

export function searchPortfolioKnowledge(query: string, limit = 40): PortfolioKnowledgeHit[] {
  const normalized = query.trim();
  if (normalized.length < 1 || normalized.length > 80 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error("跨项目剧情知识检索词无效（1–80 个字符）");
  }
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT * FROM (
      SELECT 'entity' AS kind, p.id AS projectId, p.name AS projectName,
        e.canonical_name AS title, e.description AS summary,
        NULL AS episodeOrder, NULL AS sourceStartMs, NULL AS sourceEndMs,
        e.updated_at AS updatedAt
      FROM story_entities e JOIN projects p ON p.id=e.project_id
      WHERE e.review_status='human_confirmed'
        AND (instr(lower(e.canonical_name), lower(?))>0
          OR instr(lower(e.name), lower(?))>0
          OR instr(lower(e.aliases_json), lower(?))>0
          OR instr(lower(e.description), lower(?))>0)

      UNION ALL

      SELECT 'event' AS kind, p.id AS projectId, p.name AS projectName,
        e.title AS title, e.description AS summary,
        e.episode_order AS episodeOrder, e.source_start_ms AS sourceStartMs,
        e.source_end_ms AS sourceEndMs, e.updated_at AS updatedAt
      FROM story_events e JOIN projects p ON p.id=e.project_id
      WHERE e.review_status='human_confirmed'
        AND (instr(lower(e.title), lower(?))>0 OR instr(lower(e.description), lower(?))>0)

      UNION ALL

      SELECT 'relation' AS kind, p.id AS projectId, p.name AS projectName,
        subject.canonical_name || ' · ' || r.relation_type || ' · ' || object.canonical_name AS title,
        r.description AS summary,
        NULL AS episodeOrder, NULL AS sourceStartMs, NULL AS sourceEndMs,
        r.updated_at AS updatedAt
      FROM story_relations r
      JOIN projects p ON p.id=r.project_id
      JOIN story_entities subject ON subject.id=r.subject_entity_id
      JOIN story_entities object ON object.id=r.object_entity_id
      WHERE r.review_status='human_confirmed'
        AND subject.review_status='human_confirmed'
        AND object.review_status='human_confirmed'
        AND (instr(lower(subject.canonical_name), lower(?))>0
          OR instr(lower(object.canonical_name), lower(?))>0
          OR instr(lower(r.relation_type), lower(?))>0
          OR instr(lower(r.description), lower(?))>0)

      UNION ALL

      SELECT 'thread' AS kind, p.id AS projectId, p.name AS projectName,
        t.title AS title, t.description AS summary,
        NULL AS episodeOrder, NULL AS sourceStartMs, NULL AS sourceEndMs,
        t.updated_at AS updatedAt
      FROM story_threads t JOIN projects p ON p.id=t.project_id
      WHERE t.review_status='human_confirmed'
        AND (instr(lower(t.title), lower(?))>0 OR instr(lower(t.description), lower(?))>0)
    )
    ORDER BY updatedAt DESC, projectName ASC, title ASC
    LIMIT ?
  `).all(
    normalized, normalized, normalized, normalized,
    normalized, normalized,
    normalized, normalized, normalized, normalized,
    normalized, normalized,
    boundedLimit,
  ) as PortfolioKnowledgeHit[];
  return rows;
}
