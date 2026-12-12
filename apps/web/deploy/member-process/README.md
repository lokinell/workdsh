# 企业 Web 账号进程

状态：**单 ECS 账号进程、网关、隔离、升级回滚的源码与单元/集成测试已完成；镜像、真实 ECS 与 Desktop 实机验收未执行。**

本目录是企业 Web 的启动器、路由网关与唯一 Docker 配方，所有权见[架构](../../docs/ARCHITECTURE.md)与[企业要求](../../docs/ENTERPRISE-REQUIREMENTS.md)。

## 运行模型

- 单台 ECS 上按账号按需启动一个官方 DSH 进程。同一账号的多个登录共享同一进程；不同账号从不共享。
- 官方运行安装与 Profile 只读共用。账号只得到指向共享 Profile 的符号链接；数据、配置、缓存、凭据、文件与临时目录都在自己的账号目录。
- 网关只信任入口签发的签名票据，不信任浏览器提交的账号头。票据不转发给子进程。
- 账号进程崩溃后按退避自动重启；状态保存在账号目录，重启后继续可读。
- 升级切换同一固定 DSH 版本的发布修订；候选版本先以隔离 Home 做健康探测，再排空并重启账号。失败自动回到上一修订。DSH 版本变化随新镜像与 `runtime.lock.json` 发布，不在线跨版本切换。

## 目录

```
deploy/member-process/
  runtime.lock.json      固定 DSH 版本、Profile 名、启动器相对路径
  src/                   进程管理、网关、票据、账号目录、升级回滚、CLI
  Dockerfile             非 root、只读运行安装、健康检查
  docker-compose.yml     只读根文件系统、独立数据卷、Profile 只读挂载
  docker/build-profile.sh 生成或复制只读 Profile
  tests/                 隔离、复用、崩溃恢复、升级回滚与配方检查
```

账号目录（`MEMBER_PROCESS_ACCOUNTS_ROOT`，默认 `/var/lib/workdsh/members`）：

```
<sha256(account)>/
  account.json   0700  账号标识与创建时间
  home/          0700  DSH_HOME，含 sessions/ 与 profiles/<profile> -> 共享只读 Profile
  agents/        0700  DSH_AGENTS_HOME
  config/ cache/ data/ tmp/   0700  XDG 与临时目录
  credentials/   0700  凭据
  files/         0700  工作文件与子进程 cwd
```

目录由服务账号拥有、权限恰为 `0700`，出现符号链接、他人拥有或组/其他可访问时失败而不是修复。两个账号的任一可写目录相同或互相嵌套时拒绝启动。

## 启动与运维

```bash
export MEMBER_PROCESS_TICKET_SECRET=$(openssl rand -base64 48)   # 或使用 *_SECRET_FILE
node deploy/member-process/src/cli.mjs serve
node deploy/member-process/src/cli.mjs health --url http://127.0.0.1:8080/healthz
node deploy/member-process/src/cli.mjs status
node deploy/member-process/src/cli.mjs ticket --account member-a --login laptop --ttl 3600
node deploy/member-process/src/cli.mjs upgrade --revision r2
node deploy/member-process/src/cli.mjs rollback
```

- 入口（WorkDSH Admin 或 SSO 代理）用同一密钥签发 `v1.<payload>.<hmac>` 票据，以 `Authorization: Bearer` 或 `workdsh_member` Cookie 交给网关。
- `upgrade`/`rollback`/`status` 通过账号根目录内的 Unix 控制套接字执行；套接字权限 `0600`，不开放第二个网络端口。
- 网关路径：`/healthz` 存活、`/readyz` 就绪（含活动修订与失败账号数），其余路径与 WebSocket 升级都转发到票据所属账号。

## Docker

```bash
cd apps/web/deploy/member-process
./docker/build-profile.sh ./profile          # 企业 Profile 由 Enterprise Connection 发布产物提供，见下
printf '%s' "$(openssl rand -base64 48)" > member_ticket_secret
docker compose up --build -d
```

- 镜像以 `10001:10001` 运行，运行安装与代码 `a-w`，根文件系统 `read_only`，仅 `/tmp` 为 tmpfs，账号与状态在独立卷。
- `./profile` 必须是已构建的企业 Profile（含企业身份与协作层）。`build-profile.sh` 无第二参数时生成官方预览基础 Profile；企业层由 Enterprise Connection 发布流程加入后再挂载。
- 缺少 Profile 时 `serve` 直接失败：共享运行时不完整就不提供服务。

## 已验证与未验证

已由 `node --test deploy/member-process/tests/*.test.mjs` 覆盖：

- 两个账号的文件、进程、端口、环境变量与 WebSocket 连接互不可见；伪造账号头无效，跨账号读取返回 404。
- 同一账号两个票据复用同一进程；最后一个登录空闲后进程停止。
- 进程崩溃后自动重启并读到崩溃前写入的账号状态；启动失败有界退出。
- 两个账号的写目录不共享、不嵌套；符号链接、他人拥有、组可访问的目录被拒绝。
- 升级先探测候选修订，失败不改 `current.json`；成功后排空并重启账号；回滚恢复上一修订。
- 运行版本与 `apps/web`、`upstream.json` 精确一致；可写运行时被拒绝。

未验证，不能从上述测试推断：镜像实际构建与启动、真实 DSH Profile 的启动兼容性、真实浏览器/WebSocket 会话、ECS 系统权限与卷、Desktop 企业模式实机、升级期间零中断。

## 边界

- 本进程不是 Desktop 本机执行器；企业 Desktop 仍在本机运行官方 DSH。
- Profile 不是账号或安全边界；账号隔离由目录权限、进程边界和网关票据共同保证。
- 管理员不因部署权限获得成员正文访问权；正文访问仍走后台显式只读授权与审计。
