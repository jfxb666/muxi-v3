/**
 * 首次使用的三步引导（SPEC §25.37）。
 *
 * 面板上的控件顺序是「选方案 → 校验 → 预检 → 交付」，但新用户面对三个下拉框和一堆 chip 时
 * 并不知道必须先有 CEP、再校验、才谈得上交付。引导条只做一件事：把**下一步**指出来，
 * 并在全部走通后自己消失——常驻的引导会变成噪音。
 */
export interface OnboardingStep {
  id: "plan" | "validate" | "deliver";
  label: string;
  detail: string;
  done: boolean;
  /** 第一个未完成的步骤；同时只应有一个。 */
  current: boolean;
}

export interface OnboardingInput {
  planCount: number;
  selectedPlanId: string | null;
  /** 当前选中计划的状态；未选中为 null。 */
  planStatus: string | null;
  /** `aggregate.overall`；没有交付记录为 null。 */
  overall: string | null;
}

const VALIDATED = new Set(["validated", "locked"]);

export function onboardingSteps(input: OnboardingInput): OnboardingStep[] {
  const hasPlan = input.planCount > 0;
  const planDone = hasPlan && input.selectedPlanId !== null;
  const validateDone = input.planStatus !== null && VALIDATED.has(input.planStatus);
  const deliverDone = input.overall !== null && input.overall !== "not_started";

  const steps: Array<Omit<OnboardingStep, "current">> = [
    {
      id: "plan",
      label: "生成 CEP",
      detail: !hasPlan
        ? "选批次与方案，点「生成」建立第一版编辑计划"
        : input.selectedPlanId === null
          ? "从下面的计划表里选一版"
          : "编辑计划已就绪",
      done: planDone,
    },
    {
      id: "validate",
      label: "校验计划",
      detail: !planDone
        ? "先选中一版计划"
        : input.planStatus === "rejected"
          ? "校验未通过：按提示回去改片段，或重新生成"
          : validateDone
            ? "语义、素材与预算都已通过"
            : "点「校验」检查素材与预算（提交交付时也会自动跑）",
      done: validateDone,
    },
    {
      id: "deliver",
      label: "开始交付",
      detail: !validateDone
        ? "校验通过后才能提交交付"
        : deliverDone
          ? "已提交过交付，进度见下面的队列"
          : "点「预检」看环境，再选 MP4 与剪映开始交付",
      done: deliverDone,
    },
  ];

  const currentId = steps.find((step) => !step.done)?.id ?? null;
  return steps.map((step) => ({ ...step, current: step.id === currentId }));
}

/** 三步都完成时引导条应当消失。 */
export function onboardingComplete(steps: OnboardingStep[]): boolean {
  return steps.every((step) => step.done);
}
