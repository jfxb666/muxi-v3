import type { DatabaseSync } from "node:sqlite";
import type { CepSpec } from "../../src/main/edit-plan/schemas";

export const SOURCE_SHA = "a".repeat(64);

/** 夹具里唯一的素材相对路径；测试需要真实落盘时按它建文件。 */
export const MEDIA_REL_PATH = "source.mp4";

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
        relPath: MEDIA_REL_PATH,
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

/**
 * 方案/素材种子（从 edit-plan-from-variant 测试提取，供多个测试文件共用）。
 * 只写 NOT NULL 必需列：assets(id, project_id, source_path, has_audio, availability_status) 之外
 * 的列都由这个助手显式给值，避免每个用例重复铺一遍 15 个字段。
 */
export function seedAsset(
  db: DatabaseSync,
  id: string,
  options: {
    projectId?: string;
    rootPath?: string;
    contentHash?: string | null;
    durationMs?: number | null;
    width?: number | null;
    height?: number | null;
    fps?: number | null;
    hasAudio?: number;
    availability?: string;
  } = {}
): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    options.projectId ?? "p1",
    `${options.rootPath ?? "C:/tmp/p1/media"}/${id}.mp4`,
    "contentHash" in options ? (options.contentHash as string | null) : SOURCE_SHA,
    options.durationMs === undefined ? 300_000 : options.durationMs,
    options.width === undefined ? 1080 : options.width,
    options.height === undefined ? 1920 : options.height,
    options.fps === undefined ? 30 : options.fps,
    options.hasAudio ?? 1,
    options.availability ?? "available"
  );
}

export function seedBatch(
  db: DatabaseSync,
  options: { projectId?: string; batchId?: string; variantId?: string; variantTitle?: string; minSec?: number; maxSec?: number } = {}
): void {
  const projectId = options.projectId ?? "p1";
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '测试批次', 10, ?, ?)`
  ).run(options.batchId ?? "b1", projectId, options.minSec ?? 30, options.maxSec ?? 180);
  db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', ?)`).run(
    options.variantId ?? "v1",
    options.batchId ?? "b1",
    options.variantTitle ?? "第一组 A"
  );
}

export function seedSegments(
  db: DatabaseSync,
  rows: Array<{ assetId: string | null; startMs: number; endMs: number; role?: string; variantId?: string }>
): void {
  const insert = db.prepare(
    `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`
  );
  rows.forEach((row, index) => {
    insert.run(`s${index}`, row.variantId ?? "v1", row.assetId, index, row.role ?? "body", row.startMs, row.endMs);
  });
}
