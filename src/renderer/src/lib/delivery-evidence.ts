/**
 * 把 QA checks 里「最值得给人看的那几条」翻译成卡片上的证据 chip。
 *
 * 为什么不直接把 checks 全列出来：A 类有十几条，全列等于没列。人在看交付结果时
 * 只关心三件事——画面是不是我选的那些段、草稿结构与 lint 过没过、两侧时长是否一致。
 * 其余的（文件存在、大小、可解码）已经是失败即拦的门槛，没必要占用视觉。
 *
 * 关键取舍：**没有证据要显式说「未校验」**，而不是干脆不显示这条 chip。
 * 「没显示」和「显示为未校验」在用户眼里差别很大，前者会被读成「一切正常」。
 */

export type EvidenceTone = "mint" | "warning" | "danger" | "neutral";

export interface EvidenceChip {
  id: string;
  label: string;
  tone: EvidenceTone;
  detail: string;
}

export interface CheckLike {
  id: string;
  status: string;
  message?: string;
  /** A 类 = 「够用但仍然不一样」的那一档差异提示（§26.120）。 */
  level?: string;
}

const TONE_BY_STATUS: Record<string, EvidenceTone> = {
  pass: "mint",
  warn: "warning",
  fail: "danger",
};

function chip(
  id: string,
  label: string,
  status: string | undefined,
  detail: string,
  missingLabel = "未校验",
  missingDetail = "没有这条证据（不代表通过）",
): EvidenceChip {
  if (!status) return { id, label: missingLabel, tone: "neutral", detail: missingDetail };
  return { id, label, tone: TONE_BY_STATUS[status] ?? "neutral", detail };
}

/** A 类 warn 的汇总 chip（§26.120/§26.121）：交付成立，但两条链路或两侧内容不一样。 */
function notesChip(checks: readonly CheckLike[] | null | undefined): EvidenceChip | null {
  const notes = (checks ?? []).filter((check) => check.level === "A" && check.status === "warn");
  if (notes.length === 0) return null;
  return {
    id: "notes",
    label: `${notes.length} 条交付差异`,
    tone: "warning",
    detail: notes.map((check) => check.message ?? check.id).join("；"),
  };
}

export function deliveryEvidence(
  checks: readonly CheckLike[] | null | undefined,
  target: "mp4" | "jianying",
): EvidenceChip[] {
  const byId = new Map((checks ?? []).map((check) => [check.id, check]));
  const chips: EvidenceChip[] = [];

  if (target === "mp4") {
    const frame = byId.get("mp4_frame_source_match");
    chips.push(
      chip(
        "frame-source",
        // warn 的语义是「核到的都对，但不是全部核到」——标签必须自己说出这层，
        // 否则黄灯配「已核」会被读成「全核过了，只是有点小问题」。
        frame?.status === "fail" ? "画面来源不符" : frame?.status === "warn" ? "画面来源部分核到" : "画面来源已核",
        frame?.status,
        frame?.message ?? "",
        "画面来源未核",
        "没有做逐段比对（抽样上限、缺素材或多个端口未执行）",
      ),
    );
    const sequence = byId.get("mp4_segment_sequence");
    // 段序 check 的 pass 本身也可能是「回显不是证据」，所以只在 warn 时出 chip
    if (sequence && sequence.status !== "pass") {
      chips.push(chip("sequence", "段序未验证", sequence.status, sequence.message ?? ""));
    }
    // MP4 侧也有 A 类差异（片尾是图片只能跳过、方案带模板但 MP4 不含模板），
    // 之前这些提示同样只躺在 checks 里（§26.121）。
    const mp4Notes = notesChip(checks);
    if (mp4Notes) chips.push(mp4Notes);
    return chips;
  }

  const sidecar = byId.get("draft_sidecar_present");
  chips.push(chip("sidecar", "侧车就位", sidecar?.status, sidecar?.message ?? "", "侧车缺失"));
  const lint = byId.get("draft_lint");
  chips.push(
    chip("lint", "lint 通过", lint?.status, lint?.message ?? "", "未跑 lint", "草稿没有经过 capcut-cli 自查"),
  );
  const parity = byId.get("delivery_parity_duration");
  if (parity) chips.push(chip("parity", "两侧时长一致", parity.status, parity.message ?? ""));

  // A 类的 warn（静音、帧率、字幕、轨道粒度……）是「交付成立但有差异」，
  // 此前只在失败清单里出现，而失败清单只列 fail——所以这些提示在卡片上一直是隐形的（§26.120）。
  const notes = notesChip(checks);
  if (notes) chips.push(notes);
  return chips;
}
