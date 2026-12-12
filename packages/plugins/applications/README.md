# 行业应用

状态：**开发中**。应用组合、修订控制、复制/删除与引用保留已实现；一键启动会话与 Agent 工具尚未接入。

- 实现阶段：P1
- 主任务：P1-05，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：创建多应用与场景、组合专家技能连接器。
- 边界：应用不等于 Profile，不改已有任务绑定。

## 已实现

- 应用由 `presetId`（专家预设）、`skillIds`、`connectorIds` 与默认提示组成，按组织/成员隔离。
- 引用保存为稳定 ID；卸载被引用插件不会删除组合，历史引用保留。
- 修订号防并发覆盖；复制生成新 ID 与“副本”名称。
- 管理路由 `/api/workdsh-applications` 在身份解析后执行，与未来 Agent 工具共用同一 `ApplicationStore`。

## 尚未完成

- 一键启动：用 `sessionController.create({ agentPreset })` + 默认提示创建会话，并记录应用运行历史。
- 引用有效性提示（当前允许暂未安装的插件 ID）。
- 页面/表格与应用的联合场景。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

## 验收证据

- `tests/store.test.mjs`：成员隔离、重开保留引用、修订冲突、复制、删除、非法名称/引用/提示拒绝。

## 验收与下一步

完成对应 PLAN 任务及 [验收矩阵](../../../apps/web/docs/ACCEPTANCE.md) 场景，记录真实测试证据后才更新状态。先验证公开接口，再实现；目前仅保留骨架，不声明加载入口、假工具或成功响应。
