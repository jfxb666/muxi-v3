import { describe, expect, it } from "vitest";
import { buildStarterGuideSteps, countCitedNumbers } from "../src/renderer/src/lib/agent-starter-guide";

const lines = (...items: Array<["user" | "assistant", string]>) =>
  items.map(([role, content]) => ({ role, content }));

describe("上手三步引导", () => {
  it("空对话时三步都未完成，且跨项目统筹不算选了项目", () => {
    const steps = buildStarterGuideSteps({ chatLines: [], selectedProjectId: "__all__" });
    expect(steps.map((step) => step.id)).toEqual(["scope", "ask", "evidence"]);
    expect(steps.every((step) => !step.done)).toBe(true);
  });

  it("选了具体项目第一步才完成", () => {
    const steps = buildStarterGuideSteps({ chatLines: [], selectedProjectId: "project-1" });
    expect(steps[0].done).toBe(true);
    expect(steps[1].done).toBe(false);
  });

  it("发过消息第二步完成，与回复有无无关", () => {
    const steps = buildStarterGuideSteps({
      chatLines: lines(["user", "这个项目现在卡在哪一步？"]),
      selectedProjectId: "project-1",
    });
    expect(steps[1].done).toBe(true);
    expect(steps[1].doneText).toContain("1 条消息");
    expect(steps[2].done).toBe(false);
  });

  it("只有回复里真的出现数字才算引用了真实数据", () => {
    const withNumber = buildStarterGuideSteps({
      chatLines: lines(["user", "卡在哪"], ["assistant", "还有 12 个候选未审核，第 3 集有 2 条剧情线。"]),
      selectedProjectId: "project-1",
    });
    expect(withNumber[2].done).toBe(true);
    expect(withNumber[2].doneText).toContain("3 个数字");

    const withoutNumber = buildStarterGuideSteps({
      chatLines: lines(["user", "卡在哪"], ["assistant", "目前没有明显阻塞，可以继续推进。"]),
      selectedProjectId: "project-1",
    });
    expect(withoutNumber[2].done).toBe(false);
    // 没有数字时不能出现"已完成"的口吻。
    expect(withoutNumber[2].doneText).toBe("还没有可核对的数字。");
  });

  it("只看最后一条助手回复，不把历史数字算成当前证据", () => {
    const steps = buildStarterGuideSteps({
      chatLines: lines(
        ["user", "第一问"],
        ["assistant", "有 8 个候选。"],
        ["user", "第二问"],
        ["assistant", "暂时没有更多细节。"]
      ),
      selectedProjectId: "project-1",
    });
    expect(steps[2].done).toBe(false);
  });

  it("countCitedNumbers 处理空值与小数", () => {
    expect(countCitedNumbers(null)).toBe(0);
    expect(countCitedNumbers("")).toBe(0);
    expect(countCitedNumbers("相似度 0.42，时长 12 秒")).toBe(2);
  });

  it("有序列表序号和版本号不算引用了真实数据", () => {
    // 助手分点回答时行首带序号，不能因此把第三步打勾。
    expect(countCitedNumbers("1. 先打开设置页\n2. 再点继续调度\n3. 最后核对产物")).toBe(0);
    expect(countCitedNumbers("1) 第一\n2) 第二")).toBe(0);
    expect(countCitedNumbers("当前版本 v3，界面无变化")).toBe(0);

    const steps = buildStarterGuideSteps({
      chatLines: lines(["user", "卡在哪"], ["assistant", "1. 检查设置\n2. 再继续"]),
      selectedProjectId: "project-1",
    });
    expect(steps[2].done).toBe(false);
  });
});
