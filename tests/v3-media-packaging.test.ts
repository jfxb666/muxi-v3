import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { exportDirectMp4Clips } from "../src/main/duanju/mp4-exporter";
import { exportSessionToMp4 } from "../src/main/duanju/cut-series";
import { jumpClipBoundaryToAnchor } from "../src/main/duanju/series-row-mutations";
import { validateCutPlan } from "../src/main/duanju/cut-planner";
import { resolveFfprobePath } from "../src/main/media/bundled-paths";
import { decodeMono16kPcm, probeMedia, runFfmpeg, runFfmpegBuffer, writeRgbaPng } from "../src/main/media/ffmpeg";
import { closeAppStore, saveAppSettings, savePlanSession, setStoreDataDirForTests } from "../src/main/storage/app-store";
import {
  DEFAULT_SERIES_PACKAGING_CONFIG, type CutRowDto, type SentenceAnchorDto, type SeriesPackagingConfigDto,
} from "../src/shared/duanju-ipc";

let dir: string;
const width = 240;
const height = 426;
const fps = 25;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-media-v3-"));
  setStoreDataDirForTests(path.join(dir, "store"));
  saveAppSettings({ enableHardwareAccel: false });
});

afterEach(() => {
  closeAppStore();
  setStoreDataDirForTests(null);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function tone(file: string, frequency: number) {
  await runFfmpeg(["-v", "error", "-y", "-f", "lavfi", "-i",
    `sine=frequency=${frequency}:duration=0.5:sample_rate=48000`, file]);
}

// Isolate the synthetic BGM tone from the separate 400 Hz "voice" signal.
function musicDb(pcm: Int16Array, start: number, hz = 1800) {
  let real = 0;
  let imag = 0;
  const offset = Math.round(start * 16000);
  for (let i = 0; i < 3200; i++) {
    const angle = 2 * Math.PI * hz * i / 16000;
    real += pcm[offset + i] * Math.cos(angle);
    imag += pcm[offset + i] * Math.sin(angle);
  }
  return 20 * Math.log10(Math.hypot(real, imag) / 1600 + 1e-6);
}

async function fixture() {
  const episodes = [1, 2].map((episodeNum) => ({
    episodeNum, fileName: episodeNum + ".mp4", filePath: path.join(dir, episodeNum + ".mp4"),
    width, height, fps, hasAudio: episodeNum === 1, absStartSec: (episodeNum - 1) * 3, durationSec: episodeNum === 1 ? 3 : 4,
  }));
  const outro = { id: "outro", fileName: "outro.mp4", filePath: path.join(dir, "outro.mp4"), width, height, durationSec: 5 };
  const bgm = path.join(dir, "短配乐.wav");
  for (const file of [...episodes, outro]) {
    const color = file === outro ? "blue" : "0x505050";
    const args = ["-v", "error", "-f", "lavfi", "-i", `color=${color}:s=${width}x${height}:r=${fps}:d=${file.durationSec}`];
    if (file === episodes[0]) {
      args.push("-f", "lavfi", "-i", "sine=frequency=400:duration=3:sample_rate=48000",
        "-af", "volume=4,volume=0:enable='not(between(t,1,2.5))'", "-c:a", "aac");
    }
    // A repeating five-level ramp makes adjacent source frames distinguishable after H.264 encoding.
    if (file !== outro) args.push("-vf", "eq=brightness='(mod(n,5)-2)*0.065':eval=frame");
    await runFfmpeg([...args, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", file.filePath]);
  }
  await tone(bgm, 1800);
  const overlay = path.join(dir, "overlay.png");
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 175; y < 215; y++) {
    for (let x = 100; x < 140; x++) pixels.set([255, 255, 255, 255], (y * width + x) * 4);
  }
  writeRgbaPng(overlay, width, height, pixels);
  const row: CutRowDto = {
    no: 4, title: "100% 反转", startAbsSec: 0, endAbsSec: 6.138, bodyDurationSec: 6.138,
    startEpisodeNum: 1, endEpisodeNum: 2, startLocalSec: 0, endLocalSec: 3.138,
    startAnchorId: null, endAnchorId: null, openText: "开场", endText: "结尾", startLeadSec: 0,
    audioCheckOk: true, audioNote: "", postSpeechGapSec: 0.38,
    outroId: outro.id, outroFileName: outro.fileName, outroDurationSec: 5, totalDurationSec: 11.138,
  };
  const packaging: SeriesPackagingConfigDto = {
    ...DEFAULT_SERIES_PACKAGING_CONFIG, dedupIntensity: "medium", enableHookTitleBanner: true,
    subtitleBurnInStyle: "viral_yellow", safeZonePlatform: "douyin", bgmFilePath: bgm,
  };
  const anchors: SentenceAnchorDto[] = [{
    id: "a1", episodeNum: 2, absStartSec: 3.069, absEndSec: 7, text: "SHOW 正片字幕",
    hookScore: 50, cliffhangerScore: 60, postSilenceSec: 0.38, nextVoiceAbsSec: null,
  }];
  return {
    outputDir: path.join(dir, "output"), dramaTitle: "合成", canvasWidth: width, canvasHeight: height,
    fps, rows: [row], episodes, outros: [outro], hardenedOverlayPath: overlay, packaging, anchors,
  };
}

it("跨集正片变速、花字、字幕、短配乐闪避，原速片尾不叠图文和配乐，回执按素材和文案失效", async () => {
  const options = await fixture();
  const render = async () => (await exportDirectMp4Clips(options)).exportedFiles[0];
  const first = await render();
  expect(first.qc).toMatchObject({ hasAudio: true, hasVideo: true, expectedDurationSec: 11 });
  expect(first.qc?.status).not.toBe("fail");
  expect(Math.abs(first.durationSec - 11)).toBeLessThanOrEqual(0.1);
  const info = JSON.parse(execFileSync(resolveFfprobePath(), [
    "-v", "error", "-show_entries", "stream=duration:format_tags=comment", "-of", "json", first.filePath,
  ], { encoding: "utf8", windowsHide: true }));
  expect(info.format.tags.comment).toMatch(/^muxi-v3-4-/);
  expect(Math.abs(Number(info.streams[0].duration) - Number(info.streams[1].duration))).toBeLessThanOrEqual(1 / fps);
  const pcm = await decodeMono16kPcm(first.filePath);
  const base = musicDb(pcm, 0.4);
  expect(base).toBeGreaterThan(30);
  expect(musicDb(pcm, 1.8)).toBeLessThan(base - 6);
  expect(Math.abs(musicDb(pcm, 3.4) - base)).toBeLessThan(2);
  expect(musicDb(pcm, 7)).toBeLessThan(base - 35);

  const frames = await runFfmpegBuffer(["-v", "error", "-xerror", "-i", first.filePath,
    "-vf", "format=gray", "-an", "-f", "rawvideo", "pipe:1"]);
  const lit = (n: number, y0: number, y1: number) => {
    const start = (n * height + y0) * width;
    return frames.subarray(start, start + (y1 - y0) * width).some((p) => p > 150);
  };
  expect(frames.length / (width * height)).toBe(275);
  // CFR duplicates still count as frames. Measure changes below the subtitle band, away from all overlays.
  const levels = Array.from({ length: 150 }, (_, n) => {
    const start = (n * height + 350) * width;
    const strip = frames.subarray(start, start + width * 8);
    return strip.reduce((sum, pixel) => sum + pixel, 0) / strip.length;
  });
  const changes = levels.slice(1).filter((level, i) => Math.abs(level - levels[i]) > 8).length;
  expect(Math.abs(levels[1] - levels[0])).toBeLessThan(8);
  expect(changes).toBeGreaterThanOrEqual(135);
  expect(changes).toBeLessThanOrEqual(145);
  expect(lit(25, 50, 145)).toBe(true);
  expect(lit(25, 260, 310)).toBe(false);
  expect(lit(100, 260, 310)).toBe(true);
  expect(lit(100, 175, 215)).toBe(true);
  for (let i = 75; i < 150; i++) expect(lit(i, 0, 150)).toBe(false);
  for (let i = 150; i < 275; i++) expect(lit(i, 0, height)).toBe(false);

  expect(await render()).toMatchObject({ reused: true, filePath: first.filePath });
  options.packaging.hookTitleStyle = "alert_red";
  const style = await render();
  options.anchors[0].text = "SHOW 修正字幕";
  const corrected = await render();
  const bgm = options.packaging.bgmFilePath!;
  const before = fs.statSync(bgm);
  await tone(bgm, 1200);
  fs.utimesSync(bgm, before.atime, before.mtime);
  expect(fs.statSync(bgm).size).toBe(before.size);
  const replaced = await render();
  const outputs = [first, style, corrected, replaced];
  expect(new Set(outputs.map((file) => file.filePath)).size).toBe(4);
  expect(outputs.some((file) => file.reused || file.qc?.status === "fail")).toBe(false);
  expect(musicDb(await decodeMono16kPcm(replaced.filePath), 0.4, 1200)).toBeGreaterThan(30);
  expect(fs.readdirSync(options.outputDir).every((name) => name.endsWith(".mp4"))).toBe(true);
}, 120_000);

it("配乐失效或不含音频时拒绝导出，无原声音轨可正常铺底", async () => {
  const options = await fixture();
  const [silent] = options.episodes.slice(1);
  const music = options.packaging.bgmFilePath;
  for (const bad of [path.join(dir, "missing.wav"), silent.filePath]) {
    options.packaging.bgmFilePath = bad;
    await expect(exportDirectMp4Clips(options)).rejects.toThrow(/配乐/);
  }
  options.packaging = { ...DEFAULT_SERIES_PACKAGING_CONFIG, bgmFilePath: music };
  Object.assign(options.rows[0], { startAbsSec: 3.5, endAbsSec: 6, outroId: null });
  const [clip] = (await exportDirectMp4Clips(options)).exportedFiles;
  expect((await probeMedia(clip.filePath)).hasAudio).toBe(true);
  expect(Math.abs(clip.durationSec - 2.5)).toBeLessThanOrEqual(0.1);
  expect(musicDb(await decodeMono16kPcm(clip.filePath), 1)).toBeGreaterThan(30);
});

it("真实 PCM 跳到指定句首尾，缩略图、选导原条号、会话包装和字幕同步生效", async () => {
  const { episodes, rows, packaging, outputDir } = await fixture();
  const sessionId = "sample-session";
  const clipNo = rows[0].no;
  Object.assign(rows[0], {
    endAbsSec: 2.1, endEpisodeNum: 1, endLocalSec: 2.1, bodyDurationSec: 2.1, totalDurationSec: 2.1,
    outroId: null, outroFileName: null, outroDurationSec: 0, audioCheckOk: false, postSpeechGapSec: 0,
  });
  const bounds = { minDurationSec: 1, maxDurationSec: 4 };
  savePlanSession({
    sessionId, createdAt: new Date().toISOString(), dramaTitle: "样片", draftName: "合成",
    rows, ...bounds, clipCountTarget: 1, plannerUsed: "local_rules", subtitleSource: "whisper",
    episodesDir: dir, outrosDir: null, templatePngPath: null, overlay: null, packaging,
    inspection: {
      episodes, episodesDir: dir, dramaTitle: "样片", totalDurationSec: 7, dominantWidth: width,
      dominantHeight: height, dominantFps: fps, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [],
    },
    validation: validateCutPlan(rows, { ...bounds, clipCount: 1 }, 7),
    anchors: [{
      id: "line", episodeNum: 1, absStartSec: 1, absEndSec: 2.5, text: "SHOW 实测台词", hookScore: 70,
      cliffhangerScore: 70, postSilenceSec: 0.5, nextVoiceAbsSec: null,
    }],
  });
  const request = { sessionId, clipNo, anchorId: "line" };
  await jumpClipBoundaryToAnchor({ ...request, target: "end" });
  const updated = await jumpClipBoundaryToAnchor({ ...request, target: "start" });
  expect(updated.rows[0]).toMatchObject({
    startAbsSec: 0.94, endAbsSec: 2.88, audioCheckOk: true, audioNote: expect.stringContaining("PCM"),
    openThumbDataUrl: expect.stringContaining("data:image/"), endThumbDataUrl: expect.stringContaining("data:image/"),
  });
  const exported = await exportSessionToMp4({ sessionId, outputDir, clipNumbers: [clipNo], includeAuditBundle: false });
  const [clip] = exported.exportedFiles;
  expect(clip.qc?.expectedDurationSec).toBe(1.9);
  expect(Math.abs(clip.durationSec - 1.9)).toBeLessThan(0.1);
  const frame = await runFfmpegBuffer(["-v", "error", "-ss", "0.5", "-i", clip.filePath, "-frames:v", "1",
    "-vf", "crop=200:44:0:264,format=gray", "-an", "-f", "rawvideo", "pipe:1"]);
  expect(frame.some((p) => p > 150)).toBe(true);
});
