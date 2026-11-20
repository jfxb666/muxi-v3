import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildSceneRanges, parseSceneMetadata } from "../src/main/media/scene-detect";
import {
  assertVariantEvidenceReady,
  classifyCandidateEvidence,
  isAutoRenderEligible,
  type SceneRef,
} from "../src/main/ai/evidence-logic";

let db: InstanceType<typeof DatabaseSync>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
});

afterEach(() => { db.close(); });

const scenes: SceneRef[] = [
  { index: 1, id: "e1", startMs: 0, endMs: 10_000 },
  { index: 2, id: "e2", startMs: 10_000, endMs: 25_000 },
  { index: 3, id: "e3", startMs: 25_000, endMs: 40_000 },
];

describe("evidence schema", () => {
  it("creates evidence and analysis_runs tables", () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain("evidence");
    expect(names).toContain("analysis_runs");
  });

  it("adds evidence status columns to candidates", () => {
    const columns = db.prepare("PRAGMA table_info(candidates)").all() as { name: string }[];
    const names = columns.map((c) => c.name);
    expect(names).toContain("evidence_status");
    expect(names).toContain("analysis_run_id");
  });

  it("defaults new AI candidates to inferred and marks manual candidates as manual", () => {
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', 'test', 'C:\\tmp')").run();
    db.prepare("INSERT INTO assets (id, project_id, source_path) VALUES ('a1', 'p1', 'C:\\tmp\\v.mp4')").run();
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, source) VALUES ('c1', 'a1', 'p1', 0, 5000, 'ai')").run();
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, source, evidence_status) VALUES ('c2', 'a1', 'p1', 0, 5000, 'manual', 'manual')").run();
    const ai = db.prepare("SELECT evidence_status FROM candidates WHERE id = 'c1'").get() as { evidence_status: string };
    const manual = db.prepare("SELECT evidence_status FROM candidates WHERE id = 'c2'").get() as { evidence_status: string };
    expect(ai.evidence_status).toBe("inferred");
    expect(manual.evidence_status).toBe("manual");
  });
});

describe("scene metadata parsing", () => {
  it("parses ffmpeg metadata=print output", () => {
    const output = [
      "frame:0    pts:30720   pts_time:2",
      "lavfi.scene_score=1.000000",
      "frame:1    pts:61440   pts_time:4.5",
      "lavfi.scene_score=0.52",
    ].join("\n");
    expect(parseSceneMetadata(output)).toEqual([
      { timeMs: 2000, score: 1 },
      { timeMs: 4500, score: 0.52 },
    ]);
  });

  it("falls back to pts_time when scores are unavailable", () => {
    const output = "[showinfo] n:0 pts_time:3.25 pos:123";
    expect(parseSceneMetadata(output)).toEqual([{ timeMs: 3250, score: 0 }]);
  });
});

describe("scene range building", () => {
  it("always covers the full asset and merges tiny gaps", () => {
    const ranges = buildSceneRanges([2000, 2080, 4000, 9900], 10_000);
    expect(ranges).toEqual([
      { startMs: 0, endMs: 2000 },
      { startMs: 2000, endMs: 4000 },
      { startMs: 4000, endMs: 10_000 },
    ]);
  });

  it("returns a single scene when no boundary is detected", () => {
    expect(buildSceneRanges([], 12_000)).toEqual([{ startMs: 0, endMs: 12_000 }]);
  });
});

describe("candidate evidence classification", () => {
  it("marks candidates without scene references as inferred", () => {
    const result = classifyCandidateEvidence([], scenes, 0, 5000);
    expect(result.status).toBe("inferred");
    expect(result.evidenceIds).toEqual([]);
  });

  it("rejects unknown scene ids", () => {
    const result = classifyCandidateEvidence([9], scenes, 0, 5000);
    expect(result.status).toBe("inferred");
    expect(result.issues[0]).toContain("不存在");
  });

  it("rejects references that do not overlap the candidate range", () => {
    const result = classifyCandidateEvidence([3], scenes, 0, 5000);
    expect(result.status).toBe("inferred");
    expect(result.issues[0]).toContain("不重叠");
  });

  it("accepts overlapping scene references and keeps their ids", () => {
    const result = classifyCandidateEvidence([1, 2], scenes, 8000, 20_000);
    expect(result.status).toBe("verified");
    expect(result.evidenceIds).toEqual(["e1", "e2"]);
  });
});

describe("render evidence gate", () => {
  it("allows verified, manual and human-verified candidates", () => {
    expect(() => assertVariantEvidenceReady([
      "verified", "manual", "human_verified", "scene_supported", "transcript_supported", "visual_supported",
    ])).not.toThrow();
    expect(isAutoRenderEligible("verified")).toBe(true);
    expect(isAutoRenderEligible("human_verified")).toBe(true);
    expect(isAutoRenderEligible("transcript_supported")).toBe(true);
    expect(isAutoRenderEligible("visual_supported")).toBe(true);
  });

  it("blocks inferred candidates", () => {
    expect(() => assertVariantEvidenceReady(["verified", "inferred"])).toThrow(/无证据候选/);
    expect(isAutoRenderEligible("inferred")).toBe(false);
  });
});
