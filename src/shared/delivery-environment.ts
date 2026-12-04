/**
 * 错误码 → 环境检查项：领域知识的**单一来源**。
 *
 * 这张表同时被三处使用：
 * - 队列头（渲染层）：把十几个失败归到同一个环境项上；
 * - 诊断包（主进程）：在导出文件里写「本次失败的环境归因」；
 * - 将来任何统计/告警。
 *
 * 放在 shared 而不是各自抄一份，是因为「哪个错误码属于哪个环境项」是产品判断，
 * 不是某端的展示细节。抄两份的后果是：新增一个环境类错误码时，只有一处知道它，
 * 另一处会把它当成普通失败，用户看到「环境正常」与「因环境失败」同时出现。
 *
 * 白名单原则：不在表里的码**不做归因**。说错原因比不说原因更贵。
 */

export interface EnvironmentCheckRef {
  /** 与预检的 `PreflightCheck.id` 对齐。 */
  id: string;
  /** 面向用户的短名，例如「草稿库」。 */
  label: string;
}

const CHECK_BY_CODE: Record<string, EnvironmentCheckRef> = {
  capcut_unsupported_library: { id: "draft_library", label: "草稿库" },
  capcut_spawn_failed: { id: "capcut_cli", label: "剪映 CLI" },
  disk_full: { id: "disk_space", label: "磁盘余量" },
  source_missing: { id: "sources_present", label: "素材可读" },
  source_hash_mismatch: { id: "sources_present", label: "素材可读" },
  io_transient: { id: "mp4_output_writable", label: "输出目录" },
};

/** 这个错误码是否属于环境类；不属于返回 `null`（不是空字符串，避免调用方比较失真）。 */
export function environmentCheckForCode(code: string | null | undefined): EnvironmentCheckRef | null {
  if (!code) return null;
  return CHECK_BY_CODE[code] ?? null;
}

/** 反查：某个环境检查项有哪些错误码归到它——用于「这个环境项坏了会怎么表现」。 */
export function codesForEnvironmentCheck(checkId: string): string[] {
  return Object.entries(CHECK_BY_CODE)
    .filter(([, ref]) => ref.id === checkId)
    .map(([code]) => code)
    .sort();
}

/** 环境检查项的短名；未登记时回退成 checkId，避免界面出现空白标签。 */
export function environmentCheckLabel(checkId: string): string {
  for (const ref of Object.values(CHECK_BY_CODE)) {
    if (ref.id === checkId) return ref.label;
  }
  return checkId;
}
