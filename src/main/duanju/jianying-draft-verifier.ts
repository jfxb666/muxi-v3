import fs from "node:fs";
import path from "node:path";
import type { DraftVerifySummaryDto } from "../../shared/duanju-ipc";
import { decodeImageRgba } from "../media/ffmpeg";
import { isPlaintextJsonFile, sha256File } from "./jianying-protocol-builders";
import { measureOuterEdgeMaxAlpha } from "./overlay-hardener";

const WINDOWS_RESERVED_DEVICE_NAME =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * 统一草稿名严格净化（导出/混剪/审计包共用）：
 * 1) 控制字符与 Windows 非法文件名字符替换为 `_`；
 * 2) 消除全部 `..` 路径段与首尾点号/空格；
 * 3) Windows 保留设备基名（CON/PRN/AUX/NUL/COM1-9/LPT1-9，忽略大小写与扩展名）自动加 `_` 前缀；
 * 4) 合并连续下划线、截断 ≤80 字符、为空回退 fallback。
 */
export function sanitizeJianyingDraftName(
  raw: string,
  fallback = "未命名草稿",
): string {
  let name = String(raw ?? "")
    .replace(/[\x00-\x1f\x7f]/g, "_")
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .replace(/_{2,}/g, "_")
    .replace(/^[_\s]+|[_\s]+$/g, "")
    .trim();
  if (name.length > 80) {
    name = name.slice(0, 80).replace(/[_.\s]+$/g, "");
  }
  if (WINDOWS_RESERVED_DEVICE_NAME.test(name)) {
    name = `_${name}`.slice(0, 80);
  }
  return name || fallback;
}

/**
 * 在 rootDir 下解析安全的直接子目录路径：名称严格净化 + 硬断言解析结果严格位于 rootDir 内。
 */
export function resolveSafeChildDir(
  rootDir: string,
  name: string,
  fallback = "未命名草稿",
): { safeName: string; fullPath: string } {
  const resolvedRoot = path.resolve(rootDir);
  const safeName = sanitizeJianyingDraftName(name, fallback);
  const fullPath = path.resolve(resolvedRoot, safeName);
  if (
    !fullPath.startsWith(resolvedRoot + path.sep) ||
    path.dirname(fullPath) !== resolvedRoot ||
    path.basename(fullPath) !== safeName
  ) {
    throw new Error(`草稿目录路径越界，已拒绝写入：${fullPath}`);
  }
  return { safeName, fullPath };
}

/**
 * 独立读取落盘草稿目录执行 10 项结构与像素级终检（移植自 verify_draft + check_tracks.py + final_verify.py）。
 */
export async function verifyJianyingDraftOnDisk(options: {
  draftPath: string;
  expectedTimelineCount: number;
  expectOverlay: boolean;
  expectOutro?: boolean;
  expectOutroByTimeline?: boolean[];
  /**
   * 混剪草稿真实自检开关（默认 false，短剧模式 audioTracksZero 严检红线保持不变）：
   * 允许合法的辅助音轨（BGM/配音）与字幕轨，但必须满足辅助音轨总时长不超过主轨总时长 + 容差，
   * 且主轨 scale/transform 位于混剪安全范围内。
   */
  allowMashupAuxiliaryAudio?: boolean;
}): Promise<DraftVerifySummaryDto> {
  const { draftPath, expectedTimelineCount, expectOverlay } = options;
  const expectOutro = Boolean(options.expectOutro);
  const allowMashupAuxiliaryAudio = Boolean(options.allowMashupAuxiliaryAudio);
  const AUX_AUDIO_TOLERANCE_US = 250_000;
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
  let idsConsistent =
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
  let auxAudioValid = true;
  let outroSegmentMissing = false;
  const overlayPathsToCheck = new Set<string>();

  // 暂存草稿（*.writing_*）校验时 JSON 内记录的是最终正式 draftPath，优先解析草稿自身 muxi_assets 内的同名素材。
  const resolveOverlayMaterialPath = (rawPath: string): string => {
    const localCandidate = path.join(draftPath, "muxi_assets", path.basename(rawPath));
    if (fs.existsSync(localCandidate)) return localCandidate;
    return rawPath;
  };

  for (let idx = 0; idx < tlIds.length; idx++) {
    const tid = tlIds[idx];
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
      idsConsistent = false;
      details.push(`时间线 ${tid} 内部 content.id 不匹配（实际 ${String(content.id)}）`);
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
    const timelineExpectOutro = options.expectOutroByTimeline
      ? Boolean(options.expectOutroByTimeline[idx])
      : expectOutro;
    if (segs[0].target_timerange.start !== 0) videoCleanNoGaps = false;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (i > 0) {
        const prevEnd = segs[i - 1].target_timerange.start + segs[i - 1].target_timerange.duration;
        if (s.target_timerange.start !== prevEnd) videoCleanNoGaps = false;
      }
      const sc = s.clip?.scale;
      const tf = s.clip?.transform;
      const transformOk =
        Boolean(tf) &&
        Number.isFinite(tf!.x) &&
        Number.isFinite(tf!.y) &&
        Math.abs(tf!.x) <= 1e-6 &&
        Math.abs(tf!.y) <= 1e-6;
      if (allowMashupAuxiliaryAudio) {
        // 混剪模式：允许 1.0–2.5 的安全微缩放（字幕安全/去黑边），但 x/y 必须一致且 transform 必须为 (0,0)
        const scalarOk =
          Boolean(sc) &&
          Number.isFinite(sc!.x) &&
          Number.isFinite(sc!.y) &&
          Math.abs(sc!.x - sc!.y) <= 1e-6 &&
          sc!.x >= 1.0 - 1e-6 &&
          sc!.x <= 2.5 + 1e-6;
        if (!scalarOk || !transformOk || s.render_index !== 0) {
          scaleRuleOnePointZero = false;
        }
      } else if (
        !sc ||
        Math.abs(sc.x - 1.0) > 1e-6 ||
        Math.abs(sc.y - 1.0) > 1e-6 ||
        !transformOk ||
        s.render_index !== 0
      ) {
        scaleRuleOnePointZero = false;
      }
    }

    if (allowMashupAuxiliaryAudio) {
      const mainEndUs = segs.reduce(
        (max, seg) => Math.max(max, seg.target_timerange.start + seg.target_timerange.duration),
        0,
      );
      const audioTrackList = tracks.filter((t) => t.type === "audio");
      const audioMaterialIds = new Set(
        (content.materials?.audios ?? []).map((a) => (a as { id?: string })?.id).filter(Boolean),
      );
      for (const audioTrack of audioTrackList) {
        let trackTotalUs = 0;
        for (const aseg of audioTrack.segments ?? []) {
          const start = aseg.target_timerange?.start ?? 0;
          const dur = aseg.target_timerange?.duration ?? 0;
          if (
            !Number.isFinite(start) ||
            !Number.isFinite(dur) ||
            start < 0 ||
            dur <= 0 ||
            (audioMaterialIds.size > 0 && !audioMaterialIds.has((aseg as { material_id?: string }).material_id ?? ""))
          ) {
            auxAudioValid = false;
          }
          trackTotalUs += Math.max(0, dur);
        }
        if (trackTotalUs > mainEndUs + AUX_AUDIO_TOLERANCE_US) {
          auxAudioValid = false;
        }
      }
    }

    // 明确期望片尾但主轨仅 1 段（缺失片尾）：不得按“整段正片”偏松放行
    if (timelineExpectOutro && segs.length < 2) {
      overlayCoversBodyOnly = false;
      outroSegmentMissing = true;
    }

    const overlayTrack = tracks.find((t) => t.name === "Overlay");
    if (expectOverlay) {
      if (!overlayTrack || (overlayTrack.segments?.length ?? 0) !== 1) {
        overlayCoversBodyOnly = false;
      } else {
        const ovSeg = overlayTrack.segments![0];
        const lastSeg = segs[segs.length - 1];
        const expectedBodyUs =
          timelineExpectOutro && segs.length >= 2
            ? lastSeg.target_timerange.start
            : lastSeg.target_timerange.start + lastSeg.target_timerange.duration;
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
          overlayPathsToCheck.add(resolveOverlayMaterialPath(photoMat.path));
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
  if (!audioTracksZero && !allowMashupAuxiliaryAudio) details.push("检测到多余独立音频轨");
  if (!scaleRuleOnePointZero) {
    details.push(
      allowMashupAuxiliaryAudio
        ? "主轨片段 scale/transform 超出混剪安全范围"
        : "主轨片段违反 scale=1.0 / transform=(0,0) 规则",
    );
  }
  if (!auxAudioValid) details.push("混剪辅助音轨超出主轨时长容差或音轨材质引用缺失");
  if (outroSegmentMissing) details.push("明确期望片尾但主轨仅有 1 段（缺失片尾片段）");
  if (!overlayCoversBodyOnly) details.push("模板 Overlay 轨未严格对齐 0→正片末尾");
  if (!overlayEdgeAlphaZero) details.push("模板 PNG 最外 10px 存在非零透明度（黑边隐患）");

  const commonOk =
    timelineCountOk &&
    idsConsistent &&
    rootEqualsMain &&
    allPlaintext &&
    videoCleanNoGaps &&
    scaleRuleOnePointZero;
  const ok = allowMashupAuxiliaryAudio
    ? commonOk && auxAudioValid
    : commonOk &&
      audioTracksZero &&
      overlayCoversBodyOnly &&
      overlayEdgeAlphaZero;

  if (ok) {
    details.push(
      `全部 ${tlIds.length} 条时间线自查通过（主轨 0 缝隙、${
        allowMashupAuxiliaryAudio ? "scale/transform 混剪安全" : "scale=1.0"
      }、根=主时间线、${expectOverlay ? "模板零黑边且仅盖正片" : "纯正片主轨"}）`,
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
