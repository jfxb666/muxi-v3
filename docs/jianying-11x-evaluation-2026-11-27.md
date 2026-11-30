# 剪映 11.x 支持路线评估（2026-11-27）

范围：MUXI 原生剪映草稿导出是否能支持剪映 6.0 及以上（含本机安装的 11.8.0）。
性质：**评估与技术验证**，不含实现，不改产品口径。

## 1. 结论摘要

- 现状路线（明文 5.9.x 草稿）在 6.0+ 上**不可用**：6.0 起剪映把 `draft_content.json` 存成 AES 密文。
- 但"加密"只阻断**读**已有草稿，不阻断**写**新草稿：已有实测报告表明工具写的明文草稿能被 9.0.0（Windows）与 11.4.0（macOS）打开并由应用自行升级为密文。
- 因此 11.x 路线是**值得做技术验证的**，关键差异是产物布局（info-primary：主文件 `draft_info.json`）与写入守卫（6.0+ 需 `--force-write`），而不是解密。
- 未验证项集中在"11.8.0 Windows 是否同样接受明文写入"，这必须在真实机器上由应用打开一次才能定论。

## 2. 本机实测证据（2026-11-27）

| 项 | 证据 |
|---|---|
| 本机剪映版本 | `%LOCALAPPDATA%\\JianyingPro\\Apps` 下存在 11.8.0.14716 / 11.8.0.14730 / 11.8.0.14778 |
| 真实工程根文档 | `当你抬头时第一季\\draft_content.json` 7824 字节，`capcut decrypt` 返回 `{"encrypted":true,"size":7824,"reason":"File does not start with '{' ... JianYing 6.0+ AES-encrypted payload"}` |
| 真实工程布局 | 根目录有 `Timelines/`、`timeline_layout.json`、`draft_meta_info.json`、`template-2.tmp`；无 `draft_info.json` |
| 多时间线确实存在 | `Timelines/` 下 10 个时间线目录 + `project.json`；`timeline_layout.json` 含 `activeTimeline` 与 `dockItems[{dockIndex,ratio,timelineIds}]` |
| 嵌套文档 | 每个 `Timelines/<uuid>/draft_content.json` 约 7.8 KB，同样为密文（`template-2.tmp` 并存） |
| capcut-cli 读取结果 | `capcut version <该工程>` → `No draft found ... none contained a readable timeline`；即 CLI 侧读不到，属版本代际而非解码缺陷 |

## 3. 上游（capcut-cli 0.36.0）的已知事实

来源：`node_modules/capcut-cli/docs/version-support.md`、`docs/jianying-encryption.md`、`compile --help`。

- 决策：**检测不破解**（`capcut decrypt` 只报告，不输出明文），理由是法律姿态与算法随版本漂移。
- 6.0+ 写入守卫：`write_guard` 对 6.0+ 的改写默认 refuse，需要 `--force-write` 才落盘；因此实现前必须能接受这一开关。
- 9.0.0（Windows）：工具写的明文 primary 在应用打开时被接受、可编辑，**关闭后应用把 legacy mirrors 加密**；该证据已作为 `test/fixtures/jianying-9-0-0-windows/` 提交上游。
- 11.4.0（macOS）：工具写的明文 `draft_info.json` 被打开、就地升级为密文，并由应用补齐 `Timelines/` 与封面；该构建上主文件名是 `draft_info.json`，写 `draft_content.json` 会得到"草稿内容已损坏"。
- 冲突证据：9.0.0 Windows 上应用自建工程是明文 `draft_content.json` 且无 `draft_info.json`，说明"6.0 起主文件改名"并非所有构建一致 → 主文件名必须按构建探测，不能假设。
- `compile` 没有"输出 info-primary"的显式开关：产物布局由 `--template` 种子决定，种子是 info-primary 就写 info-primary。

## 4. 路线选项

| 方案 | 做法 | 工作量 | 风险 | 结论 |
|---|---|---|---|---|
| A 维持现状 | 只支持明文 5.9.x | 0 | 用户的真实机器（11.8）完全用不了 | 不可作为交付目标 |
| B info-primary 新路线 | 产物改为 `draft_info.json` 主文件，`Timelines/` 交给应用生成；6.0+ 走 `--force-write`；按探测到的应用版本切换布局 | M（适配器 + 校验器 + sidecar + 测试，约 1–2 天） | 11.8 Windows 未验证；应用首次打开会改写我们写的文件 | **推荐先验证，再决定实现** |
| C 应用内 UI 自动化导入 | 驱动剪映界面导入 OTIO/工程包 | L | 脆弱、需要 UI 自动化、违背本地确定性 | 不推荐 |
| D 放弃草稿改 MP4 + 工程包 | 只交付 MP4/工程包由用户手动导入 | L | 偏离"输出剪映草稿"的产品目标 | 需产品另议 |

## 3.5 本轮 CLI 侧实测（2026-11-27，临时目录，已清理）

目的：确认"能不能用 capcut-cli 直接产出 info-primary 草稿"，避免把 CLI 能力缺口误判成需要自写 JSON。

- 造种子：取 `node_modules/capcut-cli/templates/_init/draft_info.json`，置 `tracks=[]`、`duration=0`、清空 `materials` 下所有数组、`platform={app_source:"lv",app_version:"11.8.0",os:"windows"}`，**目录里只放这一个文件**（不放 `draft_content.json`）。
- 结果 1（不加 `--force-write`）：`compile` 被拒绝，原文
  `{"error":"refused [version-boundary]: JianYing 11.8.0 is known-broken (>= 6.0: encrypted draft_content.json era — see \`capcut decrypt\`). A plaintext write may be ignored or shown as corrupted (\"内容已损坏\") by the app. ... If this project opens fine in your app, run \`capcut fixture <project> --out <dir>\` ... or pass --force-write to write anyway."}`
- 结果 2（加 `--force-write`）：`{"ok":true,"file_path":"...\\MUXI-SPIKE-11x\\draft_info.json","tracks":1,"segments":2,"duration_us":4000000,"warnings":[],"template":{"source":"path","app_version":"11.8.0"}}`。产物 = `draft_info.json`（primary）+ `draft_info.json.bak` + `draft_meta_info.json`(+.bak) + `assets/video/*` + `.capcut-cli-history`；**没有 `draft_content.json`，也没有 `Timelines/`**。
- 结果 3（种子标 5.9.0 但库里有 11.8.0 工程）：写入成功但带警告——"Template declares CapCut 5.9.0, but this drafts folder holds projects from 11.8.0 (issues #67, #111) ... may list the new draft with a 00:00 duration and then refuse to open it"。→ 种子版本标记必须与草稿库现有工程一致（本机应为 11.8.0）。
- 结论：**info-primary 产物不需要自写 JSON，只需"只含 draft_info.json 的种子" + `--force-write`**；CLI 唯一未覆盖的是 `Timelines/`（6.0+ 由应用在打开时自建，与上游记录一致）。

## 3.6 真机投放（2026-11-27，已在真实草稿库执行，用户授权）

- 位置：`C:\\Users\\Administrator\\AppData\\Local\\JianyingPro\\User Data\\Projects\\com.lveditor.draft\\MUXI-SPIKE-11x-20261127035703`（新建目录，未触碰既有工程 `当你抬头时第一季`）。
- 索引已备份：`root_meta_info.json` 194,496 字节副本存于仓库外的临时目录；索引条目由 138 条变为 139 条，**新增的只有本探针这一条，无任何条目被删除或改写**（逐条按 `draft_fold_path` 比对）。
- 投放后立刻出现的现象（重要）：**剪映 11.8 正在运行**，它自行扫描到该目录并写入了自己的 `draft_meta_info.json`（2,787 字节，含 `pippit_*`、`tm_draft_*` 等应用侧字段与 `draft_materials[0].value[0].file_Path = "./assets/video/muxi-spike-a.mp4"`、`duration = 3000000`），并用应用自己的 UUID 风格 `draft_id = 359750CB-8E1E-4d26-90A9-E4D39473C3E4` 追加了索引条目；而我们写入的 `draft_info.json` 里 `id` 仍是 `bfdf8c30-1afe-4e8f-817f-bab9e3b30eb1`。→ **应用接受了这份明文 info-primary 草稿并主动纳管**（至少到"入列表 + 读素材"这一步）。
- `capcut register --apply` 被应用占用挡下（原文 `JianyingPro.exe is running. Close the editor before repairing this draft's registration...`），因此索引条目不是 CLI 写的，进一步佐证上一条的归属判断。
- CLI 侧对该草稿的自检：`version` → `app_version 11.8.0`、`support.status known-broken`；`lint --no-probe` → `{"errors":0,"warnings":0,"info":1}`，唯一 info 为 `template-unverified-store`（"…whether this JianYing build opens the draft is unverified"）。
- 尚未完成：**在剪映里实际打开并观察时间线**。这是唯一剩下的判定点。

## 5. 验证方案（需要用户在真机配合一次）

1. **在真实草稿库直接生成**（不能先在别处生成再复制：`assets/` 内的素材引用写的是绝对路径，复制后指向旧位置）。步骤：备份 `root_meta_info.json` → 在 `com.lveditor.draft` 下新建 `MUXI-SPIKE-11x-<时间戳>` 目录并用 `compile --force-write` 直写该路径（种子用 11.8.0 标记）→ `capcut register <dir> --apply --materials --drafts <草稿库>` 把条目写进索引，让剪映列表能看到。
2. 用户打开剪映 11.8，观察：草稿是否出现在列表、时长是否显示为 00:00、能否打开、是否有"内容已损坏/异常路径"、时间线是否可见、关闭后目录里是否出现 `Timelines/` 与密文 `draft_content.json`。
3. 记录结果：接受 → 方案 B 进入实现，并按上游建议跑 `capcut fixture` 生成脱敏包反馈上游；被拒绝 → 回落到 A（产品文档写明 6.0+ 不支持）或转 D 由产品决策。
4. 无论结果如何，测试目录与 `root_meta_info.json` 条目都可整体回滚（已备份）。

判定标准：以真实应用打开结果为准，不以 JSON 结构或 CLI 自检为准。

## 6. 若方案 B 通过，实现要点（预置，不在本轮做）

- 布局探测：读草稿库中可读工程的 primary 文件名（`draft_info.json` vs `draft_content.json`）与应用版本，二者共同决定产物布局；两者都不确定时拒绝写入并给出明确错误，不猜。
- `Timelines/` 不自造：应用会在打开时自建；我们只在应用已建好镜像的工程上做增量。
- 写入守卫：仅在检测到 6.0+ 且用户显式接受时加 `--force-write`，并在产物里记录该决策，避免静默绕过。
- 验收门槛不变：真实剪映桌面打开/编辑/保存/重开记录，缺一不得宣称已支持。
