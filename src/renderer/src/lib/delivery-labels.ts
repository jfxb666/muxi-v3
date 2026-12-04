/** 交付面板上的固定词表与阈值：状态→中文、目标→名称、活跃集合、时长格式。 */

export type Tone = "neutral" | "primary" | "mint" | "warning" | "danger";

export const PLAN_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "草稿", tone: "neutral" },
  validated: { label: "已校验", tone: "primary" },
  rejected: { label: "校验失败", tone: "danger" },
  locked: { label: "已锁定", tone: "mint" },
  superseded: { label: "已被取代", tone: "neutral" },
};

export const JOB_STATUS: Record<string, { label: string; tone: Tone }> = {
  queued: { label: "排队中", tone: "warning" },
  running: { label: "执行中", tone: "primary" },
  verifying: { label: "校验中", tone: "primary" },
  succeeded: { label: "已完成", tone: "mint" },
  failed: { label: "失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
};

export const TARGET_LABEL: Record<string, string> = { mp4: "MP4 成片", jianying: "剪映草稿" };

/** 「还没结束」的三种状态；决定是否继续轮询、是否显示取消按钮。 */
export const ACTIVE = new Set(["queued", "running", "verifying"]);

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const total = Math.round(ms / 1000);
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}
