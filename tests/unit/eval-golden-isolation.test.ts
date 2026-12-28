import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sandboxModule = new URL("../../scripts/eval-golden-sandbox.mjs", import.meta.url);
let root: string;
let profile: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-golden-test-"));
  profile = path.join(root, "muxi-v3");
  vi.stubEnv("APPDATA", root);
  vi.stubEnv("MUXI_USER_DATA_DIR", profile);
  vi.stubEnv("MUXI_TEST_DRAFTS_ROOT", path.join(profile, "drafts"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("runs --real with fresh data and drafts even when the environment points at the live profile", async () => {
  const { withGoldenSandbox } = await import(sandboxModule.href);
  let created = "";
  await withGoldenSandbox(["--real"], (dir: string) => {
    created = dir;
    expect(path.dirname(dir)).toBe(fs.realpathSync.native(os.tmpdir()));
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(process.env.MUXI_USER_DATA_DIR).toBe(dir);
    expect(process.env.MUXI_TEST_DRAFTS_ROOT).toBe(path.join(dir, "drafts"));
  });
  expect(created).toBeTruthy();
  expect(fs.existsSync(created)).toBe(false);
  expect(fs.existsSync(profile)).toBe(false);
  expect(process.env.MUXI_USER_DATA_DIR).toBe(profile);
});

it("cleans only the per-run directory under --sandbox-root after a failed analysis", async () => {
  const { withGoldenSandbox } = await import(sandboxModule.href);
  const marker = path.join(root, "keep.txt");
  fs.writeFileSync(marker, "keep");
  await expect(withGoldenSandbox(["--real", "--sandbox-root", root], async (dir: string) => {
    expect(path.dirname(dir)).toBe(fs.realpathSync.native(root));
    fs.mkdirSync(path.join(dir, "analysis-cache"));
    throw new Error("analysis failed");
  })).rejects.toThrow("analysis failed");
  expect(fs.readdirSync(root)).toEqual(["keep.txt"]);
  expect(fs.readFileSync(marker, "utf8")).toBe("keep");
});

it("rejects sandbox roots inside the application profile", async () => {
  const { withGoldenSandbox } = await import(sandboxModule.href);
  const nested = path.join(profile, "data");
  fs.mkdirSync(nested, { recursive: true });
  const run = vi.fn();
  await expect(withGoldenSandbox(["--real", "--sandbox-root", nested], run)).rejects.toThrow(/muxi-v3/);
  expect(run).not.toHaveBeenCalled();
  expect(fs.readdirSync(nested)).toEqual([]);
});
