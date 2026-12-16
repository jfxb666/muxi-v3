import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EpisodeItemDto, OutroItemDto, SentenceAnchorDto } from "../src/shared/duanju-ipc";
import { classifyAiModel } from "../src/main/duanju/ai-models";
import {
  buildSentenceAnchors,
  computeSpeechRunsFromPcm,
  snapEndSec,
  snapStartSec,
} from "../src/main/duanju/audio-envelope";
import { planWithLocalRules, validateCutPlan } from "../src/main/duanju/cut-planner";
import {
  createDemoDrama,
  deleteSessionClipRow,
  exportSessionToJianyingDraft,
  exportSessionToMp4,
  generateCutPlanSession,
  getEnvironmentStatus,
  nudgeSessionClipSentence,
  previewSessionClipAudio,
  spawnSessionClipVariant,
} from "../src/main/duanju/cut-series";
import { isPlaintextJsonFile } from "../src/main/duanju/jianying-direct-writer";
import { hardenTemplateOverlay, measureOuterEdgeMaxAlpha } from "../src/main/duanju/overlay-hardener";
import { mergeFrameOcrItems } from "../src/main/duanju/subtitle-extractor";
import { extractEpisodeNumber, inspectDramaInputs } from "../src/main/duanju/timeline-probe";
import {
  buildDirectorEpisodeBatches,
  buildVisionStoryboards,
} from "../src/main/duanju/vision-storyboard";
import { decodeImageRgba, probeMedia, writeRgbaPng } from "../src/main/media/ffmpeg";
import {
  closeAppStore,
  saveAppSettings,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

describe("MUXI v4 Simple Short-Drama Core (cutSeries)", () => {
  let tempRoot = "";

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v4-test-"));
    setStoreDataDirForTests(path.join(tempRoot, "userdata"));
  });

  afterEach(() => {
    closeAppStore();
    setStoreDataDirForTests(null);
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("finds bundled FFmpeg & FFprobe out of the box without user PATH edits", () => {
    const env = getEnvironmentStatus("0.4.0");
    expect(env.ffmpegAvailable).toBe(true);
    expect(env.ffprobeAvailable).toBe(true);
  });

  it("extracts episode numbers accurately across common Chinese short-drama naming conventions", () => {
    expect(extractEpisodeNumber("1.mp4")).toBe(1);
    expect(extractEpisodeNumber("08.mp4")).toBe(8);
    expect(extractEpisodeNumber("第15集.mp4")).toBe(15);
    expect(extractEpisodeNumber("EP23_终章.mp4")).toBe(23);
    expect(extractEpisodeNumber("重回1971_06.mp4")).toBe(6);
  });

  it("separates spoken sentences over a continuous -29dB BGM bed and snaps to abrupt >=0.35s silence", () => {
    const sr = 16000;
    const durSec = 10;
    const pcm = new Int16Array(sr * durSec);

    // Continuous BGM bed (~ -29 dBFS, amplitude ~0.035) + two spoken sentences: [1.0..2.6s] and [3.4..5.2s]
    for (let i = 0; i < pcm.length; i++) {
      const t = i / sr;
      let sample = 0.035 * Math.sin(2 * Math.PI * 190 * t);
      if ((t >= 1.0 && t <= 2.6) || (t >= 3.4 && t <= 5.2)) {
        sample += 0.38 * Math.sin(2 * Math.PI * 430 * t);
      }
      pcm[i] = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
    }

    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "1.mp4",
      filePath: "1.mp4",
      durationSec: durSec,
      absStartSec: 0,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    };

    const idx = computeSpeechRunsFromPcm(pcm, ep);
    expect(idx.runs.length).toBe(2);
    expect(idx.runs[0].absStartSec).toBeCloseTo(1.0, 1);
    expect(idx.runs[0].absEndSec).toBeCloseTo(2.6, 1);
    expect(idx.runs[1].absStartSec).toBeCloseTo(3.4, 1);

    const anchor1: SentenceAnchorDto = {
      id: "anc_1",
      episodeNum: 1,
      absStartSec: idx.runs[0].absStartSec,
      absEndSec: idx.runs[0].absEndSec,
      postSilenceSec: idx.runs[1].absStartSec - idx.runs[0].absEndSec,
      nextVoiceAbsSec: idx.runs[1].absStartSec,
      text: "贺景川今天的新娘是我！",
      hookScore: 80,
      cliffhangerScore: 85,
    };

    const startSnap = snapStartSec(anchor1, undefined, ep);
    expect(startSnap.startAbsSec).toBeLessThanOrEqual(anchor1.absStartSec);
    expect(anchor1.absStartSec - startSnap.startAbsSec).toBeLessThanOrEqual(0.08);

    const endSnap = snapEndSec(anchor1, ep);
    expect(endSnap.ok).toBe(true);
    expect(endSnap.postSpeechGapSec).toBeGreaterThanOrEqual(0.35);
    expect(endSnap.endAbsSec).toBeLessThanOrEqual(idx.runs[1].absStartSec - 0.05);
  });

  it("auto-crops dirty gray borders on black-bg template PNGs and zeroes outer 10px alpha", async () => {
    const srcPng = path.join(tempRoot, "dirty_template.png");
    const w = 540;
    const h = 960;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        let v = 0;
        // Simulate 1971 template's 6px L=38 right-side gray strip
        if (x >= w - 6) v = 38;
        // Bright title box in center-top
        if (x >= 120 && x <= 420 && y >= 80 && y <= 150) v = 240;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }
    writeRgbaPng(srcPng, w, h, rgba);

    const hardened = await hardenTemplateOverlay({
      templatePngPath: srcPng,
      outputDir: path.join(tempRoot, "ov_out"),
      canvasWidth: 1080,
      canvasHeight: 1920,
    });

    expect(hardened.wasOpaqueBlackBg).toBe(true);
    expect(hardened.croppedBorders.right).toBe(6);
    expect(hardened.outer10pxMaxAlpha).toBe(0);

    const diskCheck = await decodeImageRgba(hardened.hardenedPngPath);
    expect(diskCheck.width).toBe(1080);
    expect(diskCheck.height).toBe(1920);
    expect(measureOuterEdgeMaxAlpha(diskCheck.rgba, 1080, 1920, 10)).toBe(0);
    // Center of scaled title box (~x=540, y=220) remains opaque
    const centerAlpha = diskCheck.rgba[(220 * 1080 + 540) * 4 + 3];
    expect(centerAlpha).toBeGreaterThan(200);
  });

  it("solves 15 staggered 3-5 min clips with 100% unique cliffhanger endings and zero API key", () => {
    const episodes: EpisodeItemDto[] = Array.from({ length: 30 }, (_, i) => ({
      episodeNum: i + 1,
      fileName: `${i + 1}.mp4`,
      filePath: `D:\\drama\\${i + 1}.mp4`,
      durationSec: 65,
      absStartSec: i * 65,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    }));
    const outros: OutroItemDto[] = Array.from({ length: 6 }, (_, i) => ({
      id: `t${i + 1}`,
      fileName: `竖屏片尾 (${i + 1}).mp4`,
      filePath: `D:\\outro\\${i + 1}.mp4`,
      durationSec: 2.5 + (i % 3) * 0.4,
      width: 1080,
      height: 1920,
    }));

    const anchors: SentenceAnchorDto[] = [];
    let idSeq = 1;
    for (const ep of episodes) {
      for (let local = 2; local <= 56; local += 9) {
        const absStart = ep.absStartSec + local;
        const absEnd = absStart + 3.2;
        anchors.push({
          id: `anc_${idSeq}`,
          episodeNum: ep.episodeNum,
          absStartSec: absStart,
          absEndSec: absEnd,
          postSilenceSec: 0.52,
          nextVoiceAbsSec: absEnd + 0.52,
          text: `第${ep.episodeNum}集台词_${idSeq}：今天这婚我不结了，真相到底是什么？`,
          hookScore: 55 + ((idSeq * 17) % 40),
          cliffhangerScore: 60 + ((idSeq * 23) % 40),
        });
        idSeq++;
      }
    }

    const totalSec = 30 * 65;
    const config = { clipCount: 15, minDurationSec: 180, maxDurationSec: 300 };
    const rows = planWithLocalRules({
      episodes,
      outros,
      anchors,
      totalDurationSec: totalSec,
      config,
    });

    expect(rows.length).toBe(15);
    const val = validateCutPlan(rows, config, totalSec);
    expect(val.passed).toBe(true);
    expect(val.violations).toEqual([]);
    expect(val.uniqueEndings).toBe(15);
    expect(val.minTotalSec).toBeGreaterThanOrEqual(180);
    expect(val.maxTotalSec).toBeLessThanOrEqual(300);
    // Ensure staggered durations (not bunched at one length)
    expect(val.maxTotalSec - val.minTotalSec).toBeGreaterThan(35);
  });

  it("merges 2fps consecutive OCR subtitle frames cleanly", () => {
    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "1.mp4",
      filePath: "1.mp4",
      durationSec: 30,
      absStartSec: 0,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    };
    const merged = mergeFrameOcrItems(
      [
        { ep: 1, sec: 1.25, text: "温见月我今天缺个新娘" },
        { ep: 1, sec: 1.75, text: "温见月，我今天缺个新娘" },
        { ep: 1, sec: 2.25, text: "温见月，我今天缺个新娘" },
        { ep: 1, sec: 3.25, text: "你要不要嫁给我？" },
      ],
      [ep],
      2,
    );
    expect(merged.length).toBe(2);
    expect(merged[0].text).toBe("温见月，我今天缺个新娘");
    expect(merged[0].localStartSec).toBe(1.0);
    expect(merged[0].localEndSec).toBe(2.5);
    expect(merged[1].text).toBe("你要不要嫁给我？");
  });

  it("runs full end-to-end demo drama -> plan -> nudge -> encrypted _bak_ JianYing 11.x draft build -> MP4 export", async () => {
    const demoDir = path.join(tempRoot, "demo");
    const demo = await createDemoDrama(demoDir);

    // Also verify nested outro directory auto-discovery (e.g. parent folder containing subfolder with MP4s)
    const nestedParent = path.join(tempRoot, "nested_outro_parent");
    const nestedLeaf = path.join(nestedParent, "片尾");
    fs.mkdirSync(nestedLeaf, { recursive: true });
    for (const f of fs.readdirSync(demo.outrosDir)) {
      fs.copyFileSync(path.join(demo.outrosDir, f), path.join(nestedLeaf, f));
    }
    const inspected = await inspectDramaInputs({
      episodesDir: demo.episodesDir,
      outrosDir: nestedParent,
    });
    expect(inspected.episodes.length).toBe(4);
    expect(inspected.outros.length).toBe(2);
    expect(inspected.outrosDir).toBe(nestedLeaf);

    // Generate plan (skipOcr=true here so suite runs fast; WinRT OCR verified separately)
    const session = await generateCutPlanSession({
      episodesDir: demo.episodesDir,
      templatePngPath: demo.templatePngPath,
      outrosDir: nestedParent,
      clipCount: 4,
      minDurationSec: 30,
      maxDurationSec: 80,
      skipOcr: true,
    });

    expect(session.rows.length).toBe(4);
    expect(session.overlay?.outer10pxMaxAlpha).toBe(0);
    expect(session.overlay?.croppedBorders.right).toBe(6);

    // Nudge clip #1 ending sentence forward
    const nudged = nudgeSessionClipSentence({
      sessionId: session.sessionId,
      clipNo: 1,
      target: "end",
      direction: 1,
    });
    expect(nudged.rows.length).toBe(4);

    // Simulate an existing JianYing 11.x AES-encrypted draft with the same name
    const draftsRoot = path.join(tempRoot, "JianyingPro Drafts");
    const draftName = "1214-演示换新娘-4条";
    const encryptedOldDir = path.join(draftsRoot, draftName);
    fs.mkdirSync(encryptedOldDir, { recursive: true });
    const fakeCipherBytes = Buffer.from([0x8f, 0xa2, 0x19, 0x4c, 0x00, 0xff, 0x33]);
    fs.writeFileSync(path.join(encryptedOldDir, "draft_content.json"), fakeCipherBytes);
    expect(isPlaintextJsonFile(path.join(encryptedOldDir, "draft_content.json"))).toBe(false);

    // Export multi-timeline plaintext draft
    const draftRes = await exportSessionToJianyingDraft({
      sessionId: session.sessionId,
      draftName,
      draftsRoot,
    });

    expect(draftRes.backedUpEncryptedPath).not.toBeNull();
    expect(fs.existsSync(draftRes.backedUpEncryptedPath!)).toBe(true);
    expect(
      fs.readFileSync(path.join(draftRes.backedUpEncryptedPath!, "draft_content.json")).equals(fakeCipherBytes),
    ).toBe(true);

    expect(draftRes.timelineCount).toBe(4);
    expect(draftRes.verify.ok).toBe(true);
    expect(draftRes.verify.allPlaintext).toBe(true);
    expect(draftRes.verify.rootEqualsMain).toBe(true);
    expect(draftRes.verify.videoCleanNoGaps).toBe(true);
    expect(draftRes.verify.audioTracksZero).toBe(true);
    expect(draftRes.verify.scaleRuleOnePointZero).toBe(true);
    expect(draftRes.verify.overlayCoversBodyOnly).toBe(true);
    expect(draftRes.verify.overlayEdgeAlphaZero).toBe(true);

    // Export single clip #1 directly to MP4 and verify with ffprobe
    const mp4OutDir = path.join(tempRoot, "mp4_exports");
    const mp4Res = await exportSessionToMp4({
      sessionId: session.sessionId,
      outputDir: mp4OutDir,
      clipNumbers: [1],
    });
    expect(mp4Res.exportedFiles.length).toBe(1);
    const renderedFile = mp4Res.exportedFiles[0].filePath;
    expect(fs.existsSync(renderedFile)).toBe(true);

    const mp4Probe = await probeMedia(renderedFile);
    expect(mp4Probe.width).toBe(1080);
    expect(mp4Probe.height).toBe(1920);
    expect(mp4Probe.hasAudio).toBe(true);
    expect(Math.abs(mp4Probe.durationSec - nudged.rows[0].totalDurationSec)).toBeLessThan(1.2);
  });

  it("strictly respects enableTemplate=false & enableOutro=false even when defaultOutrosDir is saved", async () => {
    const demoDir = path.join(tempRoot, "demo-switches");
    const demo = await createDemoDrama(demoDir);

    // Save a default outros directory in app settings to simulate a user who had one detected before
    saveAppSettings({ defaultOutrosDir: demo.outrosDir });

    const session = await generateCutPlanSession({
      episodesDir: demo.episodesDir,
      templatePngPath: demo.templatePngPath,
      outrosDir: demo.outrosDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 3,
      minDurationSec: 25,
      maxDurationSec: 65,
      skipOcr: true,
    });

    expect(session.overlay).toBeNull();
    expect(session.templatePngPath).toBeNull();
    expect(session.outrosDir).toBeNull();
    expect(session.inspection.outros.length).toBe(0);
    expect(session.rows.length).toBe(3);
    for (const row of session.rows) {
      expect(row.outroId).toBeNull();
      expect(row.outroDurationSec).toBe(0);
      expect(row.openScore).toBeGreaterThanOrEqual(1);
      expect(row.openScore).toBeLessThanOrEqual(10);
      expect(row.endScore).toBeGreaterThanOrEqual(1);
      expect(row.endScore).toBeLessThanOrEqual(10);
      expect((row.openReason || "").length).toBeGreaterThan(2);
      expect((row.endReason || "").length).toBeGreaterThan(2);
    }
  });

  it("classifies AI models into video_native / vision_frames / text_reasoning / text_chat accurately", () => {
    expect(classifyAiModel("gemini-2.5-flash").capability).toBe("video_native");
    expect(classifyAiModel("qwen2.5-vl-72b-instruct").capability).toBe("video_native");
    expect(classifyAiModel("doubao-1-5-vision-pro-32k").capability).toBe("video_native");
    expect(classifyAiModel("gpt-4o").capability).toBe("vision_frames");
    expect(classifyAiModel("claude-3-7-sonnet").capability).toBe("vision_frames");
    expect(classifyAiModel("deepseek-reasoner").capability).toBe("text_reasoning");
    expect(classifyAiModel("deepseek-chat").capability).toBe("text_chat");
  });

  it("extracts real 4x3 vision storyboard contact sheets via bundled FFmpeg without drawtext/OCR", async () => {
    const demoDir = path.join(tempRoot, "demo-vision");
    const demo = await createDemoDrama(demoDir);
    const inspected = await inspectDramaInputs({ episodesDir: demo.episodesDir });
    const bundle = await buildVisionStoryboards({
      episodes: inspected.episodes,
      totalDurationSec: inspected.totalDurationSec,
      maxSheets: 2,
    });

    expect(bundle.sheets.length).toBeGreaterThanOrEqual(1);
    expect(bundle.sheets[0].dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(bundle.sheets[0].dataUrl.length).toBeGreaterThan(1000);
    expect(bundle.frameTableText).toContain("图1(第1行第1格)=EP1");
  });

  it("scores overseas English suspense subtitles strongly and concentrates front_70_30 openings in early episodes", () => {
    const episodes: EpisodeItemDto[] = Array.from({ length: 30 }, (_, i) => ({
      episodeNum: i + 1,
      fileName: `12月15日 (2)-${i + 1}.mp4`,
      filePath: `D:\\drama\\12月15日 (2)-${i + 1}.mp4`,
      durationSec: 65,
      absStartSec: i * 65,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    }));

    expect(extractEpisodeNumber("12月15日 (2)-19.mp4")).toBe(19);

    const enAnchors = buildSentenceAnchors({
      episodes: [episodes[0]],
      audioIndex: [
        {
          episodeNum: 1,
          noiseFloorDb: -42,
          runs: [
            { episodeNum: 1, absStartSec: 1.0, absEndSec: 3.4, peakDb: -16 },
            { episodeNum: 1, absStartSec: 4.1, absEndSec: 6.5, peakDb: -18 },
            { episodeNum: 1, absStartSec: 7.4, absEndSec: 9.8, peakDb: -28 },
          ],
        },
      ],
      subtitles: [
        {
          episodeNum: 1,
          localStartSec: 1.0,
          localEndSec: 3.4,
          absStartSec: 1.0,
          absEndSec: 3.4,
          text: "She broke in! He killed him!",
        },
        {
          episodeNum: 1,
          localStartSec: 4.1,
          localEndSec: 6.5,
          absStartSec: 4.1,
          absEndSec: 6.5,
          text: "Wait, where did Reed take the body?",
        },
        {
          episodeNum: 1,
          localStartSec: 7.4,
          localEndSec: 9.8,
          absStartSec: 7.4,
          absEndSec: 9.8,
          text: "okay fine",
        },
      ],
    });

    expect(enAnchors[0].text).toBe("She broke in! He killed him!");
    expect(enAnchors[0].hookScore).toBeGreaterThan(enAnchors[2].hookScore + 15);
    expect(enAnchors[1].cliffhangerScore).toBeGreaterThan(enAnchors[2].cliffhangerScore + 15);

    const syntheticAnchors: SentenceAnchorDto[] = [];
    let seq = 1;
    for (const ep of episodes) {
      for (let local = 2; local <= 56; local += 9) {
        const absStart = ep.absStartSec + local;
        const absEnd = absStart + 3.2;
        syntheticAnchors.push({
          id: `anc_${seq}`,
          episodeNum: ep.episodeNum,
          absStartSec: absStart,
          absEndSec: absEnd,
          postSilenceSec: 0.52,
          nextVoiceAbsSec: absEnd + 0.52,
          text: `EP${ep.episodeNum}_line_${seq}: Where is the evidence?`,
          hookScore: 60 + ((seq * 13) % 30),
          cliffhangerScore: 65 + ((seq * 19) % 30),
        });
        seq++;
      }
    }

    const totalSec = 30 * 65;
    const balancedRows = planWithLocalRules({
      episodes,
      outros: [],
      anchors: syntheticAnchors,
      totalDurationSec: totalSec,
      config: { clipCount: 15, minDurationSec: 180, maxDurationSec: 300, pacingStrategy: "balanced" },
    });
    const frontRows = planWithLocalRules({
      episodes,
      outros: [],
      anchors: syntheticAnchors,
      totalDurationSec: totalSec,
      config: {
        clipCount: 15,
        minDurationSec: 180,
        maxDurationSec: 300,
        pacingStrategy: "front_70_30",
      },
    });

    const avgStartBalanced =
      balancedRows.reduce((acc, r) => acc + r.startAbsSec, 0) / balancedRows.length;
    const avgStartFront = frontRows.reduce((acc, r) => acc + r.startAbsSec, 0) / frontRows.length;
    expect(avgStartFront).toBeLessThan(avgStartBalanced - 100);
  });

  it("auto-populates thumbnails, previews open/end WAV audio, spawns same-opening variant, deletes row, and builds director batches", async () => {
    const demoDir = path.join(tempRoot, "demo-v04");
    const demo = await createDemoDrama(demoDir);

    const session = await generateCutPlanSession({
      episodesDir: demo.episodesDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 3,
      minDurationSec: 25,
      maxDurationSec: 65,
      pacingStrategy: "front_60_40",
      skipOcr: true,
    });

    expect(session.pacingStrategyUsed).toBe("front_60_40");
    expect(session.rows.length).toBe(3);
    expect(session.rows[0].openThumbDataUrl?.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(session.rows[0].endThumbDataUrl?.startsWith("data:image/jpeg;base64,")).toBe(true);

    // Audio preview for opening 4s & ending 5s abrupt cut
    const openAudio = await previewSessionClipAudio({
      sessionId: session.sessionId,
      clipNo: 1,
      part: "open",
    });
    const endAudio = await previewSessionClipAudio({
      sessionId: session.sessionId,
      clipNo: 1,
      part: "end",
    });
    expect(openAudio.audioDataUrl.startsWith("data:audio/wav;base64,")).toBe(true);
    expect(openAudio.durationSec).toBeGreaterThan(1);
    expect(endAudio.audioDataUrl.startsWith("data:audio/wav;base64,")).toBe(true);
    expect(endAudio.durationSec).toBeGreaterThan(1);

    // Spawn same-opening different-ending variant
    const withVariant = await spawnSessionClipVariant({
      sessionId: session.sessionId,
      clipNo: 1,
    });
    expect(withVariant.rows.length).toBe(4);
    expect(withVariant.validation.uniqueEndings).toBe(4);
    expect(withVariant.validation.maxOpeningReuse).toBeLessThanOrEqual(2);

    // Trying to spawn a 3rd clip with the same opening must be rejected by the <=2 rule
    await expect(
      spawnSessionClipVariant({ sessionId: session.sessionId, clipNo: 1 }),
    ).rejects.toThrow(/上限|最多 2 条/);

    // Delete clip #4 cleanly and verify renumbering
    const afterDelete = deleteSessionClipRow({
      sessionId: session.sessionId,
      clipNo: 4,
    });
    expect(afterDelete.rows.length).toBe(3);
    expect(afterDelete.rows.map((r) => r.no)).toEqual([1, 2, 3]);

    // Director HD batch storyboards
    const batches = await buildDirectorEpisodeBatches({
      episodes: session.inspection.episodes,
      episodesPerBatch: 2,
      framesPerEpisode: 4,
    });
    expect(batches.length).toBe(2);
    expect(batches[0].episodeRangeLabel).toBe("EP1–EP2");
    expect(batches[0].sheets[0].dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  });
});
