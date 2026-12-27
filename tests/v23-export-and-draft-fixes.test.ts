import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CutRowDto,
  EpisodeItemDto,
  MashupClipDto,
  MashupPlanSessionDto,
  MashupSourceItemDto,
  OutroItemDto,
} from "../src/shared/duanju-ipc";
import {
  resolveSafeChildDir,
  sanitizeJianyingDraftName,
  verifyJianyingDraftOnDisk,
  writeMultiTimelineJianyingDraft,
  writeMashupMultiTimelineJianyingDraft,
} from "../src/main/duanju/jianying-direct-writer";
import {
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
  sanitizeMashupDraftName,
  writeMashupAuditBundle,
} from "../src/main/duanju/mashup-series";
import * as mashupRenderer from "../src/main/duanju/mashup-renderer";
import { buildDedupRecipe } from "../src/main/duanju/mashup-policy";
import { writeRgbaPng } from "../src/main/media/ffmpeg";
import {
  closeAppStore,
  saveMashupSession,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

const cleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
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

function makeEpisode(tmpDir: string, durationSec = 60): EpisodeItemDto {
  return {
    episodeNum: 1,
    fileName: "ep1.mp4",
    filePath: path.join(tmpDir, "videos", "ep1.mp4"),
    durationSec,
    absStartSec: 0,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: true,
  };
}

function makeRow(overrides: Partial<CutRowDto> = {}): CutRowDto {
  return {
    no: 1,
    title: "测试切片",
    startAbsSec: 1,
    endAbsSec: 10,
    bodyDurationSec: 9,
    outroId: null,
    outroFileName: null,
    outroDurationSec: 0,
    totalDurationSec: 9,
    startEpisodeNum: 1,
    startLocalSec: 1,
    endEpisodeNum: 1,
    endLocalSec: 10,
    openText: "开头",
    endText: "结尾",
    startAnchorId: null,
    endAnchorId: null,
    postSpeechGapSec: 0.5,
    startLeadSec: 0,
    audioCheckOk: true,
    audioNote: "ok",
    ...overrides,
  };
}

function createOverlayPng(filePath: string, edgeAlpha: number): void {
  const w = 64;
  const h = 64;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = edgeAlpha;
  }
  writeRgbaPng(filePath, w, h, rgba);
}

interface TimelineInspection {
  tid: string;
  mainSegCount: number;
  overlayDurationUs: number | null;
  videos: Array<{ type?: string; path?: string }>;
}

function inspectDraftTimelines(draftPath: string): TimelineInspection[] {
  const project = JSON.parse(
    fs.readFileSync(path.join(draftPath, "Timelines", "project.json"), "utf8"),
  ) as { timelines: Array<{ id: string }> };
  return project.timelines.map(({ id }) => {
    const content = JSON.parse(
      fs.readFileSync(path.join(draftPath, "Timelines", id, "draft_content.json"), "utf8"),
    ) as {
      tracks?: Array<{
        name?: string;
        segments?: Array<{ target_timerange: { start: number; duration: number } }>;
      }>;
      materials?: { videos?: Array<{ type?: string; path?: string }> };
    };
    const mainTrack = (content.tracks ?? []).find((t) => t.name === "VideoTrack");
    const overlayTrack = (content.tracks ?? []).find((t) => t.name === "Overlay");
    return {
      tid: id,
      mainSegCount: mainTrack?.segments?.length ?? 0,
      overlayDurationUs: overlayTrack?.segments?.[0]?.target_timerange.duration ?? null,
      videos: content.materials?.videos ?? [],
    };
  });
}

describe("v2.3.0 C3: 多时间线草稿混用有/无片尾不再误报", () => {
  it("混用有片尾 + 无片尾行：verify.ok=true 且两条时间线 Overlay 时长分别严格匹配各自正片长度", async () => {
    const tmp = makeTempDir("muxi-v23-c3-mixed-");
    const overlayPath = path.join(tmp, "good_overlay.png");
    createOverlayPng(overlayPath, 0);

    const outroPath = path.join(tmp, "outro_valid.mp4");
    fs.mkdirSync(path.dirname(outroPath), { recursive: true });
    fs.writeFileSync(outroPath, Buffer.from("dummy outro"));
    const outro: OutroItemDto = {
      id: "o1",
      fileName: "outro_valid.mp4",
      filePath: outroPath,
      durationSec: 2,
      width: 1080,
      height: 1920,
    };

    const draftsRoot = path.join(tmp, "drafts");
    const res = await writeMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v23_mixed_outro",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [
        makeRow({ no: 1, title: "有片尾行", startAbsSec: 1, endAbsSec: 10, outroId: "o1" }),
        makeRow({ no: 2, title: "无片尾行", startAbsSec: 12, endAbsSec: 25, outroId: null }),
      ],
      episodes: [makeEpisode(tmp)],
      outros: [outro],
      hardenedOverlaySourcePath: overlayPath,
    });

    expect(res.verify.ok).toBe(true);
    expect(res.verify.overlayCoversBodyOnly).toBe(true);
    expect(res.verify.overlayEdgeAlphaZero).toBe(true);

    const timelines = inspectDraftTimelines(res.draftPath);
    expect(timelines).toHaveLength(2);
    // Row 1: body 9s (1→10) + 2s outro => Overlay covers only 9s body
    expect(timelines[0].mainSegCount).toBe(2);
    expect(timelines[0].overlayDurationUs).toBe(9_000_000);
    // Row 2: no outro => body 13s (12→25), Overlay covers full 13s
    expect(timelines[1].mainSegCount).toBe(1);
    expect(timelines[1].overlayDurationUs).toBe(13_000_000);
  });

  it("某行 outroId 指向不存在的文件而另一行有合法片尾：跳过缺失片尾且 verify.ok=true", async () => {
    const tmp = makeTempDir("muxi-v23-c3-missing-outro-");
    const overlayPath = path.join(tmp, "good_overlay.png");
    createOverlayPng(overlayPath, 0);

    const validOutroPath = path.join(tmp, "outro_valid.mp4");
    fs.mkdirSync(path.dirname(validOutroPath), { recursive: true });
    fs.writeFileSync(validOutroPath, Buffer.from("dummy outro"));
    const outros: OutroItemDto[] = [
      {
        id: "missing",
        fileName: "missing.mp4",
        filePath: path.join(tmp, "outros", "missing.mp4"), // 文件不存在
        durationSec: 2,
        width: 1080,
        height: 1920,
      },
      {
        id: "valid",
        fileName: "outro_valid.mp4",
        filePath: validOutroPath,
        durationSec: 2,
        width: 1080,
        height: 1920,
      },
    ];

    const draftsRoot = path.join(tmp, "drafts");
    const res = await writeMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v23_missing_outro",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [
        makeRow({ no: 1, title: "缺失片尾行", startAbsSec: 1, endAbsSec: 10, outroId: "missing" }),
        makeRow({ no: 2, title: "合法片尾行", startAbsSec: 12, endAbsSec: 25, outroId: "valid" }),
      ],
      episodes: [makeEpisode(tmp)],
      outros,
      hardenedOverlaySourcePath: overlayPath,
    });

    expect(res.verify.ok).toBe(true);
    expect(res.verify.overlayCoversBodyOnly).toBe(true);
    expect(res.verify.details.some((d) => d.includes("Overlay"))).toBe(false);

    const timelines = inspectDraftTimelines(res.draftPath);
    expect(timelines).toHaveLength(2);
    // Row 1 missing outro is skipped => only body segment, overlay covers full 9s
    expect(timelines[0].mainSegCount).toBe(1);
    expect(timelines[0].overlayDurationUs).toBe(9_000_000);
    expect(timelines[0].videos.filter((v) => v.type === "video")).toHaveLength(1);
    // Row 2 valid outro appended => overlay covers 13s body only
    expect(timelines[1].mainSegCount).toBe(2);
    expect(timelines[1].overlayDurationUs).toBe(13_000_000);
  });
});

describe("v2.3.0 I1/C3: verifyJianyingDraftOnDisk 篡改负例与逐行片尾判定", () => {
  it("篡改 Timelines/<tid>/draft_content.json 的 id 为其他字符串 → idsConsistent=false 且 ok=false", async () => {
    const tmp = makeTempDir("muxi-v23-i1-tamper-");
    const draftsRoot = path.join(tmp, "drafts");
    const res = await writeMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v23_tamper_id",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [
        makeRow({ no: 1, title: "行1", startAbsSec: 1, endAbsSec: 8 }),
        makeRow({ no: 2, title: "行2", startAbsSec: 10, endAbsSec: 18 }),
      ],
      episodes: [makeEpisode(tmp)],
      outros: [],
      hardenedOverlaySourcePath: null,
    });
    expect(res.verify.ok).toBe(true);

    const project = JSON.parse(
      fs.readFileSync(path.join(res.draftPath, "Timelines", "project.json"), "utf8"),
    ) as { timelines: Array<{ id: string }> };
    const targetTid = project.timelines[1].id;
    const targetPath = path.join(res.draftPath, "Timelines", targetTid, "draft_content.json");
    const content = JSON.parse(fs.readFileSync(targetPath, "utf8")) as { id?: string };
    content.id = "TAMPERED_TIMELINE_ID";
    fs.writeFileSync(targetPath, JSON.stringify(content), "utf8");

    const verify = await verifyJianyingDraftOnDisk({
      draftPath: res.draftPath,
      expectedTimelineCount: 2,
      expectOverlay: false,
      expectOutro: false,
    });
    expect(verify.idsConsistent).toBe(false);
    expect(verify.ok).toBe(false);
    expect(verify.details.some((d) => d.includes("content.id 不匹配"))).toBe(true);
    expect(verify.details.some((d) => d.includes("TAMPERED_TIMELINE_ID"))).toBe(true);
  });

  it("expectOutroByTimeline 逐行判定：有片尾/无片尾混排（不传旧 expectOutro）也按各自正片校验", async () => {
    const tmp = makeTempDir("muxi-v23-c3-per-timeline-");
    const overlayPath = path.join(tmp, "good_overlay.png");
    createOverlayPng(overlayPath, 0);
    const outroPath = path.join(tmp, "outro_valid.mp4");
    fs.mkdirSync(path.dirname(outroPath), { recursive: true });
    fs.writeFileSync(outroPath, Buffer.from("dummy outro"));
    const episodes: EpisodeItemDto[] = [
      makeEpisode(tmp, 60),
      {
        ...makeEpisode(tmp, 60),
        episodeNum: 2,
        fileName: "ep2.mp4",
        filePath: path.join(tmp, "videos", "ep2.mp4"),
        absStartSec: 60,
      },
    ];

    const res = await writeMultiTimelineJianyingDraft({
      draftsRoot: path.join(tmp, "drafts"),
      draftName: "v23_per_timeline",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [
        makeRow({ no: 1, title: "有片尾", startAbsSec: 1, endAbsSec: 10, outroId: "o1" }),
        // 跨两集两段且无片尾：若被错标为 expectOutro=true，Overlay 会按片尾起点校验而失败
        makeRow({ no: 2, title: "无片尾跨集", startAbsSec: 12, endAbsSec: 75, outroId: null }),
      ],
      episodes,
      outros: [
        {
          id: "o1",
          fileName: "outro_valid.mp4",
          filePath: outroPath,
          durationSec: 2,
          width: 1080,
          height: 1920,
        },
      ],
      hardenedOverlaySourcePath: overlayPath,
    });
    expect(res.verify.ok).toBe(true);
    const timelines = inspectDraftTimelines(res.draftPath);
    expect(timelines[0].mainSegCount).toBe(2);
    expect(timelines[1].mainSegCount).toBe(2);
    expect(timelines[1].overlayDurationUs).toBe(63_000_000);

    // 反向验证：若把逐行字段全部标成 true，第二行无片尾会被要求按“片尾起点”对齐而失败
    const wrong = await verifyJianyingDraftOnDisk({
      draftPath: res.draftPath,
      expectedTimelineCount: 2,
      expectOverlay: true,
      expectOutro: true,
      expectOutroByTimeline: [true, true],
    });
    expect(wrong.overlayCoversBodyOnly).toBe(false);
    expect(wrong.ok).toBe(false);

    const right = await verifyJianyingDraftOnDisk({
      draftPath: res.draftPath,
      expectedTimelineCount: 2,
      expectOverlay: true,
      expectOutro: true,
      expectOutroByTimeline: [true, false],
    });
    expect(right.overlayCoversBodyOnly).toBe(true);
    expect(right.ok).toBe(true);
  });
});

describe("v2.3.0 I2: 草稿原子暂存事务回滚与成功切换", () => {
  it("新草稿自检失败时旧草稿完好且不产生 _bak_/残留 .writing_；成功覆盖才生成 _bak_ 且 meta 指向正式 draftPath", async () => {
    const tmp = makeTempDir("muxi-v23-i2-tx-");
    const draftsRoot = path.join(tmp, "drafts");
    const draftName = "v23_atomic";
    const goodOverlayPath = path.join(tmp, "good_overlay.png");
    const badOverlayPath = path.join(tmp, "bad_overlay.png");
    createOverlayPng(goodOverlayPath, 0);
    createOverlayPng(badOverlayPath, 160); // 最外 10px 非零透明度 → 自检必失败

    const baseOptions = {
      draftsRoot,
      draftName,
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [
        makeRow({ no: 1, title: "旧草稿行1", startAbsSec: 1, endAbsSec: 8 }),
        makeRow({ no: 2, title: "旧草稿行2", startAbsSec: 10, endAbsSec: 18 }),
      ],
      episodes: [makeEpisode(tmp)],
      outros: [],
    };

    // 1) 先写入一份合法旧草稿
    const oldRes = await writeMultiTimelineJianyingDraft({
      ...baseOptions,
      hardenedOverlaySourcePath: goodOverlayPath,
    });
    expect(oldRes.verify.ok).toBe(true);
    const oldDraftPath = oldRes.draftPath;
    const markerPath = path.join(oldDraftPath, "legacy_marker.txt");
    fs.writeFileSync(markerPath, "old-draft-intact", "utf8");
    const oldRootHashBefore = fs.readFileSync(path.join(oldDraftPath, "draft_content.json"));

    // 2) 新写入失败（坏模板边缘非零透明度）
    await expect(
      writeMultiTimelineJianyingDraft({
        ...baseOptions,
        hardenedOverlaySourcePath: badOverlayPath,
      }),
    ).rejects.toThrow(/剪映草稿自检未通过/);

    // 旧草稿必须原样保留，未被改名备份，且不残留 .writing_* 暂存目录
    expect(fs.existsSync(oldDraftPath)).toBe(true);
    expect(fs.readFileSync(markerPath, "utf8")).toBe("old-draft-intact");
    expect(fs.readFileSync(path.join(oldDraftPath, "draft_content.json"))).toEqual(oldRootHashBefore);
    const entriesAfterFail = fs.readdirSync(draftsRoot);
    expect(entriesAfterFail.some((n) => n.includes("_bak_"))).toBe(false);
    expect(entriesAfterFail.some((n) => n.includes(".writing_"))).toBe(false);

    // 3) 成功覆盖：旧草稿改名 _bak_YYYYMMDDHHMMSS，新草稿 meta 指向正式 draftPath
    const newRes = await writeMultiTimelineJianyingDraft({
      ...baseOptions,
      hardenedOverlaySourcePath: goodOverlayPath,
    });
    expect(newRes.verify.ok).toBe(true);
    expect(newRes.backedUpEncryptedPath).toBeTruthy();
    const bakName = path.basename(newRes.backedUpEncryptedPath!);
    expect(bakName).toMatch(/^v23_atomic_bak_\d{14}_[0-9a-f]{4}$/);
    expect(fs.existsSync(newRes.backedUpEncryptedPath!)).toBe(true);
    expect(
      fs.readFileSync(path.join(newRes.backedUpEncryptedPath!, "legacy_marker.txt"), "utf8"),
    ).toBe("old-draft-intact");

    const entriesAfterSuccess = fs.readdirSync(draftsRoot);
    expect(entriesAfterSuccess.some((n) => n.includes(".writing_"))).toBe(false);
    expect(entriesAfterSuccess.filter((n) => n.includes("_bak_"))).toHaveLength(1);

    const meta = JSON.parse(
      fs.readFileSync(path.join(newRes.draftPath, "draft_meta_info.json"), "utf8"),
    ) as { draft_fold_path?: string; draft_root_path?: string };
    expect(meta.draft_fold_path).toBe(newRes.draftPath.replace(/\\/g, "/"));
    expect(meta.draft_fold_path).not.toContain(".writing_");
    expect(meta.draft_root_path).toBe(draftsRoot.replace(/\\/g, "/"));

    // 草稿内部 Overlay 素材路径也必须指向正式 draftPath 而非临时目录
    const timelines = inspectDraftTimelines(newRes.draftPath);
    const overlayVideos = timelines[0].videos.filter((v) => v.type === "photo");
    expect(overlayVideos).toHaveLength(1);
    expect(overlayVideos[0].path).toBe(
      path.join(newRes.draftPath, "muxi_assets", "good_overlay.png"),
    );
    expect(overlayVideos[0].path).not.toContain(".writing_");
    expect(fs.existsSync(overlayVideos[0].path!)).toBe(true);
    const rawMainContent = fs.readFileSync(
      path.join(newRes.draftPath, "Timelines", timelines[0].tid, "draft_content.json"),
      "utf8",
    );
    expect(rawMainContent).not.toContain(".writing_");
  });
});

describe("v2.3.0 C4: sanitizeMashupDraftName 与混剪审计包路径安全", () => {
  it("净化 Windows 非法字符、.. 路径穿越、控制字符并保留合法中文/数字/连字符名称", () => {
    expect(sanitizeMashupDraftName("合法中文-123名")).toBe("合法中文-123名");
    expect(sanitizeMashupDraftName("剧目-1230-混剪12条")).toBe("剧目-1230-混剪12条");

    const evil1 = sanitizeMashupDraftName("她是谁?:A/B*");
    expect(evil1.length).toBeGreaterThan(0);
    expect(evil1).not.toMatch(/[<>:"/\\|?*]/);
    expect(evil1).not.toContain("..");
    expect(evil1).toBe("她是谁_A_B");

    const evil2 = sanitizeMashupDraftName("..\\..\\escape");
    expect(evil2.length).toBeGreaterThan(0);
    expect(evil2).not.toContain("..");
    expect(evil2).not.toMatch(/[<>:"/\\|?*]/);
    expect(evil2).toBe("escape");

    expect(sanitizeMashupDraftName("").length).toBeGreaterThan(0);
    expect(sanitizeMashupDraftName("   ")).toBe("未命名混剪");
    expect(sanitizeMashupDraftName("???")).toBe("未命名混剪");
    expect(sanitizeMashupDraftName("", "自定义回退")).toBe("自定义回退");
    expect(sanitizeMashupDraftName("a\u0000\u001fb")).toBe("a_b");
    expect(sanitizeMashupDraftName("a__b___c")).toBe("a_b_c");
    expect(sanitizeMashupDraftName("  .a.  ")).toBe("a");
    expect(sanitizeMashupDraftName("字".repeat(120)).length).toBeLessThanOrEqual(80);
  });

  it("含非法字符/路径穿越的 draftName 生成审计包文件均安全落盘，导出剪映草稿与 MP4 审计包路径安全", async () => {
    const dataDir = makeTempDir("muxi-v23-c4-data-");
    setStoreDataDirForTests(dataDir);

    const src: MashupSourceItemDto = {
      id: "src_a",
      fileName: "src_a.mp4",
      filePath: path.join(dataDir, "virtual", "src_a.mp4"),
      fileSizeBytes: 1_000_000,
      durationSec: 300,
      width: 1080,
      height: 1920,
      fps: 30,
      bitrateKbps: 3200,
      hasAudio: true,
      loudnessLufs: -13.0,
      truePeakDb: -1.0,
      isDuplicateOfId: null,
      activeCrop: null,
      effectiveOrientation: "portrait",
      qualityScore: 90,
      qualityTier: "high",
      hookEndSec: 0,
      hookConfidence: 0,
      hasDistinctHook: false,
      hookText: "",
      ctaTrimStartSec: 300,
      ctaDetected: false,
      ctaText: "",
      bodyStartSec: 0,
      bodyEndSec: 298,
      usableBodySec: 298,
      isLongCompilation: false,
    };

    const makeSession = (rawDraftName: string, sessionId: string): MashupPlanSessionDto => {
      const clip: MashupClipDto = {
        no: 1,
        title: "混剪01",
        orientation: "portrait",
        targetWidth: 1080,
        targetHeight: 1920,
        segments: [
          {
            role: "hook",
            sourceId: "src_a",
            filePath: src.filePath,
            fileName: "src_a.mp4",
            trimStartSec: 0,
            trimEndSec: 5,
            durationSec: 5,
            sourceWidth: 1080,
            sourceHeight: 1920,
            gainDb: 0,
          },
          {
            role: "body",
            sourceId: "src_a",
            filePath: src.filePath,
            fileName: "src_a.mp4",
            trimStartSec: 10,
            trimEndSec: 150,
            durationSec: 140,
            sourceWidth: 1080,
            sourceHeight: 1920,
            gainDb: 0,
          },
        ],
        hookSourceId: "src_a",
        bodySourceIds: ["src_a"],
        outroId: null,
        outroFileName: null,
        totalDurationSec: 145,
        hookDurationSec: 5,
        midSpliceCount: 0,
        dedupRecipe: buildDedupRecipe(1, "deep_remix", false),
        originality: { totalScore: 92, level: "high", breakdown: [], warnings: [] },
        audioCheckOk: true,
        audioNote: "ok",
        hookText: "前贴台词",
        endText: "悬念结尾台词",
      };
      return {
        sessionId,
        workflowKind: "mashup",
        createdAt: new Date().toISOString(),
        dramaTitle: "混剪剧目",
        sourcesDir: path.join(dataDir, "sources"),
        outrosDir: null,
        draftName: rawDraftName,
        depthMode: "deep_remix",
        orientationMode: "auto_group",
        targetClipCount: 1,
        minDurationSec: 120,
        maxDurationSec: 260,
        plannerUsed: "local_rules",
        sources: [src],
        splicePoints: [],
        outros: [],
        clips: [clip],
        orientationGroups: [{ orientation: "portrait", count: 1 }],
        validation: {
          passed: true,
          clipCount: 1,
          uniqueCombos: 1,
          uniqueEndings: 1,
          durationViolations: 0,
          duplicateSourcesSkipped: 0,
          blackBarSourcesFixed: 0,
          ctaStrippedCount: 0,
          avgOriginalityScore: 92,
          audioPassCount: 1,
          violations: [],
          warnings: [],
        },
        revision: 0,
      };
    };

    const assertAuditFilesSafe = (files: string[], outDir: string, expectedSafeBase: string) => {
      const resolvedOut = path.resolve(outDir);
      expect(files.length).toBeGreaterThanOrEqual(2);
      for (const f of files) {
        const resolved = path.resolve(f);
        expect(resolved.startsWith(resolvedOut + path.sep)).toBe(true);
        expect(path.dirname(resolved)).toBe(resolvedOut);
        expect(fs.existsSync(resolved)).toBe(true);
        const base = path.basename(resolved);
        expect(base).not.toMatch(/[<>:"/\\|?*]/);
        expect(base).not.toContain("..");
        expect(base.startsWith(expectedSafeBase)).toBe(true);
      }
    };

    // 1) writeMashupAuditBundle 直接调用：两个恶意 draftName 均安全净化并落盘在 targetDir 内
    for (let i = 0; i < 2; i++) {
      const rawName = i === 0 ? "她是谁?:A/B*" : "..\\..\\escape";
      const sessionId = `msh_v23_bundle_${i}`;
      const session = makeSession(rawName, sessionId);
      // 预置运行日志 md，确保「-完整运行日志.md」也走同一净化名称
      const logDir = path.join(dataDir, "run-logs");
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, `${sessionId}.md`), "# 运行日志", "utf8");

      const outDir = path.join(dataDir, `audit-out-${i}`);
      const bundle = writeMashupAuditBundle(session, outDir);
      const safeBase = sanitizeMashupDraftName(rawName);
      expect(bundle.files.some((f) => f.endsWith("-完整运行日志.md"))).toBe(true);
      assertAuditFilesSafe(bundle.files, outDir, safeBase);
    }

    // 2) draftNameOverride 优先且同样净化
    {
      const session = makeSession("原始名称", "msh_v23_bundle_override");
      const outDir = path.join(dataDir, "audit-out-override");
      const bundle = writeMashupAuditBundle(session, outDir, "自定义?:草稿");
      assertAuditFilesSafe(bundle.files, outDir, sanitizeMashupDraftName("自定义?:草稿"));
    }

    // 3) 导出剪映草稿：自定义/遗留恶意 draftName 净化后草稿路径与审计包文件均安全且在各自根目录内
    for (let i = 0; i < 2; i++) {
      const rawName = i === 0 ? "她是谁?:A/B*" : "..\\..\\escape";
      const sessionId = `msh_v23_export_${i}`;
      const session = makeSession(rawName, sessionId);
      saveMashupSession(session);
      const draftsRoot = path.join(dataDir, `drafts-${i}`);
      const auditOutDir = path.join(dataDir, `export-audit-out-${i}`);
      const res = await exportMashupSessionToJianyingDraft({
        sessionId,
        draftsRoot,
        auditOutputDir: auditOutDir,
        includeAuditBundle: true,
      });
      const safeName = sanitizeMashupDraftName(rawName);
      expect(res.draftName).toBe(safeName);
      expect(res.verify.ok).toBe(true);
      expect(path.resolve(res.draftPath).startsWith(path.resolve(draftsRoot) + path.sep)).toBe(true);
      expect(fs.existsSync(res.draftPath)).toBe(true);
      assertAuditFilesSafe(res.auditFiles ?? [], auditOutDir, safeName);
    }

    // 4) 导出 MP4：bundleDir 使用净化后的 draftName 且严格位于 outputDir 内
    {
      const session = makeSession("她是谁?:A/B*", "msh_v23_mp4");
      saveMashupSession(session);
      const mp4Out = path.join(dataDir, "mp4-out");
      fs.mkdirSync(mp4Out, { recursive: true });
      vi.spyOn(mashupRenderer, "exportMashupMp4Clips").mockResolvedValue({
        outputDir: mp4Out,
        exportedFiles: [],
      } as never);
      const mp4Res = await exportMashupSessionToMp4({
        sessionId: session.sessionId,
        outputDir: mp4Out,
        includeAuditBundle: true,
      });
      const safeName = sanitizeMashupDraftName("她是谁?:A/B*");
      expect(mp4Res.auditBundleDir).toBe(path.join(mp4Out, `${safeName}-交付审计包`));
      expect(path.resolve(mp4Res.auditBundleDir!).startsWith(path.resolve(mp4Out) + path.sep)).toBe(
        true,
      );
      assertAuditFilesSafe(mp4Res.auditFiles ?? [], mp4Res.auditBundleDir!, safeName);
    }
  });
});

describe("v2.3.0 Fix Pass B: 草稿名净化 / 原子暂存 / 混剪真实自检 / 缺失片尾负例", () => {
  const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

  function makeMashupClip(tmpDir: string, overrides: Partial<MashupClipDto> = {}): MashupClipDto {
    return {
      no: 1,
      title: "混剪安全回归",
      orientation: "portrait",
      targetWidth: 1080,
      targetHeight: 1920,
      segments: [
        {
          role: "hook",
          sourceId: "src_a",
          filePath: path.join(tmpDir, "missing_sources", "src_a.mp4"),
          fileName: "src_a.mp4",
          trimStartSec: 0,
          trimEndSec: 4,
          durationSec: 4,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_b",
          filePath: path.join(tmpDir, "missing_sources", "src_b.mp4"),
          fileName: "src_b.mp4",
          trimStartSec: 0,
          trimEndSec: 30,
          durationSec: 30,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_a",
      bodySourceIds: ["src_b"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 34,
      hookDurationSec: 4,
      midSpliceCount: 0,
      dedupRecipe: buildDedupRecipe(1, "deep_remix", false),
      originality: { totalScore: 92, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "ok",
      hookText: "前贴台词",
      endText: "悬念结尾台词",
      ...overrides,
    };
  }

  function makeSingleRowDraftOptions(
    tmpDir: string,
    draftsRoot: string,
    draftName: string,
    overlayPath: string | null = null,
  ) {
    return {
      draftsRoot,
      draftName,
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [
        makeRow({ no: 1, title: "安全行", startAbsSec: 1, endAbsSec: 8, outroId: null }),
      ],
      episodes: [makeEpisode(tmpDir)],
      outros: [],
      hardenedOverlaySourcePath: overlayPath,
    };
  }

  it("Windows 保留设备名与 .. 路径穿越在 sanitize / 直写器 / 混剪写入器均被安全净化且严禁越界 draftsRoot", async () => {
    // 1) 纯函数规则
    expect(sanitizeJianyingDraftName("CON")).toBe("_CON");
    expect(sanitizeJianyingDraftName("COM1")).toBe("_COM1");
    expect(sanitizeJianyingDraftName("nul.txt")).toBe("_nul.txt");
    expect(sanitizeJianyingDraftName("LPT9.mp4")).toBe("_LPT9.mp4");
    expect(sanitizeJianyingDraftName("..")).toBe("未命名草稿");
    expect(sanitizeMashupDraftName("CON")).toBe("_CON");
    expect(sanitizeMashupDraftName("COM1")).toBe("_COM1");
    expect(sanitizeMashupDraftName("nul.txt")).toBe("_nul.txt");
    expect(sanitizeMashupDraftName("..")).toBe("未命名混剪");
    expect(sanitizeMashupDraftName("..\\..\\escape")).toBe("escape");

    for (const raw of ["CON", "COM1", "nul.txt", "..", "..\\..\\escape"]) {
      for (const safe of [sanitizeMashupDraftName(raw), sanitizeJianyingDraftName(raw)]) {
        expect(safe.length).toBeGreaterThan(0);
        expect(WINDOWS_RESERVED_RE.test(safe)).toBe(false);
        expect(safe).not.toContain("..");
        expect(safe).not.toMatch(/[<>:"/\\|?*]/);
      }
    }

    const tmp = makeTempDir("muxi-v23b-names-");
    const directRoot = path.join(tmp, "direct-drafts");
    const mashupRoot = path.join(tmp, "mashup-drafts");
    const parentMarker = path.join(tmp, "parent_marker.txt");
    fs.writeFileSync(parentMarker, "keep", "utf8");

    // resolveSafeChildDir 硬断言：任何输入都返回严格位于根目录内的直接子目录
    for (const raw of ["..", "CON", "..\\..\\escape", "nul.txt"]) {
      const resolved = resolveSafeChildDir(directRoot, raw, "未命名草稿");
      expect(path.resolve(resolved.fullPath).startsWith(path.resolve(directRoot) + path.sep)).toBe(
        true,
      );
      expect(path.dirname(resolved.fullPath)).toBe(path.resolve(directRoot));
    }

    // 2) 直写器：保留设备名 + 路径穿越均不越界，父目录不被改名
    const expectedDirect: Array<[string, string]> = [
      ["CON", "_CON"],
      ["..\\..\\escape", "escape"],
      ["..", "未命名草稿"],
    ];
    for (const [raw, expected] of expectedDirect) {
      const res = await writeMultiTimelineJianyingDraft(
        makeSingleRowDraftOptions(tmp, directRoot, raw),
      );
      expect(res.draftName).toBe(expected);
      expect(path.resolve(res.draftPath)).toBe(path.join(path.resolve(directRoot), expected));
      expect(path.resolve(res.draftPath).startsWith(path.resolve(directRoot) + path.sep)).toBe(
        true,
      );
      expect(res.verify.ok).toBe(true);
      expect(fs.existsSync(res.draftPath)).toBe(true);
    }
    expect(fs.readFileSync(parentMarker, "utf8")).toBe("keep");
    expect(fs.existsSync(directRoot)).toBe(true);
    expect(fs.readdirSync(tmp).some((n) => n.includes("_bak_"))).toBe(false);

    // 3) 混剪写入器：保留设备名（含扩展名）+ 路径穿越均不越界
    const clip = makeMashupClip(tmp);
    const expectedMashup: Array<[string, string]> = [
      ["COM1", "_COM1"],
      ["nul.txt", "_nul.txt"],
      ["..\\..\\escape", "escape"],
      ["..", "未命名混剪"],
    ];
    for (const [raw, expected] of expectedMashup) {
      const res = await writeMashupMultiTimelineJianyingDraft({
        draftsRoot: mashupRoot,
        draftName: raw,
        clips: [clip],
      });
      expect(res.draftName).toBe(expected);
      expect(path.resolve(res.draftPath)).toBe(path.join(path.resolve(mashupRoot), expected));
      expect(path.resolve(res.draftPath).startsWith(path.resolve(mashupRoot) + path.sep)).toBe(
        true,
      );
      expect(res.verify.ok).toBe(true);
      expect(fs.existsSync(res.draftPath)).toBe(true);
    }
    expect(fs.readFileSync(parentMarker, "utf8")).toBe("keep");
    expect(fs.readdirSync(tmp).some((n) => n.includes("_bak_"))).toBe(false);
  });

  it("直写器同秒连续覆盖生成互不冲突的 _bak_*；第 2 次 rename 失败时从 _bak_* 恢复旧草稿且不残留 .writing_*", async () => {
    const tmp = makeTempDir("muxi-v23b-direct-tx-");
    const draftsRoot = path.join(tmp, "drafts");
    const opts = makeSingleRowDraftOptions(tmp, draftsRoot, "v23_tx_unique");

    const first = await writeMultiTimelineJianyingDraft(opts);
    expect(first.verify.ok).toBe(true);
    fs.writeFileSync(path.join(first.draftPath, "gen_marker.txt"), "gen1", "utf8");

    const second = await writeMultiTimelineJianyingDraft(opts);
    expect(second.verify.ok).toBe(true);
    expect(second.backedUpEncryptedPath).toBeTruthy();
    expect(path.basename(second.backedUpEncryptedPath!)).toMatch(
      /^v23_tx_unique_bak_\d{14}_[0-9a-f]{4}$/,
    );
    expect(
      fs.readFileSync(path.join(second.backedUpEncryptedPath!, "gen_marker.txt"), "utf8"),
    ).toBe("gen1");
    fs.writeFileSync(path.join(second.draftPath, "gen_marker.txt"), "gen2", "utf8");

    const third = await writeMultiTimelineJianyingDraft(opts);
    expect(third.verify.ok).toBe(true);
    expect(third.backedUpEncryptedPath).toBeTruthy();
    expect(third.backedUpEncryptedPath).not.toBe(second.backedUpEncryptedPath);
    expect(fs.existsSync(second.backedUpEncryptedPath!)).toBe(true);
    expect(fs.existsSync(third.backedUpEncryptedPath!)).toBe(true);
    expect(
      fs.readFileSync(path.join(third.backedUpEncryptedPath!, "gen_marker.txt"), "utf8"),
    ).toBe("gen2");

    // 模拟第 2 次 rename（staging → 正式 draftPath）抛错
    const markerPath = path.join(third.draftPath, "legacy_marker.txt");
    fs.writeFileSync(markerPath, "old-draft-intact", "utf8");
    const beforeHash = fs.readFileSync(path.join(third.draftPath, "draft_content.json"));
    const realRename = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation(((
      from: Parameters<typeof fs.renameSync>[0],
      to: Parameters<typeof fs.renameSync>[1],
    ) => {
      if (typeof from === "string" && from.includes(".writing_")) {
        throw new Error("simulated second rename failure");
      }
      return realRename(from, to);
    }) as typeof fs.renameSync);
    await expect(writeMultiTimelineJianyingDraft(opts)).rejects.toThrow(
      /simulated second rename failure/,
    );
    spy.mockRestore();

    // 原正式草稿从 _bak_* 完整恢复，且不残留本次失败产生的 .writing_* / 新 _bak_*
    expect(fs.existsSync(third.draftPath)).toBe(true);
    expect(fs.readFileSync(markerPath, "utf8")).toBe("old-draft-intact");
    expect(fs.readFileSync(path.join(third.draftPath, "draft_content.json"))).toEqual(beforeHash);
    const entries = fs.readdirSync(draftsRoot);
    expect(entries.some((n) => n.includes(".writing_"))).toBe(false);
    expect(entries.filter((n) => n.includes("_bak_"))).toHaveLength(2);
  });

  it("混剪写入器真实暂存/自检/回滚：正常 verify.ok=true；篡改 id 自检失败；异常不破坏旧草稿且不残留 .writing_*", async () => {
    const tmp = makeTempDir("muxi-v23b-mashup-");
    const draftsRoot = path.join(tmp, "drafts");
    const clip = makeMashupClip(tmp);

    const res = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v23_mashup_verify",
      clips: [clip],
    });
    expect(res.verify.ok).toBe(true);
    expect(res.verify.timelineCountOk).toBe(true);
    expect(res.verify.idsConsistent).toBe(true);
    expect(res.verify.rootEqualsMain).toBe(true);
    expect(res.verify.allPlaintext).toBe(true);
    expect(res.verify.videoCleanNoGaps).toBe(true);
    expect(res.verify.audioTracksZero).toBe(true);
    expect(res.verify.overlayCoversBodyOnly).toBe(true);
    expect(res.verify.overlayEdgeAlphaZero).toBe(true);
    expect(res.verify.details.length).toBeGreaterThan(0);
    const resEntries = fs.readdirSync(draftsRoot);
    expect(resEntries.some((n) => n.includes(".writing_"))).toBe(false);
    expect(fs.existsSync(res.draftPath)).toBe(true);

    // 篡改 Timelines/<tid>/draft_content.json 的 id 后，allowMashupAuxiliaryAudio 真实自检必须失败
    const project = JSON.parse(
      fs.readFileSync(path.join(res.draftPath, "Timelines", "project.json"), "utf8"),
    ) as { timelines: Array<{ id: string }> };
    const targetPath = path.join(
      res.draftPath,
      "Timelines",
      project.timelines[0].id,
      "draft_content.json",
    );
    const content = JSON.parse(fs.readFileSync(targetPath, "utf8")) as { id?: string };
    content.id = "TAMPERED_MASHUP_ID";
    fs.writeFileSync(targetPath, JSON.stringify(content), "utf8");
    const tampered = await verifyJianyingDraftOnDisk({
      draftPath: res.draftPath,
      expectedTimelineCount: 1,
      expectOverlay: false,
      expectOutro: false,
      allowMashupAuxiliaryAudio: true,
    });
    expect(tampered.idsConsistent).toBe(false);
    expect(tampered.ok).toBe(false);
    expect(tampered.details.some((d) => d.includes("TAMPERED_MASHUP_ID"))).toBe(true);

    // 自检异常（空主轨）不破坏旧混剪草稿、不生成 _bak_、不残留 .writing_*
    const rollbackRoot = path.join(tmp, "rollback-drafts");
    const good = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot: rollbackRoot,
      draftName: "v23_mashup_rollback",
      clips: [clip],
    });
    expect(good.verify.ok).toBe(true);
    const marker = path.join(good.draftPath, "legacy_marker.txt");
    fs.writeFileSync(marker, "old-mashup-intact", "utf8");
    const oldHash = fs.readFileSync(path.join(good.draftPath, "draft_content.json"));

    await expect(
      writeMashupMultiTimelineJianyingDraft({
        draftsRoot: rollbackRoot,
        draftName: "v23_mashup_rollback",
        clips: [{ ...clip, segments: [] }],
      }),
    ).rejects.toThrow(/剪映混剪草稿自检未通过/);
    expect(fs.existsSync(good.draftPath)).toBe(true);
    expect(fs.readFileSync(marker, "utf8")).toBe("old-mashup-intact");
    expect(fs.readFileSync(path.join(good.draftPath, "draft_content.json"))).toEqual(oldHash);
    let entries = fs.readdirSync(rollbackRoot);
    expect(entries.some((n) => n.includes(".writing_"))).toBe(false);
    expect(entries.some((n) => n.includes("_bak_"))).toBe(false);

    // 第 2 次 rename 失败：从 _bak_* 回滚恢复旧混剪草稿并清理 staging
    const realRename = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation(((
      from: Parameters<typeof fs.renameSync>[0],
      to: Parameters<typeof fs.renameSync>[1],
    ) => {
      if (typeof from === "string" && from.includes(".writing_")) {
        throw new Error("simulated mashup rename failure");
      }
      return realRename(from, to);
    }) as typeof fs.renameSync);
    await expect(
      writeMashupMultiTimelineJianyingDraft({
        draftsRoot: rollbackRoot,
        draftName: "v23_mashup_rollback",
        clips: [clip],
      }),
    ).rejects.toThrow(/simulated mashup rename failure/);
    spy.mockRestore();

    expect(fs.existsSync(good.draftPath)).toBe(true);
    expect(fs.readFileSync(marker, "utf8")).toBe("old-mashup-intact");
    expect(fs.readFileSync(path.join(good.draftPath, "draft_content.json"))).toEqual(oldHash);
    entries = fs.readdirSync(rollbackRoot);
    expect(entries.some((n) => n.includes(".writing_"))).toBe(false);
    expect(entries.some((n) => n.includes("_bak_"))).toBe(false);
  });

  it("expectOutroByTimeline=[true] 但时间线仅 1 段（缺失片尾）时 overlayCoversBodyOnly=false 且 ok=false", async () => {
    const tmp = makeTempDir("muxi-v23b-outro-missing-");
    const overlayPath = path.join(tmp, "good_overlay.png");
    createOverlayPng(overlayPath, 0);
    const res = await writeMultiTimelineJianyingDraft(
      makeSingleRowDraftOptions(
        tmp,
        path.join(tmp, "drafts"),
        "v23_outro_missing_single",
        overlayPath,
      ),
    );
    expect(res.verify.ok).toBe(true);

    const verify = await verifyJianyingDraftOnDisk({
      draftPath: res.draftPath,
      expectedTimelineCount: 1,
      expectOverlay: true,
      expectOutro: true,
      expectOutroByTimeline: [true],
    });
    expect(verify.overlayCoversBodyOnly).toBe(false);
    expect(verify.ok).toBe(false);
    expect(verify.details.some((d) => d.includes("缺失片尾"))).toBe(true);
  });
});
