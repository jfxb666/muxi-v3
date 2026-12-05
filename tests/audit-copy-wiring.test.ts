import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const panel = readFileSync("src/renderer/src/components/DeliveryAuditPanel.tsx", "utf8");

describe("自检报告复制入口（§26.51）", () => {
  it("只在不一致存在时出现——没有问题就没有可贴的东西", () => {
    expect(panel).toContain("audit && audit.issues.length > 0");
    expect(panel).toContain('data-testid="audit-copy"');
  });

  it("复制失败要说出来，不能静默", () => {
    expect(panel).toContain("复制失败");
    expect(panel).toContain("void copyText(buildAuditReport(audit))");
  });
});
