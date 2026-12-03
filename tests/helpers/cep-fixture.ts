import type { DatabaseSync } from "node:sqlite";
import type { CepSpec } from "../../src/main/edit-plan/schemas";

export const SOURCE_SHA = "a".repeat(64);

/**
 * SPEC-10 §7.10 的最小自洽 fixture：单素材、三段各 30s、无片尾。
 * 期望时长 = 90000ms，fps = 30/1。
 */
export function buildCepSpec(overrides: Partial<CepSpec> = {}): CepSpec {
  return {
    sources: [
      {
        assetId: "a1",
        assetSha256: SOURCE_SHA,
        relPath: "source.mp4",
        durationMs: 300000,
        width: 1080,
        height: 1920,
        fpsNum: 30,
        fpsDen: 1,
        hasAudio: true,
      },
    ],
    segments: [
      { index: 0, role: "hook", assetId: "a1", srcInMs: 0, srcOutMs: 30000, continuity: "hard_cut", audioMode: "source" },
      {
        index: 1,
        role: "body",
        assetId: "a1",
        srcInMs: 40000,
        srcOutMs: 70000,
        continuity: "hard_cut",
        audioMode: "source",
      },
      {
        index: 2,
        role: "ending",
        assetId: "a1",
        srcInMs: 140000,
        srcOutMs: 170000,
        continuity: "hard_cut",
        audioMode: "source",
      },
    ],
    style: {
      canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1 },
      fill: "fit",
      tracks: { main: 0, outro: 1, template: 2 },
    },
    audio: { mode: "source", sampleRate: 48000, channels: 2, gapToleranceMs: 60 },
    captions: { mode: "none", source: "ocr", segments: [] },
    outro: null,
    template: null,
    delivery: {
      profileVersion: 1,
      mp4: {
        container: "mp4",
        videoCodec: "h264",
        crf: 20,
        preset: "medium",
        pixFmt: "yuv420p",
        audioCodec: "aac",
        audioBitrateKbps: 128,
        movflags: "+faststart",
      },
      jianying: {
        draftNameTemplate: "muxi_${variantId}_v${planVersion}",
        displayName: "测试草稿",
        forceWrite: false,
      },
    },
    ...overrides,
  } as CepSpec;
}

export function seedProject(db: DatabaseSync, rootPath: string, id = "p1"): void {
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)").run(id, "测试项目", rootPath);
}
