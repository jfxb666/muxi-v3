import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 主进程与 shared 里的函数导出必须有人调用（§26.106）。
 *
 * 与渲染层那条（§26.105）同一个道理，但这一层数量多、还带着历史包袱，
 * 所以先把现状**冻结成基线**：基线只许减，不许增。新增的孤儿会让这条用例红，
 * 修掉一条就该把基线也减一条——基线不跟着减，说明有人在绕过它。
 *
 * 只查 `export function`（含 `async`）：常量常有「集中登记」的用途，误报率高。
 */
const ROOTS = ["src/main/services", "src/main/edit-plan", "src/shared"];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// 必须排除本文件自己：基线表里写着所有孤儿名字，否则它们会被"自己引用"成已使用。
const SELF = path.resolve(import.meta.filename);
const SOURCES = [...walk(path.join(process.cwd(), "src")), ...walk(path.join(process.cwd(), "tests"))].filter(
  (file) => path.resolve(file) !== SELF
);

function orphans(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const name of fs.readdirSync(path.join(process.cwd(), root))) {
      if (!name.endsWith(".ts")) continue;
      const file = path.join(root, name);
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      for (const match of source.matchAll(/export (?:async )?function (\w+)/g)) {
        const fn = match[1]!;
        const pattern = new RegExp(`\\b${fn}\\b`);
        const used = SOURCES.some(
          (candidate) =>
            path.resolve(candidate) !== path.resolve(process.cwd(), file) && pattern.test(fs.readFileSync(candidate, "utf8"))
        );
        if (!used) found.push(`${file.replace(/\\/g, "/")}: ${fn}`);
      }
    }
  }
  return found.sort();
}

/** 已知孤儿（只许减）。新增一条就该让 CI 红，而不是顺手加到这张表里。 */
const KNOWN_ORPHANS = [
  "src/main/edit-plan/canonical.ts: sha256FileContent",
  "src/main/edit-plan/from-variant.ts: listVariantAssetsForCep",
  "src/main/edit-plan/schemas.ts: isSafeRelativePath",
  "src/main/edit-plan/time.ts: deriveTotalMs",
  "src/main/edit-plan/time.ts: frameUs",
  "src/main/services/approval-service.ts: getLatestQaReport",
  "src/main/services/budget-service.ts: getProjectAiSpend",
  "src/main/services/candidate-service.ts: createManualCandidate",
  "src/main/services/continuous-range.ts: indexSeries",
  "src/main/services/delivery-reclaim.ts: reclaimToken",
  "src/main/services/delivery-service.ts: aggregateDeliveryStatus",
  "src/main/services/delivery-service.ts: retryBackoffMs",
  "src/main/services/environment-check-service.ts: describeEnvironmentPaths",
  "src/main/services/evidence-service.ts: listEvidenceForProject",
  "src/main/services/provider-service.ts: getRoleConfig",
  "src/main/services/thumbnail-service.ts: thumbnailDirectory",
  "src/main/services/variant-validator.ts: loadVariantComposition",
  "src/shared/env-check.ts: ffmpegState",
  "src/shared/overlay-bench.ts: isRegistered",
];

describe("主进程 / shared 没有新增孤儿导出", () => {
  it("孤儿集合与基线完全一致（只许减）", () => {
    expect(orphans()).toEqual([...KNOWN_ORPHANS].sort());
  });
});
