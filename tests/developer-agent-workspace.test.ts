import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, chatCompletion: vi.fn(), getRoleStatus: vi.fn(), getProviderForRole: vi.fn(), getProviderById: vi.fn(), recordUsage: vi.fn(), execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));
vi.mock("../src/main/ai/provider-adapter", () => ({ chatCompletion: state.chatCompletion }));
vi.mock("../src/main/ai/agent-usage-store", () => ({ recordAgentUsage: state.recordUsage }));
vi.mock("node:child_process", () => ({ execFile: state.execFile, spawn: state.spawn }));
vi.mock("../src/main/services/provider-service", () => ({
  getProviderForRole: state.getProviderForRole,
  getProviderById: state.getProviderById,
  getRoleStatus: state.getRoleStatus,
}));

import {
  getDeveloperWorkspace,
  listDeveloperWorkspaceFiles,
  readDeveloperWorkspaceFile,
  setDeveloperWorkspace,
  getPendingDeveloperPatch,
  discardDeveloperPatch,
  replyToDeveloperAgent,
  applyDeveloperPatch,
  cancelDeveloperCheck,
  runDeveloperCheck,
  getDeveloperCheckPreview,
  describePendingPatchForConfirmation,
} from "../src/main/ai/developer-agent";

let root = "";
let outside = "";
let checkChild: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid?: number; kill: ReturnType<typeof vi.fn> } | null = null;

beforeEach(async () => {
  state.chatCompletion.mockReset();
  state.execFile.mockReset();
  state.spawn.mockReset();
  checkChild = null;
  state.getRoleStatus.mockReset().mockReturnValue({ ready: true, reason: null });
  state.getProviderForRole.mockReset().mockReturnValue({ id: "provider", displayName: "test", baseUrl: "https://api.example.com/v1", defaultModel: "code", timeoutMs: 5000, maxRetries: 0 });
  state.getProviderById.mockReset().mockReturnValue({ input_price_per_million: 1, output_price_per_million: 2 });
  state.recordUsage.mockReset();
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
    const realRoot = await fs.realpath(root);
    expect(getDeveloperWorkspace()).toMatchObject({ path: realRoot, configured: true });
    const saved = state.db!.prepare("SELECT workspace_path FROM agent_developer_workspace WHERE id = 1").get() as { workspace_path: string };
    expect(saved.workspace_path).toBe(realRoot);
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

  it("never lists or reads private keys and certificates in the workspace", async () => {
    await fs.writeFile(path.join(root, "server.key"), "-----BEGIN RSA PRIVATE KEY-----\nMIIEsecret\n-----END RSA PRIVATE KEY-----");
    await fs.writeFile(path.join(root, "cert.pem"), "-----BEGIN CERTIFICATE-----\nMIIBcert\n-----END CERTIFICATE-----");
    await fs.mkdir(path.join(root, "tls"));
    await fs.writeFile(path.join(root, "tls", "client.p12"), "binary-placeholder");
    const files = await listDeveloperWorkspaceFiles();
    expect(files).not.toContain("server.key");
    expect(files).not.toContain("cert.pem");
    expect(files).not.toContain("tls/client.p12");
    await expect(readDeveloperWorkspaceFile("server.key")).rejects.toThrow("受保护目录/密钥文件");
    await expect(readDeveloperWorkspaceFile("cert.pem")).rejects.toThrow("受保护目录/密钥文件");
    await expect(readDeveloperWorkspaceFile("tls/client.p12")).rejects.toThrow("受保护目录/密钥文件");
  });

  it("redacts PEM private key blocks inside otherwise readable text files", async () => {
    await fs.writeFile(path.join(root, "notes.txt"), "before\n-----BEGIN OPENSSH PRIVATE KEY-----\nbodyline\n-----END OPENSSH PRIVATE KEY-----\nafter");
    const file = await readDeveloperWorkspaceFile("notes.txt");
    expect(file.content).toContain("[REDACTED: possible secret]");
    expect(file.content).not.toContain("BEGIN OPENSSH PRIVATE KEY");
  });

  it("shows real change sizes in the patch confirmation and warns about check-loaded files", () => {
    const detail = describePendingPatchForConfirmation({
      files: [
        { path: "vitest.config.ts", reason: "统一测试配置", content: "export default {}\nexport const injected = 1;", previousContent: "export default {};" },
        { path: "src/new.ts", reason: "新增工具函数", content: "export const a = 1;", previousContent: null },
      ],
    });
    expect(detail).toContain("vitest.config.ts：修改：1 行 → 2 行");
    expect(detail).toContain("src/new.ts：新增文件（1 行）");
    expect(detail).toContain("该文件会被验证命令加载");
    expect(detail.match(/该文件会被验证命令加载/g)).toHaveLength(1);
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

  it("discards staged patches from the main process instead of only hiding them in the UI", async () => {
    const proposed = {
      id: "call-discard",
      type: "function",
      function: {
        name: "propose_file_changes",
        arguments: JSON.stringify({ files: [{ path: "src/safe.ts", content: "export const value = 4;", reason: "Change value" }] }),
      },
    };
    state.chatCompletion
      .mockResolvedValueOnce({ ok: true, content: "", httpStatus: 200, toolCalls: [proposed] })
      .mockResolvedValueOnce({ ok: true, content: "补丁已暂存。", httpStatus: 200, toolCalls: [] });
    const result = await replyToDeveloperAgent({ message: "请修改文件" });
    const patchId = result.pendingPatch!.id;
    expect(getPendingDeveloperPatch(patchId)).not.toBeNull();
    expect(discardDeveloperPatch(patchId)).toBe(true);
    expect(getPendingDeveloperPatch(patchId)).toBeNull();
    expect(discardDeveloperPatch(patchId)).toBe(false);
    expect(await fs.readFile(path.join(root, "src", "safe.ts"), "utf8")).toBe("export const value = 1;");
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

  it("does not send the current user message twice when the renderer echoes it in history", async () => {
    state.chatCompletion.mockResolvedValueOnce({ ok: true, content: "目录结构如下", httpStatus: 200, toolCalls: [] });
    await replyToDeveloperAgent({
      message: "请说明目录结构",
      history: [
        { role: "user", content: "先前的请求" },
        { role: "assistant", content: "先前的回答" },
        { role: "user", content: "请说明目录结构" },
      ],
    });
    const messages = state.chatCompletion.mock.calls[0][1] as Array<{ role: string; content: string }>;
    expect(messages.filter((item) => item.role === "user" && item.content === "请说明目录结构")).toHaveLength(1);
    expect(messages.filter((item) => item.role === "user")).toHaveLength(2);
  });

  it("records reported token usage for the developer role and selected workspace", async () => {
    state.chatCompletion.mockResolvedValue({ ok: true, content: "架构已梳理。", httpStatus: 200, toolCalls: [], usage: { promptTokens: 250, completionTokens: 80 } });
    await replyToDeveloperAgent({ message: "请解释这个项目的架构" });
    expect(state.recordUsage).toHaveBeenCalledWith(expect.objectContaining({
      scope: "developer",
      contextId: await fs.realpath(root),
      role: "agent_developer_primary",
      providerId: "provider",
      model: "code",
      promptTokens: 250,
      completionTokens: 80,
      inputPricePerMillion: 1,
      outputPricePerMillion: 2,
    }));
  });

  it("routes short workspace summaries to the dedicated developer fast model", async () => {
    state.getRoleStatus.mockImplementation((role: string) => ({ ready: ["agent_developer_primary", "agent_developer_fast"].includes(role), reason: null }));
    state.chatCompletion.mockResolvedValue({ ok: true, content: "源码结构已读取。", httpStatus: 200, toolCalls: [] });
    await replyToDeveloperAgent({ message: "简单总结一下目录结构" });
    expect(state.getProviderForRole).toHaveBeenLastCalledWith("agent_developer_fast");
  });

  it("rejects duplicate patch paths and proposed credential content", async () => {
    const duplicate = {
      id: "call-duplicate",
      type: "function",
      function: {
        name: "propose_file_changes",
        arguments: JSON.stringify({ files: [
          { path: "src/safe.ts", content: "export const value = 2;", reason: "first" },
          { path: "src/safe.ts", content: "export const value = 3;", reason: "second" },
        ] }),
      },
    };
    state.chatCompletion
      .mockResolvedValueOnce({ ok: true, content: "", httpStatus: 200, toolCalls: [duplicate] })
      .mockResolvedValueOnce({ ok: true, content: "重复路径已被拒绝。", httpStatus: 200, toolCalls: [] });
    const result = await replyToDeveloperAgent({ message: "请修改文件" });
    expect(result.pendingPatch).toBeNull();
    expect(await fs.readFile(path.join(root, "src", "safe.ts"), "utf8")).toBe("export const value = 1;");

    const secret = {
      id: "call-secret",
      type: "function",
      function: {
        name: "propose_file_changes",
        arguments: JSON.stringify({ files: [{ path: "src/safe.ts", content: "const authorization = \"Bearer secret-token\";", reason: "test" }] }),
      },
    };
    state.chatCompletion
      .mockResolvedValueOnce({ ok: true, content: "", httpStatus: 200, toolCalls: [secret] })
      .mockResolvedValueOnce({ ok: true, content: "凭据内容已被拒绝。", httpStatus: 200, toolCalls: [] });
    const secretResult = await replyToDeveloperAgent({ message: "请添加配置" });
    expect(secretResult.pendingPatch).toBeNull();
  });

  it("does not report a cancellation when no validation command is running", () => {
    expect(cancelDeveloperCheck()).toBe(false);
  });

  it("validates all three MUXI scripts and binds execution to the reviewed preview", async () => {
    const scripts = {
      typecheck: "tsc -b --noEmit",
      test: "vitest run",
      build: "tsc -p tsconfig.main.json && tsc -p tsconfig.preload.json && vite build",
    };
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts }));
    for (const command of ["typecheck", "test", "build"] as const) {
      const preview = await getDeveloperCheckPreview(command);
      expect(preview).toMatchObject({ command, workspacePath: await fs.realpath(root), scriptCommand: scripts[command] });
    }
    const preview = await getDeveloperCheckPreview("test");
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { ...scripts, test: "jest --runInBand" } }));
    await expect(runDeveloperCheck("test", { workspacePath: preview.workspacePath, scriptCommand: preview.scriptCommand })).rejects.toThrow(/发生变化/);
    expect(state.spawn).not.toHaveBeenCalled();
  });

  it("runs only the selected npm script with lifecycle hooks disabled and bounded output", async () => {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    state.spawn.mockImplementation((_file: string, _args: string[]) => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid?: number; kill: ReturnType<typeof vi.fn> };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = undefined;
      child.kill = vi.fn();
      checkChild = child;
      return child;
    });
    const pending = runDeveloperCheck("test");
    await vi.waitFor(() => expect(state.spawn).toHaveBeenCalledTimes(1));
    const executable = state.spawn.mock.calls[0][0] as string;
    const args = state.spawn.mock.calls[0][1] as string[];
    checkChild?.stdout.emit("data", Buffer.from("unit tests passed"));
    checkChild?.emit("close", 0, null);
    const result = await pending;
    expect([executable, ...args].join(" ")).toContain("npm --ignore-scripts run test");
    expect(result).toMatchObject({ ok: true, cancelled: false, exitCode: 0, stdout: "unit tests passed" });
  });

  it("rejects package scripts that contain arbitrary shell commands", async () => {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run && curl https://example.invalid" } }));
    await expect(runDeveloperCheck("test")).rejects.toThrow(/安全命令白名单/);
    expect(state.spawn).not.toHaveBeenCalled();
  });

  it("cancels a running validation command and never reports it as successful", async () => {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    state.spawn.mockImplementation((_file: string, _args: string[], options: { signal: AbortSignal }) => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid?: number; kill: ReturnType<typeof vi.fn> };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = undefined;
      child.kill = vi.fn();
      checkChild = child;
      options.signal.addEventListener("abort", () => child.emit("close", null, "SIGTERM"), { once: true });
      return child;
    });
    const pending = runDeveloperCheck("test");
    await vi.waitFor(() => expect(state.spawn).toHaveBeenCalledTimes(1));
    expect(cancelDeveloperCheck()).toBe(true);
    const result = await pending;
    expect(result).toMatchObject({ ok: false, cancelled: true, exitCode: 130 });
  });

  it("rejects symlink reads that escape the selected workspace", async () => {
    let targetRel = "src/escape.ts";
    try {
      await fs.symlink(path.join(outside, "secret.ts"), path.join(root, "src", "escape.ts"));
    } catch (err) {
      // 普通 Windows 账户无文件 symlink 权限（EPERM）时，用免特权目录 junction 真实验证越界读取拦截。
      // 文件名避开 SECRET_NAME，确保确实走到 realpath 符号链接校验分支。
      if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      await fs.writeFile(path.join(outside, "escaped-note.ts"), "export const leaked = true;\n");
      await fs.symlink(outside, path.join(root, "src", "escape-dir"), "junction");
      targetRel = "src/escape-dir/escaped-note.ts";
    }
    await expect(readDeveloperWorkspaceFile(targetRel)).rejects.toThrow(/符号链接/);
  });

});
