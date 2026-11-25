import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));
vi.mock("../src/main/ai/provider-adapter", () => ({ chatCompletion: vi.fn() }));
vi.mock("../src/main/services/provider-service", () => ({
  getProviderForRole: vi.fn(),
  getRoleStatus: vi.fn(),
}));

import {
  getDeveloperWorkspace,
  listDeveloperWorkspaceFiles,
  readDeveloperWorkspaceFile,
  setDeveloperWorkspace,
} from "../src/main/ai/developer-agent";

let root = "";
let outside = "";

beforeEach(async () => {
  state.db = new DatabaseSync(":memory:");
  runMigrations(state.db);
  root = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-agent-workspace-"));
  outside = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-agent-outside-"));
  await fs.mkdir(path.join(root, "src"));
  await fs.mkdir(path.join(root, "node_modules"));
  await fs.writeFile(path.join(root, "src", "index.ts"), 'export const apiKey = "sk-example-secret";\nexport const value = 1;');
  await fs.writeFile(path.join(root, ".env"), "API_KEY=do-not-read");
  await fs.writeFile(path.join(root, "node_modules", "ignored.js"), "ignored");
  await fs.writeFile(path.join(outside, "secret.ts"), "outside");
  await setDeveloperWorkspace(root);
});

afterEach(async () => {
  state.db?.close();
  state.db = null;
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

describe("developer agent workspace boundary", () => {
  it("lists only ordinary workspace source files and remembers the selected folder", async () => {
    expect(await listDeveloperWorkspaceFiles()).toContain("src/index.ts");
    expect(await listDeveloperWorkspaceFiles()).not.toContain(".env");
    expect(await listDeveloperWorkspaceFiles()).not.toContain("node_modules/ignored.js");
    expect(getDeveloperWorkspace()).toMatchObject({ path: root, configured: true });
    const saved = state.db!.prepare("SELECT workspace_path FROM agent_developer_workspace WHERE id = 1").get() as { workspace_path: string };
    expect(saved.workspace_path).toBe(root);
  });

  it("redacts credential-like source lines before exposing content to the model", async () => {
    const file = await readDeveloperWorkspaceFile("src/index.ts");
    expect(file.content).toContain("[REDACTED: possible secret]");
    expect(file.content).toContain("export const value = 1");
    expect(file.content).not.toContain("sk-example-secret");
  });

  it("rejects traversal, secret files and paths outside the selected workspace", async () => {
    await expect(readDeveloperWorkspaceFile("../muxi-agent-outside/secret.ts")).rejects.toThrow();
    await expect(readDeveloperWorkspaceFile(".env")).rejects.toThrow();
    await expect(readDeveloperWorkspaceFile(path.join(outside, "secret.ts"))).rejects.toThrow();
  });
});
