import fs from "node:fs";
import path from "node:path";

/**
 * 递归算一个目录占多少（§26.71）。
 *
 * 草稿目录里有大量几百 KB 的 json 缓存，几万文件时同步遍历会让自检卡住——所以有两条硬上限：
 * 最多看 `maxFiles` 个文件、最多进 `maxDirs` 个目录。超了就返回 `truncated: true`，
 * 让调用方说「至少这么多」，而不是给一个假装完整的数字。
 */
export interface DirectorySize {
  bytes: number;
  files: number;
  truncated: boolean;
}

export function directorySize(dirPath: string, options: { maxFiles?: number; maxDirs?: number } = {}): DirectorySize {
  const maxFiles = options.maxFiles ?? 5000;
  const maxDirs = options.maxDirs ?? 500;
  let bytes = 0;
  let files = 0;
  let dirs = 0;
  let truncated = false;
  const walk = (current: string) => {
    if (truncated) return;
    dirs += 1;
    if (dirs > maxDirs) {
      truncated = true;
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (!entry.isFile()) continue; // 符号链接/设备文件不计，避免跨设备递归
      files += 1;
      if (files > maxFiles) {
        truncated = true;
        return;
      }
      try {
        bytes += fs.statSync(child).size;
      } catch {
        // 读不到大小的文件按 0 计：宁可低估，不要编一个数
      }
    }
  };
  walk(dirPath);
  return { bytes, files, truncated };
}

export { formatBytes } from "../../shared/bytes";
