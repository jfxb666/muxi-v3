import { describe, expect, it } from "vitest";
import { buildEnvCheckReport, cliState, libraryState, renderEnvCheckReport, type LibraryFacts } from "../src/shared/env-check";

const goodLibrary: LibraryFacts = {
  scanned: 3,
  total: 3,
  ok: true,
  unreadable: 0,
  unknownSource: 0,
  nonJianying: 0,
  unsupportedVersion: 0,
  writeGuardRefused: 0,
  compatibleSeeds: 1,
};

const base = {
  capcutVersion: "0.36.0",
  expectedCapcutVersion: "0.36.0",
  draftsDirExists: true,
  library: goodLibrary,
  ffmpegVersion: "ffmpeg version 9.0.1-essentials",
};

describe("环境自检（§26.40）", () => {
  it("三项都合格才说能跑真机剪映——否则就是骗人", () => {
    const report = buildEnvCheckReport(base);
    expect(report.state).toBe("ready");
    expect(report.canDeliverJianying).toBe(true);
    expect(report.headline).toContain("可以跑真机剪映交付");
  });

  it("CLI 版本不一致必须挡住，并说出要求的是哪个版本", () => {
    const item = cliState("0.30.0", "0.36.0");
    expect(item.state).toBe("blocked");
    expect(item.detail).toContain("0.36.0");
    expect(item.action).not.toBeNull();
  });

  it("库里没有 5.9.x 种子时，动作是「造种子或换库」而不是笼统的「整理草稿库」", () => {
    const facts: LibraryFacts = { ...goodLibrary, ok: false, compatibleSeeds: 0, unsupportedVersion: 2 };
    const item = libraryState(true, facts);
    expect(item.state).toBe("blocked");
    expect(item.detail).toContain("2 个不是 5.9.x");
    expect(item.detail).toContain("没有 5.9.x 种子");
    expect(item.action).toContain("5.9.x");
    expect(item.action).not.toContain("挪出");
  });

  it("目录不存在与「目录在但体检失败」是两件事：前者 blocked，后者 unknown", () => {
    expect(libraryState(false, null).state).toBe("blocked");
    expect(libraryState(true, null).state).toBe("unknown");
  });

  it("任何一项 unknown 都不报好消息", () => {
    const report = buildEnvCheckReport({ ...base, library: null });
    expect(report.state).toBe("unknown");
    expect(report.canDeliverJianying).toBe(false);
    expect(report.headline).toContain("还不能确定");
  });

  it("blocked 优先于 unknown，并把不合格项列在结论里", () => {
    const report = buildEnvCheckReport({ ...base, capcutVersion: null, library: null });
    expect(report.state).toBe("blocked");
    expect(report.headline).toContain("capcut-cli");
    expect(report.headline).not.toContain("草稿库");
  });

  it("终端输出里每项都有一行，动作只跟在不合格项后面", () => {
    const text = renderEnvCheckReport(buildEnvCheckReport({ ...base, ffmpegVersion: null }));
    expect(text).toContain("结论：");
    expect(text).toContain("BLOCK FFmpeg");
    expect(text).toContain("下一步：");
    expect(text).toContain("OK    capcut-cli");
    // 合格项后面不该跟着「下一步」
    const lines = text.split("\n");
    const cliIndex = lines.findIndex((line) => line.includes("capcut-cli"));
    expect(lines[cliIndex + 1] ?? "").not.toContain("下一步");
  });
});
