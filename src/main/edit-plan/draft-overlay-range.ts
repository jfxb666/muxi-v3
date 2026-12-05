import fs from "node:fs";
import path from "node:path";
import { roleOfTrackName } from "./draft-tracks";
import type { DraftTrack } from "./draft-manifest";

/**
 * 从草稿里回读片尾轨和模板轨的**时间范围**（§26.134）。
 *
 * 为什么需要：`draft_tracks` 只核对「有几条轨、每条几段、角色对不对」，`draft_audio_mute`
 * 核对的是音量。三条检查都不管「片尾到底落在哪一段」——片尾被放到了主轨开头、
 * 或模板只铺了前 3 秒，轨数、段数、角色全都对得上，但用户看到的成片是错的。
 *
 * 边界：只读 `target_timerange`（微秒），读不到就返回 null 交给上层说「没核到」；
 * 轨名认不出角色的轨直接跳过（不是我们放的轨，不该拿来判交付）。
 */
export interface OverlayRange {
  role: DraftTrack["role"];
  name: string;
  startMs: number;
  durationMs: number;
  /** 这条轨上的段数：模板可能是多段平铺，片尾一般是一段。 */
  segments: number;
}

interface RawTrack {
  name?: unknown;
  segments?: unknown;
}

function rangeOf(segment: unknown): { start: number; duration: number } | null {
  const range = (segment as { target_timerange?: unknown })?.target_timerange as
    | { start?: unknown; duration?: unknown }
    | undefined;
  if (!range) return null;
  const start = Number(range.start);
  const duration = Number(range.duration);
  if (!Number.isFinite(start) || !Number.isFinite(duration)) return null;
  return { start, duration };
}

export function overlayRanges(contentText: string): OverlayRange[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentText);
  } catch {
    return null;
  }
  const tracks = (parsed as { tracks?: unknown })?.tracks;
  if (!Array.isArray(tracks)) return null;
  const out: OverlayRange[] = [];
  for (const raw of tracks as RawTrack[]) {
    const name = typeof raw.name === "string" ? raw.name : "";
    const role = roleOfTrackName(name);
    // 主轨由时长检查负责；这里只关心覆盖层。
    if (role !== "outro" && role !== "template") continue;
    if (!Array.isArray(raw.segments)) continue;
    const ranges = raw.segments.map(rangeOf).filter((range): range is { start: number; duration: number } => range !== null);
    if (ranges.length === 0) continue;
    // 一条轨的起点取最早那段，时长取「最后一段末尾 − 起点」：模板平铺时是整体覆盖范围。
    const startUs = Math.min(...ranges.map((range) => range.start));
    const endUs = Math.max(...ranges.map((range) => range.start + range.duration));
    out.push({
      role,
      name,
      startMs: Math.round(startUs / 1000),
      durationMs: Math.round((endUs - startUs) / 1000),
      segments: ranges.length,
    });
  }
  return out;
}

/** 读磁盘上的草稿；读不到（加密、权限、格式变化）返回 null。 */
export function readOverlayRanges(draftPath: string): OverlayRange[] | null {
  try {
    const file = path.join(draftPath, "draft_content.json");
    return overlayRanges(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
