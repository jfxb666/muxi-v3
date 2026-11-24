import { describe, expect, it } from "vitest";
import { buildRequestPreview } from "../src/main/ai/analysis-service";
import type { ProviderConfig } from "../src/main/ai/provider-adapter";

const provider: ProviderConfig = {
  id: "provider-1",
  displayName: "Test Vision Provider",
  baseUrl: "https://api.example.com/v1",
  defaultModel: "vision-model",
  timeoutMs: 30000,
  maxRetries: 0,
};

describe("visual evidence request preview", () => {
  it("does not include keyframes unless the user explicitly enables visual evidence", () => {
    const preview = buildRequestPreview(provider, "", 10, { visualFrameCount: 8 });
    const visual = preview.fields.find((field) => field.name === "本地关键帧图片");
    expect(visual?.included).toBe(false);
    expect(visual?.note).toBe("未授权发送图片");
  });

  it("declares the exact compressed keyframe scope and avoids a false image cost estimate", () => {
    const preview = buildRequestPreview(provider, "找冲突", 12, {
      includeVisualEvidence: true,
      visualFrameCount: 6,
      transcriptCount: 20,
      transcriptChars: 800,
    });
    const visual = preview.fields.find((field) => field.name === "本地关键帧图片");
    expect(visual?.included).toBe(true);
    expect(preview.visualFrameCount).toBe(6);
    expect(visual?.note).toContain("6 张关键帧");
    expect(visual?.note).toContain("不上传原视频");
    expect(preview.purpose).toContain("关键帧图片");
    expect(preview.estimatedCostUsdMin).toBeNull();
    expect(preview.estimatedCostUsdMax).toBeNull();
    expect(preview.costNote).toContain("以 Provider 返回的实际用量为准");
  });
  it("makes an enabled visual request with no local keyframes explicitly non-sendable", () => {
    const preview = buildRequestPreview(provider, "", 0, {
      includeVisualEvidence: true,
      visualFrameCount: 0,
    });
    const visual = preview.fields.find((field) => field.name === "本地关键帧图片");
    expect(preview.visualFrameCount).toBe(0);
    expect(visual?.included).toBe(false);
    expect(visual?.note).toContain("不会发送图片");
  });

});
