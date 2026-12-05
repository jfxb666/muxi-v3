import { describe, expect, it } from "vitest";
import { firstFailedRender, renderFocusText } from "../src/renderer/src/lib/render-failure-focus";

const task = (id: string, status: string, at: string) => ({ id, status, updated_at: at });

describe("从「有几条失败」跳到「那一条」（§26.55）", () => {
  it("取最近失败的一条，不是列表第一条", () => {
    const tasks = [task("a", "failed", "2026-12-05T10:00:00Z"), task("b", "failed", "2026-12-05T12:00:00Z")];
    expect(firstFailedRender(tasks)?.id).toBe("b");
  });

  it("取消不算失败：取消是用户的决定", () => {
    const tasks = [task("a", "cancelled", "2026-12-05T12:00:00Z"), task("b", "failed", "2026-12-05T10:00:00Z")];
    expect(firstFailedRender(tasks)?.id).toBe("b");
  });

  it("qa_failed 也算：那是需要人看的失败", () => {
    expect(firstFailedRender([task("a", "qa_failed", "2026-12-05T10:00:00Z")])?.id).toBe("a");
  });

  it("没有失败返回 null，页面不出现跳转按钮", () => {
    expect(firstFailedRender([task("a", "completed", "2026-12-05T10:00:00Z")])).toBeNull();
    expect(renderFocusText(null)).toBe("");
  });

  it("时间戳相同保持原顺序，不靠 id 排序", () => {
    const same = "2026-12-05T10:00:00Z";
    expect(firstFailedRender([task("z", "failed", same), task("a", "failed", same)])?.id).toBe("z");
  });

  it("文案区分渲染失败与 QA 未通过", () => {
    expect(renderFocusText({ id: "a", status: "qa_failed" })).toContain("QA");
    expect(renderFocusText({ id: "a", status: "failed" })).toContain("渲染失败");
  });
});

describe("任务页把跳转按钮接上（§26.55）", () => {
  it("按钮存在、点下去切到失败筛选并选中那一条", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("src/renderer/src/pages/TasksPage.tsx", "utf8");
    expect(page).toContain('data-testid="focus-render-failure"');
    expect(page).toContain("setFilter(\"failed\")");
    expect(page).toContain("setSelectedId(focusTask.id)");
    expect(page).toContain("firstFailedRender(tasks)");
  });
});
