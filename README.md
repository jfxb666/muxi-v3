# MUXI 短剧快剪 (v2.3.2)

**人人可用的本地化短剧批量剪辑桌面工具**（Windows · Electron + React + TypeScript + 内置 FFmpeg + Windows 原生离线字幕 OCR）。

无需配置环境变量、无需安装 Python、无需必填 API Key：
**拖入短剧分集文件夹（+ 可选模板 PNG + 片尾文件夹）→ 自动识别画面台词并卡准“句尾 + 最短静音” → 秒级生成 15 条可编辑多时间线剪映草稿（或直接渲染 MP4 成片）。**

> 当前版本是 `v2.3.2`。历史重型工作台（v0.3.0）已完整归档于分支 `archive/v0.3.0-2026-12-14` 与 `fix/muxi-review-remediations-v1`。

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
npm run eval:golden    # 运行 Mashup / Series 双入口 Golden Gate
npm run electron:dev   # 启动桌面端开发热更新预览
npm run dist           # 本地打包 Windows 安装包 out/MUXI-Setup-2.3.2.exe
```

## 发布和更新安全

- 主进程在安装前重新获取官方仓库最新正式版，核对版本、安装包名称、地址与 SHA-256。下载仅允许 GitHub Releases 和对应资产域名。
- 应用在下载完成后核验 SHA-256 和 Windows Authenticode 签名。已签名客户端还会核对发布者身份。
- Release workflow 使用 `electron-builder.release.config.cjs` 强制代码签名，分别验证安装包与应用主程序，并在打包产物上执行三步端到端验收。
- 发布仓库需要配置 `MUXI_WINDOWS_CERT_BASE64` 和 `MUXI_WINDOWS_CERT_PASSWORD` 两个 Actions Secrets。没有签名证书时，release workflow 会失败，不会发布未签名安装包。
- 无法取得校验值时，可以打开 GitHub Release 页面手动核对资产，应用不会自动执行未验证的安装包。

## 质量门禁

发布标签须与 package.json 版本一致。类型检查、零警告 ESLint、Vitest、Golden Gate、生产构建、Windows 签名与打包验收逐步执行，任一步失败即停止发布。Golden Gate 同时覆盖多源混剪和原片短剧切片，发布前必须保持 `blocked = 0`。
