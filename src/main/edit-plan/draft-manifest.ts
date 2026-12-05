import type { CepSpec } from "./schemas";

/**
 * 草稿是用哪些文件拼出来的（§26.57）。
 *
 * 旧版 `draft-build` 会把每个变体的素材清单写进 workflow manifest（`executors.ts:660,676`），
 * 新版此前只有 `sequence`（段序的 assetId），没有「这些 id 对应磁盘上哪个文件、哪一段源码」。
 * 剪映里发现某条轨不对时，凭 sequence 查不回文件名。
 *
 * 记录放在交付任务的 facts（JSON）里，不新增表：它描述的是**那一次交付**，不是计划的属性。
 */
export interface ManifestSegment {
  index: number;
  assetId: string;
  /** 解析不到 sources 时为 null——不编造路径。 */
  relPath: string | null;
  srcInMs: number;
  srcOutMs: number;
  role: string;
}

export interface ManifestOverlay {
  kind: "outro" | "template";
  displayName: string;
  relPath: string | null;
  durationMs: number;
}

export interface DraftManifest {
  segments: ManifestSegment[];
  overlays: ManifestOverlay[];
  captions: { mode: string; count: number };
}

export function draftManifest(spec: CepSpec): DraftManifest {
  const byId = new Map(spec.sources.map((source) => [source.assetId, source.relPath] as const));
  const segments = spec.segments.map((segment, index) => ({
    index,
    assetId: segment.assetId,
    relPath: byId.get(segment.assetId) ?? null,
    srcInMs: segment.srcInMs,
    srcOutMs: segment.srcOutMs,
    role: segment.role,
  }));
  const overlays: ManifestOverlay[] = [];
  const push = (kind: ManifestOverlay["kind"], overlay: CepSpec["outro"] | CepSpec["template"]) => {
    if (!overlay) return;
    overlays.push({
      kind,
      displayName: overlay.displayName,
      relPath: overlay.relPath,
      durationMs: overlay.durationMs,
    });
  };
  push("outro", spec.outro);
  push("template", spec.template);
  return { segments, overlays, captions: { mode: spec.captions.mode, count: spec.captions.segments.length } };
}
/**
 * 草稿里该有几条轨（§26.59）。
 *
 * 轨由适配器按 namespace 规则拼（主轨 + 片尾轨 + 模板轨，`jianying-adapter.ts:102-150`），
 * 交付侧只看得到时间线数量，看不到「这几条轨各放了什么」。这里按 CEP 算出**应有**结构，
 * 与实际草稿对照时才有依据——注意它是期望值，不是从草稿里读出来的。
 */
export interface DraftTrack {
  role: "main" | "outro" | "template";
  startMs: number;
  durationMs: number;
  itemCount: number;
}

export function draftTracks(spec: CepSpec): DraftTrack[] {
  const mainMs = spec.segments.reduce((sum, segment) => sum + (segment.srcOutMs - segment.srcInMs), 0);
  const tracks: DraftTrack[] = [{ role: "main", startMs: 0, durationMs: mainMs, itemCount: spec.segments.length }];
  const outro = spec.outro;
  const outroMs = outro?.durationMs ?? 0;
  if (outro) tracks.push({ role: "outro", startMs: mainMs, durationMs: outroMs, itemCount: 1 });
  const template = spec.template;
  if (template) {
    const totalMs = mainMs + outroMs;
    // 适配器对视频模板按自身时长重复铺满、末尾一条裁到时间线结束（`jianying-adapter.ts:127-140`）。
    const isImage = /\.(png|jpe?g|webp|bmp)$/i.test(template.relPath ?? "");
    const itemCount = isImage || template.durationMs <= 0
      ? 1
      : Math.ceil(totalMs / template.durationMs);
    tracks.push({ role: "template", startMs: 0, durationMs: totalMs, itemCount });
  }
  return tracks;
}
