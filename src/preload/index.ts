import { contextBridge, ipcRenderer } from "electron";

type IpcResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

function invoke<T>(channel: string, payload?: unknown): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, payload);
}

const api = {
  projects: {
    list: () => invoke("muxi:projects:list"),
    create: (input: { name: string; rootPath: string }) => invoke("muxi:projects:create", input),
    get: (input: { projectId: string }) => invoke("muxi:projects:get", input),
    rename: (input: { projectId: string; newName: string }) => invoke("muxi:projects:rename", input),
    delete: (input: { projectId: string }) => invoke("muxi:projects:delete", input),
  },
  assets: {
    import: (input: { projectId: string; filePath: string }) => invoke("muxi:assets:import", input),
    list: (input: { projectId: string }) => invoke("muxi:assets:list", input),
    remove: (input: { assetId: string }) => invoke("muxi:assets:remove", input),
    recheck: (input: { assetId: string }) => invoke("muxi:assets:recheck", input),
  },
  clips: {
    create: (input: { projectId: string; assetId: string; name?: string; startMs: number; endMs: number }) =>
      invoke("muxi:clips:create", input),
    list: (input: { projectId: string }) => invoke("muxi:clips:list", input),
    updateRange: (input: { clipId: string; startMs: number; endMs: number }) => invoke("muxi:clips:updateRange", input),
    delete: (input: { clipId: string }) => invoke("muxi:clips:delete", input),
  },
  render: {
    start: (input: { clipId: string; outputDir?: string }) => invoke("muxi:render:start", input),
    list: (input: { projectId: string }) => invoke("muxi:render:list", input),
    get: (input: { jobId: string }) => invoke("muxi:render:get", input),
    cancel: (input: { jobId: string }) => invoke("muxi:render:cancel", input),
    retry: (input: { jobId: string }) => invoke("muxi:render:retry", input),
  },
  tasks: {
    events: (input: { jobId: string }) => invoke("muxi:tasks:events", input),
  },
  system: {
    dbPath: () => invoke("muxi:system:dbPath"),
    toolPaths: () => invoke("muxi:system:toolPaths"),
  },
  providers: {
    list: () => invoke("muxi:providers:list"),
    create: (input: { displayName: string; baseUrl: string; apiKey: string; defaultModel: string; timeoutMs?: number; maxRetries?: number }) => invoke("muxi:providers:create", input),
    update: (input: { providerId: string; displayName?: string; baseUrl?: string; apiKey?: string; defaultModel?: string }) => invoke("muxi:providers:update", input),
    delete: (input: { providerId: string }) => invoke("muxi:providers:delete", input),
    test: (input: { providerId: string }) => invoke("muxi:providers:test", input),
    setRole: (input: { role: string; providerId: string; model: string }) => invoke("muxi:providers:setRole", input),
    getRole: (input: { role: string }) => invoke("muxi:providers:getRole", input),
  },
  ai: {
    analyze: (input: { projectId: string; assetId: string; userHint?: string; targetCount?: number }) => invoke("muxi:ai:analyze", input),
    requestPreview: (input: { userHint?: string }) => invoke("muxi:ai:requestPreview", input),
  },
  candidates: {
    list: (input: { projectId: string }) => invoke("muxi:candidates:list", input),
    review: (input: { candidateId: string; decision: string; reviewerNote?: string }) => invoke("muxi:candidates:review", input),
    updateRange: (input: { clipId: string; startMs: number; endMs: number }) => invoke("muxi:candidates:updateRange", input),
    delete: (input: { clipId: string }) => invoke("muxi:candidates:delete", input),
  },
  batches: {
    create: (input: { projectId: string; name?: string; targetCount: number; minCount: number; maxCount: number; durationMinSec: number; durationMaxSec: number; qualityThreshold: string; dedupeThreshold: number; strategy: string }) => invoke("muxi:batches:create", input),
    list: (input: { projectId: string }) => invoke("muxi:batches:list", input),
    estimate: (input: { projectId: string; durationMinSec: number; durationMaxSec: number }) => invoke("muxi:batches:estimate", input),
    generatePlan: (input: { batchId: string }) => invoke("muxi:batches:generatePlan", input),
    variants: (input: { batchId: string }) => invoke("muxi:batches:variants", input),
    startRender: (input: { projectId: string; batchId: string; variantId: string; outputDir?: string }) => invoke("muxi:batches:startRender", input),
  },
  approvals: {
    create: (input: { renderJobId: string; decision: string; reason?: string }) => invoke("muxi:approvals:create", input),
    list: (input: { projectId: string }) => invoke("muxi:approvals:list", input),
  },
  dialog: {
    selectDirectory: () => invoke<string | null>("muxi:dialog:selectDirectory"),
    selectFile: () => invoke<string | null>("muxi:dialog:selectFile"),
  },
  shell: {
    showItemInFolder: (path: string) => invoke("muxi:shell:showItemInFolder", path),
  },
  appVersion: "0.1.0",
};

contextBridge.exposeInMainWorld("muxi", api);

export type MuxiApi = typeof api;
