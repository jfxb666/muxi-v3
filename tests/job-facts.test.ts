import { describe, expect, it } from "vitest";
import { draftDirPath, errorDetailsOf, manifestOf, mp4OutputPath } from "../src/shared/job-facts";

describe("任务 facts 的统一读取口", () => {
  it("成片路径与草稿目录只认非空字符串", () => {
    expect(mp4OutputPath({ facts: { outputPath: "D:\\out\\final.mp4" } })).toBe("D:\\out\\final.mp4");
    expect(mp4OutputPath({ facts: { outputPath: "" } })).toBeNull();
    expect(mp4OutputPath({ facts: { outputPath: 42 } })).toBeNull();
    expect(draftDirPath({ facts: { draftPath: "/d/MUXI-1" } })).toBe("/d/MUXI-1");
  });

  it("没有 facts / facts 不是对象 / 是数组都当没有", () => {
    expect(mp4OutputPath({})).toBeNull();
    expect(mp4OutputPath(null)).toBeNull();
    expect(mp4OutputPath({ facts: [] })).toBeNull();
    expect(mp4OutputPath({ facts: "text" })).toBeNull();
  });

  it("失败细节只认对象", () => {
    expect(errorDetailsOf({ facts: { errorDetails: { segmentIndex: 2 } } })?.segmentIndex).toBe(2);
    expect(errorDetailsOf({ facts: { errorDetails: "x" } })).toBeNull();
    expect(errorDetailsOf({ facts: {} })).toBeNull();
  });

  it("清单原文原样交出，解析留给调用方", () => {
    const manifest = { segments: [{ index: 0 }] };
    expect(manifestOf({ facts: { manifest } })).toBe(manifest);
    expect(manifestOf({ facts: {} })).toBeNull();
  });
});
