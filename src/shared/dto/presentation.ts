/**
 * 展示素材（模板 / 片尾）的行类型。
 *
 * 为什么放在 shared：界面在 `window.muxi.templates.list()` 上读到的是这两张表的原样行，
 * 而 preload 的 tsconfig 以 `src/preload` 为 rootDir（类型 import 也受边界约束，见 SPEC §25.170），
 * 所以行定义只能住在 shared —— 主进程与渲染层各自 import 同一份，不各写一遍。
 */

export type TemplateAssetKind = "image" | "video";
export type OutroAssetKind = "text" | "image" | "video";

/** `presentation_templates` 的一行。`version` / `enabled` 是 SQLite 的 INTEGER，读出来是 number。 */
export interface PresentationTemplateRow {
  id: string;
  project_id: string | null;
  name: string;
  description: string;
  asset_path: string;
  asset_kind: TemplateAssetKind;
  content_tags_json: string;
  definition_json: string;
  variables_json: string;
  display_mode: "persistent";
  version: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

/** `outro_library` 的一行。`asset_path` 可为空（纯文案片尾）。 */
export interface OutroRow {
  id: string;
  project_id: string | null;
  name: string;
  content_text: string;
  asset_path: string | null;
  asset_kind: OutroAssetKind;
  content_tags_json: string;
  version: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}
