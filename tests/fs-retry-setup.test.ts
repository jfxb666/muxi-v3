import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("测试期清理重试（§26.42）", () => {
  it("包装后的 rmSync 仍然正常删除目录", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-retry-"));
    fs.writeFileSync(path.join(dir, "a.txt"), "x");
    fs.rmSync(dir, { recursive: true, force: true });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("不吞真正的错误：删不存在的路径且没给 force 时照旧抛 ENOENT", () => {
    const missing = path.join(os.tmpdir(), "muxi-retry-definitely-missing", String(Date.now()));
    expect(() => fs.rmSync(missing, { recursive: true })).toThrowError(/ENOENT/);
  });
});
