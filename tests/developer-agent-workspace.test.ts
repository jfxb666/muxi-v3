import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, chatCompletion: vi.fn(), getRoleStatus: vi.fn(), getProviderForRole: vi.fn() }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));
vi.mock("../src/main/ai/provider-adapter", () => ({ chatCompletion: state.chatCompletion }));
vi.mock("../src/main/services/provider-service", () => ({
  getProviderForRole: state.getProviderForRole,
  getRoleStatus: state.getRoleStatus,
}));

import {
  getDeveloperWorkspace,
  listDeveloperWorkspaceFiles,
  readDeveloperWorkspaceFile,
  setDeveloperWorkspace,
  getPendingDeveloperPatch,
  replyToDeveloperAgent,
  applyDeveloperPatch,
} from "../src/main/ai/developer-agent";

let root = "";
let outside = "";

beforeEach(async () => {
  state.chatCompletion.mockReset();
  state.getRoleStatus.mockReset().mockReturnValue({ ready: true, reason: null });
  state.getProviderForRole.mockReset().mockReturnValue({ id: "provider", displayName: "test", baseUrl: "https://api.example.com/v1", defaultModel: "code", timeoutMs: 5000, maxRetries: 0 });
  state.db = new DatabaseSync(":memory:");
  runMigrations(state.db);
  root = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-agent-workspace-"));
  outside = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-agent-outside-"));
  await fs.mkdir(path.join(root, "src"));
  await fs.mkdir(path.join(root, "node_modules"));
  await fs.writeFile(path.join(root, "src", "index.ts"), 'export const apiKey = "sk-example-secret";\nexport const value = 1;');
  await fs.writeFile(path.join(root, "src", "safe.ts"), "export const value = 1;");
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

  it("stages model-proposed file changes without writing until explicit approval", async () => {
    const proposed = {
      id: "call-propose",
      type: "function",
      function: {
        name: "propose_file_changes",
        arguments: JSON.stringify({ files: [{ path: "src/safe.ts", content: "export const value = 2;", reason: "Fix value" }] }),
      },
    };
    state.chatCompletion
      .mockResolvedValueOnce({ ok: true, content: "", httpStatus: 200, toolCalls: [proposed] })
      .mockResolvedValueOnce({ ok: true, content: "已准备补丁，尚未写入。", httpStatus: 200, toolCalls: [] });
    const result = await replyToDeveloperAgent({ message: "请修改 value" });
    expect(result.pendingPatch?.id).toBeTruthy();
    expect(await fs.readFile(path.join(root, "src", "safe.ts"), "utf8")).toContain("value = 1");
    const staged = getPendingDeveloperPatch(result.pendingPatch!.id);
    expect(staged?.files[0].previousContent).toContain("value = 1");
    const applied = await applyDeveloperPatch(result.pendingPatch!.id);
    expect(applied.applied).toEqual(["src/safe.ts"]);
    expect(await fs.readFile(path.join(root, "src", "safe.ts"), "utf8")).toBe("export const value = 2;");
  });

  it("refuses to overwrite a file changed after the patch was staged", async () => {
    const proposed = {
      id: "call-stale",
      type: "function",
      function: {
        name: "propose_file_changes",
        arguments: JSON.stringify({ files: [{ path: "src/safe.ts", content: "export const value = 3;", reason: "Update value" }] }),
      },
    };
    state.chatCompletion
      .mockResolvedValueOnce({ ok: true, content: "", httpStatus: 200, toolCalls: [proposed] })
      .mockResolvedValueOnce({ ok: true, content: "补丁已暂存。", httpStatus: 200, toolCalls: [] });
    const result = await replyToDeveloperAgent({ message: "请修改 value" });
    await fs.writeFile(path.join(root, "src", "safe.ts"), "export const value = 99;");
    await expect(applyDeveloperPatch(result.pendingPatch!.id)).rejects.toThrow(/发生变化/);
    expect(await fs.readFile(path.join(root, "src", "safe.ts"), "utf8")).toBe("export const value = 99;");
  });

  it("uses the primary model for architecture questions and the code model for implementation tasks", async () => {
    state.getRoleStatus.mockImplementation((role: string) => ({ ready: role === "agent_developer_primary" || role === "agent_developer_code", reason: null }));
    state.chatCompletion.mockResolvedValue({ ok: true, content: "已分析。", httpStatus: 200, toolCalls: [] });
    await replyToDeveloperAgent({ message: "请解释这个项目的架构" });
    expect(state.getProviderForRole).toHaveBeenLastCalledWith("agent_developer_primary");
    await replyToDeveloperAgent({ message: "请修复这个模块并补充测试" });
    expect(state.getProviderForRole).toHaveBeenLastCalledWith("agent_developer_code");
  });

});
