import { describe, expect, it } from "vitest";
import {
  storyCandidateLinkSchema,
  storyEntityCreateSchema,
  storyEventCreateSchema,
  storyEventLinkCreateSchema,
  storyRelationCreateSchema,
  storyReviewImpactSchema,
  storyReviewSchema,
  storyThreadCreateSchema,
} from "@shared/schemas/ipc";
import type { z } from "zod";
import type {
  StoryCandidateLinkInput,
  StoryEntityCreateInput,
  StoryEventCreateInput,
  StoryEventLinkCreateInput,
  StoryRelationCreateInput,
  StoryReviewImpactInput,
  StoryReviewInput,
  StoryThreadCreateInput,
} from "../src/preload/story-contracts";

/**
 * 剧情知识图谱入参：界面类型与服务端 zod 必须逐字段相等（§25.167）。
 *
 * 这组最该被钉住的原因不是风格：实体/事件/关系/线索靠 uuid 互指，字段名写错**不会报错**，
 * 只会静默把关系挂错对象。`Equal` 双向比较能同时抓到「界面多传一个字段」和
 * 「界面少传一个必填字段」。
 */
type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? (<Value>() => Value extends Right ? 1 : 2) extends <Value>() => Value extends Left ? 1 : 2
      ? true
      : false
    : false;

type Assert<Value extends true> = Value;

type ReviewKeys = Assert<Equal<keyof z.input<typeof storyReviewSchema>, keyof StoryReviewInput>>;
type ReviewImpactKeys = Assert<Equal<keyof z.input<typeof storyReviewImpactSchema>, keyof StoryReviewImpactInput>>;
type EntityKeys = Assert<Equal<keyof z.input<typeof storyEntityCreateSchema>, keyof StoryEntityCreateInput>>;
type EventKeys = Assert<Equal<keyof z.input<typeof storyEventCreateSchema>, keyof StoryEventCreateInput>>;
type RelationKeys = Assert<Equal<keyof z.input<typeof storyRelationCreateSchema>, keyof StoryRelationCreateInput>>;
type EventLinkKeys = Assert<Equal<keyof z.input<typeof storyEventLinkCreateSchema>, keyof StoryEventLinkCreateInput>>;
type ThreadKeys = Assert<Equal<keyof z.input<typeof storyThreadCreateSchema>, keyof StoryThreadCreateInput>>;
type CandidateLinkKeys = Assert<
  Equal<keyof z.input<typeof storyCandidateLinkSchema>, keyof StoryCandidateLinkInput>
>;

function sampleReview() {
  return {
    projectId: "11111111-1111-4111-8111-111111111111",
    itemType: "entity" as const,
    itemId: "22222222-2222-4222-8222-222222222222",
    reviewStatus: "human_confirmed" as const,
  };
}

describe("剧情知识图谱入参契约", () => {
  it("八个 schema 的字段集合与界面类型一致", () => {
    const keys: Array<ReviewKeys | ReviewImpactKeys | EntityKeys | EventKeys> = [true, true, true, true];
    expect(keys.every(Boolean)).toBe(true);
  });

  it("审阅状态枚举不含 inferred（推断不是人审结果）", () => {
    const base = sampleReview();
    expect(storyReviewSchema.safeParse(base).success).toBe(true);
    expect(
      storyReviewSchema.safeParse({ ...base, reviewStatus: "inferred" as unknown as "needs_review" }).success,
    ).toBe(false);
  });

  it("itemType 只接受六种图谱对象", () => {
    expect(storyReviewSchema.safeParse({ ...sampleReview(), itemType: "candidate" as never }).success).toBe(false);
    expect(storyReviewImpactSchema.safeParse({ ...sampleReview(), itemType: "thread" }).success).toBe(true);
  });

  it("写实体：name 去空白后不能为空，别名上限 50", () => {
    const base = { projectId: sampleReview().projectId, entityType: "person" as const, name: "张三" };
    expect(storyEntityCreateSchema.safeParse(base).success).toBe(true);
    expect(storyEntityCreateSchema.safeParse({ ...base, name: "   " }).success).toBe(false);
    expect(storyEntityCreateSchema.safeParse({ ...base, aliases: Array.from({ length: 51 }, (_, i) => `a${i}`) }).success).toBe(false);
  });

  it("写事件：sourceEndMs 必须 > 0，角色列表上限 100", () => {
    const base = {
      projectId: sampleReview().projectId,
      sourceAssetId: sampleReview().itemId,
      episodeOrder: 0,
      sourceStartMs: 0,
      sourceEndMs: 0,
      eventOrder: 0,
      title: "开场",
    };
    expect(storyEventCreateSchema.safeParse(base).success).toBe(false);
    expect(storyEventCreateSchema.safeParse({ ...base, sourceEndMs: 1 }).success).toBe(true);
    const participants = Array.from({ length: 101 }, () => ({ entityId: sampleReview().itemId }));
    expect(storyEventCreateSchema.safeParse({ ...base, sourceEndMs: 1, participantIds: participants }).success).toBe(
      false,
    );
  });

  it("事件关联只接受六种因果关系", () => {
    const base = {
      projectId: sampleReview().projectId,
      fromEventId: sampleReview().itemId,
      toEventId: sampleReview().itemId,
      linkType: "related" as const,
    };
    expect(storyEventLinkCreateSchema.safeParse(base).success).toBe(true);
    expect(storyEventLinkCreateSchema.safeParse({ ...base, linkType: "follows" as never }).success).toBe(false);
  });

  it("线索类型三种，候选挂接角色四种", () => {
    const thread = { projectId: sampleReview().projectId, threadType: "suspense" as const, title: "谁在门外" };
    expect(storyThreadCreateSchema.safeParse(thread).success).toBe(true);
    expect(storyThreadCreateSchema.safeParse({ ...thread, threadType: "mystery" as never }).success).toBe(false);

    const link = {
      projectId: sampleReview().projectId,
      candidateId: sampleReview().itemId,
      eventId: sampleReview().itemId,
      role: "supporting" as const,
    };
    expect(storyCandidateLinkSchema.safeParse(link).success).toBe(true);
    expect(storyCandidateLinkSchema.safeParse({ ...link, role: "outro" as never }).success).toBe(false);
  });

  it("关系两端都必须是 uuid", () => {
    const base = {
      projectId: sampleReview().projectId,
      subjectEntityId: "张三",
      objectEntityId: sampleReview().itemId,
      relationType: "师徒",
    };
    expect(storyRelationCreateSchema.safeParse(base).success).toBe(false);
    expect(storyRelationCreateSchema.safeParse({ ...base, subjectEntityId: sampleReview().itemId }).success).toBe(true);
  });
});
