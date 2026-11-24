import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { BookOpen, Check, Clock3, Link2, Users, X } from "lucide-react";
import { Button, Chip, ErrorBanner, NoticeBanner, PageHeader, Panel, PanelHead, timecode } from "../components/ui";

type IpcResult<T = unknown> = { ok: boolean; data?: T; error?: string };
type Row = Record<string, unknown>;
type StoryGraph = {
  entities: Row[];
  relations: Row[];
  events: Row[];
  eventParticipants: Row[];
  eventLinks: Row[];
  threads: Row[];
  threadEvents: Row[];
  evidenceLinks: Row[];
};
type CandidateLink = Row;
type ReviewType = "entity" | "relation" | "event" | "event_link" | "thread" | "candidate_link";

const statusLabel: Record<string, string> = {
  needs_review: "待确认",
  human_confirmed: "已确认",
  rejected: "已驳回",
  inferred: "模型推断",
};

function text(value: unknown, fallback = "—"): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}
function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function aliases(value: unknown): string[] {
  try {
    const parsed = JSON.parse(text(value, "[]"));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}
function statusTone(status: unknown): "neutral" | "mint" | "warning" | "danger" {
  return status === "human_confirmed" ? "mint" : status === "rejected" ? "danger" : "warning";
}

export function StoryReviewPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [graph, setGraph] = useState<StoryGraph | null>(null);
  const [candidateLinks, setCandidateLinks] = useState<CandidateLink[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const [graphResult, linksResult] = await Promise.all([
      window.muxi.storyKnowledge.list({ projectId }) as Promise<IpcResult<StoryGraph>>,
      window.muxi.storyKnowledge.candidateLinks({ projectId }) as Promise<IpcResult<CandidateLink[]>>,
    ]);
    if (!graphResult.ok || !graphResult.data) {
      setError(graphResult.error || "剧情知识库加载失败");
      return;
    }
    setGraph(graphResult.data);
    if (linksResult.ok) setCandidateLinks(linksResult.data || []);
    else setError(linksResult.error || "高光关联加载失败");
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const evidenceCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of graph?.evidenceLinks || []) {
      const key = `${text(item.owner_type)}:${text(item.owner_id)}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [graph]);

  const entityNames = useMemo(() => new Map((graph?.entities || []).map((item) => [
    text(item.id), text(item.canonical_name, text(item.name)),
  ])), [graph]);

  const eventNames = useMemo(() => new Map((graph?.events || []).map((item) => [
    text(item.id), text(item.title),
  ])), [graph]);

  const threadEvents = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const item of graph?.threadEvents || []) {
      const key = text(item.thread_id);
      map.set(key, [...(map.get(key) || []), text(item.event_id)]);
    }
    return map;
  }, [graph]);

  const review = async (itemType: ReviewType, item: Row, reviewStatus: "needs_review" | "human_confirmed" | "rejected") => {
    const itemId = text(item.id);
    const key = `${itemType}:${itemId}`;
    setBusyKey(key); setError(null); setNotice(null);
    const result = await window.muxi.storyKnowledge.review({ projectId: projectId!, itemType, itemId, reviewStatus }) as IpcResult;
    setBusyKey(null);
    if (!result.ok) { setError(result.error || "更新审核状态失败"); return; }
    setNotice(reviewStatus === "human_confirmed" ? "已确认该条剧情信息。" : reviewStatus === "rejected" ? "已驳回该条剧情信息。" : "已重新标记为待确认。");
    await load();
  };

  const renderReviewActions = (type: ReviewType, item: Row) => {
    const id = text(item.id);
    const key = `${type}:${id}`;
    const status = text(item.review_status);
    return (
      <div className="flex items-center gap-1.5 flex-wrap">
        <Chip tone={statusTone(status)}>{statusLabel[status] || status}</Chip>
        {status !== "human_confirmed" && <Button size="sm" variant="primary" icon={Check} loading={busyKey === key} onClick={() => void review(type, item, "human_confirmed")}>确认</Button>}
        {status !== "rejected" && <Button size="sm" variant="danger" icon={X} loading={busyKey === key} onClick={() => void review(type, item, "rejected")}>驳回</Button>}
        {(status === "human_confirmed" || status === "rejected") && <Button size="sm" variant="ghost" onClick={() => void review(type, item, "needs_review")}>恢复待确认</Button>}
      </div>
    );
  };

  const renderEvidence = (type: ReviewType, item: Row) => {
    const count = evidenceCount.get(`${type}:${text(item.id)}`) || 0;
    return <span className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>证据 {count} 条</span>;
  };

  const pending = useMemo(() => {
    if (!graph) return 0;
    const rows = [...graph.entities, ...graph.relations, ...graph.events, ...graph.eventLinks, ...graph.threads, ...candidateLinks];
    return rows.filter((item) => item.review_status !== "human_confirmed" && item.review_status !== "rejected").length;
  }, [graph, candidateLinks]);

  if (!graph) return (
    <div className="space-y-3">
      <PageHeader icon={BookOpen} title="剧情知识校正" subtitle="审核 AI 从原片证据中提取的人物、事件和剧情线。" />
      {error ? <ErrorBanner>{error}</ErrorBanner> : <Panel padded>正在加载剧情知识…</Panel>}
    </div>
  );

  return (
    <div className="space-y-4">
      <PageHeader icon={BookOpen} eyebrow="STORY KNOWLEDGE" title="剧情知识校正"
        subtitle="逐项确认人物、关系、事件、因果和剧情线。只有人工确认的数据才会进入自动策划。"
        actions={<Chip tone={pending ? "warning" : "mint"}>{pending} 项待审核</Chip>} />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {notice && <NoticeBanner>{notice}</NoticeBanner>}
      <NoticeBanner tone="warning">AI 自动提取结果默认不代表事实。请核对原片证据与时间码；有歧义的人物不要强行合并。</NoticeBanner>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          ["人物/实体", graph.entities.length], ["事件", graph.events.length],
          ["关系与事件关联", graph.relations.length + graph.eventLinks.length], ["剧情线", graph.threads.length],
        ].map(([label, value]) => <Panel key={String(label)} padded><div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>{label}</div><div className="text-2xl font-semibold mt-1">{value}</div></Panel>)}
      </div>

      <Panel>
        <PanelHead title="人物与实体" icon={Users} meta={`${graph.entities.length} 项`} />
        <div className="divide-y" style={{ borderColor: "var(--color-border)" }}>
          {graph.entities.length === 0 ? <div className="p-4 text-sm" style={{ color: "var(--color-text-muted)" }}>尚未提取人物。请先完成内容理解。</div> : graph.entities.map((item) => (
            <div key={text(item.id)} className="p-3 space-y-2">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="font-medium">{text(item.canonical_name, text(item.name))}</div>
                  <div className="text-xs mt-1" style={{ color: "var(--color-text-muted)" }}>
                    {text(item.entity_type)} · 别名：{aliases(item.aliases_json).join("、") || "暂无"}
                  </div>
                  {text(item.description, "") && <p className="text-xs mt-1">{text(item.description)}</p>}
                </div>
                <div className="flex items-center gap-2 flex-wrap">{renderEvidence("entity", item)}{renderReviewActions("entity", item)}</div>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel>
        <PanelHead title="人物关系" icon={Link2} meta={`${graph.relations.length} 项`} />
        <div className="divide-y" style={{ borderColor: "var(--color-border)" }}>
          {graph.relations.length === 0 ? <div className="p-4 text-sm" style={{ color: "var(--color-text-muted)" }}>暂无人物关系。</div> : graph.relations.map((item) => (
            <div key={text(item.id)} className="p-3 flex items-start justify-between gap-3 flex-wrap">
              <div><div className="font-medium">{entityNames.get(text(item.subject_entity_id)) || "未知"} — {text(item.relation_type)} — {entityNames.get(text(item.object_entity_id)) || "未知"}</div><div className="text-xs mt-1" style={{ color: "var(--color-text-muted)" }}>{text(item.description)}</div></div>
              <div className="flex items-center gap-2 flex-wrap">{renderEvidence("relation", item)}{renderReviewActions("relation", item)}</div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel>
        <PanelHead title="剧情事件" icon={Clock3} meta={`${graph.events.length} 项`} />
        <div className="divide-y" style={{ borderColor: "var(--color-border)" }}>
          {graph.events.length === 0 ? <div className="p-4 text-sm" style={{ color: "var(--color-text-muted)" }}>暂无剧情事件。</div> : graph.events.map((item) => (
            <div key={text(item.id)} className="p-3 flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0"><div className="font-medium">{text(item.title)}</div><div className="text-xs mt-1" style={{ color: "var(--color-text-muted)" }}>第 {number(item.episode_order) + 1} 集 · {timecode(number(item.source_start_ms))}–{timecode(number(item.source_end_ms))} · {text(item.event_type)}</div><p className="text-xs mt-1">{text(item.description)}</p></div>
              <div className="flex items-center gap-2 flex-wrap">{renderEvidence("event", item)}{renderReviewActions("event", item)}</div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel>
        <PanelHead title="因果与事件关联" icon={Link2} meta={`${graph.eventLinks.length} 项`} />
        <div className="divide-y" style={{ borderColor: "var(--color-border)" }}>
          {graph.eventLinks.length === 0 ? <div className="p-4 text-sm" style={{ color: "var(--color-text-muted)" }}>暂无事件关联。</div> : graph.eventLinks.map((item) => (
            <div key={text(item.id)} className="p-3 flex items-start justify-between gap-3 flex-wrap">
              <div><div className="font-medium">{text(item.link_type)} · {eventNames.get(text(item.from_event_id)) || "未知事件"} → {eventNames.get(text(item.to_event_id)) || "未知事件"}</div><div className="text-xs mt-1">{text(item.description)}</div></div>
              <div className="flex items-center gap-2 flex-wrap">{renderEvidence("event_link", item)}{renderReviewActions("event_link", item)}</div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel>
        <PanelHead title="冲突、情绪与悬念线" icon={BookOpen} meta={`${graph.threads.length} 项`} />
        <div className="divide-y" style={{ borderColor: "var(--color-border)" }}>
          {graph.threads.length === 0 ? <div className="p-4 text-sm" style={{ color: "var(--color-text-muted)" }}>暂无剧情线。</div> : graph.threads.map((item) => {
            const ids = threadEvents.get(text(item.id)) || [];
            return <div key={text(item.id)} className="p-3 flex items-start justify-between gap-3 flex-wrap">
              <div><div className="font-medium">{text(item.title)}</div><div className="text-xs mt-1">{text(item.thread_type)} · {ids.map((id) => eventNames.get(id) || "未知事件").join(" → ") || "暂无事件"}</div><p className="text-xs mt-1">{text(item.description)}</p></div>
              <div className="flex items-center gap-2 flex-wrap">{renderEvidence("thread", item)}{renderReviewActions("thread", item)}</div>
            </div>;
          })}
        </div>
      </Panel>

      <Panel>
        <PanelHead title="高光与剧情关联" icon={Link2} meta={`${candidateLinks.length} 项`} />
        <div className="divide-y" style={{ borderColor: "var(--color-border)" }}>
          {candidateLinks.length === 0 ? <div className="p-4 text-sm" style={{ color: "var(--color-text-muted)" }}>尚无高光—事件关联。此处的确认会影响后续批量策划。</div> : candidateLinks.map((item) => (
            <div key={text(item.id)} className="p-3 flex items-start justify-between gap-3 flex-wrap">
              <div><div className="font-medium">{text(item.link_role)} · {text(item.candidate_reason, "高光候选")} → {text(item.event_title)}</div><div className="text-xs mt-1">{text(item.thread_title, "未关联剧情线")} · {timecode(number(item.candidate_start_ms))}–{timecode(number(item.candidate_end_ms))}</div></div>
              <div className="flex items-center gap-2 flex-wrap">{renderReviewActions("candidate_link", item)}</div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
