import { describe, expect, it } from "vitest";
import { classifyExplicitLocalAction } from "../src/main/ai/agent-intent";

describe("classifyExplicitLocalAction", () => {
  it("recognizes explicit scan commands", () => {
    expect(classifyExplicitLocalAction("扫描并整理这个项目里的视频")).toBe("scan_assets");
    expect(classifyExplicitLocalAction("请帮我重新扫描项目素材")).toBe("scan_assets");
    expect(classifyExplicitLocalAction("更新素材库")).toBe("scan_assets");
  });

  it("recognizes explicit local evidence commands", () => {
    expect(classifyExplicitLocalAction("帮我做本地场景切分")).toBe("prepare_local_evidence");
    expect(classifyExplicitLocalAction("请进行语音转写")).toBe("prepare_local_evidence");
    expect(classifyExplicitLocalAction("提取关键帧并生成场景证据")).toBe("prepare_local_evidence");
  });

  it("does not start tools for questions or informational requests", () => {
    expect(classifyExplicitLocalAction("扫描素材完成了吗？")).toBe("none");
    expect(classifyExplicitLocalAction("我想知道怎么扫描素材")).toBe("none");
    expect(classifyExplicitLocalAction("请问扫描素材怎么样")).toBe("none");
    expect(classifyExplicitLocalAction("扫描素材要多久")).toBe("none");
    expect(classifyExplicitLocalAction("扫描素材怎么做")).toBe("none");
    expect(classifyExplicitLocalAction("告诉我本地转写的结果")).toBe("none");
    expect(classifyExplicitLocalAction("分析素材，帮我寻找高光片段")).toBe("none");
    expect(classifyExplicitLocalAction("场景切分准确吗？")).toBe("none");
  });

  it("treats question-shaped requests as questions instead of execution orders", () => {
    expect(classifyExplicitLocalAction("你能扫描一下吗")).toBe("none");
    expect(classifyExplicitLocalAction("能扫描一下吗")).toBe("none");
    expect(classifyExplicitLocalAction("可以扫描一下吗")).toBe("none");
    expect(classifyExplicitLocalAction("扫描素材是否必要")).toBe("none");
    expect(classifyExplicitLocalAction("看下能不能做本地转写")).toBe("none");
    expect(classifyExplicitLocalAction("扫描一下")).toBe("scan_assets");
    expect(classifyExplicitLocalAction("帮我扫描一下素材")).toBe("scan_assets");
  });

  it("honors explicit opt-outs and stop requests", () => {
    expect(classifyExplicitLocalAction("先不要扫描素材")).toBe("none");
    expect(classifyExplicitLocalAction("我不扫描素材")).toBe("none");
    expect(classifyExplicitLocalAction("我不想本地转写")).toBe("none");
    expect(classifyExplicitLocalAction("不用本地转写，只解释流程")).toBe("none");
    expect(classifyExplicitLocalAction("停止当前任务")).toBe("none");
  });

  it("starts scanning first when a single message requests both operations", () => {
    expect(classifyExplicitLocalAction("请扫描素材并进行本地场景切分")).toBe("scan_assets");
  });
  it("only launches a production workflow on an explicit imperative", () => {
    expect(classifyExplicitLocalAction("请启动短剧批量剪辑工作流")).toBe("start_short_drama_workflow");
    expect(classifyExplicitLocalAction("如何启动短剧批量剪辑工作流？")).toBe("none");
    expect(classifyExplicitLocalAction("我想知道启动短剧批量剪辑工作流的步骤")).toBe("none");
    expect(classifyExplicitLocalAction("短剧批量剪辑工作流需要什么准备？")).toBe("none");
    expect(classifyExplicitLocalAction("先不要启动短剧批量剪辑工作流")).toBe("none");
    expect(classifyExplicitLocalAction("短剧批量剪辑工作流需要哪些准备？")).toBe("none");
  });

});
