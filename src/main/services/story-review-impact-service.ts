import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../database/connection";

export type ReviewItemType = "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link";

export interface ReviewImpact {
  itemType: ReviewItemType;
  itemId: string;
  affectedCandidates: number;
  affectedVariants: number;
  pendingReviews: number;
  suggestion: string;
}

const TABLE_BY_TYPE: Record<ReviewItemType, string> = {
  entity: "story_entities",
  relation: "story_relations",
  event: "story_events",
  event_link: "story_event_links",
  thread: "story_threads",
  candidate_link: "candidate_story_links",
};

/**
 * SPEC-04：人工校正后告诉用户"这次改动会影响哪些下游"，而不是让用户猜。
 * 只读查询，不改任何记录；真正的重算仍由用户在工作流里显式启动。
 * 只统计能精确追溯到高光候选的关联；间接关联如实报 0，不夸大影响面。
 */
export function describeReviewImpact(
  projectId: string,
  itemType: ReviewItemType,
  itemId: string,
  db: DatabaseSync = getDatabase()
): ReviewImpact {
  const table = TABLE_BY_TYPE[itemType];
  const exists = db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND project_id = ?`).get(itemId, projectId);
  if (!exists) throw new Error("校正记录不存在或不属于当前项目");

  let candidateIds: string[] = [];
  if (itemType === "candidate_link") {
    candidateIds = (db.prepare(
      "SELECT candidate_id FROM candidate_story_links WHERE id = ? AND project_id = ?"
    ).all(itemId, projectId) as Array<{ candidate_id: string }>).map((row) => row.candidate_id);
  } else if (itemType === "thread") {
    candidateIds = (db.prepare(
      "SELECT DISTINCT candidate_id FROM candidate_story_links WHERE thread_id = ? AND project_id = ?"
    ).all(itemId, projectId) as Array<{ candidate_id: string }>).map((row) => row.candidate_id);
  } else if (itemType === "event") {
    candidateIds = (db.prepare(
      "SELECT DISTINCT candidate_id FROM candidate_story_links WHERE event_id = ? AND project_id = ?"
    ).all(itemId, projectId) as Array<{ candidate_id: string }>).map((row) => row.candidate_id);
  } else if (itemType === "event_link") {
    candidateIds = (db.prepare(
      `SELECT DISTINCT l.candidate_id
       FROM candidate_story_links l
       JOIN story_event_links el
         ON (el.from_event_id = l.event_id AND el.to_event_id = ?)
         OR (el.to_event_id = l.event_id AND el.from_event_id = ?)
       WHERE l.project_id = ? AND el.id = ?`
    ).all(itemId, itemId, projectId, itemId) as Array<{ candidate_id: string }>).map((row) => row.candidate_id);
  }

  let affectedVariants = 0;
  if (candidateIds.length > 0) {
    const placeholders = candidateIds.map(() => "?").join(", ");
    const result = db.prepare(
      `SELECT COUNT(DISTINCT vs.variant_id) AS c
       FROM variant_segments vs
       WHERE vs.candidate_id IN (${placeholders})`
    ).get(...candidateIds) as { c: number };
    affectedVariants = result.c;
  }

  const pending = db.prepare(
    `SELECT (
       (SELECT COUNT(*) FROM story_entities WHERE project_id = ? AND review_status = 'needs_review') +
       (SELECT COUNT(*) FROM story_events WHERE project_id = ? AND review_status = 'needs_review') +
       (SELECT COUNT(*) FROM candidate_story_links WHERE project_id = ? AND review_status = 'needs_review')
     ) AS c`
  ).get(projectId, projectId, projectId) as { c: number };

  let suggestion: string;
  if (affectedVariants > 0) {
    suggestion = `该判断关联 ${candidateIds.length} 个高光候选、${affectedVariants} 条成片方案。确认后建议重新生成策划；旧方案会保留为新版本，不会被覆盖。`;
  } else if (candidateIds.length > 0) {
    suggestion = `该判断关联 ${candidateIds.length} 个高光候选。确认后建议重新审核这些候选。`;
  } else {
    suggestion = "当前没有可直接追溯的高光候选或成片方案（人物/关系为间接关联）。可安全确认或驳回；如需重算请在工作流里显式启动。";
  }

  return {
    itemType,
    itemId,
    affectedCandidates: candidateIds.length,
    affectedVariants,
    pendingReviews: pending.c,
    suggestion,
  };
}
