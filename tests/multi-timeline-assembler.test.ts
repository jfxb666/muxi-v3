import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  assembleMultiTimelineDraft,
  validateMultiTimelineDraft,
} from "../src/main/workflows/short-drama-batch/multi-timeline-assembler";

const UPPERCASE_UUID_V4 = /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/;

function timelineContent(durationUs: number, options: { gapAt?: number } = {}): string {
  const segments = options.gapAt === undefined
    ? [{ target_timerange: { start: 0, duration: durationUs } }]
    : [
      { target_timerange: { start: 0, duration: options.gapAt } },
      { target_timerange: { start: options.gapAt + 1000, duration: durationUs - options.gapAt - 1000 } },
    ];
  return JSON.stringify({
    canvas_config: { width: 1080, height: 1920, ratio: "original" },
    duration: durationUs,
    fps: 30,
    id: "lowercase-content-id",
    tracks: [{ id: "track-0", type: "video", segments }],
    update_time: 1,
  });
}

async function writeStage(root: string, name: string, content: string): Promise<string> {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "draft_content.json"), content, "utf8");
  return dir;
}

async function makeWorkspace(): Promise<{ root: string; stage: string[]; out: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-multitl-"));
  const stage: string[] = [];
  stage.push(await writeStage(root, "tl01", timelineContent(2_000_000)));
  stage.push(await writeStage(root, "tl02", timelineContent(3_500_000)));
  stage.push(await writeStage(root, "tl03", timelineContent(5_000_000)));
  return { root, stage, out: path.join(root, "out", "MUXI-MultiTL") };
}

describe("multi-timeline assembly", () => {
  it("assembles one draft with N timelines and passes every structural check", async () => {
    const { root, stage, out } = await makeWorkspace();
    const assembly = await assembleMultiTimelineDraft({
      stageDraftPaths: stage,
      outDir: out,
      names: ["01-开场", "02-反转", "03-收尾"],
    });
    expect(assembly.timelines).toHaveLength(3);
    expect(assembly.timelines.map((entry) => entry.name)).toEqual(["01-开场", "02-反转", "03-收尾"]);
    expect(assembly.timelines.map((entry) => entry.durationUs)).toEqual([2_000_000, 3_500_000, 5_000_000]);
    expect(assembly.timelines.every((entry) => UPPERCASE_UUID_V4.test(entry.timelineId))).toBe(true);
    expect(assembly.checks.filter((check) => !check.passed)).toEqual([]);

    const timelinesRoot = path.join(out, "Timelines");
    const dirs = (await fs.readdir(timelinesRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    expect(dirs).toHaveLength(3);
    for (const dir of dirs) {
      const content = JSON.parse(await fs.readFile(path.join(timelinesRoot, dir, "draft_content.json"), "utf8")) as { id: string };
      expect(content.id).toBe(dir);
      const raw = await fs.readFile(path.join(timelinesRoot, dir, "draft_content.json"));
      expect(raw[0]).toBe(0x7b);
    }

    const project = JSON.parse(await fs.readFile(path.join(timelinesRoot, "project.json"), "utf8")) as {
      id: string;
      main_timeline_id: string;
      timelines: Array<{ id: string; name: string }>;
      version: number;
    };
    const layout = JSON.parse(await fs.readFile(path.join(out, "timeline_layout.json"), "utf8")) as {
      activeTimeline: string;
      dockItems: Array<{ timelineIds: string[]; timelineNames: string[] }>;
    };
    expect(project.main_timeline_id).toBe(assembly.mainTimelineId);
    expect(project.id).toBe(assembly.mainTimelineId);
    expect(project.version).toBe(0);
    expect(layout.activeTimeline).toBe(assembly.mainTimelineId);
    expect(layout.dockItems[0].timelineIds).toEqual(assembly.timelines.map((entry) => entry.timelineId));
    expect(layout.dockItems[0].timelineNames).toEqual(project.timelines.map((entry) => entry.name));

    const rootBytes = await fs.readFile(path.join(out, "draft_content.json"));
    const mainBytes = await fs.readFile(path.join(timelinesRoot, assembly.mainTimelineId, "draft_content.json"));
    expect(rootBytes.equals(mainBytes)).toBe(true);
    await fs.rm(root, { recursive: true, force: true });
  });

  it("copies the base draft's auxiliary files and rewrites draft_meta_info for the new folder", async () => {
    const { root, stage, out } = await makeWorkspace();
    const baseDir = path.join(root, "base");
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(path.join(baseDir, "draft_meta_info.json"), JSON.stringify({
      draft_name: "old-name",
      draft_fold_path: "D:/old/path",
      draft_root_path: "D:/old",
      draft_id: "lowercase-id",
      tm_draft_create: 1,
      tm_draft_modified: 1,
      extra_field: "preserved",
    }), "utf8");
    await fs.writeFile(path.join(baseDir, "draft_settings"), '{"settings":true}', "utf8");

    await assembleMultiTimelineDraft({ stageDraftPaths: stage, outDir: out, names: ["A", "B", "C"], metaFromDraftPath: baseDir });
    const meta = JSON.parse(await fs.readFile(path.join(out, "draft_meta_info.json"), "utf8")) as Record<string, unknown>;
    expect(meta.draft_name).toBe("MUXI-MultiTL");
    expect(meta.draft_fold_path).toBe(out.replace(/\\/g, "/"));
    expect(meta.draft_root_path).toBe(path.dirname(out).replace(/\\/g, "/"));
    expect(UPPERCASE_UUID_V4.test(String(meta.draft_id))).toBe(true);
    expect(meta.extra_field).toBe("preserved");
    expect(String(await fs.readFile(path.join(out, "draft_settings"), "utf8"))).toBe('{"settings":true}');
    await fs.rm(root, { recursive: true, force: true });
  });

  it("refuses to overwrite a non-empty draft directory", async () => {
    const { root, stage, out } = await makeWorkspace();
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(path.join(out, "draft_content.json"), "{}", "utf8");
    await expect(assembleMultiTimelineDraft({ stageDraftPaths: stage, outDir: out, names: ["A", "B", "C"] }))
      .rejects.toThrow(/拒绝覆盖用户草稿/);
    await fs.rm(root, { recursive: true, force: true });
  });

  it("refuses encrypted stage content instead of guessing at the structure", async () => {
    const { root, out } = await makeWorkspace();
    const encrypted = await writeStage(root, "enc", "ENCRYPTED-BLOB");
    await expect(assembleMultiTimelineDraft({ stageDraftPaths: [encrypted], outDir: out, names: ["A"] }))
      .rejects.toThrow(/不是明文草稿内容/);
    await fs.rm(root, { recursive: true, force: true });
  });

  it("rejects duplicated tab names and a name count that does not match the timelines", async () => {
    const { root, stage, out } = await makeWorkspace();
    await expect(assembleMultiTimelineDraft({ stageDraftPaths: stage, outDir: out, names: ["A", "A", "C"] }))
      .rejects.toThrow(/不能重复/);
    await expect(assembleMultiTimelineDraft({ stageDraftPaths: stage, outDir: out, names: ["A"] }))
      .rejects.toThrow(/数量与草稿数量不一致/);
    await fs.rm(root, { recursive: true, force: true });
  });

  it("moves compiled media into the assembled draft and repoints every reference", async () => {
    const { root, out } = await makeWorkspace();
    const stageDir = path.join(root, "stage-media");
    await fs.mkdir(path.join(stageDir, "assets", "video"), { recursive: true });
    await fs.writeFile(path.join(stageDir, "assets", "video", "a.mp4"), Buffer.alloc(2048, 7));
    const mediaPath = path.join(stageDir, "assets", "video", "a.mp4");
    await fs.writeFile(path.join(stageDir, "draft_content.json"), JSON.stringify({
      duration: 2_000_000,
      id: "x",
      materials: { videos: [{ id: "m1", path: mediaPath, material_name: "a.mp4" }] },
      tracks: [{ segments: [{ target_timerange: { start: 0, duration: 2_000_000 }, material_id: "m1" }] }],
    }), "utf8");

    const assembly = await assembleMultiTimelineDraft({
      stageDraftPaths: [stageDir],
      outDir: out,
      names: ["01-素材"],
      mediaRelocation: { sourceDirs: [stageDir] },
    });
    expect(assembly.mediaCopyBytes).toBe(2048);
    expect(assembly.checks.find((check) => check.id === "media_relocated")?.passed).toBe(true);
    const content = JSON.parse(await fs.readFile(path.join(out, "Timelines", assembly.mainTimelineId, "draft_content.json"), "utf8")) as {
      materials: { videos: Array<{ path: string }> };
    };
    const expected = path.join(out, "assets", "tl-1", "video", "a.mp4");
    expect(content.materials.videos[0].path).toBe(expected);
    expect((await fs.stat(expected)).size).toBe(2048);
    await fs.rm(root, { recursive: true, force: true });
  });

  it("detects a root copy that drifted from the main timeline and a gap inside a timeline", async () => {
    const { root, stage, out } = await makeWorkspace();
    const assembly = await assembleMultiTimelineDraft({ stageDraftPaths: stage, outDir: out, names: ["A", "B", "C"] });

    await fs.appendFile(path.join(out, "draft_content.json"), " ", "utf8");
    const gapStage = await writeStage(root, "tl-gap", timelineContent(5_000_000, { gapAt: 1_000_000 }));
    const gapOut = path.join(root, "out", "gap");
    await expect(assembleMultiTimelineDraft({ stageDraftPaths: [gapStage], outDir: gapOut, names: ["gap"] }))
      .rejects.toThrow(/segments_contiguous|零空隙/);

    const checks = await validateMultiTimelineDraft(out);
    const rootCheck = checks.find((check) => check.id === "root_equals_main");
    expect(rootCheck?.passed).toBe(false);
    expect(assembly.checks.every((check) => check.passed)).toBe(true);
    await fs.rm(root, { recursive: true, force: true });
  });
});
