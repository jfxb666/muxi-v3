import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Minus, Plus, RotateCcw, Save, X } from "lucide-react";
import { breaksJoin, nudgeOutPoint } from "../lib/plan-segment-nudge";
import { formatSeconds, type BatchWindow, windowFill, windowState } from "../lib/plan-window";
import { clearDraft, loadDraft, restoreNote, saveDraft, type DraftStoreLike } from "../lib/segment-draft-store";

/**
 * 段级改版编辑器（SPEC-10 §25.12）。
 *
 * 只编辑「段清单」：素材、入出点、角色、音频。其余字段（sources/style/audio/captions/delivery）
 * 全部沿用基线，因为那些不是本次要改的东西；continuity 由服务端按「同素材且首尾相接」推导，
 * 所以界面上不提供编辑，避免和素材事实打架。
 */

type Role = "hook" | "body" | "ending" | "outro";

export interface DraftSegment {
  assetId: string;
  srcInMs: number;
  srcOutMs: number;
  role: Role;
  audioMode: "source" | "mute";
}

interface CepSpecLike {
  segments: Array<{
    assetId: string;
    srcInMs: number;
    srcOutMs: number;
    role: Role;
    audioMode: "source" | "mute";
  }>;
}

const ROLE_LABEL: Record<Role, string> = { hook: "钩子", body: "主体", ending: "结尾", outro: "片尾" };

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function segmentsOfPlan(plan: { spec: unknown }): DraftSegment[] {
  const spec = plan.spec as CepSpecLike | undefined;
  const segments = spec?.segments ?? [];
  return segments.map((segment) => ({
    assetId: segment.assetId,
    srcInMs: segment.srcInMs,
    srcOutMs: segment.srcOutMs,
    role: segment.role,
    audioMode: segment.audioMode,
  }));
}

function totalMs(segments: DraftSegment[]): number {
  return segments.reduce((sum, segment) => sum + Math.max(0, segment.srcOutMs - segment.srcInMs), 0);
}

function sameAsPlan(plan: { spec: unknown }, draft: DraftSegment[]): boolean {
  const base = segmentsOfPlan(plan);
  if (base.length !== draft.length) return false;
  return base.every((segment, index) => {
    const other = draft[index];
    return (
      segment.assetId === other.assetId &&
      segment.srcInMs === other.srcInMs &&
      segment.srcOutMs === other.srcOutMs &&
      segment.role === other.role &&
      segment.audioMode === other.audioMode
    );
  });
}

export function EditPlanSegmentEditor({
  plan,
  busy,
  locked,
  window: batchWindowMs,
  focusIndex = null,
  onSave,
}: {
  plan: { id: string; spec: unknown; planVersion: number };
  busy: boolean;
  locked: boolean;
  /** 批次时长窗口（毫秒）；为 null 时界面明说「无法判断」，不猜结论。 */
  window?: BatchWindow | null;
  /** 失败任务指到的段（0 起）：高亮并滚到那一行，用户不必自己数。 */
  focusIndex?: number | null;
  onSave: (segments: DraftSegment[]) => void;
}) {
  const [draft, setDraft] = useState<DraftSegment[]>(() => segmentsOfPlan(plan));
  const [restored, setRestored] = useState("");
  const store = useMemo<DraftStoreLike | null>(() => {
    // 测试或隐私模式下没有 localStorage：暂存功能整体降级，不影响编辑本身。
    try {
      return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
    } catch {
      return null;
    }
  }, []);

  // 失败卡片说「坏在第 3 段」时，把那一行滚进视野——但不改草稿，滚一下不该触发编辑。
  useEffect(() => {
    if (focusIndex === null) return;
    const row = document.querySelector(`[data-testid="segment-row-${focusIndex}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusIndex]);
  // 选中别的计划时重置草稿；同一计划校验/交付后（spec 未变）不打断用户正在做的编辑。
  useEffect(() => {
    const base = segmentsOfPlan(plan);
    setDraft(base);
    setRestored("");
    if (!store) return;
    // 只认「同一计划 + 同一基线版本」的暂存：基线换了就别把旧改动盖到新内容上。
    const loaded = loadDraft(store, { planId: plan.id, planVersion: plan.planVersion });
    if (loaded.draft) {
      setDraft(loaded.draft.segments);
      setRestored(restoreNote(loaded.reason));
    } else {
      const note = restoreNote(loaded.reason);
      if (note) setRestored(note);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.id, plan.planVersion]);

  // 改动静默暂存；回到基线就清除，避免「看着没改却提示可恢复」。
  useEffect(() => {
    if (!store) return;
    if (sameAsPlan(plan, draft)) {
      clearDraft(store, plan.id);
      return;
    }
    saveDraft(store, {
      planId: plan.id,
      planVersion: plan.planVersion,
      savedAt: new Date().toISOString(),
      segments: draft,
    });
  }, [store, plan, draft]);

  const dirty = useMemo(() => !sameAsPlan(plan, draft), [plan, draft]);
  const windowStateOfDraft = windowState(totalMs(draft), batchWindowMs ?? null);

  function move(index: number, delta: number) {
    const next = [...draft];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setDraft(next);
  }

  // 微调步长固定在 500ms：比「自己算出点」安全，也比拖拽好测（拖拽要真鼠标）。
  const NUDGE_STEP_MS = 500;

  function nudge(index: number, deltaMs: number) {
    setDraft(nudgeOutPoint(draft, index, deltaMs).segments);
  }

  function remove(index: number) {
    setDraft(draft.filter((_, position) => position !== index));
  }

  return (
    <div className="mt-2 rounded-md border p-2" style={{ borderColor: "var(--color-border, rgba(255,255,255,0.08))" }}>
      {restored ? (
        <div className="mb-1 text-[9px]" style={{ color: "var(--color-text-dim)" }} data-testid="draft-restored">
          {restored}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
          片段结构（v{plan.planVersion} 的基线，改完另存为新版本；共 {draft.length} 段 / {seconds(totalMs(draft))}）
        </div>
        <div className="flex items-center gap-1.5">
          <button
            className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
            disabled={busy || !dirty}
            title="放弃本次改动"
            onClick={() => setDraft(segmentsOfPlan(plan))}
          >
            <RotateCcw size={11} /> 还原
          </button>
          <button
            className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
            disabled={busy || !dirty || draft.length === 0 || locked}
            title={locked ? "被锁定的计划不能就地改：请基于它新建版本" : "保存为新版本（旧版保留为 superseded）"}
            onClick={() => onSave(draft)}
          >
            <Save size={11} /> 保存为新版本
          </button>
        </div>
      </div>

      <div className="mt-1.5 flex items-center gap-2" data-testid="segment-window">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ background: "var(--color-border, rgba(255,255,255,0.08))" }}>
          <div
            className="h-full"
            style={{
              width: `${Math.round(windowFill(totalMs(draft), batchWindowMs ?? null) * 100)}%`,
              background:
                windowStateOfDraft.verdict === "above"
                  ? "var(--color-danger, #e06c75)"
                  : windowStateOfDraft.verdict === "below"
                    ? "var(--color-warning, #d19a66)"
                    : "var(--color-mint, #98c379)",
            }}
          />
        </div>
        <div
          className="shrink-0 text-[9px]"
          title={windowStateOfDraft.note}
          style={{
            color:
              windowStateOfDraft.verdict === "above" || windowStateOfDraft.verdict === "below"
                ? "var(--color-danger, #e06c75)"
                : "var(--color-text-dim)",
          }}
        >
          {formatSeconds(totalMs(draft))} /{" "}
          {batchWindowMs ? `${formatSeconds(batchWindowMs.minMs)}–${formatSeconds(batchWindowMs.maxMs)}` : "窗口未知"}
        </div>
      </div>
      {windowStateOfDraft.verdict === "above" || windowStateOfDraft.verdict === "below" ? (
        <div className="mt-1 text-[9px]" style={{ color: "var(--color-danger, #e06c75)" }}>
          {windowStateOfDraft.note}
        </div>
      ) : null}
      <div className="mt-1.5 max-h-44 overflow-auto">
        <table className="mui-table w-full text-[10px]">
          <thead>
            <tr>
              <th style={{ width: 28 }}>#</th>
              <th>素材</th>
              <th>区间</th>
              <th>时长</th>
              <th>角色</th>
              <th>音频</th>
              <th style={{ width: 74 }} />
            </tr>
          </thead>
          <tbody>
            {draft.map((segment, index) => {
              const next = draft[index + 1];
              const joined = Boolean(next && next.assetId === segment.assetId && next.srcInMs === segment.srcOutMs);
              return (
                <tr
                  key={`${segment.assetId}-${index}`}
                  data-testid={`segment-row-${index}`}
                  data-focused={focusIndex === index ? "true" : undefined}
                  style={focusIndex === index ? { background: "var(--color-warning-soft, rgba(224,175,104,0.16))" } : undefined}
                >
                  <td className="font-mono">{index + 1}</td>
                  <td className="font-mono text-[9.5px]" title={segment.assetId}>{segment.assetId.slice(0, 8)}…</td>
                  <td className="font-mono text-[9.5px]">{seconds(segment.srcInMs)}–{seconds(segment.srcOutMs)}</td>
                  <td className="font-mono">{seconds(segment.srcOutMs - segment.srcInMs)}</td>
                  <td>
                    <select
                      className="mui-input !py-0.5 !text-[9.5px]"
                      value={segment.role}
                      disabled={busy}
                      onChange={(event) => {
                        const role = event.target.value as Role;
                        setDraft(draft.map((item, position) => (position === index ? { ...item, role } : item)));
                      }}
                    >
                      {(Object.keys(ROLE_LABEL) as Role[]).map((role) => (
                        <option key={role} value={role}>{ROLE_LABEL[role]}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button
                      className="mui-btn !px-1.5 !py-0.5 !text-[9.5px]"
                      disabled={busy}
                      title="切换静音/原声"
                      onClick={() =>
                        setDraft(
                          draft.map((item, position) =>
                            position === index ? { ...item, audioMode: item.audioMode === "source" ? "mute" : "source" } : item
                          )
                        )
                      }
                    >
                      {segment.audioMode === "source" ? "原声" : "静音"}
                    </button>
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <button
                      className="mui-btn !px-1 !py-0.5 !text-[9.5px]"
                      disabled={busy}
                      title="出点往前 0.5 秒（最短保留 0.5 秒）"
                      onClick={() => nudge(index, -NUDGE_STEP_MS)}
                    >
                      <Minus size={10} />
                    </button>
                    <button
                      className="mui-btn !px-1 !py-0.5 !text-[9.5px]"
                      disabled={busy}
                      title="出点往后 0.5 秒（最长 8 分钟）"
                      onClick={() => nudge(index, NUDGE_STEP_MS)}
                    >
                      <Plus size={10} />
                    </button>
                    <button className="mui-btn !px-1 !py-0.5 !text-[9.5px]" disabled={busy || index === 0} title="上移" onClick={() => move(index, -1)}>
                      <ArrowUp size={10} />
                    </button>
                    <button
                      className="mui-btn !px-1 !py-0.5 !text-[9.5px]"
                      disabled={busy || index === draft.length - 1}
                      title="下移"
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={10} />
                    </button>
                    <button
                      className="mui-btn !px-1 !py-0.5 !text-[9.5px]"
                      disabled={busy || draft.length <= 1}
                      title="删掉这一段"
                      onClick={() => remove(index)}
                    >
                      <X size={10} />
                    </button>
                    {joined ? <span title="与下一段首尾相接，交付时按连贯处理" className="ml-1 text-[8.5px]" style={{ color: "var(--color-text-dim)" }}>接</span> : null}
                    {!joined && breaksJoin(segmentsOfPlan(plan), index) ? (
                      <span
                        title="基线里这一段与下一段是首尾相接的，你挪了出点，交付时会按硬切处理"
                        className="ml-1 text-[8.5px]"
                        style={{ color: "var(--color-warning, #d19a66)" }}
                      >
                        拆接
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {dirty ? (
        <div className="mt-1 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
          改动尚未保存：保存会生成 v{plan.planVersion + 1}，并把 v{plan.planVersion} 标为 superseded（内容不改）。
        </div>
      ) : null}
    </div>
  );
}
