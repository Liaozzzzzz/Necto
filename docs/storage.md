# 存储与数据模型

> 适用版本：`0.1.0-dev.1`。本文描述“数据存在哪里、如何关联、如何清理”；字节级线格式见 [protocol.md](./protocol.md)，文件传输流程见 [transfer.md](./transfer.md)。

## 1. 存储边界

每台设备只有一组本地数据目录（默认 `storage.root`，桌面端使用平台用户数据目录）：

| 文件 / 目录  | 归属                               | 当前内容                                                                       |
| ------------ | ---------------------------------- | ------------------------------------------------------------------------------ |
| `necto.db`   | 桌面端本地库                       | 本机剪贴板历史、item、组、设备、outbox、投递账本、传输、文件夹同步、权限与 FTS |
| `hub.db`     | 服务器库                           | 成员、信封队列、收件人状态、KeyGrant、回执、审计、管理员与会话                 |
| `keys.db`    | 桌面端与服务器各自持有             | 设备身份与组密钥；由 `KeyProvider` 提供 KEK 后加密保存                         |
| `chunks/`    | 桌面端与服务器各自的 CAS           | 加密文件块                                                                     |
| `master.key` | 服务器与桌面默认的 KeyfileProvider | 32 字节 KEK；应限制为当前用户可读                                              |

这些存储之间**没有跨库外键，也没有跨库事务**。逻辑关联靠 `group_id`、`epoch`、`msg_id`、`origin_device/origin_id`、`content_id` 等 ID 维持。客户端与服务器可以处于同一个逻辑组，但各自保存独立账本。

三个 SQLite 库都使用**版本化 SQL 迁移**。空文件首次打开时按版本顺序执行当前迁移链；已有文件会应用尚未执行的更高版本迁移。当前三个库都只有 `v0001` 初始 schema（`user_version = 1`）；数据库版本高于当前二进制支持的版本时会拒绝打开。需要重新初始化时，应备份后删除对应数据库文件（`keys.db` 丢失会使本机身份与组密钥无法恢复）。

本地 `necto.db` 不是加密数据库：剪贴板正文与搜索索引以明文（或可检索形式）保存，依赖目录 `0700`、文件 `0600` 与操作系统账户隔离。`keys.db` 只保护身份私钥与组密钥不落明文；它不加密历史内容。

## 2. 核心领域模型

### 2.1 设备与组

- **设备**有一条长期身份：Ed25519 签名密钥、独立 X25519 密钥，以及由 Ed25519 公钥派生的 16 字节 `device_id`。
- **组（group）**是加密、授权和投递的作用域。本地库允许 **0 或 1 个共享组**（服务器设备网络）和 **0..N 个本地组**（恰好两台设备、仅局域网）。
- 共享组由服务器管理成员关系，密钥可以轮换；本地组 `epoch` 恒为 1，不进行密钥轮换。
- 本地组在邀请阶段是 `pending`，不参与 fan-out、设备列表和内容应用；邀请到期或被取消后，组行和组密钥一起删除。`active` 才是可用组；解除后进入 `left`/`revoked`。
- `group_members` 保存组内成员的设备 ID、公钥、显示信息、能力和状态。跨组的展示信息落在 `devices` 表；本地库已不再维护旧的全局 `peers` 表。
- 共享组与本地组可以同时存在；服务器只认识自己的共享组成员，**服务器进程本身不持有组内容密钥，也不保存组密钥**。

### 2.2 Item、内容与 copy

- 用户的一次本地复制/发送动作是一个 **item**，使用随机 16 字节 `origin_id` 与发起设备 ID 组成跨设备主键 `(origin_device, origin_id)`。
- 内容按 `content_id = BLAKE3("necto/1/content" ‖ kind ‖ 0x00 ‖ payload)` 寻址。相同内容的两次复制仍有两个 item；内容行可能复用。
- 每个组投递一份独立的 **copy**：有自己的组内 `seq`、信封 `msg_id`、outbox 行与投递账本。`item_groups` 是该 item 出现过的组的并集，不是独立的 copy 表。
- 文件 item 通过 `transfers` 表现；同一逻辑文件跨组 fan-out 时共用 `origin_id`，但每组有独立 `transfer_id`、传输行和收件人目标。
- 收到同一 `(origin_device, origin_id)` 的第二个 copy 时只补组来源，不新增历史、不重复应用；若该主键已有不同 `content_id`，拒绝覆盖。
- 历史表里的 `event_id`（UUIDv7）是本机事件标识；`seq` 在捕获表中是本地计数，线上则是**每组独立计数**。原始 `(origin, seq)` 不再有全局唯一约束，防重由组内 `seen_messages`、`msg_id` 与 item 键共同完成。

### 2.3 Item 状态

置顶、取消置顶、删除（以及协议预留的已读）是 item 级状态（`item_state`），不是单个 copy 的状态：

- 合并依据 `(lamport, actor, action_id)`：pin/unpin 要求 Lamport 严格更大；delete 使用 `>=` 合并并永久压过迟到的 pin/read。
- `item_state_actions` 对 `action_id` 去重，并与状态读取/合并/写回放在**同一个事务**中；进程内另有互斥锁避免并发覆盖。
- 状态事件只发给出现过该 item 的组，不跨组转发。收到未知 item 或未知组的状态会进入 `pending_item_states`，等后续 copy 到达再关联。
- 删除墓碑保留 30 天；墓碑存在时迟到的内容只补组，不复活历史。状态事件发生时会记录去重动作，动作记录也保留 30 天。
- 当前仅实现 pin/unpin/delete；`item_state.read` 只有协议编解码和合并分支，没有实际写入者。

### 2.4 投递与传输账本

- **outbox**（本地）以 `msg_id` 为主键保存完整信封 CBOR、组、状态、重试次数与下次重试时间。状态：0 pending、1 sent（定义了但无写入路径）、2 acked、3 failed、4 expired。
- **deliveries**（本地）以 `(msg_id, peer_id)` 为主键，表达每个收件人的应用级结果：queued、sent、acked、skipped、stored（敏感内容只入库）、failed、rejected、expired。终态不可回退；重试只重置可重试行。
- 服务器 `envelopes` 以自增 `envelope_id` 为主键，并有 `(sender, msg_id)` 唯一约束；`envelope_recipients` 保存每个目标设备的投递状态，当前实际只写 `queued → delivered/expired`。
- 传输表 `transfers` 以 `transfer_id` 为主键，保存组、方向、offer、manifest、进度、替换策略与接受时间；`file_targets` 以 `(transfer_id, peer_id)` 为键，保存每个收件人的进度和终态。
- 本地 outbox 的 acked 只表示发送端认为该行已结清、不再上传/重发；它可由服务器 EnvelopeAck、LAN 直投成功或全部 deliveries 已终态触发，不等于对方已应用。真正的“对方已收到/已应用”由 deliveries 的 ClipAck 结果表达。

## 3. 本地数据库（`necto.db`）

当前 `user_version = 1`。连接参数为 WAL、`synchronous=FULL`、外键开启、单连接串行访问，写事务使用 `BEGIN IMMEDIATE`。启动时按文件名中的版本号读取并执行尚未应用的迁移；每个版本独立事务并写入 `user_version`。当前只有初始迁移 `v0001_init.sql`。

核心表：

| 表                                                            | 用途                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------- |
| `groups` / `group_members` / `devices`                        | 组生命周期、成员、跨组设备展示信息                       |
| `clip_contents`                                               | 按 `content_id` 保存内容、大小、敏感/降级标记、blob 引用 |
| `items` / `item_groups` / `item_state` / `item_state_actions` | item 身份、出现过的组、合并后的状态、动作去重            |
| `tombstones` / `pending_item_states`                          | 删除保留与状态乱序/先到缓存                              |
| `clip_events`                                                 | 本机事件与 item 的映射、来源、接收/应用状态、敏感标记    |
| `clip_fts`                                                    | FTS5 trigram 索引，只索引非敏感文本/HTML                 |
| `outbox` / `deliveries`                                       | 待发信封与逐收件人结果                                   |
| `seen_messages` / `applied_fingerprints`                      | 组内消息防重与写回剪贴板的短时防回环                     |
| `transfers` / `file_targets`                                  | 文件传输及逐目标状态                                     |
| `folder_files` / `file_versions`                              | 文件夹同步状态与版本/回收站                              |
| `key_grants_out`                                              | 发起方对 KeyGrant 的发送与确认跟踪                       |
| `peer_permissions` / `permission_defaults`                    | 每设备与会话默认的发送/接收内容掩码                      |
| `applied_...` 之外的 `meta`                                   | 本地 device_id、seq、暂停状态等元数据                    |

完整初始 schema 在 `core/localstore/migrations/v0001_init.sql`。后续 schema 变更以新的 `vNNNN_*.sql` 文件追加，不修改已应用的迁移。

### 3.1 事务与恢复边界

- 内容 upsert、FTS、事件、item 和本地 seq 在一个事务中；outbox 与 deliveries 在一个事务中；item 状态动作去重与状态写回在一个事务中。
- **捕获与 fan-out 不是同一事务**：本地 item 提交后、为该 item 写各组的 outbox 之前崩溃，会留下没有 outbox 的本地 item；没有自动补账。
- fan-out 中 outbox/deliveries 提交、`item_groups` 并集写入、以及 CAS 文件写入都是分开的步骤；崩溃可能留下无数据库引用的块或短期账本不一致。
- SQLite 与 CAS 无跨介质事务。CAS 的 Put 只保证单块文件自身原子落盘；删除/回收不参与数据库事务。
- 连接恢复会清除 outbox 的发送租约，重发尚未结清的行；传输进度在 active 状态内单调增加。

## 4. 服务器数据库（`hub.db`）与密钥库（`keys.db`）

### 4.1 `hub.db`

当前 `user_version = 1`。一个服务器进程只服务一个组：`hub.Open` 会恢复当前 group id，并拒绝不一致的成员组。

| 表                                                       | 用途                                                 |
| -------------------------------------------------------- | ---------------------------------------------------- |
| `members`                                                | 共享组成员、公钥、平台、能力、在线活跃信息           |
| `envelopes` / `envelope_recipients`                      | 密文信封队列、路由所需明文头、逐设备投递状态         |
| `key_grants` / `key_ack_receipts`                        | 加密 KeyGrant 队列与已确认回执                       |
| `audit_log` / `admins` / `admin_sessions`                | 管理台审计、账号与会话                               |
| `kv`                                                     | 服务器元数据                                         |
| `chunks` / `chunk_refs` / `manifests` / `drops` / `acks` | 当前 schema 中保留但未使用的表；实际块在文件系统 CAS |

- 完整初始 schema 在 `core/store/migrations/v0001_init.sql`；后续变更以新的 `vNNNN_*.sql` 文件追加。
- `envelopes` 行在过期后不删除：每 10 分钟标记 `state = 1`，未投递的 recipient 标记为 expired；过期 7 天后清空信封正文，但保留 `(sender, msg_id)` 行作为幂等墓碑。
- `key_grants` 默认 30 天过期，过期 queued 行清理；已 ack 行通常保留，直到成员撤销时按收件人清理。回执送达后不清理。
- 管理台显示的存储统计来自 `hub.db` 与 CAS；`storage.quota_bytes` 目前只用于展示，不是入队/写块的强限制。

### 4.2 `keys.db`

当前 `user_version = 1`。每个设备/服务器有独立文件：

- `device_identity`（固定 id=1）保存设备身份的 Ed25519 seed 与 X25519 私钥，外加随机 nonce；内容由 KEK 以 XChaCha20-Poly1305 + 独立 AAD 封装。
- `group_keys` 以 `(group_id, epoch)` 为主键保存组密钥的密文；密钥从 KEK 外部提供，不存于本库。
- 服务器只写 `device_identity`（以及必要的 hub 元数据），不保存组密钥。
- 完整初始 schema 在 `core/keystore/migrations/v0001_init.sql`；后续变更以新的 `vNNNN_*.sql` 文件追加。
- 旧 epoch 密钥的常规清理只删除**低于 `current - 1` 且超过保留期**的行，始终保留上一 epoch 以解迟到内容；离开组、撤销组或 pending 组到期会删除该组全部密钥。

## 5. CAS、分块与去重

### 5.1 文件块存储

CAS 根为 `<root>/chunks`，路径为：

```text
chunks/<ciphertext_hex[0:2]>/<hex[2:4]>/<64-hex>
```

- 地址是 `BLAKE3(ciphertext)`，不是明文哈希；写入时重算地址并校验，临时文件 fsync 后原子 rename，同址异文报损坏。
- 读取时重新校验地址并更新 mtime；`Sweep` 只删除 mtime 早于截止时间、文件名合法的已发布块，跳过临时文件。
- **没有引用计数**。

### 5.2 分块与密钥

FastCDC 参数固定为最小 64 KiB、平均 256 KiB、最大 512 KiB；Gear 表由 BLAKE3 派生的固定表生成，平均前 20 位掩码、平均后 17 位掩码。CID 为 `BLAKE3("necto/1/cid" ‖ LE32(plain_len) ‖ plaintext)`；块密钥由 `group_key` 与 CID 通过 HKDF 派生。

- **普通文件投递**：块的 AEAD AAD 绑定 `transfer_id ‖ index ‖ offset ‖ 密文长度`，所以相同明文在不同 transfer 或不同位置会产生不同密文和不同 CAS 地址。只有**同一 transfer 的重试/续传**能命中已有块，不能跨文件去重。
- **文件夹同步**：使用按内容寻址的 `SealContent` 路径，AAD 固定为 `necto/1/sync-chunk`，因此同一组、同一 epoch 内可以跨文件、跨版本去重。
- 去重还受组密钥 epoch 隔离；换 epoch 后 CID/密钥组合变化，旧块不会被新 epoch 直接复用。
- Manifest 版本 1，`Chunker` 允许 FastCDC 或整文件；`Compress=zstd` 目前只是保留字段，未实现压缩。

### 5.3 配额、GC 与当前缺口

- `storage.quota_bytes` 默认 20 GiB，但当前没有写入拒绝路径；`ErrQuota` 仅保留为协议常量。
- `storage.gc_grace_hours` 没有读取方。
- 服务器由 `nectod` 每 10 分钟按 `retention.file_ttl_hours`（默认 24 小时，0 关闭）清理 CAS；本地桌面端和 `necto folder` 没有等价的定期 CAS 清理，发送/接收留下的块可能长期滞留。
- 本地数据库、服务器数据库不存文件明文块；服务器端的旧 `chunks` 表不参与当前文件传输。

## 6. 保留与清理

默认值来自 `core/config/config.go`，其中部分键名是历史命名，实际作用范围如下：

| 对象                         | 默认                          | 实际行为                                                                                                    |
| ---------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 本地剪贴板历史               | 30 天 / 5000 条               | 置顶不删；先删过期，再删未置顶的多余条目，最后清理无引用的 content；由桌面采集/主动发送触发，没有独立定时器 |
| 本地 FTS                     | 随内容                        | 内容删除时由触发器清理；敏感内容不进入 FTS                                                                  |
| 本地 outbox / deliveries     | 信封 TTL 7 天；终态保留 30 天 | 过期标记 expired；终态行由每日账本清理删除，只在共享连接重试循环中调用；纯本地组不会执行该清理              |
| KeyGrant（发端）             | 7 天投递窗口 / 30 天保留      | 重发到 ack 或过期；30 天后清理；receiver 的服务器 KeyGrant 默认 30 天                                       |
| item 墓碑 / pending / action | 30 天 / 7 天 / 30 天          | 由每日账本清理处理；删除墓碑在 30 天内阻止复活                                                              |
| 文件传输行                   | 终态记录约 30 天              | 桌面启动时清理终态 done/failed/cancelled；rejected 状态当前不会被该 SQL 选中，`file_targets` 也未级联清理   |
| 文件夹版本与回收站           | 版本 30 天，回收站 7 天       | 扫描时按 `retention.version_days` / `trash_days` 清理，仅删除归档目录内的实体文件                           |
| 服务器信封                   | 7 天默认队列保留              | 过期后标记、清正文，但保留幂等墓碑行                                                                        |
| 服务器文件块                 | 24 小时 TTL                   | 仅 `nectod` 按 `retention.file_ttl_hours` 清扫                                                              |
| 服务器 KeyGrant              | 默认 30 天                    | queued 到期清理；已确认回执不清理                                                                           |
| 旧 epoch 组密钥              | 30 天                         | 只删低于 `current-1` 且超过保留期的密钥；保留上一 epoch                                                     |

部分键不是严格的全局配置：`queue.envelope_ttl_hours` 只在信封头 `ttl_ms=0` 时作为服务器回退；客户端普通剪贴板/控制信封自行使用 7 天 TTL。`queue.retry_backoff` 也尚未在所有重试路径中作为统一调度器使用。

## 7. 对实现与文档的约束

- 新增持久字段时，先确定它属于 `necto.db`、`hub.db` 还是 `keys.db`；三库不共享 schema，也不做跨库事务。
- 不要用 `content_id` 作为 item 身份，不要把 `msg_id` 当作跨组事件标识，不要把 `item_groups` 当成独立的 copy 表。
- schema 变更通过新增带下一版本号的迁移文件实现；每个迁移必须在独立事务中可执行，并保持从上一版本升级的测试。不要修改已发布的迁移文件。
- 清理逻辑必须说明触发点、是否只针对共享组、是否保留墓碑，以及配置键是否真的生效。当前实现中“配置已存在”不等于“所有路径都会执行”。
- 任何去重描述都要区分普通文件投递（transfer 内重试）与文件夹同步（组/epoch 内内容寻址）。

## 8. 实现索引

- 本地库与迁移：`core/localstore/`、`core/localstore/migrations/`、`core/sqlmigrate/`
- 服务器库与迁移：`core/store/`、`core/store/migrations/`、`core/hub/`
- 密钥库与迁移：`core/keystore/`、`core/keystore/migrations/`
- CAS 与分块：`core/cas/`、`core/chunk/`、`core/manifest/`
- 内容模型与状态：`core/service/itemstate.go`、`core/service/groups.go`、`core/service/*ledger*`、`core/service/files.go`
- 文件夹存储：`core/localstore/foldersync.go`、`core/service/folders.go`
