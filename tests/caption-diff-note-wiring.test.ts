import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const panel = readFileSync("src/renderer/src/components/DualDeliveryPanel.tsx", "utf8");

describe("改版提示带上字幕变化（§26.48）", () => {
  it("保存后同时说「已保存 vN」和字幕变化", () => {
    expect(panel).toContain("captionDiffNote(captionDiff(before, after))");
    expect(panel).toContain('(captionNote ? ` ${captionNote}` : "")');
  });

  it("spec 结构不对时静默跳过，不猜也不崩", () => {
    expect(panel).toContain("if (!Array.isArray(before) || !Array.isArray(after)) return null;");
  });
});
