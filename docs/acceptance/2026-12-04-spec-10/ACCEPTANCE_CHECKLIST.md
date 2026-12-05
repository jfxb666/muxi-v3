# SPEC-10 人工验收清单 — CEP 与双交付（MP4 / 剪映）

- 日期：2026-12-04
- 规格：`docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md`
- 适用对象：产品负责人（你）
- 结论口径：只有 `PASS` / `FAIL` / `BLOCKED` / `NOT RUN` 四个词，且每一项都要有**本轮**的实测输出或截图；没跑就写 `NOT RUN`。
- 当前状态（2026-12-04 05:44 实测更新）：机器可达的部分 **PASS**（`tsc` / 112 文件 734 用例 / `build`）；**AC-1 打包态 e2e 已由本机跑通 → PASS**（见 §1.4 证据）；AC-2 真机剪映、AC-3 真 MP4 帧级比对仍 **NOT RUN**（需要你的素材与剪映）。
- 分工：AC-1 我跑完了并把日志留在 `evidence/`；AC-2/AC-3 只能你做，本清单把步骤写成「照着点就行」。

---

## 0. 开始之前

| 项 | 要求 | 怎么确认 |
| --- | --- | --- |
| 仓库 | `D:\zcode workspace\muxi -v3\muxi-v3`，基线 `7355605dad5fe579ef7ee0c317104aef20ca4ddb`（2026-12-04 实测，以 `git rev-parse HEAD` 为准） | `git rev-parse HEAD` |
| Node | `v24.x` | `node -v` |
| npm | `11.x` | `npm -v` |
| FFmpeg / FFprobe | 9.x（`gyan.dev essentials` 即可） | `ffmpeg -version | head -1` |
| 剪映专业版 | 已安装并**至少手动打开过一次**（首次启动会建草稿库目录） | 打开剪映 → 看草稿列表 |
| capcut-cli | `0.36.0`（随 `node_modules` 安装） | `npx capcut --version` |
| 真实素材 | 一个含多集 mp4 的短剧目录，每集 60–100 秒 | 文件管理器里能看到 |

**先把这三条命令的完整输出贴回给我**（这是后面所有判断的基线）：

```bash
git rev-parse HEAD
node -v && npx capcut --version
ffmpeg -version | head -1
```

---

## 1. AC-1 打包态 e2e（IPC 在真实 Electron 里是否活着）

为什么必须有这一步：单元测试跑在 Node 里，`ipcMain.handle` 是假的对象；只有打包后的 `MUXI.exe` 才能证明「预加载脚本暴露的 35 个命名空间」真的能在 `contextIsolation` 下工作。

### 步骤

```bash
# 1) 构建
npm run build

# 2) 打包成目录（不生成安装包）
npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs

# 3) 关键：清掉这两个环境变量，否则 MUXI.exe 会被当成纯 Node 跑
unset ELECTRON_RUN_AS_NODE WORKBUDDY_AI_ELECTRON_BIN

# 4) 跑打包态 IPC 用例
MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts
```

> PowerShell 里等价写法：`Remove-Item Env:ELECTRON_RUN_AS_NODE; Remove-Item Env:WORKBUDDY_AI_ELECTRON_BIN`，再 `$env:MUXI_PACKAGED_DIR="out-ci"; npx playwright test e2e/packaged-ipc.spec.ts`。

### 期望现象

- 构建产物在 `out-ci/win-unpacked/MUXI.exe`。
- Playwright 输出 `N passed`，**没有** `bad option: --remote-debugging-port=0`。
- 若出现后者，是 `ELECTRON_RUN_AS_NODE` 没清干净（环境问题，不是打包缺陷）。

### 证据保存（放进 `evidence/`）

```
evidence/ac1-build.log          # npm run build 全文
evidence/ac1-builder.log        # electron-builder 全文
evidence/ac1-playwright.log     # e2e 输出
evidence/ac1-screenshot.png      # 失败时的截图（成功可省）
git rev-parse HEAD > evidence/ac1-head.txt
```

> 注意：e2e 可能会往 `docs/` 下写截图目录。跑完 `git status` 看一眼，把不该提交的还原掉——这条已写在 `AGENTS.md` §7。

---

### 1.4 本轮实测结果（2026-12-04 05:41–05:44，执行者：Agent）

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 构建 | `npm run build` | **exit 0**（本机 `evidence/ac1-build.log`；`*.log` 被 `.gitignore` 排除，不入库） |
| 打包 | `npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs` | **exit 0**，产物 `out-ci/win-unpacked/MUXI.exe`（本机 `evidence/ac1-builder.log`；同上不入库） |
| 环境清理 | `env -u ELECTRON_RUN_AS_NODE -u WORKBUDDY_AI_ELECTRON_BIN` | 已清（未出现 `bad option: --remote-debugging-port=0`） |
| 打包态 e2e | `MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts` | **exit 0，5 passed（16.8s）**（本机 `evidence/ac1-playwright.log`；摘要已抄进报告 §5，入库的是摘要） |

通过的 5 个用例（原文照抄 Playwright 输出）：

1. `opens the independent Agent Workbench and its production/developer roles`（3.7s）
2. `agent workbench exposes tool metrics in the detail drawer`（3.2s）
3. `trusts the packaged renderer and rejects foreign pages`（2.0s）
4. `blocks main-window navigation to an untrusted URL`（2.6s）
5. `persists encrypted provider keys and model roles across restarts`（4.4s）

环境：HEAD `12f9f909282a5ae6e73ee22f7b290f1f1a209617`、node `v24.21.0`、capcut-cli `0.36.0`、ffmpeg `9.0.1-essentials`（`evidence/ac1-env.txt`）。

**AC-1 判定：PASS**。注意这只证明「打包后的 Electron 里，预加载脚本与 IPC 在白名单/信任边界下按预期工作」，**不**证明 CEP 面板在真机剪映上的行为——那是 AC-2。
## 2. AC-2 真机剪映交付（草稿能不能在剪映里打开）

为什么必须有这一步：草稿库路径、剪映版本探测、`root_meta_info.json` 备份、加密判定，这些在 CI 里全被 fake 掉。**这是整个产品的主交付链路**。


### 2.0 环境前置（2026-12-04 06:20 实测，**先看这一节再动手**）

本机草稿库 `%LOCALAPPDATA%\JianyingPro\User Data\Projects\com.lveditor.draft` 的实测结果：

| 项 | 实测 |
| --- | --- |
| 库里工程数 | 6 |
| 可读 | 3 个，**全部是剪映 11.8.0**，`support.write_guard = refuse` |
| 不可读 | 3 个（`capcut version` 非 0，加密或结构不认） |
| 5.9.x 种子工程 | **0 个** |

适配器（`src/main/workflows/short-drama-batch/jianying-adapter.ts`）的硬要求：库中**所有**工程可读、`app_source === "lv"`、模板工程必须是 **5.9.x**、`write_guard !== "refuse"`。三项全不满足 → **当前机器上真机剪映交付一定被拦**。

所以 AC-2 现在有两种走法：

1. **准备一个 5.9.x 环境**（虚拟机/另一台机器装剪映 5.9.x，建一个空工程并导出一次，让它出现在草稿库里），再按 §2.1 走。这时预检的 `draft_library` 会转绿。
2. **只验到「预检准确拦下」**：点预检应看到红项「草稿库不合格：… 库里没有 5.9.x 种子工程 …」。这证明我们把环境问题说清楚了，但**不能**算 AC-2 PASS。

无论哪种走法，请把预检截图留在 `evidence/`。
### 2.1 在应用里走一遍

1. 启动应用（`npm run dev` 或 `out-ci/win-unpacked/MUXI.exe`），新建项目，指向素材目录。
2. 跑完扫描与内容分析（能看到素材卡片与时长）。
3. 进「整组策划」，生成一个批次（建议：3 条、120–300 秒），对至少一条方案**点批准**。
4. 打开「导出」页，找到「双交付 CEP」面板：
   - 顶部「开一条新线（从方案生成）」→ 选批次 → 选方案 → **生成 CEP**。
   - 计划表出现一行，状态 `validated`，版本 `v1`。
5. 点该行的 **预检**：
   - 期望：七项（`plan_state` / `sources_present` / `mp4_output_writable` / `disk_space` / `drafts_dir` / `draft_library` / `capcut_cli`）全绿或仅提醒。`draft_library` 不合格会直接告诉你库里几个工程不可读、几个不是 5.9.x。
   - 若 `drafts_dir` 红：说明剪映草稿库路径探测失败（先把剪映打开一次再试）。
6. 点 **开始交付**（默认两个目标）。
7. 观察双卡进度条：`queued → running(rendering/drafting) → verifying → succeeded`。单次 tick 只推一件，两件都完成通常需要 5–30 秒（取决于素材）。
8. 点剪映卡的 **打开草稿**。

### 2.2 在剪映里确认

| 检查 | 期望 | 失败说明什么 |
| --- | --- | --- |
| 草稿出现在列表里 | 名字形如 `muxi_<variantId>_v1` | 草稿没写进库，或库路径不对 |
| 能双击打开、时间线有画面 | 主轨有多段视频 | `Timelines/<UUID>/draft_content.json` 的 `content.id` 与目录 UUID 不一致 |
| 轨序 | 主视频轨在最下、`MUXI 片尾` 在其上、`MUXI 模板` 最上 | 轨序写反（`jianying-adapter.ts` 的 track 顺序） |
| 总时长 | 等于面板显示的「期望时长」±1 秒 | 段时长换算或安全余量问题 |
| 片尾 | 末尾独立轨，约 4.5 秒 | `outro` 没有独立成轨 |
| 模板 | 覆盖全片（不只是片头） | 模板段没有铺满 `totalMs` |

> 剪映 11.x 会**加密** `draft_content.json` / `draft_meta_info.json`。所以这里只做**结构级**验收：能不能打开、轨序、时长、片尾、模板。**不要**尝试读加密文件的内容，也不要原地改写草稿。

### 2.3 证据保存

```
evidence/ac2-draft-path.txt      # 面板「打开草稿」后资源管理器地址栏里的完整路径
evidence/ac2-sidecar.json        # 草稿目录下 .muxi-workflow.json 的全文（这是唯一可读的结构证据）
evidence/ac2-timeline-tree.txt   # 草稿目录的目录树（dir /s /b 或 tree /f）
evidence/ac2-screenshot.png      # 剪映里时间线的截图（能看到三条轨）
evidence/ac2-diagnostics.json    # 若失败：面板「诊断包」导出的 JSON
```

侧车文件是判断「我们以为写了什么」与「剪映实际打开了什么」的唯一桥梁：`schemaVersion` 应为 `2`、`status` 应为 `ready`、`timelines[].durationUs` 应与面板时长一致、`capcutCliVersion` 应为 `0.36.0`。

---

## 3. AC-3 真 MP4 帧级比对（交付物是不是「同一部片」）

为什么必须有这一步：A 类检查里的段序在真机上是 `sequenceSource: "spec"`（端口回显 CEP 段序，不是从产物解复用出来的），所以它只能证明「我们按这个顺序喂了素材」，不能证明「成片是这个顺序」。这条验收补的正是这个缺口。

### 3.1 取到成片

面板 MP4 卡成功后点 **打开成片**，记下路径（形如 `<项目根>/renders/delivery/<planId>/cep-<job8>.mp4`）。

### 3.2 三条命令（把输出贴回来）

```bash
# 时长与流信息（对比面板的「期望时长」）
ffprobe -v error -show_entries format=duration,size:stream=codec_name,width,height,r_frame_rate,nb_frames \
  -of json "PATH_TO_MP4"

# 实际帧数（nb_frames 有时是估算值，这个才是数出来的）
ffprobe -v error -count_frames -select_streams v:0 \
  -show_entries stream=nb_read_frames -of csv=p=0 "PATH_TO_MP4"

# 黑场检测（段边界不应出现超过 2 帧的黑场）
ffmpeg -hide_banner -i "PATH_TO_MP4" -vf "blackdetect=d=0.05:pix_th=0.10" -an -f null - 2>&1 | grep blackdetect
```

### 3.3 判定标准

| 项 | 期望 | 说明 |
| --- | --- | --- |
| `format.duration` | 与面板期望时长差 ≤ `toleranceMs(n=3)` = 138 ms | 超过即 FAIL，附平均值 |
| `r_frame_rate` | 与 CEP 的 `fpsNum/fpsDen` 一致（如 `30000/1001`） | 不一致说明端口丢了这个参数 |
| `nb_read_frames` | 约等于 `round(duration_ms × fps / 1000)`，误差 ≤ 2 帧 | 差得多说明有丢帧或 concat 拼接错位 |
| `blackdetect` | 只在**硬切**段边界出现 ≤ 0.1 s 的黑场；`continuous` 段边界**不应**出现 | 出现即说明段间多切/少切，直接对应 CEP 的 `continuity` 字段 |
| 画面顺序 | 随机抽 3 个段边界前后各 1 秒截图，与 CEP 的 `assetId + srcInMs` 对得上 | 这是唯一能证明「顺序真的是这个顺序」的方法 |

### 3.4 证据保存

```
evidence/ac3-ffprobe-format.json
evidence/ac3-ffprobe-frames.txt
evidence/ac3-blackdetect.log
evidence/ac3-boundary-<n>.png    # 段边界截图，命名带毫秒
evidence/ac3-plan.json           # 这一版的 CEP（面板上「对比上一版」旁边的 planId 对应 spec）
```

---

## 4. 失败时的第一动作（按错误码查，不要猜）

面板与诊断包里的 `error_code` 是唯一的起点。下表是「看到这个码，先做什么」，不要越级排查。

<!-- BEGIN ERROR TABLE (generated by tests/checklist-error-table.test.ts) -->

| 错误码 | 含义 | 第一动作 |
| --- | --- | --- |
| `spec_invalid` | 编辑方案不合法 | 重新生成 CEP，或回到编排里修正片段（绝对路径、越界时间码都会被拒）。 |
| `unsupported_schema` | 方案版本过新 | 当前客户端读不了这份 CEP，升级后再试。 |
| `source_missing` | 素材不见了 | 重新导入或重新探测素材后再开始交付。 |
| `source_hash_mismatch` | 素材指纹不一致 | 素材被替换或改写过，重新探测生成新的指纹。 |
| `budget_exceeded` | 超出预算上限 | 素材体积或成片体积超过上限，减少片段或换更短的素材。 |
| `ffmpeg_exit` | 渲染中断 | FFmpeg 非零退出，通常是磁盘或素材读取问题；可以直接重试。 |
| `io_transient` | 磁盘读写抖动 | 临时性 IO 失败，重试即可。 |
| `disk_full` | 磁盘空间不足 | 清理磁盘后再重试（不会自动清理你的素材）。 |
| `capcut_spawn_failed` | 剪映命令行启动失败 | 确认剪映已安装、capcut-cli 版本可用；可以重试。 |
| `capcut_lint_failed` | 草稿自查未通过 | 草稿结构不符合剪映要求，重试会重新生成；持续失败请导出诊断包。 |
| `capcut_structure_failed` | 草稿结构与我们算的不一致 | 生成的草稿轨/时间线与计划不符，重试不会改变结果；先看失败详情里的差集，再报缺陷。 |
| `stale_reclaim_list` | 清理清单已失效 | 确认之后清单又变了（有新产物落盘或已有任务引用），为免删错，这次一项都没删。请重新扫描可清理项再确认。 |
| `capcut_unsupported_library` | 剪映草稿库不可用于写入 | 库里没有可读的剪映 5.9.x 工程、或存在加密/不可读工程时，原生导出会被守卫整体拦下。移走 11.x 加密工程或换一个草稿库后重试。 |
| `recovered_interrupted` | 上次被中断 | 应用重启后自动续跑过，若仍失败请重试。 |
| `qa_failed` | 交付后校验未通过 | 成片或草稿与方案不一致，重试会重新生成（计入重试次数）。 |
| `qa_timeout` | 校验超时 | 校验阶段没在预期时间内完成，可以重试。 |
| `locked_plan_immutable` | 方案已锁定 | 已锁定的方案不能再被取代，请新建版本。 |
| `not_retryable` | 该错误不可重试 | 需要先修正输入，再重新开始交付。 |
| `attempts_exhausted` | 重试次数用尽 | 用「重新生成」重建一次任务（会重置重试计数）。 |
| `plan_not_found` | 方案不存在 | 刷新列表后重新选择。 |
| `delivery_not_found` | 交付任务不存在 | 刷新列表后重新选择。 |
| `invalid_state` | 当前状态不允许该操作 | 刷新后按当前状态选择操作。 |
| `invalid_input` | 参数不合法 | 这是界面与后端契约不一致，请刷新页面；持续出现请反馈。 |
| `preflight_failed` | 交付前预检没通过 | 按预检列表修掉标红项（素材、输出目录、草稿库、磁盘余量）再开始；重试不会绕过预检。 |
| `preflight_needs_ack` | 预检有提醒，需要你确认 | 预检只给了提醒（例如磁盘余量偏紧）。确认无误后可继续，但不会自动放行。 |
| `preflight_stale` | 预检结论已过期 | 这份预检对应的是别的版本或没覆盖要交付的目标；重跑一次预检再开始（重试不会绕过）。 |
| `job_version_drift` | 这条任务跑的是旧版本内容 | 重试只会把过时内容再验一遍；用「用当前版本重做」生成当前内容的成片。 |
| `project_missing` | 项目不存在 | 重新打开项目。 |
| `draft_name_invalid` | 草稿名不合法 | 剪映要求 6–80 位字母数字或下划线连字符，改一下命名模板。 |
| `internal_error` | 内部错误 | 未预期的异常，已记入日志；可以重试，持续出现请反馈。 |

<!-- END ERROR TABLE -->

---

## 5. 回填格式（你填完发我，我照着改 SPEC 与代码）

```markdown
### AC-1 打包态 e2e — PASS | FAIL | BLOCKED | NOT RUN
- 命令：
- 输出摘要：
- 证据文件：
- 备注：

### AC-2 真机剪映交付 — PASS | FAIL | BLOCKED | NOT RUN

> 若本机仍是「11.8.0 + write_guard=refuse + 无 5.9 种子」，如实填 **BLOCKED**，理由写：「适配器锁定 5.9.x 模板，本机库只有 11.8 加密草稿」。
- 草稿名 / 路径：
- 轨序 / 时长 / 片尾 / 模板：
- 侧车要点（schemaVersion, status, capcutCliVersion）：
- 证据文件：

### AC-3 真 MP4 帧级比对 — PASS | FAIL | BLOCKED | NOT RUN
- 成片路径：
- duration / frames / fps：
- blackdetect 命中处：
- 边界截图核对结果：
- 证据文件：
```

---

## 6. 我不做但你可能想知道的

- **不**自动清理 `out-ci/`：13 个 `out-*/` 目录是历次打包产物，属于本机状态，不进版本控制也不删。
- **不**碰你真实的 MUXI 用户库：所有测试用临时 `userData` 与临时 SQLite；真机验收用的是你自己的库，这一步只能你操作。
- **不**在验收中调用付费模型：需要模型输出的路径都走替身。
