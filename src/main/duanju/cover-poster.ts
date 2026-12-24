import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CoverPosterStyle } from "../../shared/duanju-ipc";
import { runFfmpeg } from "../media/ffmpeg";

/**
 * 爆款短剧封面自动压字引擎（CoverPoster）：
 * - raw: 纯净 720p 原帧
 * - viral_yellow: 顶部《剧名》胶囊 + 底部暗角渐变 + 两行大号黄字黑描边爆款海报
 * - alert_red: 顶部高能红底白字警报 + 底部冲击力双行红描边大字
 * - cinema_gold: 电影级深黑渐暗底 + 香槟金描边大字
 */

export function resolveSystemChineseFontPath(): string | null {
  const candidates = [
    "C:/Windows/Fonts/msyhbd.ttc",
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsun.ttc",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function escapeFfmpegFilterPath(rawPath: string): string {
  return path
    .resolve(rawPath)
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
}

function wrapPosterHeadline(raw: string, lineLen = 10): string {
  const clean = (raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[《》「」【】"'`]+/g, "")
    .trim()
    .slice(0, lineLen * 2);
  if (!clean) return "高能反转名场面";
  if (clean.length <= lineLen) return clean;
  return `${clean.slice(0, lineLen)}\n${clean.slice(lineLen)}`;
}

export async function renderCoverPosterJpg(options: {
  videoPath: string;
  atSec: number;
  outPath: string;
  style?: CoverPosterStyle;
  dramaTitle?: string;
  headline?: string;
  badgeText?: string;
}): Promise<boolean> {
  const { videoPath, atSec, outPath } = options;
  if (!videoPath || !fs.existsSync(videoPath)) return false;

  const style: CoverPosterStyle = options.style ?? "raw";
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const fontPath = style !== "raw" ? resolveSystemChineseFontPath() : null;
  if (style === "raw" || !fontPath) {
    try {
      await runFfmpeg([
        "-y",
        "-v",
        "error",
        "-ss",
        Math.max(0, atSec).toFixed(3),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-vf",
        "scale=720:-2",
        "-q:v",
        "3",
        outPath,
      ]);
      return fs.existsSync(outPath) && fs.statSync(outPath).size > 500;
    } catch {
      return false;
    }
  }

  let tempDir: string | null = null;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-poster-"));
    const badgeFile = path.join(tempDir, "badge.txt");
    const headlineFile = path.join(tempDir, "headline.txt");

    const badgeRaw = (options.badgeText || (options.dramaTitle ? `《${options.dramaTitle.slice(0, 12)}》` : "爆款短剧")).trim();
    const headlineWrapped = wrapPosterHeadline(options.headline || options.dramaTitle || "高能反转", 10);

    fs.writeFileSync(badgeFile, badgeRaw, "utf8");
    fs.writeFileSync(headlineFile, headlineWrapped, "utf8");

    const fEsc = escapeFfmpegFilterPath(fontPath);
    const bEsc = escapeFfmpegFilterPath(badgeFile);
    const hEsc = escapeFfmpegFilterPath(headlineFile);

    const palette =
      style === "alert_red"
        ? {
            badgeBg: "0xDC2626@0.88",
            badgeFg: "#FFFFFF",
            headFg: "#FFFFFF",
            headBorder: "0xB91C1C@0.95",
            headBox: "0x000000@0.52",
          }
        : style === "cinema_gold"
        ? {
            badgeBg: "0x111827@0.78",
            badgeFg: "#FDE68A",
            headFg: "#FCD34D",
            headBorder: "0x1F2937@0.96",
            headBox: "0x000000@0.48",
          }
        : {
            badgeBg: "0x000000@0.68",
            badgeFg: "#FFE042",
            headFg: "#FFE042",
            headBorder: "0x000000@0.96",
            headBox: "0x000000@0.42",
          };

    const vf = [
      "scale=720:-2",
      "drawbox=x=0:y=ih*0.62:w=iw:h=ih*0.38:color=black@0.58:t=fill",
      `drawtext=fontfile='${fEsc}':textfile='${bEsc}':fontsize=26:fontcolor=${palette.badgeFg}:box=1:boxcolor=${palette.badgeBg}:boxborderw=10:x=(w-text_w)/2:y=h*0.06`,
      `drawtext=fontfile='${fEsc}':textfile='${hEsc}':fontsize=54:line_spacing=12:fontcolor=${palette.headFg}:borderw=5:bordercolor=${palette.headBorder}:box=1:boxcolor=${palette.headBox}:boxborderw=12:x=(w-text_w)/2:y=h*0.72`,
    ].join(",");

    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-ss",
      Math.max(0, atSec).toFixed(3),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      vf,
      "-q:v",
      "3",
      outPath,
    ]);
    return fs.existsSync(outPath) && fs.statSync(outPath).size > 500;
  } catch {
    // Fallback to clean raw frame so publish kit export never breaks
    try {
      await runFfmpeg([
        "-y",
        "-v",
        "error",
        "-ss",
        Math.max(0, atSec).toFixed(3),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-vf",
        "scale=720:-2",
        "-q:v",
        "3",
        outPath,
      ]);
      return fs.existsSync(outPath) && fs.statSync(outPath).size > 500;
    } catch {
      return false;
    }
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup
      }
    }
  }
}
