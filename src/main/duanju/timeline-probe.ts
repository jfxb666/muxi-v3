import fs from "node:fs";
import path from "node:path";
import type {
  EpisodeItemDto,
  InputInspectionDto,
  OutroItemDto,
} from "../../shared/duanju-ipc";
import { probeMedia, runFfmpeg, writeRgbaPng } from "../media/ffmpeg";

const VIDEO_EXT_RE = /\.(mp4|mov|mkv|m4v)$/i;

/**
 * 从文件名提取分集序号：支持 "1.mp4", "01.mp4", "第12集.mp4", "EP08.mp4", "剧名_03.mp4"。
 */
export function extractEpisodeNumber(fileName: string): number | null {
  const stem = path.basename(fileName, path.extname(fileName));
  if (/^\d+$/.test(stem)) {
    return Number.parseInt(stem, 10);
  }
  const epMatch = stem.match(/(?:第|ep|episode|e)[\s_-]*0*(\d+)/i);
  if (epMatch) {
    return Number.parseInt(epMatch[1], 10);
  }
  const allNums = [...stem.matchAll(/(\d+)/g)];
  if (allNums.length > 0) {
    // Prefer the trailing number (e.g. "重回1971_05.mp4" -> 5, not 1971)
    const last = allNums[allNums.length - 1][1];
    return Number.parseInt(last, 10);
  }
  return null;
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function inspectDramaInputs(input: {
  episodesDir: string;
  outrosDir?: string | null;
  portraitOutrosDir?: string | null;
  landscapeOutrosDir?: string | null;
  signal?: AbortSignal;
}): Promise<InputInspectionDto> {
  const episodesDir = path.resolve(input.episodesDir);
  if (!fs.existsSync(episodesDir) || !fs.statSync(episodesDir).isDirectory()) {
    throw new Error(`找不到短剧原片文件夹：${episodesDir}`);
  }

  const rawFiles = fs
    .readdirSync(episodesDir)
    .filter((f) => VIDEO_EXT_RE.test(f) && !f.startsWith("._"));

  if (rawFiles.length === 0) {
    throw new Error(`文件夹内没有找到视频文件（支持 mp4 / mov / mkv）：${episodesDir}`);
  }

  const numbered = rawFiles
    .map((fileName, idx) => ({
      fileName,
      extracted: extractEpisodeNumber(fileName),
      fallbackOrder: idx + 1,
    }))
    .sort((a, b) => {
      if (a.extracted !== null && b.extracted !== null && a.extracted !== b.extracted) {
        return a.extracted - b.extracted;
      }
      return a.fileName.localeCompare(b.fileName, "zh-CN", { numeric: true });
    });

  // Deduplicate episode numbers if filenames had collisions
  const usedNums = new Set<number>();
  const orderedFiles = numbered.map((item, i) => {
    let epNum = item.extracted ?? i + 1;
    while (usedNums.has(epNum)) epNum += 1;
    usedNums.add(epNum);
    return { episodeNum: epNum, fileName: item.fileName };
  });

  const probed = await mapPool(orderedFiles, 6, async (item) => {
    const filePath = path.join(episodesDir, item.fileName);
    const info = await probeMedia(filePath);
    if (info.durationSec <= 0 || info.width <= 0 || info.height <= 0) {
      throw new Error(`素材损坏或无法解码：${item.fileName}`);
    }
    return { ...item, filePath, info };
  });

  let cursor = 0;
  const episodes: EpisodeItemDto[] = probed.map((p) => {
    const absStartSec = Math.round(cursor * 1000) / 1000;
    cursor += p.info.durationSec;
    return {
      episodeNum: p.episodeNum,
      fileName: p.fileName,
      filePath: p.filePath,
      durationSec: p.info.durationSec,
      absStartSec,
      width: p.info.width,
      height: p.info.height,
      fps: p.info.fps,
      hasAudio: p.info.hasAudio,
    };
  });

  const totalDurationSec = Math.round(cursor * 1000) / 1000;
  const epNums = episodes.map((e) => e.episodeNum);
  const minEp = Math.min(...epNums);
  const maxEp = Math.max(...epNums);
  const epSet = new Set(epNums);
  const missingEpisodes: number[] = [];
  if (maxEp - minEp <= 200) {
    for (let n = minEp; n <= maxEp; n++) {
      if (!epSet.has(n)) missingEpisodes.push(n);
    }
  }

  // Dominant resolution & fps
  const specCounts = new Map<string, { count: number; w: number; h: number; fps: number }>();
  for (const ep of episodes) {
    const roundedFps = Math.round(ep.fps);
    const key = `${ep.width}x${ep.height}@${roundedFps}`;
    const prev = specCounts.get(key);
    if (prev) prev.count += 1;
    else specCounts.set(key, { count: 1, w: ep.width, h: ep.height, fps: roundedFps || 30 });
  }
  const dominant = [...specCounts.values()].sort((a, b) => b.count - a.count)[0];
  const resolutionWarnings: string[] = [];
  if (specCounts.size > 1) {
    resolutionWarnings.push(
      `检测到多种规格（主流 ${dominant.w}×${dominant.h}@${dominant.fps}fps），建稿将统一采用主流画布并保持 1.0 原比例。`,
    );
  }
  const silentEps = episodes.filter((e) => !e.hasAudio).map((e) => e.episodeNum);
  if (silentEps.length > 0) {
    resolutionWarnings.push(`第 ${silentEps.join(", ")} 集没有音轨。`);
  }

  // Probe optional outros folder + optional portrait/landscape outro targets, then auto-match drama orientation!
  let resolvedOutrosDir: string | null = null;
  const rawOutros: OutroItemDto[] = [];
  const seenOutroPaths = new Set<string>();
  const outroEntries: Array<{ fileName: string; filePath: string }> = [];

  const collectOutroPath = (rawTarget: string, trackResolvedDir: boolean) => {
    const candidate = path.resolve(rawTarget.trim());
    if (!fs.existsSync(candidate)) return;
    const st = fs.statSync(candidate);
    if (st.isFile()) {
      if (VIDEO_EXT_RE.test(candidate)) {
        const key = candidate.toLowerCase();
        if (!seenOutroPaths.has(key)) {
          seenOutroPaths.add(key);
          outroEntries.push({ fileName: path.basename(candidate), filePath: candidate });
        }
      }
      if (trackResolvedDir && !resolvedOutrosDir) resolvedOutrosDir = path.dirname(candidate);
      return;
    }
    if (!st.isDirectory()) return;
    const rootFiles = fs
      .readdirSync(candidate)
      .filter((f) => VIDEO_EXT_RE.test(f))
      .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
    for (const f of rootFiles) {
      const fp = path.join(candidate, f);
      const key = fp.toLowerCase();
      if (!seenOutroPaths.has(key)) {
        seenOutroPaths.add(key);
        outroEntries.push({ fileName: f, filePath: fp });
      }
    }
    const subDirs = fs
      .readdirSync(candidate)
      .map((d) => path.join(candidate, d))
      .filter((p) => {
        try { return fs.statSync(p).isDirectory(); } catch { return false; }
      })
      .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
    const nonEmptySubDirs: string[] = [];
    for (const sub of subDirs) {
      const subFiles = fs
        .readdirSync(sub)
        .filter((f) => VIDEO_EXT_RE.test(f))
        .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
      if (subFiles.length > 0) {
        nonEmptySubDirs.push(sub);
        for (const f of subFiles) {
          const fp = path.join(sub, f);
          const key = fp.toLowerCase();
          if (!seenOutroPaths.has(key)) {
            seenOutroPaths.add(key);
            outroEntries.push({ fileName: f, filePath: fp });
          }
        }
      }
    }
    if (trackResolvedDir && (rootFiles.length > 0 || nonEmptySubDirs.length > 0)) {
      resolvedOutrosDir =
        rootFiles.length === 0 && nonEmptySubDirs.length === 1
          ? nonEmptySubDirs[0]
          : candidate;
    }
  };

  if (input.outrosDir && input.outrosDir.trim().length > 0) {
    collectOutroPath(input.outrosDir, true);
  }
  if (input.portraitOutrosDir && input.portraitOutrosDir.trim().length > 0) {
    collectOutroPath(input.portraitOutrosDir, !resolvedOutrosDir);
  }
  if (input.landscapeOutrosDir && input.landscapeOutrosDir.trim().length > 0) {
    collectOutroPath(input.landscapeOutrosDir, !resolvedOutrosDir);
  }

  if (outroEntries.length > 0) {
    const probedOutros = await mapPool(outroEntries, 4, async (entry, idx) => {
      const info = await probeMedia(entry.filePath);
      return {
        id: `t${idx + 1}`,
        fileName: entry.fileName,
        filePath: entry.filePath,
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
      };
    });
    rawOutros.push(...probedOutros.filter((o) => o.durationSec > 0));
  }

  // Auto-match outro pool to drama's dominant orientation when both portrait & landscape outros exist!
  const dramaIsLandscape = (dominant.w || 1080) >= (dominant.h || 1920);
  const orientMatched = rawOutros.filter((o) =>
    dramaIsLandscape ? o.width >= o.height : o.height >= o.width,
  );
  const outros: OutroItemDto[] = (orientMatched.length > 0 ? orientMatched : rawOutros).map(
    (o, idx) => ({ ...o, id: `t${idx + 1}` }),
  );

  const dramaTitle = path.basename(episodesDir);
  return {
    episodesDir,
    dramaTitle,
    episodes,
    totalDurationSec,
    dominantWidth: dominant.w || 1080,
    dominantHeight: dominant.h || 1920,
    dominantFps: dominant.fps || 30,
    missingEpisodes,
    resolutionWarnings,
    outrosDir: resolvedOutrosDir,
    outros,
  };
}

/**
 * 将全剧连续绝对秒映射回「具体哪一集 + 集内相对秒」。
 */
export function locateAtAbsSec(
  episodes: EpisodeItemDto[],
  absSec: number,
): { episode: EpisodeItemDto; localSec: number } {
  if (episodes.length === 0) {
    throw new Error("分集列表为空");
  }
  const clamped = Math.max(0, absSec);
  for (let i = 0; i < episodes.length; i++) {
    const ep = episodes[i];
    const epEnd = ep.absStartSec + ep.durationSec;
    if (clamped < epEnd - 1e-4 || i === episodes.length - 1) {
      const localSec = Math.min(ep.durationSec, Math.max(0, clamped - ep.absStartSec));
      return {
        episode: ep,
        localSec: Math.round(localSec * 1000) / 1000,
      };
    }
  }
  const last = episodes[episodes.length - 1];
  return { episode: last, localSec: last.durationSec };
}

/**
 * 将一段跨集连续区间 [startAbsSec, endAbsSec] 拆解为逐集切片列表（中间整集完整保留，头尾精确裁剪）。
 */
export function expandContinuousRangeToClips(
  episodes: EpisodeItemDto[],
  startAbsSec: number,
  endAbsSec: number,
): Array<{
  episodeNum: number;
  filePath: string;
  sourceStartSec: number;
  durationSec: number;
  wholeEpisode: boolean;
}> {
  if (endAbsSec <= startAbsSec) {
    throw new Error(`终点 (${endAbsSec}s) 必须大于起点 (${startAbsSec}s)`);
  }
  const startLoc = locateAtAbsSec(episodes, startAbsSec);
  const endLoc = locateAtAbsSec(episodes, endAbsSec);
  const startIdx = episodes.findIndex((e) => e.episodeNum === startLoc.episode.episodeNum);
  const endIdx = episodes.findIndex((e) => e.episodeNum === endLoc.episode.episodeNum);

  const slices: Array<{
    episodeNum: number;
    filePath: string;
    sourceStartSec: number;
    durationSec: number;
    wholeEpisode: boolean;
  }> = [];

  for (let i = startIdx; i <= endIdx; i++) {
    const ep = episodes[i];
    if (i === startIdx && i === endIdx) {
      const dur = Math.max(0.1, endLoc.localSec - startLoc.localSec);
      slices.push({
        episodeNum: ep.episodeNum,
        filePath: ep.filePath,
        sourceStartSec: Math.round(startLoc.localSec * 1000) / 1000,
        durationSec: Math.round(dur * 1000) / 1000,
        wholeEpisode: false,
      });
    } else if (i === startIdx) {
      const dur = Math.max(0.1, ep.durationSec - startLoc.localSec);
      slices.push({
        episodeNum: ep.episodeNum,
        filePath: ep.filePath,
        sourceStartSec: Math.round(startLoc.localSec * 1000) / 1000,
        durationSec: Math.round(dur * 1000) / 1000,
        wholeEpisode: startLoc.localSec <= 0.02,
      });
    } else if (i === endIdx) {
      if (endLoc.localSec > 0.08) {
        slices.push({
          episodeNum: ep.episodeNum,
          filePath: ep.filePath,
          sourceStartSec: 0,
          durationSec: Math.round(endLoc.localSec * 1000) / 1000,
          wholeEpisode: Math.abs(endLoc.localSec - ep.durationSec) <= 0.02,
        });
      }
    } else {
      slices.push({
        episodeNum: ep.episodeNum,
        filePath: ep.filePath,
        sourceStartSec: 0,
        durationSec: ep.durationSec,
        wholeEpisode: true,
      });
    }
  }
  return slices;
}

/**
 * 为零素材新用户一键生成一套可真实跑通全链路的 9:16 演示短剧（4 集 × 24s + 带灰边黑底模板 PNG + 2 条竖屏片尾）。
 */
export async function createSampleDramaBundle(baseDir: string): Promise<{
  episodesDir: string;
  templatePngPath: string;
  outrosDir: string;
}> {
  const episodesDir = path.join(baseDir, "演示短剧_婚礼换新娘");
  const outrosDir = path.join(baseDir, "演示竖屏片尾");
  const templatePngPath = path.join(baseDir, "演示模板_带灰边黑底.png");

  fs.mkdirSync(episodesDir, { recursive: true });
  fs.mkdirSync(outrosDir, { recursive: true });

  // Generate 4 vertical episodes (1080x1920@30fps, 24s each) from rich cinematic 9:16 RGBA posters
  // encoded with `-loop 1 -tune stillimage` (50x faster than per-frame drawbox AND looks like real cinema covers!)
  const demoVersionMarker = path.join(baseDir, ".muxi-demo-v3");
  const needsRegen = !fs.existsSync(demoVersionMarker);
  const sceneThemes = [
    { top: [22, 42, 78], bot: [9, 14, 28], glow: [56, 189, 248], accent: [245, 158, 11], cx: 0.52, cy: 0.34 },
    { top: [68, 26, 76], bot: [18, 10, 26], glow: [244, 114, 182], accent: [251, 191, 36], cx: 0.48, cy: 0.36 },
    { top: [15, 62, 68], bot: [8, 20, 24], glow: [45, 212, 191], accent: [251, 146, 60], cx: 0.54, cy: 0.33 },
    { top: [82, 24, 38], bot: [22, 9, 14], glow: [251, 113, 133], accent: [253, 224, 71], cx: 0.46, cy: 0.35 },
  ];
  for (let ep = 1; ep <= 4; ep++) {
    const epPath = path.join(episodesDir, `${ep}.mp4`);
    if (needsRegen || !fs.existsSync(epPath)) {
      const th = sceneThemes[ep - 1];
      // Render crisp 540x960 poster in ~12ms, then FFmpeg upscales smoothly to 1080x1920
      const pw = 540;
      const ph = 960;
      const rgba = new Uint8Array(pw * ph * 4);
      const glowX = pw * th.cx;
      const glowY = ph * th.cy;
      for (let y = 0; y < ph; y++) {
        const ty = y / ph;
        for (let x = 0; x < pw; x++) {
          const i = (y * pw + x) * 4;
          let r = th.top[0] * (1 - ty) + th.bot[0] * ty;
          let g = th.top[1] * (1 - ty) + th.bot[1] * ty;
          let b = th.top[2] * (1 - ty) + th.bot[2] * ty;

          // Cinematic radial spotlight behind subject
          const dx = (x - glowX) / (pw * 0.65);
          const dy = (y - glowY) / (ph * 0.38);
          const dist = Math.sqrt(dx * dx + dy * dy);
          const spot = Math.max(0, 1 - dist);
          const spotPow = spot * spot * 0.72;
          r += (th.glow[0] - r) * spotPow;
          g += (th.glow[1] - g) * spotPow;
          b += (th.glow[2] - b) * spotPow;

          // Stylized dramatic subject silhouette (head + shoulders)
          const hdx = (x - pw * 0.5) / 84;
          const hdy = (y - ph * 0.36) / 96;
          const inHead = hdx * hdx + hdy * hdy <= 1.0;
          const sdx = (x - pw * 0.5) / 182;
          const sdy = (y - ph * 0.62) / 165;
          const inShoulders = y >= ph * 0.46 && y <= ph * 0.72 && sdx * sdx + sdy * sdy <= 1.0;
          if (inHead || inShoulders) {
            const rim = Math.max(0, 1 - Math.abs(x - pw * 0.5) / 170) * 0.25;
            r = 24 + th.glow[0] * rim;
            g = 28 + th.glow[1] * rim;
            b = 38 + th.glow[2] * rim;
          }

          // Top-left gold episode accent badge & bottom subtitle strip
          if (x >= 36 && x <= 148 && y >= 54 && y <= 84) {
            r = th.accent[0];
            g = th.accent[1];
            b = th.accent[2];
          }
          if (x >= 60 && x <= 480 && y >= 748 && y <= 792) {
            r = 248;
            g = 250;
            b = 252;
          }
          if (x >= 110 && x <= 430 && y >= 808 && y <= 828) {
            r = th.accent[0];
            g = th.accent[1];
            b = th.accent[2];
          }

          rgba[i] = Math.max(0, Math.min(255, Math.round(r)));
          rgba[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
          rgba[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
          rgba[i + 3] = 255;
        }
      }
      const posterPng = path.join(baseDir, `.poster_${ep}.png`);
      writeRgbaPng(posterPng, pw, ph, rgba);

      // Audio: low -32dB BGM bed + speech-like 440Hz/520Hz bursts every 4s (2.8s burst + 1.2s pause)
      const aexpr =
        "0.018*sin(2*PI*180*t) + if(lt(mod(t\\,4.0)\\,2.8)\\, 0.35*sin(2*PI*420*t) + 0.15*sin(2*PI*630*t)\\, 0)";
      try {
        await runFfmpeg([
          "-y", "-v", "error",
          "-loop", "1", "-framerate", "30", "-i", posterPng,
          "-f", "lavfi", "-i", `aevalsrc='${aexpr}':s=16000:d=24`,
          "-vf", "scale=1080:1920",
          "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-b:a", "96k",
          "-t", "24",
          "-shortest",
          epPath,
        ]);
      } finally {
        try {
          if (fs.existsSync(posterPng)) fs.unlinkSync(posterPng);
        } catch {
          // ignore
        }
      }
    }
  }
  if (needsRegen) {
    fs.writeFileSync(demoVersionMarker, "v3", "utf8");
  }

  // Generate 2 vertical outros (2.5s and 3.0s)
  for (let t = 1; t <= 2; t++) {
    const tailPath = path.join(outrosDir, `竖屏片尾 (${t}).mp4`);
    if (!fs.existsSync(tailPath)) {
      const dur = t === 1 ? 2.5 : 3.0;
      await runFfmpeg([
        "-y", "-v", "error",
        "-f", "lavfi", "-i", `color=c=0x0f172a:s=1080x1920:r=30:d=${dur}`,
        "-f", "lavfi", "-i", `sine=frequency=${500 + t * 80}:sample_rate=16000:duration=${dur}`,
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k",
        "-shortest",
        tailPath,
      ]);
    }
  }

  // Generate a 1080x1920 opaque black-background PNG template with a simulated 6px right-side L=38 gray border
  // and golden top/bottom decorative badge bars (tests gray-border removal + alpha matting!)
  if (!fs.existsSync(templatePngPath)) {
    const w = 1080;
    const h = 1920;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        // Opaque black background
        let r = 0;
        let g = 0;
        let b = 0;
        // Simulated dirty right 6px gray border (L = 38, exact 1971 template bug!)
        if (x >= w - 6) {
          r = 38; g = 38; b = 38;
        }
        // Top-right golden drama badge (x: 780..1030, y: 70..135)
        if (x >= 780 && x <= 1030 && y >= 70 && y <= 135) {
          r = 242; g = 169; b = 59;
        }
        // Bottom title decorative bar (x: 140..940, y: 1710..1765)
        if (x >= 140 && x <= 940 && y >= 1710 && y <= 1765) {
          r = 235; g = 195; b = 98;
        }
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
    writeRgbaPng(templatePngPath, w, h, rgba);
  }

  return { episodesDir, templatePngPath, outrosDir };
}
