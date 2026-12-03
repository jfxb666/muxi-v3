# SPEC 目录约定

一个任务一个文件：`docs/Spec/<TASK-ID>-<short-name>.md`。

- `TASK-ID` 用 `SPEC-01`、`SPEC-01b` 这样的大写编号，与 `docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md` §3 的队列表一一对应。
- 文件名小写英文短横线，不使用中文文件名。
- 字段固定为：状态 / 背景 / 范围（做） / 不做 / 验收标准 / 证据 / 变更记录。**状态只允许 `PASS` / `FAIL` / `BLOCKED` / `NOT RUN`。**
- 验收证据放 `docs/acceptance/<日期>-<task-id>/`（报告 + `logs/` 原始日志），SPEC 里只放链接。
- 任务完成后不删除 SPEC，只把状态改成终态并在变更记录里写日期。

## 索引

| ID | 名称 | 状态 |
| --- | --- | --- |
| `SPEC-01` | 恢复打包冒烟并让 CI 覆盖当前分支 | `PASS` |
| `SPEC-01b` | e2e 纳入 typecheck 并修存量类型缺陷 + 修恢复流程用例 | `PASS` |
| `SPEC-02` | 文档治理：责任源表、AGENTS.md 重写、台账与 SPEC 目录 | `PASS`（归档移动待批准） |
| `SPEC-03` | 剪映真机验收：多时间线 + 模板/片尾 | `NOT RUN`（需用户在场） |
| `SPEC-09` | 连续镜头模型（多段时间线） | `PASS`（机器）/ `NOT RUN`（剪映人工） |
| `SPEC-10` | CEP（Canonical Edit Plan）+ MP4/剪映双交付技术 SPEC | `NOT RUN`（SPEC 待审阅，未实施） |
