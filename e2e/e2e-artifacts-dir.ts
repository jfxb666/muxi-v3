// UX test-artifact isolation helper.
//
// 默认将 e2e 截图统一写入受 gitignore 忽略的 test-results/e2e-screenshots/<specName>，
// 彻底避免运行 e2e 污染 docs/ 版本控制目录（AGENTS.md §7）。
// 如显式设置 MUXI_E2E_ARTIFACTS_DIR，则写入 <MUXI_E2E_ARTIFACTS_DIR>/<specName>。
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "..");
const defaultArtifactsRoot = path.join(repoRoot, "test-results", "e2e-screenshots");

export function resolveScreenshotDir(specName: string, _legacyDefaultDir: string): string {
  const rootDir = process.env.MUXI_E2E_ARTIFACTS_DIR || defaultArtifactsRoot;
  const dir = path.join(rootDir, specName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
