import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CutRowDto,
  EpisodeItemDto,
  ExportJianyingDraftResultDto,
  OutroItemDto,
  SentenceAnchorDto,
} from "../../shared/duanju-ipc";
import { isJianyingRunning } from "../media/bundled-paths";
import { resolveSafeChildDir, verifyJianyingDraftOnDisk } from "./jianying-draft-verifier";
import {
  buildDraftMetaInfo,
  buildEditableSubtitleTrack,
  buildSpeedJson,
  buildTimeMarkItems,
  buildVideoMaterialJson,
  buildVisualSegmentJson,
  extractDraftCoverBestEffort,
  hexId,
  isPlaintextJsonFile,
  secToUs,
  upperGuid,
} from "./jianying-protocol-builders";
import { gainDbToLinearVolumeWithOffset } from "./mashup-policy";
import { expandContinuousRangeToClips } from "./timeline-probe";

export { isPlaintextJsonFile } from "./jianying-protocol-builders";
export {
  resolveSafeChildDir,
  sanitizeJianyingDraftName,
  verifyJianyingDraftOnDisk,
} from "./jianying-draft-verifier";
export { writeMashupMultiTimelineJianyingDraft } from "./jianying-mashup-writer";

/**
 * 剪映 5.9 / 11.x 短剧切片多时间线明文草稿编排器（门面统一导出验证器与混剪写入器）。
 */

function buildSingleTimelineContent(options: {
  timelineId: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  row: CutRowDto;
  episodes: EpisodeItemDto[];
  outro?: OutroItemDto;
  hardenedOverlayPath: string | null;
  hardenedOverlayReady?: boolean;
  subtitleCues?: Array<{ startUs: number; endUs: number; text: string }>;
}): Record<string, unknown> {
  const {
    timelineId,
    canvasWidth,
    canvasHeight,
    fps,
    row,
    episodes,
    outro,
    hardenedOverlayPath,
    hardenedOverlayReady,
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
  if (outro) {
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
  // hardenedOverlayPath 为写入 JSON 的最终正式路径；暂存阶段以 hardenedOverlayReady 判定素材已落盘。
  if (
    hardenedOverlayPath &&
    (hardenedOverlayReady ?? fs.existsSync(hardenedOverlayPath)) &&
    bodyDurationUs > 0
  ) {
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

export async function writeMultiTimelineJianyingDraft(options: {
  draftsRoot: string;
  draftName: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  onMissingOutro?: (row: CutRowDto, outro?: OutroItemDto) => never;
  hardenedOverlaySourcePath: string | null;
  includeSubtitleTrack?: boolean;
  anchors?: SentenceAnchorDto[];
}): Promise<ExportJianyingDraftResultDto> {
  const draftsRoot = path.resolve(options.draftsRoot);
  const { safeName, fullPath: draftPath } = resolveSafeChildDir(
    draftsRoot,
    options.draftName,
    "未命名草稿",
  );
  fs.mkdirSync(draftsRoot, { recursive: true });

  // I2: 所有落盘 I/O 先写入同级暂存目录，自检通过后才原子切换到正式 draftPath，绝不提前破坏旧草稿。
  const stagingDir = path.join(
    draftsRoot,
    `${safeName}.writing_${crypto.randomBytes(4).toString("hex")}`,
  );
  fs.mkdirSync(stagingDir, { recursive: true });
  let backedUpEncryptedPath: string | null = null;

  try {
    const timelinesRoot = path.join(stagingDir, "Timelines");
    fs.mkdirSync(timelinesRoot, { recursive: true });

    // Copy hardened overlay PNG inside draft's own muxi_assets/ folder so draft stays self-contained even if %TEMP% clears!
    // 注意：JSON 内写入最终正式 draftPath，实际落盘复制发生在 stagingDir，切换后路径依然有效。
    let draftOverlayPath: string | null = null;
    if (options.hardenedOverlaySourcePath && fs.existsSync(options.hardenedOverlaySourcePath)) {
      const assetDir = path.join(stagingDir, "muxi_assets");
      fs.mkdirSync(assetDir, { recursive: true });
      const overlayFileName = path.basename(options.hardenedOverlaySourcePath);
      fs.copyFileSync(
        options.hardenedOverlaySourcePath,
        path.join(assetDir, overlayFileName),
      );
      draftOverlayPath = path.join(draftPath, "muxi_assets", overlayFileName);
    }

    const outroById = new Map(options.outros.map((o) => [o.id, o]));
    const timelineIds: string[] = [];
    const timelineNames: string[] = [];
    const expectOutroByTimeline: boolean[] = [];
    let mainDurationUs = 0;
    let totalSec = 0;

    for (let i = 0; i < options.rows.length; i++) {
      const row = options.rows[i];
      const tid = upperGuid();
      const tName = `时间线${String(i + 1).padStart(2, "0")}`;
      timelineIds.push(tid);
      timelineNames.push(tName);
      const rowOutro = row.outroId ? outroById.get(row.outroId) : undefined;
      const outro = rowOutro && fs.existsSync(rowOutro.filePath) ? rowOutro : undefined;
      if (row.outroId && !outro) options.onMissingOutro?.(row, rowOutro);
      expectOutroByTimeline.push(Boolean(outro));

      const tDir = path.join(timelinesRoot, tid);
      fs.mkdirSync(tDir, { recursive: true });

      const subtitleCues =
        options.includeSubtitleTrack && options.anchors?.length
          ? options.anchors
              .filter((a) => a.absEndSec > row.startAbsSec && a.absStartSec < row.endAbsSec)
              // M6 物理核验：成片 t=0 对应原片 row.startAbsSec（首句 = anchor.absStartSec - startLeadSec）。
              // 原片 a.absStartSec 出现在成片时间轴的精确物理时刻就是 a.absStartSec - row.startAbsSec
              // （首句天然落在 +startLeadSec ≈ +0.06s 的人声真实开口处），再减 startLeadSec 会导致
              // 字幕提前 60ms「未开口先出字」，故保留物理精确值不做人为提前。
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
        outro,
        hardenedOverlayPath: draftOverlayPath,
        hardenedOverlayReady: Boolean(draftOverlayPath),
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
      path.join(stagingDir, "draft_content.json"),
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
    fs.writeFileSync(path.join(stagingDir, "timeline_layout.json"), JSON.stringify(layoutJson), "utf8");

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
          path.join(stagingDir, "draft_cover.jpg"),
        )
      ) {
        draftCoverRel = "draft_cover.jpg";
      }
    }

    // Root draft_meta_info.json（路径字段必须指向最终正式 draftPath，而非临时 stagingDir）
    const metaJson = buildDraftMetaInfo({
      draftId: upperGuid(),
      draftName: safeName,
      draftFoldPath: draftPath,
      draftsRoot,
      mainDurationUs,
      draftCover: draftCoverRel,
    });
    fs.writeFileSync(
      path.join(stagingDir, "draft_meta_info.json"),
      JSON.stringify(metaJson),
      "utf8",
    );
    fs.writeFileSync(path.join(stagingDir, "attachment_editing.json"), "{}", "utf8");
    fs.writeFileSync(path.join(stagingDir, "attachment_pc_common.json"), "{}", "utf8");

    const verify = await verifyJianyingDraftOnDisk({
      draftPath: stagingDir,
      expectedTimelineCount: options.rows.length,
      expectOverlay: Boolean(draftOverlayPath),
      expectOutro: expectOutroByTimeline.some(Boolean),
      expectOutroByTimeline,
    });

    if (!verify.ok) {
      throw new Error(`剪映草稿自检未通过：${verify.details.join("；")}`);
    }

    // 自检通过后才正式切换：旧草稿先改名 _bak_* 备份（不销毁），再原子重命名暂存目录为正式目录。
    if (fs.existsSync(draftPath)) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      let bakPath = "";
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = path.join(
          draftsRoot,
          `${safeName}_bak_${stamp}_${crypto.randomBytes(2).toString("hex")}`,
        );
        if (!fs.existsSync(candidate)) {
          bakPath = candidate;
          break;
        }
      }
      if (!bakPath) {
        throw new Error("无法为旧草稿生成唯一的 _bak_ 备份目录名");
      }
      fs.renameSync(draftPath, bakPath);
      backedUpEncryptedPath = bakPath;
    }
    fs.renameSync(stagingDir, draftPath);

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
  } catch (err) {
    // 任何失败（含自检失败）都清理暂存目录，原草稿目录保持原样且不产生 _bak_*。
    // 若第 2 次 rename 失败导致旧草稿滞留在 _bak_*，立即原样恢复回正式 draftPath。
    if (
      backedUpEncryptedPath &&
      !fs.existsSync(draftPath) &&
      fs.existsSync(backedUpEncryptedPath)
    ) {
      try {
        fs.renameSync(backedUpEncryptedPath, draftPath);
        backedUpEncryptedPath = null;
      } catch {
        // best-effort restore
      }
    }
    if (fs.existsSync(stagingDir)) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
    throw err;
  }
}
