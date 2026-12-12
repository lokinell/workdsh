# SSO 身份提供方（Desktop 登录）

状态：**开发中**。已完成 Desktop 侧 OIDC 授权码登录与管理后台的桌面回调，尚未做真实企业 IdP 的安装包验收。本包不是 Host 插件，不进入 Profile bundle。

- 主任务：P3-01，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：让 Desktop 通过企业 OIDC 身份提供商登录，并把验证后的成员交给 `workdsh-provider-identity-enterprise`。
- 边界：不解码未验证 token，不接触 OIDC client secret，不在客户端做组成员映射。

## 登录流程

1. Desktop 请求后台 `GET /api/auth/sso`，取到唯一已配置 IdP 的组织。
2. Desktop 在字面回环 `127.0.0.1` 随机端口开一次性回调，请求 `GET /api/auth/oidc/{org}/start?desktopRedirect=...`，再用系统浏览器打开返回的授权地址。
3. 浏览器在 IdP 完成后回到后台 `GET /api/auth/oidc/{org}/callback`。后台在服务端交换授权码，校验 `id_token` 签名、issuer、audience、nonce、有效期和已验证邮箱，按组成员映射角色，确认成员启用，最后把一次性 handoff 重定向到 Desktop 回环地址。
4. Desktop 用 handoff 调用 `POST /api/auth/oidc/{org}/handoff`，换取一次性 bearer 会话（handoff 两分钟失效且只能使用一次），再调用 `/api/auth/me` 复核成员与组织。
5. 复核通过后生成与密码登录相同的 `EnterpriseLogin`；`identity-enterprise` 继续按固定成员身份解析 `ActorContext`/`Membership`，并在每次请求前复验成员。

## 安全约束

- client secret 只在后台；Desktop 不执行 token 交换，也不读取 `id_token`。
- 只接受 HTTPS 授权地址；仅本机开发允许 HTTP 回环 IdP。
- 后台只接受 `http://127.0.0.1:<port>/callback` 形式的桌面回调，拒绝主机名伪装、路径、查询与凭据。
- handoff 与授权 state 都一次性存储、限时失效并按组织绑定；会话 token 不出现在任何 URL。
- 成员停用、组织变化或角色变化后，后续 `/api/auth/me` 复核失败会撤销本机会话。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)。

## 验收与下一步

- 单测覆盖：伪造/过期/跨组织 handoff、错组织成员、成员变化后身份失效、非 HTTPS IdP、无 SSO 组织和成员密码待修改。
- 待完成：真实企业 IdP（Okta/Entra/Keycloak 等）的管理后台配置、Desktop 安装包 SSO 登录与退出验收，以及组织任职变化的现场验证。
