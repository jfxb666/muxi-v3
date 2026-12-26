import fs from "node:fs";
import path from "node:path";
import type { DraftVerifySummaryDto } from "../../shared/duanju-ipc";
import { decodeImageRgba } from "../media/ffmpeg";
import { isPlaintextJsonFile, sha256File } from "./jianying-protocol-builders";
import { measureOuterEdgeMaxAlpha } from "./overlay-hardener";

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

