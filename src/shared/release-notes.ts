export type ReleaseTier = "major" | "minor" | "patch";

export interface ReleaseNoteSection {
  heading: string;
  items: string[];
}

export interface ReleaseNoteEntry {
  version: string;
  date: string;
  title: string;
  tier: ReleaseTier;
  summary: string;
  sections: ReleaseNoteSection[];
}

/**
 * MUXI 短剧快剪官方版本更新历史（大版本详尽分模块记录，常规版本聚焦核心亮点）。
 */
export const MUXI_RELEASE_HISTORY: readonly ReleaseNoteEntry[] = [
  {
    version: "2.0.0",
    date: "2026-12-24",
    title: "MCN 商业旗舰大版本 · 爆款封面压字 · 可视波形精修 · 投流数据飞轮 · 3 秒悬念配音 & 剪映字幕轨",
    tier: "major",
    summary:
      "从单机剪辑工具全面跃迁至 MCN 商业旗舰工作台：一步到位交付爆款海报压字封面、4 套投流花字预设与实时叠字预览、剪映可编辑台词字幕轨、0.02s 级真实 PCM 音频波形精修条、抖音/快手/千川 CSV 投流复盘数据飞轮，以及零 Key 离线 3 秒悬念解说配音前贴。",
    sections: [
      {
        heading: "爆款视觉包装与剪映工程再进化（阶段二）",
        items: [
          "爆款封面自动压字生成器：出口 3 运营套件内置 4 套高点击短剧海报模板（爆款黄黑大字 / 高能红白警报 / 电影金字质感 / 纯净原帧），一键自动叠加顶部剧名角标、底部暗角与双行大字标题。",
          "前 3 秒钩子花字 4 套预设 + 封面实时叠字预览：支持黄黑爆款、红白警报、新闻白底、电影金字一键切换，MP4 渲染、Step 2 卡片缩略图预览与剪映 HookTitleTrack 三端同步。",
          "剪映可编辑台词字幕轨（SubtitleTrack）：短剧与混剪 Step 3 新增一键开关，将双轨识别台词按精确微秒时间码写入剪映独立可编辑文字轨，进剪映可直接改字改花字。",
        ],
      },
      {
        heading: "MCN 商业数据飞轮与高阶精修工作台（阶段三）",
        items: [
          "切点可视化音频波形精修条（WaveformTrimBar）：短剧与混剪 Step 2 均支持按需解码 ±4s 真实 PCM 波形（绿色静音谷底 vs 蓝紫人声峰），鼠标拖拽或 ±0.02s 微调按钮精准落刀。",
          "爆款钩子基因库 & 投流复盘数据飞轮：设置页新增「投流数据飞轮」面板，一键导入抖音/快手/千川 CSV/TSV 投流报表并自动关联本地会话钩子台词，提炼高 3 秒留存基因与避坑样本自动注入 AI 导演 Prompt（未导入时零额外 Token）。",
          "零 Key 离线 3 秒悬念配音前贴：针对无台词高潮片段，调用 Windows 原生语音引擎 + FFmpeg 广播级人声母带链一键生成悬念解说前贴；MP4 渲染自动压低原片人声并兼容 BGM 闪避，剪映同步生成独立可编辑 VoiceoverTrack。",
        ],
      },
      {
        heading: "全链路 Bug 排查与工程加固",
        items: [
          "修复混剪手动切换前贴/正片源时未自动复算跨源响度拉齐的问题，切换深度去重模式时完整保留花字预设。",
          "重构混剪 FFmpeg 音频总线（支持原声 + 过渡音效 + 3 秒配音闪避 + 情绪 BGM 闪避四轨无冲突混音）。",
          "修复短剧切点微调/波形精修后锁定状态丢失的问题，并进一步加固残缺 JSON 自愈器对尾部半截小数/布尔值的容错。",
        ],
      },
    ],
  },
  {
    version: "1.3.0",
    date: "2026-12-24",
    title: "AI 抗思考截断自愈 · 真二刷防撞库 · 单卡锁定局部重排 · 精简剪映时间线 & 系统代理穿透",
    tier: "major",
    summary:
      "聚焦实战稳定性与矩阵二刷产能的深度升级版本：彻底解决思考模型截断降级、打通跨批次防撞库闭环、支持 Step 2 锁住满意条目只重排其余条目、精简剪映多时间线标签名，并打通 Windows 系统代理穿透与更新包 SHA-256 校验。",
    sections: [
      {
        heading: "AI 网关抗截断自愈 & 剪映时间线减负",
        items: [
          "AI 网关自动识别思考模型占满上限（finish_reason=length）与长 JSON 半截断：自动翻倍 maxTokens（最高 16384）重试，并内置残缺 JSON 结构化自愈器，大幅提升第三方中转站满血 AI 导演一次通过率。",
          "剪映多时间线标签名去除冗长标题，改为紧凑 `01_2m23s` 格式，一屏直接排开全部 15 条时间线，剪辑切换更顺手。",
        ],
      },
      {
        heading: "真·二刷防撞库闭环 & Step 2 单卡锁定局部重排",
        items: [
          "短剧与混剪求解器全面读取 published_fingerprints 历史已发指纹，同剧二刷/三刷自动避让已发开头钩子与悬念结尾，并提供 Step 2 一键清空重置指纹入口。",
          "短剧与混剪 Step 2 卡片新增「锁定」开关：锁住已挑好的满意条目后点击「仅重排未锁定」，只重算其余条目且确保与已锁条目零撞头撞尾、原样保留缩略图与精修参数。",
        ],
      },
      {
        heading: "跨源音画精修、系统代理穿透与更新安全",
        items: [
          "混剪新增跨源响度拉齐（以主正片 EBU R128 为锚点自动对齐前贴与接力源音量）与镜头硬切防残影闪帧吸附（零额外 FFmpeg 开销，自动避开换镜前后 1~6 帧残影）。",
          "主进程网络层升级为 Electron 系统代理透明感知（自动继承 Windows 系统代理如 127.0.0.1:7890，并在设置页支持可选自定义代理）；GitHub 更新包下载新增 SHA-256 完整性校验与自动发版 CI 流水线。",
        ],
      },
    ],
  },
  {
    version: "1.2.0",
    date: "2026-12-24",
    title: "商业投流深度过原创 · 自动闪避 BGM · 一键换机加密备份 & GitHub 自动更新",
    tier: "major",
    summary:
      "面向矩阵号投流与换机办公的重磅大版本：全面补齐行业一线「深度过原创三板斧」、情绪 BGM 自动人声闪避、正片反挖高潮倒叙前贴、60fps 人声音量滑块、跨批次防撞库指纹、AES-256-GCM 一键换机加密迁移包，以及 GitHub 自动检查更新与版本日志中心。",
    sections: [
      {
        heading: "深度过原创三板斧（保护底部中文字幕、绝不镜像）",
        items: [
          "智能分段抽帧：每 17 帧安全抽 1 帧并严格保留原始 PTS 时间轴（0.000s 音画漂移），肉眼无感卡顿但彻底改写平台帧序列指纹。",
          "前贴 → 正片 0.12s 柔和闪白转场：前贴尾 0.06s 渐白 + 正片头 0.06s 白入，且 Step 2「看前贴衔接」5 秒试看实时可见。",
          "黄金前 3 秒钩子大字：自动在顶部安全区烧录 3.2s 黄字黑描边爆点大字，同时写入剪映可二次编辑的独立 HookTitleTrack 文字轨。",
        ],
      },
      {
        heading: "前贴精修 & 情绪 BGM 自动人声闪避（MP4 + 剪映双端同步）",
        items: [
          "Step 2 混剪卡片新增「前贴 -0.5s / +0.5s」微调与「正片反挖高潮前贴」一键倒叙按钮，并实时刷新卡片封面缩略图。",
          "新增情绪 BGM 选择器：MP4 渲染采用 FFmpeg sidechaincompress 自动人声闪避（说话压低、停顿烘托悬念、结尾 1.2s 淡出）；剪映草稿自动探测 BGM 真实时长并无缝循环平铺 BGMTrack，绝不越界报红。",
          "混剪与短剧双工作流新增 60fps 实时响应「人声音量调节（-6 dB ~ +6 dB）」滑块（短剧支持一键应用到全部条），全链路同步试看、MP4 与剪映音量。",
        ],
      },
      {
        heading: "资产安全、矩阵防撞库与 GitHub 自动更新",
        items: [
          "一键换机 AES-256-GCM 加密迁移包（.muxi-backup）：口令加密打包全部 AI 中转站/真实 API Key、片尾目录与资产库；新电脑输入同一口令 10 秒无缝还原并自动绑定新机 DPAPI。",
          "SQLite 新增跨批次防撞库指纹库（published_fingerprints）及 AI 会话 Token 累计统计。",
          "新增顶栏/首页版本号徽章、GitHub Releases 自动检查更新、一键下载并拉起 NSIS 安装向导升级，以及完整历史版本更新日志中心。",
        ],
      },
    ],
  },
  {
    version: "1.1.0",
    date: "2026-12-24",
    title: "原片多剧批量入队 · 5 秒真实音画试看 · 爆款封面运营表 & 全链路精修",
    tier: "minor",
    summary:
      "补齐原片短剧产线批量并发与发片最后一公里，同时根治实测反馈的视频试看定位、剧情弧光截断与片尾长空白问题。",
    sections: [
      {
        heading: "核心新能力",
        items: [
          "原片短剧切片支持扫描总素材目录（如 D:\\原素材\\1205）一键勾选多部剧批量压入后台队列。",
          "短剧与混剪 Step 3 共用「出口 3 · 爆款标题 + 话题标签 + 720p 封面运营表（UTF-8 BOM .csv）」零额外 Token 生成，支持卡片内一键复制文案。",
          "剪映草稿自动提取第 1 条高光帧作为 draft_cover.jpg 封面，并写入切点 time_marks 时间轴标记。",
        ],
      },
      {
        heading: "关键问题根治",
        items: [
          "所有视频试看与高清封面弹窗升级为 React createPortal 顶层挂载 + Baseline H.264 default_base_moof，根治「只有声音没有画面 + 半透明灰框」。",
          "修复短剧红色剧情弧光 storyArc 被截断为 10 字半句问题，并新增 Step 2 键盘 ↑/↓ 快速切条。",
          "04 PCM 音频闸门新增片尾前过长空白自动收紧（混剪 >0.45s / 短剧 >0.55s 自动切紧至 ~0.3s 戛然而止），同步精修混剪前贴收尾。",
        ],
      },
    ],
  },
  {
    version: "1.0.0",
    date: "2026-12-23",
    title: "大厂生产级加固 · 成片自动 QC 质检门禁 & 换机全自动环境安装",
    tier: "major",
    summary:
      "MUXI 正式迈入 v1.0 生产标准：围绕「零废片、不崩溃、换新电脑除剪映外全自动开箱即用」重构底层护城河。",
    sections: [
      {
        heading: "零废片闭环与防崩溃护城河",
        items: [
          "成片自动质检门禁（Export QC Oracle）：MP4 落盘后自动流式扫描文件完整性、音画流、时长偏差、blackdetect 黑屏与 silencedetect 长静音，在交付页展示绿/橙/红质检徽章。",
          "主进程全局 uncaughtException / unhandledRejection 脱敏诊断落盘 + render-process-gone 自愈弹窗 + React ErrorBoundary 磨砂恢复页，彻底杜绝白屏闪退。",
        ],
      },
      {
        heading: "换机全自动环境安装 & 资源治理",
        items: [
          "内置运行环境体检与一键自动安装中心：除剪映专业版需自行前往官网下载外，FFmpeg/FFprobe、离线 Whisper + ggml-base（SHA-256 校验）、Windows 中文 OCR 均可全自动拉取配置并即时生效。",
          "SQLite job_history 任务历史持久化（崩溃遗留任务自动归档）、存储与缓存健康中心一键清理、Apple 磨砂 Toast 轻反馈及 Ctrl+, / Ctrl+L / Ctrl+H / Esc 全局快捷键。",
        ],
      },
    ],
  },
  {
    version: "0.8.0",
    date: "2026-12-23",
    title: "GPU 硬编加速 · 后台批量交付与短剧一键重跑 AI 审核",
    tier: "minor",
    summary:
      "全面打通高吞吐渲染与多剧并发交付体验，并完成混剪策略单一真相源（MashupPolicy）架构解耦。",
    sections: [
      {
        heading: "效率与架构升级",
        items: [
          "自动实测本机 NVIDIA NVENC / Intel QSV / AMD AMF 硬件编码加速（失败无感回退 CPU libx264），混剪 MP4 渲染接入非阻塞后台队列并支持勾选单条试导。",
          "JobDock 支持全部已完成短剧/混剪一键批量写剪映草稿或批量导 MP4，并生成批量交付总汇总表 .md。",
          "原片短剧与多源混剪均支持复用本地缓存一键「重新 AI 审核（免重扫素材）」，同步修复 30 集视觉排片采样截断问题。",
        ],
      },
    ],
  },
  {
    version: "0.6.0",
    date: "2026-12-23",
    title: "双工作流引擎诞生 · 多源爆款混剪 & Magpie 多模型注册中心",
    tier: "major",
    summary:
      "从单剧切片工具全面升级为双入口工作台：引入多源爆款混剪 AI 导演流水线与 Magpie 风格多自定义 AI 模型管理中心。",
    sections: [
      {
        heading: "核心架构里程碑",
        items: [
          "全新首页双入口（原片短剧切片 + 多源爆款混剪），支持多剧后台并发队列、随时缩小任务继续开新剧。",
          "Magpie 风格多自定义 AI 模型中心：支持无限中转站、多 Key 加密池、一键导入本机 Magpie/分享链接、顶部极速切换主力模型。",
          "混剪双轨字幕（离线 Whisper + WinOCR）融合、自动去双黑边、跨源扒前贴与剥离同行片尾、严守 1–3% 微缩放与 -2dB 内响度归一化、04 PCM 音频闸门与防重句护栏、横/竖屏双片尾自动匹配。",
        ],
      },
    ],
  },
] as const;

export function getLatestLocalReleaseNote(): ReleaseNoteEntry {
  return MUXI_RELEASE_HISTORY[0];
}
