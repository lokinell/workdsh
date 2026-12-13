# 在线表格

状态：**开发中**。业务表、类型化字段、行读写、CSV 导入与字段迁移已实现；XLSX 导入和跨插件共享尚未实现。

- 实现阶段：P3
- 主任务：P3-03，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：多表、schema、行读写与并发控制。
- 边界：CSV 文件不冒充事务数据库。

## 已实现

- `TableStore`：持久 JSON（原子替换、0600），表按组织/成员隔离。
- 字段类型：`text` / `number` / `boolean` / `date`；建表 1–50 字段，字段名唯一。
- schema 演进要求表修订号匹配；字段改名保留行值，删除字段同时移除该列单元格，冲突时不写任何内容。
- CSV 导入生成新表并记录来源文件名、字节数与 SHA-256 摘要；一次性导入，不做双向同步。
- 行写入校验字段 ID 与类型；`updateRow` / `deleteRow` 要求行修订号，冲突返回 409。
- 管理路由 `/api/workdsh-tables`（身份解析后按当前成员过滤）与设置页表格视图。
- Agent 工具 `workdsh_tables_list` / `workdsh_tables_rows` 与页面共用同一个 `TableStore`（只读）。
- Host 默认写入 `$DSH_HOME/workdsh/tables.json`，可用 `dataFile` 覆盖。

## 尚未完成

- 页面数据绑定、审阅/发布/撤销（`pages` 插件）。
- XLSX 显式导入。
- 多写入者事务。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

与Office分工：Office可编辑独立多维表格内容文档，不接管本插件业务数据库。

## 验收证据

- `tests/store.test.mjs`：成员隔离、重开恢复、行修订冲突、schema 追加、CSV 引号/换行与来源摘要、字段改名/删除保留未受影响列、冲突不写入。

所有业务操作遵守服务端主体和组织上下文；页面与 Agent 工具调用相同领域服务。可选功能接入通过公开契约与生命周期注入。

## 验收与下一步

完成对应 PLAN 任务及 [验收矩阵](../../../apps/web/docs/ACCEPTANCE.md) 场景，记录真实测试证据后才更新状态。先验证公开接口，再实现；目前仅保留骨架，不声明加载入口、假工具或成功响应。
