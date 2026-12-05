import { describe, expect, it } from "vitest";
import { renderErrorAdvice, renderErrorLine } from "../src/renderer/src/lib/render-error-advice";

describe("渲染失败这段文本该做什么（§26.56）", () => {
  it("分段失败指向那一段，而不是整条重来", () => {
    const advice = renderErrorAdvice("第 3 段渲染失败（c.mp4 4000-9000ms）：FFmpeg 退出码 1: ...");
    expect(advice?.kind).toBe("segment");
    expect(advice?.action).toContain("回组合编排改这一段");
  });

  it("拼接失败要求整条重跑：分段文件可能坏了", () => {
    expect(renderErrorAdvice("FFmpeg 拼接退出码 1: ...")?.kind).toBe("concat");
  });

  it("字幕烧录失败先绕开字幕确认成片", () => {
    expect(renderErrorAdvice("FFmpeg 字幕烧录退出码 1: ...")?.kind).toBe("subtitle");
  });

  it("磁盘满、素材丢失、方案空各有各的处置", () => {
    expect(renderErrorAdvice("No space left on device")?.kind).toBe("disk");
    expect(renderErrorAdvice("素材不存在：a.mp4")?.kind).toBe("source");
    expect(renderErrorAdvice("没有可渲染片段")?.kind).toBe("variant");
  });

  it("认不出来的原文不给建议：猜错比不说更费时间", () => {
    expect(renderErrorAdvice("一些没见过的新错误")).toBeNull();
    expect(renderErrorLine("一些没见过的新错误")).toBeNull();
    expect(renderErrorLine("")).toBeNull();
  });

  it("建议后面标明是推断，不让它冒充官方结论", () => {
    expect(renderErrorLine("FFmpeg 拼接退出码 1: ...")).toContain("按错误文本推断");
  });
});

describe("任务详情里显示建议（§26.56）", () => {
  it("详情面板在错误原文下渲染建议", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("src/renderer/src/pages/TasksPage.tsx", "utf8");
    expect(page).toContain('data-testid="render-error-advice"');
    expect(page).toContain("renderErrorLine(current.error_message ?? \"\")");
  });
});
