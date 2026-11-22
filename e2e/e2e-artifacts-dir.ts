// UX v0.2.2 test-artifact isolation helper.
//
// When MUXI_E2E_ARTIFACTS_DIR is set, every screenshot/report written through
// this helper goes into a per-spec subdirectory of that root, so historical
// evidence under docs/ is never overwritten. When it is NOT set, all paths and
// filenames are exactly the pre-existing defaults.
import fs from "node:fs";
import path from "node:path";

const artifactsRoot = process.env.MUXI_E2E_ARTIFACTS_DIR;

/**
 * Resolve the directory a spec's screenshots should be written to.
 * With MUXI_E2E_ARTIFACTS_DIR set: <root>/<spec-name>. Without it the
 * historical default path (usually under docs/) is returned unchanged.
 */
export function resolveScreenshotDir(specName: string, defaultDir: string): string {
  if (!artifactsRoot) return defaultDir;
  const dir = path.join(artifactsRoot, specName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
