import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  projects: vi.fn(),
  getRoleStatus: vi.fn(),
  getProviderForRole: vi.fn(),
  getProviderById: vi.fn(),
  recordUsage: vi.fn(),
  chatCompletion: vi.fn(),
}));

vi.mock("../src/main/services/project-service", () => ({ listProjectOverviews: state.projects }));
vi.mock("../src/main/services/provider-service", () => ({
  getRoleStatus: state.getRoleStatus,
  getProviderForRole: state.getProviderForRole,
  getProviderById: state.getProviderById,
}));
vi.mock("../src/main/ai/agent-usage-store", () => ({ recordAgentUsage: state.recordUsage }));
vi.mock("../src/main/ai/provider-adapter", () => ({ chatCompletion: state.chatCompletion }));
vi.mock("../src/main/services/evidence-service", () => ({ getProjectEvidenceCounts: vi.fn() }));
vi.mock("../src/main/services/scan-service", () => ({ latestScanRun: vi.fn() }));
vi.mock("../src/main/media/whisper", () => ({ getWhisperStatus: vi.fn() }));

import { replyToPortfolioAgent } from "../src/main/ai/agent-service";

const project = {
  id: "project-1",
  name: "测试短剧",
  root_path: "/private/user/video",
  root_status: "available",
  rights_confirmed_at: "2026-01-01",
  updated_at: "2026-01-02",
  asset_count: 12,
  assets_ready: 10,
  analyzed_count: 4,
  pending_candidates: 2,
  approved_candidates: 1,
  completed_renders: 0,
  export_count: 0,
  last_export_at: null,
};

beforeEach(() => {
  state.projects.mockReset().mockReturnValue([project]);
  state.getRoleStatus.mockReset().mockReturnValue({ ready: true, reason: null });
  state.getProviderForRole.mockReset().mockReturnValue({ id: "provider", displayName: "test", baseUrl: "https://api.example.com/v1", defaultModel: "gpt-test", timeoutMs: 5000, maxRetries: 0 });
  state.getProviderById.mockReset().mockReturnValue({ input_price_per_million: 1, output_price_per_million: 2 });
  state.recordUsage.mockReset();
  state.chatCompletion.mockReset().mockResolvedValue({ ok: true, content: "建议优先完成待审核候选。", httpStatus: 200, usage: { promptTokens: 100, completionTokens: 50 } });
});

describe("cross-project production portfolio agent", () => {
  it("sends only safe aggregate project fields to the configured production model", async () => {
    const result = await replyToPortfolioAgent({ message: "哪些项目最需要处理？" });
    expect(result).toMatchObject({ providerReady: true, projectCount: 1 });
    const messages = state.chatCompletion.mock.calls[0][1] as Array<{ content: string }>;
    const serialized = messages.map((message) => message.content).join("\n");
    expect(serialized).toContain("测试短剧");
    expect(serialized).toContain("assetCount");
    expect(serialized).not.toContain("/private/user/video");
    expect(serialized).not.toContain("root_path");
  });

  it("records reported token usage against the selected role and Provider pricing", async () => {
    await replyToPortfolioAgent({ message: "请制定跨项目优先级和本周生产计划" });
    expect(state.recordUsage).toHaveBeenCalledWith(expect.objectContaining({
      scope: "production_portfolio",
      contextId: "portfolio",
      role: "agent_production_primary",
      providerId: "provider",
      model: "gpt-test",
      promptTokens: 100,
      completionTokens: 50,
      inputPricePerMillion: 1,
      outputPricePerMillion: 2,
    }));
  });

  it("returns factual portfolio counts without calling a model when no role is configured", async () => {
    state.getRoleStatus.mockReturnValue(null);
    const result = await replyToPortfolioAgent({ message: "项目情况" });
    expect(result).toMatchObject({ providerReady: false, projectCount: 1 });
    expect(result.reply).toContain("1 个项目");
    expect(state.chatCompletion).not.toHaveBeenCalled();
  });

  it("does not fabricate project records when the portfolio is empty", async () => {
    state.projects.mockReturnValue([]);
    const result = await replyToPortfolioAgent({ message: "所有项目的情况" });
    expect(result.projectCount).toBe(0);
    expect(state.chatCompletion).toHaveBeenCalled();
    const messages = state.chatCompletion.mock.calls[0][1] as Array<{ content: string }>;
    expect(messages.map((message) => message.content).join("\n")).toContain("[]");
  });

  it("routes lightweight portfolio summaries to the dedicated fast model", async () => {
    await replyToPortfolioAgent({ message: "简单总结所有项目状态" });
    expect(state.getProviderForRole).toHaveBeenCalledWith("agent_production_fast");
  });

  it("keeps planning requests on the primary production model", async () => {
    await replyToPortfolioAgent({ message: "请制定跨项目优先级和本周生产计划" });
    expect(state.getProviderForRole).toHaveBeenCalledWith("agent_production_primary");
  });
});
