import { describe, expect, it } from "vitest";
import { searchHelpArticles, getArticleById } from "../src/renderer/src/lib/help-search";
import { helpArticles } from "../src/renderer/src/lib/help-content";

// B-08：本轮新增能力的帮助内容必须真实存在、可被搜索到，且声明与实现一致。
describe("v0.2.0 help content coverage", () => {
  it("documents project rename and name-vs-directory distinction", () => {
    const hits = searchHelpArticles("重命名");
    expect(hits.map((a) => a.id)).toContain("projects-manage");
    const article = getArticleById("projects-manage")!;
    const body = JSON.stringify(article);
    expect(body).toContain("不会重命名磁盘上的工作目录");
    expect(body).toContain("Enter");
    expect(body).toContain("ESC");
  });

  it("documents candidates keyboard shortcuts and their scope", () => {
    const hits = searchHelpArticles("快捷键");
    expect(hits.map((a) => a.id)).toContain("review-evidence-detail");
    const body = JSON.stringify(getArticleById("review-evidence-detail"));
    expect(body).toContain("上一条 / 下一条");
    expect(body).toContain("播放 / 暂停");
    expect(body).toContain("输入框");
    // 明确声明不提供快捷键审核（防误触），而非宣传该能力。
    expect(body).toContain("刻意不提供");
  });

  it("documents the running-task counting semantics", () => {
    const hits = searchHelpArticles("任务计数");
    expect(hits.map((a) => a.id)).toContain("render-qa-approval");
    const body = JSON.stringify(getArticleById("render-qa-approval"));
    expect(body).toContain("排队 / 渲染中 / QA 检查 / 暂停");
    expect(body).toContain("12 秒");
    expect(body).toContain("不会用假 0 冒充");
  });

  it("documents the danger-confirm semantics", () => {
    const body = JSON.stringify(getArticleById("projects-manage"));
    expect(body).toContain("危险操作确认");
    expect(body).toContain("不会出现模糊的「确定」");
    expect(body).toContain("默认焦点在「取消」");
  });

  it("only states implemented boundaries (OCR/vision not present)", () => {
    const body = JSON.stringify(getArticleById("analysis-review"));
    expect(body).toContain("OCR");
    expect(body).toContain("视觉画面理解");
  });

  it("all articles are verified against 0.2.0 and keyword search covers new terms", () => {
    for (const article of helpArticles) {
      expect(article.verifiedAgainstVersion).toBe("0.2.0");
    }
    for (const term of ["改名", "空格", "刷新"]) {
      expect(searchHelpArticles(term).length).toBeGreaterThan(0);
    }
  });
});
