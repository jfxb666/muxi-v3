import { describe, expect, it } from "vitest";
import type { CutPlanSessionDto, CutRowDto } from "@shared/duanju-ipc";
import { resolveSeriesRerun } from "../../src/renderer/src/hooks/useMuxiWorkflow";

function row(no: number, start: number): CutRowDto {
  return {
    no, title: `切片 ${no}`, startAbsSec: start, endAbsSec: start + 120, bodyDurationSec: 120,
    totalDurationSec: 120, outroId: null, outroFileName: null, outroDurationSec: 0,
    startEpisodeNum: 1, startLocalSec: start, endEpisodeNum: 1, endLocalSec: start + 120,
    openText: `开头 ${no}`, endText: `结尾 ${no}`, startAnchorId: null, endAnchorId: null,
    postSpeechGapSec: 0.4, startLeadSec: 0.1, audioCheckOk: true, audioNote: "",
  };
}

function rerunSession(plannerUsed: CutPlanSessionDto["plannerUsed"]): CutPlanSessionDto {
  return {
    sessionId: "B", draftName: "重排草稿", createdAt: "2026-12-28T10:00:00Z",
    dramaTitle: "短剧", episodesDir: "episodes", templatePngPath: null, outrosDir: null,
    clipCountTarget: 2, minDurationSec: 90, maxDurationSec: 180, plannerUsed,
    analysisModeUsed: plannerUsed === "local_rules" ? "local_offline" : "text_ai",
    subtitleSource: "whisper", overlay: null, anchors: [], rows: [row(1, 10), row(2, 160)],
    inspection: {
      episodesDir: "episodes", dramaTitle: "短剧", episodes: [], totalDurationSec: 300,
      dominantWidth: 720, dominantHeight: 1280, dominantFps: 30, missingEpisodes: [],
      resolutionWarnings: [], outrosDir: null, outros: [],
    },
    validation: {
      passed: true, clipCount: 2, minTotalSec: 120, maxTotalSec: 120, uniqueOpenings: 2,
      uniqueEndings: 2, maxOpeningReuse: 1, peakSecondCoverage: 1, audioPassCount: 2,
      violations: [], warnings: [],
    },
  };
}

describe("原片重排生成新会话", () => {
  it.each(["local_rules", "cloud_ai"] as const)("%s 返回时仍在 A，切换至 B 并清除旧交付提示", (planner) => {
    const session = rerunSession(planner);
    const result = resolveSeriesRerun("A", "A", { session });

    expect(result.activation).toEqual({
      session, draftNameInput: "重排草稿", draftResult: null, pendingExport: null, jianyingNotice: null,
    });
    expect(result.refreshHistory).toBe(true);
    expect(result.message).toContain("已切换至新方案");
  });

  it.each(["C", "B", undefined])("已离开 A（当前 %s），只刷新历史，保留当前会话和交付提示", (activeId) => {
    const result = resolveSeriesRerun("A", activeId, { session: rerunSession("cloud_ai") });

    expect(result.activation).toBeNull();
    expect(result.refreshHistory).toBe(true);
    expect(result.message).toBe("新重排方案已在历史记录中生成");
  });

  it("锁定行在 B 中从第 1 条改为第 2 条，保留主进程返回的内容、位置和锁定标记", () => {
    const session = rerunSession("cloud_ai");
    const locked = { ...row(1, 160), locked: true, title: "已确认的片段", audioGainDb: 3 };
    session.rows[1] = { ...locked, no: 2 };
    const result = resolveSeriesRerun("A", "A", { session });

    expect(result.activation?.session.rows[0].locked).toBeFalsy();
    expect(result.activation?.session.rows[1]).toEqual({ ...locked, no: 2 });
    expect(result.message).toContain("保留 1 条锁定项");
  });

  it.each([
    ["重排失败", new Error("模型请求超时"), "模型请求超时"],
    ["重排已取消", new Error("Error invoking remote method: Error: TASK_CANCELLED"), "保留"],
  ] as const)("%s 时保留 A 的输入和交付状态，说明原因", (status, error, detail) => {
    const result = resolveSeriesRerun("A", "A", { error });

    expect(result.activation).toBeNull();
    expect(result.refreshHistory).toBe(false);
    expect(result.message).toContain(status);
    expect(result.message).toContain(detail);
    expect(result.message).not.toContain("TASK_CANCELLED");
  });
});
