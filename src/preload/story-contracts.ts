/**
 * 剧情知识图谱类 IPC 的**入参**契约（纯类型、无 import，理由见 `ipc-contracts.ts`）。
 *
 * 这组的错位代价不在排版：实体、事件、关系、线索、线索-事件关联五张表通过 uuid 互相引用。
 * 字段名写错不会报错，只会把「张三」写成「张二」，或者把某条线索挂到另一个事件上（§25.167）。
 *
 * `itemType` / `reviewStatus` 是两个**不同**的枚举：前者是「审的是哪一种东西」，
 * 后者是「审成什么状态」。它们曾被写成同一个字面量集合，导致 `inferred` 被当成合法审阅结果。
 */

export type StoryItemType = "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link";

/** 写入时的初始状态：AI 推断出来的东西是 `inferred`。 */
export type StoryReviewStatus = "inferred" | "needs_review" | "human_confirmed" | "rejected";

/** 人审时可以落到的状态：不能把一条记录「审成 inferred」。 */
export type StoryReviewTarget = "needs_review" | "human_confirmed" | "rejected";

export type StoryConfidence = "low" | "medium" | "high";

export interface StoryReviewInput {
  projectId: string;
  itemType: StoryItemType;
  itemId: string;
  reviewStatus: StoryReviewTarget;
}

export interface StoryReviewImpactInput {
  projectId: string;
  itemType: StoryItemType;
  itemId: string;
}

export interface StoryEntityCreateInput {
  projectId: string;
  entityType: "person" | "place" | "organization" | "object" | "unknown";
  name: string;
  canonicalName?: string;
  aliases?: string[];
  description?: string;
  confidence?: StoryConfidence;
  reviewStatus?: StoryReviewStatus;
  evidenceIds?: string[];
}

export interface StoryEventCreateInput {
  projectId: string;
  sourceAssetId: string;
  episodeOrder: number;
  sourceStartMs: number;
  sourceEndMs: number;
  eventOrder: number;
  eventType?: string;
  title: string;
  description?: string;
  confidence?: StoryConfidence;
  reviewStatus?: StoryReviewStatus;
  participantIds?: Array<{ entityId: string; role?: string }>;
  evidenceIds?: string[];
}

export interface StoryRelationCreateInput {
  projectId: string;
  subjectEntityId: string;
  objectEntityId: string;
  relationType: string;
  description?: string;
  confidence?: StoryConfidence;
  reviewStatus?: StoryReviewStatus;
  evidenceIds?: string[];
}

export interface StoryEventLinkCreateInput {
  projectId: string;
  fromEventId: string;
  toEventId: string;
  linkType: "causes" | "precedes" | "enables" | "reveals" | "contradicts" | "related";
  description?: string;
  confidence?: StoryConfidence;
  reviewStatus?: StoryReviewStatus;
  evidenceIds?: string[];
}

export interface StoryThreadCreateInput {
  projectId: string;
  threadType: "conflict" | "emotion" | "suspense";
  title: string;
  description?: string;
  confidence?: StoryConfidence;
  reviewStatus?: StoryReviewStatus;
  events?: Array<{ eventId: string; role?: string }>;
  evidenceIds?: string[];
}

export interface StoryCandidateLinkInput {
  projectId: string;
  candidateId: string;
  eventId: string;
  threadId?: string;
  role: "hook" | "body" | "ending" | "supporting";
  confidence?: StoryConfidence;
  reviewStatus?: StoryReviewStatus;
  rationale?: string;
}
