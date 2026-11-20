import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { quarantineRenderArtifacts } from "../src/main/media/render-artifacts";

let root = "";
let outputPath = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-artifacts-"));
  outputPath = path.join(root, "render.mp4");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("render artifact quarantine", () => {
  it("preserves an existing output and removes the partial file", () => {
    fs.writeFileSync(outputPath, "old-render");
    fs.writeFileSync(`${outputPath}.partial`, "partial");

    const backup = quarantineRenderArtifacts(outputPath);
    expect(backup).toBe(`${outputPath}.previous`);
    expect(fs.readFileSync(backup!, "utf8")).toBe("old-render");
    expect(fs.existsSync(outputPath)).toBe(false);
    expect(fs.existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it("does not overwrite an earlier preserved output", () => {
    fs.writeFileSync(`${outputPath}.previous`, "first");
    fs.writeFileSync(outputPath, "second");

    const backup = quarantineRenderArtifacts(outputPath);
    expect(backup).toBe(`${outputPath}.previous-1`);
    expect(fs.readFileSync(`${outputPath}.previous`, "utf8")).toBe("first");
    expect(fs.readFileSync(backup!, "utf8")).toBe("second");
  });

  it("only cleans a partial when no final output exists", () => {
    fs.writeFileSync(`${outputPath}.partial`, "partial");
    const backup = quarantineRenderArtifacts(outputPath);
    expect(backup).toBeNull();
    expect(fs.existsSync(`${outputPath}.partial`)).toBe(false);
  });
});
