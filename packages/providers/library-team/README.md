# 团队资产提供方

状态：**开发中**。组织共享资产（上传/列表/下载/软删除）已打通后台与 Desktop 桥；与个人资料库面板的合并视图、修订与检索尚未实现。

- 实现阶段：P3
- 主任务：P3-02，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：共享存储、修订、并发与权限实现。
- 边界：保持资产契约；不直接访问本地插件数据表。

## 已实现

- admin：`/api/member/assets` 列表与上传、`/api/member/assets/{id}` 下载与软删除；资产按组织隔离，单文件 ≤ 5 MiB，保存 SHA-256。
- 删除权限：上传者或管理员；其他成员 403；跨组织读写 404。
- Desktop：Main 桥只放行 `/api/member/assets`（GET/POST）与 `/api/member/assets/{uuid}`（GET/DELETE），成员 token 不出 Main。
- Client：设置页「团队资料」上传/下载/删除；个人资料库不会被自动复制。

## 尚未完成

- 与个人资料库的统一列表、引用与检索（当前是两个独立表面）。
- 资产修订/覆盖与并发冲突（当前只追加与软删除）。
- 配额、类型白名单与病毒扫描。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

## 验收证据

- admin `OrganizationAssetsTest`：同组织共享、跨组织隔离、删除权限、非法内容拒绝。
- `format.test.mjs`：资产响应校验与大小格式化。
- 企业连接包 `0.1.0-alpha.5` 安装冒烟包含本组件。
