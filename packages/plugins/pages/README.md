# 业务页面

状态：**开发中**。纯文本页面、表格绑定、发布快照与撤销已实现；审阅流与富文本/HTML 渲染未实现。

- 实现阶段：P3
- 主任务：P3-04，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：页面、数据绑定、发布与撤销。
- 边界：通过受控 API 访问数据，不暴露任意工具。

## 已实现

- 页面按组织/成员隔离，内容为纯文本（`white-space: pre-wrap` 展示），不解析 HTML，避免把导出文件当发布页。
- 数据绑定：`tableIds` 引用在线表格；**发布时**读取表格并写入不可变 `PageRevision` 快照。
- 发布要求页面修订号匹配；绑定的表格必须存在且属于当前成员，否则发布失败。
- 撤销只清除 `publishedRevision` 指针，历史修订保持可读。
- 管理路由 `/api/workdsh-pages` 在解析身份后执行；页面与 Agent 工具共用同一个 `PageStore`。
- Agent 工具 `workdsh_pages_list` / `workdsh_pages_read` 已接入同一个 `PageStore`（只读）。

## 尚未完成

- 审阅意见 / 审批状态与发布门禁。
- 富文本或 HTML 渲染与消毒（当前刻意只展示纯文本）。
- 页面与 Office 文档之间的受控资源交接。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

与Office分工：Office拥有HTML源码编辑、隔离预览及导出，本插件拥有业务数据绑定、发布与撤销。HTML导出不等于发布。

## 验收证据

- `tests/store.test.mjs`：成员隔离、发布快照、缺表格/越权表格拒绝、修订冲突、撤销保留历史、非法名称/内容/绑定拒绝。

所有业务操作遵守服务端主体和组织上下文；页面与 Agent 工具调用相同领域服务。可选功能接入通过公开契约与生命周期注入。

## 验收与下一步

完成对应 PLAN 任务及 [验收矩阵](../../../apps/web/docs/ACCEPTANCE.md) 场景，记录真实测试证据后才更新状态。先验证公开接口，再实现；目前仅保留骨架，不声明加载入口、假工具或成功响应。
