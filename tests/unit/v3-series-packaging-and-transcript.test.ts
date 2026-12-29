import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRowFromAnchors, validateCutPlan } from "../../src/main/duanju/cut-planner";
import * as mutations from "../../src/main/duanju/series-row-mutations";
import * as storyboard from "../../src/main/duanju/vision-storyboard";
import { previewSessionClipFrame, previewSessionClipVideo } from "../../src/main/duanju/series-preview-media";
import { exportSessionDeliveryBundle } from "../../src/main/duanju/delivery-bundle";
import { exportSessionToMp4 } from "../../src/main/duanju/cut-series";
import * as media from "../../src/main/media/ffmpeg";
import { exportDirectMp4Clips } from "../../src/main/duanju/mp4-exporter";
import { writeMultiTimelineJianyingDraft } from "../../src/main/duanju/jianying-direct-writer";
import {
  closeAppStore, loadPlanSession, savePlanSession, setStoreDataDirForTests,
} from "../../src/main/storage/app-store";
import {
  DEFAULT_SERIES_PACKAGING_CONFIG, IPC_CHANNELS, parseIpcRequest, type CutPlanSessionDto, type SentenceAnchorDto,
} from "../../src/shared/duanju-ipc";

let dir: string;
let session: CutPlanSessionDto;
const input = { sessionId: "transcript", clipNo: 1 };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-transcript-"));
  setStoreDataDirForTests(path.join(dir, "store"));
  const episodes = [1, 2].map((episodeNum) => ({
    episodeNum, fileName: episodeNum + ".mp4", filePath: path.join(dir, episodeNum + ".mp4"),
    absStartSec: (episodeNum - 1) * 30, durationSec: 30, width: 360, height: 640, fps: 25, hasAudio: true,
  }));
  const anchors: SentenceAnchorDto[] = Array.from({ length: 12 }, (_, i) => ({
    id: "a" + i, episodeNum: i < 6 ? 1 : 2, absStartSec: 1 + 5 * i, absEndSec: 3 + 5 * i,
    postSilenceSec: 3, nextVoiceAbsSec: i === 11 ? null : 6 + 5 * i,
    text: "测试台词" + i, hookScore: 80, cliffhangerScore: 75,
  }));
  const rows = [buildRowFromAnchors({
    no: 1, title: "手改标题", startAnchor: anchors[4], endAnchor: anchors[7],
    allAnchors: anchors, episodes, outro: null,
  })];
  const bounds = { minDurationSec: 8, maxDurationSec: 32 };
  session = {
    ...bounds, sessionId: input.sessionId, createdAt: new Date().toISOString(), dramaTitle: "样片",
    episodesDir: dir, templatePngPath: null, outrosDir: null, draftName: "测试草稿",
    clipCountTarget: 1, plannerUsed: "local_rules", subtitleSource: "win_ocr",
    inspection: {
      episodesDir: dir, dramaTitle: "样片", episodes, totalDurationSec: 60, dominantWidth: 360,
      dominantHeight: 640, dominantFps: 25, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [],
    },
    overlay: null, anchors, rows, validation: validateCutPlan(rows, { ...bounds, clipCount: 1 }, 60),
  };
  savePlanSession(session);
  session = loadPlanSession(input.sessionId)!;
});

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

it("四个可信请求使用各自的严格 schema", () => {
  for (const key of ["getClipTranscriptWindow", "updateAnchorText", "jumpClipToAnchor", "updateSeriesPackaging"] as const) {
    expect(IPC_CHANNELS[key]).toBe("muxi:duanju:" + key);
    expect(() => parseIpcRequest(key, {})).toThrow();
  }
  expect(() => parseIpcRequest("getClipTranscriptWindow", { ...input, contextLines: 31 })).toThrow();
  expect(() => parseIpcRequest("jumpClipToAnchor", { ...input, anchorId: "a1", target: "open" })).toThrow();
});

it("只读跨集窗口按时间排序，保留每侧三句或零句，精剪边界不会冒认邻句", () => {
  session.anchors.reverse();
  savePlanSession(session);
  const { anchors } = mutations.getClipTranscriptWindow(input);
  expect(anchors.map((a) => a.id)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10"]);
  expect(anchors[3]).toMatchObject({ isStart: true, inClip: true, localStartSec: 21 });
  expect(anchors[6]).toMatchObject({ isEnd: true, inClip: true, localStartSec: 6, localEndSec: 8 });
  expect(anchors[7].inClip).toBe(false);
  expect(loadPlanSession(input.sessionId)?.anchors[0].id).toBe("a11");
  Object.assign(session.rows[0], { startAnchorId: null, endAnchorId: null, startAbsSec: 23, endAbsSec: 36 });
  savePlanSession(session);
  const inside = mutations.getClipTranscriptWindow({ ...input, contextLines: 0 }).anchors;
  expect(inside.map((a) => a.id)).toEqual(["a5", "a6"]);
  expect(inside.some((a) => a.isStart || a.isEnd || !a.inClip)).toBe(false);
  savePlanSession({ ...session, anchors: [] });
  expect(mutations.getClipTranscriptWindow(input).anchors).toEqual([]);
});

it("按 ID 修正全部引用，不影响同文其他 ID，锁定的首尾或片内字幕均须先解锁", async () => {
  const row = session.rows[0];
  session.anchors[3].text = row.openText;
  session.rows.push({ ...row, no: 2, startAnchorId: "a3", endAnchorId: "a4", endText: row.openText, locked: true });
  savePlanSession(session);
  const change = { sessionId: input.sessionId, anchorId: "a4", text: "  新台词  " };
  await expect(mutations.updateSessionAnchorText(change)).rejects.toThrow(/2.*解锁/);
  await expect(mutations.updateSessionAnchorText({ ...change, anchorId: "a6" })).rejects.toThrow(/解锁/);
  expect(loadPlanSession(input.sessionId)?.anchors[4].text).toBe(row.openText);
  session.rows[1].locked = false;
  savePlanSession(session);
  const result = await mutations.updateSessionAnchorText(change);
  expect(result.anchors[4]).toEqual({ ...session.anchors[4], text: "新台词" });
  expect(result.rows[0]).toMatchObject({ ...row, openText: "新台词" });
  expect(result.rows[1]).toMatchObject({ openText: row.openText, endText: "新台词" });
  expect(loadPlanSession(input.sessionId)?.anchors[3].text).toBe(row.openText);
});

it("同会话改字、失败和包装并发 20 轮无覆盖，未传场景继承原值，非法请求不落盘", async () => {
  const { sessionId } = input;
  await mutations.updateSessionPackaging({ sessionId, packaging: DEFAULT_SERIES_PACKAGING_CONFIG, scenarioPresetId: "douyin_ad_burst" });
  for (let i = 0; i < 20; i++) {
    const packaging = { ...DEFAULT_SERIES_PACKAGING_CONFIG, bgmVolumeDb: 0 - i, bgmFilePath: "  music.wav " };
    await Promise.all([
      mutations.updateSessionAnchorText({ sessionId, anchorId: "a4", text: "开头" + i }),
      expect(mutations.updateSessionAnchorText({ sessionId, anchorId: "missing", text: "无效" })).rejects.toThrow(/锚点/),
      mutations.updateSessionPackaging({ sessionId, packaging }),
      mutations.updateSessionAnchorText({ sessionId, anchorId: "a7", text: "结尾" + i }),
    ]);
    expect(loadPlanSession(sessionId)).toMatchObject({
      scenarioPresetId: "douyin_ad_burst", packaging: { ...packaging, bgmFilePath: "music.wav" },
      rows: [{ ...session.rows[0], openText: "开头" + i, endText: "结尾" + i }],
    });
  }
  await expect(mutations.updateSessionPackaging({
    sessionId, packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG, bgmVolumeDb: 7 },
  })).rejects.toThrow();
  expect(loadPlanSession(sessionId)?.packaging?.bgmVolumeDb).toBe(-19);
});

it("改字后剪映直接使用新锚点，字幕轨时间仍为原片时钟", async () => {
  const edited = await mutations.updateSessionAnchorText({ sessionId: input.sessionId, anchorId: "a4", text: "正确开头" });
  const draft = await writeMultiTimelineJianyingDraft({
    draftsRoot: path.join(dir, "drafts"), draftName: "字幕", canvasWidth: 360, canvasHeight: 640, fps: 25,
    rows: edited.rows, episodes: edited.inspection.episodes, outros: [], hardenedOverlaySourcePath: null,
    includeSubtitleTrack: true, anchors: edited.anchors,
  });
  expect(draft.verify.ok).toBe(true);
  const json = JSON.parse(fs.readFileSync(path.join(draft.draftPath, "draft_content.json"), "utf8"));
  expect(JSON.stringify(json.materials.texts)).toContain("正确开头");
  expect(json.tracks).toContainEqual(expect.objectContaining({
    name: "SubtitleTrack", segments: expect.arrayContaining([expect.objectContaining({
      target_timerange: expect.objectContaining({ start: 60_000 }),
    })]),
  }));
});

function supplyPcm() {
  for (const ep of session.inspection.episodes) fs.writeFileSync(ep.filePath, "");
  const pcm = new Int16Array(64000);
  // A 20 ms pulse ending 0.40s before the gate's 2.5s cut frame.
  pcm.fill(12000, 104 * 320, 105 * 320);
  return vi.spyOn(media, "decodeMono16kPcm").mockResolvedValue(pcm);
}

it("跳结尾时复核 PCM 和体检，锁外抽帧期间的改字、包装和精剪不丢失", async () => {
  Object.assign(session.rows[0], { startAbsSec: 20.81, startLocalSec: 20.81, startAnchorId: null, audioGainDb: 3 });
  savePlanSession(session);
  const decode = supplyPcm();
  const thumb = vi.spyOn(storyboard, "extractFrameThumbDataUrl").mockImplementation(async (_, t) => {
    await mutations.updateSessionPackaging({ sessionId: input.sessionId, packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG, dedupIntensity: "light" } });
    await mutations.updateSessionAnchorText({ sessionId: input.sessionId, anchorId: "a8", text: "修正后的结尾" });
    return "frame-" + t.toFixed(2);
  });
  const updated = await mutations.jumpClipBoundaryToAnchor({ ...input, anchorId: "a8", target: "end" });
  expect(decode).toHaveBeenCalledTimes(2);
  expect(thumb).toHaveBeenCalledTimes(2);
  expect(updated.rows[0]).toMatchObject({
    title: "手改标题", startAnchorId: null, startAbsSec: 20.81, endEpisodeNum: 2, endAnchorId: "a8",
    endText: "修正后的结尾", endAbsSec: 43.38, endLocalSec: 13.38, bodyDurationSec: 22.57,
    audioGainDb: 3, audioCheckOk: true, postSpeechGapSec: 0.4, audioNote: expect.stringContaining("PCM"),
    health: { status: "pass" }, openThumbDataUrl: "frame-21.36", endThumbDataUrl: "frame-42.53",
  });
  expect(updated.validation).toMatchObject({ passed: true, audioPassCount: 1 });
  expect(updated.packaging?.dedupIntensity).toBe("light");
  expect(loadPlanSession(input.sessionId)).toEqual(updated);
});

it("跳开头拒绝锁定、越界、音频证据不足和异步删除重编号", async () => {
  const request = { ...input, anchorId: "a3", target: "start" as const };
  session.rows[0].locked = true;
  savePlanSession(session);
  await expect(mutations.jumpClipBoundaryToAnchor(request)).rejects.toThrow(/解锁/);
  session.rows[0].locked = false;
  savePlanSession(session);
  await expect(mutations.jumpClipBoundaryToAnchor({ ...request, anchorId: "a8" })).rejects.toThrow(/集序|起点/);
  await expect(mutations.jumpClipBoundaryToAnchor({ ...request, anchorId: "a6" })).rejects.toThrow(/时长/);
  await expect(mutations.jumpClipBoundaryToAnchor({ ...request, anchorId: "a0" })).rejects.toThrow(/时长/);
  const decode = supplyPcm();
  decode.mockResolvedValueOnce(new Int16Array(100)).mockResolvedValueOnce(new Int16Array(100));
  await expect(mutations.jumpClipBoundaryToAnchor(request)).rejects.toThrow(/音频|静音/);
  expect(loadPlanSession(input.sessionId)?.rows[0]).toEqual(session.rows[0]);
  session.rows.push({ ...session.rows[0], no: 2, endAnchorId: "a9", endAbsSec: 48.38, endText: "另一条" });
  savePlanSession(session);
  vi.spyOn(storyboard, "extractFrameThumbDataUrl").mockResolvedValue("frame").mockImplementationOnce(async () => {
    mutations.deleteSessionClipRow(input);
    return "old";
  });
  await expect(mutations.jumpClipBoundaryToAnchor(request)).rejects.toThrow(/刷新|冲突/);
  expect(loadPlanSession(input.sessionId)?.rows[0]).toMatchObject({ no: 1, startAnchorId: "a4", endAnchorId: "a9" });
});

it("预览合并在途请求，改字只刷新引用，增益、边界、分段或源文件变化均重新解码", async () => {
  const request = { ...input, part: "open" as const };
  const hd = vi.spyOn(storyboard, "extractHdFrameDataUrl").mockResolvedValue({
    imageDataUrl: "frame", episodeNum: 1, localSec: 21.49, absSec: 21.49,
  }).mockRejectedValueOnce(new Error("帧读取失败"));
  const video = vi.spyOn(media, "runFfmpegBuffer").mockResolvedValue(Buffer.from("preview"))
    .mockRejectedValueOnce(new Error("视频读取失败"));
  for (const load of [previewSessionClipFrame, previewSessionClipVideo]) {
    const failed = await Promise.allSettled([load(request), load(request)]);
    expect(failed.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    await Promise.all([load(request), load(request)]);
    await load(request);
  }
  const edited = await mutations.updateSessionAnchorText({ sessionId: input.sessionId, anchorId: "a4", text: "新开头" });
  expect((await previewSessionClipFrame(request)).quote).toBe("新开头");
  expect(hd).toHaveBeenCalledTimes(2);
  expect(video).toHaveBeenCalledTimes(2);
  for (const change of [{ audioGainDb: 2 }, { endAbsSec: 37 }]) {
    Object.assign(edited.rows[0], change);
    savePlanSession(edited);
    await previewSessionClipFrame(request);
    await previewSessionClipVideo(request);
  }
  fs.writeFileSync(session.inspection.episodes[0].filePath, "changed");
  for (const load of [previewSessionClipFrame, previewSessionClipVideo]) {
    await load(request);
    await load({ ...request, part: "end" });
  }
  expect(hd).toHaveBeenCalledTimes(6);
  expect(video).toHaveBeenCalledTimes(6);
});

it("预览 LRU 保留最近访问的视频 24 条、原帧 48 张", async () => {
  const hd = vi.spyOn(storyboard, "extractHdFrameDataUrl").mockResolvedValue({
    imageDataUrl: "frame", episodeNum: 1, localSec: 21.49, absSec: 21.49,
  });
  const video = vi.spyOn(media, "runFfmpegBuffer").mockResolvedValue(Buffer.from("preview"));
  session.rows = Array.from({ length: 49 }, (_, i) => ({ ...session.rows[0], no: i + 1 }));
  savePlanSession(session);
  for (const [load, capacity, spy] of [[previewSessionClipFrame, 48, hd], [previewSessionClipVideo, 24, video]] as const) {
    const read = (clipNo: number) => load({ ...input, part: "end", clipNo });
    for (let i = 1; i <= capacity; i++) await read(i);
    await read(1);
    await read(capacity + 1);
    await read(1);
    expect(spy).toHaveBeenCalledTimes(capacity + 1);
    await read(2);
    expect(spy).toHaveBeenCalledTimes(capacity + 2);
  }
});

it("交付包所有前缀最长 150 UTF-8 字节，边缘的代理对保持完整", async () => {
  for (const prefix of ["长".repeat(50), "长".repeat(49) + "ab", "x".repeat(79), "长".repeat(48) + "🌊"]) {
    const bundle = await exportSessionDeliveryBundle({
      session: { ...session, draftName: prefix + "🌊" + "剧".repeat(90) },
      targetDir: path.join(dir, "bundle"), includeContactSheets: false,
    });
    for (const file of bundle.files) {
      const stem = path.basename(file).split("-")[0];
      expect(Buffer.byteLength(stem, "utf8")).toBeLessThanOrEqual(150);
      expect(stem).toBe(prefix);
      expect(fs.existsSync(file)).toBe(true);
    }
  }
});

it("按原条号构建滤镜，正片 ASS 变速且截断，花字以纯文本换行，失败时删除临时文件", async () => {
  vi.spyOn(media, "detectHardwareH264Encoder").mockImplementation(() => Promise.resolve({ encoder: "libx264", label: "软件" }));
  let graph = "";
  let ass = "";
  let banner = "";
  let temp = "";
  vi.spyOn(media, "runFfmpeg").mockImplementation(async (args) => {
    graph = args[args.indexOf("-filter_complex") + 1];
    const read = (field: string) => {
      const match = graph.match(new RegExp(field + "='([^']+)'"));
      if (!match) return "";
      const file = match[1].replace(/\\:/g, ":");
      temp = path.dirname(file);
      return fs.readFileSync(file, "utf8");
    };
    ass = read("ass=filename");
    banner = read("textfile");
    throw new Error("渲染失败");
  });
  const anchor = session.anchors[0];
  await expect(exportDirectMp4Clips({
    outputDir: dir, dramaTitle: "样片", canvasWidth: 360, canvasHeight: 640, fps: 25,
    rows: [{ ...session.rows[0], no: 11, startAbsSec: 10, endAbsSec: 31, title: "100%:《开场》\n" + "字".repeat(50) }],
    episodes: session.inspection.episodes, outros: [], hardenedOverlayPath: null,
    packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG, dedupIntensity: "strong", enableHookTitleBanner: true,
      subtitleBurnInStyle: "viral_yellow", safeZonePlatform: "douyin" },
    anchors: [
      { ...anchor, absStartSec: 9, absEndSec: 11.05, text: "首句" },
      { ...anchor, absStartSec: 20.5, absEndSec: 22.6, text: "中文{\\pos(0,0)}\\N\n台词" },
      { ...anchor, absStartSec: 29.95, absEndSec: 32, text: "末句" },
      { ...anchor, absStartSec: 18, absEndSec: 18, text: "无长度" },
      { ...anchor, absStartSec: 12, absEndSec: 13, text: "第1集 12.0s 台词段" },
    ],
  })).rejects.toThrow("渲染失败");
  for (const token of [
    "crop=360:640", "*0.32", "eq=brightness=0.009:contrast=1.03:saturation=1.045", "noise=alls=4",
    "setpts=(PTS-STARTPTS)/1.05", "atempo=1.05", "select='gt(mod(n,17),0)',fps=25:start_time=0",
    "drawtext=", "expansion=none", "lt(t,3)",
  ]) expect(graph).toContain(token);
  expect(graph).not.toMatch(/hflip|开场|台词/);
  expect(banner).toContain("100%:《开场》");
  expect(banner.split("\n")).toHaveLength(2);
  expect(ass.match(/^Dialogue:/gm)).toHaveLength(3);
  expect(ass).toContain("0:00:00.00,0:00:01.00");
  expect(ass).toContain("0:00:10.00,0:00:12.00");
  expect(ass).toContain("0:00:19.00,0:00:20.00");
  expect(ass).toContain("\\pos(151,429)");
  expect(ass).not.toMatch(/\\pos\(0,0\)|台词段|无长度/);
  expect(temp).not.toBe("");
  expect(fs.existsSync(temp)).toBe(false);
});

it("换尾等待抽帧时，候选锚点改字不被旧快照覆盖", async () => {
  vi.spyOn(storyboard, "extractFrameThumbDataUrl").mockImplementationOnce(async () => {
    for (const anchor of session.anchors) {
      await mutations.updateSessionAnchorText({ sessionId: input.sessionId, anchorId: anchor.id, text: "更正" + anchor.id });
    }
    return "new";
  });
  const result = await mutations.swapSessionClipEnding(input);
  expect(result.rows[0].endText).toBe("更正" + result.rows[0].endAnchorId);
  expect(result.rows[0].openText).toBe("更正a4");
});

it("改字引发新的异 ID 重复结尾时给出条号，且不落盘", async () => {
  session.rows.push({ ...session.rows[0], no: 2, endAnchorId: "a9", endAbsSec: 48.38, endText: "另一条" });
  savePlanSession(session);
  await expect(mutations.updateSessionAnchorText({
    sessionId: input.sessionId, anchorId: "a7", text: "另一条",
  })).rejects.toThrow(/2.*结尾/);
  expect(loadPlanSession(input.sessionId)?.anchors[7].text).toBe("测试台词7");
});

it("MP4 按变速后时长和静音预检，剪辑原始时间不受影响", async () => {
  session.packaging = { ...DEFAULT_SERIES_PACKAGING_CONFIG, dedupIntensity: "strong" };
  session.minDurationSec = 17;
  savePlanSession(session);
  const render = () => exportSessionToMp4({ sessionId: input.sessionId, outputDir: dir, includeAuditBundle: false });
  await expect(render()).rejects.toThrow(/第 1 条.*时长.*去重/);
  session.minDurationSec = 8;
  session.rows[0].postSpeechGapSec = 0.36;
  savePlanSession(session);
  await expect(render()).rejects.toThrow(/第 1 条.*静音.*去重/);
  expect(loadPlanSession(input.sessionId)?.rows[0].endAbsSec).toBe(38.38);
});
