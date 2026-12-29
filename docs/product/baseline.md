# MUXI 基线冻结记录 · Wave 1 / Phase 0

**2026-12-28 初采。** `feat/muxi-simple-v4` 上的 `v2.4.0` 只标识已提交的 HEAD。下面的 42 项当时均未提交，类型检查和单元测试针对带这些改动的工作区。当前可用作比较起点，尚无正式发版或实机验收结论。

[已知问题](known-issues.md) · [产品事实与用户故事](product-facts-and-stories.md) · [统一术语](glossary.md)

## 基线身份与范围

| 核对项 | 初次读取结果 |
| --- | --- |
| 仓库根目录 | `D:\zcode workspace\muxi -v3\muxi-v3`，上一级是工作区容器 |
| 分支与包 | `feat/muxi-simple-v4`，`package.json` 中 `muxi-v3@2.4.0`，产品名 MUXI |
| HEAD 与标签 | `5656a4a7f7e3d062ade9c853464b4829a6829866`，`git tag --points-at HEAD` 仅列出 `v2.4.0` |
| 初采工作区 | `git status --short` 显示 41 个工作区修改、1 个未跟踪文件，`git diff --cached --stat` 无输出 |
| 跟踪文件 | `git diff --stat` 与 `git diff --numstat` 一致，41 files changed, 1358 insertions(+), 478 deletions(-)。`git diff --check` 退出 0，Windows 提示部分 LF 后续可能转 CRLF |
| 未跟踪文件 | `tests/unit/renderer-bugfixes.test.ts` 共 96 行，原始内容 Git 对象 ID（`git hash-object --no-filters`）为 `845e4891410ec1a531eb5ef2a3326bd486dc7353`。它参与单测，未计入上述 diff |
| 时间边界 | 约 13:46–13:48 UTC 读取状态并运行检查。其他 Wave 1 工作稍后已有新增文件，后续状态出现更多路径或更多测试属不同快照。本记录与其他并行产物均不计入 42 项 |

**本地标签**按 `git tag --sort=-creatordate` 原顺序共 19 个。依次为 `v2.4.0`、`v2.3.2`、`v2.3.1`、`v2.3.0`、`v2.2.0`、`v2.0.1`、`v2.0.0`、`v1.2.0`、`v0.3.0`、`v0.2.2`、`v0.2.0`、`v0.1.7`、`v0.1.6`、`v0.1.4`、`v0.1.3`、`v0.1.2`、`v0.1.0`、`handoff-2026-12-06`、`v0.1.1`。未查询远端发布状态。

<details>
<summary>最近 10 次提交，来自 git log -n 10 --oneline，按新到旧概述</summary>

| 提交 | 已进入历史的内容 |
| --- | --- |
| `5656a4a` | v2.4.0 文档，接缝、引导剥离和 PCM 复核 |
| `19ab37e` | v2.4.0 三主题审片、接缝复核和安全导出 |
| `5faeb8a` | v2.3.2 官方发布及签名发布者校验、Windows 验收 |
| `725f519` | v2.3.2 发布加固和质量门禁 |
| `6ecf54a` | v2.3.1 导出保护、前台取消、锚点同步、防重名和存储 |
| `b1d5213` | v2.3.0 四源接力、前贴衔接、悬念尾和草稿 |
| `f379ec0` | 解除前贴池 12 条限制，处理结尾冲突，交付页可恢复 |
| `08d9668` | v2.2.0 前贴、AI 执行说明、成片体检和审片体验 |
| `4cb9fd4` | CI 配音回退英文 SAPI5，目录包跳过 Whisper |
| `252c654` | FFmpeg 8 配音侧链补齐，CI 解压调整 |
</details>

## 42 项改动全景

| 域 | 项数 | 跟踪行数 + / − | 主要复核目标 |
| --- | ---: | ---: | --- |
| main/duanju | 18 | 356 / 195 | 音频证据与修复、混剪连续性、模板和交付回执 |
| ipc/storage/env | 4 | 125 / 72 | 应用唤起、文件打开、环境安装、任务恢复 |
| renderer/ui | 7 | 116 / 77 | 导航和弹窗、审片锁定、批量计数 |
| renderer/hooks | 4 | 216 / 124 | 异步时序、预览资源和模型设置 |
| tests | 7 | 538 / 4 | 6 个跟踪套件，另有 1 个未跟踪文件 +96 |
| ci/build | 2 | 7 / 6 | 发布目录、版本匹配、完整性清单 |
| 合计 | 42 | 1358 / 478 | 连未跟踪文件按新增估算为 +1454 / −478 |

下表按初采状态顺序逐项归纳实际差异。最后一列给出提交前人工复核的重点，测试通过也需检查断言是否覆盖目标行为。

| 编号 | 仓库相对路径 | 域 | 增删行 | 核心作用 | 需人工复核再提交 |
| ---: | --- | --- | ---: | --- | --- |
| 1 | `.github/workflows/release.yml` | ci/build | +5 / −5 | 移除重复 output 覆盖，按完整版本提取变更说明，修正工作区路径及校验和末尾换行 | 是，真实发布包与说明 |
| 2 | `electron-builder.release.config.cjs` | ci/build | +2 / −1 | 从 package 构建配置派生，固定输出到 out-release | 是，打包配置合并 |
| 3 | `src/main/duanju/ai-provider-registry.ts` | main/duanju | +6 / −1 | 导出供应商配置时按请求头名称遮蔽认证、密钥、Cookie 等值 | 是，脱敏覆盖与原配置不变 |
| 4 | `src/main/duanju/batch-session-exporter.ts` | main/duanju | +16 / −10 | 原片和混剪批量 MP4 共用净化目录名与根目录边界校验 | 是，盘符根、同名和目录链接 |
| 5 | `src/main/duanju/clip-quality-oracle.ts` | main/duanju | +30 / −8 | 解码失败保留证据缺失，收严备用接缝相关性，限制倒叙重叠与无候选尾修复 | 是，长片、接力、倒叙实听 |
| 6 | `src/main/duanju/cut-series.ts` | main/duanju | +87 / −61 | 前置草稿审计目录检查，按源图属性和画布刷新导出模板，MP4 同传原图路径 | 是，替换模板、审计失败 |
| 7 | `src/main/duanju/export-receipt.ts` | main/duanju | +2 / −1 | 草稿输入摘要同时纳入源模板与加固图，避免二选一 | 是，复用和失效 |
| 8 | `src/main/duanju/mashup-analyzer.ts` | main/duanju | +23 / −5 | 黑场门槛调至 0.12 秒，补引导字幕回退、尾段 Whisper 等待上限与能量异常降级 | 是，200 ms 超时与误裁 |
| 9 | `src/main/duanju/mashup-chain-solver.ts` | main/duanju | +1 / −0 | 接力候选增加倒叙前贴起点检查 | 是，接力跳剧情 |
| 10 | `src/main/duanju/mashup-clip-mutations.ts` | main/duanju | +8 / −1 | 源边界、片段、换尾或前贴变更后使旧音频证据失效 | 是，改后复检 |
| 11 | `src/main/duanju/mashup-planner.ts` | main/duanju | +2 / −2 | 精准时长上限不低于下限，修正已锁资产前贴 ID 的重复前缀 | 是，短目标与资产库锁定 |
| 12 | `src/main/duanju/mashup-seam-gate.ts` | main/duanju | +7 / −1 | PCM 请求帧越界改标未验证，避免拿末帧替代 | 是，边界与乱码提示 |
| 13 | `src/main/duanju/mashup-series.ts` | main/duanju | +37 / −3 | 增加混剪草稿审计路径检查，收紧音频未通过计数，清理旧单片尾路径 | 是，多片尾、日志和目录 |
| 14 | `src/main/duanju/mashup-splice-aligner.ts` | main/duanju | +5 / −2 | 能量解码失败向调用方抛出，区分取消与普通错误 | 是，调用方降级逻辑 |
| 15 | `src/main/duanju/mp4-delivery.ts` | main/duanju | +7 / −1 | 清理临时目录失败改记警告，保留原始错误或成功结果 | 是，文件占用和取消 |
| 16 | `src/main/duanju/mp4-exporter.ts` | main/duanju | +44 / −47 | 按真实序号占位符防截断，按存在的片尾计算时长，硬编失败整条重做软编 | 是，缺片尾、长名、硬编回退 |
| 17 | `src/main/duanju/run-ledger.ts` | main/duanju | +1 / −0 | 追加人工改动记录时保留已有 AI 遥测 | 是，重开日志 |
| 18 | `src/main/duanju/series-row-mutations.ts` | main/duanju | +55 / −37 | 单侧换锚找最近切点，修复后重读会话、核对原行并检查重尾及实际留白 | 是，并发编辑与重复尾 |
| 19 | `src/main/duanju/subtitle-extractor.ts` | main/duanju | +14 / −2 | 单帧抽取失败继续识别，Whisper 非零退出且无有效文本时报错 | 是，损坏尾帧与取消 |
| 20 | `src/main/duanju/tts-hook-synthesizer.ts` | main/duanju | +11 / −13 | 先合成到唯一临时 WAV，再以会话和音频摘要命名，在混剪事务中挂载 | 是，版本冲突及遗留文件 |
| 21 | `src/main/index.ts` | ipc/storage/env | +2 / −1 | 第二实例唤起时检查应用就绪与窗口销毁状态 | 是，冷启动双开 |
| 22 | `src/main/ipc/register-settings-ipc.ts` | ipc/storage/env | +19 / −2 | 仅直接打开目录或允许的文件类型，其他文件定位显示，恢复备份后刷新并发与代理 | 是，打开路径与恢复设置 |
| 23 | `src/main/media/env-bootstrap.ts` | ipc/storage/env | +89 / −49 | FFmpeg 下载约束来源、重定向与摘要，改用流管道，隔离解压参数，串行安装 | 是，断网、校验失败和重入 |
| 24 | `src/main/storage/app-store.ts` | ipc/storage/env | +15 / −20 | 写任务历史前合并同类 MP4 已有结果，保留最新状态 | 是，重启后结果一致性 |
| 25 | `src/renderer/src/App.tsx` | renderer/ui | +34 / −21 | 切会话重建审片，离页关闭混剪预览，清设置入口，复用已完成会话列表 | 是，跨页、弹窗与任务路由 |
| 26 | `src/renderer/src/components/JobDock.tsx` | renderer/ui | +16 / −6 | 提取 completedPlanSessions，按会话去重已完成排片，区分任务数和剧数 | 是，两类任务混排 |
| 27 | `src/renderer/src/components/MashupStep2Review.tsx` | renderer/ui | +16 / −17 | 记录批量锁定期间的条号，局部失败按已写入项恢复 | 是，连续锁定与重排 |
| 28 | `src/renderer/src/components/Modals.tsx` | renderer/ui | +1 / −3 | 每次打开设置按指定页签进入，缺省回到 AI 模型中心 | 是，重复打开偏好 |
| 29 | `src/renderer/src/components/Step1Inputs.tsx` | renderer/ui | +10 / −5 | 捕获批量选目录失败，按 folderPath 关联失败明细 | 是，同名剧和取消选择 |
| 30 | `src/renderer/src/components/Step2Review.tsx` | renderer/ui | +23 / −19 | 原片批量锁定与持久化状态对齐，统一关闭加载中及已打开的预览 | 是，半途失败与 Esc |
| 31 | `src/renderer/src/components/mashup-step2-review-helpers.ts` | renderer/ui | +16 / −6 | 合并两入口锁定同步策略，补局部失败计算和非有限秒数显示 | 是，重编号和时间显示 |
| 32 | `src/renderer/src/hooks/useMashupWorkflow.ts` | renderer/hooks | +48 / −24 | 目录检测只接受最新请求，保留手输剧名，共享预览取消并处理加载异常 | 是，拖放切换及迟到响应 |
| 33 | `src/renderer/src/hooks/useMuxiWorkflow.ts` | renderer/hooks | +53 / −27 | 原片检查、模板预览和历史加载按请求序号生效，跨会话隔离更新，偏好保存分离模型路由 | 是，同会话竞争与模型偏好 |
| 34 | `src/renderer/src/hooks/useReviewShortcuts.ts` | renderer/hooks | +1 / −0 | 焦点在按钮、链接或媒体控件时让空格执行控件自身动作 | 是，键盘焦点 |
| 35 | `src/renderer/src/hooks/useSeriesPreview.ts` | renderer/hooks | +114 / −73 | 抽出可取消的互斥音视频与帧预览，清理旧会话资源，音频缓存最多 16 项 | 是，快速切换与释放 |
| 36 | `tests/unit/ipc-contract.test.ts` | tests | +115 / −1 | 验证打开与定位文件、导入后刷新设置、批量输出目录净化与越界拒绝 | 是，unit 已跑，需核对模拟边界 |
| 37 | `tests/unit/mashup-review.test.ts` | tests | +38 / −2 | 验证重排锁定、局部失败、非法时间与缺片提示 | 是，unit 已跑，需核对交互 |
| 38 | `tests/v23-mashup-relay-and-cliffhanger.test.ts` | tests | +10 / −0 | 补精准时长上下限和编辑后音频转未验证的断言 | 是，media 未跑 |
| 39 | `tests/v231-mashup-export-and-storage.test.ts` | tests | +114 / −0 | 补并发配音、重复安装、下载校验和输出流错误用例 | 是，media 未跑 |
| 40 | `tests/v231-series-and-exporter-fixes.test.ts` | tests | +192 / −0 | 补模板替换、硬编回退、取消、占位符、路径、锚点和异步复检用例 | 是，integration 未跑 |
| 41 | `tests/v232-release-hardening.test.ts` | tests | +69 / −1 | 检查构建配置、版本匹配、校验和换行与供应商请求头脱敏 | 是，integration 未跑 |
| 42 | `tests/unit/renderer-bugfixes.test.ts` | tests | +96 / −0 (??) | 新增预览时序、音频回调和已完成会话去重的 6 项测试 | 是，unit 已跑，需显式纳入版本管理 |

### 复核这 42 份文件是否仍与基线相同

按上表顺序，对每个文件的原始字节计算 SHA-256，再对含相对路径的清单计算 SHA-256。两次读取一致，清单摘要为 `268daa65f803bc22a4d2239164665bfe34c1e3be4bca3c44a92afcfeca6c9ff4`。此值包含未跟踪测试，受换行格式影响。它用于识别工作区差异，不能代替提交或恢复文件。

<details>
<summary>在仓库根目录用 PowerShell 只读复算，忽略后续新增的其他路径</summary>

```powershell
$rows = Get-Content -LiteralPath 'docs/product/baseline.md' -Encoding UTF8 | Where-Object { $_ -match '^\| \d+ \| ' }
$records = foreach ($row in $rows) {
  $path = ($row.Split('|')[2]).Trim().Trim([char]96)
  $digest = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  "$digest  $path"
}
if ($records.Count -ne 42) { throw 'Expected 42 rows' }
$bytes = [Text.Encoding]::UTF8.GetBytes(($records -join [char]10) + [char]10)
$sha = [Security.Cryptography.SHA256]::Create()
try { [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant() }
finally { $sha.Dispose() }
```

</details>

## 自动化验证记录

环境为 Windows x64（内核 10.0.19045）、PowerShell、Node.js v24.21.0、npm 11.19.0、TypeScript 5.9.3、Vitest 3.2.7，使用本机已有依赖。发布工作流使用 Node 22，结果适用范围限本机初采工作区。

| 实际命令 | 结果 | 计数和耗时 | 能证明的范围 |
| --- | --- | --- | --- |
| `npm run typecheck` | PASS，退出 0 | 1 次检查通过，0 条类型错误，约 8.79 秒 | `tsc -b --noEmit` 检查配置中的 src、tests 和 e2e，不运行应用 |
| `npm run test:unit -- --no-cache` | PASS，退出 0 | 8/8 文件，35/35 用例，0 失败，0 跳过。Vitest 报告 4.29 秒，含 npm 约 5.71 秒 | 执行 `vitest run --project unit`，附加参数仅禁用 Vitest 缓存 |

单测明细按实际输出计数。除首项外文件都位于 `tests/unit/`。 `tests/v21-deep-modules.test.ts` 3 项、`ipc-contract.test.ts` 8 项、`renderer-bugfixes.test.ts` 6 项、`delivery-report.test.ts` 4 项、`eval-golden-isolation.test.ts` 3 项、`mashup-review.test.ts` 6 项、`review-quality.test.ts` 3 项、`runtime-performance.test.ts` 2 项。

检查时关闭 npm 日志并对 TypeScript 增量缓存的同步写入做了进程内保护，未改编译选项、源码、测试或断言。检查前后忽略文件 `tsconfig.tsbuildinfo` 长度均为 6,859 字节，观察到修改时间变化，未核实内容是否相同。自动化测试使用临时目录。本次未启动剪映、未触碰真实草稿做验收。

**覆盖边界。** 按 `vitest.config.ts:4–22`，第 38、39 项归 media，第 40、41 项归 integration。本次均为 NOT RUN。未执行 lint、生产构建、Golden、打包 E2E、签名或真实发布。后续并行改动要另记检查结果，不能沿用此处的通过数。

## 真实验收缺口

以下均为 **NOT RUN**。建议保留机器、应用与剪映精确版本、样本编号、参数、会话和任务标识、输出位置、耗时和复核人。测试使用独立数据目录、授权样本和可丢弃的草稿副本。

| 场景 | 必须看到的结果 | 留证 |
| --- | --- | --- |
| 首次安装与离线 | 干净 Windows 无 Key、无外部 PATH 工具可进入演示和本地排片。缺少 OCR 语言或模型时说明实际分析来源 | 安装包摘要、环境体检、排片日志 |
| 真实分集原片 | 含配乐、跨集、模糊字幕、同名模板替换和轮换片尾。试听头尾，检查重复开头、悬念尾及模板不盖片尾 | 样本编号、人工标记时间码、体检结果 |
| 真实同剧多源 | 同源副本、横竖混合、倒叙、顺延、引导尾，逐段核对跳剧情、复读、黑尾和音量。缺条能解释 | 来源表、接缝时间码、实听结果与未验证清单 |
| 剪映专业版 11.x | 独立库首次写入、打开、编辑、关闭、同名再写、重开。核对明文与受保护旧稿备份、轨道和素材链接，模拟切换失败后可恢复 | 具体小版本、多时间线截图、备份路径、恢复结果 |
| MP4 与部分失败 | 单条、勾选、全量、同名重导、硬编回退、片尾缺失、磁盘不足和中途取消。逐文件播放并比对质检和总表 | 导出回执、逐条质检、批量汇总、异常清单 |
| 任务恢复与跨机器 | 多剧并发、退出重启、只重试有效失败项，在第二台不同显卡或无独显的 Windows 机器验证。草稿引用原路径，另测迁移后缺素材提示 | 两机环境、任务状态、结果目录、缺素材记录 |
| 可选云端与发布 | 经授权的模型失败或断网能识别降级，敏感值不出现在导出记录。发布环境另验签名、摘要、更新和安装版三步流程 | 脱敏日志、构建编号、签名与安装版验收记录 |

## 建议冻结顺序（待负责人确认，未执行）

1. 先保留 `v2.4.0` 原指向。按上表核对路径与增删量，对已有文件中的后续改动按差异块拆分，避免把并行工作混入初采范围。第 42 项需显式纳入。
2. 每批连同对应测试提交并独立验证。建议如下拆分，同一测试文件可按用例拆开，避免中间提交依赖后批未引入的符号。

| 顺序 | 主题与编号 | 重点验证 |
| --- | --- | --- |
| A | 发布、脱敏与运行环境 1–3、21、23，配 39 的安装用例和 41 | 核对发布目录、摘要、配置导出，执行集成与媒体测试 |
| B | 设置、任务持久化和批量目录 4、22、24，配 36 | 核对备份导入、打开路径、重启结果、目录边界 |
| C | 原片审片与 MP4 交付 6、7、15–18，配 40 | 重跑模板、时长、异步编辑、回执与取消场景 |
| D | 混剪与音频证据 5、8–14、19、20，配 38 和 39 剩余用例 | 真实接缝、配音、引导和 PCM 验收，回归原片共用模块 |
| E | 界面及工作流 25–35，配 37、42 | 双入口切换、锁定、预览、任务坞、打包 E2E |

3. 逐批复核 [P0 风险](known-issues.md)，在集成后的精确提交上重新运行类型、lint、三组测试和 Golden，记录未完成的实机项。经确认再以独立的带说明标签如 `baseline/wave1-20261228` 指向该提交，在说明中注明验收范围与遗留问题。
4. `.github/workflows/release.yml:3–7,32–37` 会响应推送的 `v*` 标签并核对包版本。基线标签与发版标签分开管理，未通过实机与发布门禁前不宣称可发布。本次仅记录，未暂存、提交、打标签或推送。
