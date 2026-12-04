import { describe, expect, it } from "vitest";
import { codesForEnvironmentCheck, environmentCheckForCode } from "../src/shared/delivery-environment";
import { DELIVERY_ERROR_CODES } from "../src/shared/schemas/delivery-ipc";

describe("错误码 → 环境检查项", () => {
  it("环境类错误码映射到具体的预检检查项", () => {
    expect(environmentCheckForCode("capcut_unsupported_library")).toEqual({ id: "draft_library", label: "草稿库" });
    expect(environmentCheckForCode("disk_full")?.id).toBe("disk_space");
    expect(environmentCheckForCode("source_missing")?.id).toBe("sources_present");
    expect(environmentCheckForCode("source_hash_mismatch")?.id).toBe("sources_present");
    expect(environmentCheckForCode("io_transient")?.id).toBe("mp4_output_writable");
    expect(environmentCheckForCode("capcut_spawn_failed")?.id).toBe("capcut_cli");
  });

  it("非环境类错误码、未知码、空值都不归因", () => {
    expect(environmentCheckForCode("ffmpeg_exit")).toBeNull();
    expect(environmentCheckForCode("spec_invalid")).toBeNull();
    expect(environmentCheckForCode("qa_failed")).toBeNull();
    expect(environmentCheckForCode("something_new")).toBeNull();
    expect(environmentCheckForCode("")).toBeNull();
    expect(environmentCheckForCode(null)).toBeNull();
    expect(environmentCheckForCode(undefined)).toBeNull();
  });

  it("反查一个检查项对应的错误码，并保持稳定顺序", () => {
    expect(codesForEnvironmentCheck("sources_present")).toEqual(["source_hash_mismatch", "source_missing"]);
    expect(codesForEnvironmentCheck("draft_library")).toEqual(["capcut_unsupported_library"]);
    expect(codesForEnvironmentCheck("unknown_check")).toEqual([]);
  });

  it("表里的码都必须是真实存在的错误码——否则这张表会在重命名后悄悄失效", () => {
    const known = new Set<string>(DELIVERY_ERROR_CODES);
    const mapped = DELIVERY_ERROR_CODES.filter((code) => environmentCheckForCode(code) !== null);
    for (const code of mapped) expect(known.has(code)).toBe(true);
    // 归因表不该吞掉一半错误码：环境类目前是 6 个，少于此说明有人误删。
    expect(mapped.length).toBeGreaterThanOrEqual(6);
  });
});
