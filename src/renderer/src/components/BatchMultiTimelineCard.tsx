import { useState } from "react";
import { CheckCircle2, FolderOpen, Layers, Loader2, ShieldAlert } from "lucide-react";
import type { BatchDraftExportResultDto } from "../../../shared/schemas/delivery-ipc";
import { Chip, InlineNote } from "./ui";

interface BatchOption {
  id: string;
  name: string;
}

interface BatchMultiTimelineCardProps {
  projectId: string;
  batches: BatchOption[];
  selectedBatchId: string;
  disabled?: boolean;
}

/**
 * 批次级「一草稿多时间线」剪映交付卡片（SPEC-10 §26.5 / §26.149）。
 *
 * 将同批次已校验的多个 CEP 方案一次性装入同一条剪映草稿的多条时间线；
 * 若本机为剪映 11.x 加密草稿库，自动安全输出到项目独立草稿目录，不触碰原草稿库。
 */
export function BatchMultiTimelineCard({
  projectId,
  batches,
  selectedBatchId,
  disabled = false,
}: BatchMultiTimelineCardProps) {
  const [preferPortable, setPreferPortable] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BatchDraftExportResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effectiveBatchId = selectedBatchId || batches[0]?.id || "";
  if (!effectiveBatchId) return null;

  const handleExport = async () => {
    setRunning(true);
    setError(null);
    try {
      const response = await window.muxi.delivery.exportBatchDraft({
        projectId,
        batchId: effectiveBatchId,
        preferPortableBundle: preferPortable,
      });
      if (!response.ok) {
        setError(response.message || response.error || "导出批次多时间线剪映草稿失败");
        return;
      }
      setResult(response.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      className="rounded-[6px] p-3 text-[11px]"
      style={{ border: "1px solid var(--color-border-strong)", background: "var(--color-surface-subtle)" }}
      data-testid="batch-multi-timeline-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers size={14} />
          <span className="font-semibold">批次多时间线剪映草稿（一草稿横向对比）</span>
          <Chip tone="primary">兼容 11.x 自动降级</Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[10.5px] text-[var(--color-text-muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={preferPortable}
              onChange={(event) => setPreferPortable(event.target.checked)}
              disabled={running || disabled}
            />
            强制输出到项目独立草稿包
          </label>
          <button
            type="button"
            className="mui-btn mui-btn-primary !px-2.5 !py-1 !text-[11px]"
            disabled={running || disabled}
            onClick={() => void handleExport()}
            data-testid="export-batch-multi-timeline-btn"
          >
            {running ? <Loader2 size={12} className="animate-spin" /> : <Layers size={12} />}
            {running ? "正在装配多时间线…" : "生成同批次多时间线草稿"}
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-2">
          <InlineNote tone="danger" icon={ShieldAlert}>{error}</InlineNote>
        </div>
      )}

      {result && (
        <div className="mt-2.5 space-y-1.5 rounded-[5px] p-2.5" style={{ background: "var(--color-surface)" }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <CheckCircle2 size={13} style={{ color: "var(--color-success)" }} />
              <span className="font-medium">{result.draftName}</span>
              <Chip tone={result.deliveryMode === "system_library" ? "mint" : "warning"}>
                {result.deliveryMode === "system_library" ? "已直写系统草稿库" : "项目独立草稿包"}
              </Chip>
              <Chip tone="neutral">{result.timelineCount} 条时间线</Chip>
              <Chip tone="neutral">结构自检 {result.checksPassed}/{result.checksTotal}</Chip>
            </div>
            <button
              type="button"
              className="mui-btn !px-2 !py-0.5 !text-[10.5px]"
              onClick={() => void window.muxi.shell.showItemInFolder(result.draftPath)}
            >
              <FolderOpen size={11} />
              打开草稿目录
            </button>
          </div>
          <div className="text-[10.5px] text-[var(--color-text-muted)]">{result.modeNote}</div>
          <div className="text-[10px] text-[var(--color-text-muted)] break-all">路径：{result.draftPath}</div>
        </div>
      )}
    </div>
  );
}
