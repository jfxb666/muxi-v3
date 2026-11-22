# theme.css 重复规则审计报告（B-09 · v0.2.0）

> 依据：`docs/muxi-v0.2.0-upgrade-plan-2026-11-22.md` B-09 卡。
> 审计对象：`src/renderer/src/styles/theme.css`
> 审计结论：**审计完成，本轮零 CSS 代码改动**（任务书明确允许："若无充分等价证据，允许零 CSS 代码改动，只交付审计清单和延期建议"）。
> 视觉零变化硬门槛下，当前未发现可安全合并的等价重复规则；详见第三节。

## 一、文件画像（2026-11-22 实测，脚本 scripts/theme-css-audit.mjs）

| 指标 | 值 |
|---|---|
| 总行数 | 2838 行 |
| 顶层 + 媒体查询内规则总数 | 382 条 |
| @media 块 | 25 个：断点 1360/1200/1100/1000/900/720/640px，以及 `prefers-reduced-motion: reduce` ×7、`prefers-reduced-transparency: reduce` ×1 |
| 重复选择器（同选择器出现 ≥2 次） | 72 个选择器，合计 194 条规则 |
| **声明块完全等价的重复组** | **0 组**（无任何"同选择器+同声明+同上下文"的纯重复） |

## 二、重复选择器的结构模式

重复选择器不是无效重复，而是**多轮视觉迭代的渐进覆盖层**。以 `.mui-btn`（5 次定义，行 99 / 889 / 1097 / 1583 / 1904）为例：

| 层 | 行 | 新增/覆盖内容 |
|---|---|---|
| 基础层 | 99 | display/padding/border-radius(9px)/背景色 rgba(33,30,73,0.9) 等 13 项 |
| 第 2 层 | 889 | min-height 32px；覆盖 border-color、background；transition 改为 150ms |
| 第 3 层 | 1097 | min-height 改为 var(--control-md)；加 font-family/weight、user-select |
| 第 4 层 | 1583 | background 改为渐变；border-radius 改 10px；border-top-color |
| 第 5 层 | 1904 | min-height 改 35px；padding-inline 13px；font-weight 620 |

关键属性被多层级联覆盖（background ×3、min-height ×3、border-radius ×2），且各层之间穿插 `:hover` / `:focus-visible` / 组件变体规则引用相同变量。合并 5 层为一个块需要逐属性做跨层级联等价分析，任何一处顺序错误都会改变计算样式。

同样的"渐进覆盖层"模式出现在 `.mui-project-card`（5 层）、`.mui-sidebar`/`.mui-topbar`/`.mui-content`/`.mui-card-head`/`.mui-stat`/`.mui-modal`/`.mui-table-wrap`（各 4 层）、`.mui-nav-item`/`.mui-chip`/`.mui-page-*`（各 3 层）等主要组件上。完整 72 项清单由 `node scripts/theme-css-audit.mjs` 随时可复现。

## 三、为什么本轮不合并（等价证据不成立）

任务书 P1 的合并前提是"声明完全相同、作用域/媒体条件/层叠顺序等价"。实测：

1. **等价重复块为 0**：没有任何"仅保留首个、删除其余即可零视觉变化"的候选。
2. **跨层覆盖需要逐属性证明**：72 个重复选择器均含属性覆盖关系（值变化），合并等价性证明成本高于收益，且没有截图对照可以穷尽全部组件状态（hover/active/disabled/焦点/滚动条/深浅弹层）。
3. **收益有限**：合并主要减少行数（"代码更整齐"），任务书明确"不以减少行数作为成功指标"；视觉零变化硬门槛下风险收益比不成立。

依据任务书停止条件（"任一关键页面出现无法解释的差异立即停止；若无充分等价证据，允许零代码改动"），本轮交付审计清单并延期。

## 四、延期建议（后续轮次再评估）

1. **低成本、可证明安全的收敛**（推荐下一轮做）：
   - 5 个 `prefers-reduced-motion: reduce` 块（行 974 / 1417 / 1702 / 2188 / 2431 / 2592 / 2832）内容是否可合并为一个统一块——需先证明各块作用选择器不重叠且声明一致。
   - 4 处 `@media (max-width: 1200px)`、2 处 `@media (max-width: 1360px)` 等同断点块的合并，前提同样是作用域不交叉。
2. **中期重构**（需要单独方案+用户批准）：按"基础层 + 单一覆盖层"重写 `.mui-btn` 等高频组件的 5 层定义，合并时以计算样式 diff（getComputedStyle 全状态快照）+ 五尺寸截图逐页对照作为验收门禁。涉及面大，不适合在增量升级轮内做。
3. **防复发**：后续新增样式遵循"同选择器只保留一处定义 + 显式 class 承载上下文差异"，避免继续叠加第 6 层。

## 五、验证记录

- 本卡无代码改动：`git diff` 仅包含本审计文档与审计脚本。
- 基准截图：B-12 的 12 页 × 5 尺寸最终截图即本轮基线（零改动，无需前后对照）。
- 复现命令：`node scripts/theme-css-audit.mjs src/renderer/src/styles/theme.css`

---

## 更正（2026-11-22，C-08 校准）

- 第一节摘要"`prefers-reduced-motion: reduce` ×7"是正确的；第四节第 1 条把同组块误写为"5 个"（随后列出的行号 974 / 1417 / 1702 / 2188 / 2431 / 2592 / 2832 共 **7** 个是正确的）。以 7 为准，两条现已一致。
- 其余计数（2838 行、382 规则、72 重复选择器、0 等价重复组、25 个 @media）经 `node scripts/theme-css-audit.mjs` 复核保持不变。
