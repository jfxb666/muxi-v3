// 帮助中心纯逻辑：分类过滤、文章查找、本地搜索。
// 搜索覆盖标题、摘要、关键词和正文（段落/步骤/注意事项），全部为真实维护的文章数据；
// 无结果返回空数组，绝不伪装匹配。所有函数无副作用，便于单元测试。

import { helpArticles, helpCategories, knownHelpRoutes, type HelpArticle, type HelpCategoryId } from "./help-content";

function articleBodyText(article: HelpArticle): string {
  const parts: string[] = [];
  for (const section of article.sections) {
    parts.push(section.heading);
    if (section.paragraphs) parts.push(...section.paragraphs);
    if (section.steps) parts.push(...section.steps);
    if (section.notes) parts.push(...section.notes);
  }
  return parts.join("\n");
}

function matchesQuery(article: HelpArticle, needle: string): boolean {
  if (article.title.toLowerCase().includes(needle)) return true;
  if (article.summary.toLowerCase().includes(needle)) return true;
  if (article.keywords.some((keyword) => keyword.toLowerCase().includes(needle))) return true;
  return articleBodyText(article).toLowerCase().includes(needle);
}

// 按关键词搜索帮助文章。空/纯空白查询返回全部文章（与空状态语义一致）。
export function searchHelpArticles(query: string): HelpArticle[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...helpArticles];
  return helpArticles.filter((article) => matchesQuery(article, needle));
}

export function getArticlesByCategory(categoryId: HelpCategoryId): HelpArticle[] {
  return helpArticles.filter((article) => article.categoryId === categoryId);
}

export function getHelpCategoryById(categoryId: string) {
  return helpCategories.find((category) => category.id === categoryId) || null;
}

export function getArticleById(articleId: string): HelpArticle | null {
  return helpArticles.find((article) => article.id === articleId) || null;
}

// 相关文章引用完整性：过滤掉不存在的 ID（数据由单测保证无死链，此函数仅兜底）。
export function getRelatedArticles(article: HelpArticle): HelpArticle[] {
  return article.relatedArticleIds
    .map((id) => getArticleById(id))
    .filter((item): item is HelpArticle => item !== null);
}

// 校验 relatedRoutes 指向真实路由；含 :projectId 的路径由页面在拿到项目上下文后替换。
export function isKnownHelpRoute(path: string): boolean {
  return knownHelpRoutes.has(path);
}

export function resolveHelpRoute(path: string, projectId: string | undefined): string | null {
  if (!isKnownHelpRoute(path)) return null;
  if (!path.includes(":projectId")) return path;
  if (!projectId) return null;
  return path.replace(":projectId", projectId);
}
