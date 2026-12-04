import { describe, expect, it } from "vitest";
import {
  burnChoiceHint,
  burnChoiceKey,
  readBurnChoice,
  saveBurnChoice,
  type BurnChoiceStorage,
} from "../src/renderer/src/lib/caption-burn-choice";

function storage(initial: Record<string, string> = {}): BurnChoiceStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("烧录意图记忆", () => {
  it("键按项目隔离", () => {
    expect(burnChoiceKey("p1")).toBe("muxi.cep.burnCaptions.p1");
    expect(burnChoiceKey("p2")).not.toBe(burnChoiceKey("p1"));
  });

  it("没存过时默认不烧（默认必须是保守的那一侧）", () => {
    expect(readBurnChoice(storage(), "p1")).toBe("oversight");
    expect(readBurnChoice(null, "p1")).toBe("oversight");
  });

  it("存了 burn 才烧", () => {
    const store = storage();
    saveBurnChoice(store, "p1", "burn");
    expect(readBurnChoice(store, "p1")).toBe("burn");
    expect(store.data[burnChoiceKey("p1")]).toBe("burn");
  });

  it("坏值/抛错的存储降级为不烧，而不是崩", () => {
    expect(readBurnChoice(storage({ [burnChoiceKey("p1")]: "yes" }), "p1")).toBe("oversight");
    const broken: BurnChoiceStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => saveBurnChoice(broken, "p1", "burn")).not.toThrow();
    expect(readBurnChoice(broken, "p1")).toBe("oversight");
  });

  it("提示语说清后果：剪映侧仍然没有字幕轨", () => {
    expect(burnChoiceHint("burn")).toContain("剪映草稿仍不含字幕轨");
    expect(burnChoiceHint("oversight")).toContain("不烧进画面");
  });
});
