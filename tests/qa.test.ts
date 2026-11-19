import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runQaChecks } from "../src/main/media/qa";

describe("QA checks", () => {
  it("fails when output file does not exist", async () => {
    const result = await runQaChecks({
      outputPath: path.join(os.tmpdir(), "muxi-test-nonexistent-" + Date.now() + ".mp4"),
      expectedDurationMs: 5000,
    });
    expect(result.overallStatus).toBe("failed");
    expect(result.checks.some((c) => c.checkId === "file_exists" && c.status === "failed")).toBe(true);
  });

  it("fails decodable check for non-media file", async () => {
    const tmpFile = path.join(os.tmpdir(), `muxi-qa-test-${Date.now()}.txt`);
    fs.writeFileSync(tmpFile, "not a video");
    try {
      const result = await runQaChecks({ outputPath: tmpFile, expectedDurationMs: 5000 });
      expect(result.overallStatus).toBe("failed");
      expect(result.checks.some((c) => c.checkId === "decodable" && c.status === "failed")).toBe(true);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });
});

