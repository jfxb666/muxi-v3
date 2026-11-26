import { describe, expect, it } from "vitest";
import { buildProviderMessages, type ChatMessage } from "../src/main/ai/provider-adapter";

describe("OpenAI-compatible multimodal message mapping", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "你是短剧分析师" },
    { role: "user", content: "请分析这些场景" },
  ];

  it("keeps the text-only request unchanged when no images are explicitly supplied", () => {
    const mapped = buildProviderMessages(messages);
    expect(mapped).toEqual(messages);
    expect(JSON.stringify(mapped)).not.toContain("image_url");
  });

  it("attaches labeled image_url parts only to the final user message", () => {
    const mapped = buildProviderMessages(messages, [{
      dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      label: "关键帧：场景 2，12.0s–18.0s",
      detail: "low",
    }]);
    expect(mapped[0]).toEqual(messages[0]);
    expect(mapped[1]).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "请分析这些场景" },
        { type: "text", text: "关键帧：场景 2，12.0s–18.0s" },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,ZmFrZQ==", detail: "low" } },
      ],
    });
  });

  it("does not attach images to a conversation with no user message", () => {
    const mapped = buildProviderMessages([{ role: "system", content: "只输出 JSON" }], [{
      dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      label: "关键帧",
    }]);
    expect(mapped[0]).toEqual({ role: "system", content: "只输出 JSON" });
  });
});
