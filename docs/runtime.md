# 服务器运行时、配置与运维接口

> 适用版本：`0.1.0-dev.1`。本文覆盖 `nectod` / `necto` / `necto-health` 与 `necto.toml`、管理 HTTP API、CLI 和服务进程生命周期；桌面端与移动端的进程边界见 [platform.md](./platform.md)，安装与发布见 [deployment.md](./deployment.md)。

## 1. 可执行产物

| 产物                     | 作用                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `nectod`                 | 服务器守护进程：打开 `hub.db`、`keys.db`、`master.key` 与 CAS，提供 `/ws/v1` WSS、QUIC（普通与 relay ALPN）、管理 HTTP、内嵌管理台和定期清理 |
| `necto`                  | 运维 CLI：管理账号、设备配对、文件投递、文件夹同步、密钥轮换与撤销                                                                           |
| `necto-health`           | 容器健康检查：访问 `NECTO_HEALTH_URL`（默认 `http://127.0.0.1:8080/healthz`），仅 2xx 视为成功                                               |
| `cmd/quicbridge`         | 由 Android 构建脚本编译为 `c-shared` 库，不是独立 CLI；提供 QUIC 连接/流、TLS exporter、帧与文件块原语                                       |
| 桌面端 / 移动端 / 管理台 | 分别由 Wails 构建脚本、Android 构建脚本和 Vite 构建；管理台静态产物嵌入 `nectod`                                                             |

`nectod` **不运行文件夹同步接收器**。无头备份目标需要运行 `necto folder` 或桌面端。

## 2. 配置加载与路径

加载优先级：

1. CLI 标志（仅 `necto` / `nectod` 支持的项）；
2. `NECTO_*` 环境变量；
3. 指定的 TOML 文件；
4. `core/config.Default()` 的默认值。

配置文件位置：

| 进程   | 默认配置                                                                                                                        | 默认数据根                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 服务器 | Linux `/etc/necto/necto.toml`；Windows `%ProgramData%\necto\necto.toml`；macOS `~/Library/Application Support/necto/necto.toml` | `/var/lib/necto`（Linux 默认）                                                                                              |
| 桌面端 | 数据根目录下 `necto.toml`                                                                                                       | Windows `%LOCALAPPDATA%\necto[-dev]`；macOS `~/Library/Application Support/necto[-dev]`；Linux `$XDG_DATA_HOME/necto[-dev]` |

`NECTO_CONFIG` 可以直接指定配置文件；`NECTO_ROOT` 可覆盖桌面端数据根。显式指定但缺失的配置会启动失败；未显式指定时允许使用默认值。未知键会产生告警。`dev`/`prod` 是构建时写入的安装身份，不是服务端的运行模式；服务器始终由配置决定端口和数据目录。相关环境变量包括 `NECTO_ROOT`、`NECTO_CONFIG`、`NECTO_LOG`、`NECTO_HUB`、`NECTO_NO_MDNS=1`。

## 3. `necto.toml` 键表

### 3.1 默认值

| 分组          | 键与默认值                                                                                                                                                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[device]`    | `name` = 主机名                                                                                                                                                                                                                               |
| `[hub]`       | `url=""`、`cert_fingerprint=""`、`enabled=true`                                                                                                                                                                                               |
| `[network]`   | `mdns=true`、`mdns_service=""`（使用 `_necto._udp`）、`listen_port=4433`、`max_block_streams=16`、`connect_timeout_ms=2000`、`idle_timeout_s=15`、`heartbeat_s=5`                                                                             |
| `[clipboard]` | `enabled=true`、`poll_interval_ms=750`、`max_capture_bytes=67108864`（64 MiB）、`inline_threshold=262144`（256 KiB）、`notify_on_apply=true`、`blocked_apps=["keepass.exe","1Password.exe","KeePassXC.exe"]`、`auto_apply_max_age_minutes=10` |
| `[retention]` | `clip_max_age_days=30`、`clip_max_items=5000`、`trash_days=7`、`file_ttl_hours=24`、`key_epoch_retention_days=30`、`version_days=30`                                                                                                          |
| `[file]`      | `upload_policy="eager"`、`auto_accept=true`、`download_dir=""`（空 = 桌面系统下载目录）、`chunk_cache_bytes=5368709120`（5 GiB）、`max_file_bytes=0`（不限）、`max_concurrent_incoming=3`                                                     |
| `[security]`  | `require_pairing=true`、`rotate_interval_days=90`                                                                                                                                                                                             |
| `[queue]`     | `devices_online_ttl_s=30`、`envelope_batch=64`、`retry_backoff=[1,2,4,8,16,30,60]`、`envelope_ttl_hours=168`（7 天）、`max_envelopes_per_device=2000`                                                                                         |
| `[storage]`   | `root` = 平台默认、`quota_bytes=21474836480`（20 GiB）、`gc_grace_hours=24`                                                                                                                                                                   |
| `[web]`       | `bind="127.0.0.1:8080"`、`enabled=false`、`admin="embed"`、`allowed_origins=[]`                                                                                                                                                               |
| `[log]`       | `level="info"`、`dir=""`                                                                                                                                                                                                                      |
| `[[folders]]` | `name`、`path`、`mode`（`sync`/`backup`）、`role`（备份时为 `source`/`target`）、可选 `peers`                                                                                                                                                 |

说明：

- 代码默认 `web.enabled=false`；`deploy/necto.example.toml` 与容器配置把它设为 `true`。本地开发若使用 `pnpm dev:admin:server`，需要先在配置中打开 Web，否则 Vite 代理的 `/api`、`/ws/v1` 没有监听。
- 桌面端的 `download_dir` 为空时会补为系统下载目录；移动端不读取桌面路径。
- 当前并非每个键都产生对应效果：`clipboard.inline_threshold` 与 `clipboard.notify_on_apply`、`file.chunk_cache_bytes`、`file.max_file_bytes` 在 Go 运行时未见使用；`storage.quota_bytes` 只是展示值，`gc_grace_hours` 没有读取方，`queue.retry_backoff` 尚未成为所有重试路径的统一调度器，服务器端 `queue.envelope_ttl_hours` 只在信封头 `ttl_ms=0` 时作为回退。实际清理行为见 [storage.md](./storage.md) §6。
- 管理台“队列设置”只写回 `queue.envelope_ttl_hours`、`queue.max_envelopes_per_device`、`queue.envelope_batch` 三项，随后更新运行中的 WSS 参数。

## 4. 服务器生命周期

`nectod` 启动顺序：

1. 解析标志/环境/配置并 `Validate`；
2. 初始化日志；
3. 获取 `storage.root/nectod.lock` 的单实例锁；
4. 打开 `hub.db`、`keys.db`，以 `master.key`（或 `--keyfile`）提供 KEK，加载身份与单共享组；
5. `--check` 在此处验证配置、锁、数据库和身份后退出；
6. 清理过期管理员会话，若没有管理员则打印提示（不会自动建号）；
7. 打开 CAS，构建 WSS handler（允许首次接入的 `needs_pairing` 握手，但业务会话仍受配对策略限制）；
8. 启动在线成员 `last_seen` 刷新、QUIC 监听、mDNS、周期清理；
9. 若 `web.enabled`，在 `web.bind` 启动管理 HTTP、管理台静态资源与 `/ws/v1`；否则只运行 QUIC/mDNS/周期清理，直到收到信号。

周期任务每 10 分钟执行：过期队列/信封接收者处理、清除过期正文、清理过期 KeyGrant、按 `retention.file_ttl_hours` 清扫 CAS。`--root`、`--web-bind`、`--web-dir` 是 `nectod` 的临时覆盖选项。`--version` 打印版本；`--check` 做校验。SIGINT/SIGTERM 触发退出。

QUIC 监听始终占用 UDP `network.listen_port`（默认 4433）；WSS 与管理台共享 `web.bind`。启用 Web 不等于自动开放 QUIC 防火墙，也不自动配 TLS 反向代理。

## 5. HTTP 与管理台接口

路由全集：

| 方法与路径                                  | 鉴权          | 用途                                                    |
| ------------------------------------------- | ------------- | ------------------------------------------------------- |
| `GET /healthz`                              | 公开          | 存活与版本                                              |
| `POST /api/auth/login`                      | 公开          | 管理员用户名/密码登录，返回 Bearer token                |
| `GET /api/auth/me`、`POST /api/auth/logout` | 管理员 Bearer | 当前会话与注销                                          |
| `GET /api/status`                           | 管理员 Bearer | 版本、运行时间、队列/存储/设备/审计摘要                 |
| `GET /api/devices`                          | 管理员 Bearer | 成员列表与在线状态                                      |
| `GET /api/queue`、`GET /api/queue/{id}`     | 管理员 Bearer | 队列分页与线程详情                                      |
| `GET /api/audit`                            | 管理员 Bearer | 审计日志                                                |
| `GET /api/settings`、`POST /api/settings`   | 管理员 Bearer | 读取/修改队列设置                                       |
| `GET /api/group/info`                       | 公开          | 当前组/服务器身份与 Ed25519 公钥（用于配对诊断/组信息） |
| `GET /ws/v1`                                | 协议握手      | WSS necto/1 绑定；不走管理员 token                      |
| `/` 与其余路径                              | 公开          | 管理台静态资源或 404（`web.admin="off"` 时关闭）        |

- 管理员 token 只接受 `Authorization: Bearer`，不设置 Cookie，保存在浏览器 `sessionStorage`。
- 管理员登录可读仪表盘、修改队列设置，**不能直接发送内容**；发送需要在“发送”页用可信设备的 6 位验证码完成 SAS，成为浏览器成员（另行取得组密钥）。
- `/ws/v1` 的鉴权是设备握手与成员表；浏览器来源仅接受精确 `web.allowed_origins`、同主机来源或没有 Origin 的非浏览器客户端。CORS 只对配置的来源放行。
- 管理台 SPA 可通过 `web.admin="embed"` 使用内嵌构建，也可指定外部目录；`off` 关闭静态资源。SPA 使用 History API 的路由：`/`、`/devices`、`/queue`、`/storage`、`/audit`、`/send`、`/settings`。
- 管理台当前只有中文界面；有管理员权限但未解锁发送时只能查看/调队列设置。

账号密码用 Argon2id 哈希，无默认账号，密码至少 10 个字符；修改密码或禁用账号会吊销该账号会话。详见 [security.md](./security.md)。

## 6. `necto` CLI

全局选项：`--config <path>`、`--keyfile <path>`、`--version`。子命令与主要选项：

| 命令                                                                     | 作用                                                                                                |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `necto admin add <username>`                                             | 创建管理台账号；密码从终端/管道读取，不接受命令行参数                                               |
| `necto admin passwd <username>`                                          | 修改密码并吊销该账号会话                                                                            |
| `necto admin disable\|enable <username>`                                 | 禁用/启用账号                                                                                       |
| `necto admin list [--json]`                                              | 列出账号                                                                                            |
| `necto pair bootstrap [--hub ws(s)://...] [--sas] [--ttl 5m]`            | 空设备网络的首台设备邀请；配对过程中使用临时 `Hub bootstrap` 身份，结束后清理，服务器不成为普通成员 |
| `necto pair invite [--sas] [--host host:port] [--web-port n] [--ttl 5m]` | 已配对设备生成服务器组邀请                                                                          |
| `necto pair join <necto://pair?...> [--hub ...] [--sas] [--timeout]`     | 候选设备加入设备网络                                                                                |
| `necto send <file> [--timeout] [--wait] [--wait-timeout]`                | 投递文件；`--wait` 等待传输终态并输出最终状态/字节进度                                              |
| `necto folder [--once] [--timeout]`                                      | 运行配置中的文件夹同步/备份；`--once` 扫描一次并等待传输收敛                                        |
| `necto key rotate`                                                       | 轮换共享组密钥                                                                                      |
| `necto revoke <device_id_hex> [--yes]`                                   | 移除成员并轮换密钥                                                                                  |

`necto` 直接打开配置指定的 `storage.root` 下的 `hub.db` 管理账号；设备配对/发送/文件夹/密钥命令需要相应的本地 `keys.db` 或网络状态。`necto admin` 可在服务器进程运行时执行，但应与服务器使用相同的 `storage.root` 与配置。`necto` 的配对 `--ttl` 上限为 5 分钟；`pair invite --host`/`--web-port` 只影响放进二维码的地址提示，不改变服务实际监听。

当前未实现的 CLI 设备命令（`clip`、`pull`、`ls`、`pin`、`status`、`paused` 等）仍列在 README 的待办中。

## 7. 运行边界与常见误用

- 服务器是**可选远程接入节点**：不配置服务器、服务器离线或没有成员时，客户端本机与局域网配对仍工作。
- 服务器只负责一个共享组；一个服务器进程不托管多个独立组。客户端可以另有多个本地组。
- 服务器不保存组密钥；它只转发/存储密文信封与加密块，不能解密剪贴板或文件内容。管理员账号与浏览器成员是两套身份。
- 管理台默认只绑定 `127.0.0.1:8080`；对外暴露管理台或 WSS 时应使用 TLS 反向代理或受控网络，不要直接把明文 HTTP 暴露到公网。
- 队列设置写回 TOML 是服务器端文件写入；运行中进程只用指定三项更新内存参数。修改 `storage.root`、端口等其余配置需要重启。
- 清理/保留行为受 [storage.md](./storage.md) 所述边界约束；不要根据配置样例推断“配额已强制执行”或“所有本地块会自动回收”。

## 8. 实现索引

- 启动与监听：`cmd/nectod/main.go`、`core/httpapi/`、`core/wss/`、`core/quic/`
- 配置：`core/config/config.go`、`deploy/necto.example.toml`
- CLI：`cmd/necto/`、`cmd/necto-health/`
- 服务器数据与后台清理：`core/store/`、`core/hub/`、`core/cas/`、`cmd/nectod/main.go`
- 管理台：`apps/admin/`、`apps/admin/embed.go`
- 安装/发布：`scripts/`、`Makefile`、`.github/workflows/`（见 [deployment.md](./deployment.md)）
