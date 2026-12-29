import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CutPlanSessionDto, CutRowDto } from "../../src/shared/duanju-ipc";
import {
  assertSeriesValidationForExport,
  exportSessionToJianyingDraft,
  exportSessionToMp4,
} from "../../src/main/duanju/cut-series";
import * as jianyingWriter from "../../src/main/duanju/jianying-direct-writer";
import * as mp4Exporter from "../../src/main/duanju/mp4-exporter";
import {
  closeAppStore,
  savePlanSession,
  setStoreDataDirForTests,
} from "../../src/main/storage/app-store";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p0-series-export-"));
  tempDirs.push(dir);
  return dir;
}

function makeRow(no: number, patch: Partial<CutRowDto> = {}): CutRowDto {
  const start = no * 20;
  return {
    no,
    title: `title-${no}`,
    startAbsSec: start,
    endAbsSec: start + 10,
    bodyDurationSec: 10,
    outroId: null,
    outroFileName: null,
    outroDurationSec: 0,
    totalDurationSec: 10,
    startEpisodeNum: 1,
    startLocalSec: start,
    endEpisodeNum: 1,
    endLocalSec: start + 10,
    openText: `open-${no}`,
    endText: `end-${no}`,
    startAnchorId: `start-${no}`,
    endAnchorId: `end-${no}`,
    postSpeechGapSec: 0.5,
    startLeadSec: 0,
    audioCheckOk: true,
    audioNote: "ok",
    ...patch,
  };
}

function makeSession(rows: CutRowDto[], sessionId = "p0-series-session"): CutPlanSessionDto {
  return {
    sessionId,
    createdAt: new Date().toISOString(),
    dramaTitle: "p0-series",
    episodesDir: "/tmp/episodes",
    templatePngPath: null,
    outrosDir: null,
    draftName: "p0-series-draft",
    clipCountTarget: rows.length,
    minDurationSec: 1,
    maxDurationSec: 100,
    plannerUsed: "local_rules",
    subtitleSource: "audio_only",
    inspection: { totalDurationSec: 500 } as CutPlanSessionDto["inspection"],
    overlay: null,
    anchors: [],
    rows,
    validation: {
      passed: true,
      clipCount: rows.length,
      minTotalSec: 10,
      maxTotalSec: 10,
      uniqueOpenings: rows.length,
      uniqueEndings: rows.length,
      maxOpeningReuse: 1,
      peakSecondCoverage: 1,
      audioPassCount: rows.length,
      violations: [],
      warnings: [],
    },
  };
}

function expectBlocked(session: CutPlanSessionDto): void {
  expect(() => assertSeriesValidationForExport(session)).toThrow(/\u7b2c|\u5efa\u8bae/);
}

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("P0-03 original-footage series export validation", () => {
  it("blocks same ending text with different end anchors", () => {
    const rows = [
      makeRow(1, { endText: "same ending", endAnchorId: "end-a" }),
      makeRow(2, { endText: "same ending", endAnchorId: "end-b" }),
    ];
    expectBlocked(makeSession(rows));
    expect(() => assertSeriesValidationForExport(makeSession(rows), [3])).not.toThrow();
  });

  it("blocks a repeated anchor used by different titles", () => {
    const rows = [
      makeRow(1, { title: "first title", startAnchorId: "shared-anchor" }),
      makeRow(2, { title: "second title", startAnchorId: "shared-anchor" }),
    ];
    expectBlocked(makeSession(rows));
  });

  it("blocks an opening reused three times", () => {
    const rows = [
      makeRow(1, { openText: "same opening" }),
      makeRow(2, { openText: "same opening" }),
      makeRow(3, { openText: "same opening" }),
    ];
    expectBlocked(makeSession(rows));
  });

  it("allows a compliant batch", () => {
    const rows = [makeRow(1), makeRow(2)];
    expect(() => assertSeriesValidationForExport(makeSession(rows))).not.toThrow();
  });

  it("allows a legitimate two-clip same-opening variant with unique endings, blocks a third reuse or shared end anchor", () => {
    const variantRows = [
      makeRow(1, { openText: "same hook", startAnchorId: "hook-1", endAnchorId: "end-1", endText: "end-1" }),
      makeRow(2, { openText: "same hook", startAnchorId: "hook-1", endAnchorId: "end-2", endText: "end-2" }),
    ];
    expect(() => assertSeriesValidationForExport(makeSession(variantRows))).not.toThrow();

    const thirdReuse = [
      ...variantRows,
      makeRow(3, { openText: "same hook", startAnchorId: "hook-1", endAnchorId: "end-3", endText: "end-3" }),
    ];
    expectBlocked(makeSession(thirdReuse));

    const sharedEndAnchor = [
      makeRow(1, { endAnchorId: "same-end", endText: "end-a" }),
      makeRow(2, { endAnchorId: "same-end", endText: "end-b" }),
    ];
    expectBlocked(makeSession(sharedEndAnchor));
  });

  it("includes row numbers and a repair suggestion in the error", () => {
    const rows = [
      makeRow(1, { endText: "same ending", endAnchorId: "end-a" }),
      makeRow(2, { endText: "same ending", endAnchorId: "end-b" }),
    ];
    expect(() => assertSeriesValidationForExport(makeSession(rows))).toThrow(
      /\u7b2c 1[?,]2 \u6761.*\u5efa\u8bae|\u5efa\u8bae/,
    );
  });

  it("runs the gate before both draft and MP4 writers", async () => {
    const tmpDir = makeTempDir();
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const session = makeSession(
      [
        makeRow(1, { endText: "same ending", endAnchorId: "end-a" }),
        makeRow(2, { endText: "same ending", endAnchorId: "end-b" }),
      ],
      "p0-entry-gate",
    );
    savePlanSession(session);
    const writeDraft = vi.spyOn(jianyingWriter, "writeMultiTimelineJianyingDraft");
    const writeMp4 = vi.spyOn(mp4Exporter, "exportDirectMp4Clips");

    await expect(
      exportSessionToJianyingDraft({
        sessionId: session.sessionId,
        draftsRoot: path.join(tmpDir, "drafts"),
      }),
    ).rejects.toThrow(/\u7b2c/);
    await expect(
      exportSessionToMp4({
        sessionId: session.sessionId,
        outputDir: path.join(tmpDir, "mp4"),
        clipNumbers: [1, 2],
      }),
    ).rejects.toThrow(/\u7b2c/);
    expect(writeDraft).not.toHaveBeenCalled();
    expect(writeMp4).not.toHaveBeenCalled();
  });
});
