import { readFileSync } from "node:fs";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SCENARIO_PRESETS } from "../../src/shared/duanju-ipc";
import { HomeLaunchpad } from "../../src/renderer/src/components/HomeLaunchpad";
import { AppleProgressHud, AppleSegmentedControl, AppleSwitch } from "../../src/renderer/src/components/AppleUi";
import { ProductionModeSwitch, WorkflowShell } from "../../src/renderer/src/components/WorkflowShell";

const css = readFileSync(new URL("../../src/renderer/src/styles/theme.css", import.meta.url), "utf8");
const noop = () => undefined;

describe("Studio 工作流操作", () => {
  it("步骤与模式分别标出唯一当前项，保留首页和后台入口", () => {
    const html = renderToStaticMarkup(createElement(WorkflowShell, {
      activeView: "mashup", step: 2, inspected: true, hasSession: true,
      onStepChange: noop, onClearError: noop, onHome: noop,
    }, createElement(ProductionModeSwitch, { value: "pro", onChange: noop })));
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(html).toContain('aria-label="工作流步骤"');
    expect(html).toContain('aria-label="生产模式"');
    expect(buttons.filter((button) => button.includes('aria-current="step"'))).toEqual([expect.stringContaining("矩阵体检")]);
    expect(buttons.filter((button) => button.includes('aria-pressed="true"'))).toEqual([expect.stringContaining("专业模式")]);
    expect(buttons.find((button) => button.includes("快速模式"))).toContain('aria-pressed="false"');
    expect(html).toContain("首页");
    const hud = renderToStaticMarkup(createElement(AppleProgressHud, {
      busyLabel: "正在排片", progress: null, onCancel: noop, onMinimize: noop,
    }));
    expect(hud).toContain("缩小到后台");
  });

  it("分段控件与开关的禁用原因可见且与控件关联", () => {
    const segmented = renderToStaticMarkup(createElement(AppleSegmentedControl<string>, {
      value: "one", onChange: noop, steps: true, ariaLabel: "审片步骤",
      options: [
        { value: "one", label: "开头" },
        { value: "two", label: "结尾", disabled: true, disabledReason: "请先选择开头" },
      ],
    }));
    expect(segmented).toContain('aria-current="step"');
    const toggle = renderToStaticMarkup(createElement(AppleSwitch, {
      checked: false, ariaLabel: "片尾", disabled: true, disabledReason: "缺少片尾素材", onChange: noop,
    }));
    expect(toggle).toContain('aria-checked="false"');
    for (const [html, reason] of [[segmented, "请先选择开头"], [toggle, "缺少片尾素材"]]) {
      const disabled = html.match(/<button\b[^>]*disabled=""[^>]*>/)?.[0];
      const hintId = disabled?.match(/aria-describedby="([^"]+)"/)?.[1];
      expect(hintId).toBeTruthy();
      expect(html).toContain(`id="${hintId}"`);
      expect(html).toContain(reason);
    }
  });
});

describe("Studio 首页", () => {
  const base = {
    env: null, recentSessions: [], jobs: [], onEnterSeries: noop, onEnterMashup: noop,
    onOpenSettings: noop, onOpenEnvSetup: noop, onOpenRecent: noop,
  } satisfies ComponentProps<typeof HomeLaunchpad>;

  it("保留双入口、引擎状态和空态，未接线时不显示场景或空的更新入口", () => {
    const html = renderToStaticMarkup(createElement(HomeLaunchpad, base));
    for (const id of ["home-launchpad", "launch-series-btn", "launch-mashup-btn"]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
    for (const label of ["原片短剧切片", "多源爆款混剪", "AI 模型中心", "检测中", "还没有项目"]) {
      expect(html.includes(label), label).toBe(true);
    }
    expect(html).not.toMatch(/Magpie|scenario-preset-grid|检查更新/);
  });

  it("接入回调后按共享预设顺序逐卡显示对应的标题和副标题", () => {
    const html = renderToStaticMarkup(createElement(HomeLaunchpad, { ...base, onStartWithPreset: noop }));
    const cards = Array.from(html.matchAll(/<button\b[^>]*data-preset-id="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g));
    expect(cards).toHaveLength(4);
    expect(cards.map(([, id]) => id)).toEqual(SCENARIO_PRESETS.map((preset) => preset.id));
    for (const [index, preset] of SCENARIO_PRESETS.entries()) {
      const body = cards[index][2];
      expect(body, preset.id).toContain(`>${renderToStaticMarkup(preset.label)}<`);
      expect(body, preset.id).toContain(`<small>${renderToStaticMarkup(preset.tagline)}</small>`);
    }
  });

  it("已有项目可按标题与类型识别，保留更新与快速操作入口", () => {
    const html = renderToStaticMarkup(createElement(HomeLaunchpad, {
      ...base, onStartWithPreset: noop, onOpenUpdateCenter: noop, hasUpdateAvailable: true,
      onOpenCommandPalette: noop, onOpenAnalytics: noop,
      recentSessions: [{
        sessionId: "test-session", workflowKind: "mashup", dramaTitle: "样片 <第二版>", episodesDir: "素材目录",
        clipCount: 5, plannerUsed: "local_rules", updatedAt: "2026-12-01T08:00:00Z",
      }],
    }));
    for (const label of ["有更新", "快速跳转", "投流复盘", "样片 &lt;第二版&gt;", "多源混剪"]) {
      expect(html.includes(label), label).toBe(true);
    }
    expect(html).not.toMatch(/Magpie|还没有项目/);
  });
});

function luminance(hex: string) {
  const linear = [1, 3, 5].map((offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

describe("Studio Pro 主题契约", () => {
  it.each(["light", "dark", "anime"])("%s 的核心文字在四级表面和主操作上都符合 AA", (theme) => {
    const palette = css.split(`html[data-resolved-theme="${theme}"] {`)[1]?.split("}")[0] ?? "";
    const color = (name: string) => {
      const value = palette.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "i"))?.[1];
      if (!value) throw new Error(`${theme} 缺少颜色 --${name}`);
      return value;
    };
    const check = (fg: string, bg: string) => {
      const a = luminance(fg);
      const b = luminance(bg);
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    };
    const surfaces = ["canvas", "panel", "card", "elevated"].map((key) => color(`studio-${key}`));
    if (theme === "dark") {
      expect(surfaces).toEqual(["#0b0e14", "#121721", "#181f2c", "#20293a"]);
      expect(color("studio-accent")).toBe("#2f7cf6");
      expect(color("studio-cyan")).toBe("#38bdf8");
    }
    for (const surface of surfaces) {
      for (const label of ["text", "text-secondary", "text-muted", "accent-text", "ai-text"]) {
        check(color(`studio-${label}`), surface);
      }
      for (const label of ["ios-label-4", "ios-green-text", "ios-orange-text", "ios-red-text"]) {
        check(color(label), surface);
      }
    }
    check("#ffffff", color("studio-action"));
    check("#ffffff", color("ios-blue-hover"));
    check(color("ios-disabled-fg"), color("ios-disabled-bg"));
    for (const token of ["border", "accent", "cyan", "ai"]) color(`studio-${token}`);
  });

  it("保留旧控件的表面、文字和主色映射以及独立的监看令牌", () => {
    for (const [legacy, studio] of Object.entries({
      bg: "canvas", "glass-bar": "panel", card: "card", "card-solid": "card", sheet: "elevated",
      "card-border": "border", label: "text", "label-2": "text-secondary", "label-3": "text-muted",
      blue: "action", "blue-text": "accent-text", cyan: "cyan", purple: "ai", "ai-text": "ai-text",
    })) {
      expect(css.includes(`--ios-${legacy}: var(--studio-${studio})`), legacy).toBe(true);
    }
    for (const name of [
      "screen", "timecode-bg", "timecode-fg", "timecode-font", "safezone-mask", "safezone-line", "safezone-band",
      "track-blue", "track-ai", "track-green", "monitor-offset",
    ]) {
      expect(css.includes(`--studio-${name}:`), name).toBe(true);
    }
  });
});

describe("Studio 监看与批量包装", () => {
  it("向两个工作流提供一致的布局类与三档分屏", () => {
    for (const name of [
      "studio-split-workspace", "studio-monitor-stage", "studio-phone-frame", "studio-monitor-controls",
      "studio-safezone-hud", "studio-live-banner", "studio-live-subtitle", "studio-timecode", "scenario-preset-grid",
      "scenario-preset-card", "packaging-bar", "transcript-drawer", "transcript-line", "studio-cockpit-hero",
    ]) {
      expect(new RegExp(`\\.${name}(?=[\\s,{:])`).test(css), name).toBe(true);
    }
    expect(css).toMatch(/\.studio-split-workspace\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\) clamp\(340px, 31vw, 410px\)/);
    expect(css).toMatch(/@media \(max-width: 1119px\)\s*\{\s*\.studio-split-workspace\s*\{[^}]*minmax\(0, 1fr\) 308px/);
    expect(css).toMatch(/@media \(max-width: 919px\)\s*\{\s*\.studio-split-workspace\s*\{[^}]*minmax\(0, 1fr\);/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[^{]*\{[^}]*transition: none !important/);
  });

  it("横竖屏监看均可透过安全区操作视频，五种包装使用独立样式", () => {
    expect(css).toMatch(/\.studio-phone-frame\s*\{[^}]*aspect-ratio: 9 \/ 16/);
    expect(css).toMatch(/\.studio-phone-frame\[data-orientation="landscape"\]\s*\{[^}]*aspect-ratio: 16 \/ 9/);
    expect(css).toMatch(/\.studio-safezone-hud\s*\{[^}]*position: absolute;[^}]*pointer-events: none/);
    for (const style of ["viral_yellow", "alert_red", "news_white", "cinema_gold", "clean_white"]) {
      expect(css.includes(`[data-style="${style}"]`), style).toBe(true);
    }
  });

  it("允许宿主按实际视频矩形独立传入遮挡比例和字幕上下边界", () => {
    for (const dimension of ["safe-top", "safe-right", "safe-bottom", "safe-left", "band-start", "band-end"]) {
      expect(css.includes(`var(--studio-${dimension})`), dimension).toBe(true);
    }
    expect(css).toContain('[data-safezone="off"]');
  });
});

describe("Studio 首屏主题", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    [null, "dark"], ["unknown", "dark"], ["light", "light"], ["dark", "dark"], ["anime", "anime"],
  ])("存储值 %s 解析为 %s，工作流挂载时可读取同一偏好", async (saved, expected) => {
    const dataset = {};
    const preferences = new Map([["muxi:theme-mode", saved]]);
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => preferences.get(key) ?? null,
      setItem: (key: string, value: string) => preferences.set(key, value),
    });
    await import("../../src/renderer/src/theme-init");
    expect(dataset).toEqual({ muxiTheme: expected, resolvedTheme: expected });
    expect(preferences.get("muxi:theme-mode")).toBe(expected);
  });

  it("本地偏好不可用时仍可初始化暗色画布", async () => {
    const dataset = {};
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("无法读取本地偏好"); } });
    await import("../../src/renderer/src/theme-init");
    expect(dataset).toEqual({ muxiTheme: "dark", resolvedTheme: "dark" });
  });
});
