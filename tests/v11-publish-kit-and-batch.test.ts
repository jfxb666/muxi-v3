import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDemoDrama,
  generateCutPlanSession,
  previewSessionClipVideo,
  scanSeriesBatchRoot,
} from "../src/main/duanju/cut-series";
import { writeMultiTimelineJianyingDraft } from "../src/main/duanju/jianying-direct-writer";
import {
  buildViralTitlesAndHashtags,
  exportPublishKit,
} from "../src/main/duanju/publish-kit";
import { setStoreDataDirForTests } from "../src/main/storage/app-store";

const cleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  setStoreDataDirForTests(null);
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races on Windows
    }
  }
});

describe("v1.1 Phase 1: Series Batch Scan, 5s Video Preview, Viral Publish Kit & JianYing Cover/Marks", () => {
  it("generates 3 distinct viral titles and clean hashtags without paid API calls", () => {
    const res = buildViralTitlesAndHashtags({
      dramaTitle: "林凤英的救赎",
      clipTitle: "奶奶当场翻脸",
      openText: "大孙子，这笔账今天必须算清楚",
      endText: "你以为我真的不知道你的身份吗",
      clipNo: 1,
    });

    expect(res.viralTitles).toHaveLength(3);
    for (const t of res.viralTitles) {
      expect(t.length).toBeGreaterThan(8);
      expect(t).toContain("林凤英的救赎");
    }
    expect(new Set(res.viralTitles).size).toBe(3);
    expect(res.hashtags).toContain("#短剧推荐");
    expect(res.hashtags).toContain("#林凤英的救赎");
    expect(res.hashtags.every((h) => h.startsWith("#"))).toBe(true);
  });

  it("scans a multi-drama root folder, detects episode counts and template PNGs, and ignores invalid folders", () => {
    const root = makeTempDir("muxi-v11-batch-");
    const dramaA = path.join(root, "剧目A_复仇归来");
    const dramaB = path.join(root, "剧目B_国宴手艺");
    const singleFileDir = path.join(root, "单集无效目录");
    const emptyDir = path.join(root, "空目录");

    fs.mkdirSync(dramaA, { recursive: true });
    fs.mkdirSync(dramaB, { recursive: true });
    fs.mkdirSync(singleFileDir, { recursive: true });
    fs.mkdirSync(emptyDir, { recursive: true });

    fs.writeFileSync(path.join(dramaA, "1.mp4"), "a");
    fs.writeFileSync(path.join(dramaA, "2.mp4"), "b");
    fs.writeFileSync(path.join(dramaA, "3.mp4"), "c");
    fs.writeFileSync(path.join(dramaA, "cover_template.png"), "png");

    fs.writeFileSync(path.join(dramaB, "01.mkv"), "x");
    fs.writeFileSync(path.join(dramaB, "02.mov"), "y");

    fs.writeFileSync(path.join(singleFileDir, "1.mp4"), "only1");

    const found = scanSeriesBatchRoot(root);
    expect(found).toHaveLength(2);
    expect(found[0].dramaTitle).toBe("剧目A_复仇归来");
    expect(found[0].episodeCount).toBe(3);
    expect(found[0].detectedTemplatePng).toBe(path.join(dramaA, "cover_template.png"));

    expect(found[1].dramaTitle).toBe("剧目B_国宴手艺");
    expect(found[1].episodeCount).toBe(2);
    expect(found[1].detectedTemplatePng).toBeNull();
  });

  it("produces 5s video preview, BOM CSV + JPG covers publish kit, and JianYing draft with cover & time_marks", async () => {
    const dataDir = makeTempDir("muxi-v11-data-");
    const demoRoot = makeTempDir("muxi-v11-demo-");
    const kitOutDir = makeTempDir("muxi-v11-kit-");
    const draftsRoot = makeTempDir("muxi-v11-drafts-");
    setStoreDataDirForTests(dataDir);

    const demo = await createDemoDrama(demoRoot);
    const session = await generateCutPlanSession({
      episodesDir: demo.episodesDir,
      templatePngPath: null,
      outrosDir: demo.outrosDir,
      enableTemplate: false,
      enableOutro: true,
      clipCount: 2,
      minDurationSec: 12,
      maxDurationSec: 25,
      analysisMode: "local_offline",
      useAiEnhancement: false,
      skipOcr: true,
    });
    expect(session.rows.length).toBeGreaterThanOrEqual(2);

    // 1. 5-second real video preview
    const preview = await previewSessionClipVideo({
      sessionId: session.sessionId,
      clipNo: session.rows[0].no,
      part: "open",
    });
    expect(preview.videoDataUrl.startsWith("data:video/mp4;base64,")).toBe(true);
    expect(preview.durationSec).toBeGreaterThan(1.0);
    expect(preview.width).toBeGreaterThan(0);
    expect(preview.height).toBeGreaterThan(0);

    // 2. Viral publish kit (UTF-8 BOM CSV + Markdown + 720p JPG covers)
    const kit = await exportPublishKit({
      sessionId: session.sessionId,
      workflowKind: "series",
      outputDir: kitOutDir,
    });
    expect(fs.existsSync(kit.csvPath)).toBe(true);
    expect(fs.existsSync(kit.markdownPath)).toBe(true);
    expect(kit.coverCount).toBe(session.rows.length);
    expect(kit.items).toHaveLength(session.rows.length);

    const rawCsv = fs.readFileSync(kit.csvPath, "utf8");
    expect(rawCsv.charCodeAt(0)).toBe(0xfeff); // UTF-8 BOM for Excel
    expect(rawCsv).toContain("爆款标题1(悬念钩子)");
    for (const item of kit.items) {
      expect(item.coverPath && fs.existsSync(item.coverPath)).toBe(true);
    }

    // 3. JianYing draft with auto draft_cover.jpg & timeline time_marks
    const draft = await writeMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v11_cover_marks_test",
      canvasWidth: session.inspection.dominantWidth,
      canvasHeight: session.inspection.dominantHeight,
      fps: session.inspection.dominantFps,
      rows: session.rows,
      episodes: session.inspection.episodes,
      outros: session.inspection.outros,
      hardenedOverlaySourcePath: null,
    });
    expect(draft.verify.ok).toBe(true);
    const coverJpg = path.join(draft.draftPath, "draft_cover.jpg");
    expect(fs.existsSync(coverJpg)).toBe(true);
    expect(fs.statSync(coverJpg).size).toBeGreaterThan(400);

    const meta = JSON.parse(
      fs.readFileSync(path.join(draft.draftPath, "draft_meta_info.json"), "utf8"),
    ) as { draft_cover?: string };
    expect(meta.draft_cover).toBe("draft_cover.jpg");

    const rootContent = JSON.parse(
      fs.readFileSync(path.join(draft.draftPath, "draft_content.json"), "utf8"),
    ) as { materials?: { time_marks?: unknown[] } };
    expect(Array.isArray(rootContent.materials?.time_marks)).toBe(true);
    expect((rootContent.materials?.time_marks ?? []).length).toBeGreaterThanOrEqual(1);
  }, 60_000);
});
