import { AlertTriangle, Film, ShieldCheck, Volume2 } from "lucide-react";
import type { MashupClipDto, MashupPlanSessionDto, MashupRelayHopDto } from "../../../shared/duanju-ipc";
import {
  formatAudioCorrPercent,
  formatEndingHookBadge,
  formatRelayHopSec,
  formatSourceRange,
  getRelayContinuityMeta,
  resolveCoherenceBadge,
  triggerRelayHopPreview,
  findMatchingSplicePoint,
} from "./mashup-step2-review-helpers";
import type { MashupPreviewActions } from "./MashupStep2Review";

interface MashupClipLogicProps {
  clip: MashupClipDto;
  session: MashupPlanSessionDto;
  relayHops: MashupRelayHopDto[];
  preview: MashupPreviewActions;
}

export function MashupClipLogic({ clip, session, relayHops, preview }: MashupClipLogicProps) {
  const { onPreviewAudio, onPreviewVideo, loadingVideoPreview } = preview;
  const hookSegments = clip.segments.filter((seg) => seg.role === "hook");
  const bodySegments = clip.segments.filter((seg) => seg.role === "body");
  const outroSegments = clip.segments.filter((seg) => seg.role === "outro");
  const hookSource = session.sources.find((source) => source.id === clip.hookSourceId);
  const firstHookSegment = hookSegments[0];
  const isLegacyMidHook = !clip.hookOrigin && (firstHookSegment?.trimStartSec ?? 0) > 10;
  const isLegacyOpeningHook =
    !clip.hookOrigin &&
    firstHookSegment !== undefined &&
    firstHookSegment.trimStartSec <= 1.0;
  const isOpeningFallback =
    clip.hookOrigin === "source_opening_fallback" ||
    (!clip.hookOrigin && !isLegacyMidHook && hookSource?.hasDistinctHook === false);
  const hookKind =
    isOpeningFallback
      ? "fallback"
      : clip.hookOrigin === "ai_flash_forward" ||
          clip.hookOrigin === "local_flash_forward" ||
          isLegacyMidHook
        ? "flash_forward"
        : "stable";
  const defaultHookType =
    clip.hookOrigin === "source_opening_fallback"
      ? "原片开场兜底（非独立前贴）"
      : clip.hookOrigin === "asset_bank"
        ? "资产库前贴"
        : clip.hookOrigin === "opening_pre_roll"
          ? "真片头前贴"
          : clip.hookOrigin === "ai_flash_forward" || clip.hookOrigin === "local_flash_forward"
            ? "剧内倒叙前贴"
            : isLegacyMidHook
              ? "片中摘取前贴"
              : hookSource?.hasDistinctHook === false
                ? "原片开场兜底（旧会话·非独立前贴）"
                : "片头前贴（旧会话）";
  const hookType = clip.hookOriginLabel?.trim() || defaultHookType;
  const hookBadgeStyle =
    hookKind === "fallback"
      ? { background: "var(--ios-inset)", color: "var(--ios-orange-text)" }
      : hookKind === "flash_forward"
        ? clip.hookOrigin === "local_flash_forward" || isLegacyMidHook
          ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
          : { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
        : clip.hookOrigin === "asset_bank"
          ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
          : { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" };
  const hookSelectionReason = clip.hookSelectionReason?.trim()
    ? clip.hookSelectionReason
    : clip.hookOrigin === "opening_pre_roll" || isLegacyOpeningHook
      ? hookSource?.hookReason
      : undefined;
  const bodyLeadText = clip.bodyLeadText || clip.hookToBodyBridge?.bodyLeadText;
  const firstBodySegment = bodySegments[0];
  const legacyHookToBodyDetail = firstHookSegment && firstBodySegment
    ? `由 ${formatSourceRange(firstHookSegment)} 切入 ${formatSourceRange(firstBodySegment)} 正片区间`
    : firstBodySegment
      ? `正片从 ${formatSourceRange(firstBodySegment)} 开始`
      : firstHookSegment
        ? `当前仅记录 ${formatSourceRange(firstHookSegment)} 前贴，未提供独立正片区间`
        : "当前会话未记录前贴与正片片段区间";
  const relayTransitions = clip.segments
    .map((seg, index) => ({ seg, index }))
    .filter(({ seg }) => seg.role === "body_splice")
    .map(({ seg, index }) => {
      const previous = clip.segments
        .slice(0, index)
        .reverse()
        .find((candidate) => candidate.role !== "outro");
      return {
        seg,
        previous,
        point: previous
          ? findMatchingSplicePoint(session.splicePoints, previous, seg)
          : undefined,
      };
    });
  const coherenceBadge = resolveCoherenceBadge(clip.hookToBodyBridge);
  const bridgeEvidenceText =
    clip.hookToBodyBridge?.logicEvidence?.trim() ||
    clip.hookToBodyBridge?.detail?.trim() ||
    "";
  const endingHook = clip.endingHook;
  const endingHookBadge = formatEndingHookBadge(endingHook);
  const endingHookPreLine = endingHook?.preLineText?.trim() || "";
  const endingHookEndLine = endingHook?.endLineText?.trim() || "";
  const endingHookReason = endingHook?.reason?.trim() || "";
  const endingHookWeakWithAlternatives =
    endingHook?.strength === "weak" &&
    (clip.candidateEndings?.length ?? 0) > 1;
  const coherenceBadgeStyle =
    coherenceBadge?.tone === "green"
      ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
      : coherenceBadge?.tone === "blue"
        ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
        : { background: "var(--ios-red-tint)", color: "var(--ios-red-text)" };
  const endingHookBadgeStyle =
    endingHookBadge?.tone === "strong"
      ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
      : endingHookBadge?.tone === "weak"
        ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
        : { background: "var(--ios-inset)", color: "var(--ios-label-2)" };
  const lastBodySegment = [...clip.segments]
    .reverse()
    .find((seg) => seg.role === "body" || seg.role === "body_splice");
  const sourceRiskNotes = session.sources
    .filter(
      (source) =>
        Boolean(source.watermarkRiskNote) &&
        clip.segments.some((seg) => seg.sourceId === source.id),
    )
    .map((source) => `${source.id}：${source.watermarkRiskNote}`);
  const audioCheckLegacy = clip.audioCheckStatus === undefined;
  const audioCheckVerified = clip.audioCheckStatus === "pass" && clip.audioCheckOk;
  const audioStatusRisk = audioCheckLegacy
    ? "悬念尾：历史结果 · 音频未按新规则复检，不能视为新规则实测通过"
    : clip.audioCheckStatus === "unverified"
      ? "悬念尾：收尾音频未实测，不能视为校验通过"
      : clip.audioCheckStatus === "failed"
        ? `悬念尾：收尾音频检测失败：${clip.audioNote || "请重新执行音频检测"}`
        : !audioCheckVerified
          ? `悬念尾：${clip.audioNote}`
          : null;
  const audioStatusLabel = audioCheckLegacy
    ? "历史结果 · 音频未按新规则复检"
    : clip.audioCheckStatus === "unverified"
      ? "音频未实测"
      : clip.audioCheckStatus === "failed"
        ? "音频检测失败"
        : audioCheckVerified
          ? "句尾校验通过"
          : "需要复核";
  const audioStatusExplanation = audioCheckLegacy
    ? `历史结果 · 音频未按新规则复检${clip.audioNote ? `；原记录：${clip.audioNote}` : ""}`
    : clip.audioCheckStatus === "unverified"
      ? `收尾音频未实测；${clip.audioNote || "暂无音频测量记录"}`
      : clip.audioCheckStatus === "failed"
        ? `收尾音频检测失败；${clip.audioNote || "请重新执行音频检测"}`
        : clip.audioNote;
  const audioStatusColor = audioCheckVerified
    ? "var(--ios-green-text)"
    : audioCheckLegacy
      ? "var(--ios-label-2)"
      : "var(--ios-orange-text)";
  const audioStatusBackground = audioCheckVerified
    ? "var(--ios-green-tint)"
    : audioCheckLegacy
      ? "var(--ios-inset)"
      : "var(--ios-orange-tint)";
  const logicRisks = Array.from(
    new Set(
      [
        audioStatusRisk,
        clip.hookToBodyBridge?.riskNote
          ? `前贴→正片：${clip.hookToBodyBridge.riskNote}`
          : null,
        ...relayHops.map((hop) => {
          if (hop.continuityStatus === "verified") return null;
          const label = hop.continuityStatus === "failed" ? "连贯异常" : "证据不足";
          const hopNo = Number.isFinite(hop.hopIndex) ? hop.hopIndex : 0;
          const reason = hop.reason?.trim();
          return `第 ${hopNo} 棒换源接力${label}${reason ? `：${reason}` : ""}`;
        }),
        ...clip.originality.warnings,
        ...relayTransitions.map(({ point }) =>
          point?.compatible === false
            ? point.incompatReason || "换源点被标记为不兼容，请人工试听复核"
            : null,
        ),
        ...sourceRiskNotes,
        ...(clip.directorQuality?.notes ?? []),
      ].filter((note): note is string => Boolean(note)),
    ),
  );

  return (
    <section
      data-testid="mashup-logic-flow"
      aria-label={`第 ${clip.no} 条整体视频逻辑`}
      className="mt-2.5 rounded-xl border p-3 space-y-2.5"
      style={{ borderColor: "var(--ios-separator)", background: "var(--ios-inset)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
          <span style={{ color: "var(--ios-label)" }}>整体逻辑 · 按播放顺序</span>
          <span
            className="px-2 py-0.5 rounded-full font-medium"
            style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}
          >
            前贴 → 正片 → {relayTransitions.length > 0 ? `换源接力 ×${relayTransitions.length} → ` : ""}悬念尾
            {outroSegments.length > 0 ? " → 片尾" : ""}
          </span>
        </div>
        {clip.directorQuality && (
          <div className="flex flex-wrap gap-1.5 text-[10px]">
            <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}>
              剧情衔接 {clip.directorQuality.narrativeCoherence}
            </span>
            <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}>
              音画顺滑 {clip.directorQuality.avSmoothness}
            </span>
          </div>
        )}
      </div>

      {clip.whyThisCombo && (
        <p className="text-[11.5px] leading-relaxed whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label-2)" }}>
          <strong style={{ color: "var(--ios-ai-text)" }}>组合逻辑：</strong>
          {clip.whyThisCombo}
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5 items-stretch">
        <section
          data-testid="mashup-flow-hook"
          className="min-w-0 rounded-xl border p-2.5 space-y-2"
          style={{ borderColor: "var(--ios-ai-tint)", background: "var(--ios-card)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <strong className="text-[11.5px]" style={{ color: "var(--ios-ai-text)" }}>01 · 前贴</strong>
            <span
              data-testid="mashup-hook-origin"
              data-hook-kind={hookKind}
              className="text-[10px] px-1.5 py-0.5 rounded-full break-words"
              style={hookBadgeStyle}
            >
              {hookType}
            </span>
          </div>
          {isOpeningFallback && (
            <p className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-orange-text)" }}>
              当前直接使用原片开场，不是独立前贴。
            </p>
          )}
          <p
            data-testid="mashup-hook-text"
            className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text"
            style={{ color: "var(--ios-label)" }}
            title={clip.hookText}
          >
            「{clip.hookText || "未提供前贴台词"}」
          </p>
          <div className="space-y-1.5">
            {hookSegments.map((seg, index) => (
              <div key={`${seg.sourceId}-${index}`} className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                <div className="font-mono font-semibold">来源 {formatSourceRange(seg)}</div>
                <div>{seg.fileName}</div>
              </div>
            ))}
          </div>
          <p className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-3)" }}>
            衔接正片：{clip.dedupRecipe.enableFlashTransition ? "0.12s 闪白转场" : "按切点直接转场"}
            {clip.voiceoverFilePath ? " · 已叠加悬念配音" : ""}
          </p>
          {hookSelectionReason && (
            <p className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-3)" }}>
              选段依据：{hookSelectionReason}
            </p>
          )}
        </section>

        <section
          data-testid="mashup-flow-body"
          className="min-w-0 rounded-xl border p-2.5 space-y-2"
          style={{ borderColor: "var(--ios-separator)", background: "var(--ios-card)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <strong className="text-[11.5px]" style={{ color: "var(--ios-blue-text)" }}>02 · 正片</strong>
            <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}>
              完整来源区间
            </span>
          </div>
          <div
            data-coherence-level={coherenceBadge?.level ?? undefined}
            data-testid="mashup-hook-body-bridge"
            className="rounded-xl border px-2.5 py-2 space-y-1.5"
            style={{
              borderColor: clip.hookToBodyBridge?.riskNote ? "var(--ios-orange-border)" : "var(--ios-separator)",
              background: "var(--ios-card)",
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
              <strong style={{ color: "var(--ios-label)" }}>前贴 → 正片</strong>
              <span
                data-testid="mashup-hook-body-relation"
                className="px-2 py-0.5 rounded-full font-semibold break-words"
                style={{
                  background: clip.hookToBodyBridge?.riskNote ? "var(--ios-orange-tint)" : "var(--ios-blue-tint)",
                  color: clip.hookToBodyBridge?.riskNote ? "var(--ios-orange-text)" : "var(--ios-blue-text)",
                }}
              >
                {clip.hookToBodyBridge?.label || "旧会话 · 客观结构事实"}
              </span>
              {coherenceBadge && (
                <span
                  data-testid="mashup-coherence-badge"
                  data-coherence-level={coherenceBadge.level}
                  className="px-2 py-0.5 rounded-full font-bold whitespace-nowrap"
                  style={coherenceBadgeStyle}
                >
                  {coherenceBadge.label}
                </span>
              )}
            </div>
            {clip.hookToBodyBridge && (clip.hookToBodyBridge.hookTailText?.trim() || clip.hookToBodyBridge.bodyLeadText?.trim()) ? (
              <div
                data-testid="mashup-coherence-lines"
                className="rounded-lg px-2 py-1.5 space-y-1 text-[11px] leading-relaxed select-text"
                style={{ background: "var(--ios-inset)" }}
              >
                {clip.hookToBodyBridge.hookTailText?.trim() && (
                  <p className="whitespace-pre-wrap break-words" style={{ color: "var(--ios-label-2)" }}>
                    <strong>前贴尾句：</strong>「{clip.hookToBodyBridge.hookTailText}」
                  </p>
                )}
                {clip.hookToBodyBridge.hookTailText?.trim() && clip.hookToBodyBridge.bodyLeadText?.trim() && (
                  <div className="text-[10px] font-bold leading-none" style={{ color: "var(--ios-label-3)" }}>↓</div>
                )}
                {clip.hookToBodyBridge.bodyLeadText?.trim() && (
                  <p className="whitespace-pre-wrap break-words" style={{ color: "var(--ios-label)" }}>
                    <strong style={{ color: "var(--ios-blue-text)" }}>正片 1 首句：</strong>「{clip.hookToBodyBridge.bodyLeadText}」
                  </p>
                )}
              </div>
            ) : !bridgeEvidenceText ? (
              <p className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label-2)" }}>
                <strong>衔接实况：</strong>
                {clip.hookToBodyBridge?.detail || legacyHookToBodyDetail}
              </p>
            ) : null}
            {bridgeEvidenceText && (
              <p
                data-testid="mashup-coherence-evidence"
                className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text"
                style={{ color: "var(--ios-label-2)" }}
              >
                <strong>
                  {clip.hookToBodyBridge?.logicEvidence?.trim() ? "咬合依据：" : "衔接实况："}
                </strong>
                {bridgeEvidenceText}
              </p>
            )}
            {clip.hookToBodyBridge?.riskNote && (
              <div
                data-testid="mashup-hook-bridge-risk"
                className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words"
                style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
              >
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                <span><strong>衔接风险：</strong>{clip.hookToBodyBridge.riskNote}</span>
              </div>
            )}
          </div>
          {bodyLeadText && !clip.hookToBodyBridge && (
            <p
              data-testid="mashup-body-lead"
              className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text"
              style={{ color: "var(--ios-label)" }}
            >
              <strong style={{ color: "var(--ios-blue-text)" }}>正片真实起句：</strong>
              「{bodyLeadText}」
            </p>
          )}
          {bodySegments.length > 0 ? (
            <div className="space-y-2">
              {bodySegments.map((seg, index) => (
                <div key={`${seg.sourceId}-${index}`} className="rounded-lg px-2 py-1.5 space-y-1" style={{ background: "var(--ios-inset)" }}>
                  <div className="text-[10.5px] font-mono font-semibold leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                    {formatSourceRange(seg)}
                  </div>
                  <div className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-3)" }}>
                    {seg.fileName}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px]" style={{ color: "var(--ios-orange-text)" }}>当前方案未提供独立正片片段</p>
          )}
        </section>

        <section
          data-testid="mashup-flow-relay"
          className="min-w-0 rounded-xl border p-2.5 space-y-2"
          style={{ borderColor: "var(--ios-green-border)", background: "var(--ios-card)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <strong className="text-[11.5px]" style={{ color: "var(--ios-green-text)" }}>03 · 换源接力</strong>
            <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}>
              {relayHops.length > 0
                ? `${relayHops.length} 棒接力`
                : relayTransitions.length > 0
                  ? `${relayTransitions.length} 次接力`
                  : "无换源"}
            </span>
          </div>
          {relayHops.length > 0 ? (
            <div data-testid="mashup-relay-hops" className="space-y-2">
              {relayHops.map((hop, idx) => {
                const continuity = getRelayContinuityMeta(hop.continuityStatus);
                const audioCorrText = formatAudioCorrPercent(hop.audioCorr);
                const hopNo = hop.hopIndex;
                const fromId = hop.fromSourceId || hop.fromFileName || "上一源";
                const toId = hop.toSourceId || hop.toFileName || "下一源";
                const outText = hop.outLineText?.trim() || "";
                const inText = hop.inLineText?.trim() || "";
                const matchedText = hop.matchedText?.trim() || "";
                const reasonText = hop.reason?.trim() || "";
                return (
                  <div
                    key={`${hop.hopIndex}-${idx}`}
                    data-testid={`mashup-relay-hop-${hopNo}`}
                    data-continuity-status={hop.continuityStatus}
                    className="rounded-lg px-2 py-2 space-y-1.5"
                    style={{ background: "var(--ios-inset)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div
                        data-testid="mashup-relay-hop-title"
                        className="text-[10.5px] font-mono font-bold leading-relaxed break-words"
                        style={{ color: "var(--ios-green-text)" }}
                      >
                        第 {hopNo} 棒 · 正片{hopNo}({fromId}) → 正片{hopNo + 1}({toId})
                      </div>
                      <span
                        data-testid="mashup-relay-hop-continuity"
                        className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold whitespace-nowrap"
                        style={{ background: continuity.background, color: continuity.color }}
                      >
                        {continuity.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                      <span className="font-mono font-semibold tabular-nums">
                        切出/切入 {formatRelayHopSec(hop.cutOutSec)} → {formatRelayHopSec(hop.cutInSec)}
                      </span>
                      {audioCorrText && (
                        <span
                          data-testid="mashup-relay-hop-audio"
                          className="px-1.5 py-0.5 rounded-full font-semibold"
                          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                        >
                          {audioCorrText}
                        </span>
                      )}
                    </div>
                    <div className="space-y-1 text-[11px] leading-relaxed">
                      <p
                        data-testid="mashup-relay-hop-outline"
                        className="whitespace-pre-wrap break-words select-text"
                        style={{ color: "var(--ios-label-2)" }}
                      >
                        <strong>交棒句（第 {hopNo} 句）：</strong>
                        「{outText || "无字幕记录"}」
                      </p>
                      <p
                        data-testid="mashup-relay-hop-inline"
                        className="whitespace-pre-wrap break-words select-text"
                        style={{ color: "var(--ios-label)" }}
                      >
                        <strong style={{ color: "var(--ios-blue-text)" }}>接棒句（第 {hopNo + 1} 句）：</strong>
                        「{inText || "无字幕记录"}」
                      </p>
                      {matchedText && (
                        <p className="whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label-2)" }}>
                          <strong>匹配台词：</strong>「{matchedText}」
                        </p>
                      )}
                      {reasonText && (
                        <p
                          data-testid="mashup-relay-hop-reason"
                          className="whitespace-pre-wrap break-words"
                          style={{ color: "var(--ios-label-3)" }}
                        >
                          判定依据：{reasonText}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`mashup-relay-hop-listen-${hopNo}`}
                        onClick={() =>
                          void triggerRelayHopPreview(onPreviewAudio, clip.no, hopNo)
                        }
                        className="ios-btn-glass px-2 py-0.5 text-[10.5px] font-semibold flex items-center gap-1"
                        title={`试听第 ${hopNo} 棒换源接点：上一源尾 2.5s → 接力源头 2.5s`}
                      >
                        <Volume2 size={10} />
                        <span>听第 {hopNo} 棒</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`mashup-relay-hop-watch-${hopNo}`}
                        disabled={loadingVideoPreview}
                        title={loadingVideoPreview ? "正在生成视频试看，请稍候" : `试看第 ${hopNo} 棒换源接点：5 秒真实音画`}
                        onClick={() =>
                          void triggerRelayHopPreview(onPreviewVideo, clip.no, hopNo)
                        }
                        className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold flex items-center gap-1 disabled:opacity-50"
                      >
                        <Film size={10} />
                        <span>看第 {hopNo} 棒</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : relayTransitions.length > 0 ? (
            <div className="space-y-2">
              {relayTransitions.map(({ seg, previous, point }, index) => (
                <div key={`${seg.sourceId}-${index}`} className="rounded-lg px-2 py-1.5 space-y-1.5" style={{ background: "var(--ios-inset)" }}>
                  <div className="text-[10.5px] font-mono font-semibold leading-relaxed break-words" style={{ color: "var(--ios-green-text)" }}>
                    来源 {formatSourceRange(seg)}
                  </div>
                  <div className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
                    衔接方式：{previous ? `${previous.sourceId} → ${seg.sourceId}` : "接续前段"}；
                    {point?.matchedText ? "按对齐台词与静音换源" : "按已记录时间码直接换源"}
                    {point?.nearSceneCut ? " · 靠近场景切点" : ""}
                  </div>
                  {point?.matchedText && (
                    <p className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text" style={{ color: "var(--ios-label)" }}>
                      对齐台词：「{point.matchedText}」
                    </p>
                  )}
                  {point && (
                    <div className="text-[10px] leading-relaxed break-words" style={{ color: point.compatible === false ? "var(--ios-orange-text)" : "var(--ios-label-3)" }}>
                      接点静音 {point.postSilenceSec.toFixed(2)}s · {point.compatible === false ? "需人工复核" : "兼容"}
                      {point.audioCorr !== undefined
                        ? ` · 音频相关性 ${point.audioCorr.toFixed(2)}`
                        : " · 音频相关性未实测"}
                      {point.incompatReason ? ` · ${point.incompatReason}` : ""}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--ios-label-3)" }}>
              本条没有换源接力，正片连续播放至悬念尾。
            </p>
          )}
        </section>

        <section
          data-testid="mashup-flow-ending"
          className="min-w-0 rounded-xl border p-2.5 space-y-2"
          style={{ borderColor: audioCheckVerified ? "var(--ios-green-border)" : audioCheckLegacy ? "var(--ios-separator)" : "var(--ios-orange-border)", background: "var(--ios-card)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <strong className="text-[11.5px]" style={{ color: audioStatusColor }}>
              04 · 悬念尾
            </strong>
            <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: audioStatusBackground, color: audioStatusColor }}>
              {audioStatusLabel}
            </span>
          </div>
          {endingHook && endingHookBadge ? (
            <div
              data-testid="mashup-ending-hook"
              data-hook-strength={endingHook.strength}
              className="space-y-1.5"
            >
              <span
                data-testid="mashup-ending-hook-badge"
                className="inline-block text-[10px] px-2 py-0.5 rounded-full font-bold break-words"
                style={endingHookBadgeStyle}
              >
                {endingHookBadge.text}
              </span>
              {endingHookPreLine && (
                <p
                  data-testid="mashup-ending-preline"
                  className="text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text"
                  style={{ color: "var(--ios-label-2)" }}
                  title={endingHookPreLine}
                >
                  铺垫句：「{endingHookPreLine}」
                </p>
              )}
              <p
                data-testid="mashup-end-text"
                className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text font-semibold"
                style={{ color: "var(--ios-label)" }}
                title={endingHookEndLine || clip.endText}
              >
                戛然而止钩子句：「{endingHookEndLine || clip.endText || "未提供悬念尾台词"}」
              </p>
              {endingHookReason && (
                <p
                  data-testid="mashup-ending-hook-reason"
                  className="text-[10.5px] leading-relaxed whitespace-pre-wrap break-words"
                  style={{ color: "var(--ios-label-3)" }}
                >
                  钩子依据：{endingHookReason}
                </p>
              )}
              {endingHookWeakWithAlternatives && (
                <div
                  data-testid="mashup-ending-hook-switch-hint"
                  className="rounded-lg px-2 py-1.5 text-[10.5px] leading-relaxed break-words"
                  style={{
                    background: "var(--ios-orange-tint)",
                    color: "var(--ios-orange-text)",
                  }}
                >
                  当前收尾偏平淡，可点击下方「换悬念尾 & 导演判词」中已有 {clip.candidateEndings?.length} 个高分备选钩子尾直接切换。
                </div>
              )}
            </div>
          ) : (
            <p
              data-testid="mashup-end-text"
              className="text-[12px] leading-relaxed whitespace-pre-wrap break-words select-text"
              style={{ color: "var(--ios-label)" }}
              title={clip.endText}
            >
              「{clip.endText || "未提供悬念尾台词"}」
            </p>
          )}
          {lastBodySegment && (
            <div className="text-[10.5px] leading-relaxed break-words" style={{ color: "var(--ios-label-2)" }}>
              收尾来源 {lastBodySegment.sourceId} · 截止 {lastBodySegment.trimEndSec.toFixed(1)}s
            </div>
          )}
          <p className="text-[10.5px] leading-relaxed break-words" style={{ color: audioStatusColor }}>
            收尾方式：{audioStatusExplanation}
          </p>
        </section>
      </div>

      {outroSegments.length > 0 && (
        <div className="rounded-lg px-2.5 py-2 text-[10.5px] leading-relaxed break-words" style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}>
          <strong>片尾衔接：</strong>
          {outroSegments.map((seg) => `${seg.sourceId} (${seg.trimStartSec.toFixed(1)}–${seg.trimEndSec.toFixed(1)}s) · ${seg.fileName}`).join("；")}
          ，位于悬念尾之后，不计入正片剧情。
        </div>
      )}

      <div
        className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-[10.5px] leading-relaxed"
        style={{
          background: logicRisks.length > 0 ? "var(--ios-orange-tint)" : "var(--ios-green-tint)",
          color: logicRisks.length > 0 ? "var(--ios-orange-text)" : "var(--ios-green-text)",
        }}
      >
        {logicRisks.length > 0 ? <AlertTriangle size={12} className="mt-0.5 shrink-0" /> : <ShieldCheck size={12} className="mt-0.5 shrink-0" />}
        <div className="min-w-0 space-y-1 break-words">
          <strong>{logicRisks.length > 0 ? "风险提示与人工复核：" : "衔接复核："}</strong>
          {logicRisks.length > 0 ? (
            logicRisks.map((note, index) => <div key={`${index}-${note}`}>• {note}</div>)
          ) : (
            <span>当前未记录换源、原创或收尾风险，仍建议用下方音画试看确认实际衔接。</span>
          )}
        </div>
      </div>
    </section>
  );
}
