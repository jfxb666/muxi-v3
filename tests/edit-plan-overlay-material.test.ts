import { describe, expect, it } from "vitest";
import { validateCepDocument } from "../src/main/edit-plan/validate";
import type { MaterialResolver } from "../src/main/edit-plan/validate";
import { CEP_SCHEMA_VERSION } from "../src/main/edit-plan/schemas";
import { buildCepSpec } from "./helpers/cep-fixture";

/**
 * 片尾/模板是独立轨，素材不在 `spec.sources` 里（§26.92）。
 *
 * L3 的循环只走 sources，于是「片尾文件被挪走」在 L3 全绿，直到交付那一刻才失败——
 * 而且失败发生在草稿已经写出去之后。
 */
const RESOLVER: MaterialResolver = {
  resolve: (relPath) =>
    relPath === "outro.mp4" || relPath === "source.mp4"
      ? { relPath, absolutePath: `/root/${relPath}`, sizeBytes: 1 }
      : null,
  sha256: async (absolutePath) => (absolutePath.endsWith("outro.mp4") ? "b".repeat(64) : "a".repeat(64)),
  probe: () => ({ durationMs: 5000, width: 1920, height: 1080 }),
};

function withOutro(overrides: Partial<{ relPath: string | null; assetSha256: string | null }> = {}) {
  const spec = buildCepSpec();
  return {
    ...spec,
    outro: {
      kind: "asset" as const,
      assetId: "o1",
      libraryId: null,
      relPath: overrides.relPath === undefined ? "outro.mp4" : overrides.relPath,
      assetSha256: overrides.assetSha256 === undefined ? "b".repeat(64) : overrides.assetSha256,
      durationMs: 3000,
      displayName: "片尾：订阅",
    },
  };
}

async function run(spec: ReturnType<typeof withOutro>) {
  return validateCepDocument(
    { schemaVersion: CEP_SCHEMA_VERSION, envelope: { expectedDurationMs: 90_000 }, spec } as never,
    RESOLVER
  );
}

describe("片尾素材也要在 L3 被检查", () => {
  it("片尾文件还在、哈希一致 → overlay_hash 通过", async () => {
    const result = await run(withOutro());
    const check = result.checks.find((item) => item.id === "overlay_hash");
    expect(check?.status).toBe("pass");
    expect(result.checks.some((item) => item.id === "overlay_material")).toBe(false);
  });

  it("片尾文件不在 → overlay_material fail，计划退回 draft", async () => {
    const result = await run(withOutro({ relPath: "gone.mp4" }));
    const check = result.checks.find((item) => item.id === "overlay_material");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("片尾素材不存在：gone.mp4");
    // 夹具的 spec 本身还有 L2 问题（rejected 优先于 draft）；这里只关心 L3 拦住了它。
    expect(result.status).not.toBe("validated");
  });

  it("片尾内容变了 → overlay_hash fail", async () => {
    const result = await run(withOutro({ assetSha256: "c".repeat(64) }));
    const check = result.checks.find((item) => item.id === "overlay_hash");
    expect(check?.status).toBe("fail");
    expect(check?.evidence).toMatchObject({ expected: "c".repeat(64), actual: "b".repeat(64) });
  });

  it("没有 relPath（library 形态）时不出检查，不编造", async () => {
    const result = await run(withOutro({ relPath: null }));
    expect(result.checks.some((item) => item.id === "overlay_material")).toBe(false);
    expect(result.checks.some((item) => item.id === "overlay_hash")).toBe(false);
  });
});
