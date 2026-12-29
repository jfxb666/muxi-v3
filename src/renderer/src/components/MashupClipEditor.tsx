import { Loader2, Mic, Music, Scissors, Type, Waves, Zap } from "lucide-react";
import type { MashupClipDto, MashupClipPatch, MashupDepthMode, MashupPlanSessionDto } from "../../../shared/duanju-ipc";
import { toSafeUiError } from "../../../shared/ui-error";
import { VolumeGainSlider } from "./VolumeGainSlider";
import { WaveformTrimBar } from "./WaveformTrimBar";
import { fmtSec } from "./mashup-step2-review-helpers";
import type { MashupStep2ReviewProps } from "./MashupStep2Review";
import type { useMashupClipEditor } from "../hooks/useMashupClipEditor";

interface MashupClipEditorProps extends Pick<MashupStep2ReviewProps, "session" | "onToast" | "onSynthesizeVoiceover"> {
  clip: MashupClipDto;
  activeSources: MashupPlanSessionDto["sources"];
  sessionMutationBusy: boolean;
  editor: ReturnType<typeof useMashupClipEditor>;
  runSingleMutation: <T>(action: () => Promise<T>, label: string) => Promise<T | undefined>;
  runUpdateClip: (clipNo: number, patch: MashupClipPatch) => Promise<boolean>;
}

export function MashupClipEditor({
  clip, session, activeSources, sessionMutationBusy, editor,
  runSingleMutation, runUpdateClip, onSynthesizeVoiceover, onToast,
}: MashupClipEditorProps) {
  const {
    waveformTarget, setWaveformTarget,
    voDraftByClip, setVoDraftByClip,
    voRateByClip, setVoRateByClip,
    voBusyClip, setVoBusyClip,
    voAudioPreviewByClip, setVoAudioPreviewByClip,
  } = editor;
  const voiceoverReason = voBusyClip !== null ? `正在合成第 ${voBusyClip} 条配音，请稍候` : undefined;
  const editorReason = sessionMutationBusy ? voiceoverReason ?? "正在更新混剪成片，请稍候" : undefined;
  const rejectedComboNotes = (clip.rejectedComboNotes ?? []).filter(
    (note) => Boolean(note.label?.trim() && note.whyWeaker?.trim()),
  );
  const hasDirectorReview = Boolean(
    clip.whyThisCombo || clip.criticNote || rejectedComboNotes.length > 0,
  );

  return (
    <fieldset
      disabled={sessionMutationBusy}
      title={editorReason}
      id={`mashup-editor-${clip.no}`}
      aria-label={`第 ${clip.no} 条精修`}
      className="clip-editor pt-3 border-t space-y-3 min-w-0"
      style={{ borderColor: "var(--ios-separator)" }}
    >
      <div className="editor-title">
        <h3>素材与片尾</h3>
        <span>修改仅应用到第 {clip.no} 条</span>
      </div>
      <div className="editor-sources">
        <label className="space-y-1">
          <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>更换前贴源</span>
          <select
            value={clip.hookSourceId}
            onChange={(e) => void runUpdateClip(clip.no, { hookSourceId: e.target.value })}
            className="ios-input w-full px-2 py-1 text-[11.5px]"
          >
            {activeSources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} · {s.fileName.slice(0, 26)} ({s.hookEndSec.toFixed(1)}s)
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>更换主体正片源</span>
          <select
            value={clip.bodySourceIds[0] || ""}
            onChange={(e) => void runUpdateClip(clip.no, { bodySourceId: e.target.value })}
            className="ios-input w-full px-2 py-1 text-[11.5px]"
          >
            {activeSources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} · {s.fileName.slice(0, 26)} ({s.qualityScore}分 · {fmtSec(s.usableBodySec)})
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>单条去重配方</span>
          <select
            value={clip.dedupRecipe.speedRatio === 1.0 && clip.dedupRecipe.zoomRatio === 1.0 ? "hook_swap" : "deep_remix"}
            onChange={(e) =>
              void runUpdateClip(clip.no, { depthMode: e.target.value as MashupDepthMode })
            }
            className="ios-input w-full px-2 py-1 text-[11.5px]"
          >
            <option value="deep_remix">深度去重（保调微变速+101–103%微缩放+色域）</option>
            <option value="hook_swap">极速原画（1.00x 原速原画）</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-semibold block" style={{ color: "var(--ios-label-2)" }}>单条片尾选择</span>
          <select
            value={clip.outroId ?? "__NONE__"}
            onChange={(e) =>
              void runUpdateClip(clip.no, {
                outroId: e.target.value === "__NONE__" ? null : e.target.value,
              })
            }
            className="ios-input w-full px-2 py-1 text-[11.5px]"
          >
            <option value="__NONE__">本条不使用片尾</option>
            {session.outros.map((o) => (
              <option key={o.id} value={o.id}>
                [{o.width >= o.height ? "横" : "竖"}] {o.fileName.slice(0, 22)} ({o.durationSec.toFixed(1)}s)
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* 1-Click Candidate Cliffhanger Ending Switcher */}
      {clip.candidateEndings && clip.candidateEndings.length > 1 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
            备选结尾 · 时间为切换后的成片总时长
          </div>
          <div className="flex flex-wrap gap-1.5">
            {clip.candidateEndings.map((ce, idx) => {
              const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
              const isCurrent =
                lastBody &&
                lastBody.sourceId === ce.sourceId &&
                Math.abs(lastBody.trimEndSec - ce.endSec) < 1.2;
              return (
                <button
                  key={idx}
                  aria-pressed={Boolean(isCurrent)}
                  title={ce.text}
                  type="button"
                  onClick={() =>
                    void runUpdateClip(clip.no, {
                      customEndSourceId: ce.sourceId,
                      customEndSec: ce.endSec,
                    })
                  }
                  className="ios-press px-2.5 py-1 rounded-xl text-[11px] text-left transition-all"
                  style={
                    isCurrent
                      ? {
                          background: "var(--ios-blue-tint)",
                          color: "var(--ios-blue-text)",
                          boxShadow: "inset 0 0 0 1px var(--ios-blue)",
                        }
                      : {
                          background: "var(--ios-inset)",
                          color: "var(--ios-label-2)",
                        }
                  }
                >
                  <span className="font-mono font-semibold">{fmtSec(ce.resultingTotalSec)}</span>
                  <span className="mx-1 opacity-50">|</span>
                  <span>「{ce.text.slice(0, 18)}」</span>
                  <span className="ml-1 opacity-70">({ce.score}分)</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Per-clip user volume gain slider (-6 dB ~ +6 dB, live 60fps readout) */}
      <VolumeGainSlider
        valueDb={clip.userVolumeGainDb ?? 0}
        ariaLabel={`第 ${clip.no} 条人声音量调节`}
        onCommit={(nextDb) => void runUpdateClip(clip.no, { userVolumeGainDb: nextDb })}
      />

      {/* v1.2 Deep Originality, Hook Polish & Auto-Ducking BGM Bar */}
      <div className="editor-tools ios-subcard">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold flex items-center gap-1" style={{ color: "var(--ios-label-2)" }}>
            <Zap size={12} style={{ color: "var(--ios-ai-text)" }} />
            <span>前贴精修与转场</span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void runUpdateClip(clip.no, { hookTrimDeltaSec: -0.5 })}
              className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-medium"
              title="前贴结尾缩短 0.5 秒"
            >
              前贴 -0.5s
            </button>
            <button
              type="button"
              onClick={() => void runUpdateClip(clip.no, { hookTrimDeltaSec: 0.5 })}
              className="ios-btn-glass ios-press px-2 py-0.5 text-[10.5px] font-medium"
              title="前贴结尾延长 0.5 秒"
            >
              前贴 +0.5s
            </button>
            <button
              type="button"
              onClick={() => void runUpdateClip(clip.no, { mineHookFromBody: true })}
              className="ios-btn-tinted ios-press px-2.5 py-0.5 text-[10.5px] font-semibold flex items-center gap-1"
              title="放弃当前前贴，自动从正片中后段反挖 5.5s 最强高潮倒叙作前贴（自动开启闪白转场）"
            >
              <Scissors size={10} />
              <span>正片反挖高潮前贴</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            aria-pressed={Boolean(clip.dedupRecipe.enableSmartFrameDrop)}
            type="button"
            onClick={() =>
              void runUpdateClip(clip.no, {
                enableSmartFrameDrop: !clip.dedupRecipe.enableSmartFrameDrop,
              })
            }
            className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold transition-all"
            style={
              clip.dedupRecipe.enableSmartFrameDrop
                ? { background: "var(--ios-blue)", color: "#fff" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title="每 17 帧智能抽 1 帧并平滑重建时间轴，肉眼无感卡顿但大幅提升过原创率"
          >
            {clip.dedupRecipe.enableSmartFrameDrop ? "✓ 智能抽帧" : "+ 智能抽帧"}
          </button>

          <button
            aria-pressed={Boolean(clip.dedupRecipe.enableFlashTransition)}
            type="button"
            onClick={() =>
              void runUpdateClip(clip.no, {
                enableFlashTransition: !clip.dedupRecipe.enableFlashTransition,
              })
            }
            className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold transition-all"
            style={
              clip.dedupRecipe.enableFlashTransition
                ? { background: "var(--ios-blue)", color: "#fff" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title="在前贴→正片切点加 0.12s 柔和闪白转场"
          >
            {clip.dedupRecipe.enableFlashTransition ? "✓ 闪白转场" : "+ 闪白转场"}
          </button>

          <button
            aria-pressed={Boolean(clip.dedupRecipe.enableHookTitleBanner)}
            type="button"
            onClick={() =>
              void runUpdateClip(clip.no, {
                enableHookTitleBanner: !clip.dedupRecipe.enableHookTitleBanner,
              })
            }
            className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1 transition-all"
            style={
              clip.dedupRecipe.enableHookTitleBanner
                ? { background: "var(--ios-orange)", color: "#fff" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title="前 3 秒顶部安全区显示黄字黑描边爆点钩子标题（MP4 烧录 + 剪映可编辑文字轨）"
          >
            <Type size={10} />
            <span>
              {clip.dedupRecipe.enableHookTitleBanner ? "✓ 前3秒钩子大字" : "+ 前3秒钩子大字"}
            </span>
          </button>

        </div>
        <div className="editor-group">
          <strong>背景音乐</strong>
          <button
            type="button"
            onClick={async () => {
              const p = await window.muxi.pickFile("选择情绪 BGM 音频（自动人声闪避）", [
                "mp3",
                "wav",
                "m4a",
                "aac",
              ]);
              if (p) void runUpdateClip(clip.no, { bgmFilePath: p });
            }}
            className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1 transition-all"
            style={
              clip.bgmFilePath
                ? { background: "var(--ios-green)", color: "#fff" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title="铺设背景音乐并开启自动人声闪避（说话自动压低，停顿烘托悬念，MP4 与剪映同步）"
          >
            <Music size={10} />
            <span className="max-w-[140px] truncate">
              {clip.bgmFilePath
                ? `BGM: ${clip.bgmFilePath.split(/[/\\]/).pop()}`
                : "+ 情绪 BGM(自动闪避)"}
            </span>
          </button>

          {clip.bgmFilePath && (
            <button
              type="button"
              onClick={() => void runUpdateClip(clip.no, { bgmFilePath: null })}
              className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
            >
              清除 BGM
            </button>
          )}

        </div>
        <div className="editor-group">
          <strong>波形微调</strong>
          <button
            aria-expanded={waveformTarget?.clipNo === clip.no && waveformTarget.target === "hook_end"}
            type="button"
            onClick={() =>
              setWaveformTarget((prev) =>
                prev?.clipNo === clip.no && prev.target === "hook_end"
                  ? null
                  : { clipNo: clip.no, target: "hook_end" },
              )
            }
            className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1"
            style={
              waveformTarget?.clipNo === clip.no && waveformTarget.target === "hook_end"
                ? { background: "var(--ios-blue)", color: "#fff" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title="用真实音频波形 0.02s 级精修前贴结尾"
          >
            <Waves size={10} />
            <span>前贴尾波形</span>
          </button>

          <button
            aria-expanded={waveformTarget?.clipNo === clip.no && waveformTarget.target === "end"}
            type="button"
            onClick={() =>
              setWaveformTarget((prev) =>
                prev?.clipNo === clip.no && prev.target === "end"
                  ? null
                  : { clipNo: clip.no, target: "end" },
              )
            }
            className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center gap-1"
            style={
              waveformTarget?.clipNo === clip.no && waveformTarget.target === "end"
                ? { background: "var(--ios-green)", color: "#fff" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title="用真实音频波形 0.02s 级精修悬念结尾落点"
          >
            <Waves size={10} />
            <span>悬念尾波形</span>
          </button>
        </div>

        {/* v2.0 4-Preset Hook Title Style + Custom Text */}
        {clip.dedupRecipe.enableHookTitleBanner && (
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t" style={{ borderColor: "var(--ios-separator)" }}>
            <span className="font-semibold" style={{ color: "var(--ios-label-2)" }}>
              钩子花字预设：
            </span>
            {(
              [
                { id: "viral_yellow", label: "黄黑爆款" },
                { id: "alert_red", label: "红白警报" },
                { id: "news_white", label: "新闻白底" },
                { id: "cinema_gold", label: "电影金字" },
              ] as const
            ).map((st) => {
              const active = (clip.dedupRecipe.hookTitleStyle ?? "viral_yellow") === st.id;
              return (
                <button
                  key={st.id}
                  aria-pressed={active}
                  type="button"
                  onClick={() => void runUpdateClip(clip.no, { hookTitleStyle: st.id })}
                  className="ios-press px-2 py-0.5 rounded-md text-[10.5px] font-semibold"
                  style={
                    active
                      ? { background: "var(--ios-orange)", color: "#fff" }
                      : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                  }
                >
                  {st.label}
                </button>
              );
            })}
            <input
              key={`ht-${clip.no}-${clip.dedupRecipe.hookTitleText ?? ""}`}
              type="text"
              defaultValue={clip.dedupRecipe.hookTitleText ?? clip.title}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== (clip.dedupRecipe.hookTitleText ?? clip.title)) {
                  void runUpdateClip(clip.no, { hookTitleText: v });
                }
              }}
              aria-label="前 3 秒标题文案"
              placeholder="输入前 3 秒大字文案（最多 22 字）"
              className="ios-input flex-1 min-w-[160px] px-2 py-0.5 text-[11px] select-text"
            />
          </div>
        )}

        {/* v2.0 3-Second AI Suspense Hook Voiceover Synthesizer */}
        {onSynthesizeVoiceover && (
          <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t" style={{ borderColor: "var(--ios-separator)" }}>
            <span className="font-semibold flex items-center gap-1" style={{ color: "var(--ios-label-2)" }}>
              <Mic size={11} style={{ color: "var(--ios-ai-text)" }} />
              <span>3秒悬念配音前贴：</span>
            </span>
            <input
              type="text"
              value={
                voDraftByClip[clip.no] ??
                clip.voiceoverText ??
                (clip.hookText?.slice(0, 28) || clip.title)
              }
              onChange={(e) =>
                setVoDraftByClip((prev) => ({ ...prev, [clip.no]: e.target.value }))
              }
              aria-label="3 秒配音台词"
              placeholder="输入 3 秒悬念解说台词（适合无台词高潮片段）"
              className="ios-input flex-1 min-w-[180px] px-2 py-0.5 text-[11px] select-text"
            />
            <select
              aria-label="配音语速"
              value={voRateByClip[clip.no] ?? 1.15}
              onChange={(e) =>
                setVoRateByClip((prev) => ({ ...prev, [clip.no]: Number(e.target.value) }))
              }
              className="ios-input px-1.5 py-0.5 text-[10.5px]"
            >
              <option value={1.0}>1.0x 正常</option>
              <option value={1.15}>1.15x 爽剧快节奏</option>
              <option value={1.25}>1.25x 极速解说</option>
            </select>
            <button
              type="button"
              disabled={voBusyClip === clip.no}
              title={voBusyClip === clip.no ? voiceoverReason : editorReason}
              onClick={async () => {
                const line = (
                  voDraftByClip[clip.no] ??
                  clip.voiceoverText ??
                  clip.hookText?.slice(0, 28) ??
                  clip.title
                ).trim();
                if (line.length < 2) {
                  onToast?.("请先输入至少 2 个字的悬念解说文案", "warn");
                  return;
                }
                setVoBusyClip(clip.no);
                try {
                  const res = await runSingleMutation(
                    () => onSynthesizeVoiceover(
                      clip.no,
                      line,
                      voRateByClip[clip.no] ?? 1.15,
                    ),
                    `合成第 ${clip.no} 条配音`,
                  );
                  if (res) {
                    setVoAudioPreviewByClip((prev) => ({
                      ...prev,
                      [clip.no]: res.audioDataUrl,
                    }));
                    onToast?.(
                      `已合成 ${res.durationSec.toFixed(1)}s 悬念配音前贴（MP4 自动压低原声 + 剪映独立配音轨）`,
                      "success",
                    );
                  }
                } catch (err) {
                  onToast?.(toSafeUiError(err).safeMessage, "warn");
                } finally {
                  setVoBusyClip(null);
                }
              }}
              className="ios-btn-tinted ios-press px-2.5 py-0.5 text-[10.5px] font-semibold flex items-center gap-1 disabled:opacity-40"
            >
              {voBusyClip === clip.no ? <Loader2 size={10} className="animate-spin" /> : <Mic size={10} />}
              <span>{voBusyClip === clip.no ? "合成中…" : clip.voiceoverFilePath ? "重新合成" : "生成配音"}</span>
            </button>
            {clip.voiceoverFilePath && (
              <button
                type="button"
                onClick={() => void runUpdateClip(clip.no, { voiceoverFilePath: null })}
                className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
              >
                清除配音
              </button>
            )}
            {voAudioPreviewByClip[clip.no] && (
              <audio
                controls
                src={voAudioPreviewByClip[clip.no]}
                className="h-6 max-w-[180px]"
              />
            )}
          </div>
        )}
      </div>

      {/* v2.0 Interactive PCM Waveform Trim Bar */}
      {waveformTarget?.clipNo === clip.no && (
        <WaveformTrimBar
          sessionId={session.sessionId}
          workflowKind="mashup"
          clipNo={clip.no}
          target={waveformTarget.target}
          label={waveformTarget.target === "hook_end" ? `第 ${clip.no} 条 · 前贴结尾` : `第 ${clip.no} 条 · 悬念结尾`}
          onApplySec={async (nextSec) => {
            if (waveformTarget.target === "hook_end") {
              const hSeg = clip.segments[0];
              if (hSeg) {
                await runUpdateClip(clip.no, {
                  hookTrimDeltaSec: Math.round((nextSec - hSeg.trimEndSec) * 100) / 100,
                });
              }
            } else {
              const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
              await runUpdateClip(clip.no, {
                customEndSourceId: lastBody?.sourceId,
                customEndSec: nextSec,
              });
            }
          }}
          onClose={() => setWaveformTarget(null)}
        />
      )}

      {hasDirectorReview && (
        <div data-testid="mashup-director-review" className="ios-subcard p-3 text-[11.5px] space-y-1.5">
          {clip.whyThisCombo && (
            <div className="whitespace-pre-wrap break-words">
              <strong style={{ color: "var(--ios-ai-text)" }}>导演组合判词：</strong>
              <span>{clip.whyThisCombo}</span>
            </div>
          )}
          {clip.criticNote && (
            <div className="whitespace-pre-wrap break-words" style={{ color: "var(--ios-green-text)" }}>
              <strong>Critic 终审：</strong>
              <span>{clip.criticNote}</span>
            </div>
          )}
          {rejectedComboNotes.length > 0 && (
            <div data-testid="mashup-rejected-combos" className="space-y-1">
              <strong style={{ color: "var(--ios-label-2)" }}>真实对比淘汰：</strong>
              {rejectedComboNotes.map((rej, i) => (
                <div key={i} className="text-[11px] whitespace-pre-wrap break-words" style={{ color: "var(--ios-label-3)" }}>
                  • 淘汰对比 {rej.label}：{rej.whyWeaker}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Originality & Director scorecard breakdown */}
      <div className="editor-title">
        <h3>原创度明细</h3>
        <span>总分 {clip.originality.totalScore}</span>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
        {clip.originality.breakdown.map((b, i) => (
          <div key={i} className="ios-subcard px-2.5 py-1.5 text-[11px]">
            <div className="flex items-center justify-between font-semibold">
              <span>{b.label}</span>
              <span className="tabular-nums">{b.score}/{b.maxScore}</span>
            </div>
            {b.maxScore > 0 && (
              <meter aria-label={b.label} min={0} max={b.maxScore} value={b.score} />
            )}
            <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ios-label-3)" }}>
              {b.detail}
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
