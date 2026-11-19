export {};

declare global {
  interface Window {
    muxi: {
      projects: {
        list: () => Promise<import("../../../shared/schemas/ipc").IpcResponse>;
        create: (input: { name: string; rootPath: string }) => Promise<unknown>;
        get: (input: { projectId: string }) => Promise<unknown>;
        rename: (input: { projectId: string; newName: string }) => Promise<unknown>;
        delete: (input: { projectId: string }) => Promise<unknown>;
      };
      assets: {
        import: (input: { projectId: string; filePath: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        remove: (input: { assetId: string }) => Promise<unknown>;
        recheck: (input: { assetId: string }) => Promise<unknown>;
      };
      clips: {
        create: (input: { projectId: string; assetId: string; name?: string; startMs: number; endMs: number }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        updateRange: (input: { clipId: string; startMs: number; endMs: number }) => Promise<unknown>;
        delete: (input: { clipId: string }) => Promise<unknown>;
      };
      render: {
        start: (input: { clipId: string; outputDir?: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        get: (input: { jobId: string }) => Promise<unknown>;
        cancel: (input: { jobId: string }) => Promise<unknown>;
        retry: (input: { jobId: string }) => Promise<unknown>;
      };
      tasks: {
        events: (input: { jobId: string }) => Promise<unknown>;
      };
      system: {
        dbPath: () => Promise<unknown>;
        toolPaths: () => Promise<unknown>;
      };
      providers: {
        list: () => Promise<unknown>;
        create: (input: { displayName: string; baseUrl: string; apiKey: string; defaultModel: string; timeoutMs?: number; maxRetries?: number }) => Promise<unknown>;
        update: (input: { providerId: string; displayName?: string; baseUrl?: string; apiKey?: string; defaultModel?: string }) => Promise<unknown>;
        delete: (input: { providerId: string }) => Promise<unknown>;
        test: (input: { providerId: string }) => Promise<unknown>;
        setRole: (input: { role: string; providerId: string; model: string }) => Promise<unknown>;
        getRole: (input: { role: string }) => Promise<unknown>;
      };
      ai: {
        analyze: (input: { projectId: string; assetId: string; userHint?: string; targetCount?: number }) => Promise<unknown>;
        requestPreview: (input: { userHint?: string }) => Promise<unknown>;
      };
      candidates: {
        list: (input: { projectId: string }) => Promise<unknown>;
        review: (input: { candidateId: string; decision: string; reviewerNote?: string }) => Promise<unknown>;
        updateRange: (input: { clipId: string; startMs: number; endMs: number }) => Promise<unknown>;
        delete: (input: { clipId: string }) => Promise<unknown>;
      };
      batches: {
        create: (input: { projectId: string; name?: string; targetCount: number; minCount: number; maxCount: number; durationMinSec: number; durationMaxSec: number; qualityThreshold: string; dedupeThreshold: number; strategy: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
        estimate: (input: { projectId: string; durationMinSec: number; durationMaxSec: number }) => Promise<unknown>;
        generatePlan: (input: { batchId: string }) => Promise<unknown>;
        variants: (input: { batchId: string }) => Promise<unknown>;
        startRender: (input: { projectId: string; batchId: string; variantId: string; outputDir?: string }) => Promise<unknown>;
      };
      approvals: {
        create: (input: { renderJobId: string; decision: string; reason?: string }) => Promise<unknown>;
        list: (input: { projectId: string }) => Promise<unknown>;
      };
      dialog: {
        selectDirectory: () => Promise<unknown>;
        selectFile: () => Promise<unknown>;
      };
      shell: {
        showItemInFolder: (path: string) => Promise<unknown>;
      };
      appVersion: string;
    };
  }
}
