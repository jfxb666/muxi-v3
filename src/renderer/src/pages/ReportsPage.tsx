import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { BarChart3, RefreshCw, AlertTriangle } from "lucide-react";
import { PageHeader, Panel, PanelHead, ErrorBanner } from "../components/ui";

interface BatchReport {
  batch: {
    id: string; name: string; status: string; targetCount: number; minCount: number; maxCount: number;
    platform: string; aspectRatio: string; dedupeThreshold: number;
  };
  funnel: {
    target: number; approvedCandidates: number; evidenceEligible: number; inferredCandidates: number;
    variants: number; validVariants: number; renderJobs: number; renderCompleted: number;
    qaPassed: number; approved: number; failed: number;
  };
  strategyBreakdown: Array<{
    strategy: string; variants: number; validVariants: number; rendered: number; approved: number; avgDurationSec: number | null;
  }>;
  failures: Array<{ code: string; message: string; count: number }>;
  avgRenderSeconds: number | null;
  analysisRuns: number;
  apiUsage: {
    scope: "project";
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number | null;
    pricedRuns: number;
    note: string;
  };
  note: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

const funnelLabels: Array<[keyof BatchReport["funnel"], string]> = [
  ["target", "目标条数"],
  ["approvedCandidates", "已通过候选"],
  ["evidenceEligible", "有证据候选"],
  ["variants", "生成方案"],
  ["validVariants", "校验通过方案"],
  ["renderCompleted", "渲染完成"],
  ["qaPassed", "QA 通过"],
  ["approved", "人工批准"],
];

export function ReportsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [reports, setReports] = useState<BatchReport[]>([]);
  const [batchId, setBatchId] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.reports.list({ projectId })) as IpcResult;
    if (!res.ok) { setError(res.error || "加载报告失败"); return; }
    const list = (res.data as BatchReport[]) || [];
    setReports(list);
    setBatchId((previous) => (list.some((report) => report.batch.id === previous) ? previous : (list[0]?.batch.id || "")));
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const report = reports.find((item) => item.batch.id === batchId);
  const maxFunnel = Math.max(1, ...(report ? funnelLabels.map(([key]) => report.funnel[key]) : [1]));

  return (
    <div className="mui-page mui-page-tight">
      <PageHeader
        helpArticleId="batch-reports"
        eyebrow="数据洞察"
        icon={BarChart3}
        title="批次报告"
        subtitle="从目标到批准的本地漏斗。每个数字都来自批次、候选、方案、渲染任务和审批记录，实时读取本机数据库。"
        actions={(
          <button className="mui-btn" onClick={load}>
            <RefreshCw size={13} /> 刷新
          </button>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="batch-reports">{error}</ErrorBanner>}

      {reports.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">暂无批次报告</p>
          <p className="text-sm">创建批次并生成方案后，这里会出现真实漏斗数据。</p>
        </div>
      ) : (
        <div className="space-y-5">
          <select className="px-3 py-2 rounded text-sm" value={batchId} onChange={(event) => setBatchId(event.target.value)}
            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
            {reports.map((item) => <option key={item.batch.id} value={item.batch.id}>{item.batch.name || item.batch.id.slice(0, 8)}</option>)}
          </select>

          {report && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {funnelLabels.map(([key, label], index) => {
                  const value = report.funnel[key];
                  const prevKey = index > 0 ? funnelLabels[index - 1][0] : null;
                  const prev = prevKey !== null ? report.funnel[prevKey] : null;
                  // 转化率只在有可靠分母（上一步数量 > 0）时展示，分母为 0 不显示虚假百分比。
                  const rate = prev !== null && prev > 0 ? Math.round((value / prev) * 100) : null;
                  const width = Math.max(4, (value / maxFunnel) * 100);
                  return (
                    <div key={key} className="mui-stat" title={`口径：该批次累计统计，来自本机数据库`}>
                      <div className="mui-stat-label">{label}</div>
                      <div className="mui-stat-value">{value}</div>
                      {rate !== null && <div className="mui-stat-note">较上一步转化 {rate}%</div>}
                      <div className="mt-2 h-1 rounded-full overflow-hidden" style={{ background: "var(--color-border)" }}>
                        <div className="h-full rounded-full" style={{ width: `${width}%`, background: "var(--color-primary)" }} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="text-[10px] leading-relaxed" style={{ color: "var(--color-text-dim)" }}>
                口径说明：漏斗为该批次全量累计统计；「目标条数」来自批次设置，其余来自候选/方案/渲染/审批记录。平均渲染耗时按已完成的渲染任务平均。API 成本为项目累计口径（非单批次），未设置单价时不显示金额。
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <div className="p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>平台 / 画幅</div>
                  <div className="text-sm font-medium mt-1">{report.batch.platform} · {report.batch.aspectRatio}</div>
                </div>
                <div className="p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>平均渲染耗时</div>
                  <div className="text-sm font-medium mt-1">{report.avgRenderSeconds === null ? "—" : `${report.avgRenderSeconds}s`}</div>
                </div>
                <div className="p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>分析运行 / 失败任务</div>
                  <div className="text-sm font-medium mt-1">{report.analysisRuns} / {report.funnel.failed}</div>
                </div>
                <div className="p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>API 成本估算（项目累计）</div>
                  <div className="text-sm font-medium mt-1">
                    {report.apiUsage.estimatedCostUsd === null ? "未设置单价" : `$${report.apiUsage.estimatedCostUsd.toFixed(4)}`}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: "var(--color-text-muted)" }}>
                    {report.apiUsage.inputTokens.toLocaleString()} 输入 / {report.apiUsage.outputTokens.toLocaleString()} 输出 token
                  </div>
                </div>
                <div className="p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>成本口径</div>
                  <div className="text-[11px] mt-1" style={{ color: "var(--color-text-muted)" }}>{report.apiUsage.note}</div>
                </div>
              </div>

              {report.funnel.inferredCandidates > 0 && (
                <div className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-warning)", color: "var(--color-warning)" }}>
                  <AlertTriangle size={12} className="inline mr-1" />
                  {report.funnel.inferredCandidates} 条已通过候选缺少证据，未进入自动方案；可在高光审核页人工核实。
                </div>
              )}

              <div>
                <h2 className="text-sm font-bold mb-2">策略对比</h2>
                <table className="w-full text-xs">
                  <thead>
                    <tr style={{ color: "var(--color-text-muted)" }}>
                      <th className="text-left py-2">策略</th><th className="text-right">方案</th><th className="text-right">校验通过</th>
                      <th className="text-right">已渲染</th><th className="text-right">已批准</th><th className="text-right">平均时长</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.strategyBreakdown.map((row) => (
                      <tr key={row.strategy} style={{ borderTop: "1px solid var(--color-border)" }}>
                        <td className="py-2">{row.strategy}</td>
                        <td className="text-right">{row.variants}</td>
                        <td className="text-right">{row.validVariants}</td>
                        <td className="text-right">{row.rendered}</td>
                        <td className="text-right">{row.approved}</td>
                        <td className="text-right">{row.avgDurationSec === null ? "—" : `${row.avgDurationSec}s`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <h2 className="text-sm font-bold mb-2">失败与阻断</h2>
                {report.failures.length === 0 ? (
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>暂无失败任务。</div>
                ) : (
                  <div className="space-y-1">
                    {report.failures.map((failure) => (
                      <div key={`${failure.code}-${failure.message}`} className="flex items-center justify-between px-3 py-2 rounded text-xs"
                        style={{ background: "var(--color-surface)", border: "1px solid var(--color-error)" }}>
                        <span>{failure.code} · {failure.message || "无错误信息"}</span>
                        <span className="font-medium">{failure.count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>{report.note}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
