// 应用内帮助中心内容数据（A-01）。
// 内容为结构化 TypeScript 数据：不引入 Markdown 渲染依赖，不用 dangerouslySetInnerHTML。
// 每篇文章的内容都经过与当前分支实际代码核对，verifiedAgainstVersion 记录核对版本；
// relatedRoute 只允许引用真实存在的应用路由（见 knownHelpRoutes），禁止指向不存在的页面。

export type HelpCategoryId =
  | "getting-started"
  | "projects-assets"
  | "ai-provider"
  | "review-composition"
  | "render-qa-export"
  | "settings-troubleshooting";

export interface HelpCategory {
  id: HelpCategoryId;
  name: string;
  description: string;
}

export interface HelpArticleSection {
  heading: string;
  paragraphs?: string[];
  steps?: string[];
  notes?: string[];
}

export type HelpRoutePath =
  | "/projects"
  | "/settings"
  | "/project/:projectId/assets"
  | "/project/:projectId/analysis"
  | "/project/:projectId/candidates"
  | "/project/:projectId/composition"
  | "/project/:projectId/batches"
  | "/project/:projectId/tasks"
  | "/project/:projectId/reports"
  | "/project/:projectId/clips"
  | "/project/:projectId/renders"
  | "/project/:projectId/export";

export interface HelpArticle {
  id: string;
  title: string;
  summary: string;
  categoryId: HelpCategoryId;
  keywords: string[];
  sections: HelpArticleSection[];
  relatedArticleIds: string[];
  relatedRoutes?: Array<{ label: string; path: HelpRoutePath }>;
  verifiedAgainstVersion: string;
}

export const helpCategories: HelpCategory[] = [
  { id: "getting-started", name: "新手入门", description: "MUXI 是什么、第一次如何开始" },
  { id: "projects-assets", name: "项目与素材", description: "创建项目、扫描目录、管理素材引用" },
  { id: "ai-provider", name: "AI 分析与 Provider", description: "配置 OpenAI 兼容模型，理解本地与云端边界" },
  { id: "review-composition", name: "候选审核与组合", description: "审核高光候选、编排成片方案" },
  { id: "render-qa-export", name: "渲染、QA 与导出", description: "渲染任务、QA 检查、人工批准与交付" },
  { id: "settings-troubleshooting", name: "设置与故障排查", description: "媒体工具、备份恢复与常见问题" },
];

const VERIFIED = "0.2.0";

export const helpArticles: HelpArticle[] = [
  {
    id: "muxi-overview",
    title: "MUXI 是什么：完整工作流总览",
    summary: "MUXI 是本地优先的短剧生产工具：素材不出本机，从扫描到导出共九个真实阶段。",
    categoryId: "getting-started",
    keywords: ["定位", "工作流", "九个阶段", "本地优先", "隐私", "云端", "流程"],
    sections: [
      {
        heading: "MUXI 做什么",
        paragraphs: [
          "MUXI 帮你把一整个项目目录里的短剧视频，变成经过人工审核的可交付成片。所有素材都保存在你自己的电脑上，MUXI 只记录引用路径，不复制、不移动、不上传原始文件。",
          "唯一的联网环节是可选的云端剧情分析：只有在你配置了 AI Provider 并逐次确认发送范围后，必要的文本和场景元数据才会发给你指定的模型服务。",
        ],
      },
      {
        heading: "完整生产链路（九个阶段）",
        steps: [
          "创建项目并确认素材授权",
          "扫描项目目录，素材经 FFprobe 探测入库",
          "本地场景切分与关键帧提取",
          "本地 ASR 转写对白（可选安装 whisper.cpp）",
          "云端剧情分析生成高光候选（可选，需 Provider）",
          "人工审核候选：保留 / 驳回 / 稍后",
          "组合编排方案并通过校验",
          "FFmpeg 渲染与自动 QA",
          "人工批准后导出成片（含 SHA-256 校验）",
        ],
        notes: [
          "手工剪辑不需要云端模型：创建片段、渲染和导出在未配置 Provider 时也能完成。",
          "审核、QA、批准是三个独立门禁，任何一个不满足都不会进入导出。",
        ],
      },
      {
        heading: "从哪里开始",
        paragraphs: [
          "第一次使用推荐先看「第一次创建项目」，或直接在项目总览创建样例项目，用 12 秒真实测试素材走完整链路。",
        ],
      },
    ],
    relatedArticleIds: ["first-project", "provider-setup"],
    relatedRoutes: [{ label: "前往项目总览", path: "/projects" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "first-project",
    title: "第一次创建项目",
    summary: "三步创建项目：填写名称、选择工作目录、确认素材授权；保存后自动开始扫描。",
    categoryId: "getting-started",
    keywords: ["创建项目", "授权", "工作目录", "自动扫描", "新建", "样例项目", "授权声明"],
    sections: [
      {
        heading: "创建步骤",
        steps: [
          "在项目总览点击「新建项目」。",
          "填写项目名称，例如：夜色短剧。",
          "点击「浏览」选择一个本地目录作为工作目录；该目录不会被复制或移动。",
          "勾选素材授权声明（我确认拥有素材的版权或已获得必要的剪辑、改编和发布授权）。",
          "点击「创建并扫描」——项目创建后会自动递归扫描该目录中的视频。",
        ],
        notes: [
          "授权声明会记录确认时间，但不替代正式法律授权文件。",
          "FFmpeg / FFprobe 未就绪时无法创建项目；先在设置页确认媒体工具状态。",
          "工作目录之后可以重新选择（项目卡上的「重新选择目录」），原有素材记录会保留。",
        ],
      },
      {
        heading: "没有素材？先用样例项目练手",
        paragraphs: [
          "项目总览提供「创建样例项目」：它会用本机 FFmpeg 生成 12 秒真实测试画面并自动扫描入库，不包含任何外部版权素材。你可以用它安全地走完分析、审核、渲染、导出的全流程。",
        ],
      },
    ],
    relatedArticleIds: ["assets-scan", "muxi-overview"],
    relatedRoutes: [
      { label: "前往项目总览", path: "/projects" },
      { label: "打开素材管理", path: "/project/:projectId/assets" },
    ],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "assets-scan",
    title: "扫描与导入素材",
    summary: "扫描会递归发现项目目录中的视频并探测真实媒体参数；也可以手动导入单个视频。",
    categoryId: "projects-assets",
    keywords: ["扫描", "导入", "素材", "文件缺失", "探测失败", "增量", "全量", "重检", "缩略图"],
    sections: [
      {
        heading: "扫描项目目录（推荐）",
        steps: [
          "进入素材管理，点击「扫描项目目录」。",
          "扫描会递归发现目录中的视频文件（mp4 / mkv / avi / mov / webm 等），逐个用 FFprobe 探测时长、分辨率、编码等真实参数并生成缩略图。",
          "扫描进行中可以看到当前处理的文件和已发现/新增/更新/跳过/失败计数，可随时取消。",
        ],
        notes: [
          "增量扫描只处理变化；「全量重扫」会重新核对本目录所有文件。",
          "扫描被应用重启中断时，状态会显示为扫描失败，可重新扫描；增量扫描会跳过已入库文件。",
        ],
      },
      {
        heading: "导入单个视频",
        paragraphs: [
          "如果素材不在项目目录里，点击「导入视频」选择单个文件；MUXI 同样只记录引用路径。导入时如果检测到内容相同的素材，会提示重复引用，但不会自动删除任何文件。",
        ],
      },
      {
        heading: "素材状态与批量操作",
        paragraphs: [
          "每个素材有三种状态：可用（可预览、可识别、可渲染）、文件缺失（源文件被移动或删除）、探测失败（FFprobe 无法读取）。顶部筛选器可按状态、识别情况过滤；存在缺失或探测失败素材时，列表上方会出现「查看问题素材（N）」快捷筛选。",
          "勾选多个素材后，底部浮动条支持批量移除引用和批量发起识别。移除引用不会删除源文件。",
        ],
      },
    ],
    relatedArticleIds: ["first-project", "analysis-review"],
    relatedRoutes: [{ label: "打开素材管理", path: "/project/:projectId/assets" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "provider-setup",
    title: "配置 AI Provider（可选）",
    summary: "云端剧情分析是可选能力；手工剪辑、渲染和导出不依赖任何云端模型。",
    categoryId: "ai-provider",
    keywords: ["Provider", "API Key", "可选", "云端", "模型", "测试连接", "测试历史", "角色", "OpenAI", "兼容"],
    sections: [
      {
        heading: "什么时候需要配置",
        paragraphs: [
          "只有「剧情与高光分析」需要云端模型：它把场景元数据和对白文本发给 OpenAI 兼容接口，生成高光候选。场景切分、关键帧、本地 ASR、手工片段、渲染、QA 和导出全部在本机完成，不需要任何 API。",
        ],
      },
      {
        heading: "配置步骤",
        steps: [
          "设置 → AI 模型接入 → 点击「添加」，填写名称、Base URL、API Key、默认模型 ID（可留空单价，未知时不会显示金额）。",
          "保存后立即「获取模型」拉取模型列表；列表为空的 Provider 可手动输入模型 ID。",
          "「测试连接」验证接口可达；「测试模型」用真实推理验证所选模型（可选 JSON 结构化输出测试）。",
          "在「模型角色分配」把验证过的模型绑定为剧情分析角色——未配置该角色时 AI 识别页不能启用云端分析。",
        ],
        notes: [
          "API Key 通过系统加密存储（Windows DPAPI / safeStorage），不写入日志、数据库明文或诊断包。",
          "Provider 卡片展开后可查看「测试历史」：最近 5 条真实连接/推理记录。",
          "每次云端分析前，AI 识别页会展示请求预览：发送哪些字段、预估 Token 与成本，需要你逐次确认后才会发送。",
        ],
      },
    ],
    relatedArticleIds: ["analysis-review", "troubleshooting-ffmpeg"],
    relatedRoutes: [{ label: "打开设置", path: "/settings" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "analysis-review",
    title: "AI 识别与高光审核",
    summary: "先本地处理（场景切分、ASR），可选云端分析；候选必须经过人工审核并具备证据才能进入组合。",
    categoryId: "review-composition",
    keywords: ["识别", "审核", "候选", "证据", "场景切分", "ASR", "转写", "模型推断", "人工核实", "驳回", "保留", "快捷键", "空格", "方向键"],
    sections: [
      {
        heading: "AI 识别：按顺序的三个阶段",
        steps: [
          "场景切分：FFmpeg 镜头边界 + 关键帧，本地执行。",
          "本地语音转写：whisper.cpp 在本机把对白转成带时间码的文本；未安装时会自动跳过该阶段。",
          "剧情与高光分析（可选）：需要已配置并确认的 Provider；发送前必须确认请求预览。",
        ],
        notes: [
          "可以一次勾选多个素材批量执行；运行中切换页面不会丢失进度，返回 AI 识别页会恢复真实阶段与日志。",
          "术语与边界：MUXI 当前不包含 OCR（画面文字识别）与视觉画面理解能力，候选只来自镜头切分、对白转写与已配置的云端剧情分析；界面不会显示这些不存在的能力。",
        ],
      },
      {
        heading: "高光审核：先看证据，再看模型结论",
        paragraphs: [
          "每条候选会显示视频预览、时间范围、证据、推荐理由和风险。证据有明确来源标签：场景证据、对白证据、人工核实；「模型推断」表示该候选缺少自动证据。",
          "审核动作三选一：保留 / 驳回 / 稍后。顶部筛选器与批量保留/驳回可处理大量候选；上一条/下一条按钮可快速切换。",
        ],
      },
      {
        heading: "无证据候选怎么办",
        paragraphs: [
          "缺少自动证据的候选（模型推断或手工创建）不会进入自动组合。可以在详情页点击「人工核实」记录你已核对时间码与内容；核实后仍需手动保留，才能被组合编排使用。",
        ],
      },
    ],
    relatedArticleIds: ["provider-setup", "composition"],
    relatedRoutes: [
      { label: "打开 AI 识别", path: "/project/:projectId/analysis" },
      { label: "打开高光审核", path: "/project/:projectId/candidates" },
    ],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "composition",
    title: "组合编排成片方案",
    summary: "从已审核且有证据的候选片段组装方案：时间线排序、微调入出点、校验通过后才能渲染。",
    categoryId: "review-composition",
    keywords: ["组合", "编排", "时间线", "校验", "版本", "片段池", "角色", "排序", "渲染方案"],
    sections: [
      {
        heading: "基本流程",
        steps: [
          "顶部选择批次与方案（方案由批次自动生成，或从候选手工组装）。",
          "从左侧片段池把候选加入时间线；拖拽或上移/下移调整顺序。",
          "选中片段后可在右侧修改入点/出点（秒）与角色（开场/中段/收尾）。",
          "点击「保存编排」生成一条新版本记录；校验随保存自动执行。",
        ],
        notes: [
          "只有已审核保留且证据达标的候选才会出现在片段池；模型推断候选不会出现。",
          "方案必须校验通过才能渲染；时长不满足批次目标范围时校验会给出明确错误。",
          "「按时间码排序」是确定性排序，不是 AI 评分。",
        ],
      },
      {
        heading: "版本与恢复",
        paragraphs: [
          "每次保存都会生成版本记录（v1、v2……）。恢复历史版本会生成一条新版本记录，当前未保存的修改会丢失，所以恢复前需要确认。",
        ],
      },
    ],
    relatedArticleIds: ["analysis-review", "render-qa-approval"],
    relatedRoutes: [{ label: "打开组合编排", path: "/project/:projectId/composition" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "render-qa-approval",
    title: "渲染、QA 与人工批准",
    summary: "渲染在本地用 FFmpeg 执行；QA 自动检查成片；QA 与人工批准都满足后才能导出。",
    categoryId: "render-qa-export",
    keywords: ["渲染", "QA", "批准", "暂停", "恢复", "取消", "重试", "任务中心", "黑帧", "音轨", "任务计数", "自动刷新", "草稿"],
    sections: [
      {
        heading: "渲染任务",
        paragraphs: [
          "方案通过校验后可启动渲染；单片段可在「剪辑片段」或「渲染任务」页发起，批量方案在「组合编排」或「批量生产」发起。所有任务汇聚在任务中心。",
          "渲染进行中可暂停、继续、取消；失败或 QA 未通过的任务可重试。自动刷新不会清除你选中的任务和未提交的审批输入。",
        ],
      },
      {
        heading: "QA 自动检查",
        paragraphs: [
          "渲染完成后自动生成 QA 报告：解码校验、时长、音轨、黑帧、静音等检查项逐条给出观测值、预期范围和建议动作。QA 结果分为通过 / 警告 / 未通过。",
        ],
        notes: [
          "QA 未通过的任务不能批准交付；QA 有警告时批准必须填写接受理由。",
        ],
      },
      {
        heading: "人工批准",
        paragraphs: [
          "QA 满足要求后，在任务中心的「人工交付审核」填写审核人并批准。批准记录会保留审核人、理由和时间；渲染或 QA 变化后旧批准会自动失效，需要重新审批。",
        ],
      },
      {
        heading: "任务计数与自动刷新",
        paragraphs: [
          "顶部「任务」入口显示当前项目真实进行中的任务数（排队 / 渲染中 / QA 检查 / 暂停四种状态都算进行中），点击直接进入任务中心。空闲时不显示数字；刷新失败时保留上一次真实结果并提示，不会用假 0 冒充。",
          "计数每 12 秒自动刷新，窗口最小化时暂停；任务中心页面自身的 2.5 秒刷新保持不变，两处不会叠加请求。",
          "任务中心自动刷新（2.5 秒）不会清除你选中的任务、筛选条件、事件日志滚动位置或未提交的审批输入草稿；只有任务的真实状态变化会更新界面。",
        ],
      },
    ],
    relatedArticleIds: ["composition", "export-delivery"],
    relatedRoutes: [
      { label: "打开任务中心", path: "/project/:projectId/tasks" },
      { label: "打开渲染任务", path: "/project/:projectId/renders" },
    ],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "export-delivery",
    title: "导出成片",
    summary: "导出前有三项门禁：渲染已完成、QA 非失败、人工批准已通过；导出是流复制直出并带完整校验记录。",
    categoryId: "render-qa-export",
    keywords: ["导出", "交付", "门禁", "SHA-256", "流复制", "覆盖", "MP4", "校验", "批准"],
    sections: [
      {
        heading: "三项门禁",
        steps: [
          "渲染已完成：只有已完成渲染的成片才出现在候选列表。",
          "QA 非失败：QA 失败的成片不能导出。",
          "人工批准已通过：批准动作在任务中心完成。",
        ],
        notes: [
          "导出页的「导出门禁」面板会逐项显示状态；未满足项旁边就是前往任务中心的入口。即使界面状态过期，导出处理仍会再次校验，不会绕过门禁。",
        ],
      },
      {
        heading: "导出行为",
        paragraphs: [
          "导出把已批准成片按你选择的目录和文件名复制到目标位置（MP4 流复制，不转码，画质与渲染结果一致），随后校验目标文件可解码并计算 SHA-256。同名文件默认拒绝覆盖，勾选「允许覆盖同名文件」后才会替换。",
          "导出完成后会显示目标路径、文件大小和校验结果；「导出历史」保留每次记录，可从历史直接打开文件位置。",
        ],
      },
    ],
    relatedArticleIds: ["render-qa-approval"],
    relatedRoutes: [{ label: "打开导出成片", path: "/project/:projectId/export" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "workflow-first-run",
    title: "从零到第一次成片：完整演练",
    summary: "按九个真实阶段走一遍完整制作；每一步都有明确的完成标志和建议入口。",
    categoryId: "getting-started",
    keywords: ["完整演练", "第一次成片", "新手", "演练", "九个阶段", "完成标志", "从零开始"],
    sections: [
      {
        heading: "演练路线（每步的完成标志都是真实数据）",
        steps: [
          "创建项目（完成标志：项目出现在项目总览）——建议先用样例项目练手。",
          "扫描素材（完成标志：素材管理显示「扫描完成」，素材带缩略图）。",
          "本地场景切分（完成标志：AI 识别页提示场景与关键帧数量）。",
          "本地对白转写（完成标志：「本地对白」面板出现带时间码的文本；未装 ASR 会跳过）。",
          "云端分析（可选；完成标志：提示生成候选数量与证据统计）。",
          "审核候选（完成标志：至少一条候选标记为「已保留」）。",
          "组合编排（完成标志：方案保存并通过校验）。",
          "渲染与 QA（完成标志：任务中心任务「已完成」且 QA 通过或仅警告）。",
          "人工批准 + 导出（完成标志：导出页提示导出完成与 SHA-256 记录）。",
        ],
        notes: [
          "没有配置 Provider 时，跳过第 5 步直接用手工片段（剪辑片段页）也能完成第 6 步之后的全部流程。",
          "任何一步失败：错误提示会给出真实原因，本帮助的「设置与故障排查」分类有对应处理文章。",
        ],
      },
      {
        heading: "进度在哪里看",
        paragraphs: [
          "项目总览的项目卡片上有生产阶段条（素材→识别→审核→渲染→导出），「建议下一步」行动卡会根据真实项目数据告诉你当前最优先的动作和入口。",
        ],
      },
    ],
    relatedArticleIds: ["first-project", "muxi-overview", "export-delivery"],
    relatedRoutes: [{ label: "前往项目总览", path: "/projects" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "projects-manage",
    title: "管理已有项目",
    summary: "重命名项目、删除项目、重新选择工作目录、重新扫描和授权记录的处理方式。",
    categoryId: "projects-assets",
    keywords: ["删除项目", "重新选择目录", "重扫描", "授权", "目录失效", "管理", "项目卡", "重命名", "改名", "确认", "不可撤销"],
    sections: [
      {
        heading: "重命名项目：只改名称，不动目录",
        paragraphs: [
          "项目卡右上角的铅笔按钮可以重命名项目。重命名只修改本机工程记录里的显示名称，不会重命名磁盘上的工作目录，素材和片段记录都保持不变。",
          "在弹窗中直接输入新名称，Enter 或「保存」提交，ESC 或「取消」放弃且不产生任何变化。若重命名失败（例如本机数据被占用），弹窗会显示真实错误并保留你已输入的名称。",
        ],
        notes: [
          "项目名称是给你自己看的标签；文件管理器里看到的文件夹名永远不变。想让目录名跟随项目名，需要在文件管理器手动重命名目录，再回到项目总览「重新选择目录」。",
        ],
      },
      {
        heading: "删除项目",
        paragraphs: [
          "项目卡右上角的删除按钮会弹出确认：删除会移除项目下的素材引用、片段等记录（源视频文件不会被删除）。删除前请确认不再需要该工程的任何记录。",
        ],
      },
      {
        heading: "危险操作确认",
        paragraphs: [
          "删除项目、移除素材引用、批量移除等不可逆操作都会弹出统一的确认对话框，明确写出影响对象、数量和是否可恢复；确认按钮使用具体动词（如「删除项目」），不会出现模糊的「确定」。",
          "对话框默认焦点在「取消」，按 ESC 等同于取消；取消不会产生任何副作用。批量操作会显示真实选中数量，操作只作用于当前选中的对象。",
        ],
        notes: [
          "原生输入框弹出的旧式确认（如备份恢复、安装更新）仍保留原行为，语义为提醒而非危险操作确认。",
        ],
      },
      {
        heading: "工作目录失效了怎么办",
        paragraphs: [
          "项目目录被移动、重命名或磁盘不可用时，项目卡会显示目录状态提示，并提供「重新选择目录」按钮：选择新的位置后，原有素材记录会保留，可以重新扫描核对文件。",
          "目录为空（还没放入视频）时也会提示：把视频放入目录后点「重新扫描」即可。",
        ],
      },
      {
        heading: "授权记录",
        paragraphs: [
          "创建项目时的授权声明会记录确认时间；未记录授权的历史项目在顶部会显示警示条。删除项目等操作前请自行确认素材权利。",
        ],
      },
    ],
    relatedArticleIds: ["first-project", "assets-missing-repair"],
    relatedRoutes: [{ label: "前往项目总览", path: "/projects" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "assets-media-info",
    title: "查看素材媒体信息与预览",
    summary: "网格/列表两种浏览方式；右侧详情面板展示真实探测参数，双击或按钮可弹出大屏预览。",
    categoryId: "projects-assets",
    keywords: ["媒体信息", "分辨率", "帧率", "编码", "预览", "网格", "列表", "时长", "音轨"],
    sections: [
      {
        heading: "两种浏览方式",
        paragraphs: [
          "网格视图以缩略图卡片为主，适合快速浏览；列表视图以表格展示文件名、时长、分辨率、帧率、编码、大小、识别状态等完整参数。右上角按钮切换。",
        ],
      },
      {
        heading: "详情面板",
        paragraphs: [
          "点击任一素材，右侧「预览与文件信息」面板显示：内嵌视频播放器、分辨率/帧率/大小、时长、视频编码、音频编码或无音轨、识别状态、待审与已批准候选数量，以及源文件所在目录。",
        ],
        notes: [
          "预览基于真实源文件；文件缺失时面板会显示「文件当前不可预览」。",
        ],
      },
      {
        heading: "大屏预览",
        paragraphs: [
          "网格卡片双击或悬停播放按钮、列表中的预览按钮、详情面板的「预览」按钮，都会打开全屏预览弹窗，并显示真实时长。",
        ],
      },
    ],
    relatedArticleIds: ["assets-scan", "assets-missing-repair"],
    relatedRoutes: [{ label: "打开素材管理", path: "/project/:projectId/assets" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "assets-missing-repair",
    title: "修复缺失与探测失败的素材",
    summary: "文件缺失用重检或重新选择目录恢复；探测失败查看真实错误信息，不支持格式的文件无法入库。",
    categoryId: "projects-assets",
    keywords: ["缺失", "重检", "探测失败", "权限", "格式", "修复", "恢复", "读取失败"],
    sections: [
      {
        heading: "文件缺失（missing）",
        paragraphs: [
          "源文件被移动、重命名或删除后素材会标记为「文件缺失」。恢复方式按顺序尝试：把文件放回原路径后点「重检」按钮；如果整个目录被移动，回到项目总览「重新选择目录」再重新扫描；确认不再需要时用「移除引用」清理（源文件不受影响）。",
        ],
      },
      {
        heading: "探测失败（probe_failed）",
        paragraphs: [
          "FFprobe 无法读取的文件（损坏、加密或格式不支持）会标记为「探测失败」，列表会显示真实错误信息前 80 字符。这类素材无法预览、识别或渲染；确认文件本身有问题后移除引用即可。",
        ],
        notes: [
          "存在缺失或探测失败素材时，工具栏会出现「查看问题素材（N）」快捷筛选，一键过滤出全部问题素材。",
        ],
      },
      {
        heading: "权限与读取失败",
        paragraphs: [
          "文件在移动硬盘或网络位置时，断开连接也会表现为缺失。重新接好后「重检」即可恢复；批量选择后可逐个重检。",
        ],
      },
    ],
    relatedArticleIds: ["assets-scan", "projects-manage"],
    relatedRoutes: [{ label: "打开素材管理", path: "/project/:projectId/assets" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "provider-models-detail",
    title: "获取模型、测试连接与推理",
    summary: "模型列表获取失败可手动输入模型 ID；连接测试与真实推理测试是两件事，测试历史保留最近记录。",
    categoryId: "ai-provider",
    keywords: ["获取模型", "模型列表", "手动添加", "测试连接", "测试模型", "推理", "JSON", "测试历史", "角色分配"],
    sections: [
      {
        heading: "获取模型列表",
        paragraphs: [
          "「获取模型」调用 Provider 的 /models 接口。部分兼容服务不支持该接口——此时会明确提示「不支持 /models，请手动输入模型 ID」，在手动输入框填写模型 ID 后点「添加」即可入库。",
        ],
      },
      {
        heading: "测试连接 vs 测试模型",
        paragraphs: [
          "「测试连接」验证服务可达性，优先探测模型列表接口，失败时回退探测聊天接口，并显示延迟和 HTTP 状态。",
          "「测试模型」会用你选定的模型执行一次真实推理，返回内容、Token 用量和耗时；勾选 JSON 结构化输出测试可验证模型是否支持 JSON 模式（不支持时会明确报错，不会伪装成功）。",
        ],
      },
      {
        heading: "测试历史",
        paragraphs: [
          "Provider 卡片展开后的「测试历史」保留最近 5 条真实记录（最近 20 条存储）：连接/推理类型、结果、延迟、HTTP 状态和错误摘要。",
        ],
      },
      {
        heading: "模型角色分配",
        paragraphs: [
          "MUXI 按「角色」绑定模型：剧情分析（生成高光候选）、方案规划、质量复核。每个角色独立绑定 Provider 与模型，绑定前建议先用「测试模型」做真实推理验证。未配置剧情分析角色时，AI 识别页的云端分析不可启用。",
          "当前版本中只有「剧情分析」角色接入真实生产调用链；「方案规划」与「质量复核」为预留角色，设置页可以绑定和保存，但现有生产流程不会按这两个角色调用模型。",
        ],
      },
    ],
    relatedArticleIds: ["provider-setup", "analysis-review"],
    relatedRoutes: [{ label: "打开设置", path: "/settings" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "review-evidence-detail",
    title: "证据类型、风险与人工核实详解",
    summary: "候选证据有六种来源标签；模型推断不等于事实证据；人工核实是记录动作，不改变底层证据。",
    categoryId: "review-composition",
    keywords: ["证据", "场景证据", "对白证据", "模型推断", "人工核实", "风险", "保留", "驳回", "稍后", "详情"],
    sections: [
      {
        heading: "六种证据标签",
        paragraphs: [
          "场景证据（候选落在真实镜头边界内）、对白证据（有转写文本支持）、视觉证据、模型推断（缺自动证据，待核实）、手工创建（无自动证据）、人工已核实。标签完全来自数据库真实来源，不推断。",
          "「视觉证据」是兼容字段：当前版本没有接入 OCR 或视觉理解生产链路，正常使用中不会出现该标签；界面上的证据都来自镜头切分、转写、云端剧情分析或人工核实。",
        ],
      },
      {
        heading: "审核动作与流转",
        paragraphs: [
          "每条候选可标记为保留（可进入组合）、驳回、稍后。列表支持按状态筛选和批量操作；单条审核在详情底部，切换候选不会误提交。",
          "推荐理由是模型生成的文字，界面明确标注「非客观证据」；风险提示（如对白音量偏低）单独列出。",
        ],
      },
      {
        heading: "人工核实",
        paragraphs: [
          "对缺少自动证据的候选，可点「人工核实」并记录确认说明；确认后候选状态变为人工已核实，但仍需手动「保留」才能进入组合编排。底层证据不会被篡改。",
        ],
      },
      {
        heading: "键盘快捷键与适用范围",
        paragraphs: [
          "高光审核页内可用键盘快速浏览：← / → 切换上一条 / 下一条候选（只在当前筛选结果内移动，到首尾自动停住不越界）；Space 播放 / 暂停当前预览。",
          "适用范围：在输入框、文本框、下拉框或播放器内操作时快捷键不生效，不会干扰打字；焦点在按钮上时 Space 仍按原生方式激活该按钮，不会误触审核；有弹窗打开时快捷键整体停用。",
        ],
        notes: [
          "刻意不提供「快捷键审核通过 / 驳回」：审核是高风险动作，必须显式点击确认，避免键盘浏览时误提交。",
        ],
      },
    ],
    relatedArticleIds: ["analysis-review", "composition"],
    relatedRoutes: [{ label: "打开高光审核", path: "/project/:projectId/candidates" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "composition-validation",
    title: "方案校验与版本管理详解",
    summary: "校验检查片段数量、时长范围与证据状态；未保存修改会阻断渲染；版本恢复会生成新记录。",
    categoryId: "review-composition",
    keywords: ["校验", "错误", "警告", "时长", "片段数量", "未保存", "版本", "恢复", "渲染门禁"],
    sections: [
      {
        heading: "校验检查什么",
        paragraphs: [
          "方案分段数量上限 8 段；总时长需要落在批次的时长目标区间内（错误）；候选必须已审核保留且证据达标。校验结果分为阻断错误（红）、警告（琥珀）与通过（绿），每条都带真实原因。",
        ],
      },
      {
        heading: "未保存修改",
        paragraphs: [
          "入出点、角色或顺序变化后会出现「有未保存修改」标记；渲染按钮在校验通过且无未保存修改时才可用。保存会生成新版本并自动重新校验。",
        ],
      },
      {
        heading: "版本管理",
        paragraphs: [
          "版本列表显示版本号、标签和时间；「恢复」会生成一条新版本记录（不覆盖历史），恢复前需要确认——当前未保存的修改会丢失。",
        ],
      },
    ],
    relatedArticleIds: ["composition", "render-qa-approval"],
    relatedRoutes: [{ label: "打开组合编排", path: "/project/:projectId/composition" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "qa-checks-detail",
    title: "QA 检查项与失败处理",
    summary: "QA 报告逐项给出观测值、预期范围与建议动作；QA 未通过会阻断批准，重试渲染是标准恢复路径。",
    categoryId: "render-qa-export",
    keywords: ["QA", "检查项", "黑帧", "静音", "时长", "音轨", "解码", "建议动作", "重试", "未通过"],
    sections: [
      {
        heading: "QA 报告结构",
        paragraphs: [
          "每个检查项包含：检查 ID、类别、严重度、观测值、预期范围、说明和建议动作。整体状态为通过 / 警告 / 未通过。所有观测值来自对真实渲染输出的检测。",
        ],
      },
      {
        heading: "QA 未通过怎么办",
        paragraphs: [
          "QA 存在阻断项时任务不能批准交付（界面明确说明）。标准恢复路径：阅读检查项的建议动作 → 修正片段内容或方案 → 在任务中心「重试」渲染 → 重新检查。QA 有警告时可以人工批准，但必须填写接受理由。",
        ],
      },
      {
        heading: "渲染失败与取消",
        paragraphs: [
          "渲染失败显示真实错误信息与错误码；取消的任务可重试；暂停任务可继续。失败重试不会重复输出已完成部分（从断点恢复的场景依实现而定，任务事件日志会记录真实执行过程）。",
        ],
      },
    ],
    relatedArticleIds: ["render-qa-approval", "composition-validation"],
    relatedRoutes: [{ label: "打开任务中心", path: "/project/:projectId/tasks" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "export-history-overwrite",
    title: "导出记录、覆盖规则与文件位置",
    summary: "同名文件默认拒绝覆盖；导出历史保留路径、大小、格式与状态，可直接打开文件位置。",
    categoryId: "render-qa-export",
    keywords: ["导出记录", "覆盖", "同名", "文件位置", "历史", "失败", "目录", "文件名"],
    sections: [
      {
        heading: "覆盖规则",
        paragraphs: [
          "目标目录已存在同名文件时，导出默认拒绝并报错；勾选「允许覆盖同名文件」后才会替换。文件名支持自定义，非法字符会被替换为下划线。",
        ],
      },
      {
        heading: "导出失败排查",
        paragraphs: [
          "导出失败的常见原因：目标目录无写入权限、目录不存在、磁盘空间不足。错误信息会显示真实原因；修正后重新导出即可。导出在处理中会显示进度状态。",
        ],
      },
      {
        heading: "导出历史",
        paragraphs: [
          "「导出历史」表格保留每次记录：文件名、目标路径、大小、格式、状态（已导出/失败）与时间；失败的记录会保留错误信息。已导出的记录行有「打开所在位置」按钮，直接在资源管理器中定位文件。",
        ],
      },
    ],
    relatedArticleIds: ["export-delivery", "qa-checks-detail"],
    relatedRoutes: [{ label: "打开导出成片", path: "/project/:projectId/export" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "batches-overview",
    title: "批量生产：批次、方案与预算",
    summary: "批次定义生产目标（数量/时长/平台/预算）；方案由候选自动生成；预算口径是项目累计 AI 成本；质量门槛决定批次能否自称可渲染。",
    categoryId: "review-composition",
    keywords: ["批量", "批次", "方案", "预算", "产能估算", "目标数量", "平台", "画幅", "差异化", "质量门槛", "相似度", "悬念结尾"],
    sections: [
      {
        heading: "批次与方案",
        paragraphs: [
          "批次是一组生产目标：目标数量、时长范围、目标平台、画幅与可选 API 预算。点击「生成方案」后，系统基于该项目已审核保留且证据达标的候选自动生成多条差异化方案（按相似度去重，跳过的会说明数量）。",
          "目标数量不是承诺：先点「估算产能」查看基于可用候选与时长目标的估算区间——估算不是保证。",
        ],
      },
      {
        heading: "质量门槛",
        paragraphs: [
          "批次上的「质量门槛」（low / medium / high）不是装饰配置：策划时会按它判定一次，达标才把批次标为可渲染。判定用三个可核对数字——开场片段是否有可追溯证据（三档都要求 100%）、结尾是否落在悬念剧情线上（medium 30%、high 70%）、同批方案的平均相似度（low 0.9 / medium 0.7 / high 0.5）。",
          "门槛没过不会删掉已生成的方案：方案保留给人看，批次状态改为「质量未达标」并写明是哪一项不达标、下一步该补什么。项目还没有已确认的悬念剧情线时，「结尾留悬念」这一项会标为未评估而不是判红——否则会出现怎么重新策划都修不掉的失败。",
          "批次卡片上的质量卡片用「现在的数据」重算，同时保留「策划当时」的结论；素材或剧情线变动后两者若不一致，界面会明确说明是哪一次变了。",
        ],
      },
      {
        heading: "预算口径",
        paragraphs: [
          "API 预算按项目累计 AI 分析成本核对（不是本批次单独消耗）；金额未知（未设置单价）时不会显示为「预算通过」，超预算时渲染按钮会被业务规则阻断并说明原因。",
        ],
      },
      {
        heading: "渲染方案",
        paragraphs: [
          "方案列表中「渲染」按钮只在方案校验通过且预算允许时可用；渲染任务进入任务中心，进度与 QA 在任务中心查看。",
        ],
      },
    ],
    relatedArticleIds: ["composition-validation", "qa-checks-detail"],
    relatedRoutes: [{ label: "打开批量生产", path: "/project/:projectId/batches" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "batch-reports",
    title: "批次报告：漏斗与口径",
    summary: "从目标到批准的本地漏斗；每个数字来自真实记录，口径标注在页面底部。",
    categoryId: "render-qa-export",
    keywords: ["批次报告", "漏斗", "转化率", "口径", "成本", "失败", "统计", "报告"],
    sections: [
      {
        heading: "漏斗怎么读",
        paragraphs: [
          "漏斗八步：目标条数 → 已通过候选 → 有证据候选 → 生成方案 → 校验通过方案 → 渲染完成 → QA 通过 → 人工批准。每步显示数量与相对上一步的转化率（分母为 0 时不显示百分比）。",
        ],
      },
      {
        heading: "口径说明",
        paragraphs: [
          "漏斗为该批次全量累计统计；「目标条数」来自批次设置；平均渲染耗时按已完成的渲染任务平均；API 成本是项目累计口径（非单批次），未设置单价时不显示金额。",
          "「策略对比」表展示不同策略下方案、校验通过、渲染与批准的对比；「失败与阻断」聚合失败任务的真实错误码。",
        ],
      },
    ],
    relatedArticleIds: ["qa-checks-detail", "batches-overview"],
    relatedRoutes: [{ label: "打开批次报告", path: "/project/:projectId/reports" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "troubleshooting-scan-failed",
    title: "故障排查：扫描失败与中断恢复",
    summary: "扫描中断不会丢已入库素材；重新扫描即可继续，增量扫描会跳过已登记文件。",
    categoryId: "settings-troubleshooting",
    keywords: ["扫描失败", "中断", "恢复", "重新扫描", "增量", "全量", "失败项", "取消扫描"],
    sections: [
      {
        heading: "扫描为什么显示失败",
        paragraphs: [
          "扫描进行中关闭或重启应用会把该轮扫描标记为失败——这是真实状态记录，不是错误恢复失败。已发现并入库的素材完好保留。",
        ],
      },
      {
        heading: "恢复步骤",
        steps: [
          "回到素材管理，扫描面板会显示失败状态与「重试扫描」按钮。",
          "点击重新扫描（默认增量）：已入库文件会被跳过，只处理新增或变化的部分。",
          "怀疑文件被改动时可用「全量重扫」重新核对全部文件。",
        ],
        notes: [
          "扫描面板实时显示已发现/新增/更新/跳过/失败计数和当前处理文件；失败项会汇总在计数中，可配合「查看问题素材」筛选处理。",
        ],
      },
    ],
    relatedArticleIds: ["assets-scan", "assets-missing-repair"],
    relatedRoutes: [{ label: "打开素材管理", path: "/project/:projectId/assets" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "troubleshooting-render-failed",
    title: "故障排查：渲染失败与恢复",
    summary: "渲染失败保留真实错误码与消息；取消会清理临时文件；重试是标准恢复路径。",
    categoryId: "settings-troubleshooting",
    keywords: ["渲染失败", "错误码", "取消", "临时文件", "重试", "恢复", "断点", "暂停"],
    sections: [
      {
        heading: "渲染失败时看什么",
        paragraphs: [
          "任务卡片和任务详情都会显示真实错误消息与错误码。常见原因：源素材缺失或不可读、输出位置无权限或磁盘不足、FFmpeg 参数异常。先按错误信息处理源头，再重试。",
        ],
      },
      {
        heading: "取消与暂停",
        paragraphs: [
          "取消渲染会停止任务并清理已生成的临时文件（取消前有确认提示）。暂停后可以继续；已暂停任务也可以直接取消。",
        ],
      },
      {
        heading: "恢复步骤",
        steps: [
          "在任务中心或渲染任务页找到失败任务，确认错误信息指出的原因已修复。",
          "点击「重试」——任务重新排队执行。",
          "渲染完成后关注 QA 结果：QA 未通过时按 QA 建议动作处理后再重试。",
        ],
        notes: [
          "任务的完整事件日志（每次状态变化与消息）保留在任务详情中，可用于定位问题。",
        ],
      },
    ],
    relatedArticleIds: ["qa-checks-detail", "render-qa-approval"],
    relatedRoutes: [
      { label: "打开任务中心", path: "/project/:projectId/tasks" },
      { label: "打开渲染任务", path: "/project/:projectId/renders" },
    ],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "troubleshooting-provider-connection",
    title: "故障排查：Provider 连接与请求失败",
    summary: "连接测试给出延迟与 HTTP 状态；请求失败的真实错误在识别日志中；常见原因可自查。",
    categoryId: "settings-troubleshooting",
    keywords: ["连接失败", "HTTP", "鉴权", "余额", "Base URL", "超时", "错误摘要", "识别日志", "失败原因"],
    sections: [
      {
        heading: "连接失败常见原因",
        steps: [
          "Base URL 错误：确认是 OpenAI 兼容接口的根地址（通常以 /v1 结尾）。",
          "API Key 失效或无权限：服务端返回 401/403，需要更换 Key。",
          "账户余额或配额不足：服务端返回 402/429。",
          "网络不可达或超时：确认本机网络与防火墙。",
        ],
        notes: [
          "「测试连接」会显示模式（模型列表/聊天接口）、延迟毫秒数和 HTTP 状态；「测试历史」保留最近记录用于对比。",
        ],
      },
      {
        heading: "云端分析失败时看哪里",
        paragraphs: [
          "AI 识别页的「处理日志」会记录每次分析的真实结果：生成的候选数、拒绝数、Token 用量、估算成本与失败原因（errorSummary）。失败不影响已完成的本地阶段，修正 Provider 后可重新分析。",
        ],
      },
    ],
    relatedArticleIds: ["provider-models-detail", "provider-setup"],
    relatedRoutes: [{ label: "打开设置", path: "/settings" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "troubleshooting-asr",
    title: "故障排查：本地 ASR（whisper.cpp）",
    summary: "未安装 ASR 只影响对白转写；一键脚本安装后重启即可恢复，识别页会显示真实状态。",
    categoryId: "settings-troubleshooting",
    keywords: ["ASR", "whisper", "转写", "安装", "setup:whisper", "跳过", "语音"],
    sections: [
      {
        heading: "未安装时的行为",
        paragraphs: [
          "AI 识别页顶部会显示「本地 ASR 不可用」警告；批量识别时转写阶段被跳过并记录在日志中（不是伪装成功）。场景切分和手工剪辑完全不受影响。",
        ],
      },
      {
        heading: "安装步骤",
        steps: [
          "在项目根目录运行 npm run setup:whisper（下载 whisper.cpp 可执行文件与基础模型到 resources/whisper/）。",
          "完全重启 MUXI。",
          "AI 识别页顶部徽标应显示「本地 ASR 就绪」，并显示模型名。",
        ],
        notes: [
          "ASR 状态在设置页的系统诊断中也会显示真实可用性。",
        ],
      },
    ],
    relatedArticleIds: ["analysis-review", "troubleshooting-ffmpeg"],
    relatedRoutes: [{ label: "打开 AI 识别", path: "/project/:projectId/analysis" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "settings-guide",
    title: "设置页指南：系统、AI 与数据",
    summary: "设置页三个标签的职责：系统与存储、AI 模型接入、备份与诊断。",
    categoryId: "settings-troubleshooting",
    keywords: ["设置", "系统", "备份", "恢复", "诊断", "数据库路径", "媒体工具", "更新", "隐私", "自动调度", "工作流"],
    sections: [
      {
        heading: "系统与存储",
        paragraphs: [
          "应用更新（开发模式下不连接更新源）、数据库路径、媒体工具实际路径（FFmpeg/FFprobe）与隐私说明。媒体工具可通过环境变量 MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 指定。",
        ],
      },
      {
        heading: "AI 模型接入",
        paragraphs: [
          "Provider 管理、模型发现与连接/推理测试、三个模型角色绑定。配置流程见「配置 AI Provider（可选）」帮助文章；API Key 只存系统加密存储。",
        ],
      },
      {
        heading: "备份与诊断",
        paragraphs: [
          "项目备份包含数据库记录、审核与任务历史（可选打包原始素材）；恢复会创建新项目、不覆盖现有工程。诊断包导出日志与真实环境信息（不含 API Key 明文）。",
        ],
      },
      {
        heading: "自动调度（默认关闭）",
        paragraphs: [
          "「自动调度」决定是否按间隔自动推进未结束的工作流。默认关闭：关闭时重启后工作流停在上次阶段，需要到工作流页手动点「继续调度」。开启后每轮有工作流数与阶段数上限；高风险阶段仍会停下等待你批准；出现失败阶段会立即停止该工作流并冷却，不会自动重试。它没有新建工作流的能力，只推进已经存在且停在可继续状态的工作流。",
        ],
      },
    ],
    relatedArticleIds: ["provider-setup", "troubleshooting-ffmpeg", "cross-machine-migration"],
    relatedRoutes: [{ label: "打开设置", path: "/settings" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "cross-machine-migration",
    title: "换机与迁移：路径、环境与验收边界",
    summary: "把项目搬到另一台电脑要做的三件事，以及哪些结论现在还没有真机证据。",
    categoryId: "settings-troubleshooting",
    keywords: ["换机", "迁移", "跨机器", "路径", "工作目录", "备份", "恢复", "验收", "NOT RUN", "素材缺失"],
    sections: [
      {
        heading: "迁移前：目标机器需要具备什么",
        steps: [
          "确认目标机器已安装 FFmpeg 与 FFprobe，且命令在 PATH 中；没有媒体工具时项目总览会把创建项目按钮禁用。",
          "本地 ASR（whisper.cpp）是可选能力：未安装只影响对白转写，不影响场景切分、手工剪辑和渲染。",
          "确认目标机器上的剪映版本：11.x 的加密草稿不能原地修改，交付仍走「导出 + 剪映草稿」流程，不要假设可以覆盖已有草稿。",
        ],
      },
      {
        heading: "迁移：先备份，再改工作目录",
        steps: [
          "原机器：设置 → 数据 → 项目备份，导出备份（可勾选打包原始素材）。",
          "新机器：设置 → 数据 → 从备份恢复。恢复会创建新项目，不会覆盖已有工程。",
          "如果只是把素材目录搬到别的盘：项目总览 → 更新工作目录，选择新的根目录。",
          "MUXI 会先做只读预览，列出能按相对路径映射过去的素材数量；你确认「确认迁移素材路径」之后才会改写数据库。",
          "不在新根目录内的绝对路径素材不会被改写（保持可追溯）；新目录里找不到的文件会被标记为「缺失」，不会假装存在。",
        ],
        notes: [
          "迁移执行前会重新计算一次计划摘要；如果项目根目录或素材清单在你预览之后发生变化，迁移会拒绝执行，要求重新预览。",
        ],
      },
      {
        heading: "换机后仍需人工过一遍的项",
        steps: [
          "项目总览确认每个项目的根目录状态为可用、素材缺失数为 0。",
          "扫描一次（增量即可），确认扫描器能在新机器上读到素材。",
          "策划一个批次并真正渲染一条成片，导出到本地磁盘——只有这一步跑通才算「换机可用」。",
          "打开剪映确认草稿能正常载入，镜头顺序与片尾都在预期位置。",
        ],
      },
      {
        heading: "诚实边界",
        paragraphs: [
          "本仓库当前没有另一台电脑的实测记录：跨机器结论一律按 NOT RUN 记录，本机 e2e 通过不等于换机可用。",
          "换机验收的判定标准是「目标机器上完整跑通建项目 → 扫描 → 策划 → 渲染 → 导出」；任何一步未跑，就不应把状态写成 PASS。",
        ],
      },
    ],
    relatedArticleIds: ["settings-guide", "troubleshooting-ffmpeg"],
    relatedRoutes: [{ label: "打开项目总览", path: "/projects" }],
    verifiedAgainstVersion: VERIFIED,
  },
  {
    id: "troubleshooting-ffmpeg",
    title: "故障排查：FFmpeg / FFprobe 未检测到",
    summary: "MUXI 通过系统 PATH 或环境变量查找媒体工具；未检测到时无法创建项目、扫描或渲染。",
    categoryId: "settings-troubleshooting",
    keywords: ["FFmpeg", "FFprobe", "环境变量", "PATH", "检测", "故障", "媒体工具", "未找到"],
    sections: [
      {
        heading: "现象",
        paragraphs: [
          "项目总览的首次启动面板或向导显示 FFmpeg / FFprobe「未找到」；创建项目按钮不可用；扫描或渲染报媒体工具相关错误。",
        ],
      },
      {
        heading: "处理步骤",
        steps: [
          "确认 FFmpeg（含 ffprobe）已安装，且 ffmpeg / ffprobe 命令在系统 PATH 中可直接运行。",
          "如果安装在非标准位置，设置环境变量 MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 指向可执行文件，然后完全重启 MUXI。",
          "回到项目总览点击「重新检测」，或在设置 → 系统与存储查看媒体工具的实际路径。",
        ],
        notes: [
          "本地 ASR（whisper.cpp）是可选能力：未安装只影响对白转写，场景切分、手工剪辑和渲染不受影响。",
        ],
      },
    ],
    relatedArticleIds: ["first-project", "provider-setup"],
    relatedRoutes: [{ label: "打开设置", path: "/settings" }],
    verifiedAgainstVersion: VERIFIED,
  },
];

// 帮助文章允许引用的真实路由白名单。单测会校验每条 relatedRoutes 都在此清单内，
// 防止帮助内容指向不存在的页面（E2E 审计同样按真实路由检查）。
export const knownHelpRoutes: ReadonlySet<string> = new Set([
  "/projects",
  "/settings",
  "/project/:projectId/assets",
  "/project/:projectId/analysis",
  "/project/:projectId/candidates",
  "/project/:projectId/composition",
  "/project/:projectId/batches",
  "/project/:projectId/tasks",
  "/project/:projectId/reports",
  "/project/:projectId/clips",
  "/project/:projectId/renders",
  "/project/:projectId/export",
]);

// A-08：业务页面 → 上下文帮助文章映射（PageHeader helpArticleId 使用）。
// 每个页面只有一篇主文章；文章内容与页面实际功能经代码核对。
export const pageHelpMap: Record<string, string> = {
  projects: "muxi-overview",
  assets: "assets-scan",
  analysis: "analysis-review",
  candidates: "review-evidence-detail",
  composition: "composition-validation",
  batches: "batches-overview",
  tasks: "render-qa-approval",
  reports: "batch-reports",
  clips: "composition",
  renders: "render-qa-approval",
  export: "export-delivery",
  settings: "settings-guide",
};
