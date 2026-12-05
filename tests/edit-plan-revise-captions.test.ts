import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/muxi-test" } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db as DatabaseSync }));

const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan, reviseEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec } = await import("./helpers/cep-fixture");

const ROOT = mkdtempSync(join(tmpdir(), "muxi-revise-"));
const SOURCE = "a".repeat(64);

function seed(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, root_path) VALUES ('p1', '项目', ?)",
  ).run(ROOT);
  writeFileSync(join(ROOT, "source.mp4"), "x");
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, has_audio, availability_status, file_size_bytes)
     VALUES ('a1', 'p1', ?, ?, 60000, 1080, 1920, 1, 'available', 1)`,
  ).run(join(ROOT, "source.mp4"), SOURCE);
  // 转写：素材 50000-56000ms 有一句对白（落在第二段 40000-70000 内）
  db.prepare(
    `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text)
     VALUES ('e1', 'p1', 'a1', 'transcript', 50000, 56000, '这是第一句')`,
  ).run();
  return db;
}

/** fixture：三段 0-30000 / 40000-70000 / 140000-170000，转写落在第二段。 */
function planWithCaption() {
  const base = buildCepSpec();
  return createEditPlan({
    projectId: "p1",
    spec: {
      ...base,
      captions: {
        mode: "oversight_only",
        source: "ocr",
        segments: [{ startMs: 30000, endMs: 36000, text: "旧坐标" }],
      },
    },
    createdBy: "test",
  });
}

beforeEach(() => {
  state.db = seed();
});

afterAll(() => {
  state.db?.close();
  rmSync(ROOT, { recursive: true, force: true });
});

describe("改版后字幕要重算（§26.47）", () => {
  it("第一段变短，第二段的字幕坐标整体前移", () => {
    const plan = planWithCaption();
    const segments = plan.spec.segments.map((segment) => ({
      assetId: segment.assetId,
      srcInMs: segment.srcInMs,
      srcOutMs: segment.srcOutMs,
      role: segment.role,
      audioMode: segment.audioMode,
    }));
    // 第一段从 30000ms 砍到 10000ms → 后续片段整体前移 20000ms
    segments[0] = { ...segments[0]!, srcOutMs: 10000 };

    const revised = reviseEditPlan({ editPlanId: plan.id, segments, createdBy: "test" });
    const captions = revised.spec.captions.segments;
    expect(captions).toHaveLength(1);
    // 素材 50000-56000 落在第二段（40000-70000）内 → 时间线 10000 + (50000-40000)
    expect(captions[0]!.startMs).toBe(20000);
    expect(captions[0]!.endMs).toBe(26000);
    expect(captions[0]!.text).toBe("这是第一句");
  });

  it("字幕模式沿用基线，不被重算顺手改掉", () => {
    const plan = planWithCaption();
    const revised = reviseEditPlan({
      editPlanId: plan.id,
      segments: plan.spec.segments.map((segment) => ({
        assetId: segment.assetId,
        srcInMs: segment.srcInMs,
        srcOutMs: segment.srcOutMs,
        role: segment.role,
        audioMode: segment.audioMode,
      })),
      createdBy: "test",
    });
    expect(revised.spec.captions.mode).toBe("oversight_only");
    expect(revised.spec.captions.source).toBe("ocr");
  });

  it("没有转写证据时字幕清空，而不是留着旧坐标骗人", () => {
    state.db!.prepare("DELETE FROM evidence").run();
    const plan = planWithCaption();
    const revised = reviseEditPlan({
      editPlanId: plan.id,
      segments: plan.spec.segments.map((segment) => ({
        assetId: segment.assetId,
        srcInMs: segment.srcInMs,
        srcOutMs: segment.srcOutMs,
        role: segment.role,
        audioMode: segment.audioMode,
      })),
      createdBy: "test",
    });
    expect(revised.spec.captions.segments).toEqual([]);
  });
});
