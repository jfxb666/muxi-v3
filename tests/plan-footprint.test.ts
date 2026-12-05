import { describe, expect, it } from "vitest";
import { footprintLine, footprintModel } from "../src/shared/plan-footprint";

const MB = 1024 * 1024;
const fmt = (bytes: number) => `${Math.round(bytes / MB)} MB`;

describe("一方案一草稿的足迹模型（§26.11）", () => {
  it("三条方案共用同一批素材：草稿数从 3 降到 1，省下重复的两份", () => {
    const model = footprintModel({
      plans: [
        { planId: "p1", planVersion: 1, mediaBytes: 300 * MB, mediaFiles: 3 },
        { planId: "p2", planVersion: 1, mediaBytes: 300 * MB, mediaFiles: 3 },
        { planId: "p3", planVersion: 1, mediaBytes: 300 * MB, mediaFiles: 3 },
      ],
      unionMediaBytes: 300 * MB,
      unionMediaFiles: 3,
    });
    expect(model.currentDrafts).toBe(3);
    expect(model.mergedDrafts).toBe(1);
    expect(model.savedBytes).toBe(600 * MB);
    expect(model.savedRatio).toBeCloseTo(2 / 3, 5);
    expect(model.sharingRatio).toBeCloseTo(2 / 3, 5);
  });

  it("方案之间毫无共享：合并省不到空间，也要如实说", () => {
    const model = footprintModel({
      plans: [
        { planId: "p1", planVersion: 1, mediaBytes: 100 * MB, mediaFiles: 1 },
        { planId: "p2", planVersion: 1, mediaBytes: 200 * MB, mediaFiles: 2 },
      ],
      unionMediaBytes: 300 * MB,
      unionMediaFiles: 3,
    });
    expect(model.savedBytes).toBe(0);
    expect(model.savedRatio).toBe(0);
    expect(footprintLine(model, fmt)).toContain("省不到空间");
  });

  it("只有一条方案时不制造差别：合并与否都是 1 个草稿", () => {
    const model = footprintModel({
      plans: [{ planId: "p1", planVersion: 1, mediaBytes: 50 * MB, mediaFiles: 1 }],
      unionMediaBytes: 50 * MB,
      unionMediaFiles: 1,
    });
    expect(model.savedBytes).toBe(0);
    expect(model.sharingRatio).toBe(0);
    expect(footprintLine(model, fmt)).toContain("没有差别");
  });

  it("空批次给一句人话，不是 0 字节的报表", () => {
    const model = footprintModel({ plans: [], unionMediaBytes: 0, unionMediaFiles: 0 });
    expect(model.mergedDrafts).toBe(0);
    expect(footprintLine(model, fmt)).toBe("本批次还没有可交付的方案");
  });

  it("并集大于逐条之和（脏数据）时不给负节省，比例夹在 0–1", () => {
    const model = footprintModel({
      plans: [{ planId: "p1", planVersion: 1, mediaBytes: 10 * MB, mediaFiles: 1 }],
      unionMediaBytes: 20 * MB,
      unionMediaFiles: 1,
    });
    expect(model.savedBytes).toBe(0);
    expect(model.savedRatio).toBe(0);
    expect(model.sharingRatio).toBeGreaterThanOrEqual(0);
  });
});
