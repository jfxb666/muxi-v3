import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * 新版对齐旧版：方案绑定的片尾/模板要真的进 CEP（SPEC §26）。
 *
 * 旧版（`short-drama-batch/executors.ts`）给片尾和模板各写一条独立轨，纯文本片尾只
 * 告警跳过、image 片尾固定 3 秒、image 模板铺满主轨。这里逐条钉住这些结局。
 */

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({
  app: { getPath: () => join(process.cwd(), ".tmp-overlay-test") },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("未初始化数据库");
    return state.db;
  },
}));

const { DatabaseSync: Sqlite } = await import("node:sqlite");
const { runMigrations } = await import("../src/main/database/migrations");
const { buildCepSpecFromVariant } = await import("../src/main/edit-plan/from-variant");

let root: string;

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function writeFile(relPath: string, text: string): string {
  const target = join(root, relPath);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, text, "utf8");
  return target;
}

function seedAsset(id: string, sourcePath: string, contentHash: string, durationMs: number | null): void {
  state.db!
    .prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
       VALUES (?, 'p1', ?, ?, ?, 1920, 1080, 30, 1, 'available')`
    )
    .run(id, sourcePath, contentHash, durationMs);
}

function seedVariant(): void {
  state.db!.prepare(`INSERT INTO projects (id, name, root_path) VALUES ('p1', '项目', ?)`).run(root);
  state.db!
    .prepare(
      `INSERT INTO batches (id, project_id, name, strategy, target_count, min_count, max_count,
                            duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold)
       VALUES ('b1', 'p1', '批次', 'standard', 1, 1, 5, 60, 600, 60, 0.8)`
    )
    .run();
  state.db!
    .prepare(`INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES ('v1', 'b1', 'standard', '方案', 'draft', 'draft')`)
    .run();
}

function seedMainSegment(): void {
  state.db!
    .prepare(`INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES ('v1', NULL, 'a1', 0, 'hook', 0, 60000)`)
    .run();
}

function attachOutro(id: string, name: string, assetKind: string, assetPath: string | null): void {
  state.db!
    .prepare(
      `INSERT INTO outro_library (id, project_id, name, content_text, asset_path, asset_kind)
       VALUES (?, 'p1', ?, ?, ?, ?)`
    )
    .run(id, name, assetPath ? "" : "文字片尾", assetPath, assetKind);
  state.db!
    .prepare(
      `INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json)
       VALUES ('oa1', 'v1', ?, 'manual', 1, '{}')`
    )
    .run(id);
}

function attachTemplate(id: string, name: string, assetKind: "image" | "video", assetPath: string): void {
  state.db!
    .prepare(
      `INSERT INTO presentation_templates (id, project_id, name, asset_path, asset_kind)
       VALUES (?, 'p1', ?, ?, ?)`
    )
    .run(id, name, assetPath, assetKind);
  state.db!
    .prepare(
      `INSERT INTO variant_template_assignments (id, variant_id, template_id, assignment_strategy, assignment_order, template_version, snapshot_json)
       VALUES ('ta1', 'v1', ?, 'manual', 0, 1, '{}')`
    )
    .run(id);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-overlay-"));
  state.db = new Sqlite(":memory:");
  runMigrations(state.db);
  // 主轨素材必须在磁盘上，且指纹与库里一致。
  const mainFile = writeFile("media/main.mp4", "main-media");
  seedVariant();
  seedAsset("a1", mainFile, sha256("main-media"), 60000);
  seedMainSegment();
});

afterEach(() => {
  state.db?.close();
  state.db = null;
  rmSync(root, { recursive: true, force: true });
});

describe("CEP 覆盖层对齐旧版（片尾 / 模板）", () => {
  it("纯文本片尾：跳过并告警，不阻断创建", () => {
    attachOutro("o1", "文字片尾", "text", null);

    const result = buildCepSpecFromVariant("v1");

    expect(result.spec.outro).toBeNull();
    expect(result.warnings.join(" ")).toContain("纯文本内容");
  });

  it("image 片尾：固定 3 秒（与旧版一致）", () => {
    const imagePath = writeFile("media/outro.png", "outro-image");
    seedAsset("a2", imagePath, sha256("outro-image"), null);
    attachOutro("o1", "图片片尾", "image", imagePath);

    const result = buildCepSpecFromVariant("v1");

    expect(result.spec.outro).toMatchObject({
      kind: "asset",
      assetId: "a2",
      libraryId: "o1",
      relPath: "media/outro.png",
      durationMs: 3000,
    });
  });

  it("video 模板：时长取自素材探测值，并按适配器铺满行为声明 loop=true", () => {
    const templatePath = writeFile("media/template.mp4", "template-video");
    seedAsset("a3", templatePath, sha256("template-video"), 8000);
    attachTemplate("t1", "视频模板", "video", templatePath);

    const result = buildCepSpecFromVariant("v1");

    expect(result.spec.template).toEqual(
      expect.objectContaining({ assetId: "a3", durationMs: 8000, loop: true, relPath: "media/template.mp4" })
    );
  });

  it("image 模板：用主轨总时长铺满并标记 loop", () => {
    const templatePath = writeFile("media/template.png", "template-image");
    seedAsset("a3", templatePath, sha256("template-image"), null);
    attachTemplate("t1", "图片模板", "image", templatePath);

    const result = buildCepSpecFromVariant("v1");

    expect(result.spec.template).toEqual(
      expect.objectContaining({ durationMs: 60000, loop: true, relPath: "media/template.png" })
    );
  });

  it("图片片尾未登记为项目素材（位于项目内）：按 kind=library 实时算 SHA-256 写入 CEP", () => {
    const orphanPath = writeFile("media/orphan.png", "orphan");
    attachOutro("o1", "未登记片尾", "image", orphanPath);

    const result = buildCepSpecFromVariant("v1");

    expect(result.spec.outro).toEqual(
      expect.objectContaining({
        kind: "library",
        assetId: "lib:o1",
        libraryId: "o1",
        relPath: "media/orphan.png",
        assetSha256: sha256("orphan"),
        durationMs: 3000,
      })
    );
  });

  it("视频片尾未登记且缺探测时长：仍告警跳过，不编造时长", () => {
    const orphanVideo = writeFile("media/orphan-outro.mp4", "orphan-video");
    attachOutro("o2", "未登记视频片尾", "video", orphanVideo);

    const result = buildCepSpecFromVariant("v1");

    expect(result.spec.outro).toBeNull();
    expect(result.warnings.join(" ")).toContain("未登记");
  });

  it("片尾素材在项目目录之外：告警跳过（CEP 不允许绝对路径）", () => {
    const outside = mkdtempSync(join(tmpdir(), "muxi-outside-"));
    const outsidePath = join(outside, "outro.png");
    writeFileSync(outsidePath, "outside-image", "utf8");
    seedAsset("a9", outsidePath, sha256("outside-image"), null);
    attachOutro("o1", "外部片尾", "image", outsidePath);

    try {
      const result = buildCepSpecFromVariant("v1");
      expect(result.spec.outro).toBeNull();
      expect(result.warnings.join(" ")).toContain("不在项目目录内");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("路径所指文件不存在：抛出 source_missing（旧版在这一点上直接失败）", () => {
    attachOutro("o1", "丢失片尾", "image", join(root, "media", "missing.png"));

    expect(() => buildCepSpecFromVariant("v1")).toThrowError(/素材不可用/);
  });
});
