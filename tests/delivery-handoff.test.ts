import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { buildHandoffText, handoffSections } from "../src/renderer/src/lib/delivery-handoff";

function job(overrides: Partial<DeliveryJobViewDto> & { target: "mp4" | "jianying" }): DeliveryJobViewDto {
  return {
    id: overrides.target === "mp4" ? "j-mp4" : "j-jy",
    projectId: "p1",
    editPlanId: "plan_x",
    status: "succeeded",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k",
    specSha256: "s",
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: null,
    progress: null,
    timings: null,
    heartbeatAt: null,
    planVersion: 3,
    planIsHead: true,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:10:00.000Z",
    ...overrides,
  } as DeliveryJobViewDto;
}

const mp4Done = job({
  target: "mp4",
  facts: { outputPath: "D:/p/renders/delivery/a.mp4" },
  checks: [
    { id: "mp4_file_exists", level: "A", status: "pass", message: "" },
    { id: "mp4_frame_source_match", level: "A", status: "pass", message: "" },
  ],
});

const jianyingDone = job({
  target: "jianying",
  facts: { draftPath: "C:/Users/x/JianyingPro/MUXI-a" },
  checks: [
    { id: "draft_path_exists", level: "B", status: "pass", message: "" },
    { id: "draft_lint", level: "B", status: "warn", message: "lint 未跑" },
  ],
});

describe("handoffSections：交接说明只写有内容的部分（§25.122）", () => {
  it("两侧都成功：给产物、检查结论和「别再重试旧版本」的提醒", () => {
    const sections = handoffSections({
      planId: "plan_abc",
      planVersion: 3,
      overall: "succeeded",
      mp4: "succeeded",
      jianying: "succeeded",
      jobs: [mp4Done, jianyingDone],
    });

    expect(sections.map((section) => section.title)).toEqual(["产物", "检查", "下一步"]);
    expect(sections[0]!.lines).toContain("成片：D:/p/renders/delivery/a.mp4");
    expect(sections[0]!.lines).toContain("剪映草稿：C:/Users/x/JianyingPro/MUXI-a");
    expect(sections[1]!.lines[0]).toBe("MP4：2 项通过");
    expect(sections[1]!.lines[1]).toBe("剪映：1 项通过、1 项提醒");
    expect(sections[2]!.lines.join("")).toContain("不要在旧版本上反复重试");
  });

  it("部分成功：点名失败的那一侧", () => {
    const sections = handoffSections({
      planId: "plan_abc",
      planVersion: 3,
      overall: "partial",
      mp4: "succeeded",
      jianying: "failed",
      jobs: [mp4Done, job({ target: "jianying", status: "failed" })],
    });

    expect(sections[0]!.lines).toHaveLength(2); // 只有成片，草稿没成功就没路径
    expect(sections[2]!.lines[0]).toContain("剪映 失败");
  });

  it("两侧都失败：指向诊断包，而不是让人反复重试", () => {
    const sections = handoffSections({
      planId: "plan_abc",
      planVersion: 1,
      overall: "failed",
      mp4: "failed",
      jianying: "failed",
      jobs: [job({ target: "mp4", status: "failed" }), job({ target: "jianying", status: "failed" })],
    });

    expect(sections.map((section) => section.title)).toEqual(["下一步"]);
    expect(sections[0]!.lines[0]).toContain("诊断包");
  });

  it("检查有未通过项时只列前三条，避免把一段错误铺满整条交接", () => {
    const broken = job({
      target: "mp4",
      facts: { outputPath: "D:/a.mp4" },
      checks: [
        { id: "c1", level: "A", status: "fail", message: "" },
        { id: "c2", level: "A", status: "fail", message: "" },
        { id: "c3", level: "A", status: "fail", message: "" },
        { id: "c4", level: "A", status: "fail", message: "" },
      ],
    });

    const sections = handoffSections({
      planId: "plan_abc",
      planVersion: 1,
      overall: "partial",
      mp4: "succeeded",
      jianying: "failed",
      jobs: [broken],
    });

    const line = sections.find((section) => section.title === "检查")!.lines[0]!;
    expect(line).toBe("MP4：4 项未通过（c1、c2、c3…）");
  });

  it("运行中：只说在跑，不给结论", () => {
    const sections = handoffSections({
      planId: "plan_abc",
      planVersion: 1,
      overall: "running",
      mp4: "running",
      jianying: "queued",
      jobs: [job({ target: "mp4", status: "running" })],
    });

    expect(sections.map((section) => section.title)).toEqual(["下一步"]);
    expect(sections[0]!.lines[0]).toContain("还在跑");
  });
});

describe("buildHandoffText", () => {
  it("用 '-' 而不是表格：粘到聊天窗口里表格会散", () => {
    const text = buildHandoffText({
      planId: "plan_abc",
      planVersion: 3,
      overall: "succeeded",
      mp4: "succeeded",
      jianying: "succeeded",
      jobs: [mp4Done, jianyingDone],
    });

    expect(text.startsWith("【交付交接】")).toBe(true);
    expect(text).toContain("产物：\n- 成片：D:/p/renders/delivery/a.mp4");
    expect(text).toContain("计划：plan_abc · v3");
    expect(text).not.toContain("|");
  });

  it("没有任何可说内容时返回空串（调用方据此不显示按钮）", () => {
    expect(
      buildHandoffText({ planId: "plan_x", planVersion: 1, overall: null, mp4: null, jianying: null, jobs: [] }),
    ).toBe("");
  });
});
