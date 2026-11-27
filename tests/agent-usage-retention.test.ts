import { describe, it, expect, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import {
  DEFAULT_AGENT_USAGE_RETENTION_DAYS,
  pruneAgentUsageEvents,
} from "../src/main/ai/agent-usage-store";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-01T12:00:00.000Z");

describe("agent usage retention", () => {
  let db: InstanceType<typeof DatabaseSync>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    runMigrations(db);
  });

  function insertUsage(id: string, createdAt: string): void {
    db.prepare(
      "INSERT INTO agent_usage_events (id, scope, context_hash, role, provider_id, model, prompt_tokens, completion_tokens, created_at) VALUES (?, 'developer', 'hash', 'assistant', 'provider', 'model', 10, 5, ?)",
    ).run(id, createdAt);
  }

  function remainingIds(): string[] {
    const rows = db.prepare("SELECT id FROM agent_usage_events ORDER BY id").all() as { id: string }[];
    return rows.map((row) => row.id);
  }

  function atDaysAgo(days: number): string {
    return new Date(NOW.getTime() - days * DAY_MS).toISOString();
  }

  it("deletes expired rows and keeps fresh ones", () => {
    insertUsage("expired", atDaysAgo(120));
    insertUsage("fresh", atDaysAgo(1));
    expect(remainingIds()).toHaveLength(2);

    const result = pruneAgentUsageEvents(db, { days: 90, now: NOW });

    expect(result.deleted).toBe(1);
    expect(remainingIds()).toEqual(["fresh"]);
  });

  it("keeps rows exactly on the retention boundary", () => {
    insertUsage("just-expired", new Date(NOW.getTime() - 90 * DAY_MS - 1).toISOString());
    insertUsage("boundary", atDaysAgo(90));
    insertUsage("inside", atDaysAgo(89));

    const result = pruneAgentUsageEvents(db, { days: 90, now: NOW });

    expect(result.deleted).toBe(1);
    expect(remainingIds()).toEqual(["boundary", "inside"]);
  });

  it("returns zero when a second call finds nothing to delete", () => {
    insertUsage("expired", atDaysAgo(200));
    insertUsage("fresh", atDaysAgo(2));

    expect(pruneAgentUsageEvents(db, { days: 90, now: NOW }).deleted).toBe(1);
    expect(pruneAgentUsageEvents(db, { days: 90, now: NOW }).deleted).toBe(0);
    expect(remainingIds()).toEqual(["fresh"]);
  });

  it("uses the default retention window when days is omitted", () => {
    insertUsage("older-than-default", atDaysAgo(DEFAULT_AGENT_USAGE_RETENTION_DAYS + 10));
    insertUsage("within-default", atDaysAgo(DEFAULT_AGENT_USAGE_RETENTION_DAYS - 10));

    expect(DEFAULT_AGENT_USAGE_RETENTION_DAYS).toBe(90);
    expect(pruneAgentUsageEvents(db, { now: NOW }).deleted).toBe(1);
    expect(remainingIds()).toEqual(["within-default"]);
  });

  it("rejects invalid retention days without deleting anything", () => {
    insertUsage("expired", atDaysAgo(400));

    for (const days of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => pruneAgentUsageEvents(db, { days, now: NOW })).toThrow(/保留天数无效/);
    }
    expect(remainingIds()).toEqual(["expired"]);
  });
});
