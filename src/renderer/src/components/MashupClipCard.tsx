import { Clock, Film, Lock, ShieldCheck, Sparkles, Trash2, Unlock, Volume2 } from "lucide-react";
import type { MashupClipDto, MashupClipPatch, MashupPlanSessionDto, MashupRelayHopDto } from "../../../shared/duanju-ipc";
import { ClipHealthBadge, ClipHealthChecklist } from "./ClipHealthBadge";
import { fmtSec, getRelayMaterialBadge, originLabel } from "./mashup-step2-review-helpers";
import { useId, type ReactNode } from "react";
import type { MashupPreviewActions } from "./MashupStep2Review";
import { MashupClipLogic } from "./MashupClipLogic";

interface MashupClipCardProps {
  session: MashupPlanSessionDto;
  clip: MashupClipDto;
  preview: MashupPreviewActions;
  isFocused: boolean;
  expanded: boolean;
  locked: boolean;
  repairing: boolean;
  sessionMutationBusy: boolean;
  busyReason?: string;
  violation?: string;
  needsReview?: boolean;
  onFocus: (clipNo: number) => void;
  onRepair?: () => void;
  toggleLockClip: (clipNo: number) => void;
  toggleExpand: (clipNo: number) => void;
  runUpdateClip: (clipNo: number, patch: MashupClipPatch) => Promise<boolean>;
  children: ReactNode;
}

export function MashupClipCard({
  session, clip, preview, isFocused, expanded, locked, repairing, sessionMutationBusy,
  busyReason, violation, needsReview,
  onFocus, onRepair, toggleLockClip, toggleExpand, runUpdateClip, children,
}: MashupClipCardProps) {
  const { onPreviewAudio, onPreviewVideo, loadingVideoPreview } = preview;
  const reasonId = useId();
  const reason = busyReason ?? (sessionMutationBusy || repairing ? "正在更新混剪方案，请等待完成。" : undefined);
  const videoReason = reason ?? (loadingVideoPreview ? "正在生成试看，请等待完成。" : undefined);
  const busyProps = { disabled: Boolean(reason), "aria-describedby": reason ? reasonId : undefined };
  const videoProps = { disabled: Boolean(videoReason), "aria-describedby": videoReason ? reasonId : undefined };
  const origBadge = originLabel(clip.origin);
  const origBadgeStyle =
    origBadge.tone === "ai"
      ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
      : origBadge.tone === "green"
      ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
      : origBadge.tone === "blue"
      ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
      : origBadge.tone === "neutral"
      ? { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
      : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" };

  const durOk = clip.durationCompliant !== false;
  const relayHops = [...(clip.relayHops ?? [])]
    .filter((hop): hop is MashupRelayHopDto => Boolean(hop) && typeof hop === "object")
    .sort((a, b) => (a.hopIndex ?? 0) - (b.hopIndex ?? 0));
  const relayBadge = getRelayMaterialBadge(clip);

  return (
    <article
      id={`muxi-mashup-card-${clip.no}`}
      tabIndex={-1}
      aria-current={isFocused || undefined}
      onFocus={() => onFocus(clip.no)}
      onClick={() => onFocus(clip.no)}
      aria-label={`第 ${clip.no} 条混剪`}
      className="review-card mashup-card ios-card muxi-surface p-4 space-y-3 transition-shadow"
      style={
        isFocused
          ? { boxShadow: "0 0 0 2px var(--ios-blue-border), var(--ios-shadow-card-hover)" }
          : undefined
      }
    >
      <div className="space-y-3">
        {violation && <p className="tone-danger text-[12px] break-words">硬规则阻塞 · {violation}</p>}
        {videoReason && <p id={reasonId} className="tone-warn text-[12px]">{videoReason}</p>}
        <div
          data-testid="mashup-card-primary"
          className="flex flex-col sm:flex-row items-start gap-3 min-w-0 w-full"
        >
          {/* 3-frame preview strip (with live Hook Title overlay preview when enabled!) */}
          <div className="frame-strip">
            {[
              { url: clip.openThumbDataUrl, alt: `第 ${clip.no} 条前贴画面`, isOpen: true },
              { url: clip.spliceThumbDataUrl, alt: `第 ${clip.no} 条正片接点`, isOpen: false },
              { url: clip.endThumbDataUrl, alt: `第 ${clip.no} 条收尾画面`, isOpen: false },
            ].map((th, i) =>
              th.url ? (
                <div key={i} className="relative rounded-lg overflow-hidden border" style={{ borderColor: "var(--ios-separator)" }}>
                  <img
                    src={th.url}
                    alt={th.alt}
                    className="w-full h-full object-cover"
                  />
                  {th.isOpen && clip.dedupRecipe.enableHookTitleBanner && (
                    <span
                      className="pointer-events-none absolute top-1 inset-x-0.5 px-0.5 py-[1px] rounded text-[6.5px] leading-tight font-black text-center truncate"
                      style={
                        clip.dedupRecipe.hookTitleStyle === "alert_red"
                          ? { background: "rgba(220,38,38,0.88)", color: "#fff" }
                          : clip.dedupRecipe.hookTitleStyle === "news_white"
                          ? { background: "rgba(255,255,255,0.94)", color: "#111827" }
                          : clip.dedupRecipe.hookTitleStyle === "cinema_gold"
                          ? { background: "rgba(17,24,39,0.8)", color: "#FDE68A" }
                          : { background: "rgba(0,0,0,0.65)", color: "#FFE042" }
                      }
                    >
                      {(clip.dedupRecipe.hookTitleText || clip.title).slice(0, 8)}
                    </span>
                  )}
                  <span className="frame-caption">{["前贴", "衔接", "结尾"][i]}</span>
                </div>
              ) : null,
            )}
          </div>

          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-[14px]">#{String(clip.no).padStart(2, "0")}</span>
              <input
                key={`${session.sessionId}-${clip.no}-${clip.title}`}
                type="text"
                {...busyProps}
                title={reason}
                aria-label={`第 ${clip.no} 条混剪标题`}
                defaultValue={clip.title}
                onBlur={(e) => {
                  if (e.target.value.trim() && e.target.value.trim() !== clip.title) {
                    void runUpdateClip(clip.no, { title: e.target.value.trim() });
                  }
                }}
                className="ios-input px-2 py-0.5 text-[14px] font-semibold flex-1 min-w-[165px] select-text"
              />
              <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full" style={origBadgeStyle}>
                {origBadge.text}
              </span>
              {relayBadge && (
                <span
                  data-testid="mashup-relay-material-badge"
                  data-material-count={relayBadge.materialCount}
                  data-hop-count={relayBadge.hopCount}
                  className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap"
                  style={{
                    background:
                      relayBadge.kind === "multi_hop"
                        ? "var(--ios-ai-tint)"
                        : "var(--ios-blue-tint)",
                    color:
                      relayBadge.kind === "multi_hop"
                        ? "var(--ios-ai-text)"
                        : "var(--ios-blue-text)",
                  }}
                >
                  {relayBadge.text}
                </span>
              )}
              <span
                className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                style={
                  durOk
                    ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                    : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }
                }
              >
                <Clock size={10} />
                <span>{fmtSec(clip.totalDurationSec)} {durOk ? "✓" : "⚠"}</span>
              </span>
              {clip.directorQuality && (
                <span
                  className="text-[11px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                  style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
                >
                  <Sparkles size={10} />
                  <span>导演 {clip.directorQuality.totalScore}</span>
                </span>
              )}
              <span
                className="text-[11px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
              >
                <ShieldCheck size={10} />
                <span>原创 {clip.originality.totalScore}</span>
              </span>
              <ClipHealthBadge
                health={clip.health}
                repairing={repairing}
                mutationBusy={sessionMutationBusy}
                needsReview={needsReview}
                disabledReason={reason ?? (locked ? "请先解锁这条成片再修复或复检。" : undefined)}
                disabledReasonId={reason ? reasonId : undefined}
                onRepair={onRepair}
              />
            </div>

            <ClipHealthChecklist health={clip.health} />

            <fieldset {...busyProps} title={reason} className="contents">
              <MashupClipLogic clip={clip} session={session} relayHops={relayHops} preview={preview} />
            </fieldset>
          </div>
        </div>

        {/* Quick actions */}
        <div
          data-testid="mashup-card-actions"
          role="group"
          aria-label={`第 ${clip.no} 条预览与编辑`}
          className="mashup-actions flex items-center justify-end gap-1.5 w-full flex-wrap"
        >
          <button
            type="button"
            {...busyProps}
            aria-pressed={locked}
            onClick={() => toggleLockClip(clip.no)}
            className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1"
            style={
              locked
                ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title={reason ?? (
              locked
                ? "已锁定：点击「仅重排未锁定」时原样保留此条"
                : "锁定满意混剪条目，重审时仅重排其余条目"
            )}
          >
            {locked ? <Lock size={11} /> : <Unlock size={11} />}
            <span>{locked ? "已锁定" : "锁定"}</span>
          </button>
          <button
            type="button"
            {...videoProps}
            onClick={() => void onPreviewVideo(clip.no, "hook_splice")}
            className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
            title={videoReason ?? "5 秒真实音画无缝试看（含去黑边与微缩放）：前贴最后 2.5s → 正片前 2.5s"}
          >
            <Film size={11} />
            <span>看前贴衔接</span>
          </button>
          {clip.midSpliceCount > 0 && (
            <button
              type="button"
              {...videoProps}
              onClick={() =>
                relayHops.length >= 2
                  ? void onPreviewVideo(clip.no, "mid_splice", 1)
                  : void onPreviewVideo(clip.no, "mid_splice")
              }
              className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
              title={videoReason ?? (
                relayHops.length >= 2
                  ? "5 秒真实音画无缝试看：第 1 棒 正片1尾 2.5s → 正片2头 2.5s（其余棒见换源接力卡）"
                  : "5 秒真实音画无缝试看：主源尾 2.5s → 接力源头 2.5s"
              )}
            >
              <Film size={11} />
              <span>{relayHops.length >= 2 ? "看第 1 棒" : "看换源衔接"}</span>
            </button>
          )}
          <button
            type="button"
            {...videoProps}
            onClick={() => void onPreviewVideo(clip.no, "end")}
            className="ios-btn-glass px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-50"
            title={videoReason ?? "试看悬念收尾最后 4.5s 真实画面与声音"}
          >
            <Film size={11} />
            <span>看悬念尾</span>
          </button>
          <button
            type="button"
            {...busyProps}
            onClick={() => void onPreviewAudio(clip.no, "hook_splice")}
            className="ios-btn-glass px-2.5 py-1 text-[11px] flex items-center gap-1"
            title={reason ?? "快速纯音频试听：前贴最后 2.5s → 正片前 2.5s"}
          >
            <Volume2 size={11} />
            <span>听音频</span>
          </button>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={expanded ? `mashup-editor-${clip.no}` : undefined}
            onClick={() => toggleExpand(clip.no)}
            className="ios-btn-tinted px-2.5 py-1 text-[11px] font-semibold"
          >
            {expanded ? "收起详情" : "精修与备选结尾"}
          </button>
          <button
            type="button"
            {...busyProps}
            onClick={() => void runUpdateClip(clip.no, { deleteClip: true })}
            className="p-1.5 rounded-lg"
            style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
            aria-label={`删除第 ${clip.no} 条`}
            title={reason ?? `删除第 ${clip.no} 条`}
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
      {expanded && children}
    </article>
  );
}
