import { describe, expect, it } from "vitest";
import { recreateMark, reuseNote } from "../src/renderer/src/lib/delivery-reuse-note";

describe("reuseNote：把 start 的返回值讲清楚（§25.121）", () => {
  it("全复用：说清省下了一次渲染", () => {
    expect(reuseNote({ reused: ["a", "b"] })).toEqual({
      text: "复用 2 项已完成的产物，没有重新渲染",
      tone: "neutral",
    });
  });

  it("全重做：说清不是执行失败", () => {
    const note = reuseNote({ revived: ["a"] })!;
    expect(note.text).toBe("1 项产物已不在磁盘上，已重新排队（不是执行失败）");
    expect(note.tone).toBe("warning");
  });

  it("混合：两句都说，且是提醒色", () => {
    const note = reuseNote({ reused: ["a"], revived: ["b", "c"] })!;
    expect(note.text).toBe("复用 1 项产物；2 项产物已不在磁盘上，已重新排队");
    expect(note.tone).toBe("warning");
  });

  it("什么都没发生就不说话——每次点按钮弹「复用 0 项」是噪音", () => {
    expect(reuseNote({})).toBeNull();
    expect(reuseNote({ reused: [], revived: [] })).toBeNull();
  });
});

describe("recreateMark：队列行上的「重做」标记", () => {
  it("queued / running / verifying 的 recreate 任务标「重做」", () => {
    expect(recreateMark({ mode: "recreate", status: "queued" })).toBe("重做");
    expect(recreateMark({ mode: "recreate", status: "running" })).toBe("重做");
    expect(recreateMark({ mode: "recreate", status: "verifying" })).toBe("重做");
  });

  it("终态不再标：那时它的身份已经是 succeeded/failed，不是「正在重做」", () => {
    expect(recreateMark({ mode: "recreate", status: "succeeded" })).toBeNull();
    expect(recreateMark({ mode: "recreate", status: "failed" })).toBeNull();
  });

  it("ensure 模式的任务从来不标", () => {
    expect(recreateMark({ mode: "ensure", status: "queued" })).toBeNull();
    expect(recreateMark({ status: "queued" })).toBeNull();
  });
});
