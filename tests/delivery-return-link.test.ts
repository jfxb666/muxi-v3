import { describe, expect, it } from "vitest";
import { returnLinks, returnNote } from "../src/renderer/src/lib/delivery-return-link";

describe("交付链路的回去入口（§26.53）", () => {
  it("三个目标都在，且都挂在同一个项目下", () => {
    const links = returnLinks("p1");
    expect(links.map((link) => link.key)).toEqual(["workflow", "tasks", "batches"]);
    for (const link of links) expect(link.to.startsWith("/project/p1/")).toBe(true);
  });

  it("路径用项目 id 拼，不猜历史记录", () => {
    expect(returnLinks("p 1")[0].to).toBe("/project/p%201/workflow");
  });

  it("没有项目就没有链接：不指向不存在的页面", () => {
    expect(returnLinks("")).toEqual([]);
  });

  it("自检进来的提示指向处理，而不是留在导出页", () => {
    const note = returnNote({ planId: "", variantId: "", audit: true });
    expect(note).toContain("自检");
    expect(note).toContain("任务或批次");
  });

  it("从批次页进来的提示说清「这一版没生成时可以在这里生成」", () => {
    expect(returnNote({ planId: "", variantId: "v1", audit: false })).toContain("生成");
  });

  it("从计划列表进来的提示指向交付动作，平进的什么都不说", () => {
    expect(returnNote({ planId: "plan_1", variantId: "", audit: false })).toContain("交付");
    expect(returnNote({ planId: "", variantId: "", audit: false })).toBe("");
  });
});

describe("面板上的回去入口（§26.53）", () => {
  it("面板渲染返回条，三个按钮都在", async () => {
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync("src/renderer/src/components/DualDeliveryPanel.tsx", "utf8");
    expect(panel).toContain('data-testid="delivery-return"');
    expect(panel).toContain('data-testid={"return-" + link.key}');
    expect(panel).toContain("returnNote({ planId: initialPlanId");
  });
});
