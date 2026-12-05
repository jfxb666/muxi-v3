import fs from "node:fs";
import path from "node:path";
import { mainTrackVolumes, type DraftVolumes } from "./draft-volume";
import { overlayRanges, type OverlayRange } from "./draft-overlay-range";

/**
 * 一次读盘，拿到草稿能提供的全部事实（§26.135）。
 *
 * 为什么要合并：`draft_audio_mute`（音量）、`draft_overlay_range`（覆盖层位置）
 * 与 `draft_tracks`（轨结构，走 capcut-cli）三处结论都指向「同一份草稿」。
 * 各自去读一次文件，最坏情况下读到的是不同时刻的两个版本（交付过程中草稿目录
 * 还可能被改名隔离），结论之间就不再可比。
 *
 * 边界：读不到（加密草稿、权限、格式变化）返回 `{ content: null }`——上层据此
 * 把三处检查都写成「没核到」，而不是各自猜。
 */
export interface DraftFacts {
  /** 明文内容；null = 读不到。 */
  content: string | null;
  volumes: DraftVolumes | null;
  overlays: OverlayRange[] | null;
}

export function draftFactsFromContent(content: string): DraftFacts {
  return { content, volumes: mainTrackVolumes(content), overlays: overlayRanges(content) };
}

export function readDraftFacts(draftPath: string): DraftFacts {
  let content: string | null = null;
  try {
    content = fs.readFileSync(path.join(draftPath, "draft_content.json"), "utf8");
  } catch {
    return { content: null, volumes: null, overlays: null };
  }
  return draftFactsFromContent(content);
}
