import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  Film,
  Layers,
  Play,
  Power,
  RefreshCw,
  ShieldCheck,
  Video,
} from "lucide-react";
import { useEffect, useState } from "react";
import { summarizeSeriesPackaging } from "../../../shared/duanju-ipc";
import type {
  CutPlanSessionDto,
  EnvironmentStatusDto,
  ExportJianyingDraftResultDto,
  ExportMp4ResultDto,
} from "../../../shared/duanju-ipc";
import { AppleSwitch, fmtMinSec, JianyingTrackPreview } from "./AppleUi";
import { ExportBlockedAlert } from "./ClipHealthBadge";
import { DeliveryButton, DeliveryPreflightPanel, useDeliveryPreflight } from "./DeliveryPreflightPanel";
import { DeliveryEncoding, DeliveryRecipe, DeliverySelection } from "./DeliverySelection";
import { Mp4DeliveryReport } from "./ExportQcSummaryList";
import { PublishKitCard } from "./PublishKitCard";
import type { ToastTone } from "./ToastHost";

interface Step3DeliverProps {
  session: CutPlanSessionDto;
  env: EnvironmentStatusDto | null;
  draftNameInput: string;
  setDraftNameInput: (v: string) => void;
  draftsRootInput: string;
  setDraftsRootInput: (v: string) => void;
  includeAuditBundle: boolean;
  setIncludeAuditBundle: (v: boolean) => void;
  onOpenRunLog?: () => void;
  draftResult: ExportJianyingDraftResultDto | null;
  staleTargets?: string;
  mp4Result: ExportMp4ResultDto | null;
  busyLabel: string | null;
  jianyingNotice: string | null;
  refreshingJianying: boolean;
  closingJianying: boolean;
  onRefreshJianyingStatus: () => Promise<void>;
  onCloseJianying: () => Promise<void>;
  onLaunchJianying: () => Promise<void>;
  onBackToStep2: () => void;
  onPickDraftsRoot: () => Promise<void>;
  onExportJianying: (includeSubtitleTrack?: boolean) => Promise<void>;
  onExportAllMp4: () => Promise<void>;
  onExportMp4: (clipNumbers?: number[]) => Promise<void>;
  mp4QueuedNotice?: { outputDir: string; count: number } | null;
  onOpenPath: (targetPath: string) => Promise<void>;
  onToast?: (message: string, tone?: ToastTone) => void;
}

export function Step3Deliver({
  session,
  env,
  draftNameInput,
  setDraftNameInput,
  draftsRootInput,
  setDraftsRootInput,
  includeAuditBundle,
  setIncludeAuditBundle,
  onOpenRunLog,
  draftResult,
  staleTargets,
  mp4Result,
  busyLabel,
  jianyingNotice,
  refreshingJianying,
  closingJianying,
  onRefreshJianyingStatus,
  onCloseJianying,
  onLaunchJianying,
  onBackToStep2,
  onPickDraftsRoot,
  onExportJianying,
  onExportAllMp4,
  onExportMp4,
  mp4QueuedNotice,
  onOpenPath,
  onToast,
}: Step3DeliverProps) {
  const [selectedClipNos, setSelectedClipNos] = useState<number[]>(() => session.rows.map((r) => r.no));
  const [copiedPath, setCopiedPath] = useState(false);
  const [includeSubtitleTrack, setIncludeSubtitleTrack] = useState(false);
  const hasOutro = session.rows.some((r) => Boolean(r.outroId));
  const jianyingRunning = Boolean(env?.jianyingRunning);
  const canLaunchJianying = Boolean(env?.jianyingExePath);
  const blockedRows = session.rows.filter((r) => r.health?.status === "blocked");
  const delivery = useDeliveryPreflight({
    session, env, selectedClipNos, draftNameInput, draftsRootInput, includeAuditBundle, setIncludeAuditBundle,
    draftResult, mp4Result, mp4QueuedNotice, onBackToStep2,
    includeSubtitleTrack,
    busyReason: busyLabel ? `${busyLabel} 请等待当前任务完成` : undefined,
  });
  const { validationBlocked, validationBlockTitle, validationReasonLines } = delivery.validation!;

  useEffect(() => {
    setSelectedClipNos(session.rows.map((r) => r.no));
  }, [session.sessionId, session.rows.length]);

  const toggleClip = (no: number) =>
    setSelectedClipNos((prev) =>
      prev.includes(no) ? prev.filter((x) => x !== no) : [...prev, no].sort((a, b) => a - b),
    );

  const handleCopyPath = async (p: string) => {
    try {
      await navigator.clipboard.writeText(p);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="delivery-page space-y-4 ios-page-enter pb-6">
      {/* 紧凑优雅的顶部返回 + 大标题行 */}
      <div className="muxi-page-header ios-card">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackToStep2}
              className="muxi-pill-action ios-press text-[12px] shrink-0"
              style={{ color: "var(--ios-blue-text)", borderColor: "var(--ios-blue-border)" }}
            >
              <ArrowLeft size={13} />
              <span>返回微调排片</span>
            </button>
            <h1 className="muxi-page-title truncate">
              交付《{session.dramaTitle}》成片
            </h1>
          </div>
          <p className="muxi-page-subtitle">
            继续剪辑可写入全部时间线。直接交付视频可勾选单条或批量渲染。
          </p>
        </div>
        <div className="delivery-overview">
          <strong>{session.rows.length} 条方案</strong>
          <span>{fmtMinSec(session.rows.reduce((sum, row) => sum + row.totalDurationSec, 0))}</span>
          {blockedRows.length > 0 && <strong className="tone-danger">拦截 {blockedRows.length} 条</strong>}
        </div>
      </div>

      {staleTargets && (
        <div role="status" className="ios-card tone-warn px-4 py-3 text-[13px]">
          <strong>方案已修改，需重新导出</strong> · {staleTargets}
        </div>
      )}
      <ExportBlockedAlert blockedItems={blockedRows} onBackToFix={onBackToStep2} />

      {validationBlocked && (
        <section
          role="alert"
          aria-label="整批校验阻断"
          className="ios-card p-4 space-y-2"
          style={{
            border: "1px solid var(--ios-red-border)",
            background: "var(--ios-red-tint)",
            color: "var(--ios-red-text)",
          }}
        >
          <div className="font-semibold text-[13px]">{validationBlockTitle}</div>
          <ul className="list-disc pl-5 text-[12px] leading-relaxed">
            {validationReasonLines.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}
          </ul>
          <button
            type="button"
            onClick={onBackToStep2}
            className="ios-btn-tinted ios-press px-3 py-1.5 text-[12px] font-semibold"
            title="返回审片修复整批规则冲突"
          >
            返回审片修复
          </button>
        </section>
      )}

      <DeliveryPreflightPanel {...delivery.panel} onOpenPath={onOpenPath} onViewLog={onOpenRunLog} />

      <div className="delivery-grid">
        {/* 主交付卡片（左 7/12）：剪映专业版多时间线草稿 */}
        <section
          className="ios-card muxi-surface p-5 space-y-3.5 flex flex-col justify-between"
          style={{ borderColor: "var(--ios-blue-border)" }}
        >
          <div className="space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <span className="muxi-badge muxi-badge-blue">
                  <Layers size={11} />
                  <span>可继续编辑 · 引用本地原片</span>
                </span>
                <h2 className="text-[18.5px] font-bold tracking-tight pt-0.5">
                  一键导入剪映专业版草稿
                </h2>
                <p className="text-[12px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                  在同一工程写入 {session.rows.length} 条独立时间线。请保留原片路径，避免剪映找不到素材。
                </p>
              </div>
              <div className="w-11 h-11 ios-squircle ios-icon-brand flex items-center justify-center shrink-0">
                <Film size={20} />
              </div>
            </div>

            {/* 剪映实时状态控制条：刷新状态 + 一键关闭进程 + 一键启动剪映 */}
            <div
              className="rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]"
              style={{
                background: jianyingRunning ? "var(--ios-orange-tint)" : "var(--ios-green-tint)",
                border: `1px solid ${jianyingRunning ? "var(--ios-orange-border)" : "var(--ios-green-border)"}`,
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    background: jianyingRunning ? "var(--ios-orange)" : "var(--ios-green)",
                  }}
                />
                <span
                  className="font-semibold truncate"
                  style={{
                    color: jianyingRunning ? "var(--ios-orange-text)" : "var(--ios-green-text)",
                  }}
                >
                  {!env ? "剪映状态待检测" : jianyingRunning
                    ? "剪映专业版运行中（建议先关闭再写入）"
                    : "剪映专业版未运行"}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <DeliveryButton
                  onClick={() => void onRefreshJianyingStatus()}
                  disabledReason={refreshingJianying ? "正在重新检测剪映，请稍候" : undefined}
                  className="ios-press px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1"
                  style={{
                    background: "var(--ios-card)",
                    color: "var(--ios-label-2)",
                    boxShadow: "var(--ios-shadow-sm)",
                  }}
                  title="重新检测剪映运行状态"
                >
                  <RefreshCw size={11} className={refreshingJianying ? "animate-spin" : ""} />
                  <span>刷新状态</span>
                </DeliveryButton>

                {jianyingRunning ? (
                  <DeliveryButton
                    onClick={() => void onCloseJianying()}
                    disabledReason={closingJianying ? "正在关闭剪映，请稍候" : undefined}
                    className="ios-press px-2.5 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                    style={{
                      background: "var(--ios-red)",
                      color: "#FFFFFF",
                      boxShadow: "var(--ios-shadow-sm)",
                    }}
                    title="安全关闭当前运行的剪映进程，避免写入草稿被旧缓存覆盖"
                  >
                    <Power size={11} />
                    <span>{closingJianying ? "正在关闭…" : "一键关闭剪映"}</span>
                  </DeliveryButton>
                ) : (
                  canLaunchJianying && (
                    <button
                      type="button"
                      onClick={() => void onLaunchJianying()}
                      className="ios-press px-2.5 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                      style={{
                        background: "var(--ios-card)",
                        color: "var(--ios-blue-text)",
                        boxShadow: "var(--ios-shadow-sm)",
                      }}
                      title="直接启动剪映专业版查看新草稿"
                    >
                      <Play size={11} fill="currentColor" />
                      <span>启动剪映</span>
                    </button>
                  )
                )}
              </div>
            </div>

            {jianyingNotice && (
              <div
                className="rounded-xl px-3 py-2 text-[11.5px] font-medium"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                {jianyingNotice}
              </div>
            )}

            {/* 迷你三轨架构示意图 */}
            <JianyingTrackPreview
              hasOverlay={Boolean(session.overlay)}
              hasOutro={hasOutro}
              timelineCount={session.rows.length}
            />

            {/* 统一风格 iOS Inset Grouped 表单 */}
            <div className="ios-subcard overflow-hidden">
              <div className="px-4 py-2.5 space-y-1">
                <label
                  htmlFor="muxi-draft-name"
                  className="text-[11.5px] font-semibold block"
                  style={{ color: "var(--ios-label-2)" }}
                >
                  剪映草稿名称
                </label>
                <input
                  ref={delivery.draftField}
                  id="muxi-draft-name"
                  type="text"
                  value={draftNameInput}
                  onChange={(e) => setDraftNameInput(e.target.value)}
                  className="ios-input w-full px-3 py-2 text-[13px] font-semibold select-text"
                />
              </div>

              <div className="ios-grouped-divider" />

              <div className="px-4 py-2.5 space-y-1">
                <label
                  htmlFor="muxi-drafts-root"
                  className="text-[11.5px] font-semibold block"
                  style={{ color: "var(--ios-label-2)" }}
                >
                  剪映草稿根目录（已自动探测）
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="muxi-drafts-root"
                    type="text"
                    value={draftsRootInput}
                    title={draftsRootInput}
                    onChange={(e) => setDraftsRootInput(e.target.value)}
                    className="ios-input flex-1 min-w-0 px-3 py-2 text-[12px] font-mono select-text"
                  />
                  <button
                    type="button"
                    onClick={() => void onPickDraftsRoot()}
                    className="ios-btn-tinted ios-press px-3.5 py-2 text-[12px] font-semibold shrink-0"
                  >
                    更改
                  </button>
                </div>
              </div>
              <div className="ios-grouped-divider" />

              <div className="px-4 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold">同步生成交付审计包（日志.md / 排片表 / plan.tsv / QC 联系表）</div>
                  <div className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                    独立保存于软件 deliverables 目录，不污染剪映草稿列表
                  </div>
                </div>
                <AppleSwitch
                  checked={includeAuditBundle}
                  onChange={setIncludeAuditBundle}
                  ariaLabel="同步生成交付审计包"
                />
              </div>

              <div className="ios-grouped-divider" />

              <div className="px-4 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold">写入剪映可编辑台词字幕轨（SubtitleTrack）</div>
                  <div className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                    将识别到的对白按时间码写入独立文字轨，进剪映可直接改字/换花字样式
                  </div>
                </div>
                <AppleSwitch
                  checked={includeSubtitleTrack}
                  onChange={setIncludeSubtitleTrack}
                  ariaLabel="写入剪映可编辑台词字幕轨"
                />
              </div>
            </div>

            <DeliveryButton
              disabledReason={delivery.draft.disabledReason || (closingJianying ? "正在关闭剪映，请稍候" : undefined)}
              onClick={() => {
                delivery.startDelivery("jianying");
                void onExportJianying(includeSubtitleTrack);
              }}
              className="ios-btn-primary muxi-cta ios-press w-full py-3 text-[14px] font-semibold flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Download size={16} />
              <span>立即写入剪映草稿（{session.rows.length} 条时间线）</span>
            </DeliveryButton>

            {/* 写入成功 Apple Green Card */}
            {draftResult && (
              <div
                role="status"
                className="delivery-draft p-3.5 space-y-2.5 text-[12px] ios-page-enter"
                style={{
                  background: "var(--ios-green-tint)",
                  border: "1px solid var(--ios-green-border)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div
                    className="font-bold text-[13.5px] flex items-center gap-1.5 min-w-0"
                    style={{ color: "var(--ios-green-text)" }}
                  >
                    <ShieldCheck size={17} className="shrink-0" />
                    <span className="truncate">
                      {draftResult.reused ? "已复用草稿 · " : "草稿生成成功！"}{draftResult.timelineCount} 条时间线 · 合计{" "}
                      {draftResult.totalMinutes} 分钟
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onOpenPath(draftResult.draftPath)}
                    className="ios-press px-3 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap"
                    style={{
                      background: "var(--ios-card-solid)",
                      color: "var(--ios-green-text)",
                      boxShadow: "var(--ios-shadow-sm)",
                    }}
                  >
                    <ExternalLink size={11} />
                    <span>打开草稿文件夹</span>
                  </button>
                </div>

                {/* 单行截断路径胶囊 + 复制按钮 */}
                <div
                  className="rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2"
                  style={{ background: "var(--ios-card)" }}
                >
                  <span
                    className="font-mono text-[11px] truncate select-text min-w-0"
                    style={{ color: "var(--ios-label-2)" }}
                    title={draftResult.draftPath}
                  >
                    {draftResult.draftPath}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyPath(draftResult.draftPath)}
                    className="ios-press text-[11px] font-medium flex items-center gap-1 shrink-0 px-1.5 py-0.5 rounded-md"
                    style={{ color: "var(--ios-blue-text)" }}
                    title="复制草稿路径"
                  >
                    {copiedPath ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedPath ? "已复制" : "复制"}</span>
                  </button>
                </div>

                {draftResult.backedUpEncryptedPath && !draftResult.reused && (
                  <div
                    className="text-[11.5px] break-all select-text"
                    style={{ color: "var(--ios-orange-text)" }}
                    title={draftResult.backedUpEncryptedPath}
                  >
                    已备份同名旧草稿 · {draftResult.backedUpEncryptedPath}
                  </div>
                )}

                <div
                  className="rounded-xl px-3 py-2 space-y-0.5 text-[11.5px] leading-snug"
                  style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}
                >
                  <div className="font-semibold" style={{ color: "var(--ios-label)" }}>
                    剪映打开三步指引
                  </div>
                  <div>1. 若上方显示剪映正在运行，点「一键关闭剪映」彻底退出旧缓存；</div>
                  <div>
                    2. 点「启动剪映」或手动打开，点首页「{draftResult.draftName}」（勿点{" "}
                    <code>_bak_</code>）；
                  </div>
                  <div>
                    3. 左上角时间线标签栏可自由切换全部 {draftResult.timelineCount} 条成片预览或批量导出。
                  </div>
                </div>

                {draftResult.auditBundleDir && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void onOpenPath(draftResult.auditBundleDir!)}
                      className="ios-press px-3 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                      style={{
                        background: "var(--ios-card-solid)",
                        color: "var(--ios-blue-text)",
                        boxShadow: "var(--ios-shadow-sm)",
                      }}
                    >
                      <FileArchive size={11} />
                      <span>打开交付审计包（含 QC 联系表与 ZIP）</span>
                    </button>
                    {onOpenRunLog && (
                      <button
                        type="button"
                        onClick={onOpenRunLog}
                        className="ios-press px-3 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                        style={{
                          background: "var(--ios-card-solid)",
                          color: "var(--ios-label-2)",
                          boxShadow: "var(--ios-shadow-sm)",
                        }}
                      >
                        <FileText size={11} />
                        <span>查看运行日志</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-1">
                  {draftResult.verify.details.map((item, idx) => (
                    <span
                      key={idx}
                      className="text-[10.5px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap"
                      style={{
                        background: "var(--ios-card)",
                        color: "var(--ios-green-text)",
                      }}
                    >
                      ✓ {item.replace("模板零黑边且仅盖正片", "模板零黑边仅盖正片")}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 辅交付卡片（右 5/12）：直接批量渲染 MP4 */}
        <section ref={delivery.mp4Section} tabIndex={-1} aria-label="MP4 渲染设置" className="ios-card muxi-surface p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <span
                  className="inline-block text-[11px] font-medium px-2.5 py-0.5 rounded-full"
                  style={{
                    background: "var(--ios-inset)",
                    color: "var(--ios-label-2)",
                  }}
                >
                  独立视频 · 可选条目
                </span>
                <h2 className="text-[18.5px] font-bold tracking-tight pt-0.5">
                  直接批量渲染 MP4 视频
                </h2>
              </div>
              <div className="w-11 h-11 ios-squircle ios-icon-green flex items-center justify-center shrink-0">
                <Video size={20} />
              </div>
            </div>

            <p className="text-[12px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
              自动跨集拼接{session.overlay ? "、叠加模板" : ""}{hasOutro ? "并追加片尾" : ""}，无需打开剪映。
            </p>
            <DeliveryEncoding env={env} />
            <DeliveryRecipe labels={summarizeSeriesPackaging(session.packaging).labels}>
              剪映草稿保持无损母本，包装仅应用于 MP4 正片。
            </DeliveryRecipe>

            {/* 交付规格分组表 */}
            <div className="ios-subcard overflow-hidden text-[12px]">
              <div className="px-3.5 py-2.5 flex justify-between items-center">
                <span style={{ color: "var(--ios-label-3)" }}>封装编码</span>
                <span className="font-semibold">H.264 / AAC 竖屏 MP4</span>
              </div>
              <div className="ios-grouped-divider" />
              <div className="px-3.5 py-2.5 flex justify-between items-center">
                <span style={{ color: "var(--ios-label-3)" }}>批量条数</span>
                <span className="font-semibold tabular-nums">{session.rows.length} 条成片</span>
              </div>
              <div className="ios-grouped-divider" />
              <div className="px-3.5 py-2.5 flex justify-between items-center">
                <span style={{ color: "var(--ios-label-3)" }}>模板叠加</span>
                <span className="font-semibold">
                  {session.overlay ? "已开启（外圈 α=0 零黑边）" : "已关闭"}
                </span>
              </div>
              <div className="ios-grouped-divider" />
              <div className="px-3.5 py-2.5 flex justify-between items-center">
                <span style={{ color: "var(--ios-label-3)" }}>片尾规则</span>
                <span className="font-semibold">
                  {hasOutro ? "自动轮换且不压模板" : "已关闭（纯正片导出）"}
                </span>
              </div>
            </div>

            <DeliverySelection
              clips={session.rows}
              selected={selectedClipNos}
              onSelect={setSelectedClipNos}
              onToggle={toggleClip}
              disabledReason={delivery.trialDisabledReason}
              trialReason={delivery.trialReason}
              onTrial={async (no) => {
                const reason = delivery.trialReason(no);
                if (reason) {
                  onToast?.(reason, "warn");
                  return;
                }
                delivery.startDelivery("mp4", [no]);
                await onExportMp4([no]);
              }}
            />

            {mp4QueuedNotice && (
              <div
                className="ios-subcard p-3 space-y-2 text-[12px]"
                style={{ border: "1px solid var(--ios-blue)" }}
              >
                <div
                  className="font-semibold flex items-center gap-1.5"
                  style={{ color: "var(--ios-blue-text)" }}
                >
                  <Check size={14} />
                  <span>
                    已将 {mp4QueuedNotice.count} 条 MP4 加入后台渲染队列，可在任务坞查看进度
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void onOpenPath(mp4QueuedNotice.outputDir)}
                  className="ios-btn-glass px-2.5 py-1 text-[11.5px]"
                >
                  打开输出目录
                </button>
              </div>
            )}

            {mp4Result && <Mp4DeliveryReport onLocateClip={delivery.locateClip} workflow="series" result={mp4Result} onOpenPath={onOpenPath} />}
          </div>

          <div className="space-y-2">
            <DeliveryButton
              disabledReason={delivery.selected.disabledReason}
              onClick={() => {
                delivery.startDelivery("mp4");
                void onExportMp4(selectedClipNos);
              }}
              className="ios-btn-primary ios-press w-full py-2.5 text-[13px] font-semibold flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Video size={15} />
              <span>选择目录并后台渲染已选 {selectedClipNos.length} 条 MP4</span>
            </DeliveryButton>
            <DeliveryButton
              disabledReason={delivery.all.disabledReason}
              onClick={() => {
                delivery.startDelivery("mp4", session.rows.map((row) => row.no));
                void onExportAllMp4();
              }}
              className="ios-btn-glass ios-press w-full py-3 text-[13px] font-semibold flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Video size={15} />
              <span>选择目录并渲染全部 {session.rows.length} 条 MP4</span>
            </DeliveryButton>
          </div>
        </section>
      </div>

      {/* v1.1 爆款标题 / 话题标签 / 封面运营套件 */}
      <PublishKitCard
        sessionId={session.sessionId}
        workflowKind="series"
        clipCount={session.rows.length}
        description={`为全部 ${session.rows.length} 条成片一键抽取 720p 高光封面图、生成 3 套平台爆款标题与话题标签，直接输出 Excel 可读的 发布运营表.csv。`}
        onOpenPath={onOpenPath}
        onToast={onToast}
      />
    </div>
  );
}
