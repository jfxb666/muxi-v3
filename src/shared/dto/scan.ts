/**
 * 扫描任务行的形状（§25.170）。
 *
 * 定义放在 `shared` 而不是 `main/services/scan-service.ts`，因为有三个消费方：
 * 主进程服务（写库读库）、preload（转成 IPC 返回值）、渲染层（轮询状态）。
 *
 * preload 的 tsconfig 以 `src/preload` 为 rootDir，`import type` 指向 `src/main` 会让构建直接
 * 报 `TS6059: File ... is not under rootDir`——类型不在运行时存在，但编译边界依然是真的。
 */
export interface ScanRunRow {
  id: string;
  project_id: string;
  root_path: string;
  status: string;
  mode: string;
  cancel_requested: number;
  discovered_count: number;
  imported_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  processed_count: number;
  current_path: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}
