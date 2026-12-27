import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ExportJianyingDraftResultDto,
  MashupClipDto,
} from "../../shared/duanju-ipc";
import { isJianyingRunning } from "../media/bundled-paths";
import { probeMedia } from "../media/ffmpeg";
import { logDiagnostic } from "../storage/diagnostic-log";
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
  resolveHookTitleStyleSpec,
  secToUs,
  upperGuid,
} from "./jianying-protocol-builders";
import { clampMashupZoomRatio, gainDbToLinearVolumeWithOffset } from "./mashup-policy";
import type { SubtitleLine } from "./subtitle-extractor";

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
  const { safeName, fullPath: draftPath } = resolveSafeChildDir(
    draftsRoot,
    options.draftName,
    "未命名混剪",
  );
  fs.mkdirSync(draftsRoot, { recursive: true });
  // 与短剧直写器同等级：所有落盘 I/O 先写入 .writing_<hex> 暂存目录，
  // 真实自检通过后才原子切换到正式 draftPath，绝不提前破坏旧草稿。
  const stagingDir = path.join(
    draftsRoot,
    `${safeName}.writing_${crypto.randomBytes(4).toString("hex")}`,
  );
  fs.mkdirSync(stagingDir, { recursive: true });
  let backedUpEncryptedPath: string | null = null;

  const timelinesRoot = path.join(stagingDir, "Timelines");
  const timelineIds: string[] = [];
  const timelineNames: string[] = [];
  let mainDurationUs = 0;
  let totalSec = 0;
  let verify!: Awaited<ReturnType<typeof verifyJianyingDraftOnDisk>>;

  try {
  fs.mkdirSync(timelinesRoot, { recursive: true });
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
      // M2: 损坏/不可探测 BGM 严禁把 bgmDurUs 兜底成整条成片时长 cursorUs（会产生超长非法 source_timerange），
      // 改为 bgmDurUs = 0 跳过该 BGM 轨并记录诊断日志。
      let bgmDurUs = 0;
      const bgmFileName = path.basename(clip.bgmFilePath);
      try {
        const bgmProbe = await probeMedia(clip.bgmFilePath);
        if (bgmProbe.durationSec >= 0.5) {
          bgmDurUs = Math.round(bgmProbe.durationSec * 1_000_000);
        } else {
          logDiagnostic(
            "warn",
            "mashup.draft.bgm_skipped",
            `BGM 探测时长异常（${bgmProbe.durationSec}s < 0.5s），已跳过该 BGM 轨：${bgmFileName}`,
            { clipNo: clip.no, bgmFilePath: clip.bgmFilePath },
          );
        }
      } catch (err) {
        bgmDurUs = 0;
        logDiagnostic(
          "warn",
          "mashup.draft.bgm_skipped",
          `BGM 探测失败，已跳过该 BGM 轨：${bgmFileName}（${err instanceof Error ? err.message : String(err)}）`,
          { clipNo: clip.no, bgmFilePath: clip.bgmFilePath },
        );
      }

      if (bgmDurUs > 0) {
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
          name: bgmFileName,
          path: path.resolve(clip.bgmFilePath).replace(/\\/g, "/"),
          source_platform: 0,
          type: "extract_music",
          wave_points: [],
        });

        const bgmSegments: Array<Record<string, unknown>> = [];
        // 与渲染管线一致的线性音量：bgmVolumeDb ?? -16，钳制在 -28..-6 dB
        const bgmVolDb = Math.max(-28, Math.min(-6, clip.bgmVolumeDb ?? -16));
        const bgmLinearVol = Math.round(Math.pow(10, bgmVolDb / 20) * 1000) / 1000;
        let bgmCursor = 0;
        while (bgmCursor < cursorUs) {
          const chunkUs = Math.min(bgmDurUs, cursorUs - bgmCursor);
          // M1: 尾段门槛 1ms（原 50ms 会提前掐断成片结尾前 50ms 的 BGM 听感）
          if (chunkUs < 1_000) break;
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
            last_nonzero_volume: bgmLinearVol,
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
            volume: bgmLinearVol,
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
    path.join(stagingDir, "draft_content.json"),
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
    path.join(stagingDir, "timeline_layout.json"),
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
      path.join(stagingDir, "draft_cover.jpg"),
    )
  ) {
    mashupCoverRel = "draft_cover.jpg";
  }

  fs.writeFileSync(
    path.join(stagingDir, "draft_meta_info.json"),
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
  fs.writeFileSync(path.join(stagingDir, "attachment_editing.json"), "{}", "utf8");
  fs.writeFileSync(path.join(stagingDir, "attachment_pc_common.json"), "{}", "utf8");

  // 对暂存目录执行真实 on-disk 自检（不再返回硬编码全 true 的假 verify）。
  verify = await verifyJianyingDraftOnDisk({
    draftPath: stagingDir,
    expectedTimelineCount: options.clips.length,
    expectOverlay: false,
    expectOutro: false,
    allowMashupAuxiliaryAudio: true,
  });
  if (!verify.ok) {
    throw new Error(`剪映混剪草稿自检未通过：${verify.details.join("；")}`);
  }

  // 自检通过后才正式切换：旧草稿先改名带唯一后缀的 _bak_* 备份，再原子重命名暂存目录。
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
      throw new Error("无法为旧混剪草稿生成唯一的 _bak_ 备份目录名");
    }
    fs.renameSync(draftPath, bakPath);
    backedUpEncryptedPath = bakPath;
  }
  fs.renameSync(stagingDir, draftPath);
  } catch (err) {
    // 旧草稿若已在第 1 次 rename 后滞留 _bak_*，第 2 次 rename 失败时必须原样恢复。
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
