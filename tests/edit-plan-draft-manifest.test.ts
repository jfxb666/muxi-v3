import { describe, expect, it } from "vitest";
import { draftManifest, draftTracks } from "../src/main/edit-plan/draft-manifest";
import { buildCepSpec } from "./helpers/cep-fixture";
import type { CepSpec } from "../src/main/edit-plan/schemas";

describe("草稿是用哪些文件拼出来的（§26.57）", () => {
  const spec = buildCepSpec();

  it("逐段带出素材路径与源码区间，顺序与成片一致", () => {
    const manifest = draftManifest(spec);
    expect(manifest.segments.length).toBe(spec.segments.length);
    expect(manifest.segments[0].index).toBe(0);
    expect(manifest.segments[0].assetId).toBe(spec.segments[0].assetId);
    expect(manifest.segments[0].relPath).toBeTruthy();
    expect(manifest.segments[0].srcInMs).toBe(spec.segments[0].srcInMs);
  });

  it("sources 里查不到的素材写 null，不编路径", () => {
    const broken = { ...spec, sources: spec.sources.slice(1) } as CepSpec;
    const manifest = draftManifest(broken);
    expect(manifest.segments[0].relPath).toBeNull();
  });

  it("片尾与模板都进清单，没绑就没有", () => {
    expect(draftManifest(spec).overlays.map((overlay) => overlay.kind)).toEqual([]);
    const withOverlay = {
      ...spec,
      outro: { kind: "asset" as const, assetId: "a1", libraryId: null, relPath: "outro.mp4", assetSha256: null, durationMs: 3000, displayName: "片尾" },
    } as CepSpec;
    const manifest = draftManifest(withOverlay);
    expect(manifest.overlays[0]).toMatchObject({ kind: "outro", displayName: "片尾", relPath: "outro.mp4", durationMs: 3000 });
  });

  it("字幕只记模式与条数：具体文本在计划里，清单不重复存", () => {
    const manifest = draftManifest(spec);
    expect(manifest.captions.mode).toBe(spec.captions.mode);
    expect(manifest.captions.count).toBe(spec.captions.segments.length);
  });
});

describe("清单进交付任务的 facts（§26.57）", () => {
  it("端口算出清单、服务层写进 facts", async () => {
    const { readFileSync } = await import("node:fs");
    const ports = readFileSync("src/main/services/delivery-ports.ts", "utf8");
    expect(ports).toContain("manifest: draftManifest(spec)");
    const service = readFileSync("src/main/services/delivery-service.ts", "utf8");
    expect(service).toContain("manifest: result.manifest ?? null");
    expect(service).toContain("manifest?: DraftManifest");
  });
});

describe("草稿里该有几条轨（§26.59）", () => {
  const spec = buildCepSpec();

  it("只有主轨时：起始 0、时长等于各段之和、条目数等于段数", () => {
    const tracks = draftTracks(spec);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].role).toBe("main");
    expect(tracks[0].startMs).toBe(0);
    expect(tracks[0].itemCount).toBe(spec.segments.length);
    const sum = spec.segments.reduce((total, segment) => total + segment.srcOutMs - segment.srcInMs, 0);
    expect(tracks[0].durationMs).toBe(sum);
  });

  it("片尾轨从主轨末尾开始", () => {
    const withOutro = { ...spec, outro: { kind: "asset" as const, assetId: "a1", libraryId: null, relPath: "outro.mp4", assetSha256: null, durationMs: 3000, displayName: "片尾" } } as CepSpec;
    const tracks = draftTracks(withOutro);
    expect(tracks[1]).toMatchObject({ role: "outro", startMs: tracks[0].durationMs, durationMs: 3000, itemCount: 1 });
  });

  it("图片模板一条铺满；视频模板按时长重复铺满并裁尾", () => {
    const image = { ...spec, template: { kind: "asset" as const, assetId: "a1", libraryId: null, relPath: "tpl.png", assetSha256: null, durationMs: 500, displayName: "模板" } } as CepSpec;
    expect(draftTracks(image)[1].itemCount).toBe(1);
    const video = { ...spec, template: { kind: "asset" as const, assetId: "a1", libraryId: null, relPath: "tpl.mp4", assetSha256: null, durationMs: 4000, displayName: "模板" } } as CepSpec;
    const mainMs = draftTracks(video)[0].durationMs;
    expect(draftTracks(video)[1].itemCount).toBe(Math.ceil(mainMs / 4000));
  });
});
