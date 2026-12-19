# 运行时、配置与本地 IPC

> 配套：[design.md](../design.md) §2.2/§4.2、[stack.md](./stack.md)、[decisions.md](./decisions.md) ADR-0006/0015/0017、[storage.md](./storage.md) §1。
> 三块：`nectod` 的进程模型、`necto.toml` 的完整键表、`necto` CLI 与桌面壳共用的 IPC 协议。
> **v0.5**：桌面与 NAS 是 Go；桌面是 Wails 2（Go 后端 + React/Vite 前端）；移动是 React Native + **TypeScript 核心 `core-ts`**（无 gomobile，无 IPC；**主传输 QUIC**，经 `quicbridge`（c-shared + JNI 封 `quic-go`），WSS 回退）；NAS 是 Go `nectod` + 内嵌 Vite/React 管理页。

---

## 1. 进程模型

```
                   ┌──────────────── core runtime（每设备一个） ─────────────────┐
  Wails 壳（同进程）──▶│  app: Wails 2（Go 后端 + React/Vite 前端，桌面）              │
  nectod（NAS）      │   ├─ Service（goroutine + context）                         │
  necto CLI ─IPC───▶│   │   ├─ core: Discovery（mDNS + rendezvous）                 │
                    │   │   ├─ core: Net（quic-go 连接池 / 重连 / relay）           │
                    │   │   ├─ core: SyncEngine（剪贴板 / 文件 / 队列）              │
                    │   │   ├─ core: Storage（modernc SQLite + CAS）               │
                    │   │   └─ platform: ClipboardBackend / SecretStore / NetInfo   │
                    │   ├─ ipc server（UDS / Named Pipe，net/http + JSON-RPC）     │
                    │   ├─ web server（仅 NAS：go:embed 的 Vite/React 管理页）       │
                    │   └─ timer（GC / 心跳 / 保留策略）                           │
                    └──────────────────────────────────────────────────────────────┘
```

- **桌面壳与 core 的进程关系**（ADR-0017）：Wails 的 Go 后端**直接 import `core`**——桌面端 core 运行时就在壳进程里，不另起独立 `nectod`；NAS 才跑独立的 `nectod`。**P0 决定**：
  - **桌面**：Wails 进程内嵌 core 运行时（同一个 Go 二进制，不是 spawn 子进程）。这样少一层 IPC/生命周期复杂度。前端是 `apps/desktop/frontend`（React + TS + Vite），由 Wails 的 WebView 承载；Go 方法通过 Wails 的 Bind 暴露给前端。
  - 但 `necto` CLI 需要一个 IPC 入口 → **Wails 进程里起 IPC server**（`core/ipc` 包），socket 路径与 `nectod` 一致。
  - **NAS**：`nectod` 独立进程（无 GUI），同样 import core。
- **Android**：无 IPC，React Native 的 `core-ts` 在 JS 线程内直接跑；传输经薄 QUIC 桥（`cmd/quicbridge` 的 `.so`，`lan`/`direct`/`relay` 三态），UDP 走不通时回退 `wss://<nas>/ws/v1`；Kotlin 原生模块只做系统集成与桥的 JNI（[platform.md](./platform.md) §3.7）。
  - 将来若要桌面也能 CLI 独立跑，`cmd/nectod` 的 runtime 可被两种宿主调用（`runHeadless()`）。
- **单实例**：`necto.lock` 用 `flock`/`LockFileEx`（Go：`golang.org/x/sys/unix.Flock` / `windows.LockFileEx`，或 `github.com/gofrs/flock`）。锁文件里写 `pid`。拿不到锁：读 pid → `necto status` 会报"已有实例 pid=…"；启动第二个的意图是 `necto ui`（唤出已有窗口）就退出。
- **崩溃**：顶层 goroutine 里 `recover()` 并记日志（不吞）；致命错误 → 退出，由 systemd / 桌面启动器拉起。**core 里禁止 `panic` 处理输入**（用 error 返回）。`necto.db` 的 WAL 保证一致性；启动时做 recovery（[storage.md](./storage.md) §3）。
- **实现现状**：`nectod` 在开库后打开 `keys.db` / `core/hub`，总是启动 QUIC listener（`network.listen_port`，默认 4433；`web.enabled=true` 时再启动 `/ws/v1` 与 admin 页面），并按配置广告 `_necto._udp` mDNS。设备侧 `core/service` 优先 QUIC、失败回退 WSS，已有持久 outbox、transfers 续传、ClipPut 收发、配对/KeyGrant/手动轮换；桌面 Wails 已直接接线配对、设备状态与文件发送。`core/ipc` 与设备 CLI 命令仍待补。

### 1.1 启动顺序（必须按这个顺序）

```
1. 读配置（necto.toml）+ 环境变量覆盖 + CLI flags
2. 取单实例锁（失败 → 报已有实例并退出）
3. 打开 SQLite（跑迁移）
4. 载入 keystore（SecretStore）：若首次启动 → 生成身份 + 进入"未配对"态
5. 恢复未完成的传输（transfers.state=active）与 outbox
6. 启动 IPC server（先上 IPC —— UI 可以马上显示"正在连接"）
7. 启动发现（mDNS 广播 / 浏览）+ NAS rendezvous 连接（若配置了 hub）
8. 配对/握手（有身份且被信任 → 发 Hello；未被信任 → 等配对）
9. 启动剪贴板 watcher（**最后**启动，免得启动瞬间的旧剪贴板被当"新复制"）
10. 启动定时器（GC / 心跳 / 过期清理）
```

- 第 9 步**必须**拿到"当前基线"后才生效（Win：不触发事件；macOS：`last = changeCount`）。
- 全局暂停状态在 `meta` 表里持久化；`paused=true` 时第 9 步不起 watcher。

### 1.2 关闭

- 收到 `SIGTERM` / `SIGINT` / Wails 退出事件：取消 root `context` → 停 watcher → 停 IPC accept → 刷 outbox → `PRAGMA wal_checkpoint(TRUNCATE)` → 释放锁 → 退出（超时 5 s 强退）。
- 不 flush 剪贴板（没有我们的延迟渲染，P0）。
- 未收到的 `EnvelopeAck` 的 outbox 条目**留着**，下次启动重发（NAS 幂等）。

---

## 2. 配置 `necto.toml`

- 位置：**数据根下的 `necto.toml`**，即 Windows `%LOCALAPPDATA%\necto\necto.toml`、macOS `~/Library/Application Support/necto/necto.toml`、Linux 桌面 `~/.local/share/necto/necto.toml`；NAS 例外，在 `/etc/necto/necto.toml`。完整表见 [storage.md](./storage.md) §1 与 [decisions.md](./decisions.md) ADR-0015（design.md §2.2 的 `~/.necto` 是概念简称）。
- 优先级：CLI flags > 环境变量 `NECTO_*` > `necto.toml` > 内置默认。
- 未知键：**警告**不报错（前向兼容）；类型错误：报错退出（启动失败，写清是哪一行）。
- 写配置：只由 `necto config set <key> <value>` / UI 写（保持注释与顺序：用 `toml_edit`）。

### 2.1 完整键表（P0）

```toml
# —— 身份与归属 ——
[device]
name = "My Laptop"            # 默认取主机名；显示名，不参与安全判定

# —— 连接 ——
[hub]
url = "quic://192.168.1.10:4433"   # NAS 地址（host:port）；空 = 仅局域网直连
cert_fingerprint = ""              # 可选：NAS 身份指纹（配对时自动填）
enabled = true

[network]
mdns = true                   # 局域网发现
listen_port = 4433            # NAS QUIC UDP 监听端口；0 = 临时端口并由 mDNS 广告
max_block_streams = 16
connect_timeout_ms = 2000
idle_timeout_s = 60
heartbeat_s = 20

# —— 剪贴板 ——
[clipboard]
enabled = true
poll_interval_ms = 750        # macOS 轮询间隔（前台 500 / 后台 750，这里给 750 基础值）
max_capture_bytes = 67108864  # 64 MiB：超过不读取
inline_threshold = 262144     # 256 KiB：超过走 blob
notify_on_apply = true        # 收到时 tray/toast 提示
blocked_apps = ["keepass.exe", "1Password.exe", "KeePassXC.exe"]

# —— 保留策略 ——
[retention]
clip_max_age_days = 30
clip_max_items = 5000
trash_days = 7
file_ttl_hours = 24           # drop 的 TTL（0 = 直到取走）
key_epoch_retention_days = 30

# —— 文件 ——
[file]
upload_policy = "eager"       # eager | lazy
auto_accept = true
download_dir = ""             # 空 = 桌面端系统下载目录；NAS 无本地落盘
chunk_cache_bytes = 5368709120
max_file_bytes = 0            # 0 = 不限（受配额/磁盘限制）

# —— 安全 ——
[security]
require_pairing = true
rotate_interval_days = 90

# —— 队列 / 重试 ——
[queue]
devices_online_ttl_s = 30      # 在线状态以实时已认证连接为准；此值仅作无连接表时的兜底 / last_seen 刷新间隔基准
envelope_batch = 64
retry_backoff = [1, 2, 4, 8, 16, 30, 60]  # 秒

# —— 存储 ——
[storage]
root = ""                     # 空 = 平台数据根（storage.md §1）；测试用 NECTO_ROOT 覆盖
quota_bytes = 21474836480     # 20 GiB；NAS 默认
gc_grace_hours = 24

# —— 管理页（NAS）——
[web]
bind = "127.0.0.1:8080"
enabled = false
admin = "embed"              # embed | off | "<dir>"：内嵌 / 不提供页面（只出 API，单独 Docker 时）/ 目录（可被 --web-dir 覆盖）
allowed_origins = []         # 仅当 admin 是不同 origin 时用：精确白名单（ADR-0024）；同源部署留空

# —— 日志 ——
[log]
level = "info"                # error | warn | info | debug | trace
dir = ""                      # 默认 <root>/logs
# 永远不记正文、token、密钥
```

- **默认值以本文为准**（写代码时从 struct 的 `Default` 出）。
- 敏感字段（`cert_fingerprint` 不是秘密；密钥）**不在 toml 里**。
- macOS `poll_interval_ms` 只允许 300–2000；越界报错。

### 2.2 环境变量

| 变量 | 等价 |
|---|---|
| `NECTO_ROOT` | 数据根（测试用，覆盖 `storage.root`） |
| `NECTO_CONFIG` | 配置文件路径 |
| `NECTO_LOG` | `log.level` |
| `NECTO_HUB` | `hub.url` |
| `NECTO_NO_MDNS=1` | 关掉发现（测试用，避免相互干扰） |

**测试套件的双进程回环**靠这四个（[testing.md](./testing.md)）。

---

## 3. 本地 IPC

### 3.1 传输

- Windows：命名管道 `\\.\pipe\necto`（Go：`github.com/Microsoft/go-winio` 的 `winio.ListenPipe`；DACL 限制当前用户 + SYSTEM）。
- Unix：`<root>/nectod.sock`，权限 `0600`。
- **协议**：换行分隔的 JSON（NDJSON），一行一条 JSON-RPC 2.0。请求和响应都带 `id`。**服务端可以主动推送通知**（没有 `id`，有 `method`）。
- 认证：**靠文件系统权限 + 同用户**（socket 0600 / pipe 的 DACL 只给当前用户）。**不**做 token（同用户即信任）。
  - 但 Windows 的命名管道默认 DACL 可能过宽 → 创建时 `SECURITY_ATTRIBUTES` 指定当前用户 + SYSTEM。**这是必需项**。
- 单连接串行；多个连接并发没事（每条线独立）。
- 最大行 16 MiB（含 blob handle，不含内容）。

### 3.2 方法与通知一览

| 方法 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `status` | — | `{version, paired, online, paused, hub, queue, storage}` | `necto status` 的骨架 |
| `devices.list` | — | `[{device_id, name, platform, online, last_seen_ms}]` | |
| `pause.set` | `{on: bool}` | `{paused}` | 全局暂停 |
| `clip.push_text` | `{text, sensitive?: bool}` | `{event_id}` | 本端推一条文本（CLI `clip --push`） |
| `clip.push_file` | `{paths: [string]}` | `{event_id}` | 本端推文件（走 drop） |
| `clip.current` | — | `{text?, kind}` | `necto clip` |
| `clip.history` | `{limit?, before_ms?, query?, kind?, device?}` | `[ClipEventView]` | 历史 |
| `clip.apply` | `{event_id}` | `{ok}` | 把历史里某条写到剪贴板 |
| `clip.pin` | `{event_id, pinned}` | `{ok}` | P2 |
| `clip.delete` | `{event_id}` | `{ok}` | P2 |
| `devices.remove` | `{device_id}` | `{ok}` | 移除 + 轮换 |
| `pair.start` | `{ttl_ms?}` | `{qr, sas?, expires_at_ms}` | 本端生成邀请码 |
| `pair.accept_qr` | `{uri}` | `{ok}` | 扫到的二维码（`necto pair` 另一台） |
| `file.send` | `{paths}` | `{transfer_ids:[…]}` | 托盘/CLI 发送 |
| `file.cancel` | `{transfer_id}` | `{ok}` | |
| `transfer.list` | — | `[TransferView]` | |
| `revoke` / `rotate` | `{device_id?}` | `{ok, epoch}` | |

**通知（server → client）**：

| `method` | `params` |
|---|---|
| `event.clip` | `{event_id, origin, kind, preview, ts}` |
| `event.device` | `{device_id, online}` |
| `event.queue` | `{pending}` |
| `event.transfer` | `{transfer_id, state, bytes_done, size}` |
| `event.paused` | `{paused}` |
| `event.error` | `{code, message}` |

### 3.3 示例（JSON-RPC）

```json
→ {"jsonrpc":"2.0","id":1,"method":"status","params":{}}
← {"jsonrpc":"2.0","id":1,"result":{"version":"0.1.0","paired":true,"online":true,"paused":false,
     "hub":"quic://192.168.1.10:4433","queue":{"pending":0},"storage":{"used":123456}}}
```

```json
← {"jsonrpc":"2.0","method":"event.clip","params":{"event_id":"0193...","origin":"ab12…","kind":0,"preview":"hi"}}
```

- 错误：标准 `{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"not paired","data":{"kind":"not_paired"}}}`；自定义 code 见 §3.4。
- **不**给 "subscribe" 方法：连接建立后服务端就推所有事件（不需要订阅）。`event.*` 对每个连接广播。

### 3.4 IPC 错误码

| code | 含义 |
|---|---|
| `-32700` | JSON 解析失败 |
| `-32601` | 方法不存在 |
| `-32602` | 参数无效 |
| `-32001` | 未配对（`not_paired`） |
| `-32002` | 未连接 NAS（`offline`） |
| `-32003` | 已暂停（`paused`） |
| `-32004` | 设备不在线/不存在 |
| `-32005` | 内容过大 |
| `-32006` | 存储失败 |
| `-32007` | 不支持的操作 |

---

## 4. `necto` CLI

对应 design.md §2.2 的动词表。**当前 `necto admin`、`pair`、`send`、`key rotate`、`revoke` 直接访问本地 SQLite/keystore；其余 `status`/`clip`/`history`/`doctor` 等设备命令尚未实现，未来走 IPC（`core/ipc` 仍未建）**。

| 命令 | 行为 | 备注 |
|---|---|---|
| `necto status` | `status` → 表格式输出：已配对?、在线设备、队列、暂停、hub | 退出码：0 正常、1 未连接、2 未配对 |
| `necto devices` / `necto ls` | `devices.list` + `transfer.list` 摘要 | design 里 `ls`="列出在线设备与待取项" |
| `necto pair bootstrap` | 空 hub 的首次引导：临时把本机 CLI 作为 bootstrap 成员，生成一次性 knot_key 并打印 QR URI；第一台设备通过 join 加入后，删除临时成员和 NAS keys.db 里的 knot_key | 仅当 hub 没有真实成员；需 `web.enabled=true` 或 `--hub`；SAS 用 `--sas`；不保留 NAS 的 knot_key |
| `necto pair invite` | 在已配对设备上生成一次性 `necto://pair` URI 并等待新设备完成（QR 默认；`--sas` 额外打印 6 位 SAS 供比对） | 直接打开本地 `necto.db`/`keys.db` 与 `core/service`，**当前不走 IPC**；`--host`/`--web-port`/`--ttl` 覆盖 URI/有效期 |
| `necto pair join <uri>` | 在未配对设备上以 QR 为输入：AllowUnpaired WSS 握手 → PairHello/Accept/Confirm → 写入 keys.db、HubBinding、inviter peer | `--hub` 覆盖 WSS URL；`--sas` 要求输入确认才算成功；`--timeout` 控制配对超时 |
| `necto clip` | `clip.current`（打印文本） | `--kind` 选项 |
| `necto clip --push <file>` | 读文件 → `clip.push_text` | 文件 ≤ inline threshold 才能"进剪贴板"；更大 → `file.send` |
| `necto send <path>` | 已实现：已配对设备经 `core/service.SendFileTo` 上传加密块到 hub CAS 并公告 FileOffer（默认广播到其他成员）；`--to <device>` 可按设备 id、唯一前缀或显示名定向（可重复/逗号分隔）；`--wait` 轮询本地 `transfers` 行并打印状态/字节进度，直到 done/failed/cancelled（`--wait-timeout` 默认 10m） | 仍只接受本地文件路径；直接打开 store/keystore；`--wait` 只观察本机持久状态，不是远程逐块回执 |
| `necto pull <id>` | 从 drop 拉取（`ChunkFetch`） | P0 可选 |
| `necto pin <id>` | `clip.pin` | P2 |
| `necto paused on\|off` | `pause.set` | |
| `necto history [--query <q>] [--limit N]` | `clip.history` | 搜索的是本机历史 |
| `necto config get/set <key> [value]` | 读/写 toml | 写走文件 |
| `necto key rotate` | 已实现：已配对设备经 `core/service.Rotate` 安装 epoch+1 key、给剩余成员发 KeyGrant 并向 hub 公告 KeyRotate；等待 DevList 同步后才允许 | 直接打开本地 store/keystore，不经 IPC |
| `necto revoke <device_id_hex>` | 已实现：拒绝未知/不活跃成员，确认后 `Rotate` 排除目标、发送 Revoke 并撤销本地 peer；hub 撤销成员表/驱逐连接 | `--yes` 跳过确认；`<device>` 当前只接受 32 位 hex device_id |
| `necto doctor` | `status` + 自检（端口、锁、磁盘、日志尾部错误） | 排错用 |
| `necto admin add <username>` | 新建 admin web 管理员账号（提示输入口令两遍） | 仅 NAS 本机；**不接命令行口令**（避免 shell 历史） |
| `necto admin passwd <username>` | 改口令，并吊销该账号全部登录会话 | 忘记口令只能在本机重置 |
| `necto admin disable <username>` | 停用账号并吊销会话 | |

- `--json` 全局开关：直接打印 IPC result。
- 退出码约定：0 成功；1 一般错误；2 参数错误；3 未连接；4 未配对；5 已暂停。
- `necto`（不带参数）→ 打印简短帮助 + `status` 摘要。
- `necto admin ...` 管的是 **admin web 的账号**（ADR-0023）——与 knot 成员 / `knot_key` 无关；旧 `necto admin-token` 已删除。

---

## 5. 日志

- 标准库 `log/slog`（JSON handler / Text handler），按天滚动、保留 7 天（`lumberjack` 或自写轮转）；stdout 在 systemd 下用 journald（`necto.toml` 的 `log.dir` 为空时）。
- 级别默认 `info`。`debug`/`trace` 要显式设置（trace 会打帧类型与大小，**不打 payload**）。
- **脱敏**：`Redacted<T>` 包装器；`impl Debug` 输出 `<redacted>`。禁止 `dbg!` 进入核心代码。
- **不记录**：剪贴板正文、文件名、token、密钥、QR 内容（没有 `--debug-names` 这类口子）。
- 可以记：`event_id, content_id, kind, size, origin, msg_id, 错误码, 状态转移`。
- 格式：`2026-12-18T11:20:00.123Z INFO necto/sync applied clip event=… origin=… kind=0 size=12`（`slog` 结构化字段）。
- 审计（[security.md](./security.md) §9）与日志分开。

---

## 6. 健康与诊断

- `necto doctor` 检查：`necto.toml` 能否解析、锁是否被占、DB 可写、磁盘剩余、mDNS 是否在广播（解析 `_necto._udp.local`）、能否连 hub（握手到 `HelloAck` 的延迟）、当前 epoch 与 `min_accepted_epoch`。
- 指标（P0 可选）：`status` 返回 `{queue.pending, storage.used, transfer.active, last_sync_ms}`。不做 Prometheus（P2 再看）。
- 日志里的一条 "sync loop stalled" 告警：若 60 s 内没有 ping 成功 → 写日志 + `event.device` 通知。

---

## 7. 测试挂钩（对测试很重要）

- **可替换时钟**：`Clock` 接口（`NowMs()` / `MonoMs()`）。测试用可注入的 `FakeClock` 触发 TTL / 重试（不是 `time.Sleep`）；`go test` 的假时钟推进由 `FakeClock` 显式驱动。
- **可替换随机**：core 内随机源是注入的 `io.Reader`（生产 = `crypto/rand.Reader`）；测试用固定 seed 的 ChaCha20 流（**仅 `_test.go`**）。
- **fake transport**：内存 channel 的 `Transport` 实现（[testing.md](./testing.md) §3）。
- **`NECTO_ROOT`**：一个临时目录，测试里每个用例一个（`t.TempDir()`）。
- **`NECTO_NO_MDNS=1`**：多进程回环测试中不让真 mDNS 互相干扰，改用显式 `hub.url` 或 `--peer addr`。
- **`NECTO_TEST_SEED`**：`device_id` / 身份种子固定（仅测试构建）。

---

## 8. 部署形态别

| 形态 | 配置 | 谁启动 |
|---|---|---|
| 桌面 Wails | 同进程 core，起 IPC server | 用户登录 / Wails 启动 |
| NAS 裸机 | `/etc/necto/necto.toml`，`nectod` 由 systemd 拉起 | systemd |
| Docker | env `NECTO_ROOT=/var/lib/necto`，卷挂载，`--config /etc/necto/necto.toml` | entrypoint → `nectod` |
| Android | 无 toml（用 `SharedPreferences` / DataStore 映射同一套键名） | 前台服务 |

---

## 9. 未决

| 项 | 说明 |
|---|---|
| `necto config set` 的并发（CLI 与 UI 同时写 toml） | 用文件锁 + `toml_edit`；P0 频率极低，先做"后写覆盖"并文档说明 |
| IPC 的认证是否够（同用户进程可读历史） | 是设计前提（同用户 = 同信任域）；P2 可加 socket 凭证校验（`SO_PEERCRED`） |
| 日志轮转策略的精确实现 | `log/slog` + 日期滚动文件（`lumberjack`），保留 7 天（自实现清理） |
| 是否内置 "necto daemon run" | 给桌面 CLI 独立使用的备用入口（P1） |
