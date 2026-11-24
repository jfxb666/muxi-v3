import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { validateBaseUrl } from "../src/main/ai/provider-adapter";
import { analysisResponseSchema } from "../src/main/ai/schema";

let db: InstanceType<typeof DatabaseSync>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
});

afterEach(() => { db.close(); });

describe("batch capacity constraints", () => {
  it("creates batches table with v2 migration", () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain("providers");
    expect(names).toContain("provider_roles");
    expect(names).toContain("candidates");
    expect(names).toContain("batches");
    expect(names).toContain("variants");
    expect(names).toContain("variant_segments");
    expect(names).toContain("approvals");
  });

  it("stores approved candidates for capacity estimation", () => {
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', 'test', 'C:\\tmp')").run();
    db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a1', 'p1', 'C:\\tmp\\v.mp4', 60000)").run();
    db.prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status) VALUES ('c1', 'a1', 'p1', 0, 45000, 'approved')"
    ).run();
    const approved = db.prepare(
      "SELECT count(*) as c FROM candidates WHERE project_id = 'p1' AND review_status = 'approved'"
    ).get() as { c: number };
    expect(approved.c).toBe(1);
  });

  it("adds configurable batch duration tolerance with a safe default", () => {
    const columns = db.prepare("PRAGMA table_info(batches)").all() as Array<{ name: string; dflt_value: string | null }>;
    const tolerance = columns.find((column) => column.name === "duration_tolerance_sec");
    expect(tolerance).toBeDefined();
    expect(tolerance?.dflt_value).toBe("30");
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p2', 'tolerance', 'C:\\tmp')").run();
    db.prepare("INSERT INTO batches (id, project_id, target_count) VALUES ('b2', 'p2', 10)").run();
    const row = db.prepare("SELECT duration_tolerance_sec FROM batches WHERE id = 'b2'").get() as { duration_tolerance_sec: number };
    expect(row.duration_tolerance_sec).toBe(30);
  });

});

describe("provider endpoint security", () => {
  it("rejects non-https external endpoints", () => {
    expect(validateBaseUrl("http://api.example.com/v1").ok).toBe(false);
  });

  it("rejects private network addresses", () => {
    expect(validateBaseUrl("https://192.168.1.1/v1").ok).toBe(false);
    expect(validateBaseUrl("https://10.0.0.1/v1").ok).toBe(false);
  });

  it("allows https endpoints and localhost http", () => {
    expect(validateBaseUrl("https://api.openai.com/v1").ok).toBe(true);
    expect(validateBaseUrl("http://localhost:8080/v1").ok).toBe(true);
  });
});

describe("analysis schema validation", () => {
  it("rejects candidates with invalid timecodes", () => {
    const result = analysisResponseSchema.safeParse({
      summary: "测试",
      candidates: [{ startMs: 5000, endMs: 3000, reason: "测试", confidence: "high", riskFlags: [] }],
    });
    expect(result.success).toBe(false);
  });

  it("accepts valid candidates", () => {
    const result = analysisResponseSchema.safeParse({
      summary: "测试",
      candidates: [{ startMs: 0, endMs: 45000, reason: "开场冲突", confidence: "medium", riskFlags: [] }],
    });
    expect(result.success).toBe(true);
  });
});
