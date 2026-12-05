import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EditPlanView } from "../src/main/services/edit-plan-service";
import { sourcesPresent } from "../src/main/services/delivery-preflight";

/**
 * 预检的「素材可读」也要看片尾/模板（§26.95）。
 *
 * 片尾是独立轨，素材不在 `spec.sources` 里：只查 sources 时预检全绿，交付必败
 * （`from-variant` 抛 `source_missing`，或草稿里留下指不到文件的轨）。
 */
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-preflight-overlay-"));

afterEach(() => {
  for (const rel of ["source.mp4", "outro.mp4"]) fs.rmSync(path.join(ROOT, rel), { force: true });
});

function write(files: string[]) {
  for (const rel of files) fs.writeFileSync(path.join(ROOT, rel), "x");
}

const PLAN = {
  id: "p1",
  projectId: "proj",
  spec: {
    sources: [{ relPath: "source.mp4" }],
    outro: { relPath: "outro.mp4", displayName: "片尾" },
    template: null,
  },
} as unknown as EditPlanView;

describe("片尾文件丢了，预检就该红", () => {
  it("主轨与片尾都在 → 通过，条数与文案都含片尾", () => {
    write(["source.mp4", "outro.mp4"]);
    const check = sourcesPresent(PLAN, ROOT);
    expect(check.status).toBe("pass");
    expect(check.message).toContain("含片尾/模板");
    expect(check.evidence).toMatchObject({ count: 2 });
  });

  it("片尾不在 → fail 并点名片尾路径", () => {
    write(["source.mp4"]);
    const check = sourcesPresent(PLAN, ROOT);
    expect(check.status).toBe("fail");
    expect(check.message).toContain("outro.mp4");
    expect(check.evidence).toMatchObject({ missing: ["outro.mp4"] });
  });

  it("片尾路径与主轨相同 → 不重复计数", () => {
    write(["source.mp4"]);
    const plan = { ...PLAN, spec: { ...PLAN.spec, outro: { relPath: "source.mp4" } } } as EditPlanView;
    const check = sourcesPresent(plan, ROOT);
    expect(check.status).toBe("pass");
    expect(check.evidence).toMatchObject({ count: 1 });
  });
});
