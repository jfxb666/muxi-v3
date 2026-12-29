import { afterEach, describe, expect, it, vi } from "vitest";
import { completedPlanSessions } from "../../src/renderer/src/components/JobDock";
import { createPreviewPlayback } from "../../src/renderer/src/hooks/useSeriesPreview";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("审片预览请求", () => {
  it("连续预览时只接受最新请求，关闭后丢弃迟到响应", async () => {
    const playback = createPreviewPlayback();
    playback.setSession("A");
    const old = playback.begin("A")!;
    const current = playback.begin("A")!;
    expect(old.isCurrent()).toBe(false);
    expect(current.isCurrent()).toBe(true);
    // 过期响应即使尝试播放，也不应构造音频元素。
    await old.play("old", vi.fn());
    playback.cancel();
    expect(current.isCurrent()).toBe(false);
    await current.play("closed", vi.fn());
  });

  it("切回同一会话不会复活旧请求，旧回调也不能取消新会话预览", () => {
    const playback = createPreviewPlayback();
    playback.setSession("A");
    const first = playback.begin("A")!;
    playback.setSession("B");
    const next = playback.begin("B")!;
    expect(playback.begin("A")).toBeNull();
    expect(next.isCurrent()).toBe(true);
    playback.setSession("A");
    expect(first.isCurrent()).toBe(false);
    expect(next.isCurrent()).toBe(false);
    playback.setSession(undefined);
    expect(playback.begin("A")).toBeNull();
  });

  it("打断或切换会话时暂停并释放音频，滞后的结束回调无效", async () => {
    const playback = createPreviewPlayback();
    const finish = vi.fn();
    const audio = {
      pause: vi.fn(), removeAttribute: vi.fn(), play: vi.fn().mockResolvedValue(undefined),
      onended: null as (() => void) | null, onerror: null as (() => void) | null,
    };
    vi.stubGlobal("Audio", vi.fn(() => audio));
    playback.setSession("A");
    await playback.begin("A")!.play("a", finish);
    const oldEnd = audio.onended!;
    const next = playback.begin("A")!;
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(audio.removeAttribute).toHaveBeenCalledWith("src");
    expect(audio.onended).toBeNull();
    expect(audio.onerror).toBeNull();
    await next.play("b", finish);
    oldEnd();
    expect(finish).not.toHaveBeenCalled();
    expect(next.isCurrent()).toBe(true);
    playback.setSession("B");
    expect(audio.pause).toHaveBeenCalledTimes(2);
    expect(next.isCurrent()).toBe(false);
  });

  it.each(["onerror", "onended"] as const)("%s 清除播放提示，并阻止迟到的 play 恢复提示", async (event) => {
    const playback = createPreviewPlayback();
    const finish = vi.fn();
    let resolvePlay!: () => void;
    const audio = {
      play: () => new Promise<void>((resolve) => { resolvePlay = resolve; }),
      pause: vi.fn(), removeAttribute: vi.fn(),
      onerror: null as (() => void) | null, onended: null as (() => void) | null,
    };
    vi.stubGlobal("Audio", vi.fn(() => audio));
    playback.setSession("A");
    const request = playback.begin("A")!;
    const pending = request.play("a", finish);
    audio[event]!();
    resolvePlay();
    await pending;
    expect(finish).toHaveBeenCalledOnce();
    expect(request.isCurrent()).toBe(false);
  });
});

it("任务坞和批量导出按会话去重，只统计已完成且具备会话的排片任务", () => {
  expect(completedPlanSessions([
    { status: "completed", kind: "generate_plan", sessionId: "A" },
    { status: "completed", kind: "generate_plan", sessionId: "A" },
    { status: "completed", kind: "mashup_plan", sessionId: "B" },
    { status: "completed", kind: "mashup_mp4", sessionId: "C" },
    { status: "completed", kind: "generate_plan", sessionId: "" },
    { status: "running", kind: "generate_plan", sessionId: "D" },
  ])).toEqual([
    { sessionId: "A", workflowKind: "series" },
    { sessionId: "B", workflowKind: "mashup" },
  ]);
});
