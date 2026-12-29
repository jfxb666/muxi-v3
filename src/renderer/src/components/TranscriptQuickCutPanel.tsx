import { useEffect, useState } from "react";
import type {
  ClipTranscriptWindowDto,
  CutPlanSessionDto,
  CutRowDto,
  TranscriptAnchorItemDto,
} from "../../../shared/duanju-ipc";
import { toSafeUiError } from "../../../shared/ui-error";
import { fmtTimecode } from "./AppleUi";

export interface TranscriptQuickCutPanelProps {
  session: CutPlanSessionDto;
  row?: CutRowDto | null;
  highlightedNo?: number;
  locked?: boolean;
  onLoadTranscriptWindow?: (clipNo: number) => Promise<ClipTranscriptWindowDto>;
  onUpdateAnchorText?: (anchorId: string, text: string) => Promise<void> | void;
  onJumpClipToAnchor?: (clipNo: number, anchorId: string, target: "start" | "end") => Promise<void> | void;
}

function fallbackWindow(session: CutPlanSessionDto, row: CutRowDto | null): ClipTranscriptWindowDto | null {
  if (!row) return null;
  const related = session.anchors
    .map((anchor, index) => ({ anchor, index }))
    .filter(({ anchor }) => anchor.absEndSec >= row.startAbsSec && anchor.absStartSec <= row.endAbsSec);
  const first = related[0]?.index ?? session.anchors.findIndex((anchor) => anchor.id === row.startAnchorId);
  const last = related.at(-1)?.index ?? session.anchors.findIndex((anchor) => anchor.id === row.endAnchorId);
  const from = Math.max(0, (first < 0 ? 0 : first) - 3);
  const to = Math.min(session.anchors.length, (last < 0 ? session.anchors.length - 1 : last) + 4);
  const startId = row.startAnchorId;
  const endId = row.endAnchorId;
  return {
    sessionId: session.sessionId,
    clipNo: row.no,
    startAnchorId: startId,
    endAnchorId: endId,
    startAbsSec: row.startAbsSec,
    endAbsSec: row.endAbsSec,
    anchors: session.anchors.slice(from, to).map((anchor): TranscriptAnchorItemDto => ({
      ...anchor,
      localStartSec: anchor.absStartSec - row.startAbsSec,
      localEndSec: anchor.absEndSec - row.startAbsSec,
      inClip: anchor.absEndSec >= row.startAbsSec && anchor.absStartSec <= row.endAbsSec,
      isStart: anchor.id === startId,
      isEnd: anchor.id === endId,
    })),
  };
}

function safeTime(seconds: number): string {
  return fmtTimecode(Number.isFinite(seconds) ? Math.max(0, seconds) : 0);
}

export function TranscriptQuickCutPanel({
  session,
  row,
  highlightedNo,
  locked = false,
  onLoadTranscriptWindow,
  onUpdateAnchorText,
  onJumpClipToAnchor,
}: TranscriptQuickCutPanelProps) {
  row = row ?? session.rows.find((item) => item.no === highlightedNo) ?? session.rows[0] ?? null;
  const [windowData, setWindowData] = useState<ClipTranscriptWindowDto | null>(() => fallbackWindow(session, row));
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [composing, setComposing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const fallback = fallbackWindow(session, row);
    setWindowData(fallback);
    setEditingId(null);
    setErrorMessage(null);
    setNotice(null);
    if (!row || !onLoadTranscriptWindow) return;
    let active = true;
    setLoading(true);
    void onLoadTranscriptWindow(row.no)
      .then((result) => {
        if (active) setWindowData(result);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setErrorMessage(`台词窗口加载失败：${toSafeUiError(err).safeMessage}`);
        setWindowData(fallback);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session, row, onLoadTranscriptWindow]);

  const lines = windowData?.anchors ?? [];
  const jumpReason = locked ? "当前条已锁定，请先解锁" : !onJumpClipToAnchor ? "未接入台词跳切回调" : undefined;
  const editReason = !onUpdateAnchorText ? "未接入改字回调" : undefined;

  const beginEdit = (line: TranscriptAnchorItemDto) => {
    if (editReason) {
      setNotice(editReason);
      return;
    }
    setEditingId(line.id);
    setEditingText(line.text);
    setNotice(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditingText("");
  };

  const submitEdit = async (line: TranscriptAnchorItemDto) => {
    if (!onUpdateAnchorText || !editingText.trim()) return;
    try {
      await onUpdateAnchorText(line.id, editingText.trim());
      setWindowData((current) => current && ({
        ...current,
        anchors: current.anchors.map((item) => item.id === line.id ? { ...item, text: editingText.trim() } : item),
      }));
      cancelEdit();
      setNotice("台词已更新");
    } catch (err: unknown) {
      setErrorMessage(`改字失败：${toSafeUiError(err).safeMessage}`);
    }
  };

  const jump = async (line: TranscriptAnchorItemDto, target: "start" | "end") => {
    if (jumpReason || !row || !onJumpClipToAnchor) {
      setNotice(jumpReason ?? "请选择一条成片");
      return;
    }
    try {
      await onJumpClipToAnchor(row.no, line.id, target);
      setNotice(`已设为第 ${row.no} 条${target === "start" ? "开头" : "结尾"}`);
    } catch (err: unknown) {
      setErrorMessage(`跳切点失败：${toSafeUiError(err).safeMessage}`);
    }
  };

  return (
    <section className="transcript-drawer" aria-label="台词快剪">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 min-w-0">
        <div className="min-w-0">
          <strong>台词快剪</strong>
          <p className="text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>片内台词 + 前后各 3 句上下文</p>
        </div>
        {loading && <span role="status" className="text-[11px]">加载中…</span>}
      </div>
      {(errorMessage || notice || jumpReason || editReason) && (
        <div className="flex flex-wrap gap-1.5 px-1 pb-1 text-[11px]">
          {errorMessage && <span role="alert" className="tone-danger">{errorMessage}</span>}
          {notice && <span role="status" style={{ color: "var(--ios-label-2)" }}>{notice}</span>}
          {jumpReason && <span className="tone-warn">设为开头/结尾：{jumpReason}</span>}
          {editReason && <span style={{ color: "var(--ios-label-3)" }}>行内改字：{editReason}</span>}
        </div>
      )}
      {lines.length === 0 ? (
        <p className="px-2 py-5 text-center text-[12px]" style={{ color: "var(--ios-label-3)" }}>暂无台词锚点</p>
      ) : (
        <div role="list" className="space-y-0.5">
          {lines.map((line) => {
            const isEditing = editingId === line.id;
            return (
              <div key={line.id} role="listitem" className="transcript-line" data-active={line.inClip || undefined} aria-current={line.inClip ? "time" : undefined}>
                <time dateTime={`${line.absStartSec}`} title={`全剧 ${safeTime(line.absStartSec)}–${safeTime(line.absEndSec)}`}>{safeTime(line.localStartSec)}</time>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {line.inClip && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}>片内</span>}
                    {!line.inClip && <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}>上下文</span>}
                    {line.isStart && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}>开头</span>}
                    {line.isEnd && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full" style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}>悬念尾</span>}
                    {line.hookScore >= 7 && <span className="text-[10px] px-1.5 py-0.5 rounded-full">开头候选</span>}
                    {line.cliffhangerScore >= 7 && <span className="text-[10px] px-1.5 py-0.5 rounded-full">悬念候选</span>}
                  </div>
                  {isEditing ? (
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`编辑台词 ${line.id}`}>
                      <input
                        autoFocus
                        value={editingText}
                        aria-label={`编辑台词 ${line.id}`}
                        onChange={(event) => setEditingText(event.target.value)}
                        onCompositionStart={() => setComposing(true)}
                        onCompositionEnd={() => setComposing(false)}
                        onKeyDown={(event) => {
                          if (composing || event.nativeEvent.isComposing) return;
                          if (event.key === "Enter") { event.preventDefault(); void submitEdit(line); }
                          if (event.key === "Escape") { event.preventDefault(); cancelEdit(); }
                        }}
                        className="min-w-0 flex-1 rounded-md border px-2 py-1 bg-transparent"
                      />
                      <button type="button" className="ios-btn-tinted px-2 py-1 rounded-full" onClick={() => void submitEdit(line)}>保存</button>
                      <button type="button" className="ios-btn-glass px-2 py-1 rounded-full" onClick={cancelEdit}>取消</button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-start gap-1.5 min-w-0">
                      <span className="flex-1 min-w-[120px] select-text">{line.text || "（空台词）"}</span>
                      <button type="button" className="ios-btn-glass px-2 py-0.5 rounded-full text-[10.5px]" disabled={Boolean(editReason)} title={editReason} onClick={() => beginEdit(line)}>改字</button>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" className="ios-btn-glass px-2 py-0.5 rounded-full text-[10.5px]" disabled={Boolean(jumpReason)} title={jumpReason} onClick={() => void jump(line, "start")}>设为开头</button>
                    <button type="button" className="ios-btn-glass px-2 py-0.5 rounded-full text-[10.5px]" disabled={Boolean(jumpReason)} title={jumpReason} onClick={() => void jump(line, "end")}>设为结尾</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
