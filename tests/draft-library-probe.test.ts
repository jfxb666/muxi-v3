import { describe, expect, it } from "vitest";
import {
  probeDraftLibrary,
  summarizeDraftLibrary,
  type DraftCliOutcome,
  type DraftLibraryProbeResult,
} from "../src/main/services/draft-library-probe";

/**
 * 适配器的守卫会遍历整个草稿库，任何工程不可读就整体停。
 * 预检必须能提前问出同一件事，所以这里用假 CLI 把每种拒绝原因都走一遍。
 */
const DIRS = "/drafts";

function fakeCli(versions: Record<string, DraftCliOutcome> | null): (args: string[]) => Promise<DraftCliOutcome> {
  return async (args: string[]) => {
    if (args[0] === "projects") {
      if (versions === null) return { status: 1, stdout: "", stderr: "cannot list" };
      return {
        status: 0,
        stdout: JSON.stringify({
          projects: Object.keys(versions).map((dir) => ({ path: `${DIRS}/${dir}`, mtime: "2026-12-01T00:00:00Z" })),
        }),
        stderr: "",
      };
    }
    const dir = args[1] ?? "";
    const key = dir.startsWith(DIRS + "/") ? dir.slice(DIRS.length + 1) : dir;
    return (versions as Record<string, DraftCliOutcome>)[key] ?? { status: 1, stdout: "", stderr: "missing" };
  };
}

function answer(appSource: string, appVersion: string, writeGuard = "allow"): DraftCliOutcome {
  return {
    status: 0,
    stdout: JSON.stringify({ app_source: appSource, app_version: appVersion, support: { write_guard: writeGuard } }),
    stderr: "",
  };
}

describe("草稿库体检", () => {
  it("全部干净 → ok，且报告扫了几个", async () => {
    const result = await probeDraftLibrary({
      draftsDir: DIRS,
      run: fakeCli({ a: answer("lv", "5.9.0"), b: answer("lv", "5.9.1") }),
    });
    expect(result).toMatchObject({ scanned: 2, total: 2, ok: true, compatibleSeeds: 2 });
    expect(summarizeDraftLibrary(result)).toContain("草稿库可用");
  });

  it("有工程加密/不可读 → 不算 ok，并点名", async () => {
    const result = await probeDraftLibrary({
      draftsDir: DIRS,
      run: fakeCli({ a: answer("lv", "5.9.0"), enc: { status: 1, stdout: "", stderr: "encrypted" } }),
    });
    expect(result.ok).toBe(false);
    expect(result.unreadable).toEqual([`${DIRS}/enc`]);
    const summary = summarizeDraftLibrary(result);
    expect(summary).toContain("加密或不可读");
    expect(summary).toContain("先整理或换一个草稿库");
  });

  it("认不出来源 / 不是剪映 / 不是 5.9.x 分别归类", async () => {
    const result = await probeDraftLibrary({
      draftsDir: DIRS,
      run: fakeCli({
        unknown: answer("unknown", "0"),
        other: answer("pr", "5.9.0"),
        newer: answer("lv", "11.2.0"),
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.unknownSource).toEqual([`${DIRS}/unknown`]);
    expect(result.nonJianying).toEqual([`${DIRS}/other`]);
    expect(result.unsupportedVersion).toEqual([`${DIRS}/newer`]);
    expect(summarizeDraftLibrary(result)).toContain("不是 5.9.x");
  });

  it("write_guard=refuse 单独记一条（CLI 自己拒绝写这个库）", async () => {
    const result = await probeDraftLibrary({
      draftsDir: DIRS,
      run: fakeCli({ guarded: answer("lv", "5.9.0", "refuse") }),
    });
    expect(result.writeGuardRefused).toEqual([`${DIRS}/guarded`]);
    expect(summarizeDraftLibrary(result)).toContain("refuse 写入保护");
  });

  it("库里只有 11.x（且 refuse）→ 没有 5.9 种子，等于一定写不了", async () => {
    const result = await probeDraftLibrary({
      draftsDir: DIRS,
      run: fakeCli({ a: answer("lv", "11.8.0", "refuse"), b: answer("lv", "11.8.0", "refuse") }),
    });
    expect(result.compatibleSeeds).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.writeGuardRefused).toHaveLength(2);
    const summary = summarizeDraftLibrary(result);
    expect(summary).toContain("没有 5.9.x 种子工程");
  });
  it("列不出库 → 不当成 ok（上层按环境问题处理）", async () => {
    const result = await probeDraftLibrary({ draftsDir: DIRS, run: fakeCli(null) });
    expect(result.ok).toBe(false);
    expect(result.scanned).toBe(0);
  });

  it("库很大时按 maxProjects 截断，不把预检拖成几十秒", async () => {
    const many: Record<string, DraftCliOutcome> = {};
    for (let index = 0; index < 30; index += 1) many[`p${index}`] = answer("lv", "5.9.0");
    const result = await probeDraftLibrary({ draftsDir: DIRS, run: fakeCli(many), maxProjects: 5 });
    expect(result.scanned).toBe(5);
    expect(result.compatibleSeeds).toBe(5);
    expect(result.total).toBe(30);
    expect(result.ok).toBe(true);
  });

  it("总结果形状稳定（上层按这四条分别给建议）", async () => {
    const result: DraftLibraryProbeResult = await probeDraftLibrary({ draftsDir: DIRS, run: fakeCli({}) });
    expect(Object.keys(result).sort()).toEqual([
      "compatibleSeeds",
      "nonJianying",
      "ok",
      "scanned",
      "total",
      "unreadable",
      "unknownSource",
      "unsupportedVersion",
      "writeGuardRefused",
    ].sort());
    expect(result.total).toBe(0);
  });
});
