# Windows 跨机器与真实验收矩阵

本矩阵面向 Wave 2、Phase 7 和 Phase 8。每一格都要留下可复核证据，复测时只替换机器编号、版本号和日期，不依赖手工改 PATH。

## 0. 运行记录

| 字段 | 填写 |
| --- | --- |
| 机器编号 | [ ] W10-01  [ ] W10-02  [ ] W11-01  [ ] W11-02 |
| Windows 版本与补丁号 |  |
| CPU / GPU / RAM |  |
| DPI 缩放 | [ ] 100%  [ ] 125%  [ ] 150%  [ ] 175% |
| MUXI 版本、安装包 SHA-256 |  |
| 测试人、日期、时区 |  |
| 测试数据集版本和路径 |  |
| 证据目录 | `acceptance/<version>/<machine-id>/` |

先保存环境快照，测试过程中不得通过系统设置、注册表或脚本手动追加 PATH。以下命令只读查询并把结果写入证据目录。

```powershell
$ErrorActionPreference = 'Stop'
$evidence = "acceptance/$env:MUXI_ACCEPTANCE_VERSION/$env:MUXI_MACHINE_ID"
New-Item -ItemType Directory -Force $evidence | Out-Null
[Environment]::GetEnvironmentVariable('Path','Machine') | Set-Content "$evidence/path-machine.before.txt"
[Environment]::GetEnvironmentVariable('Path','User') | Set-Content "$evidence/path-user.before.txt"
Get-ComputerInfo | Select-Object WindowsProductName,WindowsVersion,OsBuildNumber,OsArchitecture |
  ConvertTo-Json | Set-Content "$evidence/windows.json"
Get-CimInstance Win32_Processor | Select-Object Name,NumberOfLogicalProcessors |
  ConvertTo-Json | Set-Content "$evidence/cpu.json"
Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion |
  ConvertTo-Json | Set-Content "$evidence/gpu.json"
Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory |
  ConvertTo-Json | Set-Content "$evidence/memory.json"
```

## 1. 干净机器安装、首次启动和卸载

### 1.1 安装前门禁

- [ ] 使用全新 Windows 用户配置文件，或先记录系统状态并确认没有旧版 MUXI 进程。
- [ ] 确认安装包来自 RC 制品，验证 SHA-256 与发布记录一致。
- [ ] 使用 PowerShell 验证安装包和 `MUXI.exe` 的 Authenticode 状态为 `Valid`，签名主体一致。
- [ ] 记录 `Path` 的 Machine 和 User 两份快照，安装前后必须相同。
- [ ] 不安装全局 FFmpeg、Whisper、OCR，不把任何目录加入 PATH。

```powershell
$setup = (Resolve-Path '.\MUXI-Setup-<version>.exe').Path
Get-FileHash -Algorithm SHA256 $setup | Tee-Object "$evidence/setup.sha256.txt"
(Get-AuthenticodeSignature -LiteralPath $setup | Select-Object Status,SignerCertificate).Status
```

### 1.2 安装和首次启动

| 编号 | 操作 | 通过条件 | 证据 |
| --- | --- | --- | --- |
| I-01 | 双击安装包，选择非默认目录，例如 `D:\Apps\MUXI` | 安装完成，无权限弹窗，无 PATH 变更 | 安装截图、安装日志 |
| I-02 | 首次启动，等待首页环境体检完成 | 30 秒内出现首页，窗口可关闭和再次打开 | 启动计时、截图 |
| I-03 | 关闭后再次启动 | 首页、主题和上次设置可恢复，未生成重复迁移错误 | 启动日志 |
| I-04 | 从首页打开环境体检 | FFmpeg、Whisper、OCR、剪映各有状态与下一步说明 | 环境体检截图、JSON 回执 |
| I-05 | 点击取消、返回首页、打开设置再返回 | 不出现灰屏、死循环或不可关闭模态框 | 视频或操作记录 |
| I-06 | 以普通用户重复启动 | 不要求管理员权限，数据写入用户目录 | `%LOCALAPPDATA%` 路径记录 |
| I-07 | 检查签名 | `MUXI.exe` 与安装包均为 `Valid`，签名主体相同 | `signature.json` |

首次启动建议用 PowerShell 计时，不能借助全局 PATH 找到外部工具。

```powershell
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath 'D:\Apps\MUXI\MUXI.exe' -PassThru
$sw.Stop(); "process-start-ms=$($sw.ElapsedMilliseconds)" | Set-Content "$evidence/first-start.txt"
```

### 1.3 卸载和数据保留

- [ ] 从 Windows 设置的已安装应用执行卸载，不直接删除目录。
- [ ] 卸载后安装目录和桌面快捷方式消失。
- [ ] 按当前 NSIS 配置，卸载不应静默删除用户数据。记录用户数据是否保留，确认没有密钥出现在卸载日志。
- [ ] 重启后检查开始菜单、任务栏、进程列表中没有 MUXI 残留。
- [ ] 重新安装同一版本，确认保留的数据可以读取，数据库完整性检查通过。
- [ ] 对 `Path` 的 before/after 文件执行字节比较，必须相同。

```powershell
Compare-Object (Get-Content "$evidence/path-machine.before.txt") (Get-Content "$evidence/path-machine.after.txt")
Compare-Object (Get-Content "$evidence/path-user.before.txt") (Get-Content "$evidence/path-user.after.txt")
```

## 2. FFmpeg、Whisper、OCR、剪映 11.x 探测矩阵

环境体检以 `EnvAuditReportDto` 的 `ready`、`missing`、`manual_required` 和 `optional_info` 为准。每个场景都要从首页进入环境体检，再将报告和截图保存。

| 场景 | 预置条件 | 预期状态 | 缺失引导和验收 |
| --- | --- | --- | --- |
| E-01 全部内置资源完整 | `resources/ffmpeg/ffmpeg.exe`、`ffprobe.exe`、Whisper CLI、模型和 OCR 脚本均存在 | FFmpeg、Whisper、OCR 为 `ready`，GPU 为 `optional_info` 或 `ready` | 首页显示就绪，短剧和混剪都可进入 Step 1 |
| E-02 缺 FFmpeg | 临时移走内置 FFmpeg 后启动，恢复文件后复测 | FFmpeg 和 ffprobe 为 `missing` | 页面说明无法分析/渲染，提供自动安装按钮，安装后重检变为 `ready` |
| E-03 缺 Whisper | 临时移走 CLI 或模型之一 | Whisper 为 `missing`，其它组件不被误报 | 一键安装只下载缺失项，进度、校验失败和重试都可见 |
| E-04 缺 Windows OCR | 禁用或移走 OCR 脚本 | `win_ocr` 为 `missing`，短剧可显示 OCR 受限说明 | 提供自动安装或明确的手动步骤，不能让 Step 1 静默卡住 |
| E-05 无剪映 | 移除 JianyingPro 安装 | `jianying` 为 `manual_required`，带官方下载链接 | MP4 导出仍可用，草稿导出按钮给出安装引导 |
| E-06 剪映 11.x 已安装 | 安装受支持的 11.x，保持默认或自定义草稿目录 | `jianying` 为 `ready`，检测到可执行路径和草稿根目录 | 导出草稿后可以从剪映打开，记录版本和路径 |
| E-07 剪映非 11.x | 安装较旧或较新版本用于兼容性验证 | 显示版本兼容警告，不能误报为完全支持 | 用户可继续 MP4，草稿导出提供升级建议 |
| E-08 下载被防火墙拦截 | 仅阻断下载域名，不改 PATH | 安装失败有清晰原因和重试 | 不留下半截可执行文件，不破坏原有 ready 组件 |
| E-09 非 ASCII 用户名和安装路径 | 用户名、安装目录含中文和空格 | 探测、安装、日志路径均正常 | 证据包含路径，不能出现编码乱码 |

每个组件至少记录下面字段，禁止把完整 API key、用户目录中的原始媒体路径或网络响应写入共享证据。

```text
component.id, status, autoInstallable, detail, path basename, checkedAt, retry result
```

## 3. 1020×700 与 DPI 截图核对

在窗口初始尺寸 1020×700 下分别执行首页、短剧 Step 1/2/3、多源混剪 Step 1/2/3、任务中心、环境体检和交付预检。每个 DPI 都保存同名截图，便于像素级回归。

| 屏幕集 | 100% | 125% | 150% | 175% | 核对点 |
| --- | --- | --- | --- | --- | --- |
| 首页双入口 | [ ] | [ ] | [ ] | [ ] | 标题、双入口卡片和后台任务不裁切 |
| 短剧 Step 1 快速模式 | [ ] | [ ] | [ ] | [ ] | 目录、模式切换、预检和主按钮同屏 |
| 短剧 Step 1 专业模式 | [ ] | [ ] | [ ] | [ ] | 高级参数展开后可滚动，禁用有原因 |
| 短剧审片 Step 2 | [ ] | [ ] | [ ] | [ ] | 片段行、筛选、修复入口和预览不重叠 |
| 短剧交付 Step 3 | [ ] | [ ] | [ ] | [ ] | 预检、草稿/MP4 选项和回执可操作 |
| 混剪 Step 1 | [ ] | [ ] | [ ] | [ ] | 多源列表、批量选择和时长设置不溢出 |
| 混剪审片 Step 2 | [ ] | [ ] | [ ] | [ ] | Review Triage、片段卡和播放控件不被遮挡 |
| 混剪交付 Step 3 | [ ] | [ ] | [ ] | [ ] | 交付预检、导出按钮和任务状态完整 |
| 任务中心与日志 | [ ] | [ ] | [ ] | [ ] | 进度、失败原因、重试和诊断 ID 可读 |
| 环境体检 | [ ] | [ ] | [ ] | [ ] | 组件状态、安装进度和缺失引导不截断 |

截图命名格式为 `<view>-<dpi>-1020x700.png`。每张截图附一条检查记录，注明窗口是否出现水平滚动、按钮是否被遮挡、键盘焦点是否可见、颜色对比是否足够。

## 4. 100+ 片段大项目性能基线

### 4.1 数据和测量方法

- [ ] 准备 100、150 和 250 片段三档项目。每档保留固定媒体、固定项目配置和固定机器。
- [ ] 冷启动和热启动各测 5 次，报告中位数和 p95，第一次磁盘缓存预热单独标注。
- [ ] 用 Playwright 或内置性能计时采集事件时间，不用人工秒表作为唯一证据。
- [ ] 记录 CPU、内存、GPU 编码器和磁盘类型。测试期间不运行其它渲染任务。

| 指标 | 采集点 | Wave 2 建议硬门禁 | 结果 |
| --- | --- | --- | --- |
| 项目打开到可交互 | 点击项目到首个可操作控件 | p95 ≤ 3 s，且不得比 Wave 1 基线回归超过 20% |  |
| 筛选响应 | 输入筛选词到列表稳定 | p95 ≤ 200 ms |  |
| 100+ 列表滚动 | 60 秒连续滚动 | 丢帧率 ≤ 5%，无明显跳位 |  |
| 预览首帧 | 点击预览到首帧可见 | 本地素材 p95 ≤ 1.5 s |  |
| 预览连续播放 | 播放 30 秒 | 无连续卡顿超过 250 ms，音画不同步 ≤ 80 ms |  |
| 审片批量更新 | 100 条批量属性更新 | UI 反馈不超过 300 ms，后台任务可取消 |  |
| MP4 渲染 | 固定编码参数、100 条片段 | 记录总耗时、失败数、CPU/RAM 峰值，失败率为 0 |  |
| 日志写入 | 渲染期间 run-ledger 与回执 | 不阻塞 UI，单次写入 p95 ≤ 50 ms |  |

### 4.2 执行和回归判断

1. 运行 `npm run typecheck`、目标测试和审计脚本，记录版本和提交基线。
2. 使用同一项目依次走短剧切片和多源混剪，采集 `performance.mark`、任务事件和渲染回执。
3. 任何指标超过建议门禁，先附火焰图或时间线，再决定是否允许 RC。与 Wave 1 的差值超过 20% 时必须阻断发布。
4. 失败恢复测试要覆盖取消、重试、重新打开项目和断电后再次启动，确认状态不会重复提交。

## 5. 审计日志、诊断包、云端请求和授权

| 检查 | 步骤 | 通过条件 |
| --- | --- | --- |
| run-ledger 脱敏 | 完成一次短剧和混剪导出，检查 JSON/Markdown ledger | API key、Authorization、Cookie、完整本地路径和原始文本中的敏感字段均被 `redactSensitiveText` 处理 |
| export receipt | 导出草稿并生成审计包，核对文件清单和 SHA-256 | 回执记录版本、输入摘要、文件大小和 hash，不复制原始密钥 |
| 诊断包 | 从设置导出 diagnostics | 只包含版本、环境状态、错误码、诊断 ID 和脱敏日志，导出前显示清单和确认按钮 |
| 云端请求授权 | 未配置 key 时触发需要云端的操作 | 明确说明需要授权，默认不发送，离线规则仍可完成最小流程 |
| 云端请求内容 | 配置测试 key 后发起一次请求 | 请求只含用户确认的素材摘要，日志只记录 provider、模型、耗时、状态码和诊断 ID |
| 失败响应 | 模拟 401、429、5xx 和超时 | 页面给出可修复提示，不显示响应中的 key、堆栈或原始 header |
| 取消授权 | 关闭设置或删除 provider 后重试 | 令牌失效后请求被阻止，旧 token 不出现在磁盘诊断包 |
| 权限边界 | 以普通用户运行，读取无权目录 | 给出权限错误和重试路径，不提权、不改 ACL、不修改 PATH |

证据目录中使用脱敏后的 `diagnostics-redacted.zip`。发现疑似密钥时立即停止上传证据，先在本机隔离并记录 hash。

## 6. 真实用户试用脚本

### 6.1 招募与统一条件

- [ ] 招募 5–8 名真实内容生产者，至少覆盖短剧剪辑、影视混剪、运营发布和兼职创作者。
- [ ] 每名参与者使用自己的 Windows 账户和未经解释的任务说明。测试人只能观察和追问，不代点。
- [ ] 每人完成原片切片至少 1 组、多源混剪至少 1 组。素材、片段数、网络和机器规格写入匿名编号。
- [ ] 试用前说明录屏、诊断包和云端请求授权范围，参与者可拒绝上传素材。

### 6.2 任务卡

| 任务 | 用户口令 | 记录 |
| --- | --- | --- |
| U-01 | 从一组原片开始，完成导入、预检、审片和 MP4 导出 | 首次完成时间、卡点、误操作、失败恢复 |
| U-02 | 在同一原片项目中锁定一个片段，调整一个切点并重新导出 | 是否找到锁定/修复入口、提示是否易懂 |
| U-03 | 从至少三个来源建立多源混剪，完成一组可播放结果 | 首次完成时间、切换素材次数、误操作 |
| U-04 | 故意缺少一个环境组件后继续操作 | 是否理解缺失原因，是否能自助恢复 |
| U-05 | 让后台渲染失败一次，再执行重试或取消 | 失败提示、恢复路径、是否重复提交 |
| U-06 | 重新打开最近项目并继续交付 | 历史记录、状态恢复和交付回执是否可信 |

### 6.3 采集表

每名用户一行，不能记录姓名、原始路径或密钥。

| 匿名 ID | 原片首次完成 | 混剪首次完成 | 首个卡点 | 误操作数 | 主动求助次数 | 失败恢复成功 | 5 分满意度 | 用户原话摘要 |
| --- | ---: | ---: | --- | ---: | ---: | --- | ---: | --- |
| P01 |  |  |  |  |  | [ ] |  |  |
| P02 |  |  |  |  |  | [ ] |  |  |
| P03 |  |  |  |  |  | [ ] |  |  |
| P04 |  |  |  |  |  | [ ] |  |  |
| P05 |  |  |  |  |  | [ ] |  |  |
| P06 |  |  |  |  |  | [ ] |  |  |
| P07 |  |  |  |  |  | [ ] |  |  |
| P08 |  |  |  |  |  | [ ] |  |  |

试用结束后，把问题按严重度分为阻断、任务无法完成、明显绕路和可接受摩擦。阻断项必须在 RC 放行前关闭或有明确回滚方案。

## 7. RC 发布放行硬门禁

### 7.1 自动门禁

- [ ] `node scripts/audit-product-gates.mjs` 退出码为 0。
- [ ] `node scripts/audit-product-gates.mjs --json` 可解析，关键数字与已批准基线相比无未解释回归。
- [ ] `npm run typecheck` 通过。
- [ ] `npm run lint` 通过且无新增可访问性警告。
- [ ] `npm run test:unit`、`npm run test:integration`、`npm run test:media` 通过。
- [ ] `npm run build` 通过，打包目录含 FFmpeg、Whisper 和 OCR 预期资源。
- [ ] `npm run test:e2e` 在至少一台 Windows 机器通过。
- [ ] Windows 安装包和 `MUXI.exe` Authenticode 均为 `Valid`，签名主体一致。

### 7.2 人工和用户门禁

- [ ] 本矩阵第 1 至 6 节中没有未解释的阻断项。
- [ ] 1020×700 和 4 档 DPI 截图由产品和工程各复核一次。
- [ ] 5–8 名用户的原片与混剪任务均至少完成一组，失败恢复成功率达到 100%。
- [ ] 诊断包抽检无 API key、Authorization、Cookie 和未经授权的原始素材内容。
- [ ] 100+ 片段性能未超过 Wave 1 基线 20% 回归线。

### 7.3 发布与回滚

1. 保留上一版签名安装包、SHA-256、发布说明和已验证的回滚指令。
2. RC 发布后先让内部机器安装并运行首次启动、环境体检、短剧和混剪冒烟。
3. 任一硬门禁失败时暂停扩散，保留失败证据和诊断 ID，不覆盖用户数据。
4. 回滚时关闭 MUXI 进程，导出当前诊断包和 run-ledger，再卸载 RC 并安装上一版签名包。
5. 重新打开项目，运行数据库完整性、历史项目读取和导出回执校验。当前卸载配置保留用户数据，除非用户明确要求清理。
6. 修复并重新构建后重复完整硬门禁，不用“只改安装包”的方式绕过审计。

```powershell
Get-Process MUXI -ErrorAction SilentlyContinue | Stop-Process -Force
# 先保存脱敏诊断包，再通过 Windows 已安装应用卸载 RC
Start-Process 'D:\releases\MUXI-Setup-<previous-version>.exe' -Wait
Get-AuthenticodeSignature 'D:\Apps\MUXI\MUXI.exe'
```

回滚完成的定义是上一版可以启动、历史项目可打开、至少各完成一次原片和多源混剪导出、PATH 快照仍与测试前一致。
