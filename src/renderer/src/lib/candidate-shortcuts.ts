// 候选页键盘快捷键的纯决策逻辑：
// - 输入框/文本域/下拉/可编辑元素内不拦截任何按键；
// - 原生 video 控件聚焦时保留原生行为（方向键 seek、Space 播放）；
// - 焦点在按钮/链接上时 Space 保留原生激活语义，避免误触发审核操作；
// - 有弹层（role="dialog"）打开时整体停用。
// 使用鸭子类型描述目标元素，便于在 node 环境单测。

export type CandidateShortcutAction = "prev" | "next" | "toggle-play";

export interface ShortcutTargetLike {
  tagName?: string | null;
  isContentEditable?: boolean;
}

export function resolveCandidateShortcut(
  key: string,
  target: ShortcutTargetLike | null,
  options: { dialogOpen?: boolean } = {},
): CandidateShortcutAction | null {
  if (options.dialogOpen) return null;
  if (target && target.isContentEditable) return null;
  const tag = ((target && target.tagName) || "").toUpperCase();
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return null;
  // 原生媒体控件聚焦时交给浏览器处理。
  if (tag === "VIDEO") return null;
  if (key === "ArrowLeft") return "prev";
  if (key === "ArrowRight") return "next";
  if (key === " ") {
    // 按钮聚焦时 Space 是原生"激活"语义，不能劫持。
    if (tag === "BUTTON" || tag === "A") return null;
    return "toggle-play";
  }
  return null;
}
