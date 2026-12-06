# MUXI v0.2.2 设计 Token 清单与使用规则（UX-01 交付物）

> 日期：2026-11-22 · 卡片：UX-01 · 状态：已完成
> 原则：复用既有变量，只补充有真实使用位置的语义 token；不做全文件重排、不做无证据合并（B-09 审计结论继续有效：72 组重复选择器、0 组等价重复，本轮零合并）。

## 1. 本轮变更摘要

| 变更 | 文件 | 证据 |
|---|---|---|
| 新增 11 个 `--notice-*` 语义 token（承载 ui.tsx 原内联字面量，值逐字不变） | `theme.css` stage 2 `:root` | InlineNote/NoticeBanner/ErrorBanner 三类提示的边框与背景此前以 13 处内联 rgba 重复出现 |
| InlineNote / NoticeBanner / ErrorBanner 改为引用 `--notice-*` token | `components/ui.tsx` | 渲染值与改动前完全一致（对照值见 §3） |
| 删除 6 个零引用死 token（两个 `:root` 块中重复定义的 `--glass-panel`、`--glass-panel-strong`、`--glass-panel-soft`，及零引用的 `--color-success-bg`、`--color-warning-bg`、`--color-error-bg`） | `theme.css` | 全仓 grep `var(--<name>)` = 0 处（含 src/main、tests、e2e、scripts）；删除后 typecheck/build/Vitest/E2E 截图对照无差异 |

## 2. v0.2.2 生效 token 体系（后续卡片按此复用）

### 表面层级（三层，勿为单页新增色板）
- 页面底层：`--app-bg`（body 渐变底 + `.mui-app` 场景渐变）
- 内容表面：`.mui-card` / `.mui-card-flat` / `.mui-panel`（半透明渐变，**无** backdrop-filter）
- 浮层表面：`.mui-modal` / `.mui-assistant-panel` / `.mui-topbar` / `.mui-sidebar`（唯一允许 backdrop-filter 的四处，`@supports` 包裹）

### 文字
- 正文 `--text-reading`、次级 `--text-secondary`、弱化 `--color-text-dim`、标题 `#f5f1ff`
- 禁用/辅助沿用 `--color-text-muted`（不低于现有对比度基线）

### 状态色（成功/警告/危险/信息）
- 基色：`--color-mint` / `--color-warning` / `--color-error` / `--color-primary(-soft)`
- 提示面：`--notice-bg-mint|warning|danger`（新增）
- 提示边：`--notice-border-mint[-strong]|warning[-strong]|danger[-strong]|primary|neutral`（新增）
- 规则：状态不能只靠颜色——必须保留文字/图标（现有 InlineNote/ErrorBanner 均已带图标+文案，本轮未改变）

### 边框
- `--line-subtle` / `--line-strong` / `--color-border(-strong)` / `--surface-line` / `--glass-border`

### 几何与动效
- 间距 `--space-1…8`、圆角 `--radius-xs…xl`、控件高 `--control-sm/md/lg`、字阶 `--text-2xs…2xl`
- 动效 `--motion-fast(120ms)/--motion-base(180ms)`；`prefers-reduced-motion` 已全局+局部覆盖，新增动效必须能用这两个 token
- 阴影 `--shadow-panel/--shadow-glass(-soft)/--shadow-primary`；模糊仅 `--glass-blur`（顶栏/侧栏/助手面板/弹窗）

### 焦点
- `--focus-ring`（:root stage 2 为盒阴影式 0 0 0 3px rgba(163,91,255,0.2)；stage 4 又定义为纯色 rgba(177,132,255,0.82) 供 outline 使用——两者用途不同：前者是输入框 focus 光晕，后者是键盘焦点 outline，均保留）

## 3. 值对照表（证明零视觉变化）

| token | 值（= 原字面量） | 原使用点 |
|---|---|---|
| `--notice-bg-mint` | rgba(39,215,170,0.09) | NoticeBanner tone=mint background |
| `--notice-bg-warning` | rgba(243,183,94,0.10) | NoticeBanner tone=warning background |
| `--notice-bg-danger` | rgba(241,106,134,0.12) | ErrorBanner background |
| `--notice-border-mint` | rgba(39,215,170,0.26) | InlineNote tone=mint border |
| `--notice-border-mint-strong` | rgba(39,215,170,0.3) | NoticeBanner tone=mint border |
| `--notice-border-warning` | rgba(243,183,94,0.26) | InlineNote tone=warning border |
| `--notice-border-warning-strong` | rgba(243,183,94,0.3) | NoticeBanner tone=warning border |
| `--notice-border-danger` | rgba(241,106,134,0.26) | InlineNote tone=danger border |
| `--notice-border-danger-strong` | rgba(241,106,134,0.36) | ErrorBanner border |
| `--notice-border-primary` | rgba(163,91,255,0.28) | InlineNote tone=primary border |
| `--notice-border-neutral` | rgba(55,49,95,0.7) | InlineNote tone=neutral border |

## 4. 毛玻璃使用位置与回退（本轮核验，无新增玻璃面）

- 允许 blur 的四处：`.mui-sidebar`(26px)、`.mui-topbar`(24px)、`.mui-assistant-panel`(28px)、`.mui-modal`(`--glass-blur`=22px)，均在 `@supports ((backdrop-filter)…)` 内
- 回退：不支持 `backdrop-filter` 时这些表面本身为 0.52–0.97 不透明实色渐变，可读；`prefers-reduced-transparency: reduce` 下全部关闭 blur 并提升至 0.9+ 实色
- 禁区（维持）：长文本区、编辑区、列表、表格无 blur；内容卡片只有透明渐变底

## 5. 验证记录

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm test` | 0 | 265/265 通过 |
| `npm run build` | 0 | 通过（CSS 74.25 kB，仅 token 化带来的 +0.12 kB） |
| E2E a11y-semantics + dialog-focus-trap + p0b-visual（隔离目录） | 0 | 通过；p0b-visual 内置对比度断言（`--color-text-dim` 对 `--panel-bg` ≥4.5）通过 |
| 视觉对照截图（7 区域 × 1440×900） | — | `ux00-baseline/ux01-after/`，与 before 逐页对照无可见差异（值未变） |

## 6. 后续卡片使用规则

1. 新样式优先复用 §2 既有 token；需要新值时先确认语义是否与现有 token 重合。
2. 提示/横幅一律用 `--notice-*`，不得再写内联 rgba 状态色（存量页面硬编码在 UX-05–07 触及对应页面时逐步收敛）。
3. 不新增 `:nth-child` 定位；同选择器的新覆盖必须写明所属阶段注释。
4. 新动效必须引用 `--motion-*` 并确认 reduced-motion 覆盖。
