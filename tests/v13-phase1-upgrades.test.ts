import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  aiChatCompletionText,
  extractFirstJsonObject,
  repairTruncatedJson,
  setAiGatewayTestTransport,
} from "../src/main/duanju/ai-gateway";
import { solveOptimalClipPairs } from "../src/main/duanju/dp-pair-solver";
import { writeMashupMultiTimelineJianyingDraft } from "../src/main/duanju/jianying-direct-writer";
import { rebalanceClipSegmentGains } from "../src/main/duanju/mashup-policy";
import { snapClipSeamsToAvoidFlashFrames } from "../src/main/duanju/mashup-seam-gate";
import { runFfmpeg } from "../src/main/media/ffmpeg";
import {
  clearPublishedFingerprints,
  closeAppStore,
  listPublishedFingerprints,
  recordPublishedFingerprints,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";
import {
  downloadAndLaunchGitHubUpdate,
  extractExpectedSha256,
} from "../src/main/updater/github-updater";
import type {
  CutMutationDiffDto,
  EpisodeItemDto,
  MashupClipDto,
  PublishedFingerprintRecordDto,
  SentenceAnchorDto,
} from "../src/shared/duanju-ipc";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  setAiGatewayTestTransport(null, null);
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows handle release lag
    }
  }
});

describe("v1.3 Phase 1 Upgrades: Compact Timelines, AI Self-Healing, Anti-Collision, Lock Re-plan, Seam/Loudness & SHA-256", () => {
  it("writes compact JianYing mashup timeline names (01_2m23s) without long titles", async () => {
    const dir = makeTempDir("muxi-v13-jy-");
    const vidPath = path.join(dir, "clip.mp4");
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e293b:s=360x640:d=2.5:r=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2.5",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      vidPath,
    ]);

    const clip: MashupClipDto = {
      no: 1,
      title: "真千金霸气掌掴，硬刚鸠占鹊巢假千金的绝地反击",
      orientation: "portrait",
      targetWidth: 1080,
      targetHeight: 1920,
      segments: [
        {
          role: "body",
          sourceId: "src_1",
          filePath: vidPath,
          fileName: "clip.mp4",
          trimStartSec: 0,
          trimEndSec: 2.5,
          durationSec: 2.5,
          crop: null,
          sourceWidth: 360,
          sourceHeight: 640,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_1",
      bodySourceIds: ["src_1"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 143,
      hookDurationSec: 0,
      midSpliceCount: 0,
      dedupRecipe: {
        speedRatio: 1,
        zoomRatio: 1,
        eqBrightness: 0,
        eqContrast: 1,
        eqSaturation: 1,
        filmGrainStrength: 0,
        addTransitionWhoosh: false,
        horizontalFlip: false,
        seed: 1,
      },
      originality: {
        totalScore: 85,
        level: "high",
        breakdown: [],
        warnings: [],
      },
      audioCheckOk: true,
      audioNote: "ok",
      hookText: "hook",
      endText: "end",
    };

    const draftsRoot = path.join(dir, "drafts");
    fs.mkdirSync(draftsRoot, { recursive: true });
    const res = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v13-compact-test",
      clips: [clip],
    });
    const projectJson = JSON.parse(
      fs.readFileSync(path.join(res.draftPath, "Timelines", "project.json"), "utf8"),
    ) as { timelines: Array<{ name: string }> };

    expect(projectJson.timelines[0]?.name).toBe("01_2m23s");
    expect(projectJson.timelines[0]?.name).not.toContain("真千金");
  });

  it("auto-escalates maxTokens on finish_reason=length and self-heals truncated JSON objects", async () => {
    const truncated = `{"dramaTitle":"豪门真千金","clips":[{"no":1,"hook":"你算什么东西"},{"no":2,"hook":"明天我就让你`;
    const repaired = repairTruncatedJson(truncated);
    expect(repaired).not.toBeNull();
    const parsed = extractFirstJsonObject<{ dramaTitle: string; clips: Array<{ no: number }> }>(
      truncated,
    );
    expect(parsed.dramaTitle).toBe("豪门真千金");
    expect(parsed.clips.length).toBeGreaterThanOrEqual(1);

    const seenMaxTokens: number[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { max_tokens?: number };
      seenMaxTokens.push(body.max_tokens ?? 0);
      if (seenMaxTokens.length === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "length",
                message: {
                  content: "",
                  reasoning_content: "Let me think through all 20 episodes carefully...",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: '{"ok":true,"clips":[1,2,3]}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const text = await aiChatCompletionText({
      baseUrl: "https://example.invalid/v1",
      apiKey: "test-key",
      model: "deepseek-reasoner",
      messages: [{ role: "user", content: "plan" }],
      maxTokens: 4000,
      responseFormatJson: true,
      fetchImpl: mockFetch,
    });
    expect(seenMaxTokens).toEqual([4000, 12000]);
    expect(extractFirstJsonObject<{ ok: boolean; clips: number[] }>(text)).toEqual({
      ok: true,
      clips: [1, 2, 3],
    });
  });

  it("avoids published fingerprints on 2nd batch, supports clearing them, and preserves locked anchors", () => {
    const dataDir = makeTempDir("muxi-v13-fp-");
    setStoreDataDirForTests(dataDir);

    const episodes: EpisodeItemDto[] = [
      {
        episodeNum: 1,
        fileName: "ep1.mp4",
        filePath: "ep1.mp4",
        durationSec: 600,
        absStartSec: 0,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
      },
    ];
    const anchors: SentenceAnchorDto[] = Array.from({ length: 16 }, (_, idx) => {
      const start = idx * 35;
      return {
        id: `a_${idx}`,
        episodeNum: 1,
        absStartSec: start,
        absEndSec: start + 4,
        text: `第${idx + 1}句高能冲突反转台词内容`,
        postSilenceSec: 0.55,
        nextVoiceAbsSec: start + 4.55,
        hookScore: 80 - idx,
        cliffhangerScore: 80 - idx,
      };
    });

    // First batch picks top openings; record them as published
    const first = solveOptimalClipPairs({
      scoredOpens: anchors.slice(0, 6).map((a, i) => ({ anchor: a, score: 9.2 - i * 0.1 })),
      scoredEnds: anchors.slice(5).map((a, i) => ({ anchor: a, score: 9.1 - i * 0.1 })),
      allAnchors: anchors,
      episodes,
      totalDurationSec: 600,
      clipCount: 2,
      minBody: 120,
      maxBody: 220,
    });
    expect(first.pairs.length).toBe(2);

    recordPublishedFingerprints(
      "测试二刷剧",
      "series",
      first.pairs.map((p) => ({
        hookSig: `ep1@${Math.round(p.startAnchor.absStartSec)}:${p.startAnchor.text.slice(0, 20)}`,
        endSig: `ep1@${Math.round(p.endAnchor.absEndSec)}:${p.endAnchor.text.slice(0, 20)}`,
      })),
    );
    const fps: PublishedFingerprintRecordDto[] = listPublishedFingerprints("测试二刷剧");
    expect(fps.length).toBe(2);

    // Second batch MUST avoid the already-published opening & ending anchors!
    const second = solveOptimalClipPairs({
      scoredOpens: anchors.slice(0, 8).map((a, i) => ({ anchor: a, score: 9.2 - i * 0.1 })),
      scoredEnds: anchors.slice(5).map((a, i) => ({ anchor: a, score: 9.1 - i * 0.1 })),
      allAnchors: anchors,
      episodes,
      totalDurationSec: 600,
      clipCount: 2,
      minBody: 120,
      maxBody: 220,
      avoidPublishedFingerprints: fps,
    });
    const firstOpenIds = new Set(first.pairs.map((p) => p.startAnchor.id));
    const firstEndIds = new Set(first.pairs.map((p) => p.endAnchor.id));
    expect(second.pairs.every((p) => !firstOpenIds.has(p.startAnchor.id))).toBe(true);
    expect(second.pairs.every((p) => !firstEndIds.has(p.endAnchor.id))).toBe(true);
    expect(second.avoidedPublishedCount).toBeGreaterThan(0);

    // Locked anchors: locking 1 row solves only clipCount - 1 = 1 fresh non-colliding row
    const locked = first.pairs[0];
    const partial = solveOptimalClipPairs({
      scoredOpens: anchors.slice(0, 8).map((a, i) => ({ anchor: a, score: 9.2 - i * 0.1 })),
      scoredEnds: anchors.slice(5).map((a, i) => ({ anchor: a, score: 9.1 - i * 0.1 })),
      allAnchors: anchors,
      episodes,
      totalDurationSec: 600,
      clipCount: 2,
      minBody: 120,
      maxBody: 220,
      lockedAnchors: [
        {
          startAbsSec: locked.startAnchor.absStartSec,
          endAbsSec: locked.endAnchor.absEndSec,
          startAnchorId: locked.startAnchor.id,
          endAnchorId: locked.endAnchor.id,
          openText: locked.startAnchor.text,
          endText: locked.endAnchor.text,
        },
      ],
    });
    expect(partial.pairs.length).toBe(1);
    expect(partial.pairs[0].endAnchor.id).not.toBe(locked.endAnchor.id);

    const cleared = clearPublishedFingerprints("测试二刷剧", "series");
    expect(cleared).toBe(2);
    expect(listPublishedFingerprints("测试二刷剧").length).toBe(0);
  });

  it("rebalances cross-source loudness and snaps seam boundaries to eliminate scene-cut flash frames", () => {
    const lufsMap = new Map<string, number | null>([
      ["src_hook", -11.5],
      ["src_body", -14.5],
      ["src_relay", -18.0],
    ]);
    const balanced = rebalanceClipSegmentGains(
      [
        {
          role: "hook",
          sourceId: "src_hook",
          filePath: "h.mp4",
          fileName: "h.mp4",
          trimStartSec: 0,
          trimEndSec: 8,
          durationSec: 8,
          crop: null,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_body",
          filePath: "b.mp4",
          fileName: "b.mp4",
          trimStartSec: 10,
          trimEndSec: 120,
          durationSec: 110,
          crop: null,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body_splice",
          sourceId: "src_relay",
          filePath: "r.mp4",
          fileName: "r.mp4",
          trimStartSec: 120,
          trimEndSec: 190,
          durationSec: 70,
          crop: null,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      lufsMap,
    );
    // Ref is body (-14.5 LUFS); hook (-11.5) attenuated to safe floor -2.0 dB; body 0 dB; relay (-18.0) boosted +3.5 dB
    expect(balanced[0].gainDb).toBe(-2.0);
    expect(balanced[1].gainDb).toBe(0);
    expect(balanced[2].gainDb).toBe(3.5);

    const clip: MashupClipDto = {
      no: 1,
      title: "test",
      orientation: "portrait",
      targetWidth: 1080,
      targetHeight: 1920,
      segments: [
        {
          role: "hook",
          sourceId: "src_hook",
          filePath: "h.mp4",
          fileName: "h.mp4",
          trimStartSec: 0,
          trimEndSec: 8.1, // 0.10s AFTER a scene cut at 8.00s -> 3 frames of residual next shot!
          durationSec: 8.1,
          crop: null,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_body",
          filePath: "b.mp4",
          fileName: "b.mp4",
          trimStartSec: 9.92, // 0.08s BEFORE a scene cut at 10.00s -> 2 frames of previous shot!
          trimEndSec: 140,
          durationSec: 130.08,
          crop: null,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_hook",
      bodySourceIds: ["src_body"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 138.18,
      hookDurationSec: 8.1,
      midSpliceCount: 0,
      dedupRecipe: {
        speedRatio: 1,
        zoomRatio: 1,
        eqBrightness: 0,
        eqContrast: 1,
        eqSaturation: 1,
        filmGrainStrength: 0,
        addTransitionWhoosh: false,
        horizontalFlip: false,
        seed: 1,
      },
      originality: { totalScore: 90, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "ok",
      hookText: "hook",
      endText: "end",
    };
    const diffs: CutMutationDiffDto[] = [];
    const snapped = snapClipSeamsToAvoidFlashFrames({
      clips: [clip],
      sceneCutsBySourceId: new Map([
        ["src_hook", [8.0]],
        ["src_body", [10.0]],
      ]),
      audioBySourceId: new Map([
        [
          "src_hook",
          {
            episodeNum: 1,
            noiseFloorDb: -40,
            runs: [{ episodeNum: 1, absStartSec: 0.5, absEndSec: 7.4, peakDb: -12 }],
          },
        ],
        [
          "src_body",
          {
            episodeNum: 2,
            noiseFloorDb: -40,
            runs: [{ episodeNum: 2, absStartSec: 10.3, absEndSec: 15.0, peakDb: -12 }],
          },
        ],
      ]),
      diffs,
    });
    expect(snapped).toBe(2);
    expect(clip.segments[0].trimEndSec).toBe(7.96);
    expect(clip.segments[1].trimStartSec).toBe(10.03);
    expect(diffs.length).toBe(2);
  });

  it("extracts SHA-256 digests and rejects tampered installer downloads while allowing valid checksums", async () => {
    const dataDir = makeTempDir("muxi-v13-upd-");
    setStoreDataDirForTests(dataDir);

    const payload = Buffer.from("MZ-fake-installer-binary-v1.3.0");
    const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
    const badHash = "0".repeat(64);

    expect(
      extractExpectedSha256(
        undefined,
        "MUXI-Setup-1.3.0.exe",
        `${goodHash}  MUXI-Setup-1.3.0.exe\n`,
      ),
    ).toBe(goodHash);
    expect(
      extractExpectedSha256(`SHA256: \`${goodHash}\``, "MUXI-Setup-1.3.0.exe"),
    ).toBe(goodHash);

    const makeMockFetch = (): typeof fetch => async () =>
      new Response(new Uint8Array(payload), {
        status: 200,
        headers: { "content-length": String(payload.byteLength) },
      });

    // Tampered hash MUST throw and NOT invoke launchFile
    let launchedPath = "";
    await expect(
      downloadAndLaunchGitHubUpdate({
        downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v1.3.0/MUXI-Setup-1.3.0.exe",
        fileName: "MUXI-Setup-1.3.0.exe",
        expectedSha256: badHash,
        fetchImpl: makeMockFetch(),
        launchFile: async (p) => {
          launchedPath = p;
          return "";
        },
      }),
    ).rejects.toThrow(/SHA-256 校验失败/);
    expect(launchedPath).toBe("");

    // Matching hash succeeds and launches installer
    const okRes = await downloadAndLaunchGitHubUpdate({
      downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v1.3.0/MUXI-Setup-1.3.0.exe",
      fileName: "MUXI-Setup-1.3.0.exe",
      expectedSha256: goodHash,
      fetchImpl: makeMockFetch(),
      launchFile: async (p) => {
        launchedPath = p;
        return "";
      },
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.sha256).toBe(goodHash);
    expect(fs.existsSync(launchedPath)).toBe(true);
  });
});
