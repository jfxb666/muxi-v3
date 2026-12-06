# MUXI v0.6.4 代码复核与本地 Agent 验收任务书

> 复核对象：`jfxb666/muxi-v3`  
> 分支：`feat/agent-workbench-v0.3`  
> 本次复核基准 HEAD：`9aa702ce06b365ce34f4439df0cd23d6a4ce91be`  
> PR：[#3](https://github.com/jfxb666/muxi-v3/pull/3)（保持 Draft，不要合并）  
> 复核范围：v0.6.3 maintenance + v0.6.4 Workflow Maintenance Center  
> 复核方式：GitHub 当前分支源码、迁移、IPC/Preload、Renderer、测试和文档静态检查。没有在 Windows 本机运行 TypeScript、Vitest、build 或 Electron。

---

## 1. 当前复核结论

**结论：v0.6.4 已有可用的第一版结构，但不能视为验收完成。先让本地 Agent 做静态/动态验证并修复下面列出的风险，再决定是否进入 v0.7。**

已核对的主要文件：

- `src/main/workflows/artifact-lock.ts`
- `src/main/workflows/artifact-store.ts`
- `src/main/workflows/maintenance.ts`
- `src/main/workflows/workflow-service.ts`
- `src/main/workflows/contracts.ts`
- `src/main/ipc/register-ipc.ts`
- `src/preload/index.ts`
- `src/renderer/src/pages/AgentPage.tsx`
- `src/renderer/src/types/global.d.ts`
- `src/main/database/migrations.ts`
- `tests/workflow-artifact-lock.test.ts`
- `tests/workflow-maintenance.test.ts`
- `docs/agent-workbench-v0.6.4.md`

### 已确认的实现

1. Artifact Store 的对象目录为 `userData/artifacts/workflows/objects/<sha-prefix>/<sha>.artifact`，与 GC 扫描目录一致。
2. SQLite v12 建立 workflow_runs / workflow_stages / workflow_artifacts / workflow_events；v14 为 artifacts 增加 stage_config_hash、producer_version、size_bytes、verified_at，并增加唯一键和缓存查询索引。维护 SQL 使用的列名与迁移表结构相符。
3. `writeWorkflowArtifact` / `importWorkflowArtifact` 在临时文件写完后进入共享 mutex，再进行对象 promote 和数据库引用 upsert。
4. `findReusableWorkflowArtifact` 在共享 mutex 内完成候选查找、文件 hash/size 验证和跨 run 引用写入。
5. GC 默认 dry-run；只扫描符合 SHA-256 文件名和两位前缀的对象；检查全局 workflow_artifacts 引用；忽略 mtime 小于 24 小时的文件；删除前再次查询数据库引用。
6. 维护接口已接入 IPC、Preload 和 renderer global 类型；IPC 对项目 ID、失效参数和破坏性 GC confirm 参数做了校验。
7. Agent 页面已显示阶段状态、尝试次数、耗时、依赖、错误、验证检查、产物 URI/hash/来源指纹和 GC 预览。
8. 阶段失效会计算被选阶段及其传递下游，删除这些阶段的 artifact 引用、清空验证和运行时间字段、保留 attempt，并追加审计事件。只要同一 run 有阶段处于 running 就拒绝失效。
9. 当前没有短剧执行器，也没有真正的 workflow dispatcher 自动接管失效后排队的阶段。UI 将按钮文案改为“重置并排队”，这个表述比“立即重新执行”准确。

### 仍需本地 Agent 重点处理的风险

以下是静态复核发现的改进点或尚未被测试覆盖的风险，不代表已经在用户机器上复现。

| 优先级 | 文件/区域 | 发现 | 要求 |
|---|---|---|---|
| P1 | `AgentPage.tsx` GC 确认流程 | 用户看到的是上一次 dry-run 结果；确认时后端会重新扫描并删除。如果预览后有旧对象变成 orphan，实际删除集合可能大于用户确认的集合。 | 删除前重新 dry-run；若 count/bytes/候选集合变化，更新预览并要求再次确认。更好方案是后端返回 preview token / candidate digest，执行时验证 token 未过期且候选集一致。 |
| P1 | `tests/workflow-artifact-lock.test.ts` | 当前测试只对 mutex helper 连续调用两次，证明 helper 串行，不证明 Artifact Store 的 commit/cache reuse/GC 三条真实路径都使用了它，也不覆盖 SQLite 与文件系统交错。 | 增加临时 userData + 临时 SQLite 的集成测试，实际调用 import/write、findReusable、GC。 |
| P1 | `maintenance.ts` / GC 集成测试 | 24 小时保留期、共享对象引用、dry-run 无删除、删除后字节数等都没有真实文件系统测试。 | 覆盖共享 SHA 被另一个 run 引用时不能删；失效一个 run 不影响另一个 run；旧 orphan 可删；新 orphan 不可删；GC 和 cache reuse 并发时不能删掉新引用对象。 |
| P1 | `AgentPage.tsx` 缓存指标 | “复用占比”是 `cacheReuseCount / artifactCount`，不是严格意义上的 cache hit rate（没有统计 misses / lookup 次数）。 | 暂时改名为“已复用产物占比”，并在文档说明；若需要真正命中率，另加 lookup hit/miss telemetry，不能用现有数据冒充。 |
| P2 | `AgentPage.tsx` 阶段耗时 | running 阶段耗时使用 Date.now()，但维护数据没有定时刷新，显示值可能停留在首次渲染时。 | 增加轻量时钟 tick 或合理刷新机制；不要每秒重新请求整个数据库。 |
| P2 | `maintenance.ts` / `workflow-service.ts` | 失效检查 running 状态在 BEGIN IMMEDIATE 之前读取。Electron 单主进程的同步 IPC 路径通常不会在这段同步代码中交错，但数据库级事务边界更稳妥，也便于未来多执行器/多进程。 | 将读取 run/stages、running guard、更新、审计事件放入同一 BEGIN IMMEDIATE 事务；确认不会嵌套事务。并审查 claimNextWorkflowStage 的 claim 原子性。 |
| P2 | `getWorkflowMaintenanceSummary` | 页面一次加载该项目全部 workflow stage 历史；长期项目会持续增长。 | 评估加 limit / 分页 / 只显示最近 N 个 run，并保留用户查看历史的入口。 |
| P2 | UI 体验 | Run 下拉框只显示 UUID 前 8 位，未显示 workflow 标题、状态、创建时间；依赖关系以文本显示而不是图形图。 | 至少显示可识别的标题/状态/日期；图形化依赖可后续做，不应为此阻塞本轮验收。 |
| P2 | 跨平台 | Windows 下 rename 覆盖已存在 SHA 对象的行为、fsync/文件句柄和 SQLite busy 行为尚未实测。 | 在 Windows 真机/目标系统跑并发和重复导入测试；不要只依赖 Linux/macOS 结果。 |

**额外检查：** 确认启动时 `cleanupWorkflowArtifactTemps()` 只在应用初始化、开始接收用户任务之前运行。它会递归删除 `.tmp-*` 文件；如果将来变成运行期维护任务，必须加入锁和 temp 文件年龄策略。

---

## 2. 本地 Agent 执行原则

- 先读取仓库当前 Git 状态和 HEAD。以本机实际 checkout 为准，不要假设它与本文件记录的 SHA 一致。
- 不要 reset、clean、rebase、force push、合并 PR，也不要覆盖用户未提交的修改。
- 保持分支 `feat/agent-workbench-v0.3`，PR #3 保持 Draft。
- 先复核，再跑测试，再修复；先写失败测试，再改实现。
- 不要伪造测试结果。命令未运行、环境缺失或被跳过，必须明确记录。
- 禁止对用户真实 Electron userData 目录执行破坏性 GC 测试。集成测试必须使用临时目录和临时数据库。
- 不要在本轮提前实现 OCR、音频分析、剧情理解、时长求解、剪映草稿等 v0.7 业务执行器；本轮范围是把 v0.6.4 做到可验证、可靠。
- 不要为了让测试通过而降低 Artifact Store 的 hash、size、source/config fingerprint、producer version 或 validator 要求。

---

## 3. 交给本地 Agent 的详细提示词

将下面整段提示词原样交给本地代码 Agent：

---

你现在接手 MUXI 仓库的 v0.6.4 复核与稳定性收尾工作。你不是来重写架构，也不是来直接开发 v0.7 业务执行器；你的目标是审查现有实现、复现问题、补齐测试、修复必要缺陷，并给出可审计的 Windows 验收结果。

### A. 仓库与安全边界

1. 仓库：`jfxb666/muxi-v3`。
2. 预期分支：`feat/agent-workbench-v0.3`。
3. 预期复核基准：`9aa702ce06b365ce34f4439df0cd23d6a4ce91be`，但必须先执行 `git status --short --branch` 和 `git rev-parse HEAD`，以实际本地状态为准。
4. PR #3：`https://github.com/jfxb666/muxi-v3/pull/3`，保持 Draft，不合并。
5. 不得执行 `git reset --hard`、`git clean -fd`、强制推送、未经确认的 rebase 或 merge。
6. 如果工作区存在用户修改，先记录并保护；不要覆盖、stash 或丢弃用户内容。
7. 不要读取、输出或提交 API key、访问令牌、用户真实媒体路径、媒体文件名或私密内容。
8. 所有破坏性文件测试使用 `os.tmpdir()` 创建隔离目录和临时 SQLite，不碰真实 userData。
9. 修改前先读完相关源码、测试、migration 和 package scripts；不要仅凭本文推断实现细节。

### B. 第一阶段：完整静态复核

逐项检查并记录文件与行号：

- `src/main/workflows/artifact-lock.ts`
- `src/main/workflows/artifact-store.ts`
- `src/main/workflows/maintenance.ts`
- `src/main/workflows/workflow-service.ts`
- `src/main/workflows/contracts.ts`
- `src/main/database/migrations.ts`
- `src/main/ipc/register-ipc.ts`
- `src/preload/index.ts`
- `src/renderer/src/types/global.d.ts`
- `src/renderer/src/pages/AgentPage.tsx`
- `tests/workflow-artifact-lock.test.ts`
- `tests/workflow-artifact-store.test.ts`
- `tests/workflow-maintenance.test.ts`
- `tests/migrations.test.ts`

确认以下不变量：

1. 所有内容寻址对象只能通过 Artifact Store 创建，URI 不能被 renderer 伪造为可信路径。
2. 临时文件完成写入和 fsync 后，才进入对象提交；对象 promote 与 SQLite 引用创建处于同一 artifact mutex 临界区。
3. cache lookup 在同一临界区内完成对象 hash/size 验证和新 run 引用创建。
4. GC 的 dry-run 是默认行为；破坏性操作必须由 IPC 收到显式 `{confirm:true}`。
5. GC 只能扫描合法 SHA-256 对象路径；只删除没有任何 workflow_artifacts 引用且超过保留期的文件。
6. cache reuse、对象提交、GC 三种操作共用同一个 mutex 实例。
7. 失效只删除选中阶段及传递下游的 DB 引用，不直接删除对象文件；独立分支不应受影响。
8. 同一 run 有任一 stage running 时必须拒绝失效。
9. 失效重置必须保留 attempt 计数，清空旧 validation/error/time，并写 audit event。
10. IPC、Preload、global.d.ts 的方法名、参数和返回结构一致。
11. renderer 不应显示本机绝对路径；产物详情只能显示 opaque URI、SHA 和来源元数据。
12. 文档不得把“已排队”说成“已执行”，不得把复用占比说成真实 cache hit rate。

如果发现额外 P0/P1 问题，先补充失败测试，再修复。

### C. 第二阶段：优先修复的四项问题

#### C1. GC 确认必须绑定最新预览

当前 UI 先获取 GC preview，再用 window.confirm 直接调用 destructive GC。由于 destructive GC 会重新扫描，preview 后发生的引用变化可能让实际删除集合大于用户确认的集合。

请实现以下任一可靠方案，优先采用方案 1：

方案 1：
- 用户点击清理后，先重新执行 dry-run。
- 将新预览与页面展示预览比较，至少比较 orphaned 和 bytes；最好比较候选对象 SHA 集合摘要。
- 若有任何差异，更新 UI 预览并要求用户再次确认；本次不得删除。
- 只有确认的是最新预览时才执行 destructive GC。
- 执行后返回实际 removed 和实际释放 bytes，不要把计划 bytes 当成实际释放 bytes。

方案 2：
- 后端 dry-run 生成短时 preview token，token 绑定候选 SHA 集合、bytes、生成时间和 userData store identity。
- destructive IPC 必须带 token，重新计算候选集并严格比较；过期或集合不同直接拒绝。
- token 不可由 renderer 自己构造或修改。

测试必须覆盖“预览后新对象变成 orphan”的情形，证明未再次确认前不会删。

#### C2. 修正缓存指标文案

当前 `cacheReuseCount / artifactCount` 只能代表“已复用产物引用占比”，不能称为缓存命中率，因为没有 miss 和 lookup 总次数。

- 把 UI 标签改为“已复用产物占比”或更准确的名字。
- 文档说明其统计口径。
- 不要臆造 cache misses。
- 如果实现真正 hit rate，必须设计持久化 hit/miss 事件，说明分母、去重方式、时间窗口和迁移；不要求在本轮做复杂埋点。

#### C3. 运行中阶段耗时应更新

- running 阶段耗时不能只在数据加载时计算一次。
- 用轻量定时 state tick 或低频刷新更新时间文本。
- 不要每秒向 SQLite 请求整个维护摘要。
- 组件卸载、切换项目时必须清理 timer。
- 测试/检查完成阶段耗时保持固定，running 阶段耗时持续增长。

#### C4. 阶段失效事务边界

- 检查 `invalidateWorkflowStageAndDependents` 对 running 状态的读取和判断。
- 尽量将 run/stage 读取、running guard、依赖闭包计算、删除引用、重置状态、run 状态更新和 audit event 放入一个 `BEGIN IMMEDIATE` 事务。
- 注意不能在已经有事务时嵌套 `BEGIN IMMEDIATE`。
- 检查 `claimNextWorkflowStage` 是否能被两个并发调用重复 claim 同一个 pending stage；如能，使用事务/条件 UPDATE 保证原子领取。
- 发生错误时 rollback；事件 sequence 不得重复。
- 对运行中拒绝失效、正常失效、事务失败回滚分别补测试。

### D. 第三阶段：补真正的 Artifact Store / GC 集成测试

现有 mutex 测试只证明 helper 串行，不足以证明三个业务路径真的接入锁。请增加隔离式集成测试，优先复用项目现有 DB 初始化和 migration test helper。

必须覆盖：

1. **重复导入**：同一内容两次导入得到相同 SHA 和同一 content-addressed 对象；数据库每个 run/stage/key 只有一条引用。
2. **跨 run 复用**：同项目、同 workflow/version、同 stage/key、source fingerprint、config hash、producer version、mediaType 匹配才复用。
3. **缓存身份失配**：任一 source/config/producer/mediaType 不同都不得复用。
4. **损坏缓存**：修改对象文件字节后，cache lookup 必须拒绝该对象。
5. **共享引用保护**：两个 run 引用同 SHA；删除/失效其中一个引用后，GC 不得删除另一个 run 仍引用的对象。
6. **24 小时保留期**：年轻 orphan 不能回收；超过 24 小时的 orphan 可以进入回收候选。
7. **dry-run**：dry-run 不删除文件，removed 必须为 0。
8. **destructive GC**：确认执行后实际删除数量/字节正确；保留被引用和保留期内文件。
9. **GC/cache reuse 竞争**：用可控 barrier 并发运行，确保 GC 不会在 cache lookup 校验后、引用插入前删除对象。
10. **异常释放锁**：文件 I/O、数据库 insert 或 hash 校验抛错后，后续导入和 GC 仍能获得 mutex。
11. **Windows 行为**：重复 SHA 目标文件已存在时，rename 的 EEXIST/EPERM/覆盖行为必须在 Windows 实测；不可仅模拟异常码。

所有测试必须能稳定重复运行，不依赖真实时间等待 24 小时；通过可注入 clock 或调整临时文件 mtime 来测试。

### E. 第四阶段：Agent 工作台 UI 验收

检查并补测试：

1. 项目切换后，不能显示上一个项目的 workflow summary 或 GC preview 状态。
2. 无 workflow 时展示空状态，不崩溃。
3. 多个 workflow run 可选择；每项显示足够辨识的信息（建议标题/状态/创建时间，而不是只显示 UUID 前 8 位）。
4. stage status、attempt、duration、dependencies、error、validation checks、artifact metadata 字段缺失时均有安全 fallback。
5. downstream preview 与后端 collectInvalidatedStageIds 的结果一致；不要在 renderer 复制一份可能漂移的依赖算法作为最终依据。建议由 IPC 预览接口直接返回后端计算的 affected IDs。
6. running stage 时禁用当前 run 的失效按钮，后端仍必须独立拒绝。
7. 失效后刷新 summary，确认选中阶段和下游变 pending，独立分支保持原状态。
8. GC 文案明确说明它是全局清理（跨项目），避免用户误以为只清理当前项目。
9. 取消确认时不得触发 destructive IPC。
10. 页面显示“排队等待执行”而非“已重新执行”。

### F. 第五阶段：在 Windows 上运行命令

先检查 lockfile 是否存在、Node 版本和 package manager 约定，不要擅自更换 lockfile 或 package manager。按项目约定安装依赖。

至少运行：

```powershell
node --version
npm --version
git status --short --branch
git rev-parse HEAD
npm run typecheck
npm test
npm run build
```

若项目约定使用 pnpm/yarn，则使用对应命令，不要混用 package manager。

然后在隔离用户数据目录/测试 profile 中做 Electron 手工验收：
- 启动应用，打开一个测试项目的 Agent 工作台。
- 验证维护中心正常加载、空状态和有数据状态。
- 通过测试 workflow 验证依赖显示、耗时、验证报告和产物 SHA。
- 执行失效预览，确认只影响下游。
- 执行 GC dry-run；先确认展示对象数量/字节；取消确认后检查文件仍在。
- 再用专用 disposable test profile 确认 destructive GC 实际删除的是预览中确认的对象。
- 关闭并重启应用，确认数据库、对象引用和 UI 状态一致。
- 不要在生产用户 profile 中手工触发 destructive GC。

如果 `npm run pack` 成本可接受，再做 Windows packaged build；不要把开发模式运行等同于安装包验收。

### G. 输出验收报告

新增或更新 `docs/LOCAL_AGENT_V0.6.4_ACCEPTANCE_REPORT.md`，至少包含：

- 机器环境：Windows 版本、Node/npm 版本、CPU/RAM（如可获得）。
- 实际 Git branch、HEAD SHA、工作区是否干净。
- 每条命令的完整命令行、退出码、通过/失败/未运行。
- 每个测试组的用例数、失败用例和日志位置。
- Electron 手工验收步骤及结果。
- 实际发现的问题、根因、修改文件和 commit SHA。
- 未解决风险和不能验证的项目。
- 不得只写“全部通过”；必须给可复核的具体证据。

完成后：
1. 汇总修复点和仍未解决的问题。
2. 保持 PR #3 Draft，不要合并。
3. 只在确认工作区没有用户未提交改动后提交自己的变更。
4. 将新 commit SHA 和验收报告路径交回。

---

## 4. 建议的验收门槛

- **最低可接受**：typecheck、全部 Vitest、build 通过；GC stale-preview 风险修复；指标文案准确；UI timer 正常；新增真实 GC/cache 集成测试。
- **推荐**：再完成 Windows Electron 手工验收和 disposable profile 的 destructive GC 验收。
- **暂不进入 v0.7**：若 Artifact Store/GC 集成测试仍不完整，或有任何未解释的 Windows 文件系统问题，应先完成 v0.6.4 稳定性收尾。

## 5. 复核限制

本次复核是远程源码静态检查。没有读取用户本机工作区，没有执行 Windows 命令，没有访问用户的实际媒体目录，也没有执行 destructive GC。文档中的风险项需要本地 Agent 复现、证实或通过测试排除。
