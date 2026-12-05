/**
 * 备份与诊断包的出参类型。
 *
 * 这两组返回的不是「表行」，而是服务层组装出来的结构体，形状定义原本只在
 * `backup-service.ts` / `diagnostics-service.ts` 里。界面侧过去用 `Promise<unknown>` 兜着，
 * 于是「恢复成功返回了什么」「诊断包导出的文件夹在哪」都靠读实现才知道。
 *
 * 放在 shared 之后，服务层保持自己的名字并断言等价（见 `tests/renderer-dto-coverage.test.ts`），
 * 界面与主进程看到的是同一份结构。
 */

export interface BackupManifestRow {
  formatVersion: number;
  appVersion: string;
  createdAt: string;
  projectId: string;
  projectName: string;
  includeMedia: boolean;
  counts: Record<string, number>;
  snapshotSha256: string;
}

/** `muxi:backup:create` —— 写到磁盘后的结果。 */
export interface BackupCreateResult {
  backupPath: string;
  manifest: BackupManifestRow;
}

/** `muxi:backup:preview` —— 只读校验结果，`valid: false` 时 `warning` 说明原因。 */
export interface BackupPreviewRow {
  valid: boolean;
  manifest: BackupManifestRow;
  projectName: string;
  counts: Record<string, number>;
  hasMedia: boolean;
  totalBytes: number;
  warning?: string;
}

/** `muxi:backup:restore` —— 恢复出来的新工程标识与计数。 */
export interface BackupRestoreResult {
  projectId: string;
  projectName: string;
  rootPath: string;
  counts: Record<string, number>;
}

export interface ToolDiagnosticRow {
  available: boolean;
  version: string | null;
}

/** `muxi:diagnostics:info` —— 界面「诊断信息」面板的数据源。 */
export interface DiagnosticsInfoRow {
  generatedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  runtime: Record<string, string>;
  schemaVersion: number;
  tableCounts: Record<string, number>;
  failedJobs: number;
  tools: { ffmpeg: ToolDiagnosticRow; ffprobe: ToolDiagnosticRow; whisper: ToolDiagnosticRow };
  logFiles: Array<{ name: string; bytes: number }>;
  warnings: string[];
  included: string[];
  excluded: string[];
}

/** `muxi:diagnostics:export` —— 导出目录、内嵌的诊断信息与文件清单。 */
export interface DiagnosticsExportRow {
  folderPath: string;
  info: DiagnosticsInfoRow;
  files: string[];
}
