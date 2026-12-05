/**
 * 工程（project）在界面侧的行类型。
 *
 * 这些类型原来只存在于 `main/services/*` 的匿名返回值里，界面靠 `Promise<unknown>` 自己断言。
 * 现在它们放在 shared：主进程、preload、渲染层引用同一份定义，谁改了列、谁就立刻红。
 * 字段名用数据库的 snake_case——这是既有代码与既有页面在用的形状，改名不是这轮的事。
 */

export interface ProjectRow {
  id: string;
  name: string;
  root_path: string;
  settings_version: number;
  rights_confirmed_at: string | null;
  rights_scope: string;
  created_at: string;
  updated_at: string;
}

export type ProjectRootStatus = "available" | "empty" | "missing" | "not_directory" | "unreadable";

export interface ProjectOverviewRow {
  id: string;
  name: string;
  root_path: string;
  root_status: ProjectRootStatus;
  rights_confirmed_at: string | null;
  updated_at: string;
  asset_count: number;
  assets_ready: number;
  analyzed_count: number;
  pending_candidates: number;
  approved_candidates: number;
  completed_renders: number;
  export_count: number;
  last_export_at: string | null;
}

export type RelocationStatus = "relocatable" | "outside_root" | "no_relative_path";

export interface RelocationEntryRow {
  assetId: string;
  oldPath: string;
  relativePath: string | null;
  status: RelocationStatus;
}

/** 迁移计划：`digest` 是 apply 时用来确认「用户看到的就是要执行的那份」。 */
export interface RelocationPlanRow {
  projectId: string;
  oldRoot: string;
  newRoot: string;
  generatedAt: string;
  digest: string;
  entries: RelocationEntryRow[];
}

export interface RelocationResultRow {
  updated: number;
  skippedConflicts: number;
  missingAfterMove: number;
  outsideRoot: number;
}

/** 内置样例：三样东西一起返回，缺一样说明样例没造全。 */
export interface SampleProjectRow {
  project: ProjectRow;
  asset: import("./asset").AssetRow;
  clips: unknown[];
}
