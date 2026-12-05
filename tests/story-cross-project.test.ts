import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import {
  createStoryEntity,
  createStoryEvent,
  createStoryEventLink,
  createStoryRelation,
  createStoryThread,
  linkCandidateToStoryEvent,
} from "../src/main/services/story-knowledge-service";

/**
 * 图谱写入的跨项目边界（§25.168）。
 *
 * 上一轮在 handler 里发现一件事：`createEntity` / `createEvent` 会显式查项目是否存在，
 * 而 `createRelation` / `createEventLink` / `createThread` / `linkCandidate` 没有那层检查。
 *
 * 读代码的结论是**服务层已经兜住了**（每个外键目标都带 `AND project_id = ?`）。
 * 但「我读过，所以安全」不是证据——这四条正是最贵的一种错误：把 A 剧的人物接进 B 剧，
 * 界面照常显示，导出照常成功，只有成片里两个人莫名其妙认识。
 */
let db: InstanceType<typeof DatabaseSync>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '甲剧', 'C:\\\\tmp\\\\p1')").run();
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p2', '乙剧', 'C:\\\\tmp\\\\p2')").run();
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a1', 'p1', 'C:\\\\tmp\\\\p1\\\\ep01.mp4', 60000)").run();
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a2', 'p2', 'C:\\\\tmp\\\\p2\\\\ep01.mp4', 60000)").run();
});

afterEach(() => db.close());

function seedEntity(projectId: string, name: string) {
  return createStoryEntity({ projectId, entityType: "person", name }, db);
}

function seedEvent(projectId: string, assetId: string, title: string, startMs: number) {
  return createStoryEvent(
    {
      projectId,
      sourceAssetId: assetId,
      episodeOrder: 0,
      sourceStartMs: startMs,
      sourceEndMs: startMs + 2000,
      eventOrder: startMs,
      title,
    },
    db,
  );
}

describe("剧情知识图谱的跨项目边界", () => {
  it("不能把乙剧的人物接进甲剧的关系", () => {
    const own = seedEntity("p1", "林晓");
    const foreign = seedEntity("p2", "周明");
    expect(() =>
      createStoryRelation({ projectId: "p1", subjectEntityId: own, objectEntityId: foreign, relationType: "前任" }, db),
    ).toThrow(/不属于当前项目/);
  });

  it("不能拿乙剧的事件做甲剧的因果关联", () => {
    const earlier = seedEvent("p1", "a1", "当面对质", 1000);
    const foreign = seedEvent("p2", "a2", "秘密曝光", 7000);
    expect(() =>
      createStoryEventLink({ projectId: "p1", fromEventId: earlier, toEventId: foreign, linkType: "causes" }, db),
    ).toThrow(/不属于当前项目/);
  });

  it("剧情线里混入乙剧的事件，整条写入回滚", () => {
    const mine = seedEvent("p1", "a1", "当面对质", 1000);
    const foreign = seedEvent("p2", "a2", "秘密曝光", 1000);
    expect(() =>
      createStoryThread(
        { projectId: "p1", threadType: "conflict", title: "旧情", events: [{ eventId: mine }, { eventId: foreign }] },
        db,
      ),
    ).toThrow(/不属于当前项目/);

    const threads = db.prepare("SELECT COUNT(*) AS c FROM story_threads WHERE project_id = 'p1'").get() as { c: number };
    expect(threads.c).toBe(0);
  });

  it("高光候选与剧情事件必须同项目且同原视频", () => {
    const event = seedEvent("p1", "a1", "当面对质", 1000);
    db.prepare(
      "INSERT INTO candidates (id, project_id, asset_id, start_ms, end_ms, reason) VALUES ('c2', 'p2', 'a2', 1000, 3000, '乙剧冲突')",
    ).run();
    expect(() =>
      linkCandidateToStoryEvent({ projectId: "p1", candidateId: "c2", eventId: event, role: "hook" }, db),
    ).toThrow(/不属于当前项目/);
  });

  it("同项目但不同原视频的候选也不能挂到事件上", () => {
    db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a9', 'p1', 'C:\\\\tmp\\\\p1\\\\ep02.mp4', 60000)").run();
    const event = seedEvent("p1", "a1", "当面对质", 1000);
    db.prepare(
      "INSERT INTO candidates (id, project_id, asset_id, start_ms, end_ms, reason) VALUES ('c9', 'p1', 'a9', 1000, 3000, '第二集冲突')",
    ).run();
    expect(() => linkCandidateToStoryEvent({ projectId: "p1", candidateId: "c9", eventId: event, role: "hook" }, db)).toThrow(
      /同一原视频/,
    );
  });
});
