import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_TRASH_KEEP,
  pruneTrash,
  snapshotBeforeDelete,
} from "../src/main/services/delivery-reclaim-trash";

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function draftDir(name: string, files: Record<string, string>): string {
  const dir = path.join(tempDir("muxi-draft-"), name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("snapshotBeforeDelete（§25.119）", () => {
  it("把草稿的结构文件复制到回收站，并报出复制了多少字节", () => {
    const draft = draftDir("MUXI-a", {
      "draft_content.json": "content",
      "draft_meta_info.json": "meta",
      ".muxi-workflow.json": "sidecar",
    });
    const trashRoot = tempDir("muxi-trash-");

    const result = snapshotBeforeDelete({
      projectId: "project-1",
      items: [{ kind: "draft", path: draft }],
      trashRoot,
      now: "2026-12-05T04:00:00.000Z",
    });

    expect(result.kept).toHaveLength(1);
    expect(result.kept[0]!.bytes).toBe("content".length + "meta".length + "sidecar".length);
    expect(result.skipped).toEqual([]);
    expect(fs.existsSync(path.join(result.kept[0]!.copyPath, "draft_content.json"))).toBe(true);
    // 目录名带时间戳与本项目前缀，方便人翻
    expect(path.basename(result.trashRoot)).toBe("20261205040000-project-");
  });

  it("成片不进快照：体积大，且能从 CEP 重渲", () => {
    const trashRoot = tempDir("muxi-trash-");
    const result = snapshotBeforeDelete({
      projectId: "project-1",
      items: [{ kind: "render", path: path.join(trashRoot, "a.mp4") }],
      trashRoot,
      now: "2026-12-05T04:00:00.000Z",
    });

    expect(result.kept).toEqual([]);
    expect(result.skipped).toEqual([
      { path: path.join(trashRoot, "a.mp4"), reason: "成片不进快照（可由 CEP 重渲）" },
    ]);
  });

  it("目录里没有可留档的结构文件时只记跳过，不报错", () => {
    const draft = draftDir("MUXI-empty", { "media.mp4": "binary" });
    const trashRoot = tempDir("muxi-trash-");

    const result = snapshotBeforeDelete({
      projectId: "project-1",
      items: [{ kind: "draft", path: draft }],
      trashRoot,
      now: "2026-12-05T04:00:00.000Z",
    });

    expect(result.kept).toEqual([]);
    expect(result.skipped[0]?.reason).toBe("目录里没有可留档的结构文件");
  });

  it("只认 draft_content / draft_meta_info / 我们自己的侧车，别的文件不复制", () => {
    const draft = draftDir("MUXI-b", {
      "draft_content.json": "c",
      "draft_agency_config.json": "不该被复制",
    });
    const trashRoot = tempDir("muxi-trash-");

    const result = snapshotBeforeDelete({
      projectId: "project-9",
      items: [{ kind: "draft", path: draft }],
      trashRoot,
      now: "2026-12-05T04:00:00.000Z",
    });

    const copied = fs.readdirSync(result.kept[0]!.copyPath).sort();
    expect(copied).toEqual(["draft_content.json"]);
  });
});

describe("pruneTrash（回收站自身也要有上限）", () => {
  it("保留最近 keep 份，更早的删掉", () => {
    const trashRoot = tempDir("muxi-trash-");
    for (const stamp of ["20261201000000-a", "20261202000000-a", "20261203000000-a"]) {
      fs.mkdirSync(path.join(trashRoot, stamp), { recursive: true });
    }

    const result = pruneTrash({ trashRoot, keep: 2 });

    expect(result.removed).toHaveLength(1);
    expect(result.kept).toHaveLength(2);
    expect(fs.existsSync(path.join(trashRoot, "20261201000000-a"))).toBe(false);
    expect(fs.existsSync(path.join(trashRoot, "20261203000000-a"))).toBe(true);
  });

  it("目录名不是时间戳前缀的一律不动——那不是我们放的", () => {
    const trashRoot = tempDir("muxi-trash-");
    fs.mkdirSync(path.join(trashRoot, "user-notes"), { recursive: true });
    fs.mkdirSync(path.join(trashRoot, "20261201000000-a"), { recursive: true });

    pruneTrash({ trashRoot, keep: 1 });

    expect(fs.existsSync(path.join(trashRoot, "user-notes"))).toBe(true);
  });

  it("回收站不存在时安静返回（清理失败不该影响主流程）", () => {
    const missing = path.join(tempDir("muxi-trash-"), "nope");
    expect(pruneTrash({ trashRoot: missing })).toEqual({ removed: [], kept: [] });
  });

  it("keep 至少为 1，传 0 也不会把回收站清空", () => {
    const trashRoot = tempDir("muxi-trash-");
    for (const stamp of ["20261201000000-a", "20261202000000-b"]) {
      fs.mkdirSync(path.join(trashRoot, stamp), { recursive: true });
    }

    pruneTrash({ trashRoot, keep: 0 });

    expect(fs.existsSync(path.join(trashRoot, "20261202000000-b"))).toBe(true);
    expect(DEFAULT_TRASH_KEEP).toBe(10);
  });
});
