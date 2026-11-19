import { describe, it, expect, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

describe("migrations", () => {
  let db: InstanceType<typeof DatabaseSync>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
  });

  it("creates core tables", () => {
    runMigrations(db);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain("projects");
    expect(names).toContain("assets");
    expect(names).toContain("clips");
    expect(names).toContain("render_jobs");
    expect(names).toContain("task_events");
    expect(names).toContain("qa_reports");
    expect(names).toContain("schema_migrations");
  });

  it("is idempotent on re-run", () => {
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
    const count = db.prepare("SELECT count(*) as c FROM schema_migrations").get() as { c: number };
    expect(count.c).toBe(2);
  });

  it("enforces clip time constraints", () => {
    runMigrations(db);
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', 'test', 'C:\\tmp')").run();
    db.prepare("INSERT INTO assets (id, project_id, source_path) VALUES ('a1', 'p1', 'C:\\tmp\\video.mp4')").run();

    expect(() =>
      db.prepare("INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c1', 'a1', 'p1', 5000, 3000)").run()
    ).toThrow();

    expect(() =>
      db.prepare("INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c2', 'a1', 'p1', -1, 3000)").run()
    ).toThrow();
  });
});



