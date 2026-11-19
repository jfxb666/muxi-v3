import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

let db: InstanceType<typeof DatabaseSync>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
});

afterEach(() => {
  db.close();
});

describe("task events", () => {
  it("stores and retrieves events with monotonic sequence", () => {
    db.prepare(
      "INSERT INTO task_events (task_id, sequence, event_type, stage) VALUES (?, 1, 'queued', 'queued')"
    ).run("job-1");
    db.prepare(
      "INSERT INTO task_events (task_id, sequence, event_type, stage) VALUES (?, 2, 'started', 'running')"
    ).run("job-1");

    const events = db.prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY sequence").all("job-1") as Array<{ sequence: number; event_type: string }>;
    expect(events).toHaveLength(2);
    expect(events[0].sequence).toBe(1);
    expect(events[1].event_type).toBe("started");
  });

  it("rejects duplicate task_id + sequence", () => {
    db.prepare("INSERT INTO task_events (task_id, sequence, event_type) VALUES (?, 1, 'queued')").run("job-2");
    expect(() =>
      db.prepare("INSERT INTO task_events (task_id, sequence, event_type) VALUES (?, 1, 'started')").run("job-2")
    ).toThrow();
  });
});



