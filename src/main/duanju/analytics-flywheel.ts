import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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
  resolveDataDir,
  upsertHookPerformanceGenes,
} from "../storage/app-store";
import { buildViralTitlesAndHashtags } from "./publish-kit";

/**
 * 投流复盘数据飞轮与爆款钩子基因库（AnalyticsFlywheel）：
 * - 为每条导出成片生成稳定短追踪码（MX-xxxxxx），即便运营发布抖音时改标题也能 100% 精确对回原前贴与切点；
 * - 零依赖解析抖音/快手/巨量千川 CSV/TSV 报表，并支持免报表一键冷启动（从历史高分/锁定成片提炼种子基因）与导出回填模板；
 * - 提炼高 3 秒留存 & 高完播率爆款钩子基因 + 低效避坑样本，同时反哺云端 AI 导演 Prompt 与本地规则候选池打分！
 */

export function computeClipTrackingCode(
  dramaTitle: string,
  hookText: string,
  clipNo: number,
): string {
  const hex = crypto
    .createHash("sha1")
    .update(`${(dramaTitle || "").trim()}|${(hookText || "").trim().slice(0, 36)}|${clipNo}`)
    .digest("hex")
    .slice(0, 6)
    .toLowerCase();
  return `MX-${hex}`;
}

let cachedGeneList: { atMs: number; items: HookPerformanceGeneDto[] } | null = null;

export function invalidateHookGeneCache(): void {
  cachedGeneList = null;
}

export interface ParsedAnalyticsRow {
  trackingCode?: string;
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

  const colTracking = findCol([/追踪码|tracking|muxi_?id|mx_?id/i]);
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
    const rawCodeCell = colTracking >= 0 ? cells[colTracking] || "" : "";
    const codeMatch = `${rawCodeCell} ${clipTitle}`.match(/\b(MX-[0-9a-f]{4,8})\b/i);
    const trackingCode = codeMatch ? codeMatch[1].toUpperCase() : undefined;
    if (!clipTitle && !hookText && !trackingCode) continue;

    const dramaTitle = colDrama >= 0 ? cells[colDrama] || "" : "";
    const hookCategory = colCat >= 0 ? cells[colCat] || "" : "";
    const threeSecRetentionPct = col3s >= 0 ? parsePctNumber(cells[col3s]) : 0;
    const completionRatePct = colComp >= 0 ? parsePctNumber(cells[colComp]) : 0;
    const ctrPct = colCtr >= 0 ? parsePctNumber(cells[colCtr]) : 0;
    const viewsOrSpend = colViews >= 0 ? parsePlainNumber(cells[colViews]) : 0;

    rows.push({
      trackingCode,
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
  trackingCode: string;
  dramaTitle: string;
  clipTitleKey: string;
  viralTitleKeys: string[];
  hookText: string;
  hookCategory: string;
}> {
  const index: Array<{
    trackingCode: string;
    dramaTitle: string;
    clipTitleKey: string;
    viralTitleKeys: string[];
    hookText: string;
    hookCategory: string;
  }> = [];
  const recents = listRecentPlanSessions(40);
  for (const r of recents) {
    if (r.workflowKind === "mashup") {
      const m = loadMashupSession(r.sessionId);
      if (!m) continue;
      for (const c of m.clips) {
        const hookText = c.hookText || "";
        const viral = buildViralTitlesAndHashtags({
          dramaTitle: m.dramaTitle,
          clipTitle: c.title,
          openText: hookText,
          endText: c.endText || "",
          clipNo: c.no,
        });
        index.push({
          trackingCode: computeClipTrackingCode(m.dramaTitle, hookText || c.title, c.no).toUpperCase(),
          dramaTitle: m.dramaTitle,
          clipTitleKey: normalizeMatchKey(c.title),
          viralTitleKeys: viral.viralTitles.map(normalizeMatchKey).filter((k) => k.length >= 4),
          hookText,
          hookCategory: c.title.includes("-") ? c.title.split("-").pop() || "混剪前贴" : "混剪前贴",
        });
      }
    } else {
      const s = loadPlanSession(r.sessionId);
      if (!s) continue;
      for (const row of s.rows) {
        const hookText = row.openText || "";
        const viral = buildViralTitlesAndHashtags({
          dramaTitle: s.dramaTitle,
          clipTitle: row.title,
          openText: hookText,
          endText: row.endText || "",
          clipNo: row.no,
        });
        index.push({
          trackingCode: computeClipTrackingCode(s.dramaTitle, hookText || row.title, row.no).toUpperCase(),
          dramaTitle: s.dramaTitle,
          clipTitleKey: normalizeMatchKey(row.title),
          viralTitleKeys: viral.viralTitles.map(normalizeMatchKey).filter((k) => k.length >= 4),
          hookText,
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

    if (!hookText && (row.trackingCode || row.clipTitle)) {
      const key = normalizeMatchKey(row.clipTitle);
      const hit =
        (row.trackingCode
          ? localIndex.find((item) => item.trackingCode === row.trackingCode)
          : undefined) ??
        (key.length >= 4
          ? localIndex.find(
              (item) =>
                (item.clipTitleKey.length >= 4 &&
                  (key.includes(item.clipTitleKey) || item.clipTitleKey.includes(key))) ||
                item.viralTitleKeys.some((vk) => key.includes(vk) || vk.includes(key)),
            )
          : undefined);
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
  invalidateHookGeneCache();
  const allGenes = listHookPerformanceGenes(100);
  return {
    importedCount,
    matchedHooksCount,
    totalGenes: allGenes.length,
    topGenes: allGenes.slice(0, 12),
  };
}

/**
 * 免报表一键冷启动：从本地最近排片会话的「人工锁定」或高评分头部成片中提炼初始种子基因，
 * 让尚未导出抖音 CSV 的新团队第一天就能启动数据飞轮。
 */
export function seedHookGenesFromLocalHistory(): ImportAnalyticsCsvResultDto {
  const recents = listRecentPlanSessions(40);
  const now = new Date().toISOString();
  const seenKeys = new Set<string>();
  const seeds: HookPerformanceGeneDto[] = [];

  for (const rec of recents) {
    if (rec.workflowKind === "mashup") {
      const m = loadMashupSession(rec.sessionId);
      if (!m) continue;
      const ranked = [...m.clips].sort(
        (a, b) =>
          (b.locked ? 100 : 0) +
          (b.directorQuality?.totalScore ?? b.originality.totalScore) -
          ((a.locked ? 100 : 0) + (a.directorQuality?.totalScore ?? a.originality.totalScore)),
      );
      for (const c of ranked.slice(0, 4)) {
        const hookText = (c.hookText || "").trim();
        const key = normalizeMatchKey(hookText);
        if (key.length < 4 || seenKeys.has(key)) continue;
        const rawScore = c.directorQuality?.totalScore ?? c.originality.totalScore;
        if (!c.locked && rawScore < 82) continue;
        seenKeys.add(key);
        const geneScore = Math.min(88, Math.max(62, Math.round((rawScore * 0.78 + (c.locked ? 10 : 0)) * 10) / 10));
        const id = crypto.createHash("sha1").update(`seed|${m.dramaTitle}|${key}`).digest("hex").slice(0, 16);
        seeds.push({
          id,
          dramaTitle: m.dramaTitle,
          clipTitle: c.title,
          hookText: hookText.slice(0, 120),
          hookCategory: c.locked ? "人工锁定严选" : "高分导演种子",
          threeSecRetentionPct: Math.round((44 + (geneScore - 60) * 0.55) * 10) / 10,
          completionRatePct: Math.round((19 + (geneScore - 60) * 0.32) * 10) / 10,
          ctrPct: Math.round((4.5 + (geneScore - 60) * 0.08) * 10) / 10,
          viewsOrSpend: 0,
          score: geneScore,
          importedAt: now,
        });
      }
    } else {
      const s = loadPlanSession(rec.sessionId);
      if (!s) continue;
      const ranked = [...s.rows].sort(
        (a, b) => (b.locked ? 100 : 0) + (b.openScore ?? 7) - ((a.locked ? 100 : 0) + (a.openScore ?? 7)),
      );
      for (const row of ranked.slice(0, 4)) {
        const hookText = (row.openText || "").trim();
        const key = normalizeMatchKey(hookText);
        if (key.length < 4 || seenKeys.has(key)) continue;
        const openSc = row.openScore ?? 7.5;
        if (!row.locked && openSc < 8.0) continue;
        seenKeys.add(key);
        const geneScore = Math.min(88, Math.max(62, Math.round((openSc * 7.8 + (row.locked ? 8 : 0)) * 10) / 10));
        const id = crypto.createHash("sha1").update(`seed|${s.dramaTitle}|${key}`).digest("hex").slice(0, 16);
        seeds.push({
          id,
          dramaTitle: s.dramaTitle,
          clipTitle: row.title,
          hookText: hookText.slice(0, 120),
          hookCategory: row.locked ? "人工锁定严选" : (row.storyArc?.slice(0, 12) || "高分切片种子"),
          threeSecRetentionPct: Math.round((44 + (geneScore - 60) * 0.55) * 10) / 10,
          completionRatePct: Math.round((19 + (geneScore - 60) * 0.32) * 10) / 10,
          ctrPct: Math.round((4.5 + (geneScore - 60) * 0.08) * 10) / 10,
          viewsOrSpend: 0,
          score: geneScore,
          importedAt: now,
        });
      }
    }
    if (seeds.length >= 24) break;
  }

  if (seeds.length === 0) {
    throw new Error("本地历史会话暂无可提炼的高分或已锁定成片，请先完成至少一部剧排片或直接导入 CSV 报表");
  }

  const importedCount = upsertHookPerformanceGenes(seeds);
  invalidateHookGeneCache();
  const allGenes = listHookPerformanceGenes(100);
  return {
    importedCount,
    matchedHooksCount: importedCount,
    totalGenes: allGenes.length,
    topGenes: allGenes.slice(0, 12),
  };
}

function escapeCsvVal(v: string | number): string {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * 导出带唯一追踪码（MX-xxxxxx）的标准投流复盘回填模板 CSV（UTF-8 BOM，Excel 直接打开不乱码）。
 */
export function exportAnalyticsTemplateCsv(targetPath?: string): { filePath: string; rowCount: number } {
  const lines: string[] = [
    ["编号", "追踪码(回填勿删)", "剧名", "视频名称", "3秒留存率(%)", "完播率(%)", "点击率(%)", "播放量/消耗", "开头台词"]
      .map(escapeCsvVal)
      .join(","),
  ];

  const recents = listRecentPlanSessions(1);
  let rowCount = 0;
  if (recents.length > 0) {
    const latest = recents[0];
    if (latest.workflowKind === "mashup") {
      const m = loadMashupSession(latest.sessionId);
      if (m) {
        for (const c of m.clips) {
          const code = computeClipTrackingCode(m.dramaTitle, c.hookText || c.title, c.no);
          lines.push(
            [
              `#${String(c.no).padStart(2, "0")}`,
              code,
              m.dramaTitle,
              `${c.title} [${code}]`,
              "",
              "",
              "",
              "",
              c.hookText || "",
            ]
              .map(escapeCsvVal)
              .join(","),
          );
          rowCount++;
        }
      }
    } else {
      const s = loadPlanSession(latest.sessionId);
      if (s) {
        for (const r of s.rows) {
          const code = computeClipTrackingCode(s.dramaTitle, r.openText || r.title, r.no);
          lines.push(
            [
              `#${String(r.no).padStart(2, "0")}`,
              code,
              s.dramaTitle,
              `${r.title} [${code}]`,
              "",
              "",
              "",
              "",
              r.openText || "",
            ]
              .map(escapeCsvVal)
              .join(","),
          );
          rowCount++;
        }
      }
    }
  }

  if (rowCount === 0) {
    const sample = [
      ["#01", "MX-demo01", "示例短剧", "真千金硬刚假千金 [MX-demo01]", "58.6%", "26.4%", "6.8%", "32万", "你一个保姆女儿也配进我陆家大门？"],
      ["#02", "MX-demo02", "示例短剧", "病床宣读十六亿遗嘱 [MX-demo02]", "62.1%", "29.2%", "7.4%", "48万", "老爷子把十六亿全留给了病床边的孙女！"],
    ];
    for (const row of sample) {
      lines.push(row.map(escapeCsvVal).join(","));
      rowCount++;
    }
  }

  const resolvedPath =
    targetPath && targetPath.trim().toLowerCase().endsWith(".csv")
      ? path.resolve(targetPath.trim())
      : path.join(
          targetPath?.trim() ? path.resolve(targetPath.trim()) : path.join(resolveDataDir(), "deliverables"),
          `MUXI-投流复盘回填模板-${new Date().toISOString().slice(5, 10).replace("-", "")}.csv`,
        );
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  fs.writeFileSync(resolvedPath, `\uFEFF${lines.join("\r\n")}\r\n`, "utf8");
  return { filePath: resolvedPath, rowCount };
}

function makeBigrams(raw: string): Set<string> {
  const s = normalizeMatchKey(raw);
  const out = new Set<string>();
  for (let i = 0; i <= s.length - 2; i++) out.add(s.slice(i, i + 2));
  return out;
}

/**
 * 本地规则前贴/开头评分基因反哺（[-0.8, +1.2]）：
 * 即使离线不使用云端 AI，也会根据历史投流高留存与避坑基因对候选开头做实测加权（空库时返回 0，零开销）。
 */
export function computeHookGeneBoost(hookText: string): number {
  const text = (hookText || "").trim();
  if (text.length < 4) return 0;

  let genes: HookPerformanceGeneDto[];
  const now = Date.now();
  if (cachedGeneList && now - cachedGeneList.atMs < 3000) {
    genes = cachedGeneList.items;
  } else {
    try {
      genes = listHookPerformanceGenes(60);
      cachedGeneList = { atMs: now, items: genes };
    } catch {
      return 0;
    }
  }
  if (genes.length === 0) return 0;

  const targetGrams = makeBigrams(text);
  if (targetGrams.size === 0) return 0;

  let bestWinSim = 0;
  let bestLoseSim = 0;
  for (const g of genes) {
    const gg = makeBigrams(g.hookText);
    if (gg.size === 0) continue;
    let shared = 0;
    for (const bg of targetGrams) {
      if (gg.has(bg)) shared++;
    }
    const sim = shared / Math.max(1, Math.min(targetGrams.size, gg.size));
    if (g.score >= 58) {
      const weighted = sim * Math.min(1.25, g.score / 72);
      if (weighted > bestWinSim) bestWinSim = weighted;
    } else if (g.score < 42) {
      if (sim > bestLoseSim) bestLoseSim = sim;
    }
  }

  let boost = 0;
  if (bestWinSim >= 0.16) boost += Math.min(1.2, bestWinSim * 1.4);
  if (bestLoseSim >= 0.22) boost -= Math.min(0.8, bestLoseSim * 1.1);
  return Math.round(Math.max(-0.8, Math.min(1.2, boost)) * 100) / 100;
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
