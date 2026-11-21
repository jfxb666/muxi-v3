import { describe, expect, it } from "vitest";
import {
  helpArticles,
  helpCategories,
  knownHelpRoutes,
} from "../src/renderer/src/lib/help-content";
import {
  getArticleById,
  getArticlesByCategory,
  getHelpCategoryById,
  getRelatedArticles,
  resolveHelpRoute,
  searchHelpArticles,
} from "../src/renderer/src/lib/help-search";

describe("帮助内容数据完整性", () => {
  it("文章 ID 唯一", () => {
    const ids = helpArticles.map((article) => article.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("分类 ID 唯一且文章分类都有对应分类", () => {
    const categoryIds = helpCategories.map((category) => category.id);
    expect(new Set(categoryIds).size).toBe(categoryIds.length);
    for (const article of helpArticles) {
      expect(categoryIds).toContain(article.categoryId);
    }
  });

  it("relatedArticleIds 无死链", () => {
    for (const article of helpArticles) {
      for (const relatedId of article.relatedArticleIds) {
        expect(getArticleById(relatedId), `${article.id} -> ${relatedId}`).not.toBeNull();
      }
    }
  });

  it("relatedRoutes 只指向真实路由且使用正确 projectId 模板", () => {
    for (const article of helpArticles) {
      for (const route of article.relatedRoutes ?? []) {
        expect(knownHelpRoutes.has(route.path), `${article.id} -> ${route.path}`).toBe(true);
      }
    }
  });

  it("每篇文章都有摘要、关键词和至少一个正文 section", () => {
    for (const article of helpArticles) {
      expect(article.summary.length).toBeGreaterThan(0);
      expect(article.keywords.length).toBeGreaterThan(0);
      expect(article.sections.length).toBeGreaterThan(0);
      expect(article.verifiedAgainstVersion).toBe("0.1.6");
    }
  });
});

describe("帮助搜索与查找", () => {
  it("空查询返回全部文章", () => {
    expect(searchHelpArticles("").length).toBe(helpArticles.length);
    expect(searchHelpArticles("   ").length).toBe(helpArticles.length);
  });

  it("标题可命中", () => {
    const results = searchHelpArticles("第一次创建项目");
    expect(results.some((article) => article.id === "first-project")).toBe(true);
  });

  it("关键词可命中", () => {
    const results = searchHelpArticles("SHA-256");
    expect(results.some((article) => article.id === "export-delivery")).toBe(true);
  });

  it("正文内容可命中", () => {
    const results = searchHelpArticles("whisper");
    expect(results.some((article) => article.id === "analysis-review")).toBe(true);
  });

  it("大小写不敏感", () => {
    expect(searchHelpArticles("PROVIDER").some((article) => article.id === "provider-setup")).toBe(true);
  });

  it("无结果返回空数组，不伪装匹配", () => {
    expect(searchHelpArticles("完全不存在的内容xyzq")).toEqual([]);
  });

  it("分类过滤正确", () => {
    const started = getArticlesByCategory("getting-started");
    expect(started.length).toBeGreaterThan(0);
    for (const article of started) {
      expect(article.categoryId).toBe("getting-started");
    }
  });

  it("按 ID 查找文章与分类", () => {
    expect(getArticleById("muxi-overview")?.title).toContain("MUXI");
    expect(getArticleById("does-not-exist")).toBeNull();
    expect(getHelpCategoryById("getting-started")?.name).toBe("新手入门");
    expect(getHelpCategoryById("bad")).toBeNull();
  });

  it("相关文章引用可解析且过滤死链", () => {
    const article = getArticleById("muxi-overview");
    expect(article).not.toBeNull();
    const related = getRelatedArticles(article!);
    expect(related.map((item) => item.id)).toEqual(article!.relatedArticleIds);
  });
});

describe("帮助路由解析", () => {
  it("全局路由直接解析", () => {
    expect(resolveHelpRoute("/projects", undefined)).toBe("/projects");
    expect(resolveHelpRoute("/settings", "some-id")).toBe("/settings");
  });

  it("项目路由需要项目上下文", () => {
    expect(resolveHelpRoute("/project/:projectId/assets", undefined)).toBeNull();
    expect(resolveHelpRoute("/project/:projectId/assets", "abc")).toBe("/project/abc/assets");
  });

  it("白名单之外的路径拒绝解析", () => {
    expect(resolveHelpRoute("/not-a-real-route", "abc")).toBeNull();
  });
});
