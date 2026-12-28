import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export async function withGoldenSandbox(argv, run) {
  const flag = argv.indexOf("--sandbox-root");
  const requested = flag < 0 ? os.tmpdir() : argv[flag + 1];
  if (!requested || requested.startsWith("--")) throw new Error("--sandbox-root requires a directory");
  // Canonicalize existing parents (including Windows junctions) before creating anything.
  const root = fs.realpathSync.native(requested);
  if (process.env.APPDATA && fs.existsSync(process.env.APPDATA)) {
    const profile = path.join(fs.realpathSync.native(process.env.APPDATA), "muxi-v3");
    const relative = path.relative(profile, root);
    if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      throw new Error("Golden sandbox cannot be inside the muxi-v3 user profile");
    }
  }
  const dir = fs.mkdtempSync(path.join(root, "muxi-golden-"));
  const { MUXI_USER_DATA_DIR, MUXI_TEST_DRAFTS_ROOT } = process.env;
  try {
    process.env.MUXI_USER_DATA_DIR = dir;
    process.env.MUXI_TEST_DRAFTS_ROOT = path.join(dir, "drafts");
    return await run(dir);
  } finally {
    for (const [key, value] of Object.entries({ MUXI_USER_DATA_DIR, MUXI_TEST_DRAFTS_ROOT })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
