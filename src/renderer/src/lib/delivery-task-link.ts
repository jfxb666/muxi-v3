/**
 * 从导出页计划回到任务页并只看该方案（SPEC-10 §25.152）。
 *
 * 选中一条计划后想知道「它的渲染任务跑成什么样」是自然的下一个问题，
 * 但任务页有几百条，靠眼睛找等于没有这一步。
 * 这里只算 URL 与过滤，不碰路由。
 */

export interface TaskLike {
  variant_id: string | null;
}

export function tasksLinkForVariant(projectId: string, variantId: string | null): string | null {
  if (!projectId || !variantId) return null;
  return `/project/${projectId}/tasks?variant=${variantId}`;
}

/** 只保留该方案的任务；variantId 为空时原样返回（同一个引用，不做无意义复制）。 */
export function filterTasksByVariant<T extends TaskLike>(tasks: T[], variantId: string): T[] {
  if (!variantId) return tasks;
  return tasks.filter((task) => task.variant_id === variantId);
}

export function variantFilterLabel(count: number): string {
  return `只看该方案 · ${count} 条`;
}
