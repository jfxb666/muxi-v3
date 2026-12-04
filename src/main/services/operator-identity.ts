import os from "node:os";

/**
 * 主进程侧的操作者标识（SPEC-10 §25.136）。
 *
 * 清理是唯一不可回滚的操作，v31 的审计只记「删了什么」。两台机器、或一台机器上
 * 两个操作系统账户共用同一个项目时，事后没人能说清那次删除是按谁的判断执行的。
 *
 * 标识取「系统账户@主机名」，由主进程计算：渲染层伪造不了它，也不需要用户再填
 * 一个「操作人」字段（本地桌面软件里，那只会变成永远没人改的默认值）。
 *
 * 取不到（受限容器、无 home 目录）时退回 `unknown`：审计宁可承认不知道，
 * 也不该编一个看起来像真的名字。
 */
export function operatorIdentity(): string {
  try {
    const user = os.userInfo().username;
    const host = os.hostname();
    if (user && host) return `${user}@${host}`;
    return user || host || "unknown";
  } catch {
    return "unknown";
  }
}
