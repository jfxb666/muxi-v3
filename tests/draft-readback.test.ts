import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { draftFactsFromContent, readDraftFacts } from "../src/main/edit-plan/draft-readback";

/**
 * 一次读盘拿到全部草稿事实（§26.135）。
 *
 * 合并读盘不是为了省几毫秒，而是为了让「音量」「覆盖层位置」指向**同一份**内容：
 * 分两次读，最坏情况读到两个时刻的版本，结论之间就不可比。
 */
const content = JSON.stringify({
  tracks: [
    { name: "MUXI 主视频轨 · A", segments: [{ volume: 0, target_timerange: { start: 0, duration: 4_000_000 } }] },
    { name: "MUXI 片尾 · A", segments: [{ target_timerange: { start: 4_000_000, duration: 3_000_000 } }] },
  ],
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("草稿事实的单一读取入口（§26.135）", () => {
  it("同一份内容同时给出主轨音量与覆盖层范围", () => {
    const facts = draftFactsFromContent(content);
    expect(facts.volumes?.volumes).toEqual([0]);
    expect(facts.overlays).toEqual([
      { role: "outro", name: "MUXI 片尾 · A", startMs: 4000, durationMs: 3000, segments: 1 },
    ]);
  });

  it("内容读不懂时两样都是 null，而不是其中一样猜出来", () => {
    const facts = draftFactsFromContent("not json");
    expect(facts.volumes).toBeNull();
    expect(facts.overlays).toBeNull();
  });

  it("磁盘上没有草稿时返回全 null，content 也是 null（上层据此说「没核到」）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-readback-"));
    dirs.push(dir);
    expect(readDraftFacts(dir)).toEqual({ content: null, volumes: null, overlays: null });
  });

  it("磁盘上的明文草稿：content 与两处结论成对出现", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-readback-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "draft_content.json"), content, "utf8");
    const facts = readDraftFacts(dir);
    expect(facts.content).not.toBeNull();
    expect(facts.volumes?.volumes).toEqual([0]);
    expect(facts.overlays?.[0].role).toBe("outro");
  });
});

describe("端口只用一次读取（§26.135）", () => {
  it("delivery-ports 不再分别 import 两个 reader：否则两处结论可能来自不同时刻的草稿", () => {
    const source = fs.readFileSync("src/main/services/delivery-ports.ts", "utf8").replace(/\r\n/g, "\n");
    expect(source).toContain("readDraftFacts");
    expect(source).not.toContain("readDraftVolumes");
    expect(source).not.toContain("readOverlayRanges");
  });
});
