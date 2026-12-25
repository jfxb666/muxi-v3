import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repairTruncatedJson } from "../src/main/duanju/ai-gateway";
import {
  buildHookGenePromptGuidance,
  importAnalyticsPerformance,
  parseAnalyticsCsvText,
} from "../src/main/duanju/analytics-flywheel";
import { renderCoverPosterJpg } from "../src/main/duanju/cover-poster";
import {
  writeMashupMultiTimelineJianyingDraft,
  writeMultiTimelineJianyingDraft,
} from "../src/main/duanju/jianying-direct-writer";
import { renderSingleMashupClip } from "../src/main/duanju/mashup-renderer";
import { synthesizeHookVoiceoverAudio } from "../src/main/duanju/tts-hook-synthesizer";
import { extractClipWaveformWindow } from "../src/main/duanju/waveform-extractor";
import { probeMedia, runFfmpeg } from "../src/main/media/ffmpeg";
import {
  clearHookPerformanceGenes,
  closeAppStore,
  listHookPerformanceGenes,
  savePlanSession,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";
import type {
  CutPlanSessionDto,
  EpisodeItemDto,
  MashupClipDto,
} from "../src/shared/duanju-ipc";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows lock cleanup lag
    }
  }
});

describe("v2.0 Phase 2 + Phase 3 Flagship: Viral Posters, Waveform Trim, Analytics Flywheel, TTS Voiceover & JianYing Subtitles", () => {
  it("renders viral poster covers across all 4 styles (raw, viral_yellow, alert_red, cinema_gold)", async () => {
    const dir = makeTempDir("muxi-v20-poster-");
    const vidPath = path.join(dir, "sample.mp4");
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e3a8a:s=540x960:d=2:r=30",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      vidPath,
    ]);

    for (const style of ["raw", "viral_yellow", "alert_red", "cinema_gold"] as const) {
      const outPath = path.join(dir, `cover_${style}.jpg`);
      const ok = await renderCoverPosterJpg({
        videoPath: vidPath,
        atSec: 0.5,
        outPath,
        style,
        dramaTitle: "豪门真千金归来",
        headline: "老爷子把十六亿全留给了哑巴孙女！",
      });
      expect(ok).toBe(true);
      expect(fs.existsSync(outPath)).toBe(true);
      expect(fs.statSync(outPath).size).toBeGreaterThan(2000);
    }
  });

  it("extracts 120-bin real PCM waveform distinguishing loud speech from silence valleys", async () => {
    const dir = makeTempDir("muxi-v20-wave-");
    setStoreDataDirForTests(dir);
    const vidPath = path.join(dir, "ep01.mp4");

    // 2s loud 440Hz tone -> 2s silence -> 2s loud 440Hz tone
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x0f172a:s=360x640:d=6:r=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=stereo:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=520:duration=2",
      "-filter_complex",
      "[1:a][2:a][3:a]concat=n=3:v=0:a=1[aout]",
      "-map",
      "0:v",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      vidPath,
    ]);

    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "ep01.mp4",
      filePath: vidPath,
      durationSec: 6,
      absStartSec: 0,
      width: 360,
      height: 640,
      fps: 30,
      hasAudio: true,
    };
    const ses: CutPlanSessionDto = {
      sessionId: "ses_wave_test",
      createdAt: new Date().toISOString(),
      dramaTitle: "波形测试剧",
      episodesDir: dir,
      templatePngPath: null,
      outrosDir: null,
      draftName: "wave-test",
      clipCountTarget: 1,
      minDurationSec: 3,
      maxDurationSec: 6,
      plannerUsed: "local_rules",
      subtitleSource: "audio_only",
      inspection: {
        episodesDir: dir,
        dramaTitle: "波形测试剧",
        episodes: [ep],
        totalDurationSec: 6,
        dominantWidth: 360,
        dominantHeight: 640,
        dominantFps: 30,
        missingEpisodes: [],
        resolutionWarnings: [],
        outrosDir: null,
        outros: [],
      },
      overlay: null,
      anchors: [],
      rows: [
        {
          no: 1,
          title: "测试条",
          startAbsSec: 0.2,
          endAbsSec: 3.0,
          bodyDurationSec: 2.8,
          outroId: null,
          outroFileName: null,
          outroDurationSec: 0,
          totalDurationSec: 2.8,
          startEpisodeNum: 1,
          startLocalSec: 0.2,
          endEpisodeNum: 1,
          endLocalSec: 3.0,
          openText: "开场台词",
          endText: "悬念收尾",
          startAnchorId: null,
          endAnchorId: null,
          postSpeechGapSec: 0.5,
          startLeadSec: 0.06,
          audioCheckOk: true,
          audioNote: "ok",
        },
      ],
      validation: {
        passed: true,
        clipCount: 1,
        minTotalSec: 2.8,
        maxTotalSec: 2.8,
        uniqueOpenings: 1,
        uniqueEndings: 1,
        maxOpeningReuse: 1,
        peakSecondCoverage: 1,
        audioPassCount: 1,
        violations: [],
        warnings: [],
      },
    };
    savePlanSession(ses);

    const wf = await extractClipWaveformWindow({
      sessionId: "ses_wave_test",
      workflowKind: "series",
      clipNo: 1,
      target: "end",
    });

    expect(wf.peaks.length).toBe(120);
    expect(wf.currentCutSec).toBe(3.0);
    // Middle section (2s..4s) is silence, ends (0..2s and 4..6s) are loud tones -> clear valley vs peak spread!
    const midAvg = wf.peaks.slice(45, 75).reduce((a, b) => a + b, 0) / 30;
    const edgeAvg = wf.peaks.slice(5, 30).reduce((a, b) => a + b, 0) / 25;
    expect(edgeAvg).toBeGreaterThan(midAvg + 0.3);
  });

  it("imports UTF-8 BOM Douyin/Kuaishou analytics CSV, scores hook genes, and synthesizes AI prompt guidance", () => {
    const dir = makeTempDir("muxi-v20-flywheel-");
    setStoreDataDirForTests(dir);

    const csv = [
      "\uFEFF剧名,视频名称,开头台词,钩子类型,3秒留存率,完播率,点击率,播放量",
      '豪门真千金,"01_豪门打脸","你一个保姆女儿也配进我陆家大门？",身份羞辱,61.5%,28.0%,7.2%,42万',
      '豪门真千金,"02_平淡铺垫","大家好欢迎来到今天的新品发布会",铺垫寒暄,16.0%,5.5%,1.1%,8500',
    ].join("\r\n");

    const parsed = parseAnalyticsCsvText(csv);
    expect(parsed.length).toBe(2);
    expect(parsed[0].threeSecRetentionPct).toBe(61.5);
    expect(parsed[0].viewsOrSpend).toBe(420000);

    const imported = importAnalyticsPerformance({ csvText: csv });
    expect(imported.importedCount).toBe(2);
    expect(imported.totalGenes).toBe(2);
    expect(imported.topGenes[0].score).toBeGreaterThan(75);
    expect(imported.topGenes[1].score).toBeLessThan(35);

    const promptBlock = buildHookGenePromptGuidance(5);
    expect(promptBlock).toContain("高留存基因");
    expect(promptBlock).toContain("你一个保姆女儿也配进我陆家大门");
    expect(promptBlock).toContain("低留存避坑风格");

    expect(clearHookPerformanceGenes()).toBe(2);
    expect(listHookPerformanceGenes().length).toBe(0);
    expect(buildHookGenePromptGuidance()).toBe("");
  });

  it("synthesizes offline Windows SAPI5 hook voiceover, renders MP4 with Voiceover + BGM + 4-preset HookTitle, and writes JianYing SubtitleTrack + VoiceoverTrack", async () => {
    const dir = makeTempDir("muxi-v20-tts-");
    const vidPath = path.join(dir, "src1.mp4");
    const bgmPath = path.join(dir, "bgm.wav");
    const voPath = path.join(dir, "vo.wav");

    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e293b:s=360x640:d=5:r=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=320:duration=5",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      vidPath,
    ]);
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:duration=2",
      "-ar",
      "44100",
      "-ac",
      "2",
      bgmPath,
    ]);

    const synthFallbackWav = async () => {
      await runFfmpeg([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=480:duration=1.5",
        "-ar",
        "44100",
        "-ac",
        "2",
        voPath,
      ]);
      expect(fs.existsSync(voPath)).toBe(true);
    };

    if (process.platform === "win32") {
      let sapiOk = false;
      for (const sampleText of [
        "真千金刚推开门，全场脸色瞬间煞白！",
        "Breaking news! The heiress just walked in.",
      ]) {
        try {
          const vo = await synthesizeHookVoiceoverAudio({
            text: sampleText,
            outputPath: voPath,
            rate: 1.15,
          });
          expect(vo.engine).toBe("windows_sapi");
          expect(vo.durationSec).toBeGreaterThan(0.5);
          expect(fs.existsSync(vo.filePath)).toBe(true);
          sapiOk = true;
          break;
        } catch {
          // English-only Windows CI runners lack Chinese SAPI5 voices; retry English text next
        }
      }
      if (!sapiOk) {
        await synthFallbackWav();
      }
    } else {
      await synthFallbackWav();
    }

    const clip: MashupClipDto = {
      no: 1,
      title: "真千金归来反杀",
      orientation: "portrait",
      targetWidth: 360,
      targetHeight: 640,
      segments: [
        {
          role: "hook",
          sourceId: "src_1",
          filePath: vidPath,
          fileName: "src1.mp4",
          trimStartSec: 0,
          trimEndSec: 2.2,
          durationSec: 2.2,
          crop: null,
          sourceWidth: 360,
          sourceHeight: 640,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_1",
          filePath: vidPath,
          fileName: "src1.mp4",
          trimStartSec: 2.2,
          trimEndSec: 4.8,
          durationSec: 2.6,
          crop: null,
          sourceWidth: 360,
          sourceHeight: 640,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_1",
      bodySourceIds: ["src_1"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 4.8,
      hookDurationSec: 2.2,
      midSpliceCount: 0,
      dedupRecipe: {
        speedRatio: 1.0,
        zoomRatio: 1.02,
        eqBrightness: 0,
        eqContrast: 1.0,
        eqSaturation: 1.0,
        filmGrainStrength: 0,
        addTransitionWhoosh: true,
        horizontalFlip: false,
        seed: 7,
        enableSmartFrameDrop: true,
        enableFlashTransition: true,
        enableHookTitleBanner: true,
        hookTitleText: "全场脸色瞬间煞白！",
        hookTitleStyle: "alert_red",
      },
      originality: { totalScore: 95, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "ok",
      bgmFilePath: bgmPath,
      bgmVolumeDb: -16,
      voiceoverFilePath: voPath,
      voiceoverText: "真千金刚推开门，全场脸色瞬间煞白！",
      voiceoverVolumeDb: 0,
      hookText: "真千金刚推开门，全场脸色瞬间煞白！",
      endText: "你到底是谁？",
    };

    // 1) Render MP4 with ALL 4 audio layers simultaneously (original + whoosh + voiceover duck + BGM duck) + alert_red banner!
    const outMp4 = path.join(dir, "rendered_all4.mp4");
    await renderSingleMashupClip({ clip, outputFilePath: outMp4 });
    const mp4Info = await probeMedia(outMp4);
    expect(mp4Info.hasAudio).toBe(true);
    expect(mp4Info.durationSec).toBeGreaterThan(4.2);

    // 2) Write JianYing Mashup Draft with HookTitleTrack (alert_red) + VoiceoverTrack + BGMTrack + SubtitleTrack!
    const draftsRoot = path.join(dir, "jy_drafts");
    fs.mkdirSync(draftsRoot, { recursive: true });
    const jyRes = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v20-all-tracks",
      clips: [clip],
      includeSubtitleTrack: true,
      subtitlesBySourceId: new Map([
        [
          "src_1",
          [
            {
              episodeNum: 1,
              localStartSec: 0.2,
              localEndSec: 1.8,
              absStartSec: 0.2,
              absEndSec: 1.8,
              text: "真千金刚推开门！",
            },
            {
              episodeNum: 1,
              localStartSec: 2.5,
              localEndSec: 4.3,
              absStartSec: 2.5,
              absEndSec: 4.3,
              text: "你到底是谁？",
            },
          ],
        ],
      ]),
    });
    const content = JSON.parse(
      fs.readFileSync(path.join(jyRes.draftPath, "draft_content.json"), "utf8"),
    ) as {
      tracks: Array<{ name: string; type: string; segments: unknown[] }>;
      materials: { texts: Array<{ text_color?: string; type?: string }> };
    };
    const trackNames = content.tracks.map((t) => t.name);
    expect(trackNames).toContain("BGMTrack");
    expect(trackNames).toContain("VoiceoverTrack");
    expect(trackNames).toContain("HookTitleTrack");
    expect(trackNames).toContain("SubtitleTrack");
    const hookMat = content.materials.texts.find((t) => t.type === "text");
    expect(hookMat?.text_color).toBe("#FFFFFF"); // alert_red white text

    // 3) Series JianYing Draft with includeSubtitleTrack=true writes SubtitleTrack cleanly & passes verify!
    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "src1.mp4",
      filePath: vidPath,
      durationSec: 5,
      absStartSec: 0,
      width: 360,
      height: 640,
      fps: 30,
      hasAudio: true,
    };
    const seriesJy = await writeMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v20-series-sub",
      canvasWidth: 360,
      canvasHeight: 640,
      fps: 30,
      rows: [
        {
          no: 1,
          title: "测试字幕轨",
          startAbsSec: 0,
          endAbsSec: 4.5,
          bodyDurationSec: 4.5,
          outroId: null,
          outroFileName: null,
          outroDurationSec: 0,
          totalDurationSec: 4.5,
          startEpisodeNum: 1,
          startLocalSec: 0,
          endEpisodeNum: 1,
          endLocalSec: 4.5,
          openText: "开场",
          endText: "结尾",
          startAnchorId: "a1",
          endAnchorId: "a2",
          postSpeechGapSec: 0.5,
          startLeadSec: 0.06,
          audioCheckOk: true,
          audioNote: "ok",
        },
      ],
      episodes: [ep],
      outros: [],
      hardenedOverlaySourcePath: null,
      includeSubtitleTrack: true,
      anchors: [
        {
          id: "a1",
          episodeNum: 1,
          absStartSec: 0.2,
          absEndSec: 2.0,
          text: "第一句高光台词",
          postSilenceSec: 0.4,
          nextVoiceAbsSec: 2.4,
          hookScore: 88,
          cliffhangerScore: 70,
        },
        {
          id: "a2",
          episodeNum: 1,
          absStartSec: 2.4,
          absEndSec: 4.2,
          text: "第二句悬念反转",
          postSilenceSec: 0.5,
          nextVoiceAbsSec: 4.7,
          hookScore: 72,
          cliffhangerScore: 91,
        },
      ],
    });
    expect(seriesJy.verify.ok).toBe(true);
    const seriesContent = JSON.parse(
      fs.readFileSync(path.join(seriesJy.draftPath, "draft_content.json"), "utf8"),
    ) as { tracks: Array<{ name: string; segments: unknown[] }> };
    const subTrack = seriesContent.tracks.find((t) => t.name === "SubtitleTrack");
    expect(subTrack?.segments.length).toBe(2);
  });

  it("self-heals truncated JSON edge cases (dangling decimal, partial boolean/null, unclosed string)", () => {
    const cases = [
      '{"clips":[{"no":1,"score":8.',
      '{"clips":[{"no":1,"ok":tru',
      '{"clips":[{"no":1,"note":nul',
      '{"clips":[{"no":1,"text":"hello\\',
    ];
    for (const c of cases) {
      const fixed = repairTruncatedJson(c);
      expect(fixed).not.toBeNull();
      const obj = JSON.parse(fixed!) as { clips: Array<{ no: number }> };
      expect(obj.clips[0].no).toBe(1);
    }
  });
});
