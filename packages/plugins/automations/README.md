# 自动化

状态：**开发中**。持久调度核心与 Host 装载入口已实现；管理界面 / HTTP 路由尚未完成。

- 实现阶段：P2
- 主任务：P2-03，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：多个周期任务、时区、去重、取消、运行历史。
- 边界：区别会话 Schedule；浏览器关闭不影响在线 Host，Host 停机不执行，重启按持久规则恢复。

## 已实现（调度核心）

- `AutomationScheduler`：规则、`nextRunAt`、运行历史持久化到一个受保护 JSON 文件；写入采用临时文件 + 原子替换。
- **先持久化占用，再创建 Session**：每个 occurrence 以 `(ruleId, scheduledFor)` 去重。崩溃只会留下一条 `interrupted` 运行，不会重复执行。
- 重启恢复：加载时把遗留的 `running` 标记为 `interrupted`；错过的周期直接跳到下一个未来周期，不补跑成风暴。
- 取消：`cancelRun` 把进行中的记录标记为 `cancelled`，之后即使已接受的 prompt 返回也不改写；`setEnabled` 停用规则。
- 时区：规则校验 IANA 时区，并在提交官方 prompt 时作为 `clientTimeZone` 传入。
- 执行：调用官方 `sessionController.create`（需要绝对工作目录，`reusable: () => false`）+ `prompt`（`mode: 'queue'`），记录 sessionId 或错误。

## 尚未完成

- Host 装配：默认写入 `$DSH_HOME/workdsh/automations.json`，可用 `dataFile` 覆盖。
- 管理界面 / HTTP 路由：规则的创建、停用、运行历史展示。
- Webhook Delivery 与审批边界（ADR-0007/0012）。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

## 验收证据

- `tests/scheduler.test.mjs`：到期只执行一次、跳过错过周期、重启后遗留运行标为 `interrupted` 且同一 occurrence 不重复、停用不执行、失败记录错误、取消保持终态、非法间隔/时区/prompt 被拒绝。
