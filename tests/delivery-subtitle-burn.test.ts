import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ffmpegBurnSubtitles, ffprobeMedia, resolveFfmpegPath } from "../src/main/media/ffmpeg";
import { frameSignature, signatureDiff } from "../src/main/services/mp4-frame-probe";
import { toSrt } from "../src/main/edit-plan/subtitles";

const FFMPEG = (() => {
  try {
    execFileSync(resolveFfmpegPath(), ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-burn-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!FFMPEG)("真 FFmpeg：字幕烧录改变画面像素", () => {
  it("烧录后成片仍可解码、时长不变，且字幕区画面与原始不同", async () => {
    const input = path.join(dir, "plain.mp4");
    execFileSync(
      resolveFfmpegPath(),
      [
        "-y", "-hide_banner", "-nostdin",
        "-f", "lavfi", "-i", "color=c=navy:s=320x240:d=2:r=25",
        "-pix_fmt", "yuv420p",
        input,
      ],
      { stdio: "ignore" },
    );

    const srt = path.join(dir, "plain.srt");
    fs.writeFileSync(
      srt,
      toSrt([
        { startMs: 200, endMs: 1_800, text: "这是一句用来占据画面下部的字幕" },
      ]),
      "utf8",
    );

    const burned = path.join(dir, "burned.mp4");
    await ffmpegBurnSubtitles({ inputPath: input, srtPath: srt, outputPath: burned, fontSize: 28, marginV: 20 });

    expect(fs.existsSync(burned)).toBe(true);
    const probe = await ffprobeMedia(burned);
    expect(probe.durationMs).not.toBeNull();
    // 烧录只重编码视频，时长不该漂移（1 帧容差）
    expect(Math.abs((probe.durationMs as number) - 2_000)).toBeLessThanOrEqual(40);

    const before = await frameSignature(input, 1_000);
    const after = await frameSignature(burned, 1_000);
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    // 画面是纯色底 + 字幕，烧录后平均色必须变化，否则说明滤镜没生效
    expect(signatureDiff(before!, after!)).toBeGreaterThan(0.5);
  }, 60_000);
});
