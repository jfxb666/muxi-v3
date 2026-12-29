# MUXI Studio Pro 桌面设计系统

适用于 v3.0.0 的原片短剧切片与多源爆款混剪。颜色、间距和公开类名以 [theme.css](../../src/renderer/src/styles/theme.css) 为准。本文更新[原桌面规范](./design-system.md)中的默认主题、视觉令牌和审片布局。门禁、历史项目、授权和交付回执继续沿用原规范。

## 1. 视觉与操作层级

依据[行业调研](../product/v3-industry-research-and-tech-analysis.md)，将四种参照落实到具体界面。

| 参照 | MUXI 的取舍 | 验收方法 |
| --- | --- | --- |
| CapCut Desktop | Studio Charcoal 炭黑画布承托工具栏、工作卡与检查器。青蓝色只指示焦点、播放进度和当前操作 | 点选另一条成片后，队列和监看窗能同时辨认当前条号 |
| DaVinci Resolve | 三步导航始终显示素材、审片、交付。每步只展开本阶段需要的工作面 | 切换阶段保留设置和锁定项，切换焦点不会离开正在编辑的步骤 |
| Screen Studio | 监看画面靠近参数区。面板用 1px 实线和轻微内高光分层，时间码固定使用等宽数字 | 同一帧切换花字样式，画幅、控制条和时间码不跳动 |
| OpusClip | 先按问题筛片，再用 Master Style Track 整批设置包装 | 工具条明确作用范围，监看只反映当前条目，交付前检查整批配置 |

窗口保留可拖动工具栏、一个主滚动区和正常占位的任务坞。画布上的主操作使用实色按钮。AI 增强和混剪用紫罗兰提示，状态旁保留中文解释。每页一个一级标题，审片和交付已有标题时使用紧凑项目头。没有检查结果时显示检测中、待配置或待复检。

## 2. 主题与兼容令牌

[theme-init.ts](../../src/renderer/src/theme-init.ts) 在 React 挂载前设置 `data-muxi-theme` 与 `data-resolved-theme`。首次启动或偏好无效时写入 `muxi:theme-mode=dark`，以便工作流再次读取。保存过的 `light`、`dark`、`anime` 原样恢复。存储不可访问时初始画布仍为暗色，现有工作流钩子在挂载时另有浅色回退。

以下两组变量在同一个 HTML 根元素解析。新布局使用 `--studio-*`，既有控件继续使用 `--ios-*`。浅色工作室以灰白基底和冷灰描边区分面板。星海暮光把图像和半透明渐变限制在窗口画布，承载文本的卡片和浮层均用实色。

| 用途 | Studio 令牌 | 兼容变量 | dark | light | anime |
| --- | --- | --- | --- | --- | --- |
| 画布 | `--studio-canvas` | `--ios-bg` | `#0b0e14` | `#e8ecf2` | `#efeaf8` |
| 工具栏、侧板 | `--studio-panel` | `--ios-glass-bar` | `#121721` | `#f3f5f9` | `#f6f3fc` |
| 工作卡、吸顶栏 | `--studio-card` | `--ios-card`、`--ios-card-solid` | `#181f2c` | `#ffffff` | `#fffdff` |
| 浮层 | `--studio-elevated` | `--ios-sheet` | `#20293a` | `#fbfcff` | `#faf7ff` |
| 1px 描边 | `--studio-border` | `--ios-card-border`、`--ios-window-rim` | `#354258` | `#c6cfdd` | `#d5c8e6` |
| 正文 | `--studio-text` | `--ios-label` | `#f1f5fc` | `#162238` | `#241b39` |
| 次正文 | `--studio-text-secondary` | `--ios-label-2` | `#cbd6e7` | `#35465d` | `#463558` |
| 元数据 | `--studio-text-muted` | `--ios-label-3` | `#a8b9d1` | `#495b72` | `#59466e` |
| 进度、选中边线 | `--studio-accent` | 新增 | `#2f7cf6` | `#216bd9` | `#7550da` |
| 白字主按钮 | `--studio-action` | `--ios-blue` | `#2064d6` | `#185ac5` | `#6636b7` |
| 链接、焦点 | `--studio-accent-text` | `--ios-blue-text` | `#83d9ff` | `#114da6` | `#51239b` |
| 青色参考标记 | `--studio-cyan` | `--ios-cyan` | `#38bdf8` | `#00739e` | `#146790` |
| AI 点缀 | `--studio-ai` | `--ios-purple` | `#a78bfa` | `#7644cf` | `#a42b72` |
| AI 文字 | `--studio-ai-text` | `--ios-ai-text` | `#d9c4ff` | `#563298` | `#921451` |

成功、待处理、阻塞继续成组使用 `--ios-green-*`、`--ios-orange-*`、`--ios-red-*` 的文字、底色、描边。时间码使用 `.studio-timecode` 或控制条中的 `time`，对应 `--studio-timecode-font`、`--studio-timecode-bg`、`--studio-timecode-fg`。时间轴白字配 `--studio-track-blue`、`--studio-track-ai`、`--studio-track-green`。

### 对比度基线

正文、次正文、元数据、原因和按钮文案按 WCAG AA 至少 4.5∶1 验收。关键图形与焦点至少 3∶1。下表按相对亮度计算，取四级实色表面中的最小值并保留两位小数。按钮使用白字对实际填充色，禁用控件使用专用前景与背景。半透明叠加、图片和视频还需检查最终合成效果。

| 主题 | 正文 | 次正文 | 元数据 | 辅助序号 `--ios-label-4` | 白字主按钮 | 禁用文字 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| dark | 13.34 | 9.94 | 7.31 | 6.16 | 5.45 | 7.25 |
| light | 13.42 | 8.10 | 5.86 | 5.33 | 6.35 | 5.76 |
| anime | 13.79 | 9.31 | 7.05 | 6.07 | 7.56 | 6.61 |

白字在电光蓝 `#2f7cf6` 上仅为 3.94∶1。需要白字时使用 `--studio-action`。背景色和前景色独立定义，避免对整块文字降低透明度。

### 密度与键盘

- 根字号 14px，行高 1.48。标题 19–27px，操作和原因至少 12px。间距以 4px 为基准，`--workspace-gap` 为 12–18px，`--workspace-pad` 为 16–28px，`--panel-pad` 为 12–20px。
- 小元素、控件、面板、卡片、模态层圆角依次为 5、7、9、11、14px。主按钮至少 40px，常规按钮至少 29px，分段按钮至少 28px。保留 2px 焦点外框与 2px 偏移。
- 左右方向键循环移动焦点，Home 和 End 跳至首末可用按钮。工作流步骤和生产模式用 Enter 或空格确认。`aria-current="step"`、`aria-pressed` 与可见选中边界同步。分段选项保留方向键自动激活行为。所有导航跳过禁用项。
- `WorkflowStage.disabledReason` 提供可见阻塞解释。`AppleSwitch` 和 `SegmentOption` 保留 `disabled`，同时传入 `disabledReason` 说明具体恢复动作。提示通过 `aria-describedby` 关联。无回调时隐藏可选入口。
- `prefers-reduced-motion: reduce` 下关闭过渡、取消平滑滚动、压缩动画为一次极短播放，切换平台时 HUD 和包装同步定位。

## 3. 首页与场景入口

[HomeLaunchpad](../../src/renderer/src/components/HomeLaunchpad.tsx) 的 `.studio-cockpit-hero` 放置引擎状态、版本入口、投流复盘和 AI 模型中心。点击引擎状态可体检和安装组件，FFmpeg 与 FFprobe 都可用才显示就绪。快速跳转位于最近项目旁，支持 Ctrl+K。双工作流保留项目名和继续步骤，历史列表展示最多六项及来源路径。首页空态直接说明如何创建第一条记录。

首页按 [SCENARIO_PRESETS](../../src/shared/studio-presets.ts) 顺序展示 `label` 与 `tagline`。组件只维护图标映射，`data-preset-id` 与 `onStartWithPreset(presetId: string)` 共用预设 ID。

| Lucide 图标 | 预设 ID |
| --- | --- |
| `Zap` | `douyin_ad_burst` |
| `PanelsTopLeft` | `kuaishou_matrix_remix` |
| `MonitorPlay` | `channels_story_long` |
| `Library` | `jianying_clean_master` |

传入回调才渲染 `.scenario-preset-grid`。网格按自身可用宽度排版，至少 720px 显示四张，360–719px 每行两张，更窄时单列。`.scenario-preset-card` 使用原生按钮。首页直接启动，Step 1 持续选择时使用 `aria-pressed` 或单选语义的 `aria-checked`。选中项带内侧强调线，焦点外框独立显示。预设参数、会话修改和撤销由宿主管理。

## 4. 分屏审片台

`.studio-split-workspace` 的第一个直接子节点为左侧队列，第二个为 `.studio-monitor-stage`。筛选器放在队列内。监看窗默认离滚动区顶部 12px，若上方存在通栏吸顶控件，宿主应增加 `--studio-monitor-offset` 并为操作区预留高度。

| 视口宽度 | 列宽 | 行为 |
| --- | --- | --- |
| ≥1120px | `minmax(0, 1fr) clamp(340px, 31vw, 410px)` | 左队列自适应，右监看台吸顶 |
| 1020px–1119px | `minmax(0, 1fr) 308px` | 收紧至 8px 面板内边距，控制条换行，保留预览和主操作 |
| 920px–1019px | `minmax(0, 1fr) 308px` | 延续紧凑双栏，长标题和操作组换行 |
| <920px | `minmax(0, 1fr)` | 按 DOM 顺序堆叠，监看窗进入普通流，保留当前条号 |

高度 ≤630px 时同样取消吸顶。1020×700 下，带窗口边界和滚动槽的标准页面实测左侧约 655px，右侧 308px，列间约 12px。允许垂直滚动，禁止通过裁掉工作区或隐藏水平滚动条掩盖布局问题。

```html
<section class="studio-split-workspace" aria-label="审片">
  <div>
    <div class="packaging-bar" role="group" aria-label="整批包装"></div>
    <div class="transcript-drawer" aria-label="台词快剪" role="region">
      <button type="button" class="transcript-line" aria-current="time">
        <time datetime="PT9S">00:09.0</time><span>当前台词</span>
      </button>
    </div>
  </div>
  <aside class="studio-monitor-stage" aria-label="当前成片">
    <div class="studio-phone-frame">
      <video playsinline></video>
      <div class="studio-safezone-hud" aria-hidden="true">
        <span data-zone="top">顶部导航</span>
        <span data-zone="right">互动按钮</span>
        <span data-zone="bottom">作品描述</span>
      </div>
      <div class="studio-live-banner" data-style="viral_yellow">开场标题</div>
      <div class="studio-live-subtitle" data-style="clean_white">当前台词</div>
    </div>
    <div class="studio-monitor-controls"><time datetime="PT9S">00:09.0</time></div>
  </aside>
</section>
```

### 画幅与安全区 HUD

- 幕布背景用 `--studio-screen`。默认 9:16，横屏在 `.studio-phone-frame` 上设置 `data-orientation="landscape"` 切至 16:9。视频等比完整显示，控制条作为同级元素放在画面下方。其他画幅由宿主将叠加容器对齐实际视频矩形，排除黑边。
- 以画面左上角为原点。将 [PRD 中的安全区](../product/v3-prd-and-architecture.md#4-916-分屏审片台与安全区-hud) 百分比带上 `%` 后设置到画框元素，避免在组件内复制平台配置。顶部、右侧、底部遮挡依次对应 `--studio-safe-top`、`--studio-safe-right`、`--studio-safe-bottom`。左侧留白 `--studio-safe-left` 默认 6%。字幕安全带上下沿使用 `--studio-band-start`、`--studio-band-end`，分别取 `subtitleYRangePct` 的两个值，均从顶部量起。
- HUD 绝对定位于画框，层级 2。遮罩、青色实线、金色字幕虚线分别使用 `--studio-safezone-mask`、`--studio-safezone-line`、`--studio-safezone-band`。可省略标签节点。遮罩、花字和字幕均允许鼠标穿透。关掉参考线可单独卸载 HUD，平台为 `off` 时设置 `data-safezone="off"` 并恢复普通居中排版。任何导出都应排除参考线。
- 平台参考值仅用于模拟遮挡。切换条目立即清空上一条媒体和台词，原帧和试听入口保留未包装效果。安全区说明同时提供可读文字。

### 花字和字幕

花字和字幕位于层级 3，使用 `data-style` 选择样式。花字贴安全区上沿内侧，最多两行，按成片播放时间在开头三秒以内显示。字幕根据当前句时间显示，整块字框置于黄金安全带内。竖屏最多两行，横屏紧凑监看保留一行，完整文本可在台词区查看。包装关闭时卸载对应图层。

| 样式 | 视觉 | 推荐用途 |
| --- | --- | --- |
| `viral_yellow` | 亮黄粗字、深色底 | 高光开场、强调字幕 |
| `alert_red` | 白字、深红底 | 冲突开场 |
| `news_white` | 深蓝字、白底、蓝色侧边线 | 信息型标题 |
| `cinema_gold` | 金色衬线字、深色底 | 剧情开场 |
| `clean_white` | 白字、半透明黑底 | 连续对白 |

### 整批设置与台词快剪

`.packaging-bar` 用于整批包装，按作用范围、选择项、应用动作的顺序放置可换行控件。明确影响条数和锁定项处理。不要把单条试听或单条改字放进全局工具条。

`.transcript-drawer` 内按时间顺序放置 `.transcript-line`。首列为等宽时间，第二列为可换行台词。`aria-current="time"` 表示当前句。点击句子只定位试听，单独操作才能设为开头或结尾。行内改字时将按钮行替换为带输入框的普通容器，禁止嵌套可交互控件。Enter 提交，Esc 取消，输入法组字期间暂停审片快捷键。

## 5. 回归入口

- [主题与 SSR 单测](../../tests/unit/v3-studio-ui-system.test.ts) 覆盖三主题、文字对比度、分屏与覆盖层、首页双入口、可选预设、禁用提示和导航状态。
- [打包 E2E](../../e2e/packaged-three-step.spec.ts) 使用 `home-launchpad`、`launch-series-btn`、`launch-mashup-btn`，以及“生产模式”“专业模式”“首页”“缩小到后台”等可访问名称。修改布局时继续检查 1020×700 下主区、标题、导航和对话框的水平溢出。
- 浏览器验收应覆盖 919 / 920、1119 / 1120 两组临界宽度、长文件名与项目名、三主题、减少动态效果、横竖屏和切换平台后的字幕边界。CSS 审计脚本只用作重复规则提示。
