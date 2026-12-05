import { describe, expect, it } from "vitest";
import { validateCepDocument } from "../src/main/edit-plan/validate";
import type { MaterialResolver } from "../src/main/edit-plan/validate";
import { CEP_SCHEMA_VERSION } from "../src/main/edit-plan/schemas";
import { buildCepSpec } from "./helpers/cep-fixture";

/**
 * 片尾/模板也要进草稿目录，体量一样算进拷贝估算（§26.93）。
 *
 * `budget_media_copy` 只数 `spec.sources`，而片尾与模板的素材不在 sources 里——
 * 估算偏小，而预检「磁盘还够不够」正是按这个数算的。
 */
const MB = 1024 * 1024;

const RESOLVER: MaterialResolver = {
  resolve: (relPath) =>
    relPath === "gone.mp4"
      ? null
      : { relPath, absolutePath: `/root/${relPath}`, sizeBytes: relPath === "outro.mp4" ? 50 * MB : 10 * MB },
  sha256: async () => "a".repeat(64),
  probe: () => ({ durationMs: 5000, width: 1920, height: 1080 }),
};

async function budget(specOverrides: Partial<ReturnType<typeof buildCepSpec>>) {
  const spec = { ...buildCepSpec(), ...specOverrides };
  const result = await validateCepDocument(
    { schemaVersion: CEP_SCHEMA_VERSION, envelope: { expectedDurationMs: 90_000 }, spec } as never,
    RESOLVER
  );
  return result.checks.find((item) => item.id === "budget_media_copy");
}

const OUTRO = {
  kind: "asset" as const,
  assetId: "o1",
  libraryId: null,
  relPath: "outro.mp4",
  assetSha256: "a".repeat(64),
  durationMs: 3000,
  displayName: "片尾：订阅",
};

describe("拷贝估算要把片尾/模板算进去", () => {
  it("没有片尾时只数主轨", async () => {
    const check = await budget({ outro: null });
    const spec = buildCepSpec();
    expect(check?.evidence).toMatchObject({ estimatedCopyBytes: spec.sources.length * 10 * MB });
  });

  it("带片尾时多算片尾体量", async () => {
    const check = await budget({ outro: OUTRO });
    expect(check?.evidence).toMatchObject({ estimatedCopyBytes: (buildCepSpec().sources.length + 1) * 10 * MB + 40 * MB });
  });

  it("片尾路径与主轨相同时不重复计", async () => {
    const spec = buildCepSpec();
    const shared = { ...OUTRO, relPath: spec.sources[0].relPath };
    const check = await budget({ outro: shared });
    expect(check?.evidence).toMatchObject({ estimatedCopyBytes: spec.sources.length * 10 * MB });
  });

  it("片尾素材解析不到时不编造体量（L3 已经会报）", async () => {
    const check = await budget({ outro: { ...OUTRO, relPath: "gone.mp4" } });
    expect(check?.evidence).toMatchObject({ estimatedCopyBytes: buildCepSpec().sources.length * 10 * MB });
  });
});
