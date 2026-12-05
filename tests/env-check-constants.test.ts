import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { EXPECTED_CAPCUT_CLI_VERSION } from "../src/shared/env-check";

describe("环境自检常量（§26.40）", () => {
  it("与适配器钉死的 CLI 版本一致——两处硬编码只靠这条测试对齐", () => {
    const source = fs.readFileSync("src/main/workflows/short-drama-batch/jianying-adapter.ts", "utf8");
    const match = /CAPCUT_CLI_VERSION\s*=\s*"([^"]+)"/.exec(source);
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe(EXPECTED_CAPCUT_CLI_VERSION);
  });
});
