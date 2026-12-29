import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BatchHealthBanner, ClipHealthBadge } from "../../src/renderer/src/components/ClipHealthBadge";
import { getMashupReviewAvailability } from "../../src/renderer/src/hooks/useMashupWorkflow";
import { MashupReviewToolbar } from "../../src/renderer/src/components/MashupReviewToolbar";
import { MashupClipCard } from "../../src/renderer/src/components/MashupClipCard";
import type { ClipHealthReportDto, CutPlanSessionDto, CutRowDto, MashupClipDto, MashupPlanSessionDto } from "@shared/duanju-ipc";
import {
  buildReviewTriage, filterAndSortReviewItems, ReviewTriageBar, selectReviewItems,
} from "../../src/renderer/src/components/ReviewTriageBar";

const createdAt = "2026-12-26T08:00:00Z";
const noop = () => undefined;

function buttonFor(html: string, label: string) {
  const button = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)?.find(value => value.includes(label));
  if (!button) throw new Error(`缺少按钮 ${label}`);
  return button;
}

function expectDisabled(html: string, label: string, reason: string) {
  const button = buttonFor(html, label);
  expect(button).toContain('disabled=""');
  expect(button).toContain(`title="${reason}"`);
  const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  expect(html).toContain(`id="${id}"`);
  expect(html).toContain(`>${reason}<`);
}

function health(status: ClipHealthReportDto["status"]): ClipHealthReportDto {
  return {
    status, checkedAt: createdAt, score: 85, checks: [], warnings: [], blockedReasons: [],
    repairedCount: status === "repaired_warn" ? 1 : 0,
  };
}

function row(no: number, patch: Partial<CutRowDto> = {}): CutRowDto {
  return {
    no, title: `短剧 ${no}`, startAbsSec: 0, endAbsSec: 120, bodyDurationSec: 120, totalDurationSec: 120,
    outroId: null, outroFileName: null, outroDurationSec: 0, startEpisodeNum: 1, startLocalSec: 0,
    endEpisodeNum: 1, endLocalSec: 120, openText: `开头${no}`, endText: `结尾${no}`, startAnchorId: null,
    endAnchorId: null, postSpeechGapSec: 0.4, startLeadSec: 0.1, audioCheckOk: true, audioNote: "",
    health: health("pass"), ...patch,
  };
}

function series(rows: CutRowDto[], violations: string[] = []): CutPlanSessionDto {
  return {
    sessionId: "s", createdAt, dramaTitle: "短剧", episodesDir: "episodes", templatePngPath: null,
    outrosDir: null, draftName: "短剧", clipCountTarget: rows.length, minDurationSec: 90, maxDurationSec: 180,
    plannerUsed: "local_rules", subtitleSource: "audio_only", overlay: null, anchors: [], rows,
    inspection: {
      episodesDir: "episodes", dramaTitle: "短剧", totalDurationSec: 300, dominantWidth: 720, dominantHeight: 1280,
      dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [], episodes: [],
    },
    validation: {
      passed: !violations.length, clipCount: rows.length, minTotalSec: 120, maxTotalSec: 120, uniqueOpenings: rows.length,
      uniqueEndings: rows.length, maxOpeningReuse: 1, peakSecondCoverage: 1, audioPassCount: rows.length,
      violations, warnings: [],
    },
  };
}

function clip(no: number, patch: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no, title: `混剪 ${no}`, orientation: "portrait", targetWidth: 720, targetHeight: 1280,
    segments: [], hookSourceId: "s1", bodySourceIds: ["s1"], outroId: null, outroFileName: null,
    totalDurationSec: 130, hookDurationSec: 0, midSpliceCount: 0, audioCheckOk: true, audioNote: "",
    hookText: "前贴", endText: `尾${no}`, durationCompliant: true, audioCheckStatus: "pass",
    dedupRecipe: {
      speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 0, eqSaturation: 0,
      filmGrainStrength: 0, addTransitionWhoosh: false, horizontalFlip: false, seed: 1,
    },
    originality: { totalScore: 91, level: "high", breakdown: [], warnings: [] },
    health: health("pass"), ...patch,
  };
}

function mashup(clips: MashupClipDto[], violations: string[] = []): MashupPlanSessionDto {
  return {
    sessionId: "m", createdAt, dramaTitle: "混剪", revision: 0, workflowKind: "mashup",
    sourcesDir: "sources", outrosDir: null, draftName: "混剪", depthMode: "deep_remix",
    orientationMode: "auto_group", targetClipCount: clips.length, minDurationSec: 120, maxDurationSec: 240,
    plannerUsed: "local_rules", splicePoints: [], outros: [], clips, orientationGroups: [], sources: [],
    validation: {
      passed: !violations.length, clipCount: clips.length, uniqueCombos: clips.length, uniqueEndings: clips.length,
      duplicateSourcesSkipped: 0, blackBarSourcesFixed: 0, ctaStrippedCount: 0, avgOriginalityScore: 91,
      audioPassCount: clips.length, violations, warnings: [],
    },
  };
}

describe("混剪审片", () => {
  it("识别复用开头的条号列表，忽略台词和诊断说明中出现的数字", () => {
    const session = mashup([clip(2), clip(5), clip(8), clip(14), clip(23)], [
      "开头 s1@25 被复用 3 次（第 2、8、14 条），超过同开头复用上限",
      "开头「在第 5 条街」复用了 3 次（上限 2 次）",
      "第 14 条健康体检未通过（blocked）：诊断记录在第 23 条",
    ]);
    const { items } = buildReviewTriage(session);
    expect(filterAndSortReviewItems(items, "blocked").map(item => item.no)).toEqual([2, 8, 14]);
  });

  it("可聚焦的卡片在会话写入时暂停播放、编辑、锁定和修复，支持查看硬规则证据", () => {
    const reason = "批量逐条更新正在进行，请等待完成后再操作。";
    const current = clip(8, { health: health("blocked") });
    const done = async () => undefined;
    const html = renderToStaticMarkup(createElement(MashupClipCard, {
      session: mashup([current]), clip: current, locked: false, repairing: false, sessionMutationBusy: true,
      busyReason: reason, isFocused: true, expanded: false, violation: "第 8 条出现重复组合",
      preview: { onPreviewAudio: done, onPreviewVideo: done, loadingVideoPreview: false },
      onFocus: noop, onRepair: noop, toggleLockClip: noop, toggleExpand: noop, runUpdateClip: async () => true,
      children: null,
    }));
    expect(html).toContain('id="muxi-mashup-card-8"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain("第 8 条出现重复组合");
    for (const label of ["看前贴衔接", "听音频", "锁定", "一键修复", "删除第 8 条"]) {
      expectDisabled(html, label, reason);
    }
    expect(buttonFor(html, "精修与备选结尾")).not.toContain("disabled=");
  });

  it("工具栏补齐名称和悬停说明，键盘顺序不变，写入时仍可搜索、展开", () => {
    const reason = "批量逐条更新正在进行，请等待完成后再操作。";
    const toolbar = (busy: boolean) => renderToStaticMarkup(createElement(MashupReviewToolbar, {
      session: mashup([clip(1), clip(2, { audioCheckStatus: undefined })]),
      batchBusy: false, batchProgress: null, sessionMutationBusy: busy, busyReason: busy ? reason : undefined,
      expandedClipNos: [], lockedClipNos: [2], unlockedCount: 1, visibleCount: 1, searchQuery: "",
      filterMode: "pending", hasBatchUpdate: true, onRunBatchPatch: async () => undefined,
      onToggleExpandAll: noop, onToggleLockAll: noop, onSearchChange: noop, onFilterModeChange: noop,
    }));
    const html = toolbar(false);
    const labels = ["全批开启抽帧、闪白与标题", "统一配乐", "全部展开", "全锁"];
    let previous = -1;
    for (const label of labels) {
      const button = buttonFor(html, label);
      expect(button).toContain(`aria-label="${label}`);
      expect(button).toContain('title="');
      expect(html.indexOf(button)).toBeGreaterThan(previous);
      previous = html.indexOf(button);
    }
    expect(html).not.toMatch(/tabindex="[1-9]/i);
    expect(html).toContain("需关注 (1)");
    const busy = toolbar(true);
    expectDisabled(busy, "统一配乐", reason);
    expectDisabled(busy, "全锁", reason);
    expect(buttonFor(busy, "全部展开")).not.toContain("disabled=");
    expect(busy.match(/<input[^>]*type="search"[^>]*>/)?.[0]).not.toContain("disabled=");
  });

  it("会话写入优先说明等待原因，全部锁定仅限制重审和修复，解锁后恢复", () => {
    const locked = { total: 3, unlockedCount: 0 };
    const busy = getMashupReviewAvailability({ ...locked, mutationLabel: "批量逐条更新" });
    expect(busy.busyReason).toBe("批量逐条更新正在进行，请等待完成后再操作。");
    expect(busy.rerunReason).toBe(busy.busyReason);
    expect(getMashupReviewAvailability({ ...locked, rerunningAi: true }).busyReason).toContain("AI 重审");
    expect(getMashupReviewAvailability(locked).busyReason).toBeUndefined();
    expect(getMashupReviewAvailability(locked).rerunReason).toContain("请先解锁");
    expect(getMashupReviewAvailability({ ...locked, unlockedCount: 1 }).rerunReason).toBeUndefined();
    expect(getMashupReviewAvailability({ total: 0, unlockedCount: 0 }).rerunReason).toContain("先生成");
  });

  it("锁定项保留体检结论，批量按钮仅计可复检项，禁用原因关联可见提示", () => {
    const reason = "请先解锁这条成片再修复或复检。";
    const html = renderToStaticMarkup(createElement(ClipHealthBadge, {
      health: health("blocked"), onRepair: noop, disabledReason: reason,
    }));
    expect(html).toContain("已拦截");
    expectDisabled(html, "一键修复", reason);
    const batch = (repairableCount: number) => renderToStaticMarkup(createElement(BatchHealthBanner, {
      uncheckedCount: 3, onRepairAll: noop, repairableCount,
    }));
    expect(batch(1)).toContain("复检未锁定项 (1)");
    expectDisabled(batch(0), "复检未锁定项", "待复检成片均已锁定，请先解锁。");
  });

  it("旧音频、未验证、失败、布尔冲突和时长提醒均需关注，硬规则按原条号拦截", () => {
    const session = mashup([
      clip(11), clip(6, { audioCheckStatus: undefined }), clip(7, { audioCheckStatus: "unverified" }),
      clip(2, { audioCheckStatus: "failed" }), clip(9, { audioCheckOk: false }),
      clip(14, { durationCompliant: false }), clip(3, { locked: true }), clip(8),
    ], ["第 8、3 条结尾重复/冲突", "无法定位到单条的批次违规"]);
    const { items } = buildReviewTriage(session);
    expect(items.filter(item => item.attention).map(item => item.no)).toEqual([6, 7, 2, 9, 14]);
    expect(filterAndSortReviewItems(items, "blocked").map(item => item.no)).toEqual([3, 8]);
    expect(filterAndSortReviewItems(items, "pending").map(item => item.no)).toEqual([3, 8, 6, 7, 2, 9, 14]);
    expect(filterAndSortReviewItems(items).map(item => session.clips[item.index].no)).toEqual([3, 8, 6, 7, 2, 9, 14, 11]);
  });
});

describe("短剧审片", () => {
  it("旧会话按实际复检记录计算摘要，避免把体检结果当成整批交付许可", () => {
    const session = series([row(3), row(8, { health: undefined })], ["第 3 条总时长低于下限"]);
    const { healthSummary, pendingCount } = buildReviewTriage(session);
    expect(healthSummary).toMatchObject({ readyCount: 1, uncheckedCount: 1, avgHealthScore: 85 });
    expect(pendingCount).toBe(2);
    const html = renderToStaticMarkup(createElement(BatchHealthBanner, { summary: healthSummary }));
    expect(html).toContain("体检通过 1 条");
    expect(html).toContain("未按新规则复检 1 条");
    expect(html).toContain("是否可直接发还需核对硬规则");
  });

  it("搜索与专项筛选沿用原始条号，保留问题优先顺序", () => {
    const { items } = buildReviewTriage(series([
      row(25, { origin: "ai_selected", storyArc: "Act I" }),
      row(4, { origin: "audio_gate_repaired", openText: "Act II" }),
      row(12, { origin: "ai_selected", endText: "Act III", health: health("blocked"), locked: true }),
    ]));
    expect(selectReviewItems(items, "ai", " ACT ").map(item => item.no)).toEqual([12, 25]);
    expect(selectReviewItems(items, "unlocked", "act").map(item => item.no)).toEqual([25, 4]);
    expect(selectReviewItems(items, "gate", "").map(item => item.no)).toEqual([4]);
    expect(selectReviewItems(items, "pending", "25")).toEqual([]);
    expect(selectReviewItems(items, "pending", "12")[0].index).toBe(2);
  });

  it("定位菜单按当前队列排序，选项保留原条号与标题，版本零可见", () => {
    const { items } = buildReviewTriage(series([row(11), row(5, { health: undefined }), row(9, { health: health("blocked") })]));
    const html = renderToStaticMarkup(createElement(ReviewTriageBar, {
      items, filter: "pending", revision: 0, onFilterChange: noop, onLocateBlocker: noop, onLocateClip: noop,
    }));
    expect(html).toContain('aria-label="按条号定位成片"');
    expect(html).toContain("版本 0");
    expect(html).toMatch(/value="9".*短剧 9.*value="5".*短剧 5/);
    expect(html).not.toContain('value="11"');
  });

  it("按本地最新锁态保护重排与批量复检，忽略已删除的旧条号", () => {
    const session = series([
      row(6, { locked: true, health: undefined }), row(12, { health: health("blocked") }), row(9),
    ]);
    const review = buildReviewTriage(session, [12, 99]);
    expect(review.lockedNos).toEqual([12]);
    expect(review.unlockedCount).toBe(2);
    expect(review.repairableNos).toEqual([6]);
    expect(filterAndSortReviewItems(review.items, "locked").map(item => item.no)).toEqual([12]);
    expect(session.rows[0].locked).toBe(true);
  });

  it("按明确条号定位硬规则冲突，排序后保留原索引和同级顺序", () => {
    const session = series([row(3), row(18), row(7), row(2), row(15)], [
      "第 7/18 条重叠 90% 且首尾重复", "第 2 条起点早于第 15 条起点", "开头「第 3 条」复用了 4 次",
    ]);
    const { items } = buildReviewTriage(session);
    const blocked = filterAndSortReviewItems(items, "blocked");
    expect(blocked.map(item => item.no)).toEqual([18, 7, 2, 15]);
    expect(session.rows[blocked[0].index]).toBe(session.rows[1]);
    expect(filterAndSortReviewItems(items).map(item => session.rows[item.index].no)).toEqual([18, 7, 2, 15, 3]);
    expect(session.rows.map(row => row.no)).toEqual([3, 18, 7, 2, 15]);
  });

  it("全批计数包含未检和修复待确认，锁定不豁免阻塞", () => {
    const session = series([
      row(4, { locked: true }), row(8, { health: undefined }), row(3, { health: health("repaired_warn") }),
      row(5, { locked: true, health: health("blocked") }), row(7, { audioCheckOk: false }),
    ]);
    const { items } = buildReviewTriage(session);
    const html = renderToStaticMarkup(createElement(ReviewTriageBar, {
      items, filter: "locked", onFilterChange: noop, onLocateBlocker: noop,
    }));
    for (const label of ["全部 5", "待处理 4", "阻塞导出 1", "已修复 1", "已锁定 2"]) {
      expect(html).toContain(label);
    }
    expect(filterAndSortReviewItems(items, "pending").map(item => item.no)).toEqual([5, 8, 7, 3]);
    expect(filterAndSortReviewItems(items, "locked").map(item => item.no)).toEqual([5, 4]);
  });
});
