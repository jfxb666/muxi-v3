import { describe, expect, it } from "vitest";
import type {
  BackgroundJobDto, CutPlanSessionDto, CutRowDto, ExportJianyingDraftResultDto, ExportMp4ResultDto,
  MashupClipDto, MashupPlanSessionDto,
} from "@shared/duanju-ipc";
import { projectMashupSnapshot, projectSeriesSnapshot } from "../../src/renderer/src/hooks/useUnifiedProjectState";
import {
  deriveStepFromStage, transitionStage,
  evaluateDeliveryPreflight,
  isDeliveryStale, markReceiptsStale, type DeliveryReceiptRecord,
  mergeAiRereviewPreservingLocked, summarizeReviewItems, type GateBlocker, type ReviewItemState,
  type WorkflowRunState, type WorkflowStage, type WorkflowStepId,
} from "@shared/workflow-state";

describe("workflow steps", () => {
  const steps = {
    idle: 1, intake: 1, inspecting: 1, planning: 1, review: 2,
    ready_to_deliver: 3, exporting: 3, delivered: 3,
  } satisfies Record<WorkflowStage, WorkflowStepId>;

  it.each(Object.entries(steps))("projects %s to step %i", (stage, step) => {
    expect(deriveStepFromStage(stage as WorkflowStage)).toBe(step);
  });
});

const createdAt = "2026-12-25T09:00:00Z";
const updatedAt = "2026-12-26T09:00:00Z";
const run: WorkflowRunState = {
  runId: "run", workflowType: "series", projectId: "p", stage: "idle", subStatus: "active", updatedAt: createdAt,
};

describe("stage transitions", () => {
  it("keeps run identity through delivery and rejects skipping review or preflight", () => {
    let state = run;
    const stages: WorkflowStage[] = [
      "intake", "inspecting", "planning", "review", "ready_to_deliver", "exporting", "delivered",
      "review", "planning", "intake",
    ];
    for (const stage of stages) {
      const result = transitionStage(state, stage, { updatedAt });
      expect(result.ok).toBe(true);
      expect(result.state).toMatchObject({ ...run, stage, updatedAt });
      state = result.state;
    }
    for (const stage of ["idle", "planning", "review"] as const) {
      const before = { ...run, stage };
      const result = transitionStage(before, "exporting");
      expect(result).toEqual({ ok: false, state: before, reason: expect.any(String) });
    }
    expect(run.stage).toBe("idle");
  });

  it.each(["failed", "cancelled", "paused", "blocked", "resumable"] as const)(
    "preserves the %s checkpoint and requires resumption before finishing", (subStatus) => {
      const exporting: WorkflowRunState = { ...run, stage: "exporting", progress: 45, stageLabel: "编码中" };
      const stopped = transitionStage(exporting, "exporting", {
        subStatus, errorCode: "task_failed_recoverable", errorMessage: "导出中断",
      }).state;
      expect(stopped).toMatchObject({ subStatus, resumableFromStage: "exporting", progress: 45 });
      expect(transitionStage(stopped, "delivered").ok).toBe(false);
      const resumed = transitionStage(stopped, "exporting", { subStatus: "active" }).state;
      expect(resumed).toEqual(exporting);
      const done = transitionStage(resumed, "delivered").state;
      expect(done).toEqual({ ...run, stage: "delivered" });
    },
  );

  it("accepts a rollback checkpoint but refuses to resume ahead of review", () => {
    const planning: WorkflowRunState = { ...run, stage: "planning" };
    const stopped = transitionStage(planning, "planning", { subStatus: "failed", resumableFromStage: "intake" });
    expect(transitionStage(stopped.state, "intake").state).toEqual({ ...run, stage: "intake" });
    expect(transitionStage(planning, "planning", { subStatus: "paused", resumableFromStage: "exporting" }).ok)
      .toBe(false);
  });
});

const receipt: DeliveryReceiptRecord = {
  projectId: "p", receiptId: "first", revision: 1, target: "mp4", outcome: "succeeded",
  succeededCount: 1, failedCount: 0, reusedCount: 0, stale: false, createdAt,
};

describe("receipt revision", () => {
  it("distinguishes never delivered, version zero, and a mismatch in either direction", () => {
    expect(isDeliveryStale(2, undefined)).toBe(false);
    expect(isDeliveryStale(2, 2)).toBe(false);
    expect(isDeliveryStale(2, 0)).toBe(true);
    expect(isDeliveryStale(2, 3)).toBe(true);
    const current = { ...receipt, receiptId: "second", revision: 2, stale: true };
    expect(markReceiptsStale([receipt, current], 2)).toEqual([
      { ...receipt, stale: true }, { ...current, stale: false },
    ]);
    expect(receipt.stale).toBe(false);
    expect(current.stale).toBe(true);
  });
});

function item(clipId: string, patch: Partial<ReviewItemState> = {}): ReviewItemState {
  return { clipId, label: clipId, status: "unseen", locked: false, issues: [], updatedAt, ...patch };
}

const warning: GateBlocker = {
  id: "seam", code: "seam_anomaly", title: "接缝", message: "已修复", severity: "warning", stage: "review",
};
const blocker: GateBlocker = { ...warning, id: "bad", severity: "blocker", message: "换源失败" };

describe("AI re-review", () => {
  it("preserves locked clips even if omitted, blocked or targeted repeatedly by the AI", () => {
    const locked = item("a", { status: "blocked", locked: true, issues: [blocker], startSec: 1.5 });
    const omitted = item("c", { status: "locked", locked: true });
    const before = [locked, item("b"), omitted, item("d")];
    const replacement = item("b", { label: "second pass" });
    const addition = item("e", { score: 0 });
    const merged = mergeAiRereviewPreservingLocked(before, [
      item("a", { startSec: 4 }), item("e"), replacement, item("a", { locked: false }), addition,
    ]);
    expect(merged).toEqual({
      items: [locked, replacement, omitted, item("d"), addition],
      preservedLockedIds: ["a", "c"], updatedIds: ["b"], addedIds: ["e"],
    });
    expect(before[0]).toMatchObject({ startSec: 1.5, locked: true, issues: [blocker] });
    expect(before[1].label).toBe("b");
  });
});

describe("review queue", () => {
  it("prioritizes blockers, warnings and unseen clips, retaining source order within each group", () => {
    const items = [
      item("ok", { status: "confirmed" }), item("pending"), item("minor", { status: "edited", issues: [warning] }),
      item("locked", { locked: true, status: "locked", issues: [blocker] }),
      item("open", { issues: [warning] }), item("invalid", { status: "blocked" }),
      item("info", { status: "locked", locked: true, issues: [{ ...warning, severity: "info" }] }),
    ];
    const summary = summarizeReviewItems(items);
    expect(summary).toMatchObject({ total: 7, pending: 2, blocked: 2, confirmed: 1, edited: 1, locked: 2 });
    expect(summary.queue.map((entry) => entry.clipId)).toEqual([
      "locked", "invalid", "minor", "open", "pending", "ok", "info",
    ]);
    expect(items[0].clipId).toBe("ok");
    expect(summarizeReviewItems([])).toEqual({
      total: 0, pending: 0, blocked: 0, confirmed: 0, edited: 0, locked: 0, queue: [],
    });
  });
});

describe("delivery preflight", () => {
  it("collects clip and project issues, including a blocked status with missing details", () => {
    const info: GateBlocker = { ...warning, id: "note", severity: "info" };
    const result = evaluateDeliveryPreflight({
      reviewItems: [item("first", { locked: true, issues: [blocker, warning] }), item("second", { status: "blocked" })],
      issues: [info, { ...blocker, id: "duplicate", code: "duplicate_ending" }],
    });
    expect(result.ready).toBe(false);
    expect(result.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "seam_anomaly", targetClipIds: ["first"] }),
      expect.objectContaining({ code: "quality_redline", targetClipIds: ["second"] }),
      expect.objectContaining({ code: "duplicate_ending" }),
    ]));
    expect(result.warnings).toEqual([{ ...warning, targetClipIds: ["first"] }]);
    expect(result.checks.flatMap((check) => check.issues)).toContainEqual(info);
    expect(blocker.targetClipIds).toBeUndefined();
  });

  it("blocks an empty batch and lists every failed prerequisite for the requested target", () => {
    const result = evaluateDeliveryPreflight({
      reviewItems: [], target: "jianying", environmentReady: false, sourcesAvailable: false,
      jianyingAvailable: false, outputPathConflict: true, projectRevision: 2, expectedRevision: 0,
      cloudAuthorizationRequired: true,
    });
    expect(result.ready).toBe(false);
    expect(result.blockers.map((issue) => issue.code).sort()).toEqual([
      "cloud_authorization_unconfirmed", "environment_missing", "jianying_unavailable", "no_clips",
      "output_path_conflict", "revision_stale", "source_missing",
    ]);
    expect(result.checks.filter((check) => check.status === "blocker")).toHaveLength(7);
  });

  it("allows offline MP4 with warnings and no Jianying or cloud access", () => {
    const result = evaluateDeliveryPreflight({
      reviewItems: [item("a", { issues: [warning] })], target: "mp4", environmentReady: true,
      jianyingAvailable: false, cloudAuthorizationConfirmed: false, projectRevision: 2, expectedRevision: 2,
    });
    expect(result.ready).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "运行环境", status: "pass" }),
      expect.objectContaining({ label: "成片体检", detail: "已修复", status: "warning" }),
    ]));
    expect(result.checks.map((check) => check.label)).not.toContain("剪映");
    expect(result.checks.map((check) => check.label)).not.toContain("云端授权");
  });
});

function row(no: number, patch: Partial<CutRowDto> = {}): CutRowDto {
  return {
    no, title: `切片 ${no}`, startAbsSec: 10, endAbsSec: 130, bodyDurationSec: 120, totalDurationSec: 120,
    outroId: null, outroFileName: null, outroDurationSec: 0, startEpisodeNum: 1, startLocalSec: 10,
    endEpisodeNum: 1, endLocalSec: 130, openText: `开头${no}`, endText: `结尾${no}`, startAnchorId: null,
    endAnchorId: null, postSpeechGapSec: 0.4, startLeadSec: 0.1, audioCheckOk: true, audioNote: "",
    ...patch,
  };
}

function series(rows = [row(1)]): CutPlanSessionDto {
  return {
    sessionId: "p", dramaTitle: "短剧", createdAt, episodesDir: "episodes", templatePngPath: null,
    outrosDir: null, draftName: "短剧", clipCountTarget: 10, minDurationSec: 90, maxDurationSec: 180,
    plannerUsed: "local_rules", subtitleSource: "audio_only", overlay: null, anchors: [], rows,
    inspection: {
      episodesDir: "episodes", dramaTitle: "短剧", totalDurationSec: 300, dominantWidth: 720, dominantHeight: 1280,
      dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [],
      episodes: [{ episodeNum: 1, fileName: "1.mp4", filePath: "episodes/1.mp4", durationSec: 300,
        absStartSec: 0, width: 720, height: 1280, fps: 30, hasAudio: true }],
    },
    validation: {
      passed: true, clipCount: rows.length, minTotalSec: 120, maxTotalSec: 120, uniqueOpenings: rows.length,
      uniqueEndings: rows.length, maxOpeningReuse: 1, peakSecondCoverage: 1, audioPassCount: rows.length,
      violations: [], warnings: [],
    },
  };
}

describe("series snapshot", () => {
  it("projects real rows with absolute times, boundary scores and distinct review decisions", () => {
    const session = series([
      row(1, { openScore: 0, endScore: 8, openReason: "冲突" }),
      row(2, { origin: "user_edited", endScore: 9 }),
      row(3, { locked: true, openScore: Number.NaN }), row(4),
    ]);
    const snapshot = projectSeriesSnapshot({ session, projectRevision: 4, confirmedClipNos: [4], updatedAt });
    expect(snapshot.project).toMatchObject({
      projectId: "p", workflowType: "series", title: "短剧", sourcePath: "episodes",
      clipCount: 4, lockedCount: 1, revision: 4, updatedAt,
    });
    expect(snapshot.run).toMatchObject({ projectId: "p", stage: "review", subStatus: "active" });
    expect(snapshot.step).toBe(2);
    expect(snapshot.reviewItems).toMatchObject([
      { clipId: "p:1", status: "unseen", label: "切片 1", startSec: 10, endSec: 130, score: 4, rationale: "冲突" },
      { status: "edited", score: 9 }, { status: "locked", locked: true }, { status: "confirmed" },
    ]);
    expect(snapshot.reviewItems[2].score).toBeUndefined();
    expect(snapshot.reviewSummary).toMatchObject({ pending: 1, confirmed: 1, edited: 1, locked: 1 });
    expect(snapshot.preflight.ready).toBe(true);
    expect(snapshot.preflight.warnings[0].code).toBe("quality_unchecked");
    expect(snapshot.receipts).toEqual([]);
    expect(snapshot.hasStaleDelivery).toBe(false);
  });
});

function mashupClip(no: number, patch: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no, title: `混剪 ${no}`, orientation: "portrait", targetWidth: 720, targetHeight: 1280,
    segments: [{ sourceId: "s1", fileName: "1.mp4", filePath: "sources/1.mp4", role: "body",
      trimStartSec: 20, trimEndSec: 150, durationSec: 130, sourceWidth: 720, sourceHeight: 1280, gainDb: 0 }],
    hookSourceId: "s1", bodySourceIds: ["s1"], outroId: null, outroFileName: null, totalDurationSec: 130,
    hookDurationSec: 0, midSpliceCount: 0, audioCheckOk: true, audioNote: "", hookText: "钩子", endText: `尾${no}`,
    dedupRecipe: {
      speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 0, eqSaturation: 0,
      filmGrainStrength: 0, addTransitionWhoosh: false, horizontalFlip: false, seed: 1,
    },
    originality: { totalScore: 91, level: "high", breakdown: [], warnings: [] },
    ...patch,
  };
}

function mashup(clips = [mashupClip(1)]): MashupPlanSessionDto {
  return {
    sessionId: "m", createdAt, dramaTitle: "混剪", revision: 5, workflowKind: "mashup",
    sourcesDir: "sources", outrosDir: null, draftName: "混剪", depthMode: "deep_remix",
    orientationMode: "auto_group", targetClipCount: 6, minDurationSec: 120, maxDurationSec: 240,
    plannerUsed: "local_rules", splicePoints: [], outros: [], clips, orientationGroups: [],
    sources: [{
      id: "s1", fileName: "1.mp4", filePath: "sources/1.mp4", fileSizeBytes: 1024, durationSec: 300,
      width: 720, height: 1280, fps: 30, bitrateKbps: 2000, hasAudio: true, loudnessLufs: null, truePeakDb: null,
      isDuplicateOfId: null, activeCrop: null, effectiveOrientation: "portrait", qualityScore: 90,
      qualityTier: "high", hookEndSec: 10, hookConfidence: 1, hasDistinctHook: true, hookText: "钩子",
      ctaTrimStartSec: 300, ctaDetected: false, ctaText: "", bodyStartSec: 10, bodyEndSec: 300,
      usableBodySec: 290, isLongCompilation: false,
    }],
    validation: {
      passed: true, clipCount: clips.length, uniqueCombos: clips.length, uniqueEndings: clips.length,
      duplicateSourcesSkipped: 0, blackBarSourcesFixed: 0, ctaStrippedCount: 0, avgOriginalityScore: 91,
      audioPassCount: clips.length, violations: [], warnings: [],
    },
  };
}

describe("mashup snapshot", () => {
  it("uses the loaded revision over an obsolete caller value for gates and receipts", () => {
    const snapshot = projectMashupSnapshot({
      session: mashup(), projectRevision: 4, expectedRevision: 4,
      receipts: [{ ...receipt, projectId: "m", revision: 4 }],
    });
    expect(snapshot.project.revision).toBe(5);
    expect(snapshot.hasStaleDelivery).toBe(true);
    expect(snapshot.run).toMatchObject({ stage: "review", subStatus: "blocked", errorCode: "revision_stale" });
  });

  it("projects the output timeline and keeps locked seam failures visible for review", () => {
    const session = mashup([mashupClip(1), mashupClip(2, {
      locked: true, whyThisCombo: "正片接力", aiScore: 0,
      health: {
        status: "blocked", score: 35, checkedAt: updatedAt, repairedCount: 0, blockedReasons: ["换源失败"], warnings: [],
        checks: [{ gate: "splice_continuity", status: "blocked", label: "换源", message: "换源失败" }],
      },
    })]);
    const snapshot = projectMashupSnapshot({ session });
    expect(snapshot.project).toMatchObject({
      projectId: "m", title: "混剪", workflowType: "mashup", revision: 5, sourcePath: "sources", lockedCount: 1,
    });
    expect(snapshot.reviewSummary.queue[0]).toMatchObject({
      clipId: "m:2", status: "blocked", locked: true, sourceRef: "s1", startSec: 0, endSec: 130,
      score: 0, rationale: "正片接力", updatedAt,
    });
    expect(snapshot.preflight.blockers).toMatchObject([
      { code: "seam_anomaly", message: "换源失败", targetClipIds: ["m:2"] },
    ]);
    expect(snapshot.run).toMatchObject({ stage: "review", subStatus: "blocked", errorCode: "seam_anomaly" });
    expect(snapshot.step).toBe(2);
  });
});

describe("project gates", () => {
  it("checks only selected MP4 clips while retaining whole-project review counts and hard rules", () => {
    const session = series([row(1), row(2, {
      health: { status: "blocked", checks: [], score: 0, checkedAt: updatedAt, repairedCount: 0,
        warnings: [], blockedReasons: ["尾帧异常"] },
    })]);
    const input = { session, target: "mp4", selectedClipNos: [1] } as const;
    const subset = projectSeriesSnapshot(input);
    expect(subset.reviewSummary.blocked).toBe(1);
    expect(subset.preflight.ready).toBe(true);
    expect(projectSeriesSnapshot({ ...input, target: "jianying" }).preflight.ready).toBe(false);
    expect(projectSeriesSnapshot({ ...input, selectedClipNos: [] }).preflight.blockers[0].code).toBe("no_clips");
    expect(projectSeriesSnapshot({ ...input, selectedClipNos: [1, 8] }).preflight.blockers[0].code).toBe("revision_stale");
    session.validation.uniqueEndings = 1;
    expect(projectSeriesSnapshot(input).preflight.blockers[0].code).toBe("duplicate_ending");
  });

  it("honors hard plan limits even when a legacy summary says passed", () => {
    const session = series([row(1), row(2), row(3)]);
    session.validation.maxOpeningReuse = 3;
    session.validation.uniqueEndings = 2;
    session.validation.warnings = ["局部覆盖偏高"];
    const { preflight, run } = projectSeriesSnapshot({ session, reviewComplete: true });
    expect(preflight.blockers.map((issue) => issue.code).sort()).toEqual(["duplicate_ending", "duplicate_opening"]);
    expect(preflight.warnings.map((issue) => issue.message)).toContain("局部覆盖偏高");
    expect(run.stage).toBe("review");
    session.validation.maxOpeningReuse = 2;
    session.validation.uniqueEndings = 3;
    const ready = projectSeriesSnapshot({ session, reviewComplete: true });
    expect(ready.run.stage).toBe("ready_to_deliver");
    expect(ready.step).toBe(3);
  });

  it("respects mashup plan violations, validation flags, and measured environment failures", () => {
    const session = mashup();
    session.validation.violations = ["时长不足"];
    expect(projectMashupSnapshot({ session }).preflight.blockers[0].message).toBe("时长不足");
    session.validation.violations = [];
    session.validation.passed = false;
    expect(projectMashupSnapshot({ session }).preflight.ready).toBe(false);
    session.validation.passed = true;
    const snapshot = projectMashupSnapshot({ session, env: { ffmpegAvailable: true, ffprobeAvailable: false } });
    expect(snapshot.run).toMatchObject({ errorCode: "environment_missing", subStatus: "blocked" });
  });

  it("retains warning and blocker evidence from legacy health summaries", () => {
    const session = mashup([mashupClip(1, {
      health: { status: "blocked", checks: [], score: 35, checkedAt: updatedAt, repairedCount: 0,
        warnings: ["有响度差"], blockedReasons: ["缺失正片"] },
    }), mashupClip(2, { audioCheckStatus: "unverified", audioNote: "静音未验证" })]);
    const { preflight } = projectMashupSnapshot({ session });
    expect(preflight.blockers).toMatchObject([{ message: "缺失正片", targetClipIds: ["m:1"] }]);
    expect(preflight.warnings.map((issue) => issue.message)).toEqual(expect.arrayContaining(["有响度差", "静音未验证"]));
  });
});

function job(patch: Partial<BackgroundJobDto> = {}): BackgroundJobDto {
  return {
    jobId: "j", kind: "generate_plan", status: "running", dramaTitle: "短剧", episodesDir: "episodes",
    stage: "plan", percent: 45, message: "排片中", createdAt, elapsedMs: 700, ...patch,
  };
}

describe("workflow activity", () => {
  it("uses the job checkpoint time when a new export starts on an older session", () => {
    const jobs = [job({ kind: "export_mp4", sessionId: "p", createdAt: updatedAt, elapsedMs: 1250 })];
    const snapshot = projectSeriesSnapshot({ session: series(), jobs });
    expect(snapshot.project.updatedAt).toBe(createdAt);
    expect(snapshot.run).toMatchObject({ startedAt: updatedAt, updatedAt: "2026-12-26T09:00:01.250Z" });
  });

  it("keeps idle, intake, probe and planning distinct without using the legacy UI step", () => {
    expect(projectSeriesSnapshot({ session: null }).run.stage).toBe("idle");
    const source = { session: null, episodesDir: "episodes", customDramaTitle: "新剧" };
    expect(projectSeriesSnapshot(source).run.stage).toBe("intake");
    expect(projectSeriesSnapshot({ ...source, inspecting: true }).run.stage).toBe("inspecting");
    const projected = projectSeriesSnapshot({ ...source, jobs: [job({ kind: "mashup_plan" }), job()] });
    expect(projected.project).toMatchObject({ workflowType: "series", sourcePath: "episodes", title: "新剧" });
    expect(projected.run).toMatchObject({
      runId: "j", stage: "planning", subStatus: "active", progress: 45, stageLabel: "排片中", startedAt: createdAt,
    });
    expect(projected.step).toBe(1);
    expect(projectSeriesSnapshot({ ...source, progress: { stage: "probe", percent: 5, message: "探测" } }).run.stage)
      .toBe("inspecting");
  });

  it("detaches rows and delivery from the old directory during intake", () => {
    const snapshot = projectSeriesSnapshot({ session: series(), episodesDir: "new", inspecting: true, receipts: [receipt] });
    expect(snapshot.run.stage).toBe("inspecting");
    expect(snapshot.project.sourcePath).toBe("new");
    expect(snapshot.reviewItems).toEqual([]);
    expect(snapshot.receipts).toEqual([]);
  });

  it("keeps the same Windows folder attached across equivalent path spellings", () => {
    const session = { ...series(), episodesDir: "D:\\Drama\\Episodes" };
    const snapshot = projectSeriesSnapshot({ session, episodesDir: "d:/drama/episodes/" });
    expect(snapshot.project.projectId).toBe("p");
    expect(snapshot.reviewItems).toHaveLength(1);
    const planning = projectSeriesSnapshot({
      session: null, episodesDir: "d:/drama/episodes/", jobs: [job({ episodesDir: session.episodesDir })],
    });
    expect(planning.run.stage).toBe("planning");
  });

  it.each([
    ["queued", "active"], ["running", "active"], ["failed", "failed"],
    ["cancelled", "cancelled"], ["interrupted", "resumable"],
  ] as const)("scopes a %s MP4 job to the matching workflow and session", (status, subStatus) => {
    const current = job({
      kind: "mashup_mp4", stage: "mp4", status, sessionId: "m", canRetry: true, error: "渲染中断",
    });
    const snapshot = projectMashupSnapshot({
      session: mashup(), foregroundJobId: "other",
      jobs: [{ ...current, jobId: "other", sessionId: "other" }, job({ kind: "export_mp4", sessionId: "m" }), current],
    });
    expect(snapshot.run).toMatchObject({ runId: "j", stage: "exporting", subStatus, progress: 45 });
    expect(snapshot.step).toBe(3);
    if (subStatus === "failed" || subStatus === "resumable") {
      expect(snapshot.run).toMatchObject({
        errorCode: "task_failed_recoverable", errorMessage: "渲染中断", resumableFromStage: "exporting",
      });
    } else {
      expect(snapshot.run.errorCode).toBeUndefined();
    }
  });

  it("projects the existing rerun and direct draft export flags", () => {
    expect(projectSeriesSnapshot({ session: series(), rerunningSeriesAi: true }).run.stage).toBe("planning");
    expect(projectMashupSnapshot({ session: mashup(), rerunningAi: true }).run.stage).toBe("planning");
    expect(projectMashupSnapshot({ session: mashup(), exporting: true }).run.stage).toBe("exporting");
  });
});

describe("project receipts", () => {
  const mp4Result: ExportMp4ResultDto = {
    outputDir: "out", exportedFiles: [{ clipNo: 1, filePath: "out/1.mp4", durationSec: 120, reused: true }],
  };
  const draftResult: ExportJianyingDraftResultDto = {
    draftName: "成片", draftPath: "drafts/project", draftsRoot: "drafts", backedUpEncryptedPath: null, reused: true,
    timelineCount: 2, totalMinutes: 4, jianyingRunning: false, auditBundleDir: "audit",
    verify: {
      ok: true, timelineCountOk: true, idsConsistent: true, rootEqualsMain: true, allPlaintext: true,
      videoCleanNoGaps: true, audioTracksZero: true, scaleRuleOnePointZero: true, overlayCoversBodyOnly: true,
      overlayEdgeAlphaZero: true, details: [],
    },
  };

  it("counts MP4 reuse and partial failures without marking a partial batch delivered", () => {
    const snapshot = projectSeriesSnapshot({
      session: series([row(1), row(2)]),
      mp4Result: {
        ...mp4Result,
        exportedFiles: [...mp4Result.exportedFiles, { clipNo: 2, filePath: "out/2.mp4", durationSec: 120 }],
        qcSummary: { total: 2, passed: 1, warned: 0, failed: 1 },
      },
    });
    expect(snapshot.receipts).toMatchObject([{
      projectId: "p", target: "mp4", outputPath: "out", outcome: "partial",
      succeededCount: 1, failedCount: 1, reusedCount: 1, stale: false,
    }]);
    expect(snapshot.run.stage).not.toBe("delivered");
  });

  it("uses only the newest MP4 job for this session and does not assume an unknown revision is current", () => {
    const latest = job({ kind: "mashup_mp4", status: "completed", stage: "mp4", sessionId: "m", mp4Result });
    const jobs = [
      { ...latest, sessionId: "other" }, job({ ...latest, kind: "export_mp4" }),
      latest, { ...latest, jobId: "old", mp4Result: { ...mp4Result, outputDir: "old" } },
    ];
    const input = { session: mashup(), jobs };
    const current = projectMashupSnapshot({ ...input, deliveryRevision: 5 });
    expect(current.run.stage).toBe("delivered");
    expect(current.receipts).toMatchObject([{
      projectId: "m", revision: 5, target: "mp4", outputPath: "out", stale: false,
      outcome: "succeeded", succeededCount: 1, reusedCount: 1,
    }]);
    expect(projectMashupSnapshot(input).hasStaleDelivery).toBe(true);
    const busy = projectMashupSnapshot({ ...input, jobs: [job({ ...latest, status: "running" }), ...jobs] });
    expect(busy.run.stage).toBe("exporting");
    expect(busy.receipts).toEqual([]);
  });

  it("separates draft verification from the attached audit bundle and the requested delivery target", () => {
    const input = { session: mashup(), draftResult, deliveryRevision: 5 };
    const success = projectMashupSnapshot(input);
    expect(success.run.stage).toBe("delivered");
    expect(success.receipts).toMatchObject([
      { target: "jianying", succeededCount: 2, reusedCount: 2, outputPath: "drafts/project", outcome: "succeeded" },
      { target: "audit_bundle", outputPath: "audit", outcome: "succeeded" },
    ]);
    expect(projectMashupSnapshot({ ...input, target: "mp4" }).run.stage).not.toBe("delivered");
    const failed = projectMashupSnapshot({
      ...input, draftResult: { ...draftResult, verify: { ...draftResult.verify, ok: false } },
    });
    expect(failed.receipts[0]).toMatchObject({ outcome: "failed", failedCount: 2, reusedCount: 0 });
    expect(failed.run.stage).not.toBe("delivered");
  });

  it("does not hide a delivered draft behind an unrelated failed MP4 job", () => {
    const failed = job({
      sessionId: "p", kind: "export_mp4", stage: "mp4", status: "failed", error: "失败", canRetry: false,
    });
    const input = { session: series(), draftResult, jobs: [failed] };
    const draft = projectSeriesSnapshot({ ...input, target: "jianying" });
    expect(draft.run).toMatchObject({ stage: "delivered", subStatus: "active" });
    const mp4 = projectSeriesSnapshot({ ...input, target: "mp4" });
    expect(mp4.run).toMatchObject({ stage: "exporting", subStatus: "failed", errorCode: "task_failed" });
    expect(mp4.run.resumableFromStage).toBeUndefined();
  });

  it("selects only this project's receipts and never upgrades an old export to the edited revision", () => {
    const snapshot = projectSeriesSnapshot({
      session: series(), projectRevision: 2, expectedRevision: 2,
      receipts: [{ ...receipt, projectId: "elsewhere", revision: 2 }, receipt],
    });
    expect(snapshot.receipts).toEqual([{ ...receipt, stale: true }]);
    expect(snapshot.project.deliveryRevision).toBe(1);
    expect(snapshot.hasStaleDelivery).toBe(true);
    expect(snapshot.run.stage).toBe("review");
    expect(snapshot.preflight.ready).toBe(true);
    expect(receipt.stale).toBe(false);
    const current = projectSeriesSnapshot({ session: series(), projectRevision: 1, receipts: [receipt] });
    expect(current.run.stage).toBe("delivered");
    expect(current.step).toBe(3);
    expect(current.hasStaleDelivery).toBe(false);
  });
});
