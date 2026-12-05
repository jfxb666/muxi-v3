/** 表格生成器的类型声明：脚本是 .mjs（node 直接跑），测试要类型，故在此声明。 */
export interface AcceptanceRow {
  status: string;
  stage: string;
  detail: string;
}

export interface AcceptanceMeta {
  generatedAt: string;
  head: string;
  node: string;
  ffmpeg: string;
}

export interface AcceptanceTable {
  markdown: string;
  totals: { total: number; passed: number; failed: number };
  rows: AcceptanceRow[];
}

export function buildAcceptanceTable(lines: readonly string[], meta: AcceptanceMeta): AcceptanceTable;

export interface AcceptanceDiff {
  added: Array<{ stage: string; status: string }>;
  removed: Array<{ stage: string; status: string }>;
  turnedRed: Array<{ stage: string; status: string }>;
  turnedGreen: Array<{ stage: string; status: string }>;
}

export interface AcceptanceSnapshotMeta {
  generatedAt: string;
  head: string;
  passed: number;
  total: number;
}

export function diffAcceptanceTables(
  previous: ReadonlyArray<{ stage: string; status: string }>,
  current: ReadonlyArray<{ stage: string; status: string }>,
): AcceptanceDiff;

export function renderAcceptanceDiff(diff: AcceptanceDiff, previousMeta: AcceptanceSnapshotMeta | null): string;

/** `npm run acceptance -- --only <子句>` 的参数（§26.125）。 */
export interface AcceptanceArgs {
  only: string | null;
}

export function parseAcceptanceArgs(argv: readonly string[]): AcceptanceArgs;

/** 按子句挑验收行（§26.125）：子集运行只能按「行」筛，`-t` 筛的是用例名。 */
export function filterAcceptanceLines(lines: readonly string[], only: string | null): string[];
