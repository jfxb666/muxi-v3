import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// UX v0.2.2 (UX-03) guard: shared notice/step-dot palettes live in theme.css
// tokens (--notice-*, --step-dot-*). Renderer sources must not reintroduce the
// literal rgba values that those tokens replace.
const rendererDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/renderer/src");

function collectSources(): Array<{ file: string; content: string }> {
  const out: Array<{ file: string; content: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".tsx") || (entry.name.endsWith(".css") && entry.name === "theme.css")) {
        out.push({ file: path.relative(rendererDir, full), content: fs.readFileSync(full, "utf8") });
      }
    }
  };
  walk(rendererDir);
  return out;
}

describe("shared notice/step tokens are used instead of inline literals", () => {
  const sources = collectSources();

  it("collects renderer sources (sanity)", () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it("no inline warning notice palette outside theme.css token definitions", () => {
    const offenders = sources
      .filter((source) => source.file !== "styles\\theme.css" && source.file !== "styles/theme.css")
      .filter((source) => source.content.includes("rgba(243,183,94,0.08)"))
      .map((source) => source.file);
    expect(offenders).toEqual([]);
  });

  it("no inline step-dot palette outside theme.css token definitions", () => {
    const offenders = sources
      .filter((source) => source.file !== "styles\\theme.css" && source.file !== "styles/theme.css")
      .filter((source) => source.content.includes("rgba(163,91,255,0.16)"))
      .map((source) => source.file);
    expect(offenders).toEqual([]);
  });

  it("theme.css still defines the shared tokens", () => {
    const theme = sources.find((source) => source.file.endsWith("theme.css"));
    expect(theme).toBeDefined();
    for (const token of [
      "--notice-bg-warning",
      "--notice-border-warning",
      "--notice-bg-danger",
      "--notice-border-danger-strong",
      "--step-dot-bg",
      "--step-dot-border",
    ]) {
      expect(theme?.content.includes(`${token}:`)).toBe(true);
    }
  });
});
