import { describe, expect, it } from "vitest";
import { resolveCandidateShortcut } from "../src/renderer/src/lib/candidate-shortcuts";

const el = (tagName: string, props: { isContentEditable?: boolean } = {}) => ({
  tagName,
  isContentEditable: props.isContentEditable ?? false,
});

describe("resolveCandidateShortcut", () => {
  it("navigates with arrow keys from a neutral focus (body)", () => {
    expect(resolveCandidateShortcut("ArrowLeft", el("BODY"))).toBe("prev");
    expect(resolveCandidateShortcut("ArrowRight", el("BODY"))).toBe("next");
  });

  it("toggles play with Space from a neutral focus", () => {
    expect(resolveCandidateShortcut(" ", el("BODY"))).toBe("toggle-play");
    expect(resolveCandidateShortcut(" ", null)).toBe("toggle-play");
  });

  it("ignores unrelated keys", () => {
    expect(resolveCandidateShortcut("Enter", el("BODY"))).toBeNull();
    expect(resolveCandidateShortcut("ArrowUp", el("BODY"))).toBeNull();
    expect(resolveCandidateShortcut("a", el("BODY"))).toBeNull();
  });

  it("never intercepts keys while typing in form controls", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(resolveCandidateShortcut("ArrowLeft", el(tag))).toBeNull();
      expect(resolveCandidateShortcut("ArrowRight", el(tag))).toBeNull();
      expect(resolveCandidateShortcut(" ", el(tag))).toBeNull();
    }
  });

  it("never intercepts keys in contenteditable targets", () => {
    expect(resolveCandidateShortcut("ArrowRight", el("DIV", { isContentEditable: true }))).toBeNull();
    expect(resolveCandidateShortcut(" ", el("DIV", { isContentEditable: true }))).toBeNull();
  });

  it("keeps native video behavior when the player is focused", () => {
    expect(resolveCandidateShortcut("ArrowRight", el("VIDEO"))).toBeNull();
    expect(resolveCandidateShortcut(" ", el("VIDEO"))).toBeNull();
  });

  it("keeps native Space activation on buttons and links (no accidental review actions)", () => {
    expect(resolveCandidateShortcut(" ", el("BUTTON"))).toBeNull();
    expect(resolveCandidateShortcut(" ", el("A"))).toBeNull();
    // 方向键在按钮聚焦时仍可导航候选。
    expect(resolveCandidateShortcut("ArrowRight", el("BUTTON"))).toBe("next");
    expect(resolveCandidateShortcut("ArrowLeft", el("A"))).toBe("prev");
  });

  it("is fully disabled while a dialog is open", () => {
    const options = { dialogOpen: true };
    expect(resolveCandidateShortcut("ArrowLeft", el("BODY"), options)).toBeNull();
    expect(resolveCandidateShortcut("ArrowRight", el("BODY"), options)).toBeNull();
    expect(resolveCandidateShortcut(" ", el("BODY"), options)).toBeNull();
    expect(resolveCandidateShortcut(" ", el("BUTTON"), options)).toBeNull();
  });

  it("handles lowercase or missing tag names defensively", () => {
    expect(resolveCandidateShortcut("ArrowRight", { tagName: "body" })).toBe("next");
    expect(resolveCandidateShortcut(" ", {})).toBe("toggle-play");
    expect(resolveCandidateShortcut(" ", { tagName: null })).toBe("toggle-play");
  });
});
