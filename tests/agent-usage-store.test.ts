import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));

import { runMigrations } from "../src/main/database/migrations";
import { getAgentUsageSummary, recordAgentUsage } from "../src/main/ai/agent-usage-store";

describe("Agent model usage accounting", () => {
  beforeEach(() => {
    const db = new DatabaseSync(":memory:");
    state.db = db;
    runMigrations(db);
  });

  it("calculates estimates from reported tokens and configured per-million prices", () => {
    recordAgentUsage({
      scope: "production_project", contextId: "project-a", role: "agent_production_primary",
      providerId: "provider-a", model: "model-a", promptTokens: 1000, completionTokens: 500,
      inputPricePerMillion: 2, outputPricePerMillion: 4,
    });
    recordAgentUsage({
      scope: "developer", contextId: "C:/repo", role: "agent_developer_code",
      providerId: "provider-b", model: "model-b", promptTokens: 200, completionTokens: 100,
    });
    const summary = getAgentUsageSummary(30);
    expect(summary).toMatchObject({
      calls: 2, promptTokens: 1200, completionTokens: 600, estimatedCostUsd: 0.004, unpricedCalls: 1,
    });
    expect(summary.byRole).toHaveLength(2);
    expect(summary.byRole.find((item) => item.role === "agent_developer_code")?.estimatedCostUsd).toBeNull();
  });

  it("ignores responses without reported token usage and clamps the reporting window", () => {
    recordAgentUsage({
      scope: "production_portfolio", contextId: "portfolio", role: "agent_production_fast",
      providerId: "provider-a", model: "model-a",
    });
    expect(getAgentUsageSummary(0).days).toBe(1);
    expect(getAgentUsageSummary(999).days).toBe(365);
    expect(getAgentUsageSummary().calls).toBe(0);
  });

  it("keeps project and role dimensions separate without storing raw context IDs", () => {
    recordAgentUsage({
      scope: "production_project", contextId: "private-project-path", role: "agent_production_primary",
      providerId: "provider-a", model: "model-a", promptTokens: 10, completionTokens: 5,
      inputPricePerMillion: 1, outputPricePerMillion: 1,
    });
    const row = (state.db as InstanceType<typeof DatabaseSync>).prepare("SELECT context_hash FROM agent_usage_events").get() as { context_hash: string };
    expect(row.context_hash).not.toContain("private-project-path");
    expect(row.context_hash).toMatch(/^[a-f0-9]{64}$/);
  });
});
