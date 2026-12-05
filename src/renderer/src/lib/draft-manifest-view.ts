import { manifestOf } from "../../../shared/job-facts";

/**
 * 交付任务里那条草稿用了哪些文件（§26.58）。
 *
 * `delivery_jobs.facts.manifest` 已经记下来了（§26.57），但只有在数据库和诊断包里能翻到。
 * 剪映里发现某条轨不对时，用户需要当场对上「这条草稿是用哪 5 个文件拼的」。
 *
 * 这里只读、不改，字段缺就退回空——清单是附加信息，不该让整张卡片显示不出来。
 */
interface ManifestSegment {
  index?: unknown;
  assetId?: unknown;
  relPath?: unknown;
  srcInMs?: unknown;
  srcOutMs?: unknown;
  role?: unknown;
}

interface ManifestOverlay {
  kind?: unknown;
  displayName?: unknown;
  relPath?: unknown;
  durationMs?: unknown;
}

export interface DraftManifestView {
  segments: Array<{ index: number; relPath: string; srcInMs: number; srcOutMs: number; role: string }>;
  overlays: Array<{ kind: string; displayName: string; relPath: string; durationMs: number }>;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

export function readManifest(facts: Record<string, unknown> | null | undefined): DraftManifestView | null {
  const raw = manifestOf({ facts });
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { segments?: unknown; overlays?: unknown };
  if (!Array.isArray(value.segments)) return null;
  const segments = value.segments.map((item, index) => {
    const segment = item as ManifestSegment;
    return {
      index: num(segment.index, index),
      relPath: text(segment.relPath, "（素材未登记路径）"),
      srcInMs: num(segment.srcInMs),
      srcOutMs: num(segment.srcOutMs),
      role: text(segment.role, "body"),
    };
  });
  const overlays = Array.isArray(value.overlays)
    ? value.overlays.map((item) => {
        const overlay = item as ManifestOverlay;
        return {
          kind: text(overlay.kind, "overlay"),
          displayName: text(overlay.displayName, "（未命名）"),
          relPath: text(overlay.relPath, "（未登记路径）"),
          durationMs: num(overlay.durationMs),
        };
      })
    : [];
  return { segments, overlays };
}

export function manifestSummary(view: DraftManifestView | null): string | null {
  if (!view) return null;
  if (view.segments.length === 0) return "这条草稿没有素材清单";
  // 同一素材被切成多段时，用户关心的是「用了几个文件」，不是「切了几刀」。
  const files = new Set(view.segments.map((segment) => segment.relPath)).size;
  const overlayText = view.overlays.length > 0 ? `、${view.overlays.length} 条覆盖层` : "";
  return `用了 ${files} 个文件、${view.segments.length} 段${overlayText}`;
}

export function manifestLines(view: DraftManifestView): string[] {
  const lines = view.segments.map(
    (segment) => `#${segment.index + 1} ${segment.relPath} ${(segment.srcInMs / 1000).toFixed(2)}→${(segment.srcOutMs / 1000).toFixed(2)}s（${segment.role}）`,
  );
  for (const overlay of view.overlays) {
    lines.push(`${overlay.kind}：${overlay.displayName} ${overlay.relPath} ${(overlay.durationMs / 1000).toFixed(2)}s`);
  }
  return lines;
}
