import fs from "node:fs";
import path from "node:path";
import type {
  CutPlanSessionDto,
  ExportPublishKitInputDto,
  ExportPublishKitResultDto,
  MashupPlanSessionDto,
  PublishKitClipItemDto,
} from "../../shared/duanju-ipc";
import { loadMashupSession, loadPlanSession, resolveDataDir } from "../storage/app-store";
import { computeClipTrackingCode } from "./analytics-flywheel";
import { assertNoBlockedClipsForExport } from "./clip-quality-oracle";
import { renderCoverPosterJpg } from "./cover-poster";
import { expandContinuousRangeToClips } from "./timeline-probe";

function cleanQuote(raw: string, maxLen = 20): string {
  const cleaned = (raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[《》「」【】"'`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || /^无字幕|静音切点|暂无字幕/.test(cleaned)) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function sanitizeName(raw: string): string {
  return (raw || "未命名")
    .replace(/[<>:"/\\|?*\r\n]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * 零额外 Token 毫秒级生成 3 套平台爆款标题（悬念钩子 / 冲突爽点 / 情绪共鸣）与精准话题标签。
 */
export function buildViralTitlesAndHashtags(params: {
  dramaTitle: string;
  clipTitle: string;
  openText: string;
  endText: string;
  clipNo: number;
}): { viralTitles: [string, string, string]; hashtags: string[] } {
  const drama = (params.dramaTitle || "热门短剧").replace(/[《》]/g, "").trim();
  const title = (params.clipTitle || `第${params.clipNo}条高光`).trim();
  const openQ = cleanQuote(params.openText, 18);
  const endQ = cleanQuote(params.endText, 18);

  const suspenseTitle = endQ
    ? `看到最后鸡皮疙瘩起来了！「${endQ}」后面反转太炸裂｜${drama}`
    : `最后 3 秒直接看傻！${title}，结局根本猜不到｜${drama}`;

  const conflictTitle = openQ
    ? `开局就放大招：「${openQ}」这波打脸太解气了！｜${drama}`
    : `全程高能无尿点！${title}，一口气看爽｜${drama}`;

  const emotionTitle =
    openQ && endQ
      ? `从「${openQ}」到「${endQ}」，这段对手戏真的太上头了｜${drama}`
      : `熬夜也要追完的一段！《${drama}》${title}，每一秒都是名场面`;

  const dramaTag = drama.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, "").slice(0, 14);
  const baseTags = [
    "#短剧推荐",
    dramaTag ? `#${dramaTag}` : "#热门短剧",
    "#高能反转",
    "#一口气看完",
    "#好剧分享",
    "#剧情解说",
  ];
  const hashtags = [...new Set(baseTags)];

  return {
    viralTitles: [suspenseTitle, conflictTitle, emotionTitle],
    hashtags,
  };
}

interface NormalizedClipForKit {
  clipNo: number;
  title: string;
  durationSec: number;
  scoreLabel: string;
  openText: string;
  endText: string;
  coverVideoPath: string;
  coverAtSec: number;
}

function normalizeSeriesSession(session: CutPlanSessionDto): {
  dramaTitle: string;
  clips: NormalizedClipForKit[];
} {
  const clips: NormalizedClipForKit[] = session.rows.map((row) => {
    const slice = expandContinuousRangeToClips(
      session.inspection.episodes,
      row.startAbsSec,
      Math.min(row.endAbsSec, row.startAbsSec + 2),
    )[0];
    return {
      clipNo: row.no,
      title: row.title,
      durationSec: Math.round(row.totalDurationSec),
      scoreLabel: `开场${row.openScore ?? 0}/尾${row.endScore ?? 0}`,
      openText: row.openText || "",
      endText: row.endText || "",
      coverVideoPath: slice?.filePath ?? session.inspection.episodes[0]?.filePath ?? "",
      coverAtSec: (slice?.sourceStartSec ?? 0) + 0.5,
    };
  });
  return { dramaTitle: session.dramaTitle, clips };
}

function normalizeMashupSession(session: MashupPlanSessionDto): {
  dramaTitle: string;
  clips: NormalizedClipForKit[];
} {
  const clips: NormalizedClipForKit[] = session.clips.map((clip) => {
    const firstSeg = clip.segments[0];
    const score = clip.directorQuality?.totalScore ?? clip.originality.totalScore;
    return {
      clipNo: clip.no,
      title: clip.title,
      durationSec: Math.round(clip.totalDurationSec),
      scoreLabel: `导演${score} / 原创${clip.originality.totalScore}`,
      openText: clip.hookText || "",
      endText: clip.endText || "",
      coverVideoPath: firstSeg?.filePath ?? "",
      coverAtSec: (firstSeg?.trimStartSec ?? 0) + 0.5,
    };
  });
  return { dramaTitle: session.dramaTitle, clips };
}

/**
 * 一键导出「爆款封面 + 标题/标签 + 发布运营表.csv + 文案汇总.md」套件（短剧切片 & 多源混剪通用）。
 */
export async function exportPublishKit(
  input: ExportPublishKitInputDto,
): Promise<ExportPublishKitResultDto> {
  const normalized =
    input.workflowKind === "mashup"
      ? (() => {
          const ses = loadMashupSession(input.sessionId);
          if (!ses) throw new Error("找不到混剪方案会话");
          assertNoBlockedClipsForExport(ses.clips);
          return normalizeMashupSession(ses);
        })()
      : (() => {
          const ses = loadPlanSession(input.sessionId);
          if (!ses) throw new Error("找不到短剧排片会话");
          assertNoBlockedClipsForExport(ses.rows);
          return normalizeSeriesSession(ses);
        })();

  // M4: 发布运营套件日期标签使用本地时间（避免 UTC+8 凌晨 0–8 点显示“昨天”）。
  const now = new Date();
  const dateTag = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const safeDrama = sanitizeName(normalized.dramaTitle);
  const outputDir = input.outputDir?.trim()
    ? path.resolve(input.outputDir.trim())
    : path.join(resolveDataDir(), "deliverables", `${safeDrama}-发布运营套件-${dateTag}`);
  const coversDir = path.join(outputDir, "covers");
  fs.mkdirSync(coversDir, { recursive: true });

  const items: PublishKitClipItemDto[] = [];
  const csvLines: string[] = [
    [
      "编号",
      "追踪码(回填勿删)",
      "剧名",
      "成片标题",
      "时长(秒)",
      "质量评分",
      "爆款标题1(悬念钩子)",
      "爆款标题2(冲突爽点)",
      "爆款标题3(情绪共鸣)",
      "推荐话题标签",
      "开头金句",
      "悬念断章",
      "封面图路径",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];

  const mdLines: string[] = [
    `# 《${normalized.dramaTitle}》爆款发布运营文案与封面汇总`,
    "",
    `- 生成时间：${new Date().toLocaleString("zh-CN")}`,
    `- 共计成片：${normalized.clips.length} 条`,
    `- 封面目录：\`${coversDir}\``,
    "",
  ];

  let coverCount = 0;

  for (const clip of normalized.clips) {
    const { viralTitles, hashtags } = buildViralTitlesAndHashtags({
      dramaTitle: normalized.dramaTitle,
      clipTitle: clip.title,
      openText: clip.openText,
      endText: clip.endText,
      clipNo: clip.clipNo,
    });

    const coverFile = path.join(
      coversDir,
      `${String(clip.clipNo).padStart(2, "0")}_${sanitizeName(clip.title)}.jpg`,
    );
    const extracted = await renderCoverPosterJpg({
      videoPath: clip.coverVideoPath,
      atSec: clip.coverAtSec,
      outPath: coverFile,
      style: input.coverStyle ?? "raw",
      dramaTitle: normalized.dramaTitle,
      headline: cleanQuote(clip.openText, 20) || clip.title,
    });
    const coverPath = extracted ? coverFile : null;
    if (coverPath) coverCount++;

    const trackingCode = computeClipTrackingCode(
      normalized.dramaTitle,
      clip.openText || clip.title,
      clip.clipNo,
    );

    items.push({
      clipNo: clip.clipNo,
      trackingCode,
      title: clip.title,
      durationSec: clip.durationSec,
      viralTitles,
      hashtags,
      coverPath,
    });

    csvLines.push(
      [
        `#${String(clip.clipNo).padStart(2, "0")}`,
        trackingCode,
        normalized.dramaTitle,
        clip.title,
        clip.durationSec,
        clip.scoreLabel,
        viralTitles[0],
        viralTitles[1],
        viralTitles[2],
        hashtags.join(" "),
        clip.openText,
        clip.endText,
        coverPath ?? "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );

    mdLines.push(
      `## #${String(clip.clipNo).padStart(2, "0")} ${clip.title}（${clip.durationSec}s · ${clip.scoreLabel} · 追踪码 \`${trackingCode}\`）`,
      `- **悬念钩子标题**：${viralTitles[0]}`,
      `- **冲突爽点标题**：${viralTitles[1]}`,
      `- **情绪共鸣标题**：${viralTitles[2]}`,
      `- **推荐话题标签**：${hashtags.join(" ")}`,
      `- **封面图**：${coverPath ? `\`${coverPath}\`` : "（未抽取）"}`,
      "",
    );
  }

  const csvPath = path.join(outputDir, `${safeDrama}-发布运营表.csv`);
  const markdownPath = path.join(outputDir, `${safeDrama}-发布文案汇总.md`);

  // Write UTF-8 with BOM so Excel / WPS displays Chinese characters cleanly out of the box
  fs.writeFileSync(csvPath, `\uFEFF${csvLines.join("\r\n")}\r\n`, "utf8");
  fs.writeFileSync(markdownPath, mdLines.join("\n"), "utf8");

  return {
    outputDir,
    csvPath,
    markdownPath,
    coversDir,
    coverCount,
    items,
  };
}
