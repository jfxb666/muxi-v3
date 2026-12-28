import fs from "node:fs";
import path from "node:path";

const pending = new Map<string, Promise<unknown>>();

/** A failed export releases its destination just like a successful one. */
export async function withExportTarget<T>(filePath: string, run: (destination: string) => Promise<T>): Promise<T> {
  const resolved = path.resolve(filePath);
  const destination = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const previous = pending.get(destination) ?? Promise.resolve();
  const start = () => run(destination);
  const current = previous.then(start, start);
  pending.set(destination, current);
  try {
    return await current;
  } finally {
    if (pending.get(destination) === current) pending.delete(destination);
  }
}

/** Match the analysis cache's file metadata approach without reading entire source videos. */
export function exportSourceStats(files: Iterable<string | null | undefined>) {
  return [...new Set(files)].map((file) => {
    const stat = file ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
    return [file, stat?.size, stat?.mtimeMs, stat?.ctimeMs];
  });
}
