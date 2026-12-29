import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OverlayPreviewDto } from "../../shared/duanju-ipc";
import {
  decodeImageRgba,
  encodeRgbaToPngBuffer,
  extractVideoFramePng,
  writeRgbaPng,
} from "../media/ffmpeg";

/**
 * 模板 PNG 灰/黑边像素级加固器（移植自 check_edge.py + fix_overlay.py，纯 TypeScript 零 OpenCV 依赖）。
 *
 * 实战红线：
 * 1) 自动检测四边 <=12px 内的深灰噪点带（例如 1971 模板最右 6 列 L=38 灰边）并先行裁切；
 * 2) 同时兼容「黑底未抠图 PNG（自动按 L<=30 全透 / L>=70 不透明 + 3x3 高斯柔化抠图）」与「已抠图透明 PNG」；
 * 3) 等比缩放到目标画布高度（默认 1080x1920）并水平居中；
 * 4) 成品最外圈 10px Alpha 强制清零（outer10pxMaxAlpha === 0），彻底杜绝剪映叠加半透明黑框。
 */

const LO_LUMA = 30.0;
const HI_LUMA = 70.0;
const SAFE_EDGE_PX = 10;

function detectDirtyGrayBorders(
  rgba: Uint8Array,
  w: number,
  h: number,
  wasOpaque: boolean,
): { top: number; right: number; bottom: number; left: number } {
  if (!wasOpaque || w < 64 || h < 64) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const maxScan = 12;

  const colStats = (x: number) => {
    let maxL = 0;
    let brightPixels = 0;
    for (let y = 0; y < h; y++) {
      const idx = (y * w + x) * 4;
      const l = Math.max(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      if (l > maxL) maxL = l;
      if (l > 75) brightPixels++;
    }
    return { maxL, brightRatio: brightPixels / h };
  };

  const rowStats = (y: number) => {
    let maxL = 0;
    let brightPixels = 0;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const l = Math.max(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      if (l > maxL) maxL = l;
      if (l > 75) brightPixels++;
    }
    return { maxL, brightRatio: brightPixels / w };
  };

  let left = 0;
  for (let x = 0; x < maxScan; x++) {
    const s = colStats(x);
    if (s.maxL > 0 && s.maxL <= 62 && s.brightRatio === 0) left = x + 1;
    else if (s.brightRatio > 0.02) break;
  }

  let right = 0;
  for (let d = 0; d < maxScan; d++) {
    const s = colStats(w - 1 - d);
    if (s.maxL > 0 && s.maxL <= 62 && s.brightRatio === 0) right = d + 1;
    else if (s.brightRatio > 0.02) break;
  }

  let top = 0;
  for (let y = 0; y < maxScan; y++) {
    const s = rowStats(y);
    if (s.maxL > 0 && s.maxL <= 62 && s.brightRatio === 0) top = y + 1;
    else if (s.brightRatio > 0.02) break;
  }

  let bottom = 0;
  for (let d = 0; d < maxScan; d++) {
    const s = rowStats(h - 1 - d);
    if (s.maxL > 0 && s.maxL <= 62 && s.brightRatio === 0) bottom = d + 1;
    else if (s.brightRatio > 0.02) break;
  }

  return { top, right, bottom, left };
}

function gaussianBlur3x3Alpha(alpha: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      const sum =
        alpha[ym * w + xm] * 1 + alpha[ym * w + x] * 2 + alpha[ym * w + xp] * 1 +
        alpha[y * w + xm] * 2 + alpha[y * w + x] * 4 + alpha[y * w + xp] * 2 +
        alpha[yp * w + xm] * 1 + alpha[yp * w + x] * 2 + alpha[yp * w + xp] * 1;
      out[y * w + x] = (sum + 8) >> 4;
    }
  }
  return out;
}

function resizeRgbaBilinear(
  src: Uint8Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Uint8Array {
  if (sw === dw && sh === dh) return new Uint8Array(src);
  const dst = new Uint8Array(dw * dh * 4);
  const xRatio = sw / dw;
  const yRatio = sh / dh;

  for (let dy = 0; dy < dh; dy++) {
    const sy = (dy + 0.5) * yRatio - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = Math.max(0, Math.min(1, sy - y0));

    for (let dx = 0; dx < dw; dx++) {
      const sx = (dx + 0.5) * xRatio - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const outIdx = (dy * dw + dx) * 4;

      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] * (1 - wx) + src[i10 + c] * wx;
        const bot = src[i01 + c] * (1 - wx) + src[i11 + c] * wx;
        dst[outIdx + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return dst;
}

export function measureOuterEdgeMaxAlpha(
  rgba: Uint8Array,
  w: number,
  h: number,
  edgePx = SAFE_EDGE_PX,
): number {
  let maxA = 0;
  const e = Math.min(edgePx, Math.floor(Math.min(w, h) / 2));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < e || y >= h - e || x < e || x >= w - e) {
        const a = rgba[(y * w + x) * 4 + 3];
        if (a > maxA) maxA = a;
      }
    }
  }
  return maxA;
}

export function buildOverlayCacheLocation(templatePngPath: string, canvasWidth: number, canvasHeight: number) {
  const sourcePngPath = path.resolve(templatePngPath);
  const stat = fs.statSync(sourcePngPath, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`找不到模板图片：${sourcePngPath}`);
  const canvas = `${canvasWidth}x${canvasHeight}`;
  const cacheKey = crypto.createHash("sha1")
    .update(`${sourcePngPath}|${stat.size}|${stat.mtimeMs}|${canvas}`)
    .digest("hex").slice(0, 12);
  const cacheDir = path.join(os.tmpdir(), "muxi-overlays", cacheKey);
  const hardenedPngPath = path.join(cacheDir, `overlay_${canvas}.png`);
  return { sourcePngPath, cacheKey, cacheDir, hardenedPngPath };
}

export async function hardenTemplateOverlay(options: {
  templatePngPath: string;
  outputDir?: string;
  canvasWidth?: number;
  canvasHeight?: number;
  sampleVideoPath?: string | null;
  signal?: AbortSignal;
}): Promise<OverlayPreviewDto> {
  const canvasW = options.canvasWidth ?? 1080;
  const canvasH = options.canvasHeight ?? 1920;
  const cache = buildOverlayCacheLocation(options.templatePngPath, canvasW, canvasH);
  const { sourcePngPath } = cache;
  const outDir = options.outputDir ?? cache.cacheDir;
  fs.mkdirSync(outDir, { recursive: true });

  const decoded = await decodeImageRgba(sourcePngPath, options.signal);
  const w0 = decoded.width;
  const h0 = decoded.height;

  // Determine whether the PNG is an opaque black-background template or already has transparency
  let transparentCount = 0;
  const totalPixels0 = w0 * h0;
  for (let i = 0; i < totalPixels0; i++) {
    if (decoded.rgba[i * 4 + 3] < 245) transparentCount++;
  }
  const wasOpaqueBlackBg = transparentCount / Math.max(1, totalPixels0) < 0.02;

  const croppedBorders = detectDirtyGrayBorders(decoded.rgba, w0, h0, wasOpaqueBlackBg);
  const w1 = Math.max(16, w0 - croppedBorders.left - croppedBorders.right);
  const h1 = Math.max(16, h0 - croppedBorders.top - croppedBorders.bottom);

  const cropped = new Uint8Array(w1 * h1 * 4);
  const alphaPlane = new Uint8Array(w1 * h1);

  for (let y = 0; y < h1; y++) {
    const sy = y + croppedBorders.top;
    for (let x = 0; x < w1; x++) {
      const sx = x + croppedBorders.left;
      const sIdx = (sy * w0 + sx) * 4;
      const dIdx = (y * w1 + x) * 4;
      const r = decoded.rgba[sIdx];
      const g = decoded.rgba[sIdx + 1];
      const b = decoded.rgba[sIdx + 2];
      const a0 = decoded.rgba[sIdx + 3];

      cropped[dIdx] = r;
      cropped[dIdx + 1] = g;
      cropped[dIdx + 2] = b;

      if (wasOpaqueBlackBg) {
        const l = Math.max(r, g, b);
        const norm = Math.max(0, Math.min(1, (l - LO_LUMA) / (HI_LUMA - LO_LUMA)));
        alphaPlane[y * w1 + x] = Math.round(norm * 255);
      } else {
        // Already transparent: strip dark border fringe if semi-transparent
        const l = Math.max(r, g, b);
        alphaPlane[y * w1 + x] = l <= 24 && a0 < 120 ? 0 : a0;
      }
    }
  }

  const smoothedAlpha = wasOpaqueBlackBg ? gaussianBlur3x3Alpha(alphaPlane, w1, h1) : alphaPlane;
  for (let i = 0; i < w1 * h1; i++) {
    cropped[i * 4 + 3] = smoothedAlpha[i];
  }

  // Proportionally scale to canvasH and center horizontally on canvasW x canvasH
  const scale = canvasH / h1;
  const scaledW = Math.max(1, Math.round(w1 * scale));
  const resized = resizeRgbaBilinear(cropped, w1, h1, scaledW, canvasH);

  const canvas = new Uint8Array(canvasW * canvasH * 4);
  const offsetX = Math.floor((canvasW - scaledW) / 2);

  for (let y = 0; y < canvasH; y++) {
    for (let sx = 0; sx < scaledW; sx++) {
      const dx = sx + offsetX;
      if (dx < 0 || dx >= canvasW) continue;
      const sIdx = (y * scaledW + sx) * 4;
      const dIdx = (y * canvasW + dx) * 4;
      canvas[dIdx] = resized[sIdx];
      canvas[dIdx + 1] = resized[sIdx + 1];
      canvas[dIdx + 2] = resized[sIdx + 2];
      canvas[dIdx + 3] = resized[sIdx + 3];
    }
  }

  // Force outer 10px alpha = 0 on all 4 edges
  const edge = Math.min(SAFE_EDGE_PX, Math.floor(Math.min(canvasW, canvasH) / 4));
  for (let y = 0; y < canvasH; y++) {
    for (let x = 0; x < canvasW; x++) {
      if (y < edge || y >= canvasH - edge || x < edge || x >= canvasW - edge) {
        canvas[(y * canvasW + x) * 4 + 3] = 0;
      }
    }
  }

  const outer10pxMaxAlpha = measureOuterEdgeMaxAlpha(canvas, canvasW, canvasH, edge);
  if (outer10pxMaxAlpha !== 0) {
    throw new Error(`模板边缘透明清零校验未通过：outerMaxAlpha=${outer10pxMaxAlpha}`);
  }

  let minX = canvasW;
  let maxX = 0;
  let minY = canvasH;
  let maxY = 0;
  for (let y = 0; y < canvasH; y++) {
    for (let x = 0; x < canvasW; x++) {
      if (canvas[(y * canvasW + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (minX > maxX) {
    minX = 0; maxX = 0; minY = 0; maxY = 0;
  }

  const hardenedPngPath = path.join(outDir, path.basename(cache.hardenedPngPath));
  writeRgbaPng(hardenedPngPath, canvasW, canvasH, canvas);

  // Build composite preview (over real video frame if provided, otherwise dark studio checkerboard)
  let bgRgba: Uint8Array | null = null;
  let previewOnFramePath: string | null = null;

  if (options.sampleVideoPath && fs.existsSync(options.sampleVideoPath)) {
    const rawFramePath = path.join(outDir, "sample_frame.png");
    try {
      await extractVideoFramePng(options.sampleVideoPath, 3.0, rawFramePath, options.signal);
      if (fs.existsSync(rawFramePath)) {
        const frameDecoded = await decodeImageRgba(rawFramePath, options.signal);
        bgRgba = resizeRgbaBilinear(frameDecoded.rgba, frameDecoded.width, frameDecoded.height, canvasW, canvasH);
      }
    } catch {
      // Fallback to dark studio backdrop
    }
  }

  const comp = new Uint8Array(canvasW * canvasH * 4);
  for (let y = 0; y < canvasH; y++) {
    for (let x = 0; x < canvasW; x++) {
      const idx = (y * canvasW + x) * 4;
      const af = canvas[idx + 3] / 255.0;
      const checker = ((Math.floor(x / 36) + Math.floor(y / 36)) % 2 === 0) ? 24 : 34;
      const br = bgRgba ? bgRgba[idx] : checker;
      const bg = bgRgba ? bgRgba[idx + 1] : checker + 2;
      const bb = bgRgba ? bgRgba[idx + 2] : checker + 8;

      comp[idx] = Math.round(canvas[idx] * af + br * (1 - af));
      comp[idx + 1] = Math.round(canvas[idx + 1] * af + bg * (1 - af));
      comp[idx + 2] = Math.round(canvas[idx + 2] * af + bb * (1 - af));
      comp[idx + 3] = 255;
    }
  }

  if (bgRgba) {
    previewOnFramePath = path.join(outDir, "preview_on_frame.png");
    writeRgbaPng(previewOnFramePath, canvasW, canvasH, comp);
  }

  // Generate compact 270x480 thumbnail data URL for instant UI display
  const thumbW = 270;
  const thumbH = Math.max(160, Math.round((canvasH / canvasW) * thumbW));
  const thumbRgba = resizeRgbaBilinear(comp, canvasW, canvasH, thumbW, thumbH);
  const thumbBuf = encodeRgbaToPngBuffer(thumbW, thumbH, thumbRgba);
  const previewDataUrl = `data:image/png;base64,${thumbBuf.toString("base64")}`;

  return {
    sourcePngPath,
    hardenedPngPath,
    previewOnFramePath,
    previewDataUrl,
    croppedBorders,
    outer10pxMaxAlpha,
    wasOpaqueBlackBg,
    boundingBox: { minX, maxX, minY, maxY },
  };
}
