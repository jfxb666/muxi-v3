import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { buildCepSpec, SOURCE_SHA } from "./helpers/cep-fixture";

/**
 * 音频落点吸附（SPEC §26.7）：旧版 `audio-snap` 的等价物。
 *
 * 两条硬要求：①只产出建议，不写库；②没有音轨、没有静音数据的素材一律不算
 * 「探测过」，否则界面会把「没探头」误报成「没有可吸的地方」。
 */

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({
  app: { getPath: () => join(process.cwd(), ".tmp-silence-test") },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("未初始化数据库");
    return state.db;
  },
}));

const { DatabaseSync: Sqlite } = await import("node:sqlite");
const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan, getEditPlan } = await import("../src/main/services/edit-plan-service");
const { snapEditPlanToSilence } = await import("../src/main/services/edit-plan-silence");
const { parseSilenceOutput } = await import("../src/main/media/silence-probe");

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-silence-"));
  state.db = new Sqlite(":memory:");
  runMigrations(state.db);
  state.db
    .prepare(`INSERT INTO projects (id, name, root_path) VALUES ('p1', '项目', ?)`)
    .run(root);
  for (const [id, rel] of [["a1", "media/a1.mp4"], ["a2", "media/a2.mp4"]]) {
    const target = join(root, rel);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, `stub-${id}`, "utf8");
  }
});

afterEach(() => {
  state.db?.close();
  state.db = null;
  rmSync(root, { recursive: true, force: true });
});

function spec() {
  const base = buildCepSpec();
  return {
    ...base,
    sources: base.sources.map((source) => ({ ...source, assetSha256: SOURCE_SHA })),
  };
}

describe("parseSilenceOutput", () => {
  it("成对的 start/end 各自成区间", () => {
    const text = [
      "[silencedetect @ 0x1] silence_start: 1.234",
      "[silencedetect @ 0x1] silence_end: 2.5 | silence_duration: 1.266",
    ].join("\n");

    expect(parseSilenceOutput(text)).toEqual([{ startMs: 1234, endMs: 2500 }]);
  });

  it("只有结尾一个 start、且给了总时长：补到文件尾部", () => {
    expect(parseSilenceOutput("silence_start: 8.5", 9000)).toEqual([{ startMs: 8500, endMs: 9000 }]);
  });

  it("只有结尾一个 start、不知道总时长：不猜", () => {
    expect(parseSilenceOutput("silence_start: 8.5")).toEqual([]);
  });
});

describe("snapEditPlanToSilence", () => {
  it("把切点吸进静音，但不写库", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: spec(), createdBy: "test" });
    const before = JSON.stringify(getEditPlan(plan.id)?.spec);

    const result = await snapEditPlanToSilence({
      editPlanId: plan.id,
      detect: async () => [{ startMs: 29_400, endMs: 29_700 }],
    });

    expect(result.changes.length).toBeGreaterThan(0);
    expect(JSON.stringify(getEditPlan(plan.id)?.spec)).toBe(before);
  });

  it("没有音轨的素材不算「探测过」", async () => {
    const base = spec();
    const plan = createEditPlan({
      projectId: "p1",
      spec: { ...base, sources: base.sources.map((source) => ({ ...source, hasAudio: false })) },
      createdBy: "test",
    });
    let calls = 0;

    const result = await snapEditPlanToSilence({
      editPlanId: plan.id,
      detect: async () => {
        calls += 1;
        return [];
      },
    });

    expect(calls).toBe(0);
    expect(result.probedAssets).toBe(0);
  });

  it("已被取代的计划不再吸附（它代表的是上一版内容）", async () => {
    const first = createEditPlan({ projectId: "p1", spec: spec(), createdBy: "test" });
    createEditPlan({ projectId: "p1", spec: spec(), createdBy: "test", supersedesPlanId: first.id });

    await expect(
      snapEditPlanToSilence({ editPlanId: first.id, detect: async () => [] })
    ).rejects.toThrow("已被新版本取代");
  });

  it("计划不存在时报错，不静默返回空", async () => {
    await expect(snapEditPlanToSilence({ editPlanId: "plan_missing", detect: async () => [] })).rejects.toThrow(
      "交付计划不存在"
    );
  });
});
