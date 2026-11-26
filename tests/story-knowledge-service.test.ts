import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import {
  createStoryEntity, createStoryEvent, createStoryEventLink, createStoryRelation, createStoryThread, listStoryKnowledge, linkCandidateToStoryEvent, listCandidateStoryLinks, persistModelStoryGraph, updateStoryReviewStatus,
} from "../src/main/services/story-knowledge-service";

let db: InstanceType<typeof DatabaseSync>;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '剧集项目', 'C:\\\\tmp')").run();
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a1', 'p1', 'C:\\\\tmp\\\\ep01.mp4', 60000)").run();
  db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('ev1', 'p1', 'a1', 'transcript', 1000, 5000, '你骗了我')").run();
});
afterEach(() => db.close());

describe("story knowledge graph", () => {
  it("stores people, relationships, events, causality and story threads with source evidence", () => {
    const alice = createStoryEntity({ projectId: "p1", entityType: "person", name: "林晓", aliases: ["晓晓"], evidenceIds: ["ev1"] }, db);
    const bob = createStoryEntity({ projectId: "p1", entityType: "person", name: "周明" }, db);
    createStoryRelation({ projectId: "p1", subjectEntityId: alice, objectEntityId: bob, relationType: "前任", evidenceIds: ["ev1"] }, db);
    const first = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 5000,
      eventOrder: 1, title: "当面对质", participantIds: [{ entityId: alice, role: "confronts" }, { entityId: bob, role: "target" }],
      evidenceIds: ["ev1"],
    }, db);
    const second = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 7000, sourceEndMs: 9000,
      eventOrder: 2, title: "秘密曝光",
    }, db);
    createStoryEventLink({ projectId: "p1", fromEventId: first, toEventId: second, linkType: "causes" }, db);
    createStoryThread({ projectId: "p1", threadType: "conflict", title: "旧情与背叛", events: [{ eventId: first }, { eventId: second }] }, db);

    const graph = listStoryKnowledge("p1", db);
    expect(graph.entities).toHaveLength(2);
    expect(graph.relations).toHaveLength(1);
    expect(graph.events).toHaveLength(2);
    expect(graph.eventParticipants).toHaveLength(2);
    expect(graph.eventLinks).toHaveLength(1);
    expect(graph.threads).toHaveLength(1);
    expect(graph.threadEvents).toHaveLength(2);
    expect(graph.evidenceLinks).toHaveLength(3);
    expect((graph.events[0] as { source_start_ms: number }).source_start_ms).toBe(1000);
  });

  it("rejects evidence and assets from another project and out-of-range source timecodes", () => {
    expect(() => createStoryEntity({ projectId: "p1", entityType: "person", name: "无证据人物", evidenceIds: ["missing"] }, db)).toThrow(/证据不存在/);
    expect(() => createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 70000,
      eventOrder: 1, title: "超出视频",
    }, db)).toThrow(/超出原视频时长/);
    expect(() => createStoryEvent({
      projectId: "other", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 2000,
      eventOrder: 1, title: "跨项目引用",
    }, db)).toThrow(/素材不存在/);
  });


  it("links a highlight candidate to a source-timed event and its story thread", () => {
    const entity = createStoryEntity({ projectId: "p1", entityType: "person", name: "女主" }, db);
    const event = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 8000,
      eventOrder: 1, title: "当面对质", participantIds: [{ entityId: entity }],
    }, db);
    const thread = createStoryThread({ projectId: "p1", threadType: "conflict", title: "信任危机", events: [{ eventId: event }] }, db);
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, review_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("c1", "a1", "p1", 2000, 6000, "情绪爆发", JSON.stringify(["ev1"]), "approved");
    linkCandidateToStoryEvent({
      projectId: "p1", candidateId: "c1", eventId: event, threadId: thread, role: "hook",
      rationale: "该片段呈现冲突爆发，可作为开头钩子",
    }, db);
    const links = listCandidateStoryLinks("p1", db) as Array<{ id: string; candidate_id: string; event_id: string; thread_id: string; link_role: string; evidence_ids: string }>;
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ candidate_id: "c1", event_id: event, thread_id: thread, link_role: "hook", evidence_ids: '["ev1"]' });
    updateStoryReviewStatus({ projectId: "p1", itemType: "candidate_link", itemId: links[0].id, reviewStatus: "human_confirmed" }, db);
    expect(db.prepare("SELECT review_status FROM candidate_story_links WHERE id = ?").get(links[0].id))
      .toMatchObject({ review_status: "human_confirmed" });
  });

  it("rejects story thread event orders that reverse the source timeline", () => {
    const early = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 3000,
      eventOrder: 1, title: "先发生的事件",
    }, db);
    const late = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 7000, sourceEndMs: 9000,
      eventOrder: 2, title: "后发生的事件",
    }, db);
    expect(() => createStoryThread({
      projectId: "p1", threadType: "conflict", title: "倒序剧情线",
      events: [{ eventId: late }, { eventId: early }],
    }, db)).toThrow(/遵循原剧集数和原视频时间码/);
  });

  it("rejects causal links that reverse the original story timeline", () => {
    const early = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 3000,
      eventOrder: 1, title: "先发生的事件",
    }, db);
    const late = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 7000, sourceEndMs: 9000,
      eventOrder: 2, title: "后发生的事件",
    }, db);
    expect(() => createStoryEventLink({
      projectId: "p1", fromEventId: late, toEventId: early, linkType: "causes",
    }, db)).toThrow(/原剧时间线从早到晚/);
  });

  it("rejects candidate-to-event links without same-source time overlap", () => {
    const event = createStoryEvent({
      projectId: "p1", sourceAssetId: "a1", episodeOrder: 1, sourceStartMs: 10000, sourceEndMs: 15000,
      eventOrder: 1, title: "另一段事件",
    }, db);
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason) VALUES ('c2', 'a1', 'p1', 2000, 6000, '无关片段')").run();
    expect(() => linkCandidateToStoryEvent({
      projectId: "p1", candidateId: "c2", eventId: event, role: "body",
    }, db)).toThrow(/没有重叠/);
  });

  it("keeps uncertain AI inferences marked for review by default", () => {
    const entityId = createStoryEntity({ projectId: "p1", entityType: "person", name: "待确认人物" }, db);
    const row = db.prepare("SELECT confidence, review_status FROM story_entities WHERE id = ?").get(entityId) as { confidence: string; review_status: string };
    expect(row).toEqual({ confidence: "medium", review_status: "needs_review" });
  });
  it("persists model story graph with source evidence and review status", () => {
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene1', 'p1', 'a1', 'scene', 1000, 5000, '')").run();
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene2', 'p1', 'a1', 'scene', 6000, 9000, '')").run();
    const result = persistModelStoryGraph({
      projectId: "p1",
      sourceAssetId: "a1",
      entities: [
        { key: "p1", entityType: "person", name: "林晓", confidence: "high", sceneIds: [1] },
        { key: "p2", entityType: "person", name: "周明", confidence: "medium", sceneIds: [1] },
      ],
      relations: [{
        subjectKey: "p1", objectKey: "p2", relationType: "前任", description: "对白中提及旧关系",
        confidence: "medium", sceneIds: [1],
      }],
      events: [
        { key: "v1", title: "当面对质", startMs: 1000, endMs: 5000, confidence: "high", sceneIds: [1], participantKeys: [{ entityKey: "p1", role: "confronts" }] },
        { key: "v2", title: "揭露秘密", startMs: 6000, endMs: 9000, confidence: "medium", sceneIds: [2] },
      ],
      eventLinks: [{
        fromKey: "v1", toKey: "v2", linkType: "reveals", description: "对质引出秘密",
        confidence: "medium", sceneIds: [1],
      }],
      threads: [{
        threadType: "conflict", title: "旧情冲突", description: "双方矛盾升级",
        eventKeys: [{ eventKey: "v2" }, { eventKey: "v1" }],
        confidence: "medium", sceneIds: [1],
      }],
      scenes: [{ index: 1, id: "scene1", startMs: 1000, endMs: 5000 }, { index: 2, id: "scene2", startMs: 6000, endMs: 9000 }],
      transcripts: [{ id: "ev1", startMs: 1000, endMs: 5000 }],
    }, db);

    expect(result).toEqual({ entitiesCreated: 2, eventsCreated: 2, relationsCreated: 1, eventLinksCreated: 1, threadsCreated: 1 });
    const graph = listStoryKnowledge("p1", db);
    expect(graph.entities).toHaveLength(2);
    expect(graph.events).toHaveLength(2);
    expect(graph.events.map((event) => (event as { episode_order: number }).episode_order)).toEqual([0, 0]);
    expect(graph.eventParticipants).toHaveLength(1);
    expect(graph.evidenceLinks.length).toBeGreaterThanOrEqual(5);
    expect((graph.entities[0] as { review_status: string }).review_status).toBe("needs_review");
    const threadMembers = graph.threadEvents as Array<{ order_index: number; event_id: string }>;
    expect(threadMembers.map((row) => row.order_index)).toEqual([0, 1]);
  });

  it("reuses exact existing entity and event evidence instead of duplicating on retry", () => {
    const input = {
      projectId: "p1",
      sourceAssetId: "a1",
      entities: [{ key: "p1", entityType: "person" as const, name: "重复人物", confidence: "medium" as const, sceneIds: [1] }],
      relations: [],
      events: [{ key: "v1", title: "重复事件", startMs: 1000, endMs: 5000, confidence: "medium" as const, sceneIds: [] }],
      eventLinks: [],
      threads: [],
      scenes: [{ index: 1, id: "scene1", startMs: 1000, endMs: 5000 }],
      transcripts: [],
    };
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene1', 'p1', 'a1', 'scene', 1000, 5000, '')").run();
    const first = persistModelStoryGraph(input, db);
    const second = persistModelStoryGraph(input, db);
    expect(first.entitiesCreated).toBe(1);
    expect(second.entitiesCreated).toBe(0);
    expect(first.eventsCreated).toBe(1);
    expect(second.eventsCreated).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS count FROM story_entities WHERE project_id = 'p1'").get()).toMatchObject({ count: 1 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM story_events WHERE source_asset_id = 'a1'").get()).toMatchObject({ count: 1 });
  });

  it("updates review status only for records owned by the requested project", () => {
    const entityId = createStoryEntity({ projectId: "p1", entityType: "person", name: "待确认人物" }, db);
    expect(updateStoryReviewStatus({
      projectId: "p1", itemType: "entity", itemId: entityId, reviewStatus: "human_confirmed",
    }, db)).toEqual({ itemId: entityId, reviewStatus: "human_confirmed" });
    expect(db.prepare("SELECT review_status FROM story_entities WHERE id = ?").get(entityId))
      .toMatchObject({ review_status: "human_confirmed" });
    expect(() => updateStoryReviewStatus({
      projectId: "another-project", itemType: "entity", itemId: entityId, reviewStatus: "rejected",
    }, db)).toThrow(/不存在或不属于当前项目/);
  });

  it("resolves a cross-episode person through a unique alias and preserves source evidence", () => {
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene1', 'p1', 'a1', 'scene', 1000, 5000, '')").run();
    db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a2', 'p1', 'C:\\\\tmp\\\\ep02.mp4', 60000)").run();
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene2', 'p1', 'a2', 'scene', 1000, 5000, '')").run();
    const first = persistModelStoryGraph({
      projectId: "p1", sourceAssetId: "a1",
      entities: [{ key: "hero", entityType: "person", name: "林晓", aliases: ["晓晓"], confidence: "high", sceneIds: [1] }],
      relations: [], events: [], eventLinks: [], threads: [],
      scenes: [{ index: 1, id: "scene1", startMs: 1000, endMs: 5000 }], transcripts: [],
    }, db);
    const second = persistModelStoryGraph({
      projectId: "p1", sourceAssetId: "a2",
      entities: [{ key: "hero_alias", entityType: "person", name: "晓晓", aliases: ["林晓", "小林"], confidence: "medium", sceneIds: [1] }],
      relations: [], events: [], eventLinks: [], threads: [],
      scenes: [{ index: 1, id: "scene2", startMs: 1000, endMs: 5000 }], transcripts: [],
    }, db);
    expect(first.entitiesCreated).toBe(1);
    expect(second.entitiesCreated).toBe(0);
    const graph = listStoryKnowledge("p1", db);
    expect(graph.entities).toHaveLength(1);
    const entity = graph.entities[0] as { canonical_name: string; aliases_json: string };
    expect(entity.canonical_name).toBe("林晓");
    expect(JSON.parse(entity.aliases_json)).toEqual(expect.arrayContaining(["晓晓", "小林"]));
    const evidence = graph.evidenceLinks as Array<{ owner_type: string; evidence_id: string }>;
    expect(evidence.filter((row) => row.owner_type === "entity").map((row) => row.evidence_id))
      .toEqual(expect.arrayContaining(["scene1", "scene2"]));
  });

  it("does not merge entities when an alias matches multiple existing people", () => {
    createStoryEntity({ projectId: "p1", entityType: "person", name: "林晓", aliases: ["小林"] }, db);
    createStoryEntity({ projectId: "p1", entityType: "person", name: "林筱", aliases: ["小林"] }, db);
    db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a2', 'p1', 'C:\\\\tmp\\\\ep02.mp4', 60000)").run();
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene2', 'p1', 'a2', 'scene', 1000, 5000, '')").run();
    const result = persistModelStoryGraph({
      projectId: "p1", sourceAssetId: "a2",
      entities: [{ key: "ambiguous", entityType: "person", name: "小林", confidence: "low", sceneIds: [1] }],
      relations: [], events: [], eventLinks: [], threads: [],
      scenes: [{ index: 1, id: "scene2", startMs: 1000, endMs: 5000 }], transcripts: [],
    }, db);
    expect(result.entitiesCreated).toBe(1);
    expect(listStoryKnowledge("p1", db).entities).toHaveLength(3);
  });

  it("merges the same story thread across episodes in source chronology", () => {
    db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a2', 'p1', 'C:\\\\tmp\\\\ep02.mp4', 60000)").run();
    const base = {
      projectId: "p1",
      entities: [],
      relations: [],
      eventLinks: [],
      scenes: [{ index: 1, id: "scene1", startMs: 1000, endMs: 5000 }],
      transcripts: [],
    };
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene1', 'p1', 'a1', 'scene', 1000, 5000, '')").run();
    db.prepare("INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES ('scene2', 'p1', 'a2', 'scene', 2000, 6000, '')").run();
    persistModelStoryGraph({
      ...base,
      sourceAssetId: "a1",
      events: [{ key: "v1", title: "第一次冲突", startMs: 1000, endMs: 5000, confidence: "medium" }],
      threads: [{ threadType: "conflict", title: "跨集矛盾", eventKeys: [{ eventKey: "v1" }], confidence: "medium" }],
    }, db);
    persistModelStoryGraph({
      ...base,
      sourceAssetId: "a2",
      scenes: [{ index: 1, id: "scene2", startMs: 2000, endMs: 6000 }],
      events: [{ key: "v2", title: "第二次冲突", startMs: 2000, endMs: 6000, confidence: "medium" }],
      threads: [{ threadType: "conflict", title: "跨集矛盾", eventKeys: [{ eventKey: "v2" }], confidence: "medium" }],
    }, db);
    const graph = listStoryKnowledge("p1", db);
    expect(graph.threads).toHaveLength(1);
    const members = graph.threadEvents as Array<{ event_id: string; order_index: number }>;
    expect(members).toHaveLength(2);
    expect(members.map((member) => member.order_index)).toEqual([0, 1]);
    const events = graph.events as Array<{ id: string; episode_order: number }>;
    const orderedIds = events.map((event) => event.id);
    expect(members.map((member) => orderedIds.indexOf(member.event_id))).toEqual([0, 1]);
  });

});
