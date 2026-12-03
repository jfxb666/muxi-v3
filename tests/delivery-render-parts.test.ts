import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanStaleRenderParts } from "../src/main/services/delivery-ports";

/**
 * SPEC-10 §25.2：取消或崩溃后，plan 的渲染目录里会留下 part_000.mp4 这类分段文件。
 * ffmpeg 的 concat 顺序表按 glob 生成，旧片段混进来就会拼出上一轮的画面。
 * 清理只碰本模块自己起的名字，别动用户或剪映的东西。
 */

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxi-parts-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("cleanStaleRenderParts", () => {
  it("只删 part_N.mp4，其他文件与目录不动", () => {
    writeFileSync(join(dir, "part_000.mp4"), "x");
    writeFileSync(join(dir, "part_017.mp4"), "x");
    writeFileSync(join(dir, "cep-deadbeef.mp4"), "keep");
    writeFileSync(join(dir, "concat.txt"), "keep");
    mkdirSync(join(dir, "part_999.mp4"));
    mkdirSync(join(dir, "sub"));

    expect(cleanStaleRenderParts(dir)).toEqual(["part_000.mp4", "part_017.mp4"]);
    expect(readdirSync(dir).sort()).toEqual(["cep-deadbeef.mp4", "concat.txt", "part_999.mp4", "sub"]);
  });

  it("目录不存在时返回空，不抛", () => {
    expect(cleanStaleRenderParts(join(dir, "missing"))).toEqual([]);
  });

  it("重复清理是幂等的", () => {
    writeFileSync(join(dir, "part_000.mp4"), "x");
    expect(cleanStaleRenderParts(dir)).toEqual(["part_000.mp4"]);
    expect(cleanStaleRenderParts(dir)).toEqual([]);
  });
});
