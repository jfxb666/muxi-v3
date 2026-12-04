/**
 * 「字幕烧进画面」的选择记忆（§25.125）。
 *
 * 为什么单独存：一次生成写的 CEP 里 `captions.mode` 是**不可变历史**（改内容要新版本）。
 * 用户一旦决定「我的片子要烧字幕」，这个意图应该在下一次生成时继续成立，而不是每回都
 * 在面板上重勾一遍——否则第二次生成会静默退回 `oversight_only`，看起来像功能失灵。
 */
export interface BurnChoiceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type BurnChoice = "burn" | "oversight";

export function burnChoiceKey(projectId: string): string {
  return `muxi.cep.burnCaptions.${projectId}`;
}

export function readBurnChoice(storage: BurnChoiceStorage | null, projectId: string): BurnChoice {
  if (!storage) return "oversight";
  try {
    return storage.getItem(burnChoiceKey(projectId)) === "burn" ? "burn" : "oversight";
  } catch {
    return "oversight";
  }
}

export function saveBurnChoice(storage: BurnChoiceStorage | null, projectId: string, choice: BurnChoice): void {
  if (!storage) return;
  try {
    storage.setItem(burnChoiceKey(projectId), choice);
  } catch {
    // 记忆失败不影响生成；下次只是回到默认（不烧）。
  }
}

/** 勾选框旁边的一句话：说清「会有什么后果」，而不只是复述控件名称。 */
export function burnChoiceHint(choice: BurnChoice): string {
  return choice === "burn"
    ? "生成的 CEP 会把字幕烧进 MP4（需重新编码，耗时略增）；剪映草稿仍不含字幕轨"
    : "字幕只作校对参考，不烧进画面";
}
