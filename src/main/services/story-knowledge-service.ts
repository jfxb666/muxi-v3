import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../database/connection";

type Confidence = "low" | "medium" | "high";
type ReviewStatus = "inferred" | "needs_review" | "human_confirmed" | "rejected";

function confidence(value: Confidence | undefined): Confidence {
  return value ?? "medium";
}

function reviewStatus(value: ReviewStatus | undefined): ReviewStatus {
  return value ?? "needs_review";
}

function assertProjectAsset(db: DatabaseSync, projectId: string, assetId: string) {
  const row = db.prepare("SELECT id, duration_ms FROM assets WHERE id = ? AND project_id = ?").get(assetId, projectId) as
    | { id: string; duration_ms: number | null }
    | undefined;
  if (!row) throw new Error("素材不存在或不属于当前项目");
  return row;
}

function assertProjectEntity(db: DatabaseSync, projectId: string, entityId: string) {
  const row = db.prepare("SELECT id FROM story_entities WHERE id = ? AND project_id = ?").get(entityId, projectId);
  if (!row) throw new Error("人物或实体不存在或不属于当前项目");
}

function assertProjectEvent(db: DatabaseSync, projectId: string, eventId: string) {
  const row = db.prepare("SELECT id FROM story_events WHERE id = ? AND project_id = ?").get(eventId, projectId);
  if (!row) throw new Error("剧情事件不存在或不属于当前项目");
}

function attachEvidence(
  db: DatabaseSync,
  projectId: string,
  ownerType: "entity" | "relation" | "event" | "event_link" | "thread",
  ownerId: string,
  evidenceIds: string[] = [],
  evidenceRole = "supports",
  level: Confidence = "medium"
) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO story_evidence_links (id, project_id, owner_type, owner_id, evidence_id, evidence_role, confidence) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const evidenceId of [...new Set(evidenceIds)]) {
    const evidence = db.prepare("SELECT id FROM evidence WHERE id = ? AND project_id = ?").get(evidenceId, projectId);
    if (!evidence) throw new Error(`证据不存在或不属于当前项目: ${evidenceId}`);
    insert.run(randomUUID(), projectId, ownerType, ownerId, evidenceId, evidenceRole, level);
  }
}

export interface CreateStoryEntityInput {
  projectId: string;
  entityType: "person" | "place" | "organization" | "object" | "unknown";
  name: string;
  canonicalName?: string;
  aliases?: string[];
  description?: string;
  confidence?: Confidence;
  reviewStatus?: ReviewStatus;
  evidenceIds?: string[];
}

export function createStoryEntity(input: CreateStoryEntityInput, db = getDatabase()) {
  const name = input.name.trim();
  if (!name) throw new Error("实体名称不能为空");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO story_entities
      (id, project_id, entity_type, name, canonical_name, aliases_json, description, confidence, review_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.projectId, input.entityType, name, input.canonicalName?.trim() || name,
      JSON.stringify(input.aliases ?? []), input.description?.trim() ?? "",
      confidence(input.confidence), reviewStatus(input.reviewStatus)
    );
    attachEvidence(db, input.projectId, "entity", id, input.evidenceIds, "identifies", confidence(input.confidence));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export interface CreateStoryEventInput {
  projectId: string;
  sourceAssetId: string;
  episodeOrder: number;
  sourceStartMs: number;
  sourceEndMs: number;
  eventOrder: number;
  eventType?: string;
  title: string;
  description?: string;
  confidence?: Confidence;
  reviewStatus?: ReviewStatus;
  participantIds?: Array<{ entityId: string; role?: string }>;
  evidenceIds?: string[];
}

export function createStoryEvent(input: CreateStoryEventInput, db = getDatabase()) {
  if (!input.title.trim()) throw new Error("事件标题不能为空");
  if (!Number.isInteger(input.episodeOrder) || input.episodeOrder < 0) throw new Error("集数顺序必须是非负整数");
  if (!Number.isInteger(input.eventOrder) || input.eventOrder < 0) throw new Error("剧情顺序必须是非负整数");
  if (!Number.isInteger(input.sourceStartMs) || !Number.isInteger(input.sourceEndMs) || input.sourceStartMs < 0 || input.sourceEndMs <= input.sourceStartMs) {
    throw new Error("事件原片时间码无效");
  }
  const asset = assertProjectAsset(db, input.projectId, input.sourceAssetId);
  if (asset.duration_ms !== null && input.sourceEndMs > asset.duration_ms) throw new Error("事件时间码超出原视频时长");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO story_events
      (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, event_type, title, description, confidence, review_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.projectId, input.sourceAssetId, input.episodeOrder, input.sourceStartMs, input.sourceEndMs,
      input.eventOrder, input.eventType?.trim() || "plot", input.title.trim(), input.description?.trim() ?? "",
      confidence(input.confidence), reviewStatus(input.reviewStatus)
    );
    const participantInsert = db.prepare(
      "INSERT INTO story_event_participants (event_id, entity_id, participant_role) VALUES (?, ?, ?)"
    );
    for (const participant of input.participantIds ?? []) {
      assertProjectEntity(db, input.projectId, participant.entityId);
      participantInsert.run(id, participant.entityId, participant.role?.trim() || "participant");
    }
    attachEvidence(db, input.projectId, "event", id, input.evidenceIds, "describes", confidence(input.confidence));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createStoryRelation(input: {
  projectId: string; subjectEntityId: string; objectEntityId: string; relationType: string;
  description?: string; confidence?: Confidence; reviewStatus?: ReviewStatus; evidenceIds?: string[];
}, db = getDatabase()) {
  if (!input.relationType.trim()) throw new Error("关系类型不能为空");
  assertProjectEntity(db, input.projectId, input.subjectEntityId);
  assertProjectEntity(db, input.projectId, input.objectEntityId);
  if (input.subjectEntityId === input.objectEntityId) throw new Error("实体不能与自身建立关系");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO story_relations
      (id, project_id, subject_entity_id, object_entity_id, relation_type, description, confidence, review_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.projectId, input.subjectEntityId, input.objectEntityId, input.relationType.trim(),
      input.description?.trim() ?? "", confidence(input.confidence), reviewStatus(input.reviewStatus)
    );
    attachEvidence(db, input.projectId, "relation", id, input.evidenceIds, "supports", confidence(input.confidence));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createStoryEventLink(input: {
  projectId: string; fromEventId: string; toEventId: string;
  linkType: "causes" | "precedes" | "enables" | "reveals" | "contradicts" | "related";
  description?: string; confidence?: Confidence; reviewStatus?: ReviewStatus; evidenceIds?: string[];
}, db = getDatabase()) {
  assertProjectEvent(db, input.projectId, input.fromEventId);
  assertProjectEvent(db, input.projectId, input.toEventId);
  if (input.fromEventId === input.toEventId) throw new Error("事件不能关联自身");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO story_event_links
      (id, project_id, from_event_id, to_event_id, link_type, description, confidence, review_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.projectId, input.fromEventId, input.toEventId, input.linkType,
      input.description?.trim() ?? "", confidence(input.confidence), reviewStatus(input.reviewStatus)
    );
    attachEvidence(db, input.projectId, "event_link", id, input.evidenceIds, "supports", confidence(input.confidence));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createStoryThread(input: {
  projectId: string; threadType: "conflict" | "emotion" | "suspense"; title: string; description?: string;
  confidence?: Confidence; reviewStatus?: ReviewStatus;
  events?: Array<{ eventId: string; role?: string }>; evidenceIds?: string[];
}, db = getDatabase()) {
  if (!input.title.trim()) throw new Error("剧情线标题不能为空");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO story_threads
      (id, project_id, thread_type, title, description, confidence, review_status)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.projectId, input.threadType, input.title.trim(), input.description?.trim() ?? "",
      confidence(input.confidence), reviewStatus(input.reviewStatus)
    );
    const insert = db.prepare(
      "INSERT INTO story_thread_events (thread_id, event_id, order_index, event_role) VALUES (?, ?, ?, ?)"
    );
    for (const [index, event] of (input.events ?? []).entries()) {
      assertProjectEvent(db, input.projectId, event.eventId);
      insert.run(id, event.eventId, index, event.role?.trim() || "develops");
    }
    attachEvidence(db, input.projectId, "thread", id, input.evidenceIds, "supports", confidence(input.confidence));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listStoryKnowledge(projectId: string, db = getDatabase()) {
  const entities = db.prepare("SELECT * FROM story_entities WHERE project_id = ? ORDER BY entity_type, canonical_name").all(projectId);
  const relations = db.prepare("SELECT * FROM story_relations WHERE project_id = ? ORDER BY created_at").all(projectId);
  const events = db.prepare(`SELECT e.*, a.source_path
    FROM story_events e JOIN assets a ON a.id = e.source_asset_id
    WHERE e.project_id = ? ORDER BY e.episode_order, e.source_start_ms, e.event_order`).all(projectId);
  const eventParticipants = db.prepare(`SELECT p.* FROM story_event_participants p
    JOIN story_events e ON e.id = p.event_id WHERE e.project_id = ?`).all(projectId);
  const eventLinks = db.prepare("SELECT * FROM story_event_links WHERE project_id = ? ORDER BY created_at").all(projectId);
  const threads = db.prepare("SELECT * FROM story_threads WHERE project_id = ? ORDER BY thread_type, created_at").all(projectId);
  const threadEvents = db.prepare(`SELECT te.* FROM story_thread_events te
    JOIN story_threads t ON t.id = te.thread_id WHERE t.project_id = ? ORDER BY te.thread_id, te.order_index`).all(projectId);
  const evidenceLinks = db.prepare("SELECT * FROM story_evidence_links WHERE project_id = ? ORDER BY created_at").all(projectId);
  return { entities, relations, events, eventParticipants, eventLinks, threads, threadEvents, evidenceLinks };
}
