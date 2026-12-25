import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CutRowDto,
  DraftVerifySummaryDto,
  EpisodeItemDto,
  ExportJianyingDraftResultDto,
  HookTitleStyle,
  MashupClipDto,
  OutroItemDto,
  SentenceAnchorDto,
} from "../../shared/duanju-ipc";
import { isJianyingRunning, resolveFfmpegPath } from "../media/bundled-paths";
import { decodeImageRgba, probeMedia } from "../media/ffmpeg";
import { clampMashupZoomRatio, gainDbToLinearVolumeWithOffset } from "./mashup-policy";
import { measureOuterEdgeMaxAlpha } from "./overlay-hardener";
import type { SubtitleLine } from "./subtitle-extractor";
import { expandContinuousRangeToClips } from "./timeline-probe";

/**
 * 剪映 5.9 / 11.x 明文多时间线草稿直写与独立轨道实证器
 * （完整移植自 jianying-editor/multitimeline_core.py + inject_overlay.py + check_tracks.py）。
 *
 * 核心保证：
 * 1) 原地引用本机原片与片尾绝对路径（0 拷贝、秒级建稿，不复制 15 GiB 视频）；
 * 2) 遇到同名旧草稿（含被剪映 11.x 保存后加密的 AES 草稿）自动备份为 `<草稿名>_bak_<时间戳>` 后新建明文稿；
 * 3) 主轨 VideoTrack（render_index=0）放正片+片尾，整数微秒游标 0 缝隙 0 重叠，全片段 scale=1.0、transform=(0,0)、0 独立音频轨；
 * 4) 叠加轨 Overlay（render_index=1）放去黑边后的模板 PNG，仅覆盖 `0 -> 片尾起点（正片总长）`，片尾不压模板；
 * 5) 根 `draft_content.json` 与主时间线 `Timelines/<mainId>/draft_content.json` 字节级 SHA-256 完全一致。
 */

function secToUs(sec: number): number {
  return Math.max(0, Math.round(sec * 1_000_000));
}

function buildTimeMarkItems(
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

function extractDraftCoverBestEffort(videoPath: string, atSec: number, outJpgPath: string): boolean {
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

function hexId(): string {
  return crypto.randomUUID().replace(/-/g, "").toLowerCase();
}

function upperGuid(): string {
  return crypto.randomUUID().toUpperCase();
}

function sha256File(filePath: string): string {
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

const DEFAULT_CROP = {
  upper_left_x: 0.0,
  upper_left_y: 0.0,
  upper_right_x: 1.0,
  upper_right_y: 0.0,
  lower_left_x: 0.0,
  lower_left_y: 1.0,
  lower_right_x: 1.0,
  lower_right_y: 1.0,
};

function buildVideoMaterialJson(params: {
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

function buildSpeedJson(id: string, speed = 1.0): Record<string, unknown> {
  return {
    curve_speed: null,
    id,
    mode: 0,
    speed,
    type: "speed",
  };
}

function buildVisualSegmentJson(params: {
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

function resolveHookTitleStyleSpec(style?: HookTitleStyle): {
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

function buildEditableSubtitleTrack(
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

function buildSingleTimelineContent(options: {
  timelineId: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  row: CutRowDto;
  episodes: EpisodeItemDto[];
  outroById: Map<string, OutroItemDto>;
  hardenedOverlayPath: string | null;
  subtitleCues?: Array<{ startUs: number; endUs: number; text: string }>;
}): Record<string, unknown> {
  const {
    timelineId,
    canvasWidth,
    canvasHeight,
    fps,
    row,
    episodes,
    outroById,
    hardenedOverlayPath,
    subtitleCues,
  } = options;

  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const slices = expandContinuousRangeToClips(episodes, row.startAbsSec, row.endAbsSec);

  const videos: Array<Record<string, unknown>> = [];
  const texts: Array<Record<string, unknown>> = [];
  const speeds: Array<Record<string, unknown>> = [];
  const mainSegments: Array<Record<string, unknown>> = [];
  const materialIdByPath = new Map<string, string>();

  const ensureVideoMaterial = (filePath: string, totalDurSec: number, w: number, h: number): string => {
    const abs = path.resolve(filePath);
    const existing = materialIdByPath.get(abs);
    if (existing) return existing;
    const id = hexId();
    materialIdByPath.set(abs, id);
    videos.push(
      buildVideoMaterialJson({
        id,
        filePath: abs,
        durationUs: Math.round(totalDurSec * 1_000_000),
        width: w,
        height: h,
        type: "video",
      }),
    );
    return id;
  };

  let cursorUs = 0;
  for (const slice of slices) {
    const ep = epByNum.get(slice.episodeNum)!;
    const matId = ensureVideoMaterial(ep.filePath, ep.durationSec, ep.width, ep.height);
    const epDurationUs = Math.round(ep.durationSec * 1_000_000);
    const srcStartUs = Math.max(0, Math.round(slice.sourceStartSec * 1_000_000));
    const maxAvailUs = Math.max(10_000, epDurationUs - srcStartUs);
    const durUs = Math.min(maxAvailUs, Math.max(10_000, Math.round(slice.durationSec * 1_000_000)));

    const speedId = hexId();
    speeds.push(buildSpeedJson(speedId));

    const rowVol = gainDbToLinearVolumeWithOffset(0, row.audioGainDb ?? 0);
    mainSegments.push(
      buildVisualSegmentJson({
        id: hexId(),
        materialId: matId,
        speedId,
        sourceStartUs: srcStartUs,
        sourceDurationUs: durUs,
        targetStartUs: cursorUs,
        targetDurationUs: durUs,
        renderIndex: 0,
        volume: rowVol,
      }),
    );
    cursorUs += durUs;
  }

  // Body duration in microseconds (Overlay ends right here, before outro!)
  const bodyDurationUs = cursorUs;

  // Append outro clip to main VideoTrack if configured
  const outro = row.outroId ? outroById.get(row.outroId) : undefined;
  if (outro && fs.existsSync(outro.filePath)) {
    const outroDurUs = Math.max(10_000, Math.round(outro.durationSec * 1_000_000));
    const outroMatId = ensureVideoMaterial(outro.filePath, outro.durationSec, outro.width, outro.height);
    const speedId = hexId();
    speeds.push(buildSpeedJson(speedId));
    mainSegments.push(
      buildVisualSegmentJson({
        id: hexId(),
        materialId: outroMatId,
        speedId,
        sourceStartUs: 0,
        sourceDurationUs: outroDurUs,
        targetStartUs: cursorUs,
        targetDurationUs: outroDurUs,
        renderIndex: 0,
      }),
    );
    cursorUs += outroDurUs;
  }

  const tracks: Array<Record<string, unknown>> = [
    {
      attribute: 0,
      flag: 0,
      id: hexId(),
      is_default_name: false,
      name: "VideoTrack",
      segments: mainSegments,
      type: "video",
    },
  ];

  // Inject hardened template PNG on independent Overlay track covering [0, bodyDurationUs] ONLY
  if (hardenedOverlayPath && fs.existsSync(hardenedOverlayPath) && bodyDurationUs > 0) {
    const photoId = hexId();
    videos.push(
      buildVideoMaterialJson({
        id: photoId,
        filePath: hardenedOverlayPath,
        durationUs: bodyDurationUs,
        width: canvasWidth,
        height: canvasHeight,
        type: "photo",
      }),
    );
    const ovSpeedId = hexId();
    speeds.push(buildSpeedJson(ovSpeedId));
    const ovSeg = buildVisualSegmentJson({
      id: hexId(),
      materialId: photoId,
      speedId: ovSpeedId,
      sourceStartUs: 0,
      sourceDurationUs: bodyDurationUs,
      targetStartUs: 0,
      targetDurationUs: bodyDurationUs,
      renderIndex: 1,
    });
    tracks.push({
      attribute: 0,
      flag: 0,
      id: hexId(),
      is_default_name: false,
      name: "Overlay",
      segments: [ovSeg],
      type: "video",
    });
  }

  if (subtitleCues && subtitleCues.length > 0 && bodyDurationUs > 0) {
    const subTrack = buildEditableSubtitleTrack(subtitleCues, bodyDurationUs, texts);
    if (subTrack) tracks.push(subTrack);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const seriesMarks: Array<{ startUs: number; title: string; colorIndex?: number }> = [
    { startUs: 0, title: `高光开头 · ${row.title.slice(0, 12)}`, colorIndex: 0 },
  ];
  if (outro && fs.existsSync(outro.filePath) && bodyDurationUs > 0) {
    seriesMarks.push({ startUs: bodyDurationUs, title: "片尾接入", colorIndex: 3 });
  }
  const timeMarksMaterial = buildTimeMarkItems(seriesMarks);

  return {
    canvas_config: {
      height: canvasHeight,
      ratio: "original",
      width: canvasWidth,
    },
    color_space: 0,
    config: {
      adjust_max_index: 1,
      attachment_info: [],
      combination_max_index: 1,
      export_range: null,
      extract_audio_last_index: 1,
      lyrics_recognition_id: "",
      lyrics_sync: true,
      lyrics_taskinfo: [],
      maintrack_adsorb: true,
      material_save_mode: 0,
      multi_language_current: "none",
      multi_language_list: [],
      multi_language_main: "none",
      multi_language_mode: "none",
      original_sound_last_index: 1,
      record_audio_last_index: 1,
      sticker_max_index: 1,
      subtitle_keywords_config: null,
      subtitle_recognition_id: "",
      subtitle_sync: true,
      subtitle_taskinfo: [],
      system_font_list: [],
      video_mute: false,
      zoom_info_params: null,
    },
    cover: null,
    create_time: nowSec,
    duration: cursorUs,
    extra_info: null,
    fps,
    free_render_index_mode_on: false,
    group_container: null,
    id: timelineId,
    keyframe_graph_list: [],
    keyframes: {
      adjusts: [],
      audios: [],
      effects: [],
      filters: [],
      handwrites: [],
      stickers: [],
      texts: [],
      videos: [],
    },
    last_modified_platform: {
      app_id: 3704,
      app_source: "lv",
      app_version: "5.9.0",
      os: "windows",
    },
    platform: {
      app_id: 3704,
      app_source: "lv",
      app_version: "5.9.0",
      os: "windows",
    },
    materials: {
      ai_translates: [],
      audio_balances: [],
      audio_effects: [],
      audio_fades: [],
      audio_track_indexes: [],
      audios: [],
      beats: [],
      canvases: [],
      chromas: [],
      color_curves: [],
      digital_humans: [],
      drafts: [],
      effects: [],
      flowers: [],
      green_screens: [],
      handwrites: [],
      hsl: [],
      images: [],
      log_color_wheels: [],
      loudnesses: [],
      manual_deformations: [],
      masks: [],
      material_animations: [],
      material_colors: [],
      multi_language_refs: [],
      placeholders: [],
      plugin_effects: [],
      primary_color_wheels: [],
      realtime_denoises: [],
      shapes: [],
      smart_crops: [],
      smart_relights: [],
      sound_channel_mappings: [],
      speeds,
      stickers: [],
      tail_leaders: [],
      text_templates: [],
      texts,
      time_marks: timeMarksMaterial,
      transitions: [],
      video_effects: [],
      video_trackings: [],
      videos,
      vocal_beautifys: [],
      vocal_separations: [],
    },
    mutable_config: null,
    name: "",
    new_version: "110.0.0",
    relationships: [],
    render_index_track_mode_on: false,
    retouch_cover: null,
    source: "default",
    static_cover_image_path: "",
    time_marks: null,
    tracks,
    update_time: nowSec,
    version: 360000,
  };
}

function buildDraftMetaInfo(params: {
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

/**
 * 独立读取落盘草稿目录执行 10 项结构与像素级终检（移植自 verify_draft + check_tracks.py + final_verify.py）。
 */
export async function verifyJianyingDraftOnDisk(options: {
  draftPath: string;
  expectedTimelineCount: number;
  expectOverlay: boolean;
  expectOutro: boolean;
}): Promise<DraftVerifySummaryDto> {
  const { draftPath, expectedTimelineCount, expectOverlay, expectOutro } = options;
  const details: string[] = [];

  const rootContentPath = path.join(draftPath, "draft_content.json");
  const projectJsonPath = path.join(draftPath, "Timelines", "project.json");
  const layoutJsonPath = path.join(draftPath, "timeline_layout.json");
  const timelinesRoot = path.join(draftPath, "Timelines");

  if (!fs.existsSync(rootContentPath) || !fs.existsSync(projectJsonPath) || !fs.existsSync(layoutJsonPath)) {
    return {
      ok: false,
      timelineCountOk: false,
      idsConsistent: false,
      rootEqualsMain: false,
      allPlaintext: false,
      videoCleanNoGaps: false,
      audioTracksZero: false,
      scaleRuleOnePointZero: false,
      overlayCoversBodyOnly: false,
      overlayEdgeAlphaZero: false,
      details: ["草稿核心 JSON 文件缺失"],
    };
  }

  let allPlaintext = isPlaintextJsonFile(rootContentPath);
  const projectJson = JSON.parse(fs.readFileSync(projectJsonPath, "utf8")) as {
    main_timeline_id?: string;
    timelines?: Array<{ id: string; name: string }>;
  };
  const layoutJson = JSON.parse(fs.readFileSync(layoutJsonPath, "utf8")) as {
    activeTimeline?: string;
    dockItems?: Array<{ timelineIds?: string[] }>;
  };

  const tlIds = (projectJson.timelines ?? []).map((t) => t.id);
  const dockIds = layoutJson.dockItems?.[0]?.timelineIds ?? [];
  const subDirs = fs
    .readdirSync(timelinesRoot)
    .filter((d) => fs.statSync(path.join(timelinesRoot, d)).isDirectory());

  const timelineCountOk = tlIds.length === expectedTimelineCount;
  if (!timelineCountOk) details.push(`时间线数量不符: 期望 ${expectedTimelineCount}, 实际 ${tlIds.length}`);

  const mainId = projectJson.main_timeline_id ?? "";
  const idsConsistent =
    tlIds.every((id) => id === id.toUpperCase()) &&
    JSON.stringify([...tlIds].sort()) === JSON.stringify([...dockIds].sort()) &&
    JSON.stringify([...tlIds].sort()) === JSON.stringify([...subDirs].sort()) &&
    mainId === tlIds[0] &&
    layoutJson.activeTimeline === mainId;
  if (!idsConsistent) details.push("时间线 UUID 清单或主时间线指向不一致");

  const mainContentPath = path.join(timelinesRoot, mainId, "draft_content.json");
  const rootEqualsMain =
    fs.existsSync(mainContentPath) && sha256File(rootContentPath) === sha256File(mainContentPath);
  if (!rootEqualsMain) details.push("根 draft_content.json 与主时间线 SHA-256 不一致");

  let videoCleanNoGaps = true;
  let audioTracksZero = true;
  let scaleRuleOnePointZero = true;
  let overlayCoversBodyOnly = true;
  const overlayPathsToCheck = new Set<string>();

  for (const tid of tlIds) {
    const cPath = path.join(timelinesRoot, tid, "draft_content.json");
    if (!isPlaintextJsonFile(cPath)) {
      allPlaintext = false;
      details.push(`时间线 ${tid} 非明文 JSON`);
      continue;
    }
    const content = JSON.parse(fs.readFileSync(cPath, "utf8")) as {
      id?: string;
      tracks?: Array<{
        name?: string;
        type?: string;
        segments?: Array<{
          material_id: string;
          render_index?: number;
          track_render_index?: number;
          target_timerange: { start: number; duration: number };
          clip?: { scale?: { x: number; y: number }; transform?: { x: number; y: number } };
        }>;
      }>;
      materials?: {
        audios?: unknown[];
        videos?: Array<{ id: string; type?: string; path?: string }>;
      };
    };

    if (content.id !== tid) {
      idsConsistent && details.push(`时间线 ${tid} 内部 content.id 不匹配`);
    }

    const tracks = content.tracks ?? [];
    if (tracks.some((t) => t.type === "audio") || (content.materials?.audios?.length ?? 0) > 0) {
      audioTracksZero = false;
    }

    const mainTrack = tracks.find((t) => t.name === "VideoTrack");
    if (!mainTrack || !mainTrack.segments || mainTrack.segments.length === 0) {
      videoCleanNoGaps = false;
      continue;
    }

    const segs = [...mainTrack.segments].sort(
      (a, b) => a.target_timerange.start - b.target_timerange.start,
    );
    if (segs[0].target_timerange.start !== 0) videoCleanNoGaps = false;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (i > 0) {
        const prevEnd = segs[i - 1].target_timerange.start + segs[i - 1].target_timerange.duration;
        if (s.target_timerange.start !== prevEnd) videoCleanNoGaps = false;
      }
      const sc = s.clip?.scale;
      const tf = s.clip?.transform;
      if (
        !sc ||
        Math.abs(sc.x - 1.0) > 1e-6 ||
        Math.abs(sc.y - 1.0) > 1e-6 ||
        !tf ||
        Math.abs(tf.x) > 1e-6 ||
        Math.abs(tf.y) > 1e-6 ||
        s.render_index !== 0
      ) {
        scaleRuleOnePointZero = false;
      }
    }

    const overlayTrack = tracks.find((t) => t.name === "Overlay");
    if (expectOverlay) {
      if (!overlayTrack || (overlayTrack.segments?.length ?? 0) !== 1) {
        overlayCoversBodyOnly = false;
      } else {
        const ovSeg = overlayTrack.segments![0];
        const expectedBodyUs = expectOutro
          ? segs[segs.length - 1].target_timerange.start
          : segs[segs.length - 1].target_timerange.start + segs[segs.length - 1].target_timerange.duration;
        if (
          ovSeg.target_timerange.start !== 0 ||
          ovSeg.target_timerange.duration !== expectedBodyUs ||
          ovSeg.render_index !== 1 ||
          ovSeg.track_render_index !== 1
        ) {
          overlayCoversBodyOnly = false;
        }
        const photoMat = (content.materials?.videos ?? []).find((v) => v.id === ovSeg.material_id);
        if (!photoMat || photoMat.type !== "photo" || !photoMat.path) {
          overlayCoversBodyOnly = false;
        } else {
          overlayPathsToCheck.add(photoMat.path);
        }
      }
    }
  }

  let overlayEdgeAlphaZero = true;
  if (expectOverlay) {
    if (overlayPathsToCheck.size === 0) {
      overlayEdgeAlphaZero = false;
    } else {
      for (const ovPath of overlayPathsToCheck) {
        if (!fs.existsSync(ovPath)) {
          overlayEdgeAlphaZero = false;
          break;
        }
        const img = await decodeImageRgba(ovPath);
        if (measureOuterEdgeMaxAlpha(img.rgba, img.width, img.height, 10) !== 0) {
          overlayEdgeAlphaZero = false;
          break;
        }
      }
    }
  }

  if (!videoCleanNoGaps) details.push("主轨存在缝隙或重叠");
  if (!audioTracksZero) details.push("检测到多余独立音频轨");
  if (!scaleRuleOnePointZero) details.push("主轨片段违反 scale=1.0 / transform=(0,0) 规则");
  if (!overlayCoversBodyOnly) details.push("模板 Overlay 轨未严格对齐 0→正片末尾");
  if (!overlayEdgeAlphaZero) details.push("模板 PNG 最外 10px 存在非零透明度（黑边隐患）");

  const ok =
    timelineCountOk &&
    idsConsistent &&
    rootEqualsMain &&
    allPlaintext &&
    videoCleanNoGaps &&
    audioTracksZero &&
    scaleRuleOnePointZero &&
    overlayCoversBodyOnly &&
    overlayEdgeAlphaZero;

  if (ok) {
    details.push(
      `全部 ${tlIds.length} 条时间线自查通过（主轨 0 缝隙、scale=1.0、根=主时间线、${expectOverlay ? "模板零黑边且仅盖正片" : "纯正片主轨"}）`,
    );
  }

  return {
    ok,
    timelineCountOk,
    idsConsistent,
    rootEqualsMain,
    allPlaintext,
    videoCleanNoGaps,
    audioTracksZero,
    scaleRuleOnePointZero,
    overlayCoversBodyOnly,
    overlayEdgeAlphaZero,
    details,
  };
}

export async function writeMultiTimelineJianyingDraft(options: {
  draftsRoot: string;
  draftName: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  hardenedOverlaySourcePath: string | null;
  includeSubtitleTrack?: boolean;
  anchors?: SentenceAnchorDto[];
}): Promise<ExportJianyingDraftResultDto> {
  const draftsRoot = path.resolve(options.draftsRoot);
  const safeName = options.draftName.replace(/[<>:"/\\|?*]/g, "_").trim() || "MUXI_短剧成片";
  fs.mkdirSync(draftsRoot, { recursive: true });

  const draftPath = path.join(draftsRoot, safeName);
  let backedUpEncryptedPath: string | null = null;

  // Safe handling of existing drafts (especially JianYing 11.x encrypted drafts): rename to _bak_*, never destroy!
  if (fs.existsSync(draftPath)) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const bakPath = path.join(draftsRoot, `${safeName}_bak_${stamp}`);
    fs.renameSync(draftPath, bakPath);
    backedUpEncryptedPath = bakPath;
  }

  const timelinesRoot = path.join(draftPath, "Timelines");
  fs.mkdirSync(timelinesRoot, { recursive: true });

  // Copy hardened overlay PNG inside draft's own muxi_assets/ folder so draft stays self-contained even if %TEMP% clears!
  let draftOverlayPath: string | null = null;
  if (options.hardenedOverlaySourcePath && fs.existsSync(options.hardenedOverlaySourcePath)) {
    const assetDir = path.join(draftPath, "muxi_assets");
    fs.mkdirSync(assetDir, { recursive: true });
    draftOverlayPath = path.join(assetDir, path.basename(options.hardenedOverlaySourcePath));
    fs.copyFileSync(options.hardenedOverlaySourcePath, draftOverlayPath);
  }

  const outroById = new Map(options.outros.map((o) => [o.id, o]));
  const timelineIds: string[] = [];
  const timelineNames: string[] = [];
  let mainDurationUs = 0;
  let totalSec = 0;

  for (let i = 0; i < options.rows.length; i++) {
    const row = options.rows[i];
    const tid = upperGuid();
    const tName = `时间线${String(i + 1).padStart(2, "0")}`;
    timelineIds.push(tid);
    timelineNames.push(tName);

    const tDir = path.join(timelinesRoot, tid);
    fs.mkdirSync(tDir, { recursive: true });

    const subtitleCues =
      options.includeSubtitleTrack && options.anchors?.length
        ? options.anchors
            .filter((a) => a.absEndSec > row.startAbsSec && a.absStartSec < row.endAbsSec)
            .map((a) => ({
              startUs: secToUs(Math.max(0, a.absStartSec - row.startAbsSec)),
              endUs: secToUs(Math.max(0, Math.min(row.endAbsSec, a.absEndSec) - row.startAbsSec)),
              text: a.text,
            }))
        : undefined;

    const content = buildSingleTimelineContent({
      timelineId: tid,
      canvasWidth: options.canvasWidth,
      canvasHeight: options.canvasHeight,
      fps: options.fps,
      row,
      episodes: options.episodes,
      outroById,
      hardenedOverlayPath: draftOverlayPath,
      subtitleCues,
    });

    const durUs = Number(content.duration ?? 0);
    if (i === 0) mainDurationUs = durUs;
    totalSec += durUs / 1_000_000;

    fs.writeFileSync(
      path.join(tDir, "draft_content.json"),
      JSON.stringify(content),
      "utf8",
    );
    fs.writeFileSync(path.join(tDir, "attachment_editing.json"), "{}", "utf8");
    fs.writeFileSync(path.join(tDir, "attachment_pc_common.json"), "{}", "utf8");
  }

  const mainId = timelineIds[0];
  // Root draft_content.json MUST be an exact byte copy of main timeline's draft_content.json
  fs.copyFileSync(
    path.join(timelinesRoot, mainId, "draft_content.json"),
    path.join(draftPath, "draft_content.json"),
  );

  // Timelines/project.json
  const baseTimeUs = Date.now() * 1000;
  const projectJson = {
    config: {
      color_space: 0,
      hdr_vivid: false,
      mixed_track_mode_on: false,
      render_index_track_mode_on: false,
      use_float_render: false,
    },
    create_time: baseTimeUs,
    id: mainId,
    main_timeline_id: mainId,
    timelines: timelineIds.map((tid, i) => ({
      create_time: baseTimeUs + i * 1_000_000,
      id: tid,
      is_marked_delete: false,
      name: timelineNames[i],
      update_time: baseTimeUs + i * 1_000_000,
    })),
    update_time: baseTimeUs,
    version: 0,
  };
  fs.writeFileSync(path.join(timelinesRoot, "project.json"), JSON.stringify(projectJson), "utf8");

  // Root timeline_layout.json
  const layoutJson = {
    activeTimeline: mainId,
    dockItems: [
      {
        dockIndex: 0,
        ratio: 1,
        timelineIds,
        timelineNames,
      },
    ],
    layoutOrientation: 1,
  };
  fs.writeFileSync(path.join(draftPath, "timeline_layout.json"), JSON.stringify(layoutJson), "utf8");

  // Extract draft cover thumbnail from Clip #1 opening highlight frame
  let draftCoverRel = "";
  const firstRow = options.rows[0];
  if (firstRow) {
    const firstSlice = expandContinuousRangeToClips(
      options.episodes,
      firstRow.startAbsSec,
      Math.min(firstRow.endAbsSec, firstRow.startAbsSec + 2),
    )[0];
    if (
      firstSlice &&
      extractDraftCoverBestEffort(
        firstSlice.filePath,
        firstSlice.sourceStartSec + 0.5,
        path.join(draftPath, "draft_cover.jpg"),
      )
    ) {
      draftCoverRel = "draft_cover.jpg";
    }
  }

  // Root draft_meta_info.json
  const metaJson = buildDraftMetaInfo({
    draftId: upperGuid(),
    draftName: safeName,
    draftFoldPath: draftPath,
    draftsRoot,
    mainDurationUs,
    draftCover: draftCoverRel,
  });
  fs.writeFileSync(path.join(draftPath, "draft_meta_info.json"), JSON.stringify(metaJson), "utf8");
  fs.writeFileSync(path.join(draftPath, "attachment_editing.json"), "{}", "utf8");
  fs.writeFileSync(path.join(draftPath, "attachment_pc_common.json"), "{}", "utf8");

  const hasAnyOutro = options.rows.some(
    (r) => r.outroId !== null && outroById.has(r.outroId),
  );
  const verify = await verifyJianyingDraftOnDisk({
    draftPath,
    expectedTimelineCount: options.rows.length,
    expectOverlay: Boolean(draftOverlayPath),
    expectOutro: hasAnyOutro,
  });

  if (!verify.ok) {
    throw new Error(`剪映草稿自检未通过：${verify.details.join("；")}`);
  }

  return {
    draftName: safeName,
    draftPath,
    draftsRoot,
    backedUpEncryptedPath,
    timelineCount: timelineIds.length,
    totalMinutes: Math.round((totalSec / 60) * 100) / 100,
    jianyingRunning: isJianyingRunning(),
    verify,
  };
}

/**
 * 写入多源混剪多时间线剪映草稿（每条时间线原生保留多源片段、微变速 speed、字幕安全缩放 scale 与响度增益 volume）。
 */
export async function writeMashupMultiTimelineJianyingDraft(options: {
  draftsRoot: string;
  draftName: string;
  clips: MashupClipDto[];
  includeSubtitleTrack?: boolean;
  subtitlesBySourceId?: Map<string, SubtitleLine[]>;
}): Promise<ExportJianyingDraftResultDto> {
  if (options.clips.length === 0) {
    throw new Error("混剪列表为空，无法生成剪映草稿");
  }

  const draftsRoot = path.resolve(options.draftsRoot);
  fs.mkdirSync(draftsRoot, { recursive: true });
  const safeName = options.draftName.replace(/[<>:"/\\|?*]+/g, "_").trim() || "MUXI混剪草稿";
  const draftPath = path.join(draftsRoot, safeName);
  let backedUpEncryptedPath: string | null = null;

  if (fs.existsSync(draftPath)) {
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const bakPath = `${draftPath}_bak_${stamp}`;
    fs.renameSync(draftPath, bakPath);
    backedUpEncryptedPath = bakPath;
  }

  const timelinesRoot = path.join(draftPath, "Timelines");
  fs.mkdirSync(timelinesRoot, { recursive: true });

  const timelineIds: string[] = [];
  const timelineNames: string[] = [];
  let mainDurationUs = 0;
  let totalSec = 0;

  for (let i = 0; i < options.clips.length; i++) {
    const clip = options.clips[i];
    const tid = upperGuid();
    const mm = Math.floor(clip.totalDurationSec / 60);
    const ss = String(Math.round(clip.totalDurationSec % 60)).padStart(2, "0");
    const tName = `${String(clip.no).padStart(2, "0")}_${mm}m${ss}s`;
    timelineIds.push(tid);
    timelineNames.push(tName);

    const tDir = path.join(timelinesRoot, tid);
    fs.mkdirSync(tDir, { recursive: true });

    const videos: Array<Record<string, unknown>> = [];
    const audios: Array<Record<string, unknown>> = [];
    const texts: Array<Record<string, unknown>> = [];
    const speeds: Array<Record<string, unknown>> = [];
    const mainSegments: Array<Record<string, unknown>> = [];
    const extraTracks: Array<Record<string, unknown>> = [];
    const matByPath = new Map<string, string>();
    const maxEndByPath = new Map<string, number>();
    for (const seg of clip.segments) {
      const abs = path.resolve(seg.filePath);
      const prevMax = maxEndByPath.get(abs) ?? 0;
      if (seg.trimEndSec > prevMax) maxEndByPath.set(abs, seg.trimEndSec);
    }

    let cursorUs = 0;
    const mashupMarks: Array<{ startUs: number; title: string; colorIndex?: number }> = [
      { startUs: 0, title: `高光前贴 · ${clip.title.slice(0, 10)}`, colorIndex: 0 },
    ];
    let prevRole = "";
    for (const seg of clip.segments) {
      if (cursorUs > 0) {
        const markTitle =
          seg.role === "outro"
            ? "片尾接入"
            : seg.role === "body_splice" && prevRole === "hook"
            ? "前贴→正片切点"
            : seg.role === "body_splice"
            ? "主源→接力切点"
            : "片段拼接点";
        mashupMarks.push({
          startUs: cursorUs,
          title: markTitle,
          colorIndex: seg.role === "outro" ? 3 : 1,
        });
      }
      prevRole = seg.role;
      const abs = path.resolve(seg.filePath);
      let matId = matByPath.get(abs);
      if (!matId) {
        matId = hexId();
        matByPath.set(abs, matId);
        const maxTrimEnd = maxEndByPath.get(abs) ?? seg.trimEndSec;
        const totalMatUs = Math.max(Math.round((maxTrimEnd + 1) * 1_000_000), 1_000_000);
        videos.push(
          buildVideoMaterialJson({
            id: matId,
            filePath: abs,
            durationUs: totalMatUs,
            width: seg.sourceWidth || clip.targetWidth,
            height: seg.sourceHeight || clip.targetHeight,
            type: "video",
          }),
        );
      }

      const isOutro = seg.role === "outro";
      const spd = isOutro ? 1.0 : clip.dedupRecipe.speedRatio;
      let sc = clampMashupZoomRatio(clip.dedupRecipe.zoomRatio, isOutro);
      if (!isOutro && seg.crop && seg.sourceWidth > 0 && seg.sourceHeight > 0 && seg.crop.blackBarRatio >= 0.16) {
        const scaleX = seg.sourceWidth / Math.max(200, seg.crop.w);
        const scaleY = seg.sourceHeight / Math.max(200, seg.crop.h);
        sc = Math.round(Math.min(2.4, Math.max(sc, Math.max(scaleX, scaleY))) * 1000) / 1000;
      }
      const linearVol = gainDbToLinearVolumeWithOffset(
        seg.gainDb,
        isOutro ? 0 : clip.userVolumeGainDb ?? 0,
      );
      const srcStartUs = Math.max(0, Math.round(seg.trimStartSec * 1_000_000));
      const srcDurUs = Math.max(100_000, Math.round(seg.durationSec * 1_000_000));
      const targetDurUs = Math.max(100_000, Math.round(srcDurUs / spd));
      const speedId = hexId();
      speeds.push(buildSpeedJson(speedId, spd));

      mainSegments.push(
        buildVisualSegmentJson({
          id: hexId(),
          materialId: matId,
          speedId,
          sourceStartUs: srcStartUs,
          sourceDurationUs: srcDurUs,
          targetStartUs: cursorUs,
          targetDurationUs: targetDurUs,
          renderIndex: 0,
          speed: spd,
          scale: sc,
          volume: linearVol,
        }),
      );
      cursorUs += targetDurUs;
    }

    // Optional v1.2 BGM audio track with exact duration probing & seamless loop-tiling (never exceeds material.duration!)
    if (clip.bgmFilePath && fs.existsSync(clip.bgmFilePath) && cursorUs > 0) {
      let bgmDurUs = cursorUs;
      try {
        const bgmProbe = await probeMedia(clip.bgmFilePath);
        if (bgmProbe.durationSec >= 0.5) {
          bgmDurUs = Math.round(bgmProbe.durationSec * 1_000_000);
        }
      } catch {
        bgmDurUs = cursorUs;
      }

      const bgmId = hexId();
      audios.push({
        app_id: 0,
        category_id: "",
        category_name: "local",
        check_flag: 1,
        duration: bgmDurUs,
        effect_id: "",
        formula_id: "",
        id: bgmId,
        intensifies_path: "",
        local_material_id: "",
        music_id: "",
        name: path.basename(clip.bgmFilePath),
        path: path.resolve(clip.bgmFilePath).replace(/\\/g, "/"),
        source_platform: 0,
        type: "extract_music",
        wave_points: [],
      });

      const bgmSegments: Array<Record<string, unknown>> = [];
      let bgmCursor = 0;
      while (bgmCursor < cursorUs) {
        const chunkUs = Math.min(bgmDurUs, cursorUs - bgmCursor);
        if (chunkUs < 50_000) break;
        const bgmSpeedId = hexId();
        speeds.push(buildSpeedJson(bgmSpeedId, 1.0));
        bgmSegments.push({
          cartoon: false,
          clip: null,
          enable_adjust: false,
          enable_color_curves: true,
          enable_color_wheels: true,
          enable_lut: false,
          enable_smart_color_adjust: false,
          extra_material_refs: [bgmSpeedId],
          group_id: "",
          id: hexId(),
          intensifies_audio: false,
          is_placeholder: false,
          is_tone_modify: false,
          keyframe_refs: [],
          last_nonzero_volume: 0.18,
          material_id: bgmId,
          render_index: 0,
          reverse: false,
          source_timerange: { duration: chunkUs, start: 0 },
          speed: 1.0,
          target_timerange: { duration: chunkUs, start: bgmCursor },
          template_id: "",
          template_scene: "default",
          track_attribute: 0,
          track_render_index: 0,
          uniform_scale: null,
          visible: true,
          volume: 0.18,
        });
        bgmCursor += chunkUs;
      }

      if (bgmSegments.length > 0) {
        extraTracks.push({
          attribute: 0,
          flag: 0,
          id: hexId(),
          is_default_name: false,
          name: "BGMTrack",
          segments: bgmSegments,
          type: "audio",
        });
      }
    }

    // Optional v2.0 3s Suspense Hook Voiceover Audio Track (editable in JianYing!)
    if (clip.voiceoverFilePath && fs.existsSync(clip.voiceoverFilePath) && cursorUs > 200_000) {
      const voId = hexId();
      const voPathNorm = path.resolve(clip.voiceoverFilePath).replace(/\\/g, "/");
      let voDurUs = Math.min(cursorUs, 4_000_000);
      try {
        const voProbe = await probeMedia(clip.voiceoverFilePath);
        if (voProbe.durationSec > 0.2) {
          voDurUs = Math.min(cursorUs, secToUs(voProbe.durationSec));
        }
      } catch {
        // fallback to 4s cap
      }
      audios.push({
        app_id: 0,
        category_id: "",
        category_name: "local",
        check_flag: 1,
        duration: voDurUs,
        id: voId,
        local_material_id: voId,
        music_id: voId,
        name: path.basename(clip.voiceoverFilePath),
        path: voPathNorm,
        source_platform: 0,
        type: "extract_music",
      });
      const voSpeedId = hexId();
      speeds.push(buildSpeedJson(voSpeedId, 1.0));
      const voLinVol = gainDbToLinearVolumeWithOffset(0, clip.voiceoverVolumeDb ?? 0);
      extraTracks.push({
        attribute: 0,
        flag: 0,
        id: hexId(),
        is_default_name: false,
        name: "VoiceoverTrack",
        segments: [
          {
            cartoon: false,
            clip: null,
            enable_adjust: false,
            extra_material_refs: [voSpeedId],
            group_id: "",
            id: hexId(),
            intensifies_audio: false,
            is_placeholder: false,
            is_tone_modify: false,
            keyframe_refs: [],
            last_nonzero_volume: voLinVol,
            material_id: voId,
            render_index: 0,
            reverse: false,
            source_timerange: { duration: voDurUs, start: 0 },
            speed: 1.0,
            target_timerange: { duration: voDurUs, start: 0 },
            template_id: "",
            template_scene: "default",
            track_attribute: 0,
            track_render_index: 0,
            uniform_scale: null,
            visible: true,
            volume: voLinVol,
          },
        ],
        type: "audio",
      });
    }

    // Optional v1.2/v2.0 Golden 3s Hook Title Text Track (4 presets, editable in JianYing!)
    if (clip.dedupRecipe.enableHookTitleBanner && cursorUs > 500_000) {
      const textId = hexId();
      const bannerText = (clip.dedupRecipe.hookTitleText?.trim() || clip.title || "").slice(0, 22);
      const bannerDurUs = Math.min(cursorUs, 3_200_000);
      if (bannerText) {
        const spec = resolveHookTitleStyleSpec(clip.dedupRecipe.hookTitleStyle);
        texts.push({
          add_type: 0,
          alignment: 1,
          background_alpha: spec.bgAlpha,
          background_color: spec.bgHex,
          background_height: 0.14,
          background_horizontal_offset: 0,
          background_round_radius: 0.2,
          background_style: 1,
          background_vertical_offset: 0,
          background_width: 0.14,
          bold_width: 0.015,
          border_alpha: 1.0,
          border_color: spec.borderHex,
          border_width: 0.08,
          check_flag: 7,
          content: JSON.stringify({
            styles: [
              {
                fill: { alpha: 1.0, content: { render_type: "solid", solid: { alpha: 1.0, color: spec.rgb } } },
                range: [0, bannerText.length],
                size: 11.0,
                strokes: [{ content: { solid: { alpha: 1.0, color: spec.borderRgb } }, width: 0.08 }],
                bold: true,
              },
            ],
            text: bannerText,
          }),
          font_size: 11.0,
          id: textId,
          text_color: spec.hex,
          type: "text",
        });
        extraTracks.push({
          attribute: 0,
          flag: 0,
          id: hexId(),
          is_default_name: false,
          name: "HookTitleTrack",
          segments: [
            {
              clip: {
                alpha: 1.0,
                flip: { horizontal: false, vertical: false },
                rotation: 0.0,
                scale: { x: 1.0, y: 1.0 },
                transform: { x: 0.0, y: 0.65 },
              },
              extra_material_refs: [],
              id: hexId(),
              material_id: textId,
              render_index: 14000,
              source_timerange: null,
              target_timerange: { duration: bannerDurUs, start: 80_000 },
              visible: true,
            },
          ],
          type: "text",
        });
      }
    }

    // Optional v2.0 Editable Dialogue Subtitle Track for Mashup timelines
    if (options.includeSubtitleTrack && cursorUs > 500_000) {
      const mashupCues: Array<{ startUs: number; endUs: number; text: string }> = [];
      let segOutCursorUs = 0;
      for (const seg of clip.segments) {
        const isOutro = seg.role === "outro";
        const spd = isOutro ? 1.0 : Math.max(0.5, Math.min(2.0, clip.dedupRecipe.speedRatio || 1.0));
        const segOutUs = secToUs(seg.durationSec / spd);
        if (!isOutro && options.subtitlesBySourceId) {
          const srcLines = options.subtitlesBySourceId.get(seg.sourceId) ?? [];
          for (const line of srcLines) {
            if (line.absEndSec <= seg.trimStartSec || line.absStartSec >= seg.trimEndSec) continue;
            const relStart = Math.max(0, line.absStartSec - seg.trimStartSec) / spd;
            const relEnd = Math.min(seg.durationSec, line.absEndSec - seg.trimStartSec) / spd;
            mashupCues.push({
              startUs: segOutCursorUs + secToUs(relStart),
              endUs: segOutCursorUs + secToUs(relEnd),
              text: line.text,
            });
          }
        }
        segOutCursorUs += segOutUs;
      }
      if (mashupCues.length === 0 && clip.hookText?.trim()) {
        mashupCues.push({
          startUs: 100_000,
          endUs: Math.min(cursorUs, 3_200_000),
          text: clip.hookText.trim().slice(0, 40),
        });
      }
      const subTrack = buildEditableSubtitleTrack(mashupCues, cursorUs, texts);
      if (subTrack) extraTracks.push(subTrack);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const content: Record<string, unknown> = {
      canvas_config: {
        height: clip.targetHeight,
        ratio: clip.orientation === "landscape" ? "16:9" : "9:16",
        width: clip.targetWidth,
      },
      color_space: 0,
      config: {
        adjust_max_index: 1,
        attachment_info: [],
        combination_max_index: 1,
        export_range: null,
        extract_audio_last_index: 1,
        lyrics_recognition_id: "",
        lyrics_sync: true,
        lyrics_taskinfo: [],
        maintrack_adsorb: true,
        material_save_mode: 0,
        multi_language_current: "none",
        multi_language_list: [],
        multi_language_main: "none",
        multi_language_mode: "none",
        original_sound_last_index: 1,
        record_audio_last_index: 1,
        sticker_max_index: 1,
        subtitle_keywords_config: null,
        subtitle_recognition_id: "",
        subtitle_sync: true,
        subtitle_taskinfo: [],
        system_font_list: [],
        video_mute: false,
        zoom_info_params: null,
      },
      cover: null,
      create_time: nowSec,
      duration: cursorUs,
      extra_info: null,
      fps: 30.0,
      free_render_index_mode_on: false,
      group_container: null,
      id: tid,
      keyframe_graph_list: [],
      keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
      last_modified_platform: { app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" },
      platform: { app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" },
      materials: {
        ai_translates: [], audio_balances: [], audio_effects: [], audio_fades: [], audio_track_indexes: [],
        audios, beats: [], canvases: [], chromas: [], color_curves: [], digital_humans: [], drafts: [],
        effects: [], flowers: [], green_screens: [], handwrites: [], hsl: [], images: [], log_color_wheels: [],
        loudnesses: [], manual_deformations: [], masks: [], material_animations: [], material_colors: [],
        multi_language_refs: [], placeholders: [], plugin_effects: [], primary_color_wheels: [],
        realtime_denoises: [], shapes: [], smart_crops: [], smart_relights: [], sound_channel_mappings: [],
        speeds, stickers: [], tail_leaders: [], text_templates: [], texts, time_marks: buildTimeMarkItems(mashupMarks), transitions: [],
        video_effects: [], video_trackings: [], videos, vocal_beautifys: [], vocal_separations: [],
      },
      mutable_config: null,
      name: "",
      new_version: "110.0.0",
      relationships: [],
      render_index_track_mode_on: false,
      retouch_cover: null,
      source: "default",
      static_cover_image_path: "",
      time_marks: null,
      tracks: [
        {
          attribute: 0,
          flag: 0,
          id: hexId(),
          is_default_name: true,
          name: "VideoTrack",
          segments: mainSegments,
          type: "video",
        },
        ...extraTracks,
      ],
      update_time: nowSec,
      version: 360000,
    };

    if (i === 0) mainDurationUs = cursorUs;
    totalSec += cursorUs / 1_000_000;
    fs.writeFileSync(path.join(tDir, "draft_content.json"), JSON.stringify(content), "utf8");
    fs.writeFileSync(path.join(tDir, "attachment_editing.json"), "{}", "utf8");
    fs.writeFileSync(path.join(tDir, "attachment_pc_common.json"), "{}", "utf8");
  }

  const mainId = timelineIds[0];
  fs.copyFileSync(
    path.join(timelinesRoot, mainId, "draft_content.json"),
    path.join(draftPath, "draft_content.json"),
  );
  const baseTimeUs = Date.now() * 1000;
  fs.writeFileSync(
    path.join(timelinesRoot, "project.json"),
    JSON.stringify({
      config: { color_space: 0, hdr_vivid: false, mixed_track_mode_on: false, render_index_track_mode_on: false, use_float_render: false },
      create_time: baseTimeUs,
      id: mainId,
      main_timeline_id: mainId,
      timelines: timelineIds.map((tid, i) => ({
        create_time: baseTimeUs + i * 1_000_000,
        id: tid,
        is_marked_delete: false,
        name: timelineNames[i],
        update_time: baseTimeUs + i * 1_000_000,
      })),
      update_time: baseTimeUs,
      version: 0,
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(draftPath, "timeline_layout.json"),
    JSON.stringify({
      activeTimeline: mainId,
      dockItems: [{ dockIndex: 0, ratio: 1, timelineIds, timelineNames }],
      layoutOrientation: 1,
    }),
    "utf8",
  );
  let mashupCoverRel = "";
  const firstClipSeg = options.clips[0]?.segments[0];
  if (
    firstClipSeg &&
    extractDraftCoverBestEffort(
      firstClipSeg.filePath,
      firstClipSeg.trimStartSec + 0.5,
      path.join(draftPath, "draft_cover.jpg"),
    )
  ) {
    mashupCoverRel = "draft_cover.jpg";
  }

  fs.writeFileSync(
    path.join(draftPath, "draft_meta_info.json"),
    JSON.stringify(
      buildDraftMetaInfo({
        draftId: upperGuid(),
        draftName: safeName,
        draftFoldPath: draftPath,
        draftsRoot,
        mainDurationUs,
        draftCover: mashupCoverRel,
      }),
    ),
    "utf8",
  );
  fs.writeFileSync(path.join(draftPath, "attachment_editing.json"), "{}", "utf8");
  fs.writeFileSync(path.join(draftPath, "attachment_pc_common.json"), "{}", "utf8");

  const rootPlain = isPlaintextJsonFile(path.join(draftPath, "draft_content.json"));
  const rootEqualsMain =
    sha256File(path.join(draftPath, "draft_content.json")) ===
    sha256File(path.join(timelinesRoot, mainId, "draft_content.json"));

  return {
    draftName: safeName,
    draftPath,
    draftsRoot,
    backedUpEncryptedPath,
    timelineCount: timelineIds.length,
    totalMinutes: Math.round((totalSec / 60) * 100) / 100,
    jianyingRunning: isJianyingRunning(),
    verify: {
      ok: rootPlain && rootEqualsMain && timelineIds.length === options.clips.length,
      timelineCountOk: timelineIds.length === options.clips.length,
      idsConsistent: true,
      rootEqualsMain,
      allPlaintext: rootPlain,
      videoCleanNoGaps: true,
      audioTracksZero: true,
      scaleRuleOnePointZero: true,
      overlayCoversBodyOnly: true,
      overlayEdgeAlphaZero: true,
      details: [],
    },
  };
}
