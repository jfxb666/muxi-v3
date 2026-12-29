# MUXI 桌面工作流设计规范

适用于短剧切片和多源混剪。先让用户看清项目、阶段和下一步，再解释阻塞原因与修复动作。快速模式和专业模式共用一套门禁、审片记录和交付结果。

本页以 [theme.css](../../src/renderer/src/styles/theme.css) 为令牌来源，以 [AppleUi.tsx](../../src/renderer/src/components/AppleUi.tsx) 为控件参照。第 1 至 3 节记录底座与布局约束，第 4 至 8 节定义接入目标。四个原语只处理展示和回调，阶段切换、持久化、云端请求与导出校验由宿主接入。

## 1. 主题与语义色

主题由 `html[data-resolved-theme]` 解析为 `light`、`dark` 或 `anime`，根节点回退到浅色。跟随系统是一种选择策略。组件只引用令牌，禁止按主题名分支写颜色。表中数值用于设计核对，代码使用 `var(--ios-…)`。

| 用途 | 令牌 | 浅色 light | 深色 dark | 暮光 anime |
| --- | --- | --- | --- | --- |
| 窗口背景 | `--ios-bg` | `#eef1f6` | `#10141b` | `#f6f0fb` |
| 磨砂工具栏、任务坞 | `--ios-glass-bar` | `#f9fafc` | `#171c25` | `#fcf9ff` |
| 主卡片 | `--ios-card` | `#fff` | `#1b212c` | `rgb(255 253 255 / .97)` |
| 吸顶、不透底表面 | `--ios-card-solid` | `#fff` | `#1b212c` | `#fffdff` |
| 内层分组 | `--ios-subcard` | `#f5f7fb` | `#242c39` | `#f8f4fc` |
| 浮层 | `--ios-sheet` | `#fff` | `#1c222d` | `#fffaff` |
| 卡片边界 | `--ios-card-border` | `#d8e0ea` | `#343f50` | `#e4d7ef` |
| 标题、正文 | `--ios-label` | `#162338` | `#f3f6fc` | `#281b3b` |
| 次正文、禁用原因 | `--ios-label-2` | `#405067` | `#ccd6e4` | `#4b395e` |
| 弱文字、时间码 | `--ios-label-3` | `#55657b` | `#abb9cd` | `#685374` |
| 辅助序号 | `--ios-label-4` | `#65758b` | `#91a3bb` | `#756389` |
| 主操作填充 | `--ios-blue` | `#205fcb` | `#2867ce` | `#7140bb` |
| 信息、链接、焦点 | `--ios-blue-text` | `#154fa9` | `#9bc9ff` | `#5b26a6` |
| AI 增强、混剪标识 | `--ios-ai-text` | `#6041aa` | `#dac2ff` | `#9f1655` |
| 成功、通过 | `--ios-green-text` | `#086040` | `#82e5bd` | `#065c40` |
| 警告、过期 | `--ios-orange-text` | `#864006` | `#ffd18d` | `#873505` |
| 阻塞、失败 | `--ios-red-text` | `#a11b2b` | `#ffb2b5` | `#a11c44` |

状态文字、底色、边框按同一色族配套。阻塞用 `--ios-red-text`、`--ios-red-tint`、`--ios-red-border`，其余色族把 `red` 换成 `orange`、`green`、`blue` 或 `ai`。状态必须带文字和图标。未检查使用中性 `--ios-inset` 与 `--ios-label-2`，禁止填补虚构的通过率或分数。

| 层次 | 复用做法 | 使用边界 |
| --- | --- | --- |
| 窗口 | `.ios-window-shell`、`.ios-app-canvas`、`.ios-toolbar` | 仅画布持有暮光背景图。工具栏保留 26px 模糊，按钮区域用 `.ios-no-drag` |
| 工作面 | `.muxi-page-shell` 内用 `.ios-card`、`.muxi-surface` | 每张卡承载一个任务，分区用 `.ios-subcard` 或 `--ios-separator`，避免多层玻璃叠加 |
| 输入与选择 | `.ios-input`、`.segment-control` | 输入框用 `--ios-input-bg` 和 `--ios-input-focus-bg`。分段选择用 `--ios-segment-track`、`--ios-segment-thumb` 与 `--ios-segment-shadow` |
| 操作 | `.ios-press` 配 `.ios-btn-primary`、`.ios-btn-tinted`、`.ios-btn-glass`、`.ios-btn-ai` | 每阶段一个主要动词，次操作留给修复、返回和查看。禁用用 `--ios-disabled-bg`、`--ios-disabled-fg`，文字对比不足时用 `--ios-label-2` |
| 浮层 | `.ios-sheet-backdrop`、`.ios-sheet-panel` | 模态任务沿用 AppleSheet 视觉。校验提示放在原位置，避免每条错误都弹窗 |

## 2. 排版、间距、圆角与阴影

正文沿用 `--font-sans`，系统字体优先，中文回退到苹方、冬青黑体或微软雅黑 UI。根字号 14px，行高 1.48。路径、错误码和时间码使用 `--font-mono`，动态计数用 `.tabular-nums` 避免跳动。

| 层级 | 字号 / 字重 | 示例 |
| --- | --- | --- |
| 项目标题 h1 | `clamp(22px, 2.2vw, 27px)` / 700，行高 1.18，字距 −0.03em | `.muxi-page-title`，每页一个 |
| 区域标题 h2 | 交付 18px / 650，输入分组 15px / 650 | `.delivery-grid h2`、`.input-section-title h2` |
| 局部标题 h3 | 13px / 650 | `.editor-title h3` |
| 说明、状态 | 12.5px / 常规，行高 1.65，筛选与徽章 12px / 600–700 | `.muxi-page-subtitle`、`.review-choices`、`.muxi-badge` |
| 紧凑元数据 | 11.5–12px | 技术标识、非关键快捷键。原因和主要动作至少 12px |

- 局部布局按 4px 栅格组织。图标与文字间留 4–6px，同组动作留 8px，组内行间留 8–12px。根字号为 14px，Tailwind 的 rem 单位按根字号折算，像素验收以计算样式为准。
- 页面外边距用 `--workspace-pad = clamp(16px, 2.1vw, 32px)`，分区间隔用 `--workspace-gap = clamp(14px, 1.25vw, 20px)`，卡内留白用 `--panel-pad = clamp(14px, 1.4vw, 22px)`。
- 圆角从内到外依次为 `--radius-sm` 7px、`--radius-control` 10px、`--radius-panel` 13px、`--radius-card` 17px、`--radius-sheet` 21px。胶囊仅用于短标签或图标按钮。
- 轻量浮起用 `--ios-shadow-sm`，工作卡用 `--ios-shadow-card`，可交互悬停或吸顶栏用 `--ios-shadow-card-hover`，主按钮用 `--ios-shadow-primary`，模态层用 `--ios-shadow-sheet`。子卡用分隔线即可。
- 沿用 `--ease-spring`，按压约 160ms，卡片过渡约 220ms。遵循现有 `prefers-reduced-motion: reduce`，不依赖动画传递结果。

## 3. 桌面布局与最小窗口

[主窗口](../../src/main/index.ts) 的最小尺寸为 **1020×700**。外壳纵向排列工具栏、主滚动区、任务坞。`body` 已隐藏溢出，主区保留 `main.ios-scroll.flex-1.min-h-0.overflow-y-auto`。项目头部与工作区一起滚动，任务坞占用真实高度。避免固定高度卡片和覆盖主按钮的底栏。

| 条件（CSS px） | 行为与验收 |
| --- | --- |
| 常规桌面 | 内容居中，`.muxi-page-shell` 最大 1540px，底部留 28px。项目、阶段、模式按可用宽度换行 |
| 宽 ≤1110 / ≤1100 | 先收紧工具栏左右内边距，再隐藏辅助快捷键说明。保留项目名、模式、阶段和主动作 |
| 1020×700 | 工作区左右各约 21.4px，扣除 6px 滚动槽，内容约 971px。交付上排两列各约 478.6px，列间 14px，回执通栏。52px 工具栏和 38px 示例任务坞下主区约 610px，内容可纵向滚动 |
| 宽 ≤995 / ≤980 | `.delivery-grid` 改单列，随后 `.source-grid` 改双列且首项通栏。预览边界面板沿用 `auto-fit` 与 `minmax(min(425px, 100%), 1fr)` |
| 宽 ≤960 / ≤790 或高 ≤630 | 工具栏在宽 ≤960 时换行。宽 ≤790 或高 ≤630 时审片筛选取消吸顶，摘要改两列，主区滚动留白改为 14px |
| 宽 ≤760 / ≤640 / ≤620 | 标题缩至 20px，随后素材区单列、启动栏恢复普通流，旧阶段导航改为单列。新头部按内容换行，窄列仍能操作 |

1. 所有可收缩的网格列使用 `minmax(0, 1fr)`，弹性子项加 `min-w-0`，动作组允许换行。文件名、原因、错误码、项目名和路径用 `overflow-wrap: anywhere`。路径要能选中复制，关键提示不可省略。
2. 通常只保留一个页面纵向滚动容器。已有 `.selection-list` 可在 `clamp(160px, 30vh, 300px)` 内独立滚动。不得要求横向滚动才能找到操作。
3. 现有 `.launch-bar` 距底 12px，主区默认 `scroll-padding-block` 为 12px / 105px。存在 `.review-filters` 时为 116px / 24px。长提示放在普通流，避免叠加第二个吸顶栏。缩放后逐项 Tab 验证焦点完整露出。
4. 新组件可放进现有页面容器。避免把阶段栏和模式切换都塞入旧 `.workflow-nav` 的 345–420px 中列，避免把三块交付区域嵌进第二层 `.delivery-grid`。

## 4. 无障碍与键盘

- 正文及提示文字目标对比度至少 4.5∶1，大字、关键图形与焦点边界至少 3∶1。三套主题逐一核对叠加后的颜色。严重性用图标、中文标签和文字共同表达，选中态还应有勾选、下划线或分段滑块。
- 使用原生 `button type="button"`、`input`、`details/summary`。图标装饰用 `aria-hidden="true"`，纯图标按钮必须有包含对象和动词的 `aria-label`，如“试听第 8 条片尾”。应用现有 `:focus-visible` 的 2px `--ios-blue-text` 轮廓与 2px 偏移，容器要留出空间。
- 主按钮沿用 `.muxi-cta` 40px 最小高度，常规按钮至少 29px，紧凑分段和筛选至少 28px，输入框至少 32px。单选框整行可点。DOM 顺序与视觉顺序一致，禁止正数 `tabIndex`。
- 禁用动作必须在附近说明原因和恢复路径。设置原生 `disabled` 与 `aria-describedby`，由 `useId()` 生成关联 ID，原因在悬停前就可见。禁用原因不能只写在 `title` 中。无目标或无回调的可选操作直接省略。
- 计数、警告和结果变化用 `role="status"`。当前操作被阻塞时仅播报最重要的一条，使用 `role="alert"`，不包裹操作按钮。相同阻塞在同一页仅保留一个实时播报源。旧回执变更、筛选切换均不抢焦点。
- 阶段切换后把焦点移到新区域标题。定位成片时先更新筛选，再在渲染后聚焦对应卡片或其首个可操作项。弹层打开后管理焦点，Esc 关闭后回到触发控件。

| 焦点位置 | 键盘行为 |
| --- | --- |
| 页面通用 | Tab / Shift+Tab 顺序移动。Enter 或空格激活按钮与原生折叠条 |
| 阶段导航与生产模式 | 左右键循环聚焦可用按钮，Home / End 到首尾，Enter 或空格确认。阶段用 `aria-current="step"`，模式用有名称的 `group` 和 `aria-pressed` |
| 审片工作台 | 筛选按钮用 Tab 和空格。接入 [useReviewShortcuts](../../src/renderer/src/hooks/useReviewShortcuts.ts) 后，上下键切换可见成片，空格试听，L 锁定，R 修复。输入、组合输入、弹窗和原生控件操作优先 |
| 交付目标 | 原生同名 radio，方向键选择，空格确认，Tab 退出。每个面板独立命名，禁用目标可读原因 |

## 5. 项目头部与 Step 1 素材准备

以 [WorkflowShell](../../src/renderer/src/components/WorkflowShell.tsx) 统一两个入口。头部依次放工作流标识、项目名、必要的分集或条数说明、三步导航、生产模式。新建项目没有剧名时显示“新建项目”。页面内保留一个 h1，阶段内容从 h2 起。

- `WorkflowProjectHeader` 的 `workflow` 取 `series` 或 `mashup`，传入 `projectName`、`subtitle`，子节点依次放 `WorkflowStageRail` 与 `ProductionModeSwitch`。
- `WorkflowStageRail` 接收 `current`、`stages` 和 `onChange`。按 1 素材、2 审片、3 交付传入唯一阶段 ID。已完成用 `done`，不可进入用 `disabledReason`。未排片时说明“生成方案后可审片”。有方案但交付受阻时仍允许进入交付页查看原因。
- `ProductionModeSwitch` 是受控选择，`value` 为 `quick` 或 `pro`。切换只改变参数展示密度，保留已选素材、手动修改、锁定项和会话。模式值与模型档位、联网授权分别保存。

| 内容 | 快速模式 | 专业模式 |
| --- | --- | --- |
| 首屏 | 必需素材、目标条数、推荐时长、开始排片 | 同一基础表单，按任务分组显示高级设置入口 |
| 默认路径 | 本地规则可直接使用，无需 API Key。未选择模板或片尾时明确显示关闭 | 时长上下限、分布策略、模板与片尾、模型、混剪包装分组折叠，摘要展示已修改值 |
| 反馈 | 主动作旁说明已识别素材与下一步，保留第一条阻塞的修复按钮 | 高级项导致阻塞时，跳转展开对应组并聚焦字段。返回快速模式后仍要显示该原因 |

### 统一门禁表达

[GateBlockerBanner](../../src/renderer/src/components/GateBlockerBanner.tsx) 接收单条或数组 `issues`，按 `blocker → warning → info` 稳定排序。首项始终可见，原生折叠条列出剩余项数和其中的阻塞数。空数组不占位。每项提供 `code`、`severity`、`reason`，按需提供 `affectedCount` 与 `action`。按钮文案写具体动作，`kind` 用 `fix` 或 `navigate`。独立禁用说明用 `DisabledReasonHint`，令其 `id` 与控件的 `aria-describedby` 一致。

| 级别 | 示例原因 | 对应动作 |
| --- | --- | --- |
| 阻塞 | 第 3 集原片已移动，影响 2 条 | 重新选择原片 |
| 警告 | 第 8 条片尾已自动调整，请试听确认 | 试听片尾 |
| 信息 | 已复用上次素材分析 | 查看分析记录 |

错误码来自真实检查结果，仅作排障索引。缺少明细时写“缺少上次检查记录，请复检”。不要把条目数、检查项数和任务数相加，不展示堆栈、密钥或未经处理的服务端报文。

## 6. Step 2 问题优先审片

页面按“项目摘要 → 当前阻塞与操作 → 筛选和定位 → 成片卡与证据 → 批量操作”排列。摘要列出总数、已检查数、需确认数和版本。首次进入默认“全部”，仍按问题优先排序，保留用户后续筛选。卡片标题始终保留原条号，修复后排序变化也能追溯。

[ReviewTriageBar](../../src/renderer/src/components/ReviewTriageBar.tsx) 只接收本批展示数据。由宿主将实际体检、整批校验及本地锁定状态映射为 `{ no, status, locked }`。未检、自动修复待确认与阻塞分别表达。

| 展示状态 | 映射建议 | 命中筛选（另含全部） |
| --- | --- | --- |
| `blocked` | 成片体检拦截，或硬规则明确指出该条阻塞 | 待处理、阻塞导出 |
| `pending` | 缺少复检记录、证据过期或仍需人工处理 | 待处理 |
| `repaired` | `repaired_warn`，自动修复后仍待确认 | 待处理、已修复 |
| `ready` | 本版检查通过且没有待办 | 无额外状态筛选 |
| `locked` 标记 | 可与以上任一状态共存，保护编辑意图 | 已锁定 |

- `filterAndSortReviewItems(items, filter)` 返回新数组。优先级按上表前四行排列，同级保留输入顺序和原对象。五个计数取自全批，彼此可重合。搜索进一步缩小结果时，用 [ReviewFilters](../../src/renderer/src/components/ReviewFilters.tsx) 的搜索区说明实际命中数，避免重复显示两套筛选按钮。
- “定位首个阻塞项”先调用 `onFilterChange("blocked")`，再调用 `onLocateBlocker(no)`。宿主清空会遮挡目标的搜索词，在列表更新后按条号滚动和聚焦。没有阻塞时隐藏定位入口。整批规则无法定位单条时，在门禁横幅里提供批量复检。
- 卡片以 [ClipHealthBadge](../../src/renderer/src/components/ClipHealthBadge.tsx) 和检查明细承载证据。按“发现了什么 → 来源 → 可复核数据 → 修复动作”展开，例如“第 8 条片尾静音偏短 · 本地音频检测 · 0.21 秒 · 试听片尾”。区分本地体检、AI 建议、人工修改，保留集号、时间码和可试听或预览入口。缺失证据直接标为待复检。
- `revision` 与 `reviewedRevision` 都存在且不相等时显示过期提醒，版本 0 有效。旧会话缺少任一版本由宿主标记待检查。编辑后更新版本并使旧交付回执失效，异步结果按项目和版本匹配，避免覆盖新编辑。
- AI 重审前显示保留数与实际重排数。宿主向已有重审操作传入锁定条号，批量修复也应保护锁定项。全部锁定时禁用重审并提示先解锁。锁定不能消除阻塞。锁定写入失败时恢复原状态，部分成功仅更新已确认条目。

## 7. Step 3 交付中心

[DeliveryPreflightPanel](../../src/renderer/src/components/DeliveryPreflightPanel.tsx) 使用三个始终存在的命名区域。宽屏上排为目标与检查单，下排为回执。窄屏阅读与 Tab 顺序均为目标、检查、结果。

| 区域 | 数据与行为 | 空态和异常 |
| --- | --- | --- |
| 交付目标 | `targets`、`target`、`onTargetChange` 控制单选。剪映草稿覆盖本批时间线，MP4 按勾选范围输出。通过 `targetContent` 放入路径或 [DeliverySelection](../../src/renderer/src/components/DeliverySelection.tsx) | 无目标时提示先选择。不可用目标须有 `disabledReason`。切换目标后重新计算检查单 |
| 交付前检查单 | `checks` 逐项给出状态、原因、修复或跳转。按阻塞、待检查、警告、通过排序，唯一主动作由 `deliveryAction` 提供 | 缺少清单、存在阻塞或待检查均禁用交付。警告单独存在时允许继续。任务执行中用 `disabledReason` 说明等待原因 |
| 交付结果与回执 | `receipt` 显示实际目标、成功、其中复用、失败、跳过及路径。`onOpenPath` 与 `onViewLog` 绑定实际历史结果 | 无回执时显示“暂无交付回执”。`stale` 为真时显示已过期，仍可查看旧路径与日志。无路径或回调时隐藏相应操作 |

**检查范围** 由宿主按目标计算。至少核对项目版本、整批硬规则、目标范围内的成片体检、素材可用性和目标目录。草稿再检查剪映状态与草稿路径，MP4 再检查选择数量与编码能力。勾选部分 MP4 时避免把未选条目的局部问题计入已选条目，整批硬规则仍需单独检查。每条检查分配稳定的唯一 ID，切换目标或编辑期间先清空失效结果或设为 `unchecked`。

**交付判定** 由 `summarizePreflightChecks` 返回 `total`、`passed`、`warnings`、`blockers`、`unchecked` 和 `canDeliver`。可交付要求清单非空且无阻塞、无待检查。提交前还需选中可用目标并通过任务状态检查，主进程仍须执行实际校验。没有明细时不能从零条失败推断全部通过。

**回执口径** 以本次目标范围为分母，成功、失败、跳过互斥，复用是成功的子集。成功 6、其中复用 3、失败 1、跳过 2 对应 9 条。入队不计成功，文件写出与质检结果分别说明。保留 [ExportQcSummaryList](../../src/renderer/src/components/ExportQcSummaryList.tsx) 的逐文件质检证据和已备份旧草稿的路径。宿主按项目、版本、选择范围和实际交付配置判定过期，禁止将旧回执冒充本次结果。

## 8. AI 云端数据授权微文案

授权点放在首次发送前。明确接收方、数据类别、用途、范围、可能费用与可选本地路径。服务商、传输类别或授权范围变化时重新说明并确认。切换至专业模式、打开设置或已有密钥均不代表用户同意上传。

| 情境 | 建议文案 | 操作 |
| --- | --- | --- |
| 本地规则 | 在本机分析字幕和音频，无需云端模型或 API Key。 | 使用本地规则 |
| 云端文本 | 为推荐切点，本次会向「服务商 / 模型」发送所选剧集的字幕文本与时间信息，可能产生模型费用。 | 同意并发送文本 / 改用本地规则 |
| 云端视觉 | 为复核切点，本次会向「服务商 / 模型」发送抽取的分镜图与时间信息。画面可能含人物和字幕，可能产生模型费用。 | 同意并发送分镜 / 改用本地规则 |
| AI 重审 | 保留已锁定的 3 条，仅重排其余 7 条。 | 查看发送范围 / 继续重审 |

以上为模板。接入时按实际请求补全剧名、选段、上下文、分镜或其他字段及接收方，发送范围和可修改范围分开说明。若模型会接收整剧上下文，锁定条目仍可能进入分析输入。拒绝或取消时不发出该云端请求，保留已选素材与本地流程。禁止在屏幕或日志回显密钥，禁止承诺未经验证的“完全离线”“绝不上传”或“零费用”。

## 9. Wave 2 接入验收

- [ ] 两条工作流使用同一头部和层级，切换模式后素材、专业参数与锁定状态仍在。断网、无密钥时本地路径可达。
- [ ] 浅色、深色、暮光分别检查 1020×700、995px / 996px 交付断点、常规桌面与缩放后的窄区。长英文项目名、无空格路径、长错误码换行，焦点和主操作不会被工具栏、吸顶栏或任务坞遮住。
- [ ] 仅用键盘切换阶段和模式、展开门禁、定位阻塞、修复后继续、选择交付目标、打开路径和查看日志。读屏可辨当前阶段、禁用原因、受影响条数和过期回执。
- [ ] 测试空批次、全锁定、部分修复、未复检、旧版本、无目标、警告、阻塞、复用和失败混合结果。验证 AI 重审保留锁定条目，过期结果不会覆盖新会话。
- [ ] 在仓库根目录运行 `npx vitest run tests/unit/ui-primitives.test.ts`，对四个原语及测试执行 ESLint 零警告检查，执行 `npm run typecheck`。静态渲染覆盖属性和文案，接线后的焦点、真实门禁与交付结果另做应用内验收。
