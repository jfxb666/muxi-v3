# MUXI 短剧快剪 (v2.5.0)

**人人可用的本地化短剧批量剪辑桌面工具**（Windows · Electron + React + TypeScript + 内置 FFmpeg + Windows 原生离线字幕 OCR）。

无需配置环境变量、无需安装 Python、无需必填 API Key：
**拖入短剧分集文件夹（+ 可选模板 PNG + 片尾文件夹）→ 自动识别画面台词并卡准“句尾 + 最短静音” → 秒级生成 15 条可编辑多时间线剪映草稿（或直接渲染 MP4 成片）。**

> 当前版本是 `v2.5.0`。历史重型工作台（v0.3.0）已完整归档于分支 `archive/v0.3.0-2026-12-14` 与 `fix/muxi-review-remediations-v1`。

## 核心特性

- **真正开箱即用**：安装包内置 `ffmpeg.exe` / `ffprobe.exe` 与离线画面烧录字幕 OCR（基于 Windows 原生 `Windows.Media.Ocr`），无需配 `PATH`、无需装 Python。
- **免 Key 离线排片 + 单 Key AI 增强**：默认内置短剧高能词与冲突停顿约束求解器，断网也能一键出 15 条错落分布（3–5 分钟）的合规排片；可选填入 1 个 DeepSeek / 豆包 / 通义 / Kimi / Gemini Key 开启剧情深度选点。
- **20ms RMS 自适应噪声底音频卡点**：针对短剧全程铺背景音乐（BGM）的特点，用整集 8% 分位自适应噪声底分离人声，起点不吃字、结尾严格卡“句尾 + ≥0.35s 真静音”戛然而止，并在界面支持一键「前一句 / 后一句」微调。
- **模板黑边自动像素清零**：自动检测并裁除黑底模板四周深灰噪点带、智能亮度抠图、强制最外圈 `10px` Alpha=0，模板严格只盖正片、不盖片尾。
- **完美兼容剪映 11.x / 5.9**：直接写出明文多时间线草稿（原地引用本机素材，0 拷贝秒级完成，不占几十 GB 磁盘）；遇到被剪映 11.x 加密的同名旧稿自动备份为 `_bak_*` 后新建，内置 10 项轨道/比例/透明度终检。
- **双通道交付**：既可秒级导入剪映专业版多时间线精修，也可直接用内置 FFmpeg 批量渲染成品 MP4 视频。
- **导出安全网**：草稿采用原子暂存、落盘自检、失败回滚、路径净化和审计包隔离，MP4 导出执行时长、完整性、音画和防覆盖校验。
- **断网可用**：本地规则、内置 FFmpeg、Windows OCR 和本地缓存构成完整基础链路，云端模型只作为可选增强。
- **可追踪发布**：发布指纹、运行日志、AI 调用遥测和脱敏诊断包用于定位重复出片、导出失败和模型降级原因。

## 开发与打包命令

```powershell
npm ci                 # Node.js 22.13+，使用项目锁文件安装依赖
npm run setup:ffmpeg   # 将本机 ffmpeg/ffprobe 放入 resources/ffmpeg 供开发与打包内置
npm run verify         # 类型检查 + ESLint + Vitest + Main/Preload/Renderer 构建
npm run lint           # ESLint 静态检查
npm test               # 运行全部 Vitest 用例，包含真实媒体集成测试
npm run test:unit      # 排片、审片与 IPC 契约单元测试
npm run test:integration # SQLite、IPC、导出和系统集成回归
npm run test:media     # 含真实媒体处理的测试套件
npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs  # build 后打包
npm run test:e2e       # 使用 out-ci 中的程序走完演示素材到剪映草稿全流程
npm run eval:golden    # 隔离临时数据目录，运行混剪与短剧切片的离线样例
npm run eval:golden:real # 在独立临时目录中离线分析 golden/labels.json 对应的本地素材
npm run eval:golden:compare # 在真实素材评测中加入混剪 AI 导演对比，可能发生云端调用及费用
npm run electron:dev   # 启动桌面端开发热更新预览
npm run dist           # 本地打包 Windows 安装包 out/MUXI-Setup-2.5.0.exe
```

## 任务恢复与交付核对

首页、短剧切片、混剪、交付和设置均支持浅色、深色与黄昏星海三套外观，最小窗口为 1020×700。

- 应用退出后，未完成且参数有效的后台任务会标为「已中断」。在底部任务坞选择恢复，使用原参数重新排队。恢复参数损坏时仍可查看任务记录，无法直接重试。主动取消的任务不会自动重启，已修改的排片方案需要重新审片后再导出。
- 审片页的「分项通过率」按每项实际检查次数统计。未复检的旧条目单独显示，缺失的切点评分不计入均分。审核后可将整部剧写入剪映，也可仅勾选部分 MP4 或试导单条。混剪任务完成后，交付页会显示对应结果并清除排队提示。审片页的搜索条件不会改变交付范围。
- MP4 输出后先列出质检异常和告警。展开「音画检查明细」可查看音视频轨、黑帧和长静音。相同输入在相同目录重复导出时会核对文件再决定是否复用，变更后的文件不会被原地覆盖。

### 性能与编码

「设置 → 并发与系统」每 2 秒采样一次系统 CPU、内存和任务数，窗口隐藏时暂停。建议并发按处理器线程和总内存估算，需保存偏好后生效。

GPU 开关仅控制新增 MP4 任务的 H.264 编码。开启后优先使用通过单帧实测的 NVENC、QSV 或 AMF，硬编不可用或失败时回退到 CPU。保存关闭偏好后，两种工作流都使用 libx264，重启后仍生效。单帧检测只能确认编码器可用。评估性能时，请固定源片、输出参数和并发，在不同空目录各运行一次，比较耗时和成片质检，避免复用旧文件影响结果。

### 真实素材评测

先确认 `golden/labels.json` 中的目录在本机可用。`npm run eval:golden:real` 只使用本地规则，默认在系统临时目录中新建空白沙箱，用户数据、分析缓存和测试草稿都与应用隔离。评测忽略继承的 `MUXI_USER_DATA_DIR`，不会查询应用历史会话或复用用户缓存。首次识别可能耗时较长，控制台逐组报告进度和成绩。

可用 `npm run eval:golden:real -- --sandbox-root "D:\评测临时目录"` 指定已存在的独立父目录。每次运行都新建子目录，正常完成或抛错时仅清理本次子目录。禁止把应用数据目录或其子目录用作沙箱根目录。

对比命令也使用独立沙箱，仅混剪支持 AI 导演对比，短剧切片仍使用本地规则。空白沙箱不继承应用的云端配置，无可用模型时跳过对比，跳过项没有 AI 得分。

## 发布和更新安全

- 主进程在安装前重新获取官方仓库最新正式版，核对版本、安装包名称、地址与 SHA-256。下载仅允许 GitHub Releases 和对应资产域名。已列出的校验文件必须可读且匹配安装包，GitHub 资产摘要、校验文件和发布说明中的摘要有冲突时停用自动安装。
- 应用在下载完成后核验 SHA-256 和 Windows Authenticode 签名。已签名客户端还会核对发布者身份。
- Release workflow 使用 `electron-builder.release.config.cjs` 强制代码签名，分别验证安装包与应用主程序，并在打包产物上执行三步端到端验收。
- 发布仓库需要配置 `MUXI_WINDOWS_CERT_BASE64` 和 `MUXI_WINDOWS_CERT_PASSWORD` 两个 Actions Secrets。没有签名证书时，release workflow 会失败，不会发布未签名安装包。
- 无法取得校验值时，可以打开 GitHub Release 页面手动核对资产，应用不会自动执行未验证的安装包。

## 质量门禁

发布标签须与 package.json 版本一致。类型检查、零警告 ESLint、Vitest、Golden Gate、生产构建、Windows 签名与打包验收逐步执行，任一步失败即停止发布。Golden Gate 同时覆盖多源混剪和原片短剧切片，发布前必须保持 `blocked = 0`。
