import { Archive, Download, FolderOpen, RefreshCw, ShieldCheck } from "lucide-react";

export interface SettingsProjectOption {
  id: string;
  name: string;
}

export interface SettingsBackupPreviewData {
  valid: boolean;
  projectName: string;
  counts: Record<string, number>;
  hasMedia: boolean;
  totalBytes: number;
  warning?: string;
  manifest: { createdAt: string; includeMedia: boolean };
}

export interface SettingsDiagnosticsInfoData {
  generatedAt: string;
  appVersion: string;
  platform: string;
  schemaVersion: number;
  failedJobs: number;
  tableCounts: Record<string, number>;
  tools: {
    ffmpeg: { available: boolean; version: string | null };
    ffprobe: { available: boolean; version: string | null };
    whisper: { available: boolean; version: string | null };
  };
  logFiles: Array<{ name: string; bytes: number }>;
  warnings: string[];
  included: string[];
  excluded: string[];
}

export interface SettingsBackupTabProps {
  projects: SettingsProjectOption[];
  selectedProjectId: string;
  setSelectedProjectId: (value: string) => void;
  backupDir: string;
  setBackupDir: (value: string) => void;
  includeMedia: boolean;
  setIncludeMedia: (value: boolean) => void;
  backupPath: string;
  setBackupPath: (value: string) => void;
  backupPreview: SettingsBackupPreviewData | null;
  setBackupPreview: (value: SettingsBackupPreviewData | null) => void;
  restoreDir: string;
  setRestoreDir: (value: string) => void;
  diagnostics: SettingsDiagnosticsInfoData | null;
  diagnosticsDir: string;
  setDiagnosticsDir: (value: string) => void;
  operation: string | null;
  chooseDirectory: (setter: (value: string) => void) => void;
  handleCreateBackup: () => void;
  handlePreviewBackup: () => void;
  handleRestoreBackup: () => void;
  loadDiagnostics: () => void;
  handleExportDiagnostics: () => void;
  formatBytes: (bytes: number) => string;
}

/** 设置页：备份、校验恢复与诊断包标签页。 */
export function SettingsBackupTab({
  projects,
  selectedProjectId,
  setSelectedProjectId,
  backupDir,
  setBackupDir,
  includeMedia,
  setIncludeMedia,
  backupPath,
  setBackupPath,
  backupPreview,
  setBackupPreview,
  restoreDir,
  setRestoreDir,
  diagnostics,
  diagnosticsDir,
  setDiagnosticsDir,
  operation,
  chooseDirectory,
  handleCreateBackup,
  handlePreviewBackup,
  handleRestoreBackup,
  loadDiagnostics,
  handleExportDiagnostics,
  formatBytes,
}: SettingsBackupTabProps) {
  return (
    <div className="space-y-4">
      <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-medium flex items-center gap-2"><Archive size={15} /> 项目备份</h2>
          <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>备份包含数据库记录、审核与任务历史</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>项目</label>
            <select
              className="w-full px-3 py-2 rounded text-sm"
              value={selectedProjectId}
              onChange={(event) => setSelectedProjectId(event.target.value)}
              style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
            >
              {projects.length === 0 && <option value="">暂无项目</option>}
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>备份输出目录</label>
            <div className="flex gap-1">
              <input
                className="flex-1 min-w-0 px-3 py-2 rounded text-xs"
                value={backupDir}
                onChange={(event) => setBackupDir(event.target.value)}
                placeholder="留空使用默认备份目录"
                style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
              />
              <button
                className="px-2 rounded"
                title="选择目录"
                onClick={() => chooseDirectory(setBackupDir)}
                style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
              >
                <FolderOpen size={14} />
              </button>
            </div>
          </div>
        </div>
        <label className="flex items-center gap-2 mt-3 text-xs" style={{ color: "var(--color-text-muted)" }}>
          <input type="checkbox" checked={includeMedia} onChange={(event) => setIncludeMedia(event.target.checked)} />
          同时打包原始素材与证据关键帧（体积更大，恢复后可独立打开）
        </label>
        <div className="flex gap-2 mt-3">
          <button
            className="px-3 py-1.5 rounded text-sm text-white"
            disabled={operation === "backup"}
            onClick={handleCreateBackup}
            style={{ background: "var(--color-primary-strong)" }}
          >
            {operation === "backup" ? "备份中…" : "创建备份"}
          </button>
        </div>
        {backupPath && (
          <div className="mt-3 p-3 rounded text-xs break-all" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
            最近备份：{backupPath}
          </div>
        )}
      </section>

      <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
        <h2 className="font-medium mb-3 flex items-center gap-2"><RefreshCw size={15} /> 校验与恢复</h2>
        <div>
          <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>备份目录</label>
          <div className="flex gap-1">
            <input
              className="flex-1 min-w-0 px-3 py-2 rounded text-xs"
              value={backupPath}
              onChange={(event) => { setBackupPath(event.target.value); setBackupPreview(null); }}
              placeholder="选择包含 manifest.json 的备份目录"
              style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
            />
            <button
              className="px-2 rounded"
              title="选择备份目录"
              onClick={() => chooseDirectory((value) => { setBackupPath(value); setBackupPreview(null); })}
              style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
            >
              <FolderOpen size={14} />
            </button>
            <button
              className="px-3 py-1 rounded text-xs"
              disabled={operation === "preview"}
              onClick={handlePreviewBackup}
              style={{ border: "1px solid var(--color-border)", color: "var(--color-text)" }}
            >
              {operation === "preview" ? "校验中…" : "校验"}
            </button>
          </div>
        </div>
        {backupPreview && (
          <div className="mt-3 p-3 rounded text-xs space-y-1" style={{ background: "var(--color-surface-raised)" }}>
            <div className={backupPreview.valid ? "" : "font-medium"} style={{ color: backupPreview.valid ? "var(--color-mint)" : "var(--color-error)" }}>
              {backupPreview.valid ? "校验通过" : backupPreview.warning}
            </div>
            <div style={{ color: "var(--color-text-muted)" }}>
              {backupPreview.projectName} · {formatBytes(backupPreview.totalBytes)} · {backupPreview.hasMedia ? "含媒体" : "仅元数据"}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1" style={{ color: "var(--color-text-muted)" }}>
              <span>素材 {backupPreview.counts.assets ?? 0}</span>
              <span>候选 {backupPreview.counts.candidates ?? 0}</span>
              <span>证据 {backupPreview.counts.evidence ?? 0}</span>
              <span>批次 {backupPreview.counts.batches ?? 0}</span>
              <span>任务 {backupPreview.counts.renderJobs ?? 0}</span>
            </div>
          </div>
        )}
        <div className="mt-3">
          <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>恢复到新目录</label>
          <div className="flex gap-1">
            <input
              className="flex-1 min-w-0 px-3 py-2 rounded text-xs"
              value={restoreDir}
              onChange={(event) => setRestoreDir(event.target.value)}
              placeholder="留空使用默认恢复目录"
              style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
            />
            <button
              className="px-2 rounded"
              title="选择恢复目录"
              onClick={() => chooseDirectory(setRestoreDir)}
              style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
            >
              <FolderOpen size={14} />
            </button>
          </div>
        </div>
        <button
          className="mt-3 px-3 py-1.5 rounded text-sm text-white"
          disabled={!backupPreview?.valid || operation === "restore"}
          onClick={handleRestoreBackup}
          style={{ background: backupPreview?.valid ? "var(--color-primary-strong)" : "var(--color-border)" }}
        >
          {operation === "restore" ? "恢复中…" : "恢复为新项目"}
        </button>
        <p className="mt-2 text-xs" style={{ color: "var(--color-text-muted)" }}>
          恢复不会覆盖现有项目；未完成渲染任务会标为可重试失败，并清空断点与暂停状态。
        </p>
      </section>

      <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-medium flex items-center gap-2"><ShieldCheck size={15} /> 诊断包</h2>
          <button
            className="text-xs px-2 py-1 rounded flex items-center gap-1"
            onClick={loadDiagnostics}
            style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
          >
            <RefreshCw size={12} /> 刷新
          </button>
        </div>
        {diagnostics ? (
          <div className="text-xs space-y-2">
            <div className="grid grid-cols-2 gap-2" style={{ color: "var(--color-text-muted)" }}>
              <span>版本 {diagnostics.appVersion} · schema v{diagnostics.schemaVersion}</span>
              <span>{diagnostics.platform}</span>
              <span>失败任务 {diagnostics.failedJobs}</span>
              <span>日志 {diagnostics.logFiles.length} 个</span>
              <span>FFmpeg {diagnostics.tools.ffmpeg.available ? "可用" : "不可用"}</span>
              <span>FFprobe {diagnostics.tools.ffprobe.available ? "可用" : "不可用"}</span>
              <span>本地 ASR {diagnostics.tools.whisper.available ? "可用" : "不可用"}</span>
            </div>
            <div className="p-2 rounded" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
              <div className="mb-1" style={{ color: "var(--color-text)" }}>包含</div>
              <div>{diagnostics.included.join(" · ")}</div>
              <div className="mt-2 mb-1" style={{ color: "var(--color-text)" }}>默认排除</div>
              <div>{diagnostics.excluded.join(" · ")}</div>
            </div>
            {(diagnostics.warnings ?? []).length > 0 && (
              <div className="p-2 rounded space-y-1" style={{ background: "var(--color-surface-raised)", color: "var(--color-error)" }}>
                <div className="font-medium">注意</div>
                {(diagnostics.warnings ?? []).map((warning, index) => (
                  <div key={index}>{warning}</div>
                ))}
              </div>
            )}
          </div>
        ) : <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>加载中…</div>}
        <div className="flex gap-1 mt-3">
          <input
            className="flex-1 min-w-0 px-3 py-2 rounded text-xs"
            value={diagnosticsDir}
            onChange={(event) => setDiagnosticsDir(event.target.value)}
            placeholder="选择诊断包输出目录"
            style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
          />
          <button
            className="px-2 rounded"
            title="选择目录"
            onClick={() => chooseDirectory(setDiagnosticsDir)}
            style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
          >
            <FolderOpen size={14} />
          </button>
          <button
            className="px-3 rounded text-xs text-white flex items-center gap-1"
            disabled={operation === "diagnostics"}
            onClick={handleExportDiagnostics}
            style={{ background: "var(--color-primary-strong)" }}
          >
            <Download size={13} /> {operation === "diagnostics" ? "导出中…" : "导出"}
          </button>
        </div>
      </section>
    </div>
  );
}
