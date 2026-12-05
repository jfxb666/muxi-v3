import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, CheckCircle2, Clock, Download, Film, FolderOpen, History,
  Loader2, Play, Rocket, ShieldCheck, XCircle,
} from "lucide-react";
import {
  Chip, EmptyState, ErrorBanner, Field, formatDateTime, InlineNote, NoticeBanner, PageHeader,
  Panel, PanelHead, ProgressBar, StatCard, formatBytes, fileNameOf, cx,
} from "../components/ui";

import { WorkflowStageFrame } from "../components/WorkflowStageFrame";
import { DualDeliveryPanel } from "../components/DualDeliveryPanel";
import { readDeliveryEntry } from "../lib/delivery-deep-link";
interface ExportCandidate {
  render_job_id: string;
  output_path: string;
  created_at: string;
  completed_at?: string | null;
  variant_title: string | null;
  batch_name: string | null;
  qa_status: string | null;
  approval_decision: string | null;
  exported_at: string | null;
  export_path: string | null;
  file_size_bytes: number | null;
}

interface ExportRecord {
  id: string;
  target_path: string;
  file_name: string;
  status: string;
  file_size_bytes: number | null;
  created_at: string;
  completed_at: string | null;
  format: string;
  error_message?: string | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function defaultFileName(candidate: ExportCandidate | null): string {
  const title = candidate?.variant_title || candidate?.batch_name || "MUXI-成片";
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  return `${title.replace(/[<>:"/\\|?*]/g, "_")}-${stamp}.mp4`;
}

export function ExportPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedRenderJobId = searchParams.get("renderJobId") || "";
  const entry = readDeliveryEntry(searchParams);
  const requestedPlanId = entry.planId;
  const [candidates, setCandidates] = useState<ExportCandidate[]>([]);
  const [records, setRecords] = useState<ExportRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [targetDir, setTargetDir] = useState("");
  const [fileName, setFileName] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadRequestRef = useRef(0);

  const load = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++loadRequestRef.current;
    const [candidatesResult, recordsResult] = await Promise.all([
      window.muxi.exports.candidates({ projectId }) as Promise<IpcResult>,
      window.muxi.exports.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (requestId !== loadRequestRef.current) return;
    if (candidatesResult.ok) {
      const rows = (candidatesResult.data as ExportCandidate[]) || [];
      setCandidates(rows);
      setSelectedId((current) => rows.some((row) => row.render_job_id === requestedRenderJobId)
        ? requestedRenderJobId
        : rows.some((row) => row.render_job_id === current) ? current : (rows[0]?.render_job_id || ""));
    } else {
      setError(candidatesResult.error || "加载成片失败");
    }
    if (recordsResult.ok) setRecords((recordsResult.data as ExportRecord[]) || []);
  }, [projectId, requestedRenderJobId]);

  useEffect(() => {
    void load();
    return () => { loadRequestRef.current += 1; };
  }, [load]);

  const selected = useMemo(
    () => candidates.find((item) => item.render_job_id === selectedId) ?? null,
    [candidates, selectedId],
  );

  useEffect(() => {
    if (selected) setFileName(defaultFileName(selected));
  }, [selectedId]);

  const stats = useMemo(() => ({
    ready: candidates.filter((candidate) => candidate.qa_status !== "failed" && candidate.approval_decision === "approved").length,
    passed: candidates.filter((candidate) => candidate.qa_status === "passed").length,
    pendingApproval: candidates.filter((candidate) => candidate.qa_status !== "failed" && candidate.approval_decision !== "approved").length,
    exported: records.filter((record) => record.status === "exported").length,
  }), [candidates, records]);

  const blockedReason = !selected
    ? "请选择一条已完成渲染的成片"
    : selected.qa_status === "failed"
    ? "QA 未通过，不能导出"
    : selected.approval_decision !== "approved"
    ? "尚未人工批准，不能导出"
    : !targetDir
    ? "请选择导出目录"
    : !fileName.trim()
    ? "请填写文件名"
    : null;

  const chooseDirectory = async () => {
    const result = (await window.muxi.dialog.selectDirectory()) as IpcResult;
    if (result.ok && result.data) setTargetDir(result.data as string);
  };

  const handleExport = async () => {
    setError(null);
    setNotice(null);
    if (!selected || blockedReason) return;
    setExporting(true);
    const result = (await window.muxi.exports.export({
      renderJobId: selected.render_job_id,
      targetDir,
      fileName: fileName.trim(),
      overwrite,
    })) as IpcResult;
    setExporting(false);
    if (!result.ok) {
      setError(result.error || "导出失败");
      return;
    }
    const record = result.data as ExportRecord;
    setNotice(`导出完成：${record.target_path}（${formatBytes(record.file_size_bytes)}，已校验可解码并写入 SHA-256）`);
    await load();
  };

  const qaTone = selected?.qa_status === "passed" ? "mint" : selected?.qa_status === "warning" ? "warning" : selected?.qa_status === "failed" ? "danger" : "neutral";
  const approvalTone = selected?.approval_decision === "approved" ? "mint" : selected?.approval_decision === "rejected" ? "danger" : "warning";

  return (
    <WorkflowStageFrame stageKey="export">
    <div className="mui-page mui-page-tight">
      <PageHeader
        helpArticleId="export-delivery"
        eyebrow="交付中心"
        icon={Download}
        title="导出成片"
        subtitle="渲染、QA、人工批准与最终导出是四个独立状态。导出会把已批准成片复制到指定位置并再次校验。"
        actions={(
          <>
            <Chip tone="mint">
              <ShieldCheck size={10} /> 导出后校验可解码
            </Chip>
            <Chip tone="primary">MP4 · 原片直出</Chip>
          </>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="export-history-overwrite">{error}</ErrorBanner>}
      {notice && (
        <div data-testid="export-notice" className="mb-3">
          <NoticeBanner>{notice}</NoticeBanner>
        </div>
      )}

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 mb-3">
        <StatCard label="可导出成片" value={stats.ready} note="QA 非失败且已批准" icon={Rocket} tone="mint" />
        <StatCard label="QA 通过" value={stats.passed} note="最近一次 QA 结论" icon={CheckCircle2} tone="mint" />
        <StatCard label="待人工批准" value={stats.pendingApproval} note="批准后才能导出" icon={Clock} tone="warning" />
        <StatCard label="已导出" value={stats.exported} note="包含 SHA-256 记录" icon={History} tone="primary" />
      </div>

      {projectId && (
        <DualDeliveryPanel projectId={projectId} initialPlanId={entry.planId} initialVariantId={entry.variantId} initialAudit={entry.audit} />
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[380px_minmax(0,1fr)] gap-3 items-start">
        <div className="space-y-3">
          <Panel>
            <PanelHead title="已渲染成片" icon={Film} meta={`${candidates.length}`} />
            <div className="p-2.5 max-h-[235px] overflow-auto mui-scroll space-y-1">
              {candidates.length === 0 ? (
                <EmptyState icon={Film} title="还没有已完成渲染的成片" hint="先在组合编排保存并校验方案，再启动渲染。" />
              ) : candidates.map((candidate) => {
                const active = candidate.render_job_id === selectedId;
                const exported = !!candidate.exported_at;
                return (
                  <button
                    key={candidate.render_job_id}
                    className={cx("w-full text-left rounded-lg px-2.5 py-2 transition-colors", active && "ring-1 ring-[var(--color-primary)]")}
                    style={{ background: active ? "rgba(169,182,196,0.12)" : "var(--glass-bg-soft)" }}
                    onClick={() => setSelectedId(candidate.render_job_id)}
                  >
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[10.5px] truncate">{candidate.variant_title || candidate.batch_name || "单片段成片"}</div>
                        <div className="text-[9px] truncate mt-0.5" style={{ color: "var(--color-text-dim)" }}>{fileNameOf(candidate.output_path)}</div>
                      </div>
                      <Chip tone={candidate.qa_status === "passed" ? "mint" : candidate.qa_status === "warning" ? "warning" : candidate.qa_status === "failed" ? "danger" : "neutral"}>
                        QA {candidate.qa_status || "缺少"}
                      </Chip>
                    </div>
                    <div className="flex items-center gap-2 mt-1 text-[9px]">
                      <span style={{ color: candidate.approval_decision === "approved" ? "var(--color-mint)" : "var(--color-warning)" }}>
                        {candidate.approval_decision === "approved" ? "已批准" : candidate.approval_decision === "rejected" ? "已驳回" : "待批准"}
                      </span>
                      {exported && <span style={{ color: "var(--color-primary-soft)" }}>已导出过 · {formatDateTime(candidate.exported_at)}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </Panel>

          <Panel>
            <PanelHead title="导出设置" icon={Download} meta="只支持真实落盘参数" />
            <div className="p-3 space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <div className="mui-eyebrow">输出格式</div>
                  <div className="text-[11px] mt-1">MP4 <span style={{ color: "var(--color-text-dim)" }}>· 跟随源文件</span></div>
                </div>
                <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <div className="mui-eyebrow">编码方式</div>
                  <div className="text-[11px] mt-1">流复制 <span style={{ color: "var(--color-text-dim)" }}>· 不转码</span></div>
                </div>
              </div>
              <InlineNote tone="neutral" icon={AlertTriangle}>
                当前版本不会伪装分辨率/码率转码选项。导出直接复制已渲染成片，因此画质与渲染结果一致。
              </InlineNote>
              <Field label="保存目录">
                <div className="flex gap-1.5">
                  <input
                    className="mui-input flex-1 !py-1.5 !text-[10.5px]"
                    readOnly
                    value={targetDir}
                    placeholder="选择最终保存位置"
                  />
                  <button data-testid="export-choose-dir" className="mui-btn flex-shrink-0 !px-2.5 !py-1.5" onClick={chooseDirectory} title="选择目录">
                    <FolderOpen size={13} />
                  </button>
                </div>
              </Field>
              <Field label="文件名">
                <input
                  data-testid="export-file-name"
                  className="mui-input !py-1.5 !text-[10.5px]"
                  value={fileName}
                  onChange={(event) => setFileName(event.target.value)}
                  placeholder="例如：成片-001.mp4"
                />
              </Field>
              <label className="flex items-center gap-2 text-[10.5px] cursor-pointer" style={{ color: "var(--color-text-muted)" }}>
                <input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
                允许覆盖同名文件（关闭时会拒绝覆盖并报错）
              </label>
              {blockedReason && (
                <div className="text-[10px] rounded-lg px-2.5 py-2"
                  style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning)", color: "#E8C97A" }}>
                  {blockedReason}
                </div>
              )}
              <button
                data-testid="export-submit"
                className="mui-btn mui-btn-primary w-full !py-2 !text-[12px]"
                onClick={handleExport}
                disabled={!!blockedReason || exporting}
              >
                {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                {exporting ? "导出并校验中…" : "导出到指定位置"}
              </button>
              <div className="flex items-center gap-1 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
                <ShieldCheck size={10} /> 导出记录包含路径、大小、格式与 SHA-256。
              </div>
            </div>
          </Panel>
        </div>

        <div className="space-y-3 min-w-0">
          <Panel>
            <PanelHead
              title={selected ? fileNameOf(selected.output_path) : "成片预览"}
              icon={Play}
              meta={selected ? `渲染于 ${formatDateTime(selected.created_at)}` : undefined}
              actions={selected && (
                <div className="flex items-center gap-1">
                  <Chip tone={approvalTone as "mint" | "danger" | "warning"}>
                    {selected.approval_decision === "approved" ? "已批准" : selected.approval_decision === "rejected" ? "已驳回" : "待批准"}
                  </Chip>
                  <Chip tone={qaTone as "mint" | "warning" | "danger" | "neutral"}>
                    QA {selected.qa_status || "缺少"}
                  </Chip>
                </div>
              )}
            />
            <div className="p-2.5">
              {selected ? (
                <div className="mui-player" style={{ aspectRatio: "16 / 9", maxHeight: 390 }}>
                  <video
                    key={selected.render_job_id}
                    src={`muxi-media://render/${selected.render_job_id}`}
                    controls
                    preload="metadata"
                  />
                  <div className="mui-player-shade" />
                  <div className="absolute left-3 top-3 rounded-lg px-2.5 py-1 text-[9.5px]"
                    style={{ background: "rgba(16,14,10,0.66)", border: "1px solid rgba(169,182,196,0.3)", color: "var(--color-text-muted)" }}>
                    渲染输出 · 原片直出
                  </div>
                </div>
              ) : (
                <EmptyState icon={Play} title="没有可预览的成片" hint="选择左侧已渲染成片，或在组合编排完成一次渲染。" />
              )}
            </div>
          </Panel>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Panel>
              <PanelHead title="导出门禁" icon={ShieldCheck} meta="三项业务条件全部满足才能导出" />
              <div className="p-3 space-y-2">
                {!selected ? (
                  <div className="text-[10px] leading-relaxed" style={{ color: "var(--color-text-dim)" }}>
                    选择成片后显示逐项门禁结果。还没有成片时，先在组合编排保存并校验方案，再启动渲染。
                  </div>
                ) : (
                  <>
                    <SummaryRow ok label="渲染已完成" value={`渲染于 ${formatDateTime(selected.created_at)}`} />
                    <SummaryRow
                      ok={selected.qa_status !== "failed"}
                      label="QA 非失败"
                      value={selected.qa_status || "缺少 QA 报告"}
                      action={selected.qa_status === "failed"
                        ? <button className="mui-btn !px-2 !py-1 !text-[9.5px] flex-shrink-0" title="在任务中心查看 QA 检查项与失败原因"
                            onClick={() => navigate(`/project/${projectId}/tasks`)}>前往任务中心</button>
                        : undefined}
                    />
                    <SummaryRow
                      ok={selected.approval_decision === "approved"}
                      label="人工批准"
                      value={selected.approval_decision === "approved" ? "已批准" : selected.approval_decision === "rejected" ? "已驳回" : "待批准"}
                      action={selected.approval_decision !== "approved"
                        ? <button className="mui-btn !px-2 !py-1 !text-[9.5px] flex-shrink-0" title="在任务中心完成人工交付审核"
                            onClick={() => navigate(`/project/${projectId}/tasks`)}>前往任务中心</button>
                        : undefined}
                    />
                    <SummaryRow ok={!!targetDir} label="输出目录" value={targetDir ? "已选择" : "未选择"} />
                    <SummaryRow ok={!!fileName.trim()} label="文件名" value={fileName || "未填写"} />
                    <SummaryRow ok={!!selected.output_path} label="渲染源文件" value={fileNameOf(selected.output_path)} />
                    <div className="text-[9.5px] break-all pt-1" style={{ color: "var(--color-text-dim)" }}>{selected.output_path}</div>
                  </>
                )}
              </div>
            </Panel>

            <Panel>
              <PanelHead title="导出任务" icon={Rocket} actions={<Chip tone={exporting ? "primary" : notice ? "mint" : "neutral"}>{exporting ? "进行中" : notice ? "已完成" : "待开始"}</Chip>} />
              <div className="p-3">
                <ProgressBar
                  value={notice ? 100 : 0}
                  tone={notice ? "mint" : "primary"}
                  indeterminate={exporting}
                  ariaLabel="导出进度"
                />
                <div className="mt-2 text-[10px] leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
                  {exporting
                    ? "正在复制成片并校验目标文件可解码性，请稍候。"
                    : notice
                    ? notice
                    : "点击「导出到指定位置」后会执行真实复制、存在性检查、解码校验和 SHA-256 计算。"}
                </div>
                {selected?.export_path && (
                  <div className="mt-2 text-[9.5px] break-all" style={{ color: "var(--color-primary-soft)" }}>
                    最近导出：{selected.export_path}
                  </div>
                )}
              </div>
            </Panel>
          </div>
        </div>
      </div>

      <Panel className="mt-3">
        <PanelHead title="导出历史" icon={History} meta={`${records.length} 条`} />
        {records.length === 0 ? (
          <div className="p-4 text-center text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>暂无导出记录</div>
        ) : (
          <div className="mui-table-wrap !border-0">
            <table>
              <thead>
                <tr>
                  <th>文件</th>
                  <th>目标路径</th>
                  <th>大小</th>
                  <th>格式</th>
                  <th>状态</th>
                  <th>时间</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {records.map((record) => (
                  <tr key={record.id}>
                    <td>{record.file_name}</td>
                    <td className="max-w-[420px] truncate" title={record.target_path}>{record.target_path}</td>
                    <td>{formatBytes(record.file_size_bytes)}</td>
                    <td>{record.format?.toUpperCase() || "MP4"}</td>
                    <td>
                      <span style={{ color: record.status === "exported" ? "var(--color-mint)" : record.status === "failed" ? "var(--color-error)" : "var(--color-text-muted)" }}>
                        {record.status === "exported" ? "已导出" : record.status === "failed" ? "失败" : record.status}
                      </span>
                      {record.error_message && <div className="text-[9px] mt-0.5" style={{ color: "var(--color-error)" }}>{record.error_message.slice(0, 90)}</div>}
                    </td>
                    <td>{formatDateTime(record.completed_at || record.created_at)}</td>
                    <td>
                      {record.status === "exported" && (
                        <button className="mui-icon-btn !w-7 !h-7" title="打开所在位置" onClick={() => window.muxi.shell.showItemInFolder(record.target_path)}>
                          <FolderOpen size={12} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
    </WorkflowStageFrame>
  );
}

function SummaryRow({ ok, label, value, action }: { ok: boolean; label: string; value: string; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-[10.5px]">
      {ok
        ? <CheckCircle2 size={12} style={{ color: "var(--color-mint)" }} />
        : <XCircle size={12} style={{ color: "var(--color-warning)" }} />}
      <span style={{ color: "var(--color-text-muted)" }}>{label}</span>
      <span className="ml-auto text-right truncate max-w-[46%]" style={{ color: ok ? "var(--color-text)" : "var(--color-warning)" }}>{value}</span>
      {action}
    </div>
  );
}
