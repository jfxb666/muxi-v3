import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));

import { runMigrations } from "../src/main/database/migrations";
import { searchPortfolioKnowledge } from "../src/main/services/portfolio-knowledge-search";

describe("local portfolio story knowledge search", () => {
  beforeEach(() => {
    const db = new DatabaseSync(":memory:");
    state.db = db;
    runMigrations(db);
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '第一部', 'C:/p1'), ('p2', '第二部', 'C:/p2')").run();
    db.prepare("INSERT INTO assets (id, project_id, source_path) VALUES ('a1', 'p1', 'C:/p1/ep1.mp4')").run();
    db.prepare(`INSERT INTO story_entities (id, project_id, entity_type, name, canonical_name, description, review_status)
      VALUES ('e1', 'p1', 'person', '林小满', '林小满', '女主角', 'human_confirmed'),
             ('e2', 'p1', 'person', '顾言', '顾言', '男主角', 'human_confirmed'),
             ('e3', 'p2', 'person', '林小满', '林小满', '待确认的同名人物', 'needs_review'),
             ('e4', 'p2', 'person', '林家长辈', '林家长辈', '跨项目已确认人物', 'human_confirmed')`).run();
    db.prepare(`INSERT INTO story_relations (id, project_id, subject_entity_id, object_entity_id, relation_type, description, review_status)
      VALUES ('r1', 'p1', 'e1', 'e2', '旧识', '两人曾经相识', 'human_confirmed')`).run();
    db.prepare(`INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title, description, review_status)
      VALUES ('ev1', 'p1', 'a1', 1, 1000, 2500, 1, '雨夜重逢', '林小满在雨夜遇见顾言', 'human_confirmed')`).run();
    db.prepare(`INSERT INTO story_threads (id, project_id, thread_type, title, description, review_status)
      VALUES ('t1', 'p1', 'conflict', '家族秘密', '林小满追查家族往事', 'human_confirmed')`).run();
  });

  it("searches confirmed entities, relations, events and threads across projects", () => {
    const hits = searchPortfolioKnowledge("林小满");
    expect(hits.map((hit) => hit.kind).sort()).toEqual(["entity", "event", "relation", "thread"]);
    expect(hits.every((hit) => hit.projectId === "p1" && hit.projectName === "第一部")).toBe(true);
    expect(hits.find((hit) => hit.kind === "event")).toMatchObject({ episodeOrder: 1, sourceStartMs: 1000, sourceEndMs: 2500 });
    expect(hits.some((hit) => hit.summary.includes("待确认"))).toBe(false);
  });

  it("returns confirmed knowledge from multiple projects but omits same-name unreviewed records", () => {
    const hits = searchPortfolioKnowledge("林");
    expect(new Set(hits.map((hit) => hit.projectId))).toEqual(new Set(["p1", "p2"]));
    expect(hits.some((hit) => hit.title === "林小满" && hit.projectId === "p2")).toBe(false);
    expect(hits.some((hit) => hit.title === "林家长辈" && hit.projectId === "p2")).toBe(true);
  });

  it("uses literal substring matching rather than treating user input as SQL wildcards", () => {
    expect(searchPortfolioKnowledge("%")).toEqual([]);
    expect(searchPortfolioKnowledge("_")).toEqual([]);
  });

  it("validates query length and control characters and caps result count", () => {
    expect(() => searchPortfolioKnowledge("")).toThrow(/检索词无效/);
    expect(() => searchPortfolioKnowledge("x".repeat(81))).toThrow(/检索词无效/);
    expect(() => searchPortfolioKnowledge("林\n小满")).toThrow(/检索词无效/);
    expect(searchPortfolioKnowledge("林小满", 1)).toHaveLength(1);
  });
});
