import { describe, expect, it } from "vitest";
import { describeAgentPlan, describeChatProposal, describeProposalReply } from "../src/main/ai/chat-proposal";

describe("WP-15 agent plan explainability", () => {
  it("expands a proposal into read-only facts, steps and approval points", () => {
    const plan = describeAgentPlan("scan_assets");
    expect(plan?.factsRead).toContain("project.stats");
    expect(plan?.steps[0].needsApproval).toBe(false);
    expect(plan?.steps[1].needsApproval).toBe(true);
    expect(plan?.approvalRequired).toBe(true);
  });

  it("does not require approval when the proposal is blocked", () => {
    const plan = describeAgentPlan("start_short_drama_workflow", {
      projectExists: true, rightsConfirmed: false, activeRun: false,
    });
    expect(plan?.approvalRequired).toBe(false);
    expect(plan?.risks).toContain("素材授权未确认");
  });

  it("returns null for no action", () => {
    expect(describeAgentPlan("none")).toBeNull();
  });
});

describe("agent chat proposals", () => {
  it("turns no action into no proposal", () => {
    expect(describeChatProposal("none")).toBeNull();
  });

  it("proposes local scans without claiming they already started", () => {
    expect(describeChatProposal("scan_assets")).toEqual({ kind: "scan_assets", label: "在本机对项目目录执行增量扫描" });
    expect(describeChatProposal("prepare_local_evidence")).toEqual({ kind: "prepare_local_evidence", label: "在本机执行场景切分与可用的语音转写" });
  });

  it("blocks the batch workflow until rights are confirmed", () => {
    const proposal = describeChatProposal("start_short_drama_workflow", { projectExists: true, rightsConfirmed: false, activeRun: false });
    expect(proposal?.kind).toBe("short_drama_batch_edit");
    expect(proposal?.blockedReason).toBe("项目尚未确认素材版权或使用授权，不能启动短剧批量剪辑工作流");
  });

  it("blocks the batch workflow while another run is active or the project is gone", () => {
    expect(describeChatProposal("start_short_drama_workflow", { projectExists: true, rightsConfirmed: true, activeRun: true })?.blockedReason)
      .toBe("当前项目已有活动工作流，请先在工作流页面完成或处理现有任务");
    expect(describeChatProposal("start_short_drama_workflow", { projectExists: false, rightsConfirmed: false, activeRun: false })?.blockedReason)
      .toBe("项目不存在");
  });

  it("states that nothing runs before confirmation", () => {
    const ready = describeProposalReply({ kind: "short_drama_batch_edit", label: "创建并调度短剧批量剪辑工作流" });
    expect(ready).toContain("需要你确认后才会开始");
    expect(ready).not.toContain("已启动");
    const blocked = describeProposalReply({ kind: "short_drama_batch_edit", label: "创建并调度短剧批量剪辑工作流", blockedReason: "项目不存在" });
    expect(blocked).toBe("这件事现在还不能执行：项目不存在");
  });
});
