import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  hasSecret: vi.fn(),
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

vi.mock("../src/main/services/secret-store", () => ({
  setSecret: vi.fn(),
  getSecret: vi.fn(),
  hasSecret: state.hasSecret,
  deleteSecret: vi.fn(),
}));

import { getRoleStatus, setProviderRole } from "../src/main/services/provider-service";

const PROVIDER_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  state.db = new DatabaseSync(":memory:");
  runMigrations(state.db);
  state.db.prepare(
    `INSERT INTO providers (id, display_name, base_url, default_model, enabled)
     VALUES (?, '剧情模型', 'https://api.example.com/v1', 'gpt-test', 1)`
  ).run(PROVIDER_ID);
  setProviderRole("story_analysis", PROVIDER_ID, "gpt-role");
  state.hasSecret.mockReset();
  state.hasSecret.mockReturnValue(true);
});

afterEach(() => {
  state.db?.close();
  state.db = null;
});

describe("role readiness", () => {
  it("reports a configured, enabled provider with a stored key as ready", () => {
    const status = getRoleStatus("story_analysis");
    expect(status).toMatchObject({
      providerId: PROVIDER_ID,
      model: "gpt-role",
      enabled: true,
      hasApiKey: true,
      ready: true,
      reason: null,
    });
  });

  it("reports a missing API key instead of treating the role as usable", () => {
    state.hasSecret.mockReturnValue(false);
    const status = getRoleStatus("story_analysis");
    expect(status?.ready).toBe(false);
    expect(status?.reason).toMatch(/API Key/);
  });

  it("reports a disabled provider instead of showing it as configured", () => {
    state.db!.prepare("UPDATE providers SET enabled = 0 WHERE id = ?").run(PROVIDER_ID);
    const status = getRoleStatus("story_analysis");
    expect(status?.ready).toBe(false);
    expect(status?.reason).toMatch(/停用/);
  });
  it("stores production and developer role bindings independently without replacing legacy roles", () => {
    setProviderRole("agent_production_primary", PROVIDER_ID, "gpt-production");
    setProviderRole("agent_developer_code", PROVIDER_ID, "gpt-code");

    expect(getRoleStatus("agent_production_primary")).toMatchObject({
      providerId: PROVIDER_ID,
      model: "gpt-production",
      ready: true,
    });
    expect(getRoleStatus("agent_developer_code")).toMatchObject({
      providerId: PROVIDER_ID,
      model: "gpt-code",
      ready: true,
    });
    expect(getRoleStatus("story_analysis")?.model).toBe("gpt-role");
  });

});
