import { describe, expect, it } from "vitest";
import { analysisResponseSchema } from "../src/main/ai/schema";

describe("structured story graph analysis response", () => {
  it("accepts evidence-backed entities, events, relationships and threads", () => {
    const parsed = analysisResponseSchema.safeParse({
      summary: "女主发现男主隐瞒身份",
      candidates: [{
        startMs: 1000, endMs: 5000, sceneIds: [1], reason: "冲突爆发",
        confidence: "high", riskFlags: [],
      }],
      storyGraph: {
        entities: [{ key: "p1", entityType: "person", name: "林晓", confidence: "high", sceneIds: [1] }],
        relations: [],
        events: [{ key: "v1", title: "发现秘密", startMs: 1000, endMs: 5000, confidence: "high", sceneIds: [1] }],
        eventLinks: [],
        threads: [{ threadType: "suspense", title: "身份谜团", eventKeys: [{ eventKey: "v1" }], confidence: "medium", sceneIds: [1] }],
      },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.storyGraph.entities[0].aliases).toEqual([]);
      expect(parsed.data.storyGraph.events[0].participantKeys).toEqual([]);
    }
  });

  it("defaults a missing story graph to empty collections for older providers", () => {
    const parsed = analysisResponseSchema.parse({
      summary: "剧情摘要",
      candidates: [{ startMs: 1000, endMs: 5000, sceneIds: [], reason: "看点", confidence: "medium", riskFlags: [] }],
    });
    expect(parsed.storyGraph).toEqual({ entities: [], relations: [], events: [], eventLinks: [], threads: [] });
  });

  it("rejects invalid source-time ranges and unknown event link types", () => {
    const base = {
      summary: "",
      candidates: [{ startMs: 1000, endMs: 5000, sceneIds: [], reason: "看点", confidence: "medium", riskFlags: [] }],
      storyGraph: {
        entities: [],
        relations: [],
        events: [{ key: "v1", title: "无效事件", startMs: 5000, endMs: 1000, confidence: "low" }],
        eventLinks: [{ fromKey: "v1", toKey: "v2", linkType: "teleports", confidence: "low" }],
        threads: [],
      },
    };
    expect(analysisResponseSchema.safeParse(base).success).toBe(false);
  });
});
