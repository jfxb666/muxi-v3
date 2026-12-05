import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PolicyNotesPanel } from "../src/renderer/src/components/PolicyNotesPanel";
import { OPEN_POLICY_QUESTIONS, policyQuestion } from "../src/shared/policy-notes";

describe("待拍板口径（§26.45）", () => {
  it("三条都必须有「当前处置」和「影响」，缺一条就是让人猜", () => {
    expect(OPEN_POLICY_QUESTIONS).toHaveLength(3);
    for (const item of OPEN_POLICY_QUESTIONS) {
      expect(item.title.length).toBeGreaterThan(6);
      expect(item.current.length).toBeGreaterThan(8);
      expect(item.impact.length).toBeGreaterThan(8);
    }
  });

  it("id 唯一且可按 id 取回", () => {
    const ids = OPEN_POLICY_QUESTIONS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(policyQuestion("outro-budget").title).toContain("片尾");
    expect(() => policyQuestion("nope" as never)).toThrowError(/未知口径问题/);
  });

  it("默认收起，摘要里写明条数与「当前按旧版口径处理」", () => {
    const html = renderToStaticMarkup(PolicyNotesPanel());
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
    expect(html).toContain("待拍板口径 3 条");
    expect(html).toContain("当前按旧版口径处理");
  });

  it("展开后每条都能看到当前处置与影响", () => {
    const html = renderToStaticMarkup(PolicyNotesPanel());
    for (const item of OPEN_POLICY_QUESTIONS) {
      expect(html).toContain(item.title);
      expect(html).toContain("当前：");
      expect(html).toContain("影响：");
    }
  });
});

describe("待拍板口径不能写错现状（§26.59 顺手修）", () => {
  it("视频模板那一条如实记录适配器在铺满，而不是「不循环」", async () => {
    const { policyQuestion } = await import("../src/shared/policy-notes");
    const item = policyQuestion("video-template-loop")!;
    expect(item.current).toContain("铺满");
    expect(item.current).not.toContain("不循环");
  });

  it("适配器源码里确实按模板时长重复铺满（口径与代码对齐）", async () => {
    const { readFileSync } = await import("node:fs");
    const adapter = readFileSync("src/main/workflows/short-drama-batch/jianying-adapter.ts", "utf8");
    expect(adapter).toContain("for (let startMs = 0; startMs < totalMs; startMs += loopMs as number)");
  });
});
