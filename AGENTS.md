# AGENTS.md — MUXI 项目长期开发规则

本文件是 **MUXI 应用源码仓库**（`jfxb666/muxi-v3`）根目录的长期规则入口，Agent 每次任务开始时自动读取。
它只写**长期不变的规则**：定位、原则、安全边界、验证方式、状态词表。**进度、里程碑、测试数量、分支与 HEAD 都不写在这里**——那些属于 `docs/product/` 的滚动台账与 `docs/acceptance/` 的验收证据，而且必须带测量日期。

> 2026-11-28 文档治理（SPEC-02）后重写。旧版三处错误已删除：① 产品决策清单指向的 `05_产品与技术PRD` / `06_…` / `07_…` / `08_…` 四个目录在仓库中**不存在**；② "本交付包是产品文档包，不是应用源代码仓库"——本仓库就是应用源码；③ 核心链路写成"渲染 → QA → 导出"，与"交付剪映草稿"的产品边界冲突。

## 1. 项目定位与交付边界

MUXI 是 Local-first 的 AI 短剧视频生产桌面软件（Electron + React + SQLite + FFmpeg）。主链路：

素材导入 → 媒体探测 → 内容分析（含最多 8 张压缩关键帧视觉证据）→ 剧情知识图谱（实体/事件/关系/线索）→ 候选与人审 → 整组策划（批次、变体、钩子/结尾复用上限）→ **CEP 与双交付**（**主交付 = 剪映草稿**，含 `capcut-cli` 生成 + 多时间线装配 + 模板/片尾轨道；**一等交付物 = 一致性校验过关的 MP4 成片**）→ 用户在剪映里微调或直接使用已过 QA 的 MP4 交付。

- **主交付是剪映草稿，经 CEP 一致性 QA 的 MP4 同为一等交付物（2026-12-06 MVP 拍板定案，对齐 SPEC-10 Q-02）。** 不允许未经校验的粗糙渲染冒充交付完成。
- 本地优先：原始素材、工程、草稿默认不出本机；只有压缩关键帧等少量字段在用户明确授权后可上云。
- 能力判断只看当前分支代码与实测，不看文档里的历史数字。

## 2. 文档责任源（冲突时以本表为准）

| 事实类型 | 唯一责任源 |
| --- | --- |
| 长期规则、安全边界、验证方式 | 本文件 `AGENTS.md` |
| 产品范围与任务池 | `docs/product/MUXI_IMPLEMENTATION_GAP_AND_TASKS.md` |
| 滚动计划与里程碑状态 | `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` |
| 双模式 UX 规范 | `docs/product/MUXI_DUAL_MODE_UX_SPEC.md` |
| 工程硬约束（契约、事务、产物寻址） | `docs/CHATGPT_DEVELOPMENT_HANDBOOK.md` |
| 单任务 SPEC（一个任务一个文件） | `docs/Spec/<TASK-ID>-<short-name>.md` |
| 验收证据（报告 + 原始日志） | `docs/acceptance/<日期>-<任务或版本>/` |
| 本地 Agent 提示词（按日期保留旧版） | `docs/agent/` |
| 剪映/capcut 相关实测记录 | `docs/jianying-*.md`、`docs/acceptance/…/logs/` |

规则：
- 同一事实**只允许有一个责任源**，其他位置只能链接，不得复制一份平行描述。
- 新增文档前先搜：已有责任源能承载就改它，不要再建第三个同主题目录。
- 文档里出现的分支名、HEAD、测试数量、行号都必须带**测量日期**；无法实时核实的写成"以 `git rev-parse HEAD` / `npm test` 实测为准"。
- 文档冲突时不要自行猜测：列出冲突、影响、建议，等产品负责人确认。

## 3. 工程原则

- 优先真实功能，不允许静态数据或 Mock 冒充业务完成。
- 优先小步修改，不做无关重构。
- UI 只负责展示和交互；业务逻辑放在 Application Service。
- AI 负责分析和建议；确定性业务服务负责校验和执行。
- 媒体处理通过封装后的 FFmpeg/FFprobe 服务完成。
- 任务必须有状态、进度、日志、错误和可恢复策略。
- 数据库 schema 变更必须有 migration，**只许追加新版本，不许改旧 migration**。
- 重要逻辑必须有测试；判"完成"以实测输出为准。

## 4. Electron 安全

- `contextIsolation: true`、`nodeIntegration: false`。
- Renderer 不直接访问 Node.js、文件系统、数据库或密钥。
- Preload 只暴露窄范围、参数校验的 API；IPC 参数和返回值都要 zod 校验。
- 不执行模型生成的任意 shell 命令。Agent 工作台的开发者 runner 是 **workspace 作用域 + 命令白名单**，**不是操作系统级沙箱**，UI 与文档都必须如实这么写，不得暗示它是沙箱。
- 启动子进程优先用参数数组，避免 shell 字符串拼接。

## 5. 隐私与 API

- 原始视频、音频、完整工程和导出视频默认留在本地。
- 每次云端请求应明确发送字段、用途和用户授权。
- API Key 不得出现在前端包、日志、错误报告或 Git。
- Provider 通过 Adapter 隔离，模型输出必须 Schema 校验。
- AI 的剧情/高光结论应尽量关联素材 ID、时间码和证据。

## 6. 媒体、任务与剪映交付

- 不允许伪造渲染进度或成功状态。
- 记录 FFmpeg 退出码、错误输出和输出文件检查结果。
- 任务执行不能阻塞 UI；对取消、失败、重试、应用重启恢复制定明确状态规则。
- 不应未经用户确认删除原始素材。
- 输出视频必须执行基础可解码性和媒体属性检查。
- 剪映草稿：写入真实草稿库前必须备份 `root_meta_info.json`；剪映 11.x 会**加密** `draft_content.json` / `draft_meta_info.json`，加密后的草稿不能被原地改写，只能新建；草稿目录名与 `Timelines/<UUID>/draft_content.json` 的 `content.id` 必须与目录 UUID 一致。

## 7. 本地验证（唯一可信的完成标准）

在仓库根目录执行，顺序固定：

```bash
npm run typecheck        # tsc -b --noEmit，已覆盖 src + tests + e2e
npm test                 # vitest run，测试自行创建临时 userData/DB
npm run build            # vite build
npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs   # 产物在 out-ci/
unset ELECTRON_RUN_AS_NODE WORKBUDDY_AI_ELECTRON_BIN   # 必做，否则 MUXI.exe 被当纯 Node 运行
MUXI_PACKAGED_DIR=out-ci npx playwright test e2e/packaged-ipc.spec.ts
```

- **任何测试都必须用临时 `userData` 与临时 SQLite**，禁止对真实用户库跑破坏性用例；e2e 统一用 `MUXI_USER_DATA_DIR` + `mkdtemp`。
- 不做真实付费模型调用；需要模型输出的用例一律走替身。
- `ELECTRON_RUN_AS_NODE=1` 会让 `electron.launch` 报 `bad option: --remote-debugging-port=0`（exit 9），这是环境问题，不是打包缺陷。
- e2e 会把截图写进 `docs/**-screenshots/` 等受版本控制目录，跑完记得 `git status` 并复原（改造方向：输出重定向到 `test-results/`）。

## 8. 状态词表（报告里只允许这四个）

| 词 | 含义 |
| --- | --- |
| `PASS` | 有本轮实测输出/日志，且结果符合预期 |
| `FAIL` | 有本轮实测输出，结果不符合预期 |
| `BLOCKED` | 环境或权限导致无法执行，需写明卡在哪一步 |
| `NOT RUN` | 本轮没有执行，禁止用"应该没问题"替代 |

禁止：把 CI 结论写成实测、把 Spike 可行写成生产已交付、把"代码存在"写成"功能可用"、把 `NOT RUN` 写成 `PASS`。

## 9. 每次任务的流程

1. 读相关文档与代码，先核对事实再动手。
2. 说明目标、要改的文件、依赖、风险、验收方式。
3. 限定范围实现，一次只做一个 SPEC。
4. 按 §7 执行验证，保存日志。
5. 如实报告实测结果，未跑的写 `NOT RUN`。
6. 更新责任源文档与本任务的 SPEC/验收报告。
7. 建议一个最合理的下一步，等确认再继续。

## 10. 禁止事项

- 未经确认大规模重构或删除文件。
- 用占位数据宣称功能完成。
- 隐藏错误或吞掉异常。
- 将 API Key 硬编码进源码。
- 让 Agent 越过权限直接操作任意文件或命令。
- 未经用户确认覆盖已有项目数据、清理工作区或改动 `main` 分支。
- 自行提交、推送、合并 PR、force-push、rebase、`git clean`。
