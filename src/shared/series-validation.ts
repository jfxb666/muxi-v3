import type { CutRowDto, PlanValidationSummaryDto } from "./duanju-ipc";

export type SeriesExportValidationIssueKind =
  | "opening_text_reuse"
  | "ending_text_conflict"
  | "opening_anchor_reuse"
  | "opening_anchor_text_mismatch"
  | "ending_anchor_reuse"
  | "validation";

export type SeriesExportValidationIssue = {
  rowNos: number[];
  reason: string;
  suggestion: string;
  kind: SeriesExportValidationIssueKind;
};

/** 同一开头锚点被复用时，变体必须共用同一句开头文案；否则校验与展示会互相打架。 */
const SYNTHETIC_ANCHOR_LABEL = /^第\s*\d+\s*集\s*[\d.]+\s*s?\s*台词段$/i;

export interface SharedOpeningTextChange {
  anchorId: string;
  rowNos: number[];
  before: string[];
  after: string;
}

export interface SharedOpeningTextNormalization {
  rows: CutRowDto[];
  changes: SharedOpeningTextChange[];
}

function pickCanonicalOpeningText(rows: readonly CutRowDto[]): string {
  const ordered = [...rows].sort((a, b) => a.no - b.no);
  const meaningful = ordered.find(
    (row) => row.openText.trim() && !SYNTHETIC_ANCHOR_LABEL.test(row.openText.trim()),
  );
  if (meaningful) return meaningful.openText.trim();
  const nonEmpty = ordered.find((row) => row.openText.trim());
  return nonEmpty?.openText.trim() ?? "";
}

/**
 * 统一同一开头锚点下所有成片的开头文案（幂等、不修改入参）。
 * 排片器与历史会话都在这里收口，避免视觉复核逐条写的不同画面描述把整批导出卡死。
 */
export function normalizeSharedOpeningTexts(
  rows: readonly CutRowDto[],
): SharedOpeningTextNormalization {
  const groups = new Map<string, CutRowDto[]>();
  for (const row of rows) {
    const anchorId = row.startAnchorId?.trim();
    if (!anchorId) continue;
    const group = groups.get(anchorId) ?? [];
    group.push(row);
    groups.set(anchorId, group);
  }
  const replacements = new Map<number, string>();
  const changes: SharedOpeningTextChange[] = [];
  for (const [anchorId, group] of groups) {
    if (group.length < 2) continue;
    const distinct = [...new Set(group.map((row) => row.openText.trim()))];
    if (distinct.length <= 1) continue;
    const canonical = pickCanonicalOpeningText(group);
    if (!canonical) continue;
    const affected = group.filter((row) => row.openText.trim() !== canonical);
    if (affected.length === 0) continue;
    changes.push({
      anchorId,
      rowNos: group.map((row) => row.no).sort((a, b) => a - b),
      before: group.map((row) => row.openText),
      after: canonical,
    });
    for (const row of affected) replacements.set(row.no, canonical);
  }
  if (replacements.size === 0) return { rows: rows as CutRowDto[], changes };
  return {
    rows: rows.map((row) => {
      const next = replacements.get(row.no);
      return next === undefined ? { ...row } : { ...row, openText: next };
    }),
    changes,
  };
}

export function collectSeriesExportValidationIssues(
  rows: readonly CutRowDto[],
  validationViolations: readonly string[],
): SeriesExportValidationIssue[] {
  const issues: SeriesExportValidationIssue[] = [];
  const addIssue = (
    rowNos: number[],
    reason: string,
    suggestion: string,
    kind: SeriesExportValidationIssueKind,
  ) => {
    const normalized = [...new Set(rowNos)].sort((a, b) => a - b);
    const key = `${normalized.join(",")}|${reason}`;
    if (!issues.some((issue) => `${issue.rowNos.join(",")}|${issue.reason}` === key)) {
      issues.push({ rowNos: normalized, reason, suggestion, kind });
    }
  };

  const byOpenText = new Map<string, CutRowDto[]>();
  const byEndText = new Map<string, CutRowDto[]>();
  const byStartAnchorId = new Map<string, CutRowDto[]>();
  const byEndAnchorId = new Map<string, CutRowDto[]>();
  for (const row of rows) {
    if (row.openText.trim()) {
      const group = byOpenText.get(row.openText) ?? [];
      group.push(row);
      byOpenText.set(row.openText, group);
    }
    if (row.endText.trim()) {
      const group = byEndText.get(row.endText) ?? [];
      group.push(row);
      byEndText.set(row.endText, group);
    }
    if (row.startAnchorId) {
      const group = byStartAnchorId.get(row.startAnchorId) ?? [];
      if (!group.some((existing) => existing.no === row.no)) group.push(row);
      byStartAnchorId.set(row.startAnchorId, group);
    }
    if (row.endAnchorId) {
      const group = byEndAnchorId.get(row.endAnchorId) ?? [];
      if (!group.some((existing) => existing.no === row.no)) group.push(row);
      byEndAnchorId.set(row.endAnchorId, group);
    }
  }

  for (const [openText, group] of byOpenText) {
    if (group.length > 2) {
      addIssue(
        group.map((row) => row.no),
        `开头「${openText.slice(0, 16)}」复用 ${group.length} 次，超过最多 2 次的整批红线`,
        "请返回审片修复：更换其中的开头锚点，使同一开头最多出现两次",
        "opening_text_reuse",
      );
    }
  }

  for (const [endText, group] of byEndText) {
    if (group.length < 2) continue;
    const anchorKeys = new Set(
      group.map((row) => row.endAnchorId || `time:${row.endAbsSec.toFixed(3)}`),
    );
    if (anchorKeys.size > 1) {
      addIssue(
        group.map((row) => row.no),
        `结尾文本「${endText.slice(0, 18)}」相同但结尾锚点不同`,
        "请返回审片修复：为冲突条目选择唯一的结尾锚点和结尾文本组合",
        "ending_text_conflict",
      );
    } else {
      addIssue(
        group.map((row) => row.no),
        `结尾钩子「${endText.slice(0, 18)}」重复，违反全局结尾唯一规则`,
        "请返回审片修复：更换其中一条的结尾锚点或结尾文本",
        "ending_text_conflict",
      );
    }
  }

  for (const [anchorId, group] of byStartAnchorId) {
    if (group.length > 2) {
      addIssue(
        group.map((row) => row.no),
        `开头锚点 ${anchorId} 复用 ${group.length} 次，超过最多 2 次的整批红线`,
        "请返回审片修复：更换其中的开头锚点，使同一开头最多出现两次",
        "opening_anchor_reuse",
      );
      continue;
    }
    if (group.length === 2) {
      const openTextSet = new Set(group.map((row) => row.openText.trim()));
      if (openTextSet.size > 1) {
        const titleSet = new Set(group.map((row) => row.title.trim()));
        const titleDetail = titleSet.size > 1 ? "且标题不同" : "";
        addIssue(
          group.map((row) => row.no),
          `开头锚点 ${anchorId} 重复使用且开头文本不一致${titleDetail}`,
          "请返回审片修复：为重复条目选择不同的开头锚点或统一同开头变体文本",
          "opening_anchor_text_mismatch",
        );
      }
    }
  }

  for (const [anchorId, group] of byEndAnchorId) {
    if (group.length < 2) continue;
    addIssue(
      group.map((row) => row.no),
      `结尾锚点 ${anchorId} 重复使用，违反全局结尾唯一规则`,
      "请返回审片修复：为重复条目选择不同的结尾锚点",
      "ending_anchor_reuse",
    );
  }

  for (const violation of validationViolations) {
    const rowNos = new Set<number>();
    const rowPattern = /第\s*(\d+(?:\s*[、/,]\s*\d+)*)\s*条/g;
    for (const match of violation.matchAll(rowPattern)) {
      for (const raw of match[1].split(/[、/,]/)) {
        const no = Number(raw.trim());
        if (Number.isFinite(no)) rowNos.add(no);
      }
    }
    if (rowNos.size === 0) {
      for (const row of rows) {
        if (
          (row.openText && violation.includes(row.openText.slice(0, 16))) ||
          (row.endText && violation.includes(row.endText.slice(0, 18)))
        ) {
          rowNos.add(row.no);
        }
      }
    }
    addIssue(
      rowNos.size > 0 ? [...rowNos] : rows.map((row) => row.no),
      violation,
      "返回审片修复该条目后重新执行整批校验",
      "validation",
    );
  }

  return issues;
}

/** 由 validateCutPlan 之外的导出闸门新增的锚点冲突（需要并入 session.validation 供审片页定位）。 */
export function isAnchorValidationIssue(issue: SeriesExportValidationIssue): boolean {
  return issue.kind === "opening_anchor_reuse" ||
    issue.kind === "opening_anchor_text_mismatch" ||
    issue.kind === "ending_anchor_reuse";
}

export function formatSeriesValidationIssue(issue: SeriesExportValidationIssue): string {
  const rowLabel = issue.rowNos.length ? `第 ${issue.rowNos.join("、")} 条：` : "";
  return `${rowLabel}${issue.reason}`;
}

export function formatSeriesValidationIssueWithSuggestion(
  issue: SeriesExportValidationIssue,
): string {
  const rowLabel = issue.rowNos.length ? `第 ${issue.rowNos.join("、")} 条：` : "";
  return `${rowLabel}${issue.reason}（${issue.suggestion.replace(/^请返回审片修复：/, "")}）`;
}

/** 合并会话校验与导出闸门时避免把同一条锚点冲突显示两遍。 */
export function dedupeSeriesValidationIssues(
  issues: readonly SeriesExportValidationIssue[],
): SeriesExportValidationIssue[] {
  const specific = issues.filter((issue) => issue.kind !== "validation");
  return issues.filter((issue) => {
    if (issue.kind !== "validation") return true;
    return !specific.some((candidate) =>
      issue.reason.includes(candidate.reason) &&
      candidate.rowNos.every((no) => issue.rowNos.includes(no)));
  });
}

/**
 * 把导出闸门独有的锚点冲突并入 validateCutPlan 结果，供审片卡/顶部横幅定位到具体条目。
 * 同一原因已存在于 violations 中时不会重复追加。
 */
export function mergeExportGateViolations(
  validation: PlanValidationSummaryDto,
  rows: readonly CutRowDto[],
): PlanValidationSummaryDto {
  const violations = validation.violations ?? [];
  const issues = collectSeriesExportValidationIssues(rows, violations);
  const missing = issues.filter((issue) =>
    isAnchorValidationIssue(issue) && !violations.some((line) => line.includes(issue.reason)));
  if (missing.length === 0) return validation;
  return {
    ...validation,
    passed: false,
    violations: [...violations, ...missing.map(formatSeriesValidationIssueWithSuggestion)],
  };
}
