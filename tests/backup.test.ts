import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "0.1.0" },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import {
  createProjectBackup,
  previewProjectBackup,
  restoreProjectBackup,
} from "../src/main/services/backup-service";

function seedProject(db: DatabaseSync, rootPath: string): { mediaPath: string; framePath: string } {
  const mediaPath = path.join(rootPath, "source.mp4");
  const framePath = path.join(rootPath, "frame.jpg");
  fs.writeFileSync(mediaPath, "media-bytes");
  fs.writeFileSync(framePath, "frame-bytes");

  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '测试项目', ?)").run(rootPath);
  db.prepare(
    `INSERT INTO assets (
       id, project_id, source_path, content_hash, duration_ms, width, height, fps,
       video_codec, audio_codec, has_audio, file_size_bytes, availability_status
     ) VALUES ('a1', 'p1', ?, 'hash', 10000, 640, 360, 30, 'h264', 'aac', 1, 11, 'available')`
  ).run(mediaPath);
  db.prepare(
    `INSERT INTO analysis_runs (
       id, project_id, asset_id, model, prompt_version, status,
       input_tokens, output_tokens, estimated_cost_usd
     ) VALUES ('ar1', 'p1', 'a1', 'test-model', 'v1', 'succeeded', 1200, 800, 0.0042)`
  ).run();
  db.prepare(
    `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text, frame_path)
     VALUES ('e1', 'p1', 'a1', 'scene', 0, 2000, 'scene one', ?)`
  ).run(framePath);
  db.prepare(
    `INSERT INTO candidates (
       id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, evidence_status, analysis_run_id
     ) VALUES ('c1', 'a1', 'p1', 0, 2000, 'hook', '["e1"]', 'verified', 'ar1')`
  ).run();
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status) VALUES ('cl1', 'a1', 'p1', 'clip', 0, 2000, 'draft')"
  ).run();
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec)
     VALUES ('b1', 'p1', 'batch', 2, 1, 2, 10, 30)`
  ).run();
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title, plan_status)
     VALUES ('v1', 'b1', 'hook_first', 'variant', 'valid')`
  ).run();
  db.prepare(
    `INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms)
     VALUES ('vs1', 'v1', 'c1', 0, 'hook', 0, 2000)`
  ).run();
  db.prepare(
    `INSERT INTO variant_plan_versions (id, variant_id, version, segments, label)
     VALUES ('pv1', 'v1', 1, '[{"candidateId":"c1","startMs":0,"endMs":2000}]', 'v1')`
  ).run();
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, variant_id, batch_id)
     VALUES ('rj1', 'cl1', 'p1', ?, 'completed', 'v1', 'b1')`
  ).run(path.join(rootPath, "output.mp4"));
  db.prepare(
    "INSERT INTO task_events (task_id, sequence, event_type, stage, message) VALUES ('rj1', 1, 'completed', 'done', 'ok')"
  ).run();
  db.prepare(
    "INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES ('q1', 'rj1', 'passed', '[]')"
  ).run();
  db.prepare(
    "INSERT INTO approvals (id, render_job_id, decision, reason, qa_report_id) VALUES ('ap1', 'rj1', 'approved', 'ok', 'q1')"
  ).run();

  return { mediaPath, framePath };
}

describe("project backup and restore", () => {
  let db: DatabaseSync;
  let tempRoot: string;
  let backupDir: string;
  let restoreDir: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-backup-test-"));
    backupDir = path.join(tempRoot, "backups");
    restoreDir = path.join(tempRoot, "restore");
    fs.mkdirSync(backupDir);
    fs.mkdirSync(restoreDir);
  });

  afterEach(() => {
    testState.db = null;
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("creates, validates and restores a complete project snapshot", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: true });

    const preview = previewProjectBackup(backup.backupPath);
    expect(preview.valid).toBe(true);
    expect(preview.hasMedia).toBe(true);
    expect(preview.counts).toMatchObject({
      assets: 1, clips: 1, candidates: 1, evidence: 1, analysisRuns: 1,
      batches: 1, variants: 1, renderJobs: 1, taskEvents: 1, qaReports: 1, approvals: 1,
    });

    const restored = restoreProjectBackup({ backupPath: backup.backupPath, targetDir: restoreDir });
    expect(restored.counts).toEqual(preview.counts);
    expect(fs.existsSync(restored.rootPath)).toBe(true);

    const candidate = db.prepare(
      "SELECT evidence_ids, analysis_run_id FROM candidates WHERE project_id = ?"
    ).get(restored.projectId) as { evidence_ids: string; analysis_run_id: string };
    const evidence = db.prepare(
      "SELECT id, frame_path FROM evidence WHERE project_id = ?"
    ).get(restored.projectId) as { id: string; frame_path: string };
    const analysisRun = db.prepare(
      "SELECT input_tokens, output_tokens, estimated_cost_usd FROM analysis_runs WHERE project_id = ?"
    ).get(restored.projectId) as {
      input_tokens: number; output_tokens: number; estimated_cost_usd: number;
    };
    expect(JSON.parse(candidate.evidence_ids)).toEqual([evidence.id]);
    expect(candidate.analysis_run_id).toBeTruthy();
    expect(analysisRun).toEqual({ input_tokens: 1200, output_tokens: 800, estimated_cost_usd: 0.0042 });
    expect(fs.existsSync(evidence.frame_path)).toBe(true);

    const events = db.prepare(
      "SELECT id, task_id FROM task_events WHERE task_id IN (SELECT id FROM render_jobs WHERE project_id = ?)"
    ).all(restored.projectId) as Array<{ id: number; task_id: string }>;
    expect(events).toHaveLength(1);
    expect(events[0].id).toBeGreaterThan(0);

    const plan = db.prepare(
      "SELECT segments FROM variant_plan_versions WHERE variant_id IN (SELECT id FROM variants WHERE batch_id IN (SELECT id FROM batches WHERE project_id = ?))"
    ).get(restored.projectId) as { segments: string };
    const planSegments = JSON.parse(plan.segments) as Array<{ candidateId: string }>;
    const newCandidate = db.prepare("SELECT id FROM candidates WHERE project_id = ?").get(restored.projectId) as { id: string };
    expect(planSegments[0].candidateId).toBe(newCandidate.id);

    const restoredApproval = db.prepare(
      "SELECT qa_report_id FROM approvals WHERE render_job_id IN (SELECT id FROM render_jobs WHERE project_id = ?)"
    ).get(restored.projectId) as { qa_report_id: string };
    const restoredQa = db.prepare(
      "SELECT id FROM qa_reports WHERE render_job_id IN (SELECT id FROM render_jobs WHERE project_id = ?)"
    ).get(restored.projectId) as { id: string };
    expect(restoredApproval.qa_report_id).toBe(restoredQa.id);
    expect(restoredApproval.qa_report_id).not.toBe("q1");
  });

  it("rejects a malformed manifest", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: false });
    fs.writeFileSync(path.join(backup.backupPath, "manifest.json"), "{}", "utf8");
    expect(() => previewProjectBackup(backup.backupPath)).toThrow();
  });

  it("rejects restore when the snapshot hash is corrupted", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: false });
    fs.appendFileSync(path.join(backup.backupPath, "project.json"), "\n", "utf8");

    const preview = previewProjectBackup(backup.backupPath);
    expect(preview.valid).toBe(false);
    expect(preview.warning).toContain("哈希不匹配");
    expect(() => restoreProjectBackup({ backupPath: backup.backupPath, targetDir: restoreDir })).toThrow("快照哈希不匹配");
  });

  it("rejects a backup target that is a file without leaking its absolute path", () => {
    seedProject(db, tempRoot);
    const blocked = path.join(tempRoot, "blocked-target");
    fs.writeFileSync(blocked, "not a directory", "utf8");

    let message = "";
    try {
      createProjectBackup({ projectId: "p1", targetDir: blocked, includeMedia: false });
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("备份目录不可用");
    expect(message).toContain("文件");
    expect(message).not.toContain(blocked);
  });

  it("rejects a backup path that is a file before reading manifest files", () => {
    const blocked = path.join(tempRoot, "backup-file");
    fs.writeFileSync(blocked, "not a directory", "utf8");

    let message = "";
    try {
      previewProjectBackup(blocked);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("备份路径不是文件夹");
    expect(message).not.toContain(blocked);
  });

  it("rejects a media file replaced by an escaping symlink and reads nothing outside (C-07)", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: true });

    // 从 project.json（快照）找到备份内的资产媒体相对路径，替换为指向备份目录之外的符号链接。
    const snapshotPath = path.join(backup.backupPath, "project.json");
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as {
      assets?: Array<{ backup_media?: string | null }>;
    };
    const backupMedia = snapshot.assets?.find((asset) => asset.backup_media)?.backup_media;
    expect(backupMedia).toBeTruthy();
    const mediaFile = path.join(backup.backupPath, ...backupMedia!.split("/"));
    fs.rmSync(mediaFile);
    const secretPath = path.join(tempRoot, "outside-secret.txt");
    fs.writeFileSync(secretPath, "TOP-SECRET-OUTSIDE-CONTENT");
    try {
      fs.symlinkSync(secretPath, mediaFile, "file");
    } catch (err) {
      // 普通 Windows 账户无文件 symlink 权限（EPERM）时，改用免特权 NTFS junction 替换父目录，
      // 同样真实验证逐级 lstat + realpath 对目录符号链接逃逸的拦截。
      if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      const mediaParent = path.dirname(mediaFile);
      const outsideDir = path.join(tempRoot, "outside-media-dir");
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, path.basename(mediaFile)), "TOP-SECRET-OUTSIDE-CONTENT");
      fs.rmSync(mediaParent, { recursive: true, force: true });
      fs.symlinkSync(outsideDir, mediaParent, "junction");
    }

    let errorMessage = "";
    try {
      restoreProjectBackup({ backupPath: backup.backupPath, targetDir: restoreDir });
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    expect(errorMessage).toContain("符号链接");

    // 恢复目录（及临时媒体目录）中不得出现外部文件内容。
    const restoredTree = fs.existsSync(restoreDir) ? fs.readdirSync(restoreDir, { recursive: true }) : [];
    for (const entry of restoredTree) {
      const full = path.join(restoreDir, String(entry));
      if (fs.statSync(full).isFile()) {
        expect(fs.readFileSync(full, "utf8")).not.toContain("TOP-SECRET-OUTSIDE-CONTENT");
      }
    }
  });

  it("still restores through a symlinked backup root (realpath containment allows the root itself) (C-07)", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: true });
    // 备份根目录本身的符号链接是合法使用方式（root 的 realpath 即自身基准）。
    // Windows 上用免特权 junction 等价测试目录符号链接。
    const linkedRoot = path.join(tempRoot, "linked-backup");
    fs.symlinkSync(backup.backupPath, linkedRoot, process.platform === "win32" ? "junction" : "dir");
    const restored = restoreProjectBackup({ backupPath: linkedRoot, targetDir: restoreDir });
    expect(restored.counts.assets).toBe(1);
    expect(fs.existsSync(restored.rootPath)).toBe(true);
  });

  it("rejects a manifest-relative ../ escape path (defense in depth) (C-07)", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: true });
    const snapshotPath = path.join(backup.backupPath, "project.json");
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as {
      assets?: Array<{ backup_media?: string | null }>;
    };
    const asset = snapshot.assets?.find((item) => item.backup_media);
    expect(asset?.backup_media).toBeTruthy();
    asset!.backup_media = "../outside-secret.txt";
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
    fs.writeFileSync(path.join(tempRoot, "outside-secret.txt"), "TOP-SECRET-OUTSIDE-CONTENT");

    // 模拟恶意备份作者：篡改快照后同步重算哈希，绕过 manifest 完整性校验，
    // 让恢复流程走到路径解析层（defense in depth 的本层防护必须独立生效）。
    const manifestPath2 = path.join(backup.backupPath, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath2, "utf8")) as { snapshotSha256: string };
    const hash = createHash("sha256").update(fs.readFileSync(snapshotPath)).digest("hex");
    manifest.snapshotSha256 = hash;
    fs.writeFileSync(manifestPath2, JSON.stringify(manifest));

    expect(() => restoreProjectBackup({ backupPath: backup.backupPath, targetDir: restoreDir }))
      .toThrow(/非法文件路径|符号链接|备份目录之外/);
  });

  it("reports a malformed manifest with an actionable message", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: false });
    fs.writeFileSync(path.join(backup.backupPath, "manifest.json"), "{}", "utf8");

    let message = "";
    try {
      previewProjectBackup(backup.backupPath);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("备份清单格式无效");
    expect(message).not.toContain("invalid_type");
    expect(message).not.toContain("expected");
    expect(message).not.toContain(backup.backupPath);
  });

  it("reports a corrupt project snapshot without exposing parser internals", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: false });
    fs.writeFileSync(path.join(backup.backupPath, "project.json"), "{not-json", "utf8");

    let message = "";
    try {
      previewProjectBackup(backup.backupPath);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("project.json 不是有效 JSON");
    expect(message).not.toContain("Unexpected token");
  });

  it("rolls back a partially created restore directory when media is missing", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: true });
    const backedUpMedia = path.join(backup.backupPath, "media", "a1.mp4");
    expect(fs.existsSync(backedUpMedia)).toBe(true);
    fs.rmSync(backedUpMedia);

    let message = "";
    try {
      restoreProjectBackup({ backupPath: backup.backupPath, targetDir: restoreDir });
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("备份不完整");
    expect(message).toContain("媒体文件缺失");
    expect(message).not.toContain(backup.backupPath);
    expect(fs.readdirSync(restoreDir)).toEqual([]);
  });

  it("rejects a restore target that is a file without leaking its absolute path", () => {
    seedProject(db, tempRoot);
    const backup = createProjectBackup({ projectId: "p1", targetDir: backupDir, includeMedia: false });
    const blocked = path.join(tempRoot, "restore-file");
    fs.writeFileSync(blocked, "not a directory", "utf8");

    let message = "";
    try {
      restoreProjectBackup({ backupPath: backup.backupPath, targetDir: blocked });
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("恢复目标不可用");
    expect(message).not.toContain(blocked);
  });
});
