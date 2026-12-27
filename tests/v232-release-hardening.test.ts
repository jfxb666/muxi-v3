import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadAndLaunchGitHubUpdate } from "../src/main/updater/github-updater";
import { closeAppStore, setStoreDataDirForTests } from "../src/main/storage/app-store";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows may release a SQLite handle shortly after the test finishes.
    }
  }
});

describe("v2.3.2 release hardening", () => {
  it("ships a production CSP without inline scripts", () => {
    const html = fs.readFileSync(path.join(process.cwd(), "src/renderer/index.html"), "utf8");
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self'");
    expect(html).not.toMatch(/<script>\s*\(\(\) =>/);
  });

  it("requires code signing in the release electron-builder profile", () => {
    const config = fs.readFileSync(path.join(process.cwd(), "electron-builder.release.config.cjs"), "utf8");
    expect(config).toContain("forceCodeSigning: true");
  });

  it("refuses to launch an installer when the release has no expected SHA-256", async () => {
    const dataDir = makeTempDir("muxi-v232-updater-");
    setStoreDataDirForTests(dataDir);
    const payload = Buffer.from("MZ-test-installer", "utf8");
    let launched = false;

    await expect(
      downloadAndLaunchGitHubUpdate({
        downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v2.3.2/MUXI-Setup-2.3.2.exe",
        fileName: "MUXI-Setup-2.3.2.exe",
        fetchImpl: async () =>
          new Response(new Uint8Array(payload), {
            status: 200,
            headers: { "content-length": String(payload.byteLength) },
          }),
        launchFile: async () => {
          launched = true;
          return "";
        },
      }),
    ).rejects.toThrow(/SHA-256 校验值缺失/);

    expect(launched).toBe(false);
  });

  it("refuses to launch an installer when the expected SHA-256 is malformed", async () => {
    const dataDir = makeTempDir("muxi-v232-updater-");
    setStoreDataDirForTests(dataDir);
    const payload = Buffer.from("MZ-test-installer", "utf8");
    const validHash = crypto.createHash("sha256").update(payload).digest("hex");
    let launched = false;

    await expect(
      downloadAndLaunchGitHubUpdate({
        downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v2.3.2/MUXI-Setup-2.3.2.exe",
        fileName: "MUXI-Setup-2.3.2.exe",
        expectedSha256: validHash.slice(0, 63) + "z",
        fetchImpl: async () =>
          new Response(new Uint8Array(payload), {
            status: 200,
            headers: { "content-length": String(payload.byteLength) },
          }),
        launchFile: async () => {
          launched = true;
          return "";
        },
      }),
    ).rejects.toThrow(/SHA-256 校验值格式无效/);

    expect(launched).toBe(false);
  });
});
