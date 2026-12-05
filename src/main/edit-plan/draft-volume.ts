import fs from "node:fs";
import path from "node:path";

/**
 * 从草稿里回读主轨每一段的音量（§26.132）。
 *
 * 为什么要回读：`draft_audio_mute` 此前只能说「已按 0 写入，但草稿侧无法回读校验」——
 * 那是一句「我尽力了」，不是证据。我们的草稿是 capcut-cli 刚写出来的明文 JSON，
 * 判据就在文件里：静音段的 `volume` 是不是真的 0。
 *
 * 边界：11.x 的草稿会被加密（`draft_content.json` 读不出来），那不是缺陷，
 * 是环境差异——此时返回 null，QA 退回原来的 warn，绝不声称「已校验」。
 */
export interface DraftVolumes {
  /** 主轨每段的音量，顺序与草稿里的分段一致；缺字段时按剪映默认值 1。 */
  volumes: number[];
  trackName: string;
}

interface RawSegment {
  volume?: unknown;
}

interface RawTrack {
  type?: unknown;
  name?: unknown;
  segments?: unknown;
}

export function mainTrackVolumes(contentText: string): DraftVolumes | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentText);
  } catch {
    return null;
  }
  const tracks = (parsed as { tracks?: unknown })?.tracks;
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const rows = tracks as RawTrack[];
  // 优先按轨名找（适配器给主轨起名带「主视频轨」），名字不可靠时退回「第一个视频轨」。
  const named = rows.find((row) => typeof row.name === "string" && row.name.includes("主视频轨"));
  const videoTracks = rows.filter((row) => row.type === "video" && Array.isArray(row.segments));
  const track = named ?? videoTracks[0];
  if (!track || !Array.isArray(track.segments)) return null;
  const volumes = (track.segments as RawSegment[]).map((segment) =>
    typeof segment.volume === "number" && Number.isFinite(segment.volume) ? segment.volume : 1,
  );
  return { volumes, trackName: typeof track.name === "string" ? track.name : "" };
}

/** 读磁盘上的草稿；读不到（加密、权限、格式变化）返回 null。 */
export function readDraftVolumes(draftPath: string): DraftVolumes | null {
  try {
    const file = path.join(draftPath, "draft_content.json");
    return mainTrackVolumes(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
