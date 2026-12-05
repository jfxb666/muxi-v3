// 类型声明：脚本是 .mjs，测试要 import 它，否则 TS7016（implicit any）。
export interface PendingItem {
  index: number;
  title: string;
}

export interface StageRow {
  stage: string;
  status: string;
}

export interface ChannelCounts {
  total: number;
  delivery: number;
}

export interface AcceptanceSummary {
  generatedAt: string | null;
  head: string | null;
  passed: number;
  total: number;
}

export interface OnePagerInput {
  generatedAt: string;
  head: string;
  pending: PendingItem[];
  stages: StageRow[];
  channels: ChannelCounts;
  acceptance: AcceptanceSummary | null;
  draftsDirVerdict: string | null;
}

export function extractPendingItems(spec: string): PendingItem[];
export function extractStageRows(spec: string): StageRow[];
export function countChannels(deliverySource: string, ...otherSources: string[]): ChannelCounts;
export function acceptanceSummary(table: unknown): AcceptanceSummary | null;
export function stripVolatile(text: string): string;
export function compareStatus(committed: string, fresh: string): { same: boolean; reason: string | null };
export function renderOnePager(input: OnePagerInput): string;
