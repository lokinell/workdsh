# 在线表格

状态：**开发中**。业务表、类型化字段、行读写与修订号并发控制已实现；页面绑定、CSV 导入和跨插件共享尚未实现。

- 实现阶段：P3
- 主任务：P3-03，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：多表、schema、行读写与并发控制。
- 边界：CSV 文件不冒充事务数据库。

## 已实现

- `TableStore`：持久 JSON（原子替换、0600），表按组织/成员隔离。
- 字段类型：`text` / `number` / `boolean` / `date`；建表 1–50 字段，字段名唯一。
- schema 演进只允许追加字段，并要求表修订号匹配；删除/改名留待后续。
- 行写入校验字段 ID 与类型；`updateRow` / `deleteRow` 要求行修订号，冲突返回 409。
- 管理路由 `/api/workdsh-tables`（身份解析后按当前成员过滤）与设置页表格视图。
- Agent 工具 `workdsh_tables_list` / `workdsh_tables_rows` 与页面共用同一个 `TableStore`（只读）。
- Host 默认写入 `$DSH_HOME/workdsh/tables.json`，可用 `dataFile` 覆盖。

## 尚未完成

- 页面数据绑定、审阅/发布/撤销（`pages` 插件）。
- CSV/XLSX 显式导入为新表（需记录来源，不做实时同步）。
- 字段删除/改名迁移与多写入者事务。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

与Office分工：Office可编辑独立多维表格内容文档，不接管本插件业务数据库。

## 验收证据

- `tests/store.test.mjs`：成员隔离、重开恢复、行修订冲突、schema 追加与修订冲突、类型/未知字段/非法日期拒绝。

所有业务操作遵守服务端主体和组织上下文；页面与 Agent 工具调用相同领域服务。可选功能接入通过公开契约与生命周期注入。

## 验收与下一步

完成对应 PLAN 任务及 [验收矩阵](../../../apps/web/docs/ACCEPTANCE.md) 场景，记录真实测试证据后才更新状态。先验证公开接口，再实现；目前仅保留骨架，不声明加载入口、假工具或成功响应。
