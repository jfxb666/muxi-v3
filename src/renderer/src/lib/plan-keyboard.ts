/**
 * 计划表的键盘导航。
 *
 * 表格用 <tr onClick> 是可点的，但键盘用户按 Tab 只能落到行内的按钮上，
 * 永远选不中「这一行」。这里把行的可聚焦与方向键移动拆成纯函数，
 * 让越界行为能被测试钉住：到边界不再移动，也不吞掉按键。
 */
export type RowMoveKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

const MOVE_KEYS = new Set<string>(['ArrowDown', 'ArrowUp', 'Home', 'End']);

export function isRowMoveKey(key: string): key is RowMoveKey {
  return MOVE_KEYS.has(key);
}

/**
 * 返回下一个应聚焦的行下标；无法移动时返回 null（调用方不 preventDefault，浏览器保留默认行为）。
 */
export function nextRowIndex(current: number, count: number, key: RowMoveKey): number | null {
  if (count <= 0) return null;
  const bounded = current < 0 || current >= count ? 0 : current;
  if (key === "Home") return bounded === 0 ? null : 0;
  if (key === "End") return bounded === count - 1 ? null : count - 1;
  if (key === "ArrowDown") return bounded >= count - 1 ? null : bounded + 1;
  return bounded <= 0 ? null : bounded - 1;
}

export function isActivationKey(key: string): boolean {
  return key === "Enter" || key === " ";
}
