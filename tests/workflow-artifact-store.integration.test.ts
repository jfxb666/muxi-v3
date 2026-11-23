import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name !== "userData") throw new Error("unexpected electron path request: " + name);
      return state.userData;
    }
  }
}));

import { closeDatabase, getDatabase } from "../src/main/database/connection";
import {
  cleanupWorkflowArtifactTemps,
  findReusableWorkflowArtifact,
  getWorkflowArtifactFilePath,
  importWorkflowArtifact,
  verifyWorkflowArtifactFileAtPath,
  verifyWorkflowArtifactReference,
  writeWorkflowArtifact
} from "../src/main/workflows/artifact-store";
import { artifactCacheKey, artifactObjectsRoot, seedProject, seedRun } from "./helpers/workflow-fixture";

let workdir = "";

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-store-"));
  state.userData = workdir;
});

afterEach(async () => {
  closeDatabase();
  await fs.rm(workdir, { recursive: true, force: true });
});

async function countObjectFiles(): Promise<number> {
  const root = artifactObjectsRoot(workdir);
  let total = 0;
  for (const prefix of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!prefix.isDirectory()) continue;
    const entries = await fs.readdir(path.join(root, prefix.name));
    total += entries.filter(entry => entry.endsWith(".artifact")).length;
  }
  return total;
}

async function listTempFiles(): Promise<string[]> {
  const found: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.name.startsWith(".tmp-")) found.push(full);
    }
  };
  await visit(path.join(workdir, "artifacts", "workflows"));
  return found;
}

function writeRun(key = "main") {
  const projectId = seedProject();
  const { runId } = seedRun({ projectId, stages: [{ id: "extract" }] });
  return { projectId, runId, stageId: "extract", key };
}

describe("workflow artifact store (real fs + sqlite)", () => {
  it("persists an object and its reference row with a deterministic uri", async () => {
    const { runId, stageId, key } = writeRun();
    const data = Buffer.from("muxi-artifact-payload", "utf8");
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(runId, stageId, key), mediaType: "video/mp4", data });

    expect(stored.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.uri).toBe("muxi-artifact://sha256/" + stored.sha256);
    expect(stored.sizeBytes).toBe(data.length);
    expect(stored.metadata).toMatchObject({ committedAt: expect.any(String) });

    const rows = getDatabase().prepare("SELECT * FROM workflow_artifacts WHERE run_id=? AND stage_id=?").all(runId, stageId) as Array<{ sha256: string; size_bytes: number; uri: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].sha256).toBe(stored.sha256);
    expect(rows[0].size_bytes).toBe(data.length);
    const sha256 = stored.sha256!;
    await expect(fs.stat(await getWorkflowArtifactFilePath({ runId, stageId, key, uri: stored.uri, sha256 }))).resolves.toBeTruthy();
    expect(await verifyWorkflowArtifactReference({ runId, stageId, key, uri: stored.uri, sha256, sizeBytes: data.length })).toBe(true);
    expect(await countObjectFiles()).toBe(1);
    expect(await listTempFiles()).toEqual([]);
  });

  it("keeps one physical object when the same content is written from two runs", async () => {
    const projectId = seedProject();
    const first = seedRun({ projectId, stages: [{ id: "extract" }] });
    const second = seedRun({ projectId, stages: [{ id: "extract" }] });
    const data = Buffer.from("shared-content", "utf8");

    const a = await writeWorkflowArtifact({ ...artifactCacheKey(first.runId, "extract"), mediaType: "video/mp4", data });
    const b = await writeWorkflowArtifact({ ...artifactCacheKey(second.runId, "extract"), mediaType: "video/mp4", data });

    expect(a.sha256).toBe(b.sha256);
    expect(await countObjectFiles()).toBe(1);
    const rows = getDatabase().prepare("SELECT COUNT(*) AS n FROM workflow_artifacts WHERE sha256=?").get(a.sha256!) as { n: number };
    expect(rows.n).toBe(2);
  });

  it("overwrites the reference in place when the same key is written twice in one stage", async () => {
    const { runId, stageId } = writeRun();
    const first = await writeWorkflowArtifact({ ...artifactCacheKey(runId, stageId), mediaType: "video/mp4", data: Buffer.from("one", "utf8") });
    const second = await writeWorkflowArtifact({ ...artifactCacheKey(runId, stageId), mediaType: "video/mp4", data: Buffer.from("two", "utf8") });

    expect(second.sha256).not.toBe(first.sha256);
    const rows = getDatabase().prepare("SELECT sha256 FROM workflow_artifacts WHERE run_id=? AND stage_id=? AND artifact_key=?").all(runId, stageId, "main") as Array<{ sha256: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].sha256).toBe(second.sha256);
  });

  it("reuses a stored object across runs and records the producing run", async () => {
    const projectId = seedProject();
    const producer = seedRun({ projectId, stages: [{ id: "extract" }] });
    const data = Buffer.from("reusable", "utf8");
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(producer.runId, "extract"), mediaType: "video/mp4", data });
    const consumer = seedRun({ projectId, stages: [{ id: "extract" }] });

    const reused = await findReusableWorkflowArtifact({ ...artifactCacheKey(consumer.runId, "extract"), mediaType: "video/mp4" });

    expect(reused?.sha256).toBe(stored.sha256);
    expect(reused?.uri).toBe(stored.uri);
    const row = getDatabase().prepare("SELECT metadata_json FROM workflow_artifacts WHERE run_id=? AND stage_id=?").get(consumer.runId, "extract") as { metadata_json: string };
    expect(JSON.parse(row.metadata_json)).toMatchObject({ reusedFromRunId: producer.runId });
    expect(await countObjectFiles()).toBe(1);
  });

  it("refuses to reuse an object whose file no longer matches the recorded hash", async () => {
    const projectId = seedProject();
    const producer = seedRun({ projectId, stages: [{ id: "extract" }] });
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(producer.runId, "extract"), mediaType: "video/mp4", data: Buffer.from("corrupt-me", "utf8") });
    const consumer = seedRun({ projectId, stages: [{ id: "extract" }] });
    await fs.writeFile(path.join(artifactObjectsRoot(workdir), stored.sha256!.slice(0, 2), stored.sha256 + ".artifact"), "tampered");

    expect(await findReusableWorkflowArtifact({ ...artifactCacheKey(consumer.runId, "extract"), mediaType: "video/mp4" })).toBeNull();
    expect(getDatabase().prepare("SELECT COUNT(*) AS n FROM workflow_artifacts WHERE run_id=?").get(consumer.runId)).toEqual({ n: 0 });
  });

  it("verifies size, uri and file existence independently", async () => {
    const { runId, stageId, key } = writeRun();
    const data = Buffer.from("verify-me", "utf8");
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(runId, stageId, key), mediaType: "video/mp4", data });
    const identity = { runId, stageId, key, uri: stored.uri, sha256: stored.sha256! };

    expect(await verifyWorkflowArtifactReference({ ...identity, sizeBytes: data.length })).toBe(true);
    expect(await verifyWorkflowArtifactReference({ ...identity, sizeBytes: data.length + 1 })).toBe(false);
    expect(await verifyWorkflowArtifactReference({ ...identity, uri: "muxi-artifact://sha256/" + "d".repeat(64) })).toBe(false);
    await fs.unlink(path.join(artifactObjectsRoot(workdir), stored.sha256!.slice(0, 2), stored.sha256 + ".artifact"));
    expect(await verifyWorkflowArtifactReference(identity)).toBe(false);
    expect(await verifyWorkflowArtifactFileAtPath(path.join(artifactObjectsRoot(workdir), "missing"), stored.sha256!)).toBe(false);
  });

  it("serialises concurrent writes of identical content into a single object", async () => {
    const projectId = seedProject();
    const data = Buffer.from("concurrent-payload", "utf8");
    const runs = Array.from({ length: 6 }, () => seedRun({ projectId, stages: [{ id: "extract" }] }).runId);

    const written = await Promise.all(runs.map(runId => writeWorkflowArtifact({ ...artifactCacheKey(runId, "extract"), mediaType: "video/mp4", data })));

    expect(new Set(written.map(item => item.sha256)).size).toBe(1);
    expect(await countObjectFiles()).toBe(1);
    expect(getDatabase().prepare("SELECT COUNT(*) AS n FROM workflow_artifacts").get()).toEqual({ n: runs.length });
    expect(await listTempFiles()).toEqual([]);
  });

  it("cleans stale temp files and releases the lock after a failed import", async () => {
    const { runId, stageId } = writeRun();
    const leftover = path.join(workdir, "artifacts", "workflows", runId, stageId, ".tmp-leftover");
    await fs.mkdir(path.dirname(leftover), { recursive: true });
    await fs.writeFile(leftover, "leftover");

    expect(await cleanupWorkflowArtifactTemps()).toBe(1);
    expect(await listTempFiles()).toEqual([]);

    await expect(importWorkflowArtifact({ ...artifactCacheKey(runId, stageId), mediaType: "video/mp4", sourcePath: path.join(workdir, "does-not-exist.mp4") }))
      .rejects.toBeTruthy();
    expect(await listTempFiles()).toEqual([]);

    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(runId, stageId), mediaType: "video/mp4", data: Buffer.from("after-failure", "utf8") });
    expect(stored.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
