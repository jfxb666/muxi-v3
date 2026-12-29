import { describe, expect, expectTypeOf, it } from "vitest";
import {
  DEFAULT_SERIES_PACKAGING_CONFIG,
  SAFE_ZONE_PROFILES,
  SCENARIO_PRESETS,
  generateMashupPlanSchema,
  generatePlanInputSchema,
  getClipTranscriptWindowSchema,
  getScenarioPreset,
  jumpClipToAnchorSchema,
  normalizeSeriesPackagingConfig,
  parseIpcRequest,
  resolveSeriesDedupParams,
  scenarioPresetIdSchema,
  seriesPackagingSchema,
  summarizeSeriesPackaging,
  updateAnchorTextSchema,
  updateMashupClipSchema,
  updateSeriesPackagingSchema,
  type CutPlanSessionDto,
  type GeneratePlanInputDto,
  type GetClipTranscriptWindowInputDto,
  type JumpClipToAnchorInputDto,
  type ScenarioPresetId,
  type SeriesPackagingConfigDto,
  type UpdateAnchorTextInputDto,
  type UpdateSeriesPackagingInputDto,
} from "../../src/shared/duanju-ipc";

describe("原片整批包装", () => {
  it("旧会话默认全关，恢复残缺或异常配置时仅保留有效字段", () => {
    const original = {
      dedupIntensity: "off",
      enableHookTitleBanner: false,
      hookTitleStyle: "viral_yellow",
      subtitleBurnInStyle: "off",
      bgmFilePath: null,
      bgmVolumeDb: -16,
      safeZonePlatform: "off",
    };
    expect(DEFAULT_SERIES_PACKAGING_CONFIG).toEqual(original);
    const invalid = {
      dedupIntensity: "max",
      enableHookTitleBanner: "false",
      hookTitleStyle: "raw",
      subtitleBurnInStyle: "alert_red",
      bgmFilePath: "  ",
      bgmVolumeDb: Number.NaN,
      safeZonePlatform: "unknown",
      horizontalFlip: true,
    };
    for (const input of [undefined, null, {}, invalid, { bgmFilePath: "bad\0path", bgmVolumeDb: Infinity }]) {
      expect(normalizeSeriesPackagingConfig(input)).toStrictEqual(original);
    }
    const restored = normalizeSeriesPackagingConfig({
      hookTitleStyle: "news_white", bgmFilePath: "  music.wav ", bgmVolumeDb: -42,
    });
    expect(restored).toEqual({ ...original, hookTitleStyle: "news_white", bgmFilePath: "music.wav", bgmVolumeDb: -36 });
    expect(normalizeSeriesPackagingConfig({ bgmVolumeDb: 12 }).bgmVolumeDb).toBe(6);
    expect(normalizeSeriesPackagingConfig({ bgmVolumeDb: -12.5 }).bgmVolumeDb).toBe(-12.5);
    expect(normalizeSeriesPackagingConfig(restored)).toStrictEqual(restored);
  });
});

describe("9:16 审片安全区", () => {
  it("字幕整段位于画面可用区，关闭 HUD 时不保留任何遮挡", () => {
    expect(Object.keys(SAFE_ZONE_PROFILES).sort()).toEqual(["channels", "douyin", "kuaishou", "off"]);
    for (const [platform, profile] of Object.entries(SAFE_ZONE_PROFILES)) {
      const { id, topPct, bottomPct, rightPct, subtitleYRangePct: [from, to] } = profile;
      expect(id).toBe(platform);
      expect(profile.label.trim()).not.toBe("");
      if (id === "off") {
        expect([topPct, bottomPct, rightPct, from, to]).toEqual([0, 0, 0, 0, 0]);
        continue;
      }
      for (const pct of [topPct, bottomPct, rightPct, from, to]) {
        expect(pct).toBeGreaterThan(0);
        expect(pct).toBeLessThan(100);
      }
      expect(from).toBeGreaterThanOrEqual(topPct);
      expect(from).toBeLessThan(to);
      expect(to).toBeLessThanOrEqual(100 - bottomPct);
      for (const label of [profile.labels.top, profile.labels.bottom, profile.labels.right]) {
        expect(label.trim()).not.toBe("");
      }
    }
  });
});

describe("双入口投流预设", () => {
  it("首页和场景选择器共用只读定位文案与 2–3 个不重复的卖点标签", () => {
    const taglines = new Set<string>();
    for (const preset of SCENARIO_PRESETS) {
      const { tagline, highlights } = getScenarioPreset(preset.id);
      expect(tagline).toMatch(/^\S[^\r\n]*。$/);
      expect(tagline).toBe(preset.tagline);
      taglines.add(tagline);
      expect(highlights).toEqual(preset.highlights);
      expect([2, 3]).toContain(highlights.length);
      expect(new Set(highlights).size).toBe(highlights.length);
      for (const label of highlights) expect(label.trim()).not.toBe("");
      expect(Object.isFrozen(preset)).toBe(true);
      expect(Object.isFrozen(highlights)).toBe(true);
    }
    expect(taglines.size).toBe(4);
  });

  it("四个场景一键给出原片分钟、混剪秒数及包装策略，未知场景不自动套用", () => {
    const examples = [
      ["douyin_ad_burst", "抖音付费投流爆款", 15, 3, 5, "front_70_30", "light", true,
        "viral_yellow", "viral_yellow", "douyin", "strict_range", "deep_remix", 15],
      ["kuaishou_matrix_remix", "快手高燃矩阵去重", 20, 2, 4, "front_70_30", "medium", true,
        "alert_red", "viral_yellow", "kuaishou", "staggered_ladder", "deep_remix", 20],
      ["channels_story_long", "视频号/红果沉浸剧情", 10, 4, 6, "balanced", "light", true,
        "cinema_gold", "clean_white", "channels", "strict_range", "long_mine", 30],
      ["jianying_clean_master", "剪映精修无损母本", 15, 3, 5, "balanced", "off", false,
        "viral_yellow", "off", "off", "strict_range", "hook_swap", 0],
    ] as const;
    expect(SCENARIO_PRESETS.map(({ id }) => id)).toEqual(examples.map(([id]) => id));
    expect(getScenarioPreset("retired")).toBeUndefined();
    for (const [id, label, clipCount, min, max, pacingStrategy, dedupIntensity, enableHookTitleBanner,
      hookTitleStyle, subtitleBurnInStyle, safeZonePlatform, durationMode, depthMode, softMaxOverrunSec] of examples) {
      const preset = getScenarioPreset(id);
      expect(preset.label).toBe(label);
      expect(preset.series).toEqual({
        clipCount, minDurationMin: min, maxDurationMin: max, pacingStrategy,
        packaging: { dedupIntensity, enableHookTitleBanner, hookTitleStyle, subtitleBurnInStyle,
          bgmFilePath: null, bgmVolumeDb: -16, safeZonePlatform },
      });
      expect(preset.mashup).toEqual({
        clipCount, minDurationSec: min * 60, maxDurationSec: max * 60, durationMode, depthMode,
        softMaxOverrunSec, safeZonePlatform,
      });
      const { safeZonePlatform: hud, ...plan } = preset.mashup;
      expect(hud).toBe(preset.series.packaging.safeZonePlatform);
      expect(plan.minDurationSec).toBeGreaterThanOrEqual(120);
      expect(plan.maxDurationSec).toBeGreaterThanOrEqual(plan.minDurationSec + 15);
      const request = { sourcesDir: "sources", ...plan };
      expect(generateMashupPlanSchema.parse(request)).toStrictEqual(request);
    }
  });
});

describe("按条号复现原片去重参数", () => {
  it("关闭时保持原画原速，开启时可复现且整批 40 条均不翻转、不越界", () => {
    const frameDrop = { off: false, light: false, medium: true, strong: true };
    const neutral = {
      speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 1, eqSaturation: 1,
      filmGrainStrength: 0, enableSmartFrameDrop: false, horizontalFlip: false,
    };
    for (const level of ["off", "light", "medium", "strong"] as const) {
      const recipes = new Set<string>();
      for (let clipNo = 1; clipNo <= 40; clipNo++) {
        const recipe = resolveSeriesDedupParams(level, clipNo);
        expect(recipe).toStrictEqual(resolveSeriesDedupParams(level, clipNo));
        expect(recipe.horizontalFlip).toBe(false);
        expect(recipe.speedRatio).toBeGreaterThanOrEqual(1);
        expect(recipe.speedRatio).toBeLessThanOrEqual(1.05);
        expect(recipe.zoomRatio).toBeGreaterThanOrEqual(1);
        expect(recipe.zoomRatio).toBeLessThanOrEqual(1.03);
        expect(recipe.enableSmartFrameDrop).toBe(frameDrop[level]);
        if (level === "off") expect(recipe).toStrictEqual(neutral);
        else expect(recipe).not.toEqual(neutral);
        recipes.add(JSON.stringify(recipe));
      }
      expect(recipes.size).toBe(level === "off" ? 1 : 40);
      for (const badNo of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(resolveSeriesDedupParams(level, badNo)).toEqual(resolveSeriesDedupParams(level, 1));
      }
    }
    const levels = (["light", "medium", "strong"] as const).map((level) => resolveSeriesDedupParams(level, 3));
    expect(levels[0].speedRatio).toBeLessThan(levels[1].speedRatio);
    expect(levels[1].speedRatio).toBeLessThan(levels[2].speedRatio);
    expect(levels[0].zoomRatio).toBeLessThan(levels[1].zoomRatio);
    expect(levels[1].zoomRatio).toBeLessThan(levels[2].zoomRatio);
  });
});

describe("启动栏、卡片与交付清单", () => {
  it("只概括有效效果与安全区，关闭态不显示备用样式或文件路径", () => {
    expect(summarizeSeriesPackaging(DEFAULT_SERIES_PACKAGING_CONFIG)).toEqual({
      labels: ["原片无包装"], summary: "原片无包装",
    });
    const summary = summarizeSeriesPackaging({
      ...getScenarioPreset("kuaishou_matrix_remix").series.packaging,
      bgmFilePath: "media/music.wav",
      bgmVolumeDb: -12,
    });
    expect(summary.labels).toEqual(["中度去重", "开场花字·警示红", "字幕·亮黄", "配乐 -12 dB", "快手安全区"]);
    expect(summary.summary).toBe("中度去重 / 开场花字·警示红 / 字幕·亮黄 / 配乐 -12 dB / 快手安全区");
    expect(summarizeSeriesPackaging({ hookTitleStyle: "news_white", bgmVolumeDb: 2, safeZonePlatform: "douyin" }))
      .toEqual({ labels: ["抖音安全区"], summary: "抖音安全区" });
  });
});

describe("原片排片与包装持久化契约", () => {
  it("Zod 输出与共享 DTO 一致", () => {
    expectTypeOf(scenarioPresetIdSchema.parse).returns.toEqualTypeOf<ScenarioPresetId>();
    expectTypeOf(seriesPackagingSchema.parse).returns.toEqualTypeOf<SeriesPackagingConfigDto>();
    expectTypeOf(updateSeriesPackagingSchema.parse).returns.toEqualTypeOf<UpdateSeriesPackagingInputDto>();
    expectTypeOf(getClipTranscriptWindowSchema.parse).returns.toEqualTypeOf<GetClipTranscriptWindowInputDto>();
    expectTypeOf(updateAnchorTextSchema.parse).returns.toEqualTypeOf<UpdateAnchorTextInputDto>();
    expectTypeOf(jumpClipToAnchorSchema.parse).returns.toEqualTypeOf<JumpClipToAnchorInputDto>();
    expectTypeOf(generatePlanInputSchema.parse).returns.toEqualTypeOf<GeneratePlanInputDto>();
  });

  it("允许端点音量、完整花字样式及空配乐，拒绝不完整的写入和非法场景", () => {
    const packaging = DEFAULT_SERIES_PACKAGING_CONFIG;
    const update = { sessionId: "series", packaging };
    expect(updateSeriesPackagingSchema.parse(update)).toStrictEqual(update);
    for (const bgmVolumeDb of [-36, 6]) {
      const config = { ...packaging, bgmFilePath: "music.wav", bgmVolumeDb, hookTitleStyle: "news_white" };
      expect(seriesPackagingSchema.parse(config)).toStrictEqual(config);
    }
    for (const scenarioPresetId of ["", " ", "unknown", null]) {
      expect(scenarioPresetIdSchema.safeParse(scenarioPresetId).success).toBe(false);
      expect(updateSeriesPackagingSchema.safeParse({ ...update, scenarioPresetId }).success).toBe(false);
    }
    for (const patch of [{ sessionId: " " }, { packaging: undefined }, { packaging: null }, { packaging: {} }]) {
      expect(updateSeriesPackagingSchema.safeParse({ ...update, ...patch }).success).toBe(false);
    }
  });

  it.each([
    { bgmVolumeDb: -36.01 }, { bgmVolumeDb: 6.01 }, { bgmVolumeDb: Number.NaN }, { bgmVolumeDb: "0" },
    { bgmFilePath: "  " }, { bgmFilePath: "bad\0path" }, { dedupIntensity: "max" }, { horizontalFlip: true },
    { enableHookTitleBanner: 1 }, { hookTitleStyle: "raw" }, { subtitleBurnInStyle: "alert_red" },
    { safeZonePlatform: "hongguo" },
  ])("保存与排片均拒绝非法包装 %j", (patch) => {
    const packaging = { ...DEFAULT_SERIES_PACKAGING_CONFIG, ...patch };
    expect(seriesPackagingSchema.safeParse(packaging).success).toBe(false);
    expect(updateSeriesPackagingSchema.safeParse({ sessionId: "series", packaging }).success).toBe(false);
    expect(generatePlanInputSchema.safeParse({ episodesDir: "episodes", packaging }).success).toBe(false);
  });

  it("直接生成与排队均保留旧请求的结构和约束", () => {
    const legacy = { episodesDir: "episodes", clipCount: 15, enableTemplate: false, templatePngPath: null };
    expect(generatePlanInputSchema.parse({ episodesDir: "episodes" })).toStrictEqual({ episodesDir: "episodes" });
    for (const channel of ["generatePlan", "enqueuePlanJob"] as const) {
      expect(parseIpcRequest(channel, legacy)).toStrictEqual(legacy);
      for (const patch of [{ clipCount: 41 }, { episodesDir: " " }, { minDurationSec: 14 },
        { scenarioPresetId: "retired" }, { packaging: null }, { packaging: { bgmVolumeDb: 7 } }]) {
        expect(() => parseIpcRequest(channel, { ...legacy, ...patch })).toThrow();
      }
    }
  });

  it("场景来源和包装快照可单独提交，任一字段都不会推导出另一字段", () => {
    const sceneOnly = { episodesDir: "episodes", scenarioPresetId: "douyin_ad_burst" };
    const customOnly = { episodesDir: "episodes", packaging: normalizeSeriesPackagingConfig({ dedupIntensity: "strong" }) };
    for (const channel of ["generatePlan", "enqueuePlanJob"] as const) {
      expect(parseIpcRequest(channel, sceneOnly)).toStrictEqual(sceneOnly);
      expect(parseIpcRequest(channel, customOnly)).toStrictEqual(customOnly);
    }
  });

  it("共用花字枚举后混剪仍支持原四种样式，并保留独立音量范围", () => {
    const clip = { sessionId: "mashup", clipNo: 1 };
    for (const hookTitleStyle of ["viral_yellow", "alert_red", "news_white", "cinema_gold"]) {
      const update = { ...clip, hookTitleStyle };
      expect(updateMashupClipSchema.parse(update)).toStrictEqual(update);
      expect(seriesPackagingSchema.parse({ ...DEFAULT_SERIES_PACKAGING_CONFIG, hookTitleStyle }).hookTitleStyle)
        .toBe(hookTitleStyle);
    }
    expect(updateMashupClipSchema.safeParse({ ...clip, hookTitleStyle: "clean_white" }).success).toBe(false);
    expect(updateMashupClipSchema.safeParse({ ...clip, bgmVolumeDb: -36 }).success).toBe(false);
    expect(updateMashupClipSchema.safeParse({ ...clip, bgmVolumeDb: 6 }).success).toBe(false);
  });

  it("四个预设都能通过直接生成、任务排队、整批保存并保留手改音量", () => {
    for (const channel of ["generatePlan", "enqueuePlanJob"] as const) {
      for (const { id, series } of SCENARIO_PRESETS) {
        expect(normalizeSeriesPackagingConfig(series.packaging)).toStrictEqual(series.packaging);
        const options: Pick<CutPlanSessionDto, "packaging" | "scenarioPresetId"> = {
          scenarioPresetId: scenarioPresetIdSchema.parse(id),
          packaging: seriesPackagingSchema.parse({ ...series.packaging, bgmVolumeDb: -9.5 }),
        };
        const plan: GeneratePlanInputDto = {
          episodesDir: "episodes", clipCount: series.clipCount, pacingStrategy: series.pacingStrategy,
          minDurationSec: series.minDurationMin * 60, maxDurationSec: series.maxDurationMin * 60, ...options,
        };
        expect(parseIpcRequest(channel, plan)).toStrictEqual(plan);
        const update: UpdateSeriesPackagingInputDto = {
          sessionId: "series", scenarioPresetId: id, packaging: { ...series.packaging, bgmVolumeDb: -9.5 },
        };
        expect(updateSeriesPackagingSchema.parse(update)).toStrictEqual(update);
      }
    }
  });
});

describe("台词快剪请求", () => {
  const window: GetClipTranscriptWindowInputDto = { sessionId: "series", clipNo: 2 };

  it("上下文限每侧 0–30 句，条号必须是正整数", () => {
    expect(getClipTranscriptWindowSchema.parse(window)).toStrictEqual(window);
    for (const contextLines of [0, 3, 30]) {
      const request = { ...window, contextLines };
      expect(getClipTranscriptWindowSchema.parse(request)).toStrictEqual(request);
    }
    for (const patch of [{ sessionId: " " }, { clipNo: 0 }, { clipNo: 1.5 },
      { contextLines: -1 }, { contextLines: 31 }, { contextLines: 2.5 }]) {
      expect(getClipTranscriptWindowSchema.safeParse({ ...window, ...patch }).success).toBe(false);
    }
  });

  it("按会话锚点改字，去掉首尾空白后只保留 1–200 个字符的单行台词", () => {
    const edit: UpdateAnchorTextInputDto = { sessionId: "series", anchorId: "line-7", text: "  门开了。 " };
    expect(updateAnchorTextSchema.parse(edit)).toEqual({ ...edit, text: "门开了。" });
    expect(updateAnchorTextSchema.safeParse({ ...edit, text: "字".repeat(200) }).success).toBe(true);
    for (const patch of [{ sessionId: "" }, { anchorId: " " }, { text: "  " }, { text: "字".repeat(201) },
      { text: "两\n行" }, { text: "无效\0字符" }]) {
      expect(updateAnchorTextSchema.safeParse({ ...edit, ...patch }).success).toBe(false);
    }
  });

  it("跳切点只允许指定开头或结尾，拒绝预览和混剪的目标值", () => {
    const jump: JumpClipToAnchorInputDto = { ...window, anchorId: "line-7", target: "start" };
    expect(jumpClipToAnchorSchema.parse(jump)).toStrictEqual(jump);
    expect(jumpClipToAnchorSchema.parse({ ...jump, target: "end" }).target).toBe("end");
    for (const patch of [{ sessionId: "" }, { clipNo: 0 }, { anchorId: "  " }, { target: "open" },
      { target: "hook_end" }, { target: undefined }]) {
      expect(jumpClipToAnchorSchema.safeParse({ ...jump, ...patch }).success).toBe(false);
    }
  });
});
