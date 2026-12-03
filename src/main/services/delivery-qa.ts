import { AAC_FRAME_MS, frameMs, toleranceMs, type RationalFps } from "../edit-plan/time";

/**
 * SPEC-10 §13：一致性 QA 分三类。
 *
 * A 类（MP4）：文件、时长、段序——可用 ffprobe 精确验证；
 * B 类（剪映草稿）：只能验证"我们写出去的"结构（剪映 11.x 加密 draft_content，
 * 不能回读成时间线真值），因此 B 类只证明"结构一致 + 侧车自洽"；
 * C 类（parity）：两个交付物之间的派生量对比，容差用 toleranceMs。
 */

export type DeliveryCheckLevel = "A" | "B" | "C";
export type DeliveryCheckStatus = "pass" | "warn" | "fail";

export interface DeliveryCheck {
  id: string;
  level: DeliveryCheckLevel;
  status: DeliveryCheckStatus;
  message: string;
  evidence?: Record<string, unknown>;
}

export function overallCheckStatus(checks: readonly DeliveryCheck[]): DeliveryCheckStatus {
  if (checks.some((item) => item.status === "fail")) return "fail";
  if (checks.some((item) => item.status === "warn")) return "warn";
  return "pass";
}

function make(
  id: string,
  level: DeliveryCheckLevel,
  status: DeliveryCheckStatus,
  message: string,
  evidence?: Record<string, unknown>
): DeliveryCheck {
  return { id, level, status, message, evidence };
}

export interface Mp4Facts {
  exists: boolean;
  sizeBytes: number;
  expectedDurationMs: number;
  actualDurationMs: number | null;
  rate: RationalFps;
  expectedSequence: readonly string[];
  actualSequence: readonly string[];
}

export function buildMp4Checks(facts: Mp4Facts): DeliveryCheck[] {
  const checks: DeliveryCheck[] = [];
  checks.push(
    facts.exists
      ? make("mp4_file_exists", "A", "pass", "MP4 产物存在")
      : make("mp4_file_exists", "A", "fail", "MP4 产物不存在")
  );
  checks.push(
    facts.sizeBytes > 0
      ? make("mp4_file_size", "A", "pass", `MP4 大小 ${facts.sizeBytes}B`)
      : make("mp4_file_size", "A", "fail", "MP4 为空文件")
  );

  if (facts.actualDurationMs === null) {
    checks.push(make("mp4_duration", "A", "warn", "无法读取 MP4 时长（ffprobe 失败）"));
  } else {
    const limit = toleranceMs(facts.rate, 3);
    const drift = Math.abs(facts.actualDurationMs - facts.expectedDurationMs);
    checks.push(
      drift <= limit
        ? make("mp4_duration", "A", "pass", `MP4 时长 ${facts.actualDurationMs}ms（容差 ${limit}ms）`)
        : make("mp4_duration", "A", "fail", `MP4 时长漂移 ${drift}ms > 容差 ${limit}ms`, {
            expected: facts.expectedDurationMs,
            actual: facts.actualDurationMs,
            toleranceMs: limit,
          })
    );
    // 音频帧对齐的理论下限：任何小于 1 个 AAC 帧的漂移都属正常封装差异。
    const aacDrift = drift <= AAC_FRAME_MS;
    checks.push(
      make(
        "mp4_duration_audio_boundary",
        "A",
        aacDrift ? "pass" : "warn",
        aacDrift ? "漂移在 AAC 帧长内" : `漂移 ${drift}ms 超过 AAC 帧长（${AAC_FRAME_MS.toFixed(2)}ms）`,
        { drift }
      )
    );
  }

  const sameSequence =
    facts.expectedSequence.length === facts.actualSequence.length &&
    facts.expectedSequence.every((assetId, index) => assetId === facts.actualSequence[index]);
  checks.push(
    sameSequence
      ? make("mp4_segment_sequence", "A", "pass", "MP4 段序与 CEP 一致")
      : make("mp4_segment_sequence", "A", "fail", "MP4 段序与 CEP 不一致", {
          expected: facts.expectedSequence,
          actual: facts.actualSequence,
        })
  );

  checks.push(
    make(
      "mp4_frame_boundary_limit",
      "A",
      "warn",
      `逐段边界误差上限 1 帧（${frameMs(facts.rate)}ms）：需要容器时间戳才能逐段断言`,
      { frameMs: frameMs(facts.rate) }
    )
  );

  return checks;
}

export interface JianyingFacts {
  draftPathExists: boolean;
  sidecarPresent: boolean;
  sidecarStatus: string | null;
  expectedTimelineCount: number;
  actualTimelineCount: number;
  expectedDurationMs: number;
  actualDurationUs: number | null;
  lintExitCode: number | null;
  capcutCliVersion: string;
  expectedCapcutCliVersion?: string;
  draftName: string;
  expectedDraftName: string;
}

export function buildJianyingChecks(facts: JianyingFacts): DeliveryCheck[] {
  const checks: DeliveryCheck[] = [];
  checks.push(
    facts.draftPathExists
      ? make("draft_path_exists", "B", "pass", "草稿目录存在")
      : make("draft_path_exists", "B", "fail", `草稿目录不存在：${facts.expectedDraftName}`)
  );
  checks.push(
    facts.sidecarPresent
      ? make("draft_sidecar_present", "B", "pass", "侧车 .muxi-workflow.json 存在")
      : make("draft_sidecar_present", "B", "fail", "侧车缺失：草稿来源不可追溯")
  );
  checks.push(
    facts.sidecarStatus === "ready" || facts.sidecarStatus === "created_pending_lint"
      ? make("draft_sidecar_status", "B", "pass", `侧车状态 ${facts.sidecarStatus}`)
      : make("draft_sidecar_status", "B", "fail", `侧车状态异常：${String(facts.sidecarStatus)}`)
  );
  checks.push(
    facts.expectedTimelineCount === facts.actualTimelineCount
      ? make("draft_timeline_count", "B", "pass", `时间线 ${facts.actualTimelineCount} 条`)
      : make("draft_timeline_count", "B", "fail", `时间线数量不符：期望 ${facts.expectedTimelineCount}，实际 ${facts.actualTimelineCount}`)
  );

  if (facts.actualDurationUs === null) {
    checks.push(make("draft_duration", "B", "warn", "侧车未记录时长"));
  } else {
    const expectedUs = facts.expectedDurationMs * 1000;
    const driftUs = Math.abs(facts.actualDurationUs - expectedUs);
    checks.push(
      driftUs <= 1000
        ? make("draft_duration", "B", "pass", `草稿时长 ${facts.actualDurationUs}µs`)
        : make("draft_duration", "B", "fail", `草稿时长漂移 ${driftUs}µs`, {
            expectedUs,
            actualUs: facts.actualDurationUs,
          })
    );
  }

  checks.push(
    facts.lintExitCode === null || facts.lintExitCode === 0
      ? make("draft_lint", "B", facts.lintExitCode === null ? "warn" : "pass", `lint exit=${String(facts.lintExitCode)}`)
      : make("draft_lint", "B", "fail", `lint 失败 exit=${facts.lintExitCode}`)
  );

  checks.push(
    facts.expectedCapcutCliVersion === undefined || facts.capcutCliVersion === facts.expectedCapcutCliVersion
      ? make("draft_cli_version", "B", "pass", `capcut-cli ${facts.capcutCliVersion}`)
      : make("draft_cli_version", "B", "fail", `capcut-cli 版本漂移：${facts.capcutCliVersion} ≠ ${facts.expectedCapcutCliVersion}`)
  );

  checks.push(
    facts.draftName === facts.expectedDraftName
      ? make("draft_name", "B", "pass", `草稿名 ${facts.draftName}`)
      : make("draft_name", "B", "fail", `草稿名不符：${facts.draftName} ≠ ${facts.expectedDraftName}`)
  );

  return checks;
}

export interface ParityFacts {
  rate: RationalFps;
  mp4DurationMs: number | null;
  jianyingDurationMs: number | null;
  mp4Sequence: readonly string[];
  jianyingSequence: readonly string[];
}

export function buildParityChecks(facts: ParityFacts): DeliveryCheck[] {
  const checks: DeliveryCheck[] = [];
  if (facts.mp4DurationMs === null || facts.jianyingDurationMs === null) {
    checks.push(make("delivery_parity_duration", "C", "warn", "至少一侧缺时长，parity 无法完整判定"));
  } else {
    const limit = toleranceMs(facts.rate, 3);
    const drift = Math.abs(facts.mp4DurationMs - facts.jianyingDurationMs);
    checks.push(
      drift <= limit
        ? make("delivery_parity_duration", "C", "pass", `两侧时长差 ${drift}ms ≤ ${limit}ms`)
        : make("delivery_parity_duration", "C", "fail", `两侧时长差 ${drift}ms > ${limit}ms`, {
            mp4DurationMs: facts.mp4DurationMs,
            jianyingDurationMs: facts.jianyingDurationMs,
            toleranceMs: limit,
          })
    );
  }
  const sameSequence =
    facts.mp4Sequence.length === facts.jianyingSequence.length &&
    facts.mp4Sequence.every((assetId, index) => assetId === facts.jianyingSequence[index]);
  checks.push(
    sameSequence
      ? make("delivery_parity_sequence", "C", "pass", "两侧段序一致")
      : make("delivery_parity_sequence", "C", "fail", "两侧段序不一致", {
          mp4Sequence: facts.mp4Sequence,
          jianyingSequence: facts.jianyingSequence,
        })
  );
  return checks;
}
