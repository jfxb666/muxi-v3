import crypto from "node:crypto";
import fs from "node:fs";
import type {
  HookPerformanceGeneDto,
  ImportAnalyticsCsvInputDto,
  ImportAnalyticsCsvResultDto,
} from "../../shared/duanju-ipc";
import {
  listHookPerformanceGenes,
  listRecentPlanSessions,
  loadMashupSession,
  loadPlanSession,
  upsertHookPerformanceGenes,
} from "../storage/app-store";

/**
 * 投流复盘数据飞轮与爆款钩子基因库（AnalyticsFlywheel）：
 * - 零依赖解析抖音/快手/巨量千川导出的 CSV / TSV 报表（自动兼容 UTF-8 BOM、引号转义与中文/英文表头别名）；
 * - 自动反查本地 SQLite 历史会话补齐开头台词（hookText）与钩子分类；
 * - 提炼高 3 秒留存 & 高完播率爆款钩子基因 + 低效踩坑模板，自动注入 AI 导演 Prompt 实现越剪越懂账号受众！
 */

export interface ParsedAnalyticsRow {
  dramaTitle: string;
  clipTitle: string;
  hookText: string;
  hookCategory: string;
  threeSecRetentionPct: number;
  completionRatePct: number;
  ctrPct: number;
  viewsOrSpend: number;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parsePctNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const s = raw.replace(/[%,\s]/g, "").trim();
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return 0;
  // Support 0.425 (ratio) or 42.5 (percent)
  if (raw.includes("%")) return Math.round(n * 100) / 100;
  return n > 0 && n <= 1 ? Math.round(n * 10000) / 100 : Math.round(n * 100) / 100;
}

function parsePlainNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const s = raw.replace(/[,¥$￥\s]/g, "").trim();
  const wan = s.match(/^([0-9.]+)\s*万$/);
  if (wan) return Math.round(Number(wan[1]) * 10000);
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function parseAnalyticsCsvText(rawText: string): ParsedAnalyticsRow[] {
  const clean = (rawText || "").replace(/^\uFEFF/, "").trim();
  if (!clean) return [];

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return [];

  const delimiter = lines[0].includes("\t") && !lines[0].includes(",") ? "\t" : ",";
  const headers = splitDelimitedLine(lines[0], delimiter).map((h) => h.toLowerCase().trim());

  const findCol = (patterns: RegExp[]): number =>
    headers.findIndex((h) => patterns.some((re) => re.test(h)));

  const colTitle = findCol([/视频名称|素材名|成片标题|标题|title|clip/i]);
  const colDrama = findCol([/剧名|短剧|drama/i]);
  const colHook = findCol([/开头台词|开头金句|前贴|钩子台词|钩子|hook_?text|open_?text/i]);
  const colCat = findCol([/钩子类型|类型|分类|category/i]);
  const col3s = findCol([/3秒|3s|前3秒|three_?sec|留存/i]);
  const colComp = findCol([/完播|completion/i]);
  const colCtr = findCol([/点击率|ctr/i]);
  const colViews = findCol([/消耗|播放|展现|曝光|views|spend/i]);

  const rows: ParsedAnalyticsRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitDelimitedLine(lines[i], delimiter);
    const clipTitle = (colTitle >= 0 ? cells[colTitle] : cells[0]) || "";
    const hookText = colHook >= 0 ? cells[colHook] || "" : "";
    if (!clipTitle && !hookText) continue;

    const dramaTitle = colDrama >= 0 ? cells[colDrama] || "" : "";
    const hookCategory = colCat >= 0 ? cells[colCat] || "" : "";
    const threeSecRetentionPct = col3s >= 0 ? parsePctNumber(cells[col3s]) : 0;
    const completionRatePct = colComp >= 0 ? parsePctNumber(cells[colComp]) : 0;
    const ctrPct = colCtr >= 0 ? parsePctNumber(cells[colCtr]) : 0;
    const viewsOrSpend = colViews >= 0 ? parsePlainNumber(cells[colViews]) : 0;

    rows.push({
      dramaTitle,
      clipTitle,
      hookText,
      hookCategory,
      threeSecRetentionPct,
      completionRatePct,
      ctrPct,
      viewsOrSpend,
    });
  }
  return rows;
}

function computeViralGeneScore(row: ParsedAnalyticsRow): number {
  // Short-drama paid acquisition weights: 3s retention (50%) + completion rate (35%) + CTR (15%)
  const norm3s = Math.min(100, (row.threeSecRetentionPct / 65) * 100);
  const normComp = Math.min(100, (row.completionRatePct / 30) * 100);
  const normCtr = Math.min(100, (row.ctrPct / 8) * 100);
  const has3s = row.threeSecRetentionPct > 0;
  const hasComp = row.completionRatePct > 0;
  const hasCtr = row.ctrPct > 0;

  let weightSum = 0;
  let weighted = 0;
  if (has3s) {
    weighted += norm3s * 0.5;
    weightSum += 0.5;
  }
  if (hasComp) {
    weighted += normComp * 0.35;
    weightSum += 0.35;
  }
  if (hasCtr) {
    weighted += normCtr * 0.15;
    weightSum += 0.15;
  }
  if (weightSum <= 0) return 50;
  return Math.round((weighted / weightSum) * 10) / 10;
}

function normalizeMatchKey(s: string): string {
  return (s || "").toLowerCase().replace(/[^\u4e00-\u9fffa-z0-9]/g, "");
}

function buildLocalClipHookLookup(): Array<{
  dramaTitle: string;
  clipTitleKey: string;
  hookText: string;
  hookCategory: string;
}> {
  const index: Array<{
    dramaTitle: string;
    clipTitleKey: string;
    hookText: string;
    hookCategory: string;
  }> = [];
  const recents = listRecentPlanSessions(30);
  for (const r of recents) {
    if (r.workflowKind === "mashup") {
      const m = loadMashupSession(r.sessionId);
      if (!m) continue;
      for (const c of m.clips) {
        index.push({
          dramaTitle: m.dramaTitle,
          clipTitleKey: normalizeMatchKey(c.title),
          hookText: c.hookText || "",
          hookCategory: c.title.includes("-") ? c.title.split("-").pop() || "混剪前贴" : "混剪前贴",
        });
      }
    } else {
      const s = loadPlanSession(r.sessionId);
      if (!s) continue;
      for (const row of s.rows) {
        index.push({
          dramaTitle: s.dramaTitle,
          clipTitleKey: normalizeMatchKey(row.title),
          hookText: row.openText || "",
          hookCategory: row.storyArc?.slice(0, 12) || "冲突开场",
        });
      }
    }
  }
  return index;
}

export function importAnalyticsPerformance(
  input: ImportAnalyticsCsvInputDto,
): ImportAnalyticsCsvResultDto {
  let rawText = input.csvText ?? "";
  if (!rawText.trim() && input.filePath && fs.existsSync(input.filePath)) {
    rawText = fs.readFileSync(input.filePath, "utf8");
  }
  const parsed = parseAnalyticsCsvText(rawText);
  if (parsed.length === 0) {
    throw new Error("未解析到有效的投流复盘数据行，请确认包含表头与至少一条视频数据（支持 CSV / TSV）");
  }

  const localIndex = buildLocalClipHookLookup();
  const now = new Date().toISOString();
  let matchedHooksCount = 0;

  const genes: HookPerformanceGeneDto[] = parsed.map((row) => {
    let hookText = row.hookText.trim();
    let hookCategory = row.hookCategory.trim();
    let dramaTitle = row.dramaTitle.trim();

    if (!hookText && row.clipTitle) {
      const key = normalizeMatchKey(row.clipTitle);
      const hit = localIndex.find(
        (item) =>
          item.clipTitleKey.length >= 4 &&
          (key.includes(item.clipTitleKey) || item.clipTitleKey.includes(key)),
      );
      if (hit) {
        hookText = hit.hookText;
        if (!hookCategory) hookCategory = hit.hookCategory;
        if (!dramaTitle) dramaTitle = hit.dramaTitle;
        matchedHooksCount++;
      }
    } else if (hookText) {
      matchedHooksCount++;
    }

    const effectiveHook = hookText || row.clipTitle;
    const id = crypto
      .createHash("sha1")
      .update(`${dramaTitle}|${row.clipTitle}|${effectiveHook}`)
      .digest("hex")
      .slice(0, 16);

    return {
      id,
      dramaTitle: dramaTitle || "投流复盘样本",
      clipTitle: row.clipTitle || effectiveHook.slice(0, 24),
      hookText: effectiveHook.slice(0, 120),
      hookCategory: hookCategory || "投流实测",
      threeSecRetentionPct: row.threeSecRetentionPct,
      completionRatePct: row.completionRatePct,
      ctrPct: row.ctrPct,
      viewsOrSpend: row.viewsOrSpend,
      score: computeViralGeneScore(row),
      importedAt: now,
    };
  });

  const importedCount = upsertHookPerformanceGenes(genes);
  const allGenes = listHookPerformanceGenes(100);
  return {
    importedCount,
    matchedHooksCount,
    totalGenes: allGenes.length,
    topGenes: allGenes.slice(0, 12),
  };
}

/**
 * 将高留存爆款钩子基因与低留存避坑样本浓缩为一段轻量 Prompt 指导，自动注入 AI 导演与编剧提示词。
 * 若本地基因库为空则返回空字符串（零额外 Token 消耗）。
 */
export function buildHookGenePromptGuidance(limit = 6): string {
  let all: HookPerformanceGeneDto[];
  try {
    all = listHookPerformanceGenes(60);
  } catch {
    return "";
  }
  if (all.length === 0) return "";

  const winners = all.filter((g) => g.score >= 58).slice(0, limit);
  const losers = all
    .filter((g) => g.score < 42)
    .sort((a, b) => a.score - b.score)
    .slice(0, 3);

  if (winners.length === 0 && losers.length === 0) return "";

  const lines: string[] = [
    "【本账号历史投流爆款钩子基因库（实测完播/3秒留存反哺，选开头请优先贴合以下高留存句式风格）】：",
  ];
  for (const w of winners) {
    lines.push(
      `- [高留存基因 ${w.score}分 | 3秒留存 ${w.threeSecRetentionPct}% / 完播 ${w.completionRatePct}% | ${w.hookCategory}] 「${w.hookText.slice(0, 42)}」`,
    );
  }
  if (losers.length > 0) {
    lines.push("【低留存避坑风格（请尽量避开同类平淡开场）】：");
    for (const l of losers) {
      lines.push(
        `- [低效样本 ${l.score}分 | 3秒留存 ${l.threeSecRetentionPct}%] 「${l.hookText.slice(0, 36)}」`,
      );
    }
  }
  return lines.join("\n");
}
