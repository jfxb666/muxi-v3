import { describe, expect, it } from "vitest";

import type { ReclaimReportDto, ReclaimRunResultDto } from "../src/shared/schemas/delivery-ipc";
import { lastReclaimLine, reclaimPrompt, reclaimSummary } from "../src/renderer/src/lib/reclaim-confirm";

function report(paths: string[], bytes = 1024): ReclaimReportDto {
  return {
    projectId: "p1",
    items: paths.map((path, index) => ({
      kind: index % 2 === 0 ? "draft" : "render",
      path,
      bytes: Math.round(bytes / paths.length),
      reason: "没有任何任务或产物引用",
    })),
    totalBytes: bytes,
    referenced: 2,
    warnings: [],
    token: "b".repeat(64),
    at: "2026-12-05T00:00:00.000Z",
  };
}

describe("清理提示", () => {
  it("没有可清理项时按钮不出现", () => {
    expect(reclaimPrompt(null, false).visible).toBe(false);
    expect(reclaimPrompt(report([]), true).visible).toBe(false);
  });

  it("第一段只说做什么，并说明还要再确认", () => {
    const prompt = reclaimPrompt(report(["/d/a", "/d/b"]), false);
    expect(prompt.armed).toBe(false);
    expect(prompt.label).toBe("清理 2 项（1.0 KB）");
    expect(prompt.detail).toContain("还需要再确认一次");
    expect(prompt.detail).toContain("没有任何任务或产物引用");
  });

  it("第二段文案改成不可撤销，并列出路径", () => {
    const prompt = reclaimPrompt(report(["/d/a", "/d/b"]), true);
    expect(prompt.armed).toBe(true);
    expect(prompt.label).toBe("确认删除 2 项（1.0 KB）");
    expect(prompt.detail).toContain("/d/a");
    expect(prompt.detail).toContain("草稿删掉后无法恢复");
  });

  it("清单超过三项时只预览前三项并给出总数", () => {
    const prompt = reclaimPrompt(report(["/d/1", "/d/2", "/d/3", "/d/4", "/d/5"]), false);
    expect(prompt.detail).toContain("/d/3");
    expect(prompt.detail).not.toContain("/d/4");
    expect(prompt.detail).toContain("共 5 项");
  });

  it("结果：全删成功只说删了几项多少字节", () => {
    const result: ReclaimRunResultDto = {
      projectId: "p1",
      removed: [
        { path: "/d/a", bytes: 1024 },
        { path: "/d/b", bytes: 1024 },
      ],
      removedBytes: 2048,
      refused: [],
      at: "2026-12-05T00:00:00.000Z",
    };
    expect(reclaimSummary(result)).toBe("已删除 2 项（2.0 KB）");
  });

  it("结果：有拒绝项时单独说，不混进删除数", () => {
    const result: ReclaimRunResultDto = {
      projectId: "p1",
      removed: [{ path: "/d/a", bytes: 1024 }],
      removedBytes: 1024,
      refused: [{ path: "/d/z", reason: "不在当前可清理清单内" }],
      at: "2026-12-05T00:00:00.000Z",
    };
    expect(reclaimSummary(result)).toBe("已删除 1 项（1.0 KB），1 项被拒绝");
  });

  it("结果：一项没删时也给出原因，不说「成功」", () => {
    const result: ReclaimRunResultDto = {
      projectId: "p1",
      removed: [],
      removedBytes: 0,
      refused: [{ path: "/d/z", reason: "不在当前可清理清单内" }],
      at: "2026-12-05T00:00:00.000Z",
    };
    expect(reclaimSummary(result)).toBe("没有删除任何项（1 项被拒绝）");
  });


  it("历史行：没有记录时不说话", () => {
    expect(lastReclaimLine([], Date.now())).toBeNull();
  });

  it("历史行：给条数、字节与相对时间", () => {
    const now = Date.parse("2026-12-05T10:00:00.000Z");
    const line = lastReclaimLine(
      [
        {
          id: "r1",
          projectId: "p1",
          requestedBy: "ops@muxi-box",
          listToken: "c".repeat(64),
          removedCount: 2,
          removedBytes: 2048,
          removed: [{ path: "/d/a", bytes: 2048 }],
          refused: [],
          createdAt: "2026-12-05T09:55:00.000Z",
        },
      ],
      now,
    );
    expect(line).toBe("上次清理 2 项 · 2.0 KB · 5 分钟前 · ops@muxi-box");
  });

  it("历史行：有被拒项时补一句，时间坏掉不编时间", () => {
    const now = Date.parse("2026-12-05T10:00:00.000Z");
    const line = lastReclaimLine(
      [
        {
          id: "r2",
          projectId: "p1",
          requestedBy: "ops@muxi-box",
          listToken: "d".repeat(64),
          removedCount: 1,
          removedBytes: 1024,
          removed: [{ path: "/d/a", bytes: 1024 }],
          refused: [{ path: "/d/z", reason: "删除失败" }],
          createdAt: "not-a-date",
        },
      ],
      now,
    );
    expect(line).toBe("上次清理 1 项 · 1.0 KB · 时间未知（1 项被拒） · ops@muxi-box");
  });

});

describe("清理范围只到草稿库", () => {
  it("第一段就说明成片不在范围内", () => {
    const report = { totalBytes: 2048, items: [{ path: "/d/a", bytes: 2048 }] } as unknown as ReclaimReportDto;
    const prompt = reclaimPrompt(report, false);
    expect(prompt.detail).toContain("只覆盖草稿库目录");
    expect(prompt.detail).toContain("成片文件（含旧版本成片）不在范围内");
  });

  it("确认那一步仍然带着范围说明", () => {
    const report = { totalBytes: 2048, items: [{ path: "/d/a", bytes: 2048 }] } as unknown as ReclaimReportDto;
    expect(reclaimPrompt(report, true).detail).toContain("只覆盖草稿库目录");
  });

  it("没有可清理项时不显示范围说明", () => {
    expect(reclaimPrompt({ totalBytes: 0, items: [] } as unknown as ReclaimReportDto, false).detail).toBe("");
  });
});
