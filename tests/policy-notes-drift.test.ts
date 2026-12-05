import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { OPEN_POLICY_QUESTIONS, policyQuestion } from "../src/shared/policy-notes";

/**
 * 口径问题在界面上有三个入口，在 SPEC 里有一段正文（§26.2）。
 * 两边一旦漂移，用户看到的是「界面上有这条、文档里没有」——§26.146。
 */
const SPEC = fs.readFileSync("docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md", "utf8");
const ADAPTER = fs.readFileSync("src/main/workflows/short-drama-batch/jianying-adapter.ts", "utf8");

describe("待拍板口径：界面与 SPEC 同源（SPEC-10 §26.146）", () => {
  it("每条口径都以「3. **」这样的编号出现在 §26.2 里", () => {
    const start = SPEC.indexOf("### 26.2");
    const end = SPEC.indexOf("### 26.3");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const section = SPEC.slice(start, end);
    for (const question of OPEN_POLICY_QUESTIONS) {
      const keywords: Record<string, string[]> = {
        "outro-budget": ["含片尾", "预算"],
        "overlay-asset": ["assetId", "登记"],
        "video-template-loop": ["video 模板", "循环"],
      };
      for (const keyword of keywords[question.id]!) {
        expect(section.includes(keyword), `${question.id} 的关键词「${keyword}」不在 §26.2 里`).toBe(true);
      }
    }
  });

  it("§26.2 必须按实测描述适配器的铺满行为（不是「不循环」）", () => {
    const start = SPEC.indexOf("### 26.2");
    const section = SPEC.slice(start, SPEC.indexOf("### 26.3"));
    expect(ADAPTER).toContain("for (let startMs = 0; startMs < totalMs; startMs += loopMs as number)");
    expect(section).toContain("重复铺满整条时间线");
    expect(section).not.toContain("本轮按「不循环」写入");
  });

  it("决策清单表恰好 4 行，且每行都指到存在的正文（§26.147）", () => {
    const start = SPEC.indexOf("### 26.2");
    const section = SPEC.slice(start, SPEC.indexOf("### 26.3"));
    const rows = section.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| 事项") && !line.startsWith("| ---"));
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const pointer = /下文第 ([123]) 条|§(26\.\d+)/.exec(row);
      expect(pointer, `这一行没有指到正文：${row.slice(0, 20)}`).not.toBeNull();
      if (pointer?.[2]) expect(SPEC).toContain(`### ${pointer[2]}`);
    }
  });

  it("界面文案里的行号必须落在适配器文件内（行号漂了就等于指错地方）", () => {
    const note = policyQuestion("video-template-loop").current;
    const match = /jianying-adapter\.ts:(\d+)-(\d+)/.exec(note);
    expect(match).not.toBeNull();
    const startLine = Number(match![1]);
    const totalLines = ADAPTER.split("\n").length;
    expect(startLine).toBeLessThanOrEqual(totalLines);
  });
});
