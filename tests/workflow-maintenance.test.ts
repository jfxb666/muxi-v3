import { describe, expect, it } from "vitest";
import { collectInvalidatedStageIds } from "../src/main/workflows/maintenance";

describe("workflow maintenance dependency invalidation", () => {
  const stages = [
    { id: "inventory", dependsOn: [] },
    { id: "ocr", dependsOn: ["inventory"] },
    { id: "audio", dependsOn: ["inventory"] },
    { id: "story", dependsOn: ["ocr", "audio"] },
    { id: "duration", dependsOn: ["story"] },
    { id: "draft", dependsOn: ["duration"] },
    { id: "unrelated", dependsOn: [] },
  ];

  it("invalidates only the changed stage and its transitive dependants", () => {
    expect(collectInvalidatedStageIds(stages, "ocr")).toEqual(["ocr", "story", "duration", "draft"]);
    expect(collectInvalidatedStageIds(stages, "audio")).toEqual(["audio", "story", "duration", "draft"]);
    expect(collectInvalidatedStageIds(stages, "inventory")).toEqual(["inventory", "ocr", "audio", "story", "duration", "draft"]);
  });

  it("rejects unknown stage ids", () => {
    expect(() => collectInvalidatedStageIds(stages, "missing")).toThrow(/阶段不存在/);
  });
});
