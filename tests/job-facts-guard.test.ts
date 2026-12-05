import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sources(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) found.push(...sources(path));
    else if (/\.tsx?$/.test(entry)) found.push(path);
  }
  return found;
}

const renderer = sources("src/renderer/src");

describe("facts 的读取口只有一处（§26.80）", () => {
  it("界面层不许再写 `facts as { … }`", () => {
    const offenders = renderer.filter((path) => /facts\s+as\s+\{/.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("读 facts 的组件与纯函数都从 shared 取", () => {
    const card = readFileSync("src/renderer/src/components/DeliveryJobCard.tsx", "utf8");
    expect(card).toContain('from "../../../shared/job-facts"');
    const focus = readFileSync("src/renderer/src/lib/delivery-failure-focus.ts", "utf8");
    expect(focus).toContain("errorDetailsOf");
  });

  it("shared/job-facts 仍是唯一认字段名的文件", () => {
    const scan = renderer.filter((path) => /\.outputPath\b|\.draftPath\b|\.errorDetails\b/.test(readFileSync(path, "utf8")));
    // 界面里可以比较、可以展示，但不该自己从 facts 里挖字段：允许出现的地方只有 job-facts 的调用点。
    expect(scan.length).toBeLessThanOrEqual(3);
  });
});
