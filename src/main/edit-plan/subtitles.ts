import type { CepCaptionSegment } from "./schemas";

/**
 * 烧录字幕（§25.124）。
 *
 * CEP 里的字幕是**时间线相对时间**的纯文本；FFmpeg 只认 SRT 文件。这一层把两者接起来，
 * 并把「什么时候该烧」写成一个可测的判断：
 *
 * - `burned_in` 才烧；`oversight_only` 只导出旁挂文件给人校对，不碰画面。
 * - 没有字幕段就没有 SRT，也就没有烧录这一步——不要生成一个空的 SRT 再告诉 ffmpeg 去读它。
 */
export function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const millis = clamped % 1_000;
  const pad = (value: number, width: number) => String(value).padStart(width, "0");
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)},${pad(millis, 3)}`;
}

/** 字幕文本里的换行会打断 SRT 的「时间行 + 文本行」结构，压成空格。 */
function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, " ").replace(/\n/g, " ").trim();
}

export function toSrt(captions: CepCaptionSegment[]): string {
  const blocks: string[] = [];
  let index = 1;
  for (const caption of captions) {
    const text = normalizeText(caption.text);
    if (!text || caption.endMs <= caption.startMs) continue;
    blocks.push(`${index}\n${formatSrtTime(caption.startMs)} --> ${formatSrtTime(caption.endMs)}\n${text}`);
    index += 1;
  }
  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

export interface BurnDecisionInput {
  mode: string | null | undefined;
  captionCount: number;
}

export type BurnDecision =
  | { burn: true; reason: "burned_in" }
  | { burn: false; reason: "no_captions" | "not_requested" };

/**
 * 是否把字幕烧进画面。
 *
 * 只有两件事能阻止烧录：没有字幕（没东西可烧）、或者计划明确声明不烧。
 * 这里不猜「用户大概想要」——烧录会改变产物字节，必须由 CEP 里写明。
 */
export function burnDecision({ mode, captionCount }: BurnDecisionInput): BurnDecision {
  if (captionCount <= 0) return { burn: false, reason: "no_captions" };
  if (mode === "burned_in") return { burn: true, reason: "burned_in" };
  return { burn: false, reason: "not_requested" };
}

/** 旁挂 SRT 的落点：和成片同目录同主名，便于人工核对与排查。 */
export function srtPathFor(outputPath: string): string {
  return outputPath.replace(/\.[^.\\/]+$/, "") + ".srt";
}

/**
 * FFmpeg `subtitles` 滤镜的文件名转义。
 *
 * filtergraph 里冒号是参数分隔符、单引号是引号，Windows 路径两者都可能出现；
 * 反斜杠一律转成正斜杠，再把 `:` 与 `'` 转义，整体用单引号包起来。
 */
export function escapeFilterPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  return `'${normalized}'`;
}
