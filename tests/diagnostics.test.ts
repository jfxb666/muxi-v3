import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.1.0",
    getPath: () => "C:\\Users\\test\\AppData\\Roaming\\muxi-v3",
  },
}));

import { sanitizeDiagnosticText } from "../src/main/services/diagnostics-service";

describe("diagnostics sanitization", () => {
  it("redacts API keys and Windows or user-home paths", () => {
    const text = [
      "request failed sk-abcdefghijklmnop at C:\\Users\\alice\\Videos\\secret.mp4",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
      "frame saved to /Users/alice/Movies/frame.jpg",
    ].join("\n");
    const sanitized = sanitizeDiagnosticText(text);

    expect(sanitized).toContain("sk-***REDACTED***");
    expect(sanitized).toContain("Bearer ***REDACTED***");
    expect(sanitized).toContain("[local-path]");
    expect(sanitized).not.toContain("C:\\Users\\alice");
    expect(sanitized).not.toContain("/Users/alice");
  });
});
