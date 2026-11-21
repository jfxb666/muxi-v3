import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getArticleById } from "../src/renderer/src/lib/help-search";

// B-06 守卫：页面 ErrorBanner 上引用的每个 helpArticleId 都必须存在于帮助文章数据，
// 防止出现「帮助死链」。
const pagesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/renderer/src/pages");

function collectReferencedArticleIds(): Array<{ file: string; id: string }> {
  const refs: Array<{ file: string; id: string }> = [];
  for (const name of fs.readdirSync(pagesDir)) {
    if (!name.endsWith(".tsx")) continue;
    const content = fs.readFileSync(path.join(pagesDir, name), "utf8");
    const matches = content.matchAll(/helpArticleId="([a-z0-9-]+)"/g);
    for (const match of matches) refs.push({ file: name, id: match[1] });
  }
  return refs;
}

describe("error banner help references", () => {
  const refs = collectReferencedArticleIds();

  it("collects references from every page (sanity: at least 20)", () => {
    expect(refs.length).toBeGreaterThanOrEqual(20);
  });

  it("never links to a missing help article (no dead links)", () => {
    const missing = refs.filter((ref) => !getArticleById(ref.id));
    expect(missing).toEqual([]);
  });

  it("covers the second-batch mappings added in B-06", () => {
    const byFile = new Map(refs.map((ref) => [ref.file, ref.id]));
    expect(byFile.get("CandidatesPage.tsx")).toBe("review-evidence-detail");
    expect(byFile.get("CompositionPage.tsx")).toBe("composition-validation");
    expect(byFile.get("BatchesPage.tsx")).toBe("batches-overview");
    expect(byFile.get("ClipsPage.tsx")).toBe("composition");
    expect(byFile.get("ReportsPage.tsx")).toBe("batch-reports");
  });
});
