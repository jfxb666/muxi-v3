import { useMemo, useState } from "react";
import { useNavigate, useOutletContext, useParams } from "react-router-dom";
import {
  ArrowLeft, ArrowUpRight, ChevronRight, HelpCircle, LayoutGrid, LifeBuoy, Search, SearchX,
} from "lucide-react";
import { EmptyState, PageHeader, Panel, PanelHead } from "../components/ui";
import { helpCategories, helpArticles, type HelpCategoryId } from "../lib/help-content";
import {
  getArticleById, getArticlesByCategory, getHelpCategoryById, getRelatedArticles,
  resolveHelpRoute, searchHelpArticles,
} from "../lib/help-search";

type OutletContext = { projectId?: string } | undefined;

function HelpArticleBody({ articleId, projectId }: { articleId: string; projectId?: string }) {
  const navigate = useNavigate();
  const article = getArticleById(articleId);
  if (!article) {
    return (
      <EmptyState
        icon={SearchX}
        title="没有找到这篇帮助文章"
        hint="文章可能已被移动或链接有误。可以从帮助中心首页重新搜索。"
        action={(
          <button className="mui-btn mui-btn-primary" data-testid="help-article-missing-back" onClick={() => navigate("/help")}>
            返回帮助中心
          </button>
        )}
      />
    );
  }
  const category = getHelpCategoryById(article.categoryId);
  const relatedArticles = getRelatedArticles(article);
  return (
    <div data-testid="help-article-detail">
      <PageHeader
        eyebrow={`帮助中心 · ${category?.name || article.categoryId}`}
        icon={HelpCircle}
        title={article.title}
        subtitle={article.summary}
        actions={(
          <button className="mui-btn" onClick={() => navigate("/help")}>
            <ArrowLeft size={13} /> 返回帮助中心
          </button>
        )}
      />
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_300px] gap-3 items-start">
        <Panel padded className="min-w-0">
          <div className="space-y-5">
            {article.sections.map((section) => (
              <section key={section.heading} data-testid="help-article-section">
                <h2 className="mui-section-title mb-2">{section.heading}</h2>
                {section.paragraphs?.map((text, index) => (
                  <p key={index} className="text-[12.5px] leading-relaxed mb-2" style={{ color: "var(--color-text)" }}>
                    {text}
                  </p>
                ))}
                {section.steps && (
                  <ol className="space-y-1.5 my-2 pl-1 list-none">
                    {section.steps.map((step, index) => (
                      <li key={index} className="flex items-start gap-2 text-[12.5px] leading-relaxed">
                        <span className="flex-shrink-0 w-4.5 h-4.5 min-w-[18px] h-[18px] mt-0.5 rounded-full grid place-items-center text-[10px] font-semibold"
                          style={{ background: "var(--step-dot-bg)", color: "var(--color-primary-soft)", border: "1px solid var(--step-dot-border)" }}>
                          {index + 1}
                        </span>
                        <span style={{ color: "var(--color-text)" }}>{step}</span>
                      </li>
                    ))}
                  </ol>
                )}
                {section.notes?.map((note, index) => (
                  <div key={index} className="rounded-lg px-2.5 py-2 text-[11.5px] leading-relaxed mt-1.5"
                    style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning)", color: "#f3cf9b" }}>
                    {note}
                  </div>
                ))}
              </section>
            ))}
            <div className="text-[10px] pt-2" style={{ color: "var(--color-text-dim)" }}>
              内容核对版本：v{article.verifiedAgainstVersion}。功能更新时帮助内容会同步核对。
            </div>
          </div>
        </Panel>

        <div className="space-y-3 min-w-0">
          {article.relatedRoutes && article.relatedRoutes.length > 0 && (
            <Panel>
              <PanelHead title="前往相关功能" icon={ArrowUpRight} />
              <div className="p-3 space-y-1.5">
                {article.relatedRoutes.map((route) => {
                  const resolved = resolveHelpRoute(route.path, projectId);
                  if (!resolved) return null;
                  return (
                    <button key={route.path} className="mui-btn w-full !justify-between" onClick={() => navigate(resolved)}>
                      <span>{route.label}</span>
                      <ChevronRight size={13} />
                    </button>
                  );
                })}
                {!projectId && article.relatedRoutes.some((route) => route.path.includes(":projectId")) && (
                  <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                    项目内页面的直达入口需要先在项目总览选择一个项目。
                  </div>
                )}
              </div>
            </Panel>
          )}
          {relatedArticles.length > 0 && (
            <Panel>
              <PanelHead title="相关帮助" icon={LayoutGrid} />
              <div className="p-2.5 space-y-1">
                {relatedArticles.map((related) => (
                  <button
                    key={related.id}
                    className="w-full text-left rounded-lg px-2.5 py-2 transition-colors"
                    style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}
                    onClick={() => navigate(`/help/${related.id}`)}
                  >
                    <div className="text-[11.5px] font-medium">{related.title}</div>
                    <div className="text-[10px] mt-0.5 truncate" style={{ color: "var(--color-text-dim)" }}>{related.summary}</div>
                  </button>
                ))}
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function HelpCenterHome({ projectId }: { projectId?: string }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<HelpCategoryId | "all">("all");

  const results = useMemo(() => {
    const matched = searchHelpArticles(query);
    return activeCategory === "all" ? matched : matched.filter((article) => article.categoryId === activeCategory);
  }, [query, activeCategory]);

  const hasQuery = query.trim().length > 0;
  const categoryArticles = useMemo(
    () => (activeCategory === "all" ? [] : getArticlesByCategory(activeCategory)),
    [activeCategory],
  );
  const gettingStarted = useMemo(() => getArticlesByCategory("getting-started"), []);
  const totalArticles = helpArticles.length;

  return (
    <div className="mui-page mui-page-tight" data-testid="help-center">
      <PageHeader
        eyebrow="帮助与学习"
        icon={LifeBuoy}
        title="帮助中心"
        subtitle="搜索功能说明与故障排查，或按分类浏览。所有内容都与当前版本的真实功能核对过，不包含虚构能力。"
        actions={(
          <button className="mui-btn" onClick={() => navigate("/projects")}>
            前往项目总览
          </button>
        )}
      />

      <div className="relative mb-4">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--color-text-muted)" }} />
        <input
          data-testid="help-search-input"
          className="mui-input !pl-9"
          placeholder="搜索帮助：例如 授权、Provider、QA、导出……"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="搜索帮助文章"
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5 mb-4">
        <button
          className={activeCategory === "all" ? "mui-tab is-active" : "mui-tab"}
          onClick={() => setActiveCategory("all")}
        >
          全部分类
        </button>
        {helpCategories.map((category) => (
          <button
            key={category.id}
            data-testid={`help-category-${category.id}`}
            className={activeCategory === category.id ? "mui-tab is-active" : "mui-tab"}
            onClick={() => setActiveCategory(activeCategory === category.id ? "all" : category.id)}
            title={category.description}
          >
            {category.name}
          </button>
        ))}
        <span className="ml-auto text-[10px]" style={{ color: "var(--color-text-dim)" }}>
          {results.length} / {totalArticles} 篇文章
        </span>
      </div>

      {hasQuery && results.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title="没有找到匹配的帮助文章"
          hint={`没有包含「${query.trim()}」的文章。可以换个关键词，或从下方分类入口浏览。`}
          action={(
            <button className="mui-btn" data-testid="help-clear-search" onClick={() => { setQuery(""); setActiveCategory("all"); }}>
              清空搜索
            </button>
          )}
        />
      ) : !hasQuery && activeCategory === "all" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {helpCategories.map((category) => {
              const count = getArticlesByCategory(category.id).length;
              return (
                <button
                  key={category.id}
                  className="mui-card text-left p-3.5 transition-all"
                  data-testid={`help-category-card-${category.id}`}
                  onClick={() => setActiveCategory(category.id)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[13px] font-semibold" style={{ color: "var(--color-text)" }}>{category.name}</div>
                    <span className="mui-chip">{count} 篇</span>
                  </div>
                  <div className="text-[11px] mt-1.5 leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
                    {category.description}
                  </div>
                </button>
              );
            })}
          </div>
          <Panel>
            <PanelHead title="快速入门" icon={HelpCircle} meta={`${gettingStarted.length} 篇`} />
            <div className="p-2.5 space-y-1">
              {gettingStarted.map((article) => (
                <button
                  key={article.id}
                  data-testid={`help-article-link-${article.id}`}
                  className="w-full text-left rounded-lg px-2.5 py-2 transition-colors"
                  style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}
                  onClick={() => navigate(`/help/${article.id}`)}
                >
                  <div className="text-[11.5px] font-medium">{article.title}</div>
                  <div className="text-[10px] mt-0.5 truncate" style={{ color: "var(--color-text-dim)" }}>{article.summary}</div>
                </button>
              ))}
            </div>
          </Panel>
        </div>
      ) : (
        <div className="space-y-1" data-testid="help-search-results">
          {hasQuery && (
            <div className="text-[10px] mb-2" style={{ color: "var(--color-text-dim)" }}>
              {activeCategory === "all" ? "搜索结果" : getHelpCategoryById(activeCategory)?.name} · {results.length} 篇
            </div>
          )}
          {results.map((article) => {
            const category = getHelpCategoryById(article.categoryId);
            return (
              <button
                key={article.id}
                data-testid={`help-article-link-${article.id}`}
                className="w-full text-left rounded-lg px-3 py-2.5 transition-colors"
                style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}
                onClick={() => navigate(`/help/${article.id}`)}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-medium">{article.title}</span>
                  <span className="mui-chip flex-shrink-0">{category?.name}</span>
                </div>
                <div className="text-[10.5px] mt-1 leading-relaxed" style={{ color: "var(--color-text-muted)" }}>{article.summary}</div>
              </button>
            );
          })}
          {!hasQuery && activeCategory !== "all" && categoryArticles.length === 0 && (
            <EmptyState icon={LayoutGrid} title="该分类下暂无文章" hint="内容会随版本持续补充。" />
          )}
        </div>
      )}

      {projectId && (
        <div className="mt-4 text-[10px]" style={{ color: "var(--color-text-dim)" }}>
          当前项目上下文已加载：文章中的项目页面直达入口可用。
        </div>
      )}
    </div>
  );
}

export function HelpCenterPage() {
  const { articleId } = useParams<{ articleId: string }>();
  const outlet = useOutletContext<OutletContext>();
  const projectId = outlet?.projectId;

  if (articleId) {
    return (
      <div className="mui-page mui-page-tight" data-testid="help-article-page">
        <HelpArticleBody articleId={articleId} projectId={projectId} />
      </div>
    );
  }
  return <HelpCenterHome projectId={projectId} />;
}
