import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CutPlanSessionDto, CutRowDto, EpisodeItemDto, SentenceAnchorDto } from "../../src/shared/duanju-ipc";
import { buildRowFromAnchors } from "../../src/main/duanju/cut-planner";
import { deleteSessionClipRow, spawnSessionClipVariant, swapSessionClipEnding, updateSessionClipRow } from "../../src/main/duanju/series-row-mutations";
import * as visionStoryboard from "../../src/main/duanju/vision-storyboard";
import {
  closeAppStore,
  loadPlanSession,
  savePlanSession,
  setStoreDataDirForTests,
} from "../../src/main/storage/app-store";

const cleanupDirs: string[] = [];

function makeSession(sessionId: string, rowCount = 3): CutPlanSessionDto {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p0-series-"));
  cleanupDirs.push(tmpDir);
  setStoreDataDirForTests(path.join(tmpDir, "userdata"));
  const episodes: EpisodeItemDto[] = [{
    episodeNum: 1,
    fileName: "episode-1.mp4",
    filePath: path.join(tmpDir, "episode-1.mp4"),
    durationSec: 240,
    absStartSec: 0,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: true,
  }];
  const anchors: SentenceAnchorDto[] = Array.from({ length: 12 }, (_, index) => {
    const start = 10 + index * 10;
    return {
      id: `anchor-${index + 1}`,
      episodeNum: 1,
      absStartSec: start,
      absEndSec: start + 3,
      postSilenceSec: 0.8,
      nextVoiceAbsSec: start + 4,
      text: `悬念句 ${index + 1}`,
      hookScore: 90 - index,
      cliffhangerScore: 100 - index,
    };
  });
  const rows: CutRowDto[] = Array.from({ length: rowCount }, (_, index) =>
    buildRowFromAnchors({
      no: index + 1,
      title: `原始标题${index + 1}`,
      startAnchor: anchors[index],
      endAnchor: anchors[index + 2],
      allAnchors: anchors,
      episodes,
      outro: null,
    }),
  );
  const session: CutPlanSessionDto = {
    sessionId,
    createdAt: new Date().toISOString(),
    dramaTitle: "并发测试短剧",
    episodesDir: tmpDir,
    templatePngPath: null,
    outrosDir: null,
    draftName: "并发测试",
    clipCountTarget: rows.length,
    minDurationSec: 10,
    maxDurationSec: 200,
    plannerUsed: "local_rules",
    analysisModeUsed: "local_offline",
    pacingStrategyUsed: "balanced",
    subtitleSource: "audio_only",
    inspection: {
      episodesDir: tmpDir,
      dramaTitle: "并发测试短剧",
      episodes,
      totalDurationSec: 240,
      dominantWidth: 1080,
      dominantHeight: 1920,
      dominantFps: 30,
      missingEpisodes: [],
      resolutionWarnings: [],
      outrosDir: null,
      outros: [],
    },
    overlay: null,
    anchors,
    rows,
    validation: {
      passed: true,
      clipCount: rows.length,
      minTotalSec: 10,
      maxTotalSec: 200,
      uniqueOpenings: rows.length,
      uniqueEndings: rows.length,
      maxOpeningReuse: 1,
      peakSecondCoverage: 1,
      audioPassCount: rows.length,
      violations: [],
      warnings: [],
    },
  };
  savePlanSession(session);
  return session;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("P0 series async row mutation concurrency", () => {
  it("保留衍生等待期间的另一行改标题、删除和重编号", async () => {
    const session = makeSession("p0-spawn-edit-delete");
    const gate = deferred<string | null>();
    vi.spyOn(visionStoryboard, "extractFrameThumbDataUrl").mockReturnValue(gate.promise);

    const pending = spawnSessionClipVariant({ sessionId: session.sessionId, clipNo: 1 });
    await Promise.resolve();
    updateSessionClipRow({ sessionId: session.sessionId, clipNo: 2, title: "并发改过的标题" });
    deleteSessionClipRow({ sessionId: session.sessionId, clipNo: 3 });
    gate.resolve("data:image/jpeg;base64,thumb");

    const result = await pending;
    expect(result.rows).toHaveLength(3);
    expect(result.rows.map((row) => row.no)).toEqual([1, 2, 3]);
    expect(result.rows.some((row) => row.title === "并发改过的标题")).toBe(true);
    expect(result.rows.some((row) => row.title === "原始标题3")).toBe(false);
    expect(result.rows.some((row) => row.openText === session.rows[0].openText && row.no !== 1)).toBe(true);
  });

  it("换尾等待期间目标行被删除时拒绝提交且不复活", async () => {
    const session = makeSession("p0-swap-target-deleted");
    const gate = deferred<string | null>();
    vi.spyOn(visionStoryboard, "extractFrameThumbDataUrl").mockReturnValue(gate.promise);

    const pending = swapSessionClipEnding({ sessionId: session.sessionId, clipNo: 1 });
    await Promise.resolve();
    deleteSessionClipRow({ sessionId: session.sessionId, clipNo: 1 });
    gate.resolve("data:image/jpeg;base64,thumb");

    await expect(pending).rejects.toThrow(/异步换尾冲突.*删除/);
    const latest = loadPlanSession(session.sessionId)!;
    expect(latest.rows).toHaveLength(2);
    expect(latest.rows.some((row) => row.openText === session.rows[0].openText)).toBe(false);
  });

  it("两个换尾异步交错完成时均保留并自动选择不同未占用结尾", async () => {
    const session = makeSession("p0-two-swaps");
    const gate = deferred<string | null>();
    vi.spyOn(visionStoryboard, "extractFrameThumbDataUrl").mockReturnValue(gate.promise);

    const first = swapSessionClipEnding({ sessionId: session.sessionId, clipNo: 1 });
    const second = swapSessionClipEnding({ sessionId: session.sessionId, clipNo: 2 });
    await Promise.resolve();
    gate.resolve("data:image/jpeg;base64,thumb");

    const [resultA, resultB] = await Promise.all([first, second]);
    expect(resultA.rows).toHaveLength(3);
    expect(resultB.rows).toHaveLength(3);
    expect(new Set(resultB.rows.map((row) => row.endAnchorId)).size).toBe(3);
    expect(resultB.rows.find((row) => row.no === 1)?.endAnchorId).not.toBe(session.rows[0].endAnchorId);
    expect(resultB.rows.find((row) => row.no === 2)?.endAnchorId).not.toBe(session.rows[1].endAnchorId);
  });

  it("两个衍生异步交错完成时均保留且不覆盖对方的新增行", async () => {
    const session = makeSession("p0-two-spawns");
    const gate = deferred<string | null>();
    vi.spyOn(visionStoryboard, "extractFrameThumbDataUrl").mockReturnValue(gate.promise);

    const first = spawnSessionClipVariant({ sessionId: session.sessionId, clipNo: 1 });
    const second = spawnSessionClipVariant({ sessionId: session.sessionId, clipNo: 2 });
    await Promise.resolve();
    gate.resolve("data:image/jpeg;base64,thumb");

    const [resultA, resultB] = await Promise.all([first, second]);
    expect(resultA.rows).toHaveLength(4);
    expect(resultB.rows).toHaveLength(5);
    expect(resultB.rows.filter((row) => row.title.endsWith("变体"))).toHaveLength(2);
    expect(new Set(resultB.rows.map((row) => row.endAnchorId)).size).toBe(5);
  });
});
