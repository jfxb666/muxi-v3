import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CutPlanSessionDto,
  CutRowDto,
  EnvironmentStatusDto,
  EpisodeItemDto,
  SentenceAnchorDto,
} from "../../src/shared/duanju-ipc";
import {
  collectSeriesExportValidationIssues,
  normalizeSharedOpeningTexts,
} from "../../src/shared/series-validation";
import { validateCutPlan, verifyAndEnrichRationales } from "../../src/main/duanju/planner-shared";
import { computeSeriesValidation } from "../../src/main/duanju/series-validation";
import { assertSeriesValidationForExport } from "../../src/main/duanju/cut-series";
import { updateSessionClipRow } from "../../src/main/duanju/series-row-mutations";
import {
  closeAppStore,
  loadPlanSession,
  savePlanSession,
  setStoreDataDirForTests,
} from "../../src/main/storage/app-store";
import { buildDeliveryPreflight } from "../../src/renderer/src/components/DeliveryPreflightPanel";
import { buildReviewTriage } from "../../src/renderer/src/components/ReviewTriageBar";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-shared-opening-"));
  tempDirs.push(dir);
  return dir;
}

function makeRow(no: number, patch: Partial<CutRowDto> = {}): CutRowDto {
  const start = no * 20;
  return {
    no,
    title: `成片 ${no}`,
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
    openText: `开头${no}`,
    endText: `结尾${no}`,
    startAnchorId: `start-${no}`,
    endAnchorId: `end-${no}`,
    postSpeechGapSec: 0.5,
    startLeadSec: 0,
    audioCheckOk: true,
    audioNote: "ok",
    health: { status: "pass", score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" },
    ...patch,
  };
}

/** 与 2026-12-30 实际会话同构：第 8、9 条共用开头锚点 anc_142，但视觉复核写入的开头文案不一致。 */
function sharedOpeningRows(): CutRowDto[] {
  return [
    makeRow(8, {
      title: "狼王的占有欲",
      startAbsSec: 521.58,
      endAbsSec: 761.38,
      bodyDurationSec: 239.8,
      totalDurationSec: 239.8,
      startLocalSec: 521.58,
      endLocalSec: 761.38,
      openText: "男女深情对视",
      endText: "Take my scent in",
      startAnchorId: "anc_142",
      endAnchorId: "anc_199",
    }),
    makeRow(9, {
      title: "肢体冲突升级",
      startAbsSec: 521.58,
      endAbsSec: 818.42,
      bodyDurationSec: 296.84,
      totalDurationSec: 296.84,
      startLocalSec: 521.58,
      endLocalSec: 818.42,
      openText: "男女亲密相拥",
      endText: "The Alpha stayed behind",
      startAnchorId: "anc_142",
      endAnchorId: "anc_217",
    }),
  ];
}

function makeSession(rows: CutRowDto[], sessionId = "shared-opening-session"): CutPlanSessionDto {
  return {
    sessionId,
    createdAt: new Date().toISOString(),
    dramaTitle: "The Lycan King's Mute Luna",
    episodesDir: "/tmp/episodes",
    templatePngPath: null,
    outrosDir: null,
    draftName: "shared-opening-draft",
    clipCountTarget: rows.length,
    minDurationSec: 60,
    maxDurationSec: 320,
    plannerUsed: "cloud_ai",
    subtitleSource: "vision_direct",
    inspection: {
      episodesDir: "/tmp/episodes",
      dramaTitle: "The Lycan King's Mute Luna",
      episodes: [{
        episodeNum: 1,
        fileName: "1.mp4",
        filePath: "/tmp/episodes/1.mp4",
        durationSec: 1000,
        absStartSec: 0,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
      }],
      totalDurationSec: 1000,
      dominantWidth: 1080,
      dominantHeight: 1920,
      dominantFps: 30,
      missingEpisodes: [],
      resolutionWarnings: [],
      outrosDir: null,
      outros: [],
    },
    overlay: null,
    anchors: [],
    rows,
    validation: validateCutPlan(rows, {
      clipCount: rows.length,
      minDurationSec: 60,
      maxDurationSec: 320,
      pacingStrategy: "front_70_30",
    }, 1000),
  };
}

const env = {
  ffmpegAvailable: true, ffprobeAvailable: true, jianyingRunning: false,
  jianyingExePath: "editor.exe", hardwareEncoder: "libx264", detectedDraftsRoot: "drafts",
} as EnvironmentStatusDto;

afterEach(() => {
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("同开头变体文案一致性修复（v3.0.1）", () => {
  it("同开头锚点复用两次但文案不同时，导出闸门当前会阻止交付且原校验仍显示通过", () => {
    const session = makeSession(sharedOpeningRows());
    expect(session.validation.passed).toBe(true);
    const issues = collectSeriesExportValidationIssues(session.rows, session.validation.violations);
    expect(issues.map((issue) => issue.reason)).toContain("开头锚点 anc_142 重复使用且开头文本不一致且标题不同");
    expect(() => assertSeriesValidationForExport(session)).toThrow(/开头锚点 anc_142 重复使用且开头文本不一致/);
  });

  it("normalizeSharedOpeningTexts 把同开头锚点的成片统一到首条有效文案且不改动入参", () => {
    const rows = sharedOpeningRows();
    const result = normalizeSharedOpeningTexts(rows);
    expect(result.rows.map((row) => row.openText)).toEqual(["男女深情对视", "男女深情对视"]);
    expect(rows.map((row) => row.openText)).toEqual(["男女深情对视", "男女亲密相拥"]);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      anchorId: "anc_142",
      rowNos: [8, 9],
      after: "男女深情对视",
    });

    const unique = [makeRow(1), makeRow(2, { startAnchorId: "other" })];
    const untouched = normalizeSharedOpeningTexts(unique);
    expect(untouched.changes).toHaveLength(0);
    expect(untouched.rows).toBe(unique);

    const withEmpty = normalizeSharedOpeningTexts([
      makeRow(1, { startAnchorId: "shared", openText: "有效开头" }),
      makeRow(2, { startAnchorId: "shared", openText: "   " }),
    ]);
    expect(withEmpty.rows.map((row) => row.openText)).toEqual(["有效开头", "有效开头"]);
  });

  it("loadPlanSession 自动修复历史会话中的同开头文案不一致，并让写入剪映前的整批校验通过", () => {
    const dir = makeTempDir();
    setStoreDataDirForTests(path.join(dir, "userdata"));
    const broken = makeSession(sharedOpeningRows(), "legacy-broken");
    savePlanSession(broken);
    expect(() => assertSeriesValidationForExport(broken)).toThrow(/开头锚点 anc_142/);

    const loaded = loadPlanSession("legacy-broken")!;
    expect(loaded.rows.map((row) => row.openText)).toEqual(["男女深情对视", "男女深情对视"]);
    expect(() => assertSeriesValidationForExport(loaded)).not.toThrow();
    // 自愈结果回写数据库，旧版本再次读取也不会继续卡住。
    const reloaded = loadPlanSession("legacy-broken")!;
    expect(reloaded.rows.map((row) => row.openText)).toEqual(["男女深情对视", "男女深情对视"]);
  });

  it("verifyAndEnrichRationales 在排片收口时保持同开头锚点文案一致", () => {
    const anchors: SentenceAnchorDto[] = [
      {
        id: "anc_142", episodeNum: 1, absStartSec: 521.58, absEndSec: 526.84,
        postSilenceSec: 0.7, nextVoiceAbsSec: 527.5, text: "第7集 24.6s 台词段",
        hookScore: 60, cliffhangerScore: 55,
      },
      {
        id: "anc_199", episodeNum: 1, absStartSec: 760.16, absEndSec: 761, postSilenceSec: 0.9,
        nextVoiceAbsSec: 761.9, text: "Take my scent in", hookScore: 50, cliffhangerScore: 80,
      },
    ];
    const episodes: EpisodeItemDto[] = [{
      episodeNum: 1, fileName: "1.mp4", filePath: "/tmp/1.mp4", durationSec: 1000,
      absStartSec: 0, width: 1080, height: 1920, fps: 30, hasAudio: true,
    }];
    const rows = sharedOpeningRows().map((row) => ({ ...row, startEpisodeNum: 1, endEpisodeNum: 1 }));
    const result = verifyAndEnrichRationales({ rows, anchors, episodes });
    expect(result.rows.map((row) => row.openText)).toEqual(["男女深情对视", "男女深情对视"]);
  });

  it("computeSeriesValidation 把同开头文案冲突写入 session.validation.violations 并定位到第 8、9 条", () => {
    const session = makeSession(sharedOpeningRows());
    const validation = computeSeriesValidation(session.rows, {
      clipCount: session.clipCountTarget,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed,
    }, session.inspection.totalDurationSec);
    expect(validation.passed).toBe(false);
    expect(validation.violations.join("\n")).toContain("第 8、9 条：开头锚点 anc_142 重复使用且开头文本不一致");

    const triage = buildReviewTriage({ ...session, validation });
    const blocked = triage.items.filter((item) => item.no === 8 || item.no === 9);
    expect(blocked.every((item) => item.status === "blocked")).toBe(true);
    expect(blocked.map((item) => item.violation).join("\n")).toContain("开头锚点 anc_142 重复使用且开头文本不一致");
  });

  it("交付预检禁用原因直接展示同开头文案冲突的具体原因，而不只是条号", () => {
    const session = makeSession(sharedOpeningRows());
    const preflight = buildDeliveryPreflight({
      session, env, draftsRootInput: "drafts", draftNameInput: "草稿",
      selectedClipNos: [8, 9], includeAuditBundle: true,
    });
    const plan = preflight.draft.checks.find((check) => check.id === "plan");
    expect(plan?.status).toBe("blocker");
    expect(plan?.detail).toContain("整批校验未通过，涉及第 8、9 条");
    expect(plan?.detail).toContain("开头锚点 anc_142 重复使用且开头文本不一致");
    expect(preflight.draft.disabledReason).toContain("开头锚点 anc_142 重复使用且开头文本不一致");
  });

  it("编辑同开头变体的开头文案会同步到共享锚点的另一条，并且整批校验保持通过", () => {
    const dir = makeTempDir();
    setStoreDataDirForTests(path.join(dir, "userdata"));
    savePlanSession(makeSession(sharedOpeningRows(), "edit-shared-opening"));
    const updated = updateSessionClipRow({
      sessionId: "edit-shared-opening",
      clipNo: 9,
      openText: "统一后的开头文案",
    });
    expect(updated.rows.map((row) => row.openText)).toEqual(["统一后的开头文案", "统一后的开头文案"]);
    expect(updated.rows.map((row) => row.endText)).toEqual(["Take my scent in", "The Alpha stayed behind"]);
    expect(updated.validation.passed).toBe(true);
    expect(() => assertSeriesValidationForExport(updated)).not.toThrow();
    const reloaded = loadPlanSession("edit-shared-opening")!;
    expect(reloaded.rows.map((row) => row.openText)).toEqual(["统一后的开头文案", "统一后的开头文案"]);
  });
});
