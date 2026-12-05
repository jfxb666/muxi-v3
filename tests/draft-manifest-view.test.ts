import { describe, expect, it } from "vitest";
import { manifestLines, manifestSummary, readManifest } from "../src/renderer/src/lib/draft-manifest-view";

const facts = {
  manifest: {
    segments: [
      { index: 0, assetId: "a1", relPath: "a.mp4", srcInMs: 0, srcOutMs: 2000, role: "hook" },
      { index: 1, assetId: "a1", relPath: "a.mp4", srcInMs: 4000, srcOutMs: 6000, role: "body" },
      { index: 2, assetId: "b1", relPath: "b.mp4", srcInMs: 0, srcOutMs: 3000, role: "ending" },
    ],
    overlays: [{ kind: "outro", displayName: "片尾", relPath: "outro.mp4", durationMs: 3000 }],
    captions: { mode: "burned_in", count: 3 },
  },
};

describe("交付任务里那条草稿用了哪些文件（§26.58）", () => {
  it("按文件数而不是段数概括：同一素材切两段只说一个文件", () => {
    expect(manifestSummary(readManifest(facts))).toBe("用了 2 个文件、3 段、1 条覆盖层");
  });

  it("逐段列出源码区间与角色", () => {
    const lines = manifestLines(readManifest(facts)!);
    expect(lines[0]).toContain("a.mp4");
    expect(lines[0]).toContain("0.00→2.00s");
    expect(lines[0]).toContain("hook");
    expect(lines[3]).toContain("outro");
  });

  it("没有清单返回 null，卡片不该因此空掉", () => {
    expect(readManifest(null)).toBeNull();
    expect(readManifest({})).toBeNull();
    expect(manifestSummary(null)).toBeNull();
  });

  it("清单里的路缺失写占位，不写 undefined", () => {
    const view = readManifest({ manifest: { segments: [{ srcInMs: 0, srcOutMs: 1000 }] } })!;
    expect(view.segments[0].relPath).toBe("（素材未登记路径）");
    expect(manifestSummary(view)).toContain("1 个文件");
  });

  it("空段清单说明白，而不是显示 0 个文件", () => {
    expect(manifestSummary(readManifest({ manifest: { segments: [] } }))).toBe("这条草稿没有素材清单");
  });
});

describe("卡片上能看到清单（§26.58）", () => {
  it("只对剪映侧渲染，展开才读", async () => {
    const { readFileSync } = await import("node:fs");
    const card = readFileSync("src/renderer/src/components/DeliveryJobCard.tsx", "utf8");
    expect(card).toContain('data-testid="draft-manifest"');
    expect(card).toContain('target === "jianying" && job ? readManifest(job.facts)');
    expect(card).toContain("<details");
  });
});
