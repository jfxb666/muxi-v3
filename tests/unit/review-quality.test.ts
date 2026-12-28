import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fmtTimecode } from "../../src/renderer/src/components/AppleUi";
import { BatchHealthBanner } from "../../src/renderer/src/components/ClipHealthBadge";
import { formatBoundaryScore } from "../../src/renderer/src/components/review-quality";

describe("batch quality report", () => {
  it("carries fractional seconds into the next minute at a boundary", () => {
    expect(fmtTimecode(59.99)).toBe("01:00.0");
    expect(fmtTimecode(59.91)).toBe("00:59.9");
  });

  it("does not invent scores for missing or unscored boundaries", () => {
    expect(formatBoundaryScore([{}, { openScore: 8 }, { openScore: 9, endScore: 10 }])).toBe("9.0");
    expect(formatBoundaryScore([{ endScore: Number.NaN }, {}])).toBe("—");
    expect(formatBoundaryScore([{ openScore: 0, endScore: 10 }])).toBe("5.0");
  });

  it("uses each gate's checked samples and shows blocked checks before passing ones", () => {
    const html = renderToStaticMarkup(createElement(BatchHealthBanner, {
      summary: {
        total: 6, uncheckedCount: 2, readyCount: 2, blockedCount: 1, repairedWarnCount: 1,
        avgHealthScore: 84,
        gatePassRates: {
          source_integrity: { passed: 4, blocked: 0, repaired: 0 },
          duration_bounds: { passed: 1, blocked: 1, repaired: 1 },
          seam_repeat: { passed: 0, blocked: 0, repaired: 0 },
        },
      },
    }));
    expect(html).toContain("时长范围");
    expect(html.indexOf("时长范围")).toBeLessThan(html.indexOf("素材完整性"));
    expect(html).toContain("33%");
    expect(html).toContain("100%");
    expect(html).not.toContain("接缝重复");
    expect(renderToStaticMarkup(createElement(BatchHealthBanner, { uncheckedCount: 2 })))
      .not.toContain("分项通过率");
  });
});
