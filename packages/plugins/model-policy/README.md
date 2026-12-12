# 企业模型策略

状态：**开发中**。组织白名单已在服务端模型中实现，并由公司模型网关执行；成员设置页只读展示。

- 主任务：P1-09，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：展示组织的模型允许列表与是否生效。
- 边界：不重写官方 LLM 路由；未启用时不宣称受管。

## 执行位置

- `GET/PUT /api/admin/organization/model-policy`：管理员维护 `enabled` 与 `allowedModels`，带修订号防并发覆盖。
- `GET /api/member/model-policy`：成员只读视图，`enforced` 只有在策略启用时为 true。
- 公司模型网关在 `GET /v1/models` 过滤目录、在 `POST /v1/chat/completions` 与 `/v1/messages` 直接拒绝白名单外的模型（403），并在解析供应商前执行。
- 启用策略必须至少包含一个模型；重复或非法模型标识被拒绝。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

## 验收与下一步

- admin：成员视图/管理员维护/非管理员 403/修订冲突/非法策略；网关目录过滤与请求拒绝。
- 插件：响应校验（启用但空列表视为无效），未启用显示“不受管理”。
- 待完成：安装包内的策略页与真实模型请求验收；`automations` 仍未实现。
