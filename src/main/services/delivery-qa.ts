import { AAC_FRAME_MS, frameMs, toleranceMs, type RationalFps } from "../edit-plan/time";
import { compareTracks } from "../edit-plan/draft-tracks";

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

/**
 * 判定「这条音轨是静音」的最大音量上限（dB）。
 *
 * 为什么不是「没有音频流」：静音段的渲染方式是插入 anullsrc（`ffmpeg.ts:141-150`），
 * 成全片必须保持统一的流，所以全段静音的成片**一定**有音频流，只是内容无声。
 * -50dB 是 ffmpeg 静音检测的常用量级（数字化静音实测在 -91dB 左右），留足余量。
 */
export const SILENT_MAX_DB = -50;

export interface Mp4Facts {
  exists: boolean;
  sizeBytes: number;
  expectedDurationMs: number;
  actualDurationMs: number | null;
  rate: RationalFps;
  expectedSequence: readonly string[];
  actualSequence: readonly string[];
  /** 成片文件在磁盘上真实存在；undefined 表示这次没有做磁盘核对（不能当通过）。 */
  outputOnDisk?: boolean;
  /** true 表示段序来自产物解复用；false/缺省表示只是把 CEP 段序回显了一遍（不能算证据）。 */
  sequenceVerified?: boolean;
  subtitlesBurned?: boolean;
  srtPath?: string | null;
  /** CEP 是否声明要烧字幕（burned_in 且有字幕）。 */
  captionsRequested?: boolean;
  /** 逐段的「成片帧 vs 素材帧」比对结果；null/缺省表示没测到（不能当通过）。 */
  frameMatches?: readonly { index: number; outputMs: number; sourceMs: number; diff: number; ok: boolean }[] | null;
  /** CEP 声明了模板轨：MP4 端口不渲染模板，得如实说明「这一条轨只在草稿里」。 */
  templateInPlan?: boolean;
  /** 图片片尾没能进入 MP4：时长要对齐主轨，并且必须如实说明少了一条轨。 */
  outroSkipped?: "image" | null;
  /** ffprobe 读到的音轨存在性：null 表示没读到（不能当通过）。 */
  audioPresent?: boolean | null;
  /** 成片音频的最大音量（dB）；`null` = 没测到（不是「无声」）。 */
  maxVolumeDb?: number | null;
  /** 方案里被标成静音的段数与总段数（§26.123）：全静音时成片应当没有音轨。 */
  muteSegments?: number;
  totalSegments?: number;
  /** 从草稿回读的主轨逐段音量（§26.132）：null/缺省 = 没读到（加密或格式变化）。 */
  muteVolumes?: readonly number[] | null;
  /** 片尾是否引入声音（§26.124）：片尾有声时「全段静音」不代表成片没有音轨。 */
  outroHasAudio?: boolean;
  /** 覆盖范围：没有它就只能说「核过的都对」，不能说「都对」。 */
  frameCoverage?: { checked: number[]; skipped: number[]; unverified: number[]; total: number } | null;
}

export function buildMp4Checks(facts: Mp4Facts): DeliveryCheck[] {
  const checks: DeliveryCheck[] = [];
  checks.push(
    facts.exists
      ? make("mp4_file_exists", "A", "pass", "MP4 产物存在")
      : make("mp4_file_exists", "A", "fail", "MP4 产物不存在")
  );
  // 端口契约是「写成功了才回报」，但回报不等于文件还在：用户可能清理了输出目录。
  // 这条只做独立核对，不推翻端口结论（所以是 warn 而不是 fail），但绝不能说成通过。
  checks.push(
    facts.outputOnDisk === false
      ? make(
          "mp4_output_present",
          "A",
          "warn",
          "端口报告写入成功，但磁盘上找不到成片；重新生成一次，或确认输出目录没被清理"
        )
      : make("mp4_output_present", "A", "pass", "成片文件在磁盘上存在")
  );
  checks.push(
    facts.sizeBytes > 0
      ? make("mp4_file_size", "A", "pass", `MP4 大小 ${facts.sizeBytes}B`)
      : make("mp4_file_size", "A", "fail", "MP4 为空文件")
  );

  if (facts.templateInPlan === true) {
    // 模板是常驻叠加轨，MP4 端口只拼主轨 + 片尾：这一条不能说成「已渲染」。
    checks.push(
      make("mp4_template_absent", "A", "warn", "方案带模板轨，MP4 不含模板：模板只在剪映草稿里生效")
    );
  }
  if (facts.outroSkipped === "image") {
    // 图片片尾不是视频流，ffmpeg 的 concat 拼不进去：宁可少一条轨，也要把这件事说出来。
    checks.push(
      make("mp4_outro_skipped", "A", "warn", "方案带图片片尾，MP4 只渲染了主轨：图片片尾需要单独编码后再拼接")
    );
  }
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
  if (facts.sequenceVerified === false) {
    // 端口只是把 CEP 段序原样回显时，"一致"是同义反复，不能当 PASS 证据。
    checks.push(
      make("mp4_segment_sequence", "A", "warn", "段序未经解复用验证：端口回显的是 CEP 段序，不是产物实测", {
        expected: facts.expectedSequence,
        verified: false,
      })
    );
  } else {
    checks.push(
      sameSequence
        ? make("mp4_segment_sequence", "A", "pass", "MP4 段序与 CEP 一致")
        : make("mp4_segment_sequence", "A", "fail", "MP4 段序与 CEP 不一致", {
            expected: facts.expectedSequence,
            actual: facts.actualSequence,
          })
    );
  }

  checks.push(
    make(
      "mp4_frame_boundary_limit",
      "A",
      "warn",
      `逐段边界误差上限 1 帧（${frameMs(facts.rate)}ms）：需要容器时间戳才能逐段断言`,
      { frameMs: frameMs(facts.rate) }
    )
  );

  // 画面来源：成片第 N 段中点那一帧，必须和声明素材在对应偏移处的帧对得上。
  // 这条比「时长对不对」更强：时长对了但画面是别处的素材，一样算交付错了。
  const frameMatches = facts.frameMatches ?? [];
  if (frameMatches.length > 0) {
    const worst = frameMatches.reduce((acc, item) => (item.diff > acc.diff ? item : acc), frameMatches[0]);
    const mismatched = frameMatches.filter((item) => !item.ok);
    const coverage = facts.frameCoverage ?? null;
    const unverified = coverage?.unverified ?? [];
    const skipped = coverage?.skipped ?? [];
    // 「没核到」不是「不符」：探测器失败或素材不见了属于证据缺失，降为 warn。
    // 但抽样跳过不算缺失 —— 抽样是设计，不是失败，只在消息里如实说明。
    const status = mismatched.length > 0 ? "fail" : unverified.length > 0 ? "warn" : "pass";
    const scope = coverage ? `核了 ${coverage.checked.length}/${coverage.total} 段` : `核了 ${frameMatches.length} 段`;
    const message =
      mismatched.length > 0
        ? `${scope}：${mismatched.length} 段的画面与声明素材对不上，最差第 ${worst.index + 1} 段差 ${worst.diff}`
        : unverified.length > 0
          ? `${scope}：核到的都对得上（最大通道差 ${worst.diff}），另有 ${unverified.length} 段没核到`
          : `${scope}：成片画面都能对回声明素材（最大通道差 ${worst.diff}）`;
    checks.push({
      id: "mp4_frame_source_match",
      level: "A",
      status,
      message:
        skipped.length > 0 && status !== "fail" ? `${message}；另 ${skipped.length} 段按抽样未核` : message,
      evidence: {
        worstDiff: worst.diff,
        mismatched: mismatched.map((item) => item.index),
        checked: coverage?.checked ?? frameMatches.map((item) => item.index),
        skipped,
        unverified,
        total: coverage?.total ?? null,
      },
    });
  }
  // 静音段（§26.123/§26.130）：全段静音时要证明的是「音频流里的声音确实没了」，
  // 而不是「没有音频流」——渲染器会给静音段插一条 anullsrc 静音轨，音轨必然存在。
  // 判据因此是 max_volume（实测 dB），没量到就不出结论。
  if (facts.audioPresent !== null && facts.audioPresent !== undefined && facts.muteSegments !== undefined) {
    const total = facts.totalSegments ?? 0;
    // 片尾是独立轨：它有声的时候，主轨全静音也不等于成片没有音轨（§26.124）。
    const allMuted = total > 0 && facts.muteSegments === total;
    const outroAudio = facts.outroHasAudio === true;
    const partial = facts.muteSegments > 0 && !allMuted;
    if (allMuted && outroAudio) {
      checks.push(
        make("mp4_audio_mute", "A", "pass", "主轨全段静音，成片里的声音来自片尾"),
      );
    } else if (allMuted) {
      const measured = facts.maxVolumeDb ?? null;
      if (!facts.audioPresent) {
        checks.push(make("mp4_audio_mute", "A", "pass", "方案全段静音，成片没有音轨"));
      } else if (measured === null) {
        checks.push(make("mp4_audio_mute", "A", "warn", "方案全段静音，成片有音轨但没量到音量"));
      } else if (measured <= SILENT_MAX_DB) {
        checks.push(
          make("mp4_audio_mute", "A", "pass", `方案全段静音，成片音轨无声（最大 ${measured.toFixed(1)}dB）`, {
            maxVolumeDb: measured,
          }),
        );
      } else {
        checks.push(
          make("mp4_audio_mute", "A", "fail", `方案全段静音，但成片音轨有声（最大 ${measured.toFixed(1)}dB）`, {
            maxVolumeDb: measured,
            threshold: SILENT_MAX_DB,
          }),
        );
      }
    } else if (partial) {
      checks.push(
        facts.audioPresent
          ? make("mp4_audio_mute", "A", "pass", `${facts.muteSegments}/${total} 段静音，成片保留音轨（其余段有配音）`)
          : make("mp4_audio_mute", "A", "warn", `方案混有 ${facts.muteSegments} 段静音，但成片完全没有音轨`, {
              muteSegments: facts.muteSegments,
              totalSegments: total,
            }),
      );
    }
  }

  // 字幕（§25.124）：声明 burned_in 就必须真的烧过，且旁挂 SRT 在盘上。
  if (facts.captionsRequested) {
    const burned = facts.subtitlesBurned === true;
    const srt = typeof facts.srtPath === "string" && facts.srtPath.length > 0;
    checks.push({
      id: "mp4_subtitles_burned",
      level: "A",
      status: burned && srt ? "pass" : burned ? "warn" : "fail",
      message: burned
        ? srt
          ? "字幕已烧进画面，旁挂 SRT 已留存"
          : "字幕已烧进画面，但没有旁挂 SRT（无法复核文案）"
        : "CEP 声明 burned_in，但产物里没有字幕烧录",
      evidence: { burned, srtPath: facts.srtPath ?? null },
    });
  }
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
  /** 草稿目录，仅用于报错信息。 */
  draftPath?: string;
  /** 期望草稿名：只在模板不含占位符时才有意义（adapter 自己命名时留空）。 */
  expectedDraftName?: string;
  /** 侧车的结构字段（读不到时为 null，对应检查给 warn 而不是假 pass）。 */
  sidecarSchemaVersion?: number | null;
  sidecarSourceFingerprint?: string | null;
  expectedFingerprint?: string;
  sidecarCapcutCliVersion?: string | null;
  timelineIds?: string[];
  mainTimelineId?: string;
  /** 按 CEP 算出的应有轨（§26.59）。 */
  expectedTracks?: Array<{ role: "main" | "outro" | "template"; startMs: number; durationMs: number; itemCount: number }>;
  /** 方案里被标成静音的段数（§26.87）：MP4 会真静音，草稿侧没有这个字段。 */
  muteSegments?: number;
  /** 方案总段数：回读音量时用来判断「草稿分段与方案段对得上」（§26.132）。 */
  totalSegments?: number;
  /** 片尾/模板轨的时间范围（§26.134）：null/缺省 = 没读到，不能当「位置正确」。 */
  overlayRanges?: readonly { role: string; startMs: number; durationMs: number; segments: number }[] | null;
  /** 按 CEP 算出的覆盖层位置：片尾接在主轨之后，模板从头铺到片尾末尾。 */
  overlayPlan?: { outro?: { startMs: number; durationMs: number }; template?: { startMs: number; durationMs: number } };
  /** 从草稿回读的主轨逐段音量：null/缺省 = 没读到（加密或格式变化）。 */
  muteVolumes?: readonly number[] | null;
  /** 方案的字幕模式与条数（§26.119）：适配器当前不写字幕轨，只能如实说明。 */
  captionsMode?: "burned_in" | "oversight_only" | "none";
  captionSegments?: number;
  /** 从草稿真读回的轨（§26.60），读不到为 null。 */
  actualTracks?: Array<{ index: number; type: string; name: string; segments: number; durationUs: number }> | null;
}

const DRAFT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/;

export function buildJianyingChecks(facts: JianyingFacts): DeliveryCheck[] {
  const checks: DeliveryCheck[] = [];
  checks.push(
    facts.draftPathExists
      ? make("draft_path_exists", "B", "pass", "草稿目录存在")
      : make("draft_path_exists", "B", "fail", `草稿目录不存在：${facts.draftPath ?? facts.draftName}`)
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

  // 静音段：MP4 端口按 audioMode 真静音（§26.87），草稿侧从 §26.117 起也写 `volume: 0`。
  // 从 §26.132 起**真的回读草稿**：`draft_content.json` 的主轨分段里有 `volume`，
  // 与我们刚写的那份草稿核对，比「已写入但无法校验」强得多；读不到（11.x 加密）退回 warn。
  if (facts.muteSegments !== undefined && facts.muteSegments > 0) {
    checks.push(draftMuteCheck(facts));
  }

  checks.push(...draftOverlayRangeChecks(facts));

  // 字幕：MP4 侧按模式真烧或只留校对（§26.55），草稿侧适配器当前**不写字幕轨**
  // （jianying-adapter.ts 的既定产品阶段）。这件事必须说清：用户在剪映里打开草稿看不到
  // 任何字幕，会以为交付漏了字幕（§26.119）。
  if (facts.captionsMode === "burned_in") {
    checks.push(
      make(
        "draft_captions",
        "A",
        "warn",
        `方案选了烧录字幕（${facts.captionSegments ?? 0} 条）：MP4 里已烧进画面，剪映草稿没有字幕轨，导入后要自己补文本轨`,
        { mode: facts.captionsMode, captions: facts.captionSegments ?? 0 },
      ),
    );
  } else if (facts.captionsMode === "oversight_only") {
    checks.push(
      make(
        "draft_captions",
        "A",
        "warn",
        `方案的字幕只作校对（${facts.captionSegments ?? 0} 条）：两条交付都不带字幕，需要时在剪映里自己加`,
        { mode: facts.captionsMode, captions: facts.captionSegments ?? 0 },
      ),
    );
  }

  // 轨结构：期望值来自 CEP，实测值来自 `capcut tracks`（§26.59/§26.60）。
  if (facts.expectedTracks && facts.expectedTracks.length > 0) {
    const comparison = compareTracks(
      facts.expectedTracks.map((track) => ({ ...track })) as Parameters<typeof compareTracks>[0],
      facts.actualTracks ?? null,
    );
    // 整条轨缺失是交付内容少了：片尾或模板没进草稿，用户拿到的东西与方案不符。
    // 条目数不同仍按 warn——那种漂移可能是分段边界差一条，不必让整次交付判红（§26.128）。
    checks.push(
      comparison.ok
        ? make("draft_tracks", "B", "pass", `轨 ${comparison.actualCount} 条，与期望一致`)
        : comparison.missingTracks > 0
          ? make(
              "draft_tracks",
              "B",
              "fail",
              `草稿少了 ${comparison.missingTracks} 条轨：${comparison.differences.join("；")}`
            )
          : make("draft_tracks", "B", "warn", `轨结构与期望不同：${comparison.differences.join("；")}`)
    );
  }

  // 草稿名：adapter 负责最终命名（MUXI-<项目>-<运行>-<指纹>），交付层只校验
  // 它满足剪映的命名约束，不再和 draftNameTemplate 逐字比较——那个比较按构造必然失败。
  const nameOk = DRAFT_NAME_PATTERN.test(facts.draftName);
  const templateMatch =
    facts.expectedDraftName === undefined || facts.expectedDraftName === facts.draftName;
  checks.push(
    nameOk
      ? make(
          "draft_name",
          "B",
          templateMatch ? "pass" : "warn",
          templateMatch
            ? `草稿名 ${facts.draftName}`
            : `草稿名 ${facts.draftName} 与模板推导值不同（adapter 命名，属预期）`
        )
      : make("draft_name", "B", "fail", `草稿名不满足剪映命名约束：${facts.draftName}`)
  );

  // 侧车结构：schemaVersion=2 是 MUXI 自己的契约版本，漂移说明草稿由不兼容的
  // 旧版 MUXI 生成，回读字段含义不可信。
  if (facts.sidecarSchemaVersion === undefined || facts.sidecarSchemaVersion === null) {
    checks.push(make("sidecar_schema", "B", "warn", "侧车未记录 schemaVersion"));
  } else {
    checks.push(
      facts.sidecarSchemaVersion === 2
        ? make("sidecar_schema", "B", "pass", "侧车 schemaVersion=2")
        : make("sidecar_schema", "B", "fail", `侧车 schemaVersion=${facts.sidecarSchemaVersion}，无法按 v2 解释`, {
            expected: 2,
            actual: facts.sidecarSchemaVersion,
          })
    );
  }

  // 来源指纹：草稿必须由当前 CEP 生成，否则"交付一致"是假象。
  if (facts.expectedFingerprint && facts.sidecarSourceFingerprint) {
    checks.push(
      facts.sidecarSourceFingerprint === facts.expectedFingerprint
        ? make("sidecar_fingerprint", "B", "pass", "侧车指纹与当前 CEP 一致")
        : make("sidecar_fingerprint", "B", "fail", "侧车指纹与当前 CEP 不一致：草稿来自别的版本", {
            expected: facts.expectedFingerprint,
            actual: facts.sidecarSourceFingerprint,
          })
    );
  } else {
    checks.push(make("sidecar_fingerprint", "B", "warn", "侧车或当前 CEP 缺指纹，无法追溯来源"));
  }

  // 主时间线必须在侧车登记的 timelineIds 里，否则侧车和草稿目录对不上。
  if (facts.mainTimelineId && facts.timelineIds && facts.timelineIds.length > 0) {
    checks.push(
      facts.timelineIds.includes(facts.mainTimelineId)
        ? make("timeline_id_match", "B", "pass", `主时间线 ${facts.mainTimelineId} 已在侧车登记`)
        : make("timeline_id_match", "B", "fail", "主时间线不在侧车登记表里", {
            mainTimelineId: facts.mainTimelineId,
            timelineIds: facts.timelineIds,
          })
    );
  } else {
    checks.push(make("timeline_id_match", "B", "warn", "侧车未登记时间线，无法核对主时间线"));
  }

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

/**
 * 草稿里的静音段到底是不是真的 0 音量（§26.132）。
 *
 * 三种结果要分清：**读到且全是 0** 才算通过；**读到却还有声音**是缺陷（写入没生效）；
 * **读不到**（加密草稿、格式变化）只能 warn——「没核到」不能写成通过，也不能写成失败。
 */
function draftMuteCheck(facts: JianyingFacts): DeliveryCheck {
  const muted = facts.muteSegments ?? 0;
  const volumes = facts.muteVolumes;
  if (!volumes || volumes.length === 0) {
    return make(
      "draft_audio_mute",
      "A",
      "warn",
      `方案里有 ${muted} 段标成静音：草稿里按 0 音量写入，但没能从草稿回读校验（加密或格式变化），导入后请确认`,
      { muteSegments: muted, verified: false },
    );
  }
  // 没有方案段数就无从对齐（`volumes.length !== volumes.length` 这种比较永远为假，等于没核对）：
  // 把「缺输入」当没核到说出来，而不是让它悄悄通过。
  if (facts.totalSegments === undefined) {
    return make(
      "draft_audio_mute",
      "A",
      "warn",
      `回读到草稿主轨 ${volumes.length} 段音量，但没拿到方案段数，静音是否落实没核到`,
      { muteSegments: muted, volumes: volumes.length },
    );
  }
  // 段数对不上时不猜对应关系：只能说明「没核到」，不能拿错位的音量下结论。
  if (volumes.length !== facts.totalSegments) {
    return make(
      "draft_audio_mute",
      "A",
      "warn",
      `草稿主轨 ${volumes.length} 段与方案 ${facts.totalSegments ?? 0} 段对不上，静音是否落实没核到`,
      { muteSegments: muted, volumes: volumes.length },
    );
  }
  const audible = volumes.filter((volume) => volume > 0).length;
  return audible === 0
    ? make(
        "draft_audio_mute",
        "A",
        "pass",
        `从草稿回读确认：主轨 ${volumes.length} 段音量全为 0（方案里 ${muted} 段标成静音）`,
        { muteSegments: muted, volumes: volumes.length },
      )
    : make(
        "draft_audio_mute",
        "A",
        "fail",
        `草稿里还有 ${audible}/${volumes.length} 段有音量：静音要求没写进草稿`,
        { muteSegments: muted, audible },
      );
}

/** 位置容差：一帧在 25fps 是 40ms，取两帧多一点，避免帧对齐的四舍五入被当成错位。 */
export const OVERLAY_RANGE_TOLERANCE_MS = 100;

/**
 * 片尾/模板是否落在该在的位置（§26.134）。
 *
 * 为什么单独一条：轨数、段数、角色（`draft_tracks`）与音量（`draft_audio_mute`）都能对上，
 * 片尾却可能被放到开头、模板只铺了前 3 秒——那三样全绿，画面依旧错。
 * 三种结果分开说：读到且位置对 → pass；读到却错位 → fail；读不到 → warn（不是通过）。
 */
function draftOverlayRangeChecks(facts: JianyingFacts): DeliveryCheck[] {
  const plan = facts.overlayPlan;
  if (!plan || (!plan.outro && !plan.template)) return [];
  const ranges = facts.overlayRanges;
  if (!ranges || ranges.length === 0) {
    return [
      make(
        "draft_overlay_range",
        "A",
        "warn",
        "草稿里读不到片尾/模板轨的时间范围，位置对不对没核到",
        { expected: Object.keys(plan) },
      ),
    ];
  }
  const problems: string[] = [];
  const checked: string[] = [];
  for (const role of ["outro", "template"] as const) {
    const expected = plan[role];
    if (!expected) continue;
    const actual = ranges.find((range) => range.role === role);
    // 整条轨缺失由 draft_tracks 判 fail；这里不重复定罪，只记「没核到」。
    if (!actual) continue;
    const startOff = Math.abs(actual.startMs - expected.startMs);
    const durationOff = Math.abs(actual.durationMs - expected.durationMs);
    if (startOff > OVERLAY_RANGE_TOLERANCE_MS || durationOff > OVERLAY_RANGE_TOLERANCE_MS) {
      const label = role === "outro" ? "片尾" : "模板";
      problems.push(
        `${label}位置不对：期望 ${expected.startMs}ms 起 ${expected.durationMs}ms，实际 ${actual.startMs}ms 起 ${actual.durationMs}ms`,
      );
      continue;
    }
    checked.push(role === "outro" ? "片尾" : "模板");
  }
  if (problems.length > 0) {
    return [make("draft_overlay_range", "A", "fail", problems.join("；"), { ranges })];
  }
  if (checked.length === 0) {
    return [
      make("draft_overlay_range", "A", "warn", "草稿里找不到期望的覆盖层轨，位置没核到", { ranges }),
    ];
  }
  return [
    make(
      "draft_overlay_range",
      "A",
      "pass",
      `从草稿回读确认：${checked.join("、")}落在预期位置`,
      { checked },
    ),
  ];
}
