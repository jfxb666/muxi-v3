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
