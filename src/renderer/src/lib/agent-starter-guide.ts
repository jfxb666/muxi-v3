export interface StarterGuideStep {
  id: "scope" | "ask" | "evidence";
  title: string;
  /** 还没做过时的提示。 */
  hint: string;
  /** 做过之后的确认文案，必须描述真实发生的事，不能是鼓励语。 */
  doneText: string;
  done: boolean;
}

export const STARTER_QUESTIONS = ["这个项目现在卡在哪一步？", "有哪些候选还没审核？", "最近失败的任务是什么原因？"];

/**
 * 数一数回复里出现了多少个数字。用来判断"它是不是真的引用了可核对的数据"。
 *
 * 必须先剔掉两类"看着像数字、其实不是数据"的东西，否则引导第三步会被虚假打勾：
 * 1. 行首有序列表序号（"1. 先打开设置"）——助手只要分点回答就会被算成 5 个数字；
 * 2. 版本号（v3 / v1.2.0）。
 */
export function countCitedNumbers(text: string | null | undefined): number {
  if (!text) return 0;
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*+]\s+)?\d+[.)、]\s+/, ""))
    .join("\n")
    .replace(/\bv\d+(?:\.\d+)*/gi, " ");
  return (cleaned.match(/\d+(?:\.\d+)?/g) ?? []).length;
}

/**
 * 由真实状态推导上手三步的完成度。
 * 这里刻意不读任何持久化进度：勾选只能是"做过"，不能是"点过"。
 */
export function buildStarterGuideSteps(input: {
  chatLines: Array<{ role: "user" | "assistant"; content: string }>;
  selectedProjectId: string;
}): StarterGuideStep[] {
  const askedCount = input.chatLines.filter((line) => line.role === "user").length;
  const lastAssistant = [...input.chatLines].reverse().find((line) => line.role === "assistant");
  const citedNumbers = countCitedNumbers(lastAssistant?.content);
  const hasProjectScope = Boolean(input.selectedProjectId) && input.selectedProjectId !== "__all__";

  return [
    {
      id: "scope",
      title: "选一个具体项目的会话范围",
      hint: "左侧选具体项目才能执行生产操作；跨项目统筹只做只读规划。",
      doneText: "已选具体项目，可以执行生产操作。",
      done: hasProjectScope,
    },
    {
      id: "ask",
      title: "问一句你真正关心的事",
      hint: "点下面的问题填进输入框，或自己写一句。",
      doneText: `已发送 ${askedCount} 条消息。`,
      done: askedCount > 0,
    },
    {
      id: "evidence",
      title: "确认它引用了真实数据",
      hint: "回复里应出现候选数、集数或时间码这类能在界面上核对上的数字。",
      doneText: citedNumbers > 0 ? `上一条回复出现 ${citedNumbers} 个数字，请到对应页面核对。` : "还没有可核对的数字。",
      done: citedNumbers > 0,
    },
  ];
}
