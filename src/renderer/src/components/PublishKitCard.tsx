import { CheckCircle2, Copy, Download, Loader2, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AppWorkflowKind,
  CoverPosterStyle,
  ExportPublishKitResultDto,
} from "../../../shared/duanju-ipc";
import { toSafeUiError } from "../../../shared/ui-error";
import type { ToastTone } from "./ToastHost";

interface PublishKitCardProps {
  sessionId: string;
  workflowKind: AppWorkflowKind;
  clipCount: number;
  description: string;
  onOpenPath: (targetPath: string) => Promise<void>;
  onToast?: (message: string, tone?: ToastTone) => void;
}

export function PublishKitCard({
  sessionId,
  workflowKind,
  description,
  onOpenPath,
  onToast,
}: PublishKitCardProps) {
  const [exporting, setExporting] = useState(false);
  const exportReason = exporting ? "正在导出发布运营套件，请稍候" : undefined;
  const [coverStyle, setCoverStyle] = useState<CoverPosterStyle>("viral_yellow");
  const [result, setResult] = useState<ExportPublishKitResultDto | null>(null);

  useEffect(() => {
    setResult(null);
  }, [sessionId]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await window.muxi.exportPublishKit({
        sessionId,
        workflowKind,
        coverStyle,
      });
      setResult(res);
      onToast?.(
        `${workflowKind === "mashup" ? "混剪" : ""}运营套件已生成：${res.coverCount} 张封面 + 爆款标题表 .csv`,
        "success",
      );
    } catch (err) {
      onToast?.(toSafeUiError(err).safeMessage, "warn");
    } finally {
      setExporting(false);
    }
  };

  const handleCopy = async (title: string, tags: string[]) => {
    try {
      await navigator.clipboard.writeText(`${title}\n${tags.join(" ")}`);
      onToast?.("已复制爆款标题与话题标签，可直接粘贴发布", "success");
    } catch {
      onToast?.("复制失败，请手动打开文案汇总 .md", "warn");
    }
  };

  return (
    <section className="ios-card p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 font-bold text-[15px]">
            <Sparkles size={16} style={{ color: "var(--ios-ai-text)" }} />
            <span>出口 3 · 爆款标题 + 话题标签 + 高清封面运营表（零额外 Token）</span>
          </div>
          <p className="text-[12px]" style={{ color: "var(--ios-label-2)" }}>
            {description}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={coverStyle}
            onChange={(e) => setCoverStyle(e.target.value as CoverPosterStyle)}
            disabled={exporting}
            className="ios-input px-2.5 py-2 text-[12px] font-medium"
            title={exportReason ?? "选择爆款封面自动压字海报模板"}
          >
            <option value="viral_yellow">封面：爆款黄黑大字</option>
            <option value="alert_red">封面：高能红白警报</option>
            <option value="cinema_gold">封面：电影金字质感</option>
            <option value="raw">封面：纯净原帧截图</option>
          </select>
          <button
            type="button"
            disabled={exporting}
            title={exportReason}
            onClick={() => void handleExport()}
            className="ios-btn-tinted ios-press px-4 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
          >
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            <span>{exporting ? "正在生成海报与运营表…" : "一键导出发布运营套件"}</span>
          </button>
        </div>
      </div>

      {result && (
        <div
          className="rounded-2xl p-3.5 text-[12px] space-y-2.5"
          style={{
            background: "var(--ios-green-tint)",
            border: "1px solid var(--ios-green-border)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="font-semibold flex items-center gap-1.5"
              style={{ color: "var(--ios-green-text)" }}
            >
              <CheckCircle2 size={14} />
              <span>
                已生成 {result.items.length} 条爆款文案与 {result.coverCount} 张封面图
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void onOpenPath(result.outputDir)}
                className="ios-btn-glass px-3 py-1 text-[11.5px] font-semibold"
              >
                打开套件目录
              </button>
              <button
                type="button"
                onClick={() => void onOpenPath(result.csvPath)}
                className="ios-btn-glass px-3 py-1 text-[11.5px] font-semibold"
              >
                打开运营表 .csv
              </button>
              <button
                type="button"
                onClick={() => void onOpenPath(result.markdownPath)}
                className="ios-btn-glass px-3 py-1 text-[11.5px]"
              >
                查看文案汇总 .md
              </button>
            </div>
          </div>

          {result.items.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {result.items.slice(0, 3).map((item) => (
                <div
                  key={`kit-${workflowKind}-${item.clipNo}`}
                  className="rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]"
                  style={{ background: "var(--ios-card-solid)" }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold truncate" title={item.viralTitles[0]}>
                      #{String(item.clipNo).padStart(2, "0")} {item.viralTitles[0]}
                    </div>
                    <div className="text-[10.5px] truncate" style={{ color: "var(--ios-label-3)" }}>
                      {item.hashtags.join(" ")}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(item.viralTitles[0], item.hashtags)}
                    className="ios-btn-tinted ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 shrink-0"
                  >
                    <Copy size={11} />
                    <span>复制文案</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
