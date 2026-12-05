import { useEffect, useRef, useState } from "react";
import { FolderOpen, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { Chip, InlineNote } from "./ui";
import { auditIssueLine, auditKindCopy, auditSummary, buildAuditReport, sortAuditIssues } from "../lib/delivery-audit-view";
import { buildCleanupList } from "../../../shared/cleanup-list";
import { policyBenchText } from "../../../shared/policy-bench";
import { overlayBindingText } from "../../../shared/overlay-bench";
import { auditDelta, auditDeltaText } from "../../../shared/audit-delta";
import { copyText } from "../lib/delivery-report";
import type { DeliveryAuditDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 自检面板：把「数据说不通」摆到界面上。
 *
 * 审计只读、只报不修，所以这里的措辞也必须克制——它不做猜测，也不承诺修好，
 * 只说明哪一条任务的状态与产物互相矛盾，以及能做什么。
 */
export function DeliveryAuditPanel({
  audit,
  busy,
  onRun,
  ranNote,
}: {
  audit: DeliveryAuditDto | null;
  busy: string;
  onRun: () => void;
  ranNote?: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  // 自检不会自己刷新，标出它有多旧（§26.78）。
  // 两次自检之间残留的变化：用户最想知道「我刚删的生效了吗」（§26.76）。
  const previousRef = useRef<DeliveryAuditDto | null>(null);
  const [delta, setDelta] = useState<string | null>(null);
  useEffect(() => {
    if (!audit) return;
    const text = auditDeltaText(auditDelta(previousRef.current, audit));
    previousRef.current = audit;
    setDelta(text);
  }, [audit]);
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const issues = audit ? sortAuditIssues(audit.issues) : [];
  const cleanup = audit ? buildCleanupList(audit) : null;
  // 两条待定口径的实测：拍板之前先看数字（§26.82）。
  const benchText = audit?.policy ? policyBenchText(audit.policy) : null;
  const overlayText = audit?.overlays ? overlayBindingText(audit.overlays) : null;
  const overlayIssues = audit?.overlayIssues ?? [];

  return (
    <div className="px-3 pt-2" data-testid="delivery-audit">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
          disabled={busy !== ""}
          onClick={onRun}
          title={
            audit && audit.issues.length > 0
              ? "只读检查：删过残留目录之后点这里刷新结论，自检不会自动重跑"
              : "只读检查：已完成却没产物、已取消却挂产物、产物行丢失、素材与草稿残留"
          }
        >
          {busy === "audit" ? <Loader2 size={10} className="animate-spin" /> : <ShieldCheck size={10} />}{" "}
          {audit && audit.issues.length > 0 ? "重新自检" : "自检"}
        </button>
        {audit && audit.issues.length > 0 && (
          <button
            className="mui-chip text-[9px]"
            data-testid="audit-copy"
            onClick={() => {
              void copyText(buildAuditReport(audit)).then((ok) => {
                setCopied(ok ? "ok" : "fail");
                window.setTimeout(() => setCopied(""), 2000);
              });
            }}
          >
            {copied === "ok" ? "已复制" : copied === "fail" ? "复制失败" : "复制自检报告"}
          </button>
        )}
        {/* 有可清目录才给这一项：清理清单是给人拿去用的，MUXI 自己不删（§26.73）。 */}
        {audit && cleanup !== null && (
          <button
            className="mui-chip text-[9px]"
            data-testid="audit-copy-cleanup"
            onClick={() => {
              void copyText(cleanup).then((ok) => {
                setCopied(ok ? "ok" : "fail");
                window.setTimeout(() => setCopied(""), 2000);
              });
            }}
          >
            {copied === "ok" ? "已复制" : copied === "fail" ? "复制失败" : "复制清理清单"}
          </button>
        )}
        {audit && (
          <span className="text-[9.5px]" style={{ color: audit.issues.length > 0 ? "var(--color-warning)" : "var(--color-mint)" }}>
            {auditSummary(audit)}
          </span>
        )}
        {issues.length > 0 && (
          <button
            className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起明细" : "明细（" + issues.length + "）"}
          </button>
        )}
      </div>
      {delta && (
        <InlineNote tone="mint" icon={ShieldCheck}>
          <span className="text-[9px]" data-testid="audit-delta">
            {delta}
          </span>
        </InlineNote>
      )}
      {overlayText && (
        <p className="mt-1 text-[9px] text-ink/55" data-testid="overlay-bench">
          {overlayText}
        </p>
      )}
      {overlayIssues.length > 0 && (
        <ul className="mt-1 space-y-0.5" data-testid="overlay-issues">
          {overlayIssues.map((item) => (
            <li key={item.kind + item.path} className="text-[9px] text-ink/55">
              {item.kind === "outro" ? "片尾" : "模板"}「{item.name}」的素材没登记：{item.path}
            </li>
          ))}
        </ul>
      )}
      {benchText && (
        <p className="mt-1 text-[9px] text-ink/55" data-testid="policy-bench">
          {benchText}
        </p>
      )}
      {ranNote && (
        <InlineNote tone="neutral" icon={undefined}>
          <span className="text-[9px]" data-testid="audit-ran-note">
            {ranNote}
          </span>
        </InlineNote>
      )}
      {audit && issues.length > 0 && (
        <InlineNote tone="warning" icon={XCircle}>
          <span className="text-[9px]">
            这些任务的状态与产物互相矛盾；自检只报告，不会自动改写任何数据。
          </span>
        </InlineNote>
      )}
      {expanded && issues.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {issues.map((issue) => (
            <li key={issue.jobId + issue.kind} className="text-[9px]" style={{ color: "var(--color-text-muted)" }}>
              <Chip tone="warning">{auditKindCopy(issue.kind).label}</Chip>
              <span className="ml-1">{auditIssueLine(issue).slice(auditKindCopy(issue.kind).label.length + 1)}</span>
              <div className="ml-1 text-[8.5px]" style={{ color: "var(--color-text-dim)" }}>
                {auditKindCopy(issue.kind).hint}
              </div>
              {/* 有具体的磁盘位置就给一个「去看一眼」；删不删仍然是用户的决定（§26.72）。 */}
              {issue.path && (
                <button
                  className="mui-btn ml-1 !px-1.5 !py-0.5 !text-[8.5px]"
                  data-testid={`audit-open-${issue.jobId || issue.editPlanId}`}
                  onClick={() => void window.muxi.shell.showItemInFolder(issue.path!)}
                  title="在系统文件管理器里定位"
                >
                  <FolderOpen size={9} /> 在文件夹中打开
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
