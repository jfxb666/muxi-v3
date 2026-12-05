/**
 * 素材（asset）在界面侧的行类型。
 *
 * `has_audio` 是 0/1 而不是 boolean——数据库就是整数，这一轮只做类型搬迁，不改语义。
 * `availability_status` 是自由文本（含 `probe_failed`、`missing` 等状态），
 * 所以这里是 string 而不是联合类型：把它收窄需要先把所有写入点核对一遍，属于下一轮。
 */
export interface AssetRow {
  id: string;
  project_id: string;
  source_path: string;
  content_hash: string | null;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  has_audio: number;
  file_size_bytes: number | null;
  availability_status: string;
  rights_note: string | null;
  probe_error: string | null;
  thumbnail_path: string | null;
  source_mtime_ms: number | null;
  last_scanned_at: string | null;
  scan_run_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssetImportRow {
  asset: AssetRow;
  created: boolean;
  updated: boolean;
  skipped: boolean;
  duplicateCandidates: string[];
}

export interface AssetListRow extends AssetRow {
  analysis_status: string | null;
  analysis_error: string | null;
  pending_candidates: number;
  approved_candidates: number;
}
