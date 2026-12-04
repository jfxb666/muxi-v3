import { describe, expect, it } from "vitest";
import { canonicalJson, deliveryKeyOf, profileDigestOf, sha256Hex } from "../src/main/edit-plan/canonical";
import type { CepSpec } from "../src/main/edit-plan/schemas";
import { fingerprintLine, reconcileDeliveryFingerprint } from "../src/main/services/delivery-fingerprint";

const specBase = {
  sources: [],
  segments: [],
  style: { canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1 }, fill: "fit", tracks: { main: 0, outro: 1, template: 2 } },
  audio: { mode: "source", sampleRate: 48000, channels: 2, gapToleranceMs: 0 },
  captions: { mode: "none", source: "manual", segments: [] },
  outro: null,
  template: null,
  delivery: { profileVersion: 1, mp4: {}, jianying: {} },
};

const spec = specBase as unknown as CepSpec;
const specSha256 = sha256Hex(canonicalJson(spec));
const key = deliveryKeyOf(specSha256, "mp4", profileDigestOf(spec, "mp4"));

const job = { target: "mp4" as const, specSha256, deliveryKey: key, profileVersion: 1 };

describe("reconcileDeliveryFingerprint", () => {
  it("全部对得上 → consistent", () => {
    const report = reconcileDeliveryFingerprint({ job, plan: { specSha256, spec } });
    expect(report.status).toBe("consistent");
    expect(report.items.every((item) => item.status === "pass")).toBe(true);
    expect(fingerprintLine(report)).toBe("交付指纹自洽");
  });

  it("任务记的是旧版本指纹 → drifted，并指出两个值", () => {
    const report = reconcileDeliveryFingerprint({
      job: { ...job, specSha256: "b".repeat(64) },
      plan: { specSha256, spec },
    });
    expect(report.status).toBe("drifted");
    const item = report.items.find((entry) => entry.id === "spec_sha");
    expect(item?.status).toBe("fail");
    expect(item?.actual).toBe("b".repeat(64));
    expect(fingerprintLine(report)).toContain("旧版本");
  });

  it("spec_json 被改过但 spec_sha256 没变 → spec_recompute fail", () => {
    const tampered = {
      ...specBase,
      captions: { ...specBase.captions, mode: "burned_in" },
    } as unknown as CepSpec;
    const report = reconcileDeliveryFingerprint({ job, plan: { specSha256, spec: tampered } });
    expect(report.items.find((entry) => entry.id === "spec_recompute")?.status).toBe("fail");
    expect(report.status).toBe("drifted");
  });

  it("同一指纹、不同交付参数 → delivery_key fail（同一版本被两种参数使用过）", () => {
    const otherKey = deliveryKeyOf(specSha256, "mp4", "0".repeat(64));
    const report = reconcileDeliveryFingerprint({
      job: { ...job, deliveryKey: otherKey },
      plan: { specSha256, spec },
    });
    expect(report.items.find((entry) => entry.id === "delivery_key")?.status).toBe("fail");
  });

  it("参数版本不一致 → profile_version fail", () => {
    const report = reconcileDeliveryFingerprint({
      job: { ...job, profileVersion: 2 },
      plan: { specSha256, spec },
    });
    expect(report.items.find((entry) => entry.id === "profile_version")?.status).toBe("fail");
  });

  it("形状不认识 → unknown 而不是「自洽」（不知道不等于没问题）", () => {
    const shapeless = { delivery: {} } as unknown as CepSpec;
    const shapelessSha = sha256Hex(canonicalJson(shapeless));
    const report = reconcileDeliveryFingerprint({
      job: { ...job, specSha256: shapelessSha },
      plan: { specSha256: shapelessSha, spec: shapeless },
    });
    expect(report.status).toBe("unknown");
    expect(fingerprintLine(report)).toContain("无法核对");
  });
});
