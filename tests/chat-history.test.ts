import { describe, expect, it } from "vitest";
import { dropTrailingDuplicate } from "../src/main/ai/chat-history";

describe("dropTrailingDuplicate", () => {
  it("removes the renderer echo of the message the main process appends", () => {
    const history = [
      { role: "user" as const, content: "先前的请求" },
      { role: "assistant" as const, content: "先前的回答" },
      { role: "user" as const, content: "请说明目录结构" },
    ];
    expect(dropTrailingDuplicate(history, "请说明目录结构")).toHaveLength(2);
  });

  it("keeps an earlier identical turn that is not the trailing message", () => {
    const history = [
      { role: "user" as const, content: "请说明目录结构" },
      { role: "assistant" as const, content: "先前的回答" },
      { role: "user" as const, content: "换一个问题" },
    ];
    expect(dropTrailingDuplicate(history, "请说明目录结构")).toHaveLength(3);
  });

  it("ignores surrounding whitespace and leaves unrelated history untouched", () => {
    const history = [{ role: "user" as const, content: "请说明目录结构 " }];
    expect(dropTrailingDuplicate(history, " 请说明目录结构")).toHaveLength(0);
    expect(dropTrailingDuplicate(history, "别的问题")).toHaveLength(1);
  });
});
