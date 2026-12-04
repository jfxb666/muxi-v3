import { deliveryKeyOf, profileDigestOf, sha256Hex, canonicalJson } from "../edit-plan/canonical";
import type { CepSpec } from "../edit-plan/schemas";

/**
 * 交付指纹核对（§25.126）。
 *
 * `delivery_jobs` 里存着 `spec_sha256`、`delivery_key`、`profile_version`；`edit_plans` 里
 * 存着那份 spec 本身。三者**都可以独立重算**，所以「这条任务到底在交付哪一版」是可以被
 * 事后证伪的——不需要信任任何一条记录，只要重算一遍再比。
 *
 * 这一层只比对、不修改。核对失败不是「修数据」的理由：把 job 的指纹改成计划的值，只
 * 会让真正的漂移消失在同一秒里。
 */
export interface FingerprintItem {
  id: "spec_sha" | "spec_recompute" | "delivery_key" | "profile_version";
  status: "pass" | "fail" | "warn";
  message: string;
  expected?: string;
  actual?: string;
}

export interface FingerprintReport {
  status: "consistent" | "drifted" | "unknown";
  items: FingerprintItem[];
}

export interface ReconcileInput {
  job: {
    target: "mp4" | "jianying";
    specSha256: string;
    deliveryKey: string;
    profileVersion: number;
  };
  plan: {
    specSha256: string;
    spec: unknown;
  };
}

export function reconcileDeliveryFingerprint({ job, plan }: ReconcileInput): FingerprintReport {
  const items: FingerprintItem[] = [];

  items.push({
    id: "spec_sha",
    status: job.specSha256 === plan.specSha256 ? "pass" : "fail",
    message:
      job.specSha256 === plan.specSha256
        ? "任务与计划指向同一份 CEP"
        : "任务记录的 CEP 指纹与计划当前指纹不同（任务交付的是旧版本，或计划被改写）",
    expected: plan.specSha256,
    actual: job.specSha256,
  });

  // 计划自己的 spec 能不能重算回它声明的指纹：篡改过的 spec_json 会在这里露馅。
  const recomputed = sha256Hex(canonicalJson(plan.spec));
  items.push({
    id: "spec_recompute",
    status: recomputed === plan.specSha256 ? "pass" : "fail",
    message:
      recomputed === plan.specSha256
        ? "计划内容与它声明的指纹一致"
        : "计划内容无法重算回声明的指纹（spec_json 与 spec_sha256 不自洽）",
    expected: plan.specSha256,
    actual: recomputed,
  });

  const spec = plan.spec as CepSpec;
  const target = job.target;
  let expectedKey: string | null = null;
  try {
    expectedKey = deliveryKeyOf(job.specSha256, target, profileDigestOf(spec, target));
  } catch {
    expectedKey = null;
  }
  items.push({
    id: "delivery_key",
    status: expectedKey === null ? "warn" : expectedKey === job.deliveryKey ? "pass" : "fail",
    message:
      expectedKey === null
        ? "无法从计划重算交付键（spec.delivery 形状不认识）"
        : expectedKey === job.deliveryKey
          ? "交付键可由计划重算"
          : "交付键与计划重算结果不一致（同一指纹被不同交付参数使用过）",
    expected: expectedKey ?? undefined,
    actual: job.deliveryKey,
  });

  const expectedVersion = spec?.delivery?.profileVersion;
  items.push({
    id: "profile_version",
    status:
      typeof expectedVersion !== "number"
        ? "warn"
        : expectedVersion === job.profileVersion
          ? "pass"
          : "fail",
    message:
      typeof expectedVersion !== "number"
        ? "计划里读不到 profileVersion"
        : expectedVersion === job.profileVersion
          ? "交付参数版本一致"
          : "交付参数版本不一致（同一份 CEP 用了不同的渲染/草稿参数）",
    expected: typeof expectedVersion === "number" ? String(expectedVersion) : undefined,
    actual: String(job.profileVersion),
  });

  const hasFail = items.some((item) => item.status === "fail");
  const hasWarn = items.some((item) => item.status === "warn");
  return {
    status: hasFail ? "drifted" : hasWarn ? "unknown" : "consistent",
    items,
  };
}

/** 一句话结论，给诊断包和界面共用。 */
export function fingerprintLine(report: FingerprintReport): string {
  if (report.status === "consistent") return "交付指纹自洽";
  if (report.status === "drifted") {
    const first = report.items.find((item) => item.status === "fail");
    return `交付指纹不一致：${first?.message ?? "未知项"}`;
  }
  const first = report.items.find((item) => item.status === "warn");
  return `交付指纹无法核对：${first?.message ?? "缺少可比字段"}`;
}
