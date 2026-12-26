import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HookTitleStyle } from "../../shared/duanju-ipc";
import { resolveFfmpegPath } from "../media/bundled-paths";

/**
 * 剪映 5.9 / 11.x 明文草稿底层 JSON 协议构建器（素材、片段、字幕轨、时间标记与元信息）。
 */

export function secToUs(sec: number): number {
  return Math.max(0, Math.round(sec * 1_000_000));
}

export function buildTimeMarkItems(
  marks: Array<{ startUs: number; title: string; colorIndex?: number }>,
): Array<Record<string, unknown>> {
  return marks.map((m, idx) => ({
    id: hexId(),
    mark_items: [
      {
        color_index: m.colorIndex ?? idx % 6,
        id: hexId(),
        time_range: { duration: 0, start: Math.max(0, Math.round(m.startUs)) },
        title: m.title,
      },
    ],
    type: "time_mark",
  }));
}

export function extractDraftCoverBestEffort(videoPath: string, atSec: number, outJpgPath: string): boolean {
  if (!videoPath || !fs.existsSync(videoPath)) return false;
  try {
    const res = spawnSync(
      resolveFfmpegPath(),
      [
        "-y",
        "-v", "error",
        "-ss", Math.max(0, atSec).toFixed(3),
        "-i", videoPath,
        "-frames:v", "1",
        "-vf", "scale=480:-2",
        "-q:v", "4",
        outJpgPath,
      ],
      { timeout: 4500, windowsHide: true },
    );
    return res.status === 0 && fs.existsSync(outJpgPath) && fs.statSync(outJpgPath).size > 400;
  } catch {
    return false;
  }
}

export function hexId(): string {
  return crypto.randomUUID().replace(/-/g, "").toLowerCase();
}

export function upperGuid(): string {
  return crypto.randomUUID().toUpperCase();
}

export function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function isPlaintextJsonFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(128);
    const bytesRead = fs.readSync(fd, buf, 0, 128, 0);
    const head = buf.subarray(0, bytesRead).toString("utf8").trimStart();
    return head.startsWith("{");
  } finally {
    fs.closeSync(fd);
  }
}

export const DEFAULT_CROP = {
  upper_left_x: 0.0,
  upper_left_y: 0.0,
  upper_right_x: 1.0,
  upper_right_y: 0.0,
  lower_left_x: 0.0,
  lower_left_y: 1.0,
  lower_right_x: 1.0,
  lower_right_y: 1.0,
};

export function buildVideoMaterialJson(params: {
  id: string;
  filePath: string;
  durationUs: number;
  width: number;
  height: number;
  type: "video" | "photo";
}): Record<string, unknown> {
  const mat: Record<string, unknown> = {
    audio_fade: null,
    category_id: "",
    category_name: "local",
    check_flag: 63487,
    crop: DEFAULT_CROP,
    crop_ratio: "free",
    crop_scale: 1.0,
    duration: params.durationUs,
    height: params.height,
    id: params.id,
    material_id: params.id,
    material_name: path.basename(params.filePath),
    media_path: "",
    path: path.resolve(params.filePath),
    type: params.type,
    width: params.width,
  };
  if (params.type === "video") {
    mat.local_material_id = "";
  }
  return mat;
}

export function buildSpeedJson(id: string, speed = 1.0): Record<string, unknown> {
  return {
    curve_speed: null,
    id,
    mode: 0,
    speed,
    type: "speed",
  };
}

export function buildVisualSegmentJson(params: {
  id: string;
  materialId: string;
  speedId: string;
  sourceStartUs: number;
  sourceDurationUs: number;
  targetStartUs: number;
  targetDurationUs: number;
  renderIndex: number;
  speed?: number;
  scale?: number;
  volume?: number;
}): Record<string, unknown> {
  const sc = params.scale ?? 1.0;
  const spd = params.speed ?? 1.0;
  const vol = params.volume ?? 1.0;
  return {
    clip: {
      alpha: 1.0,
      flip: { horizontal: false, vertical: false },
      rotation: 0.0,
      scale: { x: sc, y: sc },
      transform: { x: 0.0, y: 0.0 },
    },
    common_keyframes: [],
    enable_adjust: true,
    enable_color_correct_adjust: false,
    enable_color_curves: true,
    enable_color_match_adjust: false,
    enable_color_wheels: true,
    enable_lut: true,
    enable_smart_color_adjust: false,
    extra_material_refs: [params.speedId],
    hdr_settings: { intensity: 1.0, mode: 1, nits: 1000 },
    id: params.id,
    is_tone_modify: false,
    keyframe_refs: [],
    last_nonzero_volume: vol,
    material_id: params.materialId,
    render_index: params.renderIndex,
    reverse: false,
    source_timerange: {
      duration: params.sourceDurationUs,
      start: params.sourceStartUs,
    },
    speed: spd,
    target_timerange: {
      duration: params.targetDurationUs,
      start: params.targetStartUs,
    },
    track_attribute: 0,
    track_render_index: params.renderIndex,
    uniform_scale: { on: true, value: sc },
    visible: true,
    volume: vol,
  };
}

export function resolveHookTitleStyleSpec(style?: HookTitleStyle): {
  hex: string;
  rgb: [number, number, number];
  bgHex: string;
  bgAlpha: number;
  borderHex: string;
  borderRgb: [number, number, number];
} {
  if (style === "alert_red") {
    return {
      hex: "#FFFFFF",
      rgb: [1, 1, 1],
      bgHex: "#DC2626",
      bgAlpha: 0.85,
      borderHex: "#991B1B",
      borderRgb: [0.6, 0.11, 0.11],
    };
  }
  if (style === "news_white") {
    return {
      hex: "#111827",
      rgb: [0.07, 0.09, 0.15],
      bgHex: "#FFFFFF",
      bgAlpha: 0.92,
      borderHex: "#FFFFFF",
      borderRgb: [1, 1, 1],
    };
  }
  if (style === "cinema_gold") {
    return {
      hex: "#FDE68A",
      rgb: [0.99, 0.9, 0.54],
      bgHex: "#111827",
      bgAlpha: 0.65,
      borderHex: "#1F2937",
      borderRgb: [0.12, 0.16, 0.22],
    };
  }
  return {
    hex: "#FFE042",
    rgb: [1.0, 0.88, 0.26],
    bgHex: "#000000",
    bgAlpha: 0.45,
    borderHex: "#000000",
    borderRgb: [0, 0, 0],
  };
}

export function buildEditableSubtitleTrack(
  cues: Array<{ startUs: number; endUs: number; text: string }>,
  maxDurUs: number,
  textsOut: Array<Record<string, unknown>>,
): Record<string, unknown> | null {
  if (cues.length === 0 || maxDurUs <= 200_000) return null;
  const sorted = [...cues]
    .filter((c) => c.text.trim().length > 0 && c.endUs > c.startUs + 120_000 && c.startUs < maxDurUs)
    .sort((a, b) => a.startUs - b.startUs);
  if (sorted.length === 0) return null;

  const segments: Array<Record<string, unknown>> = [];
  let lastEndUs = 0;
  for (const cue of sorted) {
    const startUs = Math.max(lastEndUs, Math.max(0, Math.round(cue.startUs)));
    const endUs = Math.min(maxDurUs, Math.round(cue.endUs));
    const durUs = endUs - startUs;
    if (durUs < 150_000) continue;
    const cleanText = cue.text.replace(/[\r\n]+/g, " ").trim().slice(0, 42);
    if (!cleanText || /^第\d+集\s*\d/.test(cleanText)) continue;

    const textId = hexId();
    textsOut.push({
      add_type: 2,
      alignment: 1,
      background_alpha: 0.0,
      background_color: "",
      bold_width: 0.01,
      border_alpha: 1.0,
      border_color: "#000000",
      border_width: 0.06,
      check_flag: 7,
      content: JSON.stringify({
        styles: [
          {
            fill: { alpha: 1.0, content: { render_type: "solid", solid: { alpha: 1.0, color: [1, 1, 1] } } },
            range: [0, cleanText.length],
            size: 7.5,
            strokes: [{ content: { solid: { alpha: 1.0, color: [0, 0, 0] } }, width: 0.06 }],
          },
        ],
        text: cleanText,
      }),
      font_size: 7.5,
      id: textId,
      text_color: "#FFFFFF",
      type: "subtitle",
    });
    segments.push({
      clip: {
        alpha: 1.0,
        flip: { horizontal: false, vertical: false },
        rotation: 0.0,
        scale: { x: 1.0, y: 1.0 },
        transform: { x: 0.0, y: -0.68 },
      },
      extra_material_refs: [],
      id: hexId(),
      material_id: textId,
      render_index: 15000,
      source_timerange: null,
      target_timerange: { duration: durUs, start: startUs },
      visible: true,
    });
    lastEndUs = endUs;
  }

  if (segments.length === 0) return null;
  return {
    attribute: 0,
    flag: 0,
    id: hexId(),
    is_default_name: false,
    name: "SubtitleTrack",
    segments,
    type: "text",
  };
}

export function buildDraftMetaInfo(params: {
  draftId: string;
  draftName: string;
  draftFoldPath: string;
  draftsRoot: string;
  mainDurationUs: number;
  draftCover?: string;
}): Record<string, unknown> {
  const nowUs = Date.now() * 1000;
  return {
    cloud_package_completed_time: "",
    draft_cloud_capcut_purchase_info: "",
    draft_cloud_last_action_download: false,
    draft_cloud_materials: [],
    draft_cloud_purchase_info: "",
    draft_cloud_template_id: "",
    draft_cloud_tutorial_info: "",
    draft_cloud_videocut_purchase_info: "",
    draft_cover: params.draftCover ?? "",
    draft_deeplink_url: "",
    draft_enterprise_info: {
      draft_enterprise_extra: "",
      draft_enterprise_id: "",
      draft_enterprise_name: "",
      enterprise_material: [],
    },
    draft_fold_path: params.draftFoldPath.replace(/\\/g, "/"),
    draft_id: params.draftId,
    draft_is_ai_packaging_used: false,
    draft_is_ai_shorts: false,
    draft_is_ai_translate: false,
    draft_is_article_video_draft: false,
    draft_is_from_deeplink: "false",
    draft_is_invisible: false,
    draft_materials: [
      { type: 0, value: [] },
      { type: 1, value: [] },
      { type: 2, value: [] },
      { type: 3, value: [] },
      { type: 6, value: [] },
      { type: 7, value: [] },
      { type: 8, value: [] },
    ],
    draft_materials_copied_info: [],
    draft_name: params.draftName,
    draft_new_version: "",
    draft_removable_storage_device: "",
    draft_root_path: params.draftsRoot.replace(/\\/g, "/"),
    draft_segment_extra_info: [],
    draft_type: "",
    tm_draft_cloud_completed: "",
    tm_draft_cloud_modified: 0,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_draft_removed: 0,
    tm_duration: params.mainDurationUs,
  };
}

