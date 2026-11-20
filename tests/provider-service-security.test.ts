import { beforeEach, describe, expect, it, vi } from "vitest";

const dbState = vi.hoisted(() => ({
  failInsert: false,
  failUpdate: false,
  failDelete: false,
  existing: null as Record<string, unknown> | null,
  roleReference: null as Record<string, unknown> | null,
}));

const secretState = vi.hoisted(() => ({
  setSecret: vi.fn(),
  getSecret: vi.fn(),
  hasSecret: vi.fn(),
  deleteSecret: vi.fn(),
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => ({
    prepare: (sql: string) => ({
      run: (...args: unknown[]) => {
        if (sql.includes("INSERT INTO providers")) {
          if (dbState.failInsert) throw new Error("insert failed");
          dbState.existing = { id: args[0], display_name: args[1], base_url: args[2], default_model: args[3] };
          return { changes: 1 };
        }
        if (sql.includes("UPDATE providers")) {
          if (dbState.failUpdate) throw new Error("update failed");
          return { changes: 1 };
        }
        if (sql.includes("DELETE FROM providers")) {
          if (dbState.failDelete) throw new Error("delete failed");
          return { changes: 1 };
        }
        return { changes: 0 };
      },
      get: () => {
        if (sql.includes("FROM provider_roles")) return dbState.roleReference;
        if (sql.includes("FROM providers WHERE id = ?")) return dbState.existing;
        return undefined;
      },
    }),
  }),
}));

vi.mock("../src/main/services/secret-store", () => secretState);

vi.mock("../src/main/ai/provider-adapter", () => ({
  validateBaseUrl: (value: string) => ({ ok: true, url: new URL(value) }),
  chatCompletion: vi.fn(),
  listModels: vi.fn(),
}));

import { createProvider, deleteProvider, updateProvider } from "../src/main/services/provider-service";

const PROVIDER_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  dbState.failInsert = false;
  dbState.failUpdate = false;
  dbState.failDelete = false;
  dbState.roleReference = null;
  dbState.existing = {
    id: PROVIDER_ID,
    display_name: "Existing",
    base_url: "https://api.example.com/v1",
    default_model: "gpt-a",
    timeout_ms: 60000,
    max_retries: 2,
    input_price_per_million: null,
    output_price_per_million: null,
  };
  secretState.setSecret.mockReset();
  secretState.getSecret.mockReset();
  secretState.hasSecret.mockReset();
  secretState.deleteSecret.mockReset();
  secretState.getSecret.mockReturnValue("old-key");
  secretState.hasSecret.mockReturnValue(true);
});

describe("provider secret compensation", () => {
  it("removes a newly written secret when the provider insert fails", () => {
    dbState.failInsert = true;
    expect(() => createProvider({
      displayName: "New Provider",
      baseUrl: "https://api.example.com/v1",
      apiKey: "new-key",
      defaultModel: "gpt-a",
    })).toThrow("insert failed");

    expect(secretState.setSecret).toHaveBeenCalledTimes(1);
    const generatedId = secretState.setSecret.mock.calls[0][0] as string;
    expect(secretState.deleteSecret).toHaveBeenCalledWith(generatedId);
  });

  it("restores the previous key when provider update fails", () => {
    dbState.failUpdate = true;
    expect(() => updateProvider(PROVIDER_ID, { apiKey: "new-key" })).toThrow("update failed");

    expect(secretState.setSecret).toHaveBeenNthCalledWith(1, PROVIDER_ID, "new-key");
    expect(secretState.setSecret).toHaveBeenNthCalledWith(2, PROVIDER_ID, "old-key");
  });

  it("restores the key when provider deletion fails", () => {
    dbState.failDelete = true;
    expect(() => deleteProvider(PROVIDER_ID)).toThrow("delete failed");

    expect(secretState.deleteSecret).toHaveBeenCalledWith(PROVIDER_ID);
    expect(secretState.setSecret).toHaveBeenCalledWith(PROVIDER_ID, "old-key");
  });
});
