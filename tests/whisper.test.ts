import { describe, expect, it } from "vitest";
import { parseWhisperJson, getWhisperStatus } from "../src/main/media/whisper";

describe("whisper.cpp result parsing", () => {
  it("parses offsets, trims empty text and converts Traditional Chinese to Simplified", () => {
    const raw = JSON.stringify({
      model: { type: "base" },
      result: { language: "zh" },
      transcription: [
        {
          offsets: { from: 0, to: 3100 },
          text: " 這是一個本地語音識別測試。 ",
        },
        {
          offsets: { from: 3400, to: 9900 },
          text: "今天下午3點，我們在咖啡館見面。",
        },
        {
          offsets: { from: 10_000, to: 10_500 },
          text: "   ",
        },
      ],
    });

    const parsed = parseWhisperJson(raw, { durationMs: 10_000 });
    expect(parsed.language).toBe("zh");
    expect(parsed.model).toBe("base");
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0].text).toContain("这是一个本地语音识别测试");
    expect(parsed.segments[0].startMs).toBe(0);
    expect(parsed.segments[1].endMs).toBe(9900);
  });

  it("clamps segment timestamps to the asset duration", () => {
    const raw = JSON.stringify({
      result: { language: "zh" },
      transcription: [
        {
          offsets: { from: 9000, to: 12_000 },
          text: "超出素材时长的部分",
        },
      ],
    });

    expect(parseWhisperJson(raw, { durationMs: 10_000 }).segments).toEqual([
      { startMs: 9000, endMs: 10_000, text: "超出素材时长的部分" },
    ]);
  });

  it("reports missing local ASR files without crashing", () => {
    const previousCli = process.env.MUXI_WHISPER_PATH;
    const previousModel = process.env.MUXI_WHISPER_MODEL_PATH;
    process.env.MUXI_WHISPER_PATH = "C:\\missing\\whisper-cli.exe";
    process.env.MUXI_WHISPER_MODEL_PATH = "C:\\missing\\ggml-base.bin";
    try {
      const status = getWhisperStatus();
      expect(status.ready).toBe(false);
      expect(status.error).toContain("缺少");
    } finally {
      if (previousCli === undefined) delete process.env.MUXI_WHISPER_PATH;
      else process.env.MUXI_WHISPER_PATH = previousCli;
      if (previousModel === undefined) delete process.env.MUXI_WHISPER_MODEL_PATH;
      else process.env.MUXI_WHISPER_MODEL_PATH = previousModel;
    }
  });
});
