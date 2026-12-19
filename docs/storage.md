# 存储设计

> 配套：[design.md](../design.md) §7.6/§8、[protocol.md](./protocol.md) §8、[transfer.md](./transfer.md)。
> 两类落盘：**设备本地库**（每台设备一份 SQLite）与 **NAS 库**（hub，一份 SQLite + CAS 目录）。
> 两者 schema 不共享，只共享 `content_id` / `chunk_id` 这类地址定义。**别把 hub 的 schema 塞进设备库。**

---

## 1. 目录布局

| | 设备（Win / macOS / Linux 桌面） | NAS |
|---|---|---|
| 数据根 | `%LOCALAPPDATA%\necto` / `~/Library/Application Support/necto` / `~/.local/share/necto` | `/var/lib/necto` |
| 配置 | 同根 `necto.toml` | `/etc/necto/necto.toml` |
| 数据库 | `necto.db`（+ `-wal` `-shm`） | `hub.db` |
| 密钥 | `keys.db` | `keys.db` |
| 块存储（CAS） | `chunks/`（本端发/收的缓存） | `chunks/`（权威副本） |
| 临时 | `tmp/`（跨文件系统时先写到这再 rename） | `tmp/` |
| 日志 | `logs/nectod-YYYYMMDD.log`（滚动 7 份，无正文） | `logs/` |
| 锁 | `nectod.lock` | `nectod.lock` |
| IPC | Windows `\\.\pipe\necto`；Unix `nectod.sock` | `/run/necto/nectod.sock` |

- 所有写入 **先写 `tmp/` 同盘再 `rename`**（原子）；`fsync` 由 SQLite 的 `synchronous=FULL`（或 `NORMAL` + WAL，见 §6）负责。
- 目录权限 `0700`（Windows 走 ACL：当前用户完全控制）。
- 临时文件名用随机名；不要在临时文件名里带原文件名。

### 1.1 CAS 路径分片

```
chunks/<2 hex>/<2 hex>/<chunk_id 的 hex(64)>
```

- 两层各 2 个 hex 字符（256×256=65536 个目录，单层目录条目 ≤ 几千）。
- **内容 = 密文块**（不是明文）：`chunk_id = BLAKE3(ciphertext)`。读出来先按 AAD 解密。
- 文件权限 `0600`。**不要** `chmod 0644`。

> **实现现状**：`core/cas` 已实现上述目录与地址规则。`Put` 先验证 `BLAKE3(ciphertext) == id`，在目标分片目录创建 0600 临时文件、fsync 后原子 rename；相同地址重复写幂等，地址处已有不同字节时报 `ErrCorrupt`。`Get` 重新校验地址并拒绝损坏内容，`Has` 只用于便宜的存在性查询；`Delete` 幂等。目录 0700/文件 0600 在 POSIX 上由测试覆盖。`Get` 刷新 mtime 作为“最后使用”信号；`Sweep(cutoff)` 删除最后上传/读取早于 cut-off 的发布块，`UsageBytes` 提供用量；**按引用计数的 GC、配额强校验和孤儿文件扫描仍未接入**（见 §5）。`nectod` 以 `core/cas` 打开 `<storage.root>/chunks`，QUIC 与 WSS `BLOB_CHUNK` 上传和 `ChunkFetch` 回包共用这个实例；后台按 `file_ttl_hours` 调用 `Sweep`；NAS 仍只看到密文。

---

## 2. SQLite 通用约定

- `PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`
- 迁移：`PRAGMA user_version` 单调递增 + 内置迁移列表（`migrations/v0001.sql` …）。启动时 `user_version` 比代码新 → 拒绝启动（防降级写坏数据）。
- 时间：`INTEGER` 毫秒（Unix epoch）。
- 二进制 ID：`BLOB`（不是 TEXT 的 hex）。
- 布尔：`INTEGER 0/1`。
- 每张表尽量带 `knot_id BLOB NOT NULL`（ADR-0011：v1 恒为唯一值，为多 knot 留路）。

---

## 3. 设备本地库 `necto.db`

### 3.1 表

```sql
-- 本机身份 + 各类设置（非秘密）
CREATE TABLE meta (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL
);
-- 例：('schema','1'), ('knot_id', hex), ('device_id', hex), ('seq.next', '42'),
--     ('paused','0'), ('min_accepted_epoch','3')

-- 成员/对端（含离线）
CREATE TABLE peers (
  device_id     BLOB PRIMARY KEY,
  knot_id       BLOB NOT NULL,
  name          TEXT NOT NULL,
  platform      INTEGER NOT NULL,          -- 0 win 1 mac 2 linux 3 android 4 nas
  id_pub        BLOB NOT NULL,             -- Ed25519 公钥
  x_pub         BLOB NOT NULL,             -- X25519 公钥
  capabilities  INTEGER NOT NULL DEFAULT 0,
  joined_at     INTEGER NOT NULL,
  last_seen_ms  INTEGER,
  online        INTEGER NOT NULL DEFAULT 0,
  trusted       INTEGER NOT NULL DEFAULT 1, -- 0 = 已移除（保留行以便显示/审计）
  is_self       INTEGER NOT NULL DEFAULT 0,
  removed_at    INTEGER
);

-- 剪贴板事件（一次"复制"）
CREATE TABLE clip_events (
  event_id       BLOB PRIMARY KEY,          -- UUIDv7 (16)
  knot_id        BLOB NOT NULL,
  origin         BLOB NOT NULL,             -- device_id
  seq            INTEGER NOT NULL,
  content_id     BLOB NOT NULL,
  kind           INTEGER NOT NULL,
  created_at_ms  INTEGER NOT NULL,          -- 来源端时间，仅展示
  received_at_ms INTEGER NOT NULL,          -- 本端收到的时间，排序用
  sensitive      INTEGER NOT NULL DEFAULT 0,
  degraded_from  INTEGER,
  pinned         INTEGER NOT NULL DEFAULT 0,
  preview        TEXT,
  ttl_ms         INTEGER NOT NULL DEFAULT 0,
  expires_at_ms  INTEGER,
  apply_state    INTEGER NOT NULL DEFAULT 0, -- 0=new 1=applied 2=skipped 3=failed
  apply_result   TEXT,
  applied_at_ms  INTEGER
);
CREATE UNIQUE INDEX idx_clip_events_origin_seq ON clip_events(origin, seq);
CREATE INDEX idx_clip_events_time ON clip_events(received_at_ms DESC);
CREATE INDEX idx_clip_events_content ON clip_events(content_id);

-- 内容（去重后的正文/引用）
CREATE TABLE clip_contents (
  content_id     BLOB PRIMARY KEY,
  knot_id        BLOB NOT NULL,
  kind           INTEGER NOT NULL,
  size           INTEGER NOT NULL,           -- 明文字节数
  inline         BLOB,                       -- ≤256 KiB 时非空（明文）
  blob_id        BLOB,                       -- >256 KiB 或 file-list 时指向 blob/manifest
  mime           TEXT,
  preview        TEXT,
  created_at_ms  INTEGER NOT NULL,
  last_used_ms   INTEGER NOT NULL
);

-- 防回环：本端刚刚应用过的内容指纹
CREATE TABLE applied_fingerprints (
  fingerprint    BLOB PRIMARY KEY,          -- BLAKE3("necto/1/applied" ‖ content_id)（protocol.md §7.1）
  content_id     BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL
);

-- 入站去重（msg_id/event_id 全量，不只是队列期）
CREATE TABLE seen_messages (
  msg_id         BLOB PRIMARY KEY,
  seen_at_ms     INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL
);

-- 出站队列（未获 NAS 持久确认之前都在）
CREATE TABLE outbox (
  msg_id         BLOB PRIMARY KEY,
  kind           TEXT NOT NULL,              -- 'clip' | 'ack' | 'file' | 'keygrant'
  recipients     TINYINT NOT NULL,           -- 0 = 广播
  payload        BLOB NOT NULL,              -- 已序列化的 Envelope CBOR（含密文）
  created_at_ms  INTEGER NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=pending 1=sent 2=acked 3=failed
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_try_ms    INTEGER,
  last_error     TEXT
);
CREATE INDEX idx_outbox_state ON outbox(state, next_try_ms);

-- 每事件的投递状态（哪些成员已应用）
CREATE TABLE deliveries (
  event_id       BLOB NOT NULL,
  peer_id        BLOB NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=queued 1=sent 2=acked 3=skipped 4=failed
  updated_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (event_id, peer_id)
);

-- 传输（文件）
CREATE TABLE transfers (
  transfer_id    BLOB PRIMARY KEY,
  direction      INTEGER NOT NULL,          -- 0=in 1=out
  state          INTEGER NOT NULL DEFAULT 0,-- 0=offer 1=active 2=done 3=failed 4=cancelled
  name           TEXT NOT NULL,
  size           INTEGER NOT NULL,
  mime           TEXT,
  blob_id        BLOB,
  manifest_digest BLOB,
  local_path     TEXT,                      -- 落盘位置（in 完成时）
  created_at_ms  INTEGER NOT NULL,
  updated_at_ms  INTEGER NOT NULL,
  bytes_done     INTEGER NOT NULL DEFAULT 0,
  error          TEXT
);

-- 本端信任的 audit 环（最近 1000 条）
CREATE TABLE audit_ring (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms          INTEGER NOT NULL,
  action         TEXT NOT NULL,
  target         TEXT
);
```

> **实现现状（v0.3）**：`core/localstore` 目前实现的是运行所需的最小子集。迁移 v0003 的 `peers` 使用
> `joined_at_ms`、`last_seen_ms`（可空）、`state`（0=active、1=revoked）、`revoked_at_ms`；公钥（`id_pub` / `x_pub`）与
> `knot_id` 存在后不可改，`UpsertPeer` 不会复活已撤销成员，撤销只经 `RevokePeer`。`online`、`is_self`、`removed_at`
> 等设计列尚未加入。旧库的随机 `device_id` 不会被 `BindDeviceID` 悄悄替换；身份接入时必须先绑定；
> 已经写入随机值的库需要显式迁移/重建。
> `core/localstore` 迁移 v0006 已加入 `transfers`（方向/状态、FileOffer/manifest、blob/path/error）；`core/service.resumeTransfers` 重启后从 CAS 重建可用块并只拉缺口。迁移 v0007 新增 `key_grants_out(grant_id, knot_id, epoch, grant_to, body, state, attempts, next_try_ms, created_at_ms, expires_at_ms, acked_at_ms, last_error)`：保存本机作为发起方发出的 KeyGrant 原 seal body，`state` 为 pending(0)/acked(1)/expired(2)，`Rotate` 先落账再发送，重连/周期 ticker 按退避重发；只有匹配 grant_id 与 epoch 的 KeyAck 才置 acked，30 天到期置 expired。迁移 v0008 建 `deliveries(event_id, peer_id, msg_id, state, attempts, next_try_ms, created_at_ms, updated_at_ms, expires_at_ms, acked_at_ms, reason, last_error)`，主键 `(event_id, peer_id)`：发送时对本地已知 active peers 每人登记一行，`state` 为 queued(0)/sent(1)/acked(2)/skipped(3)/failed(4)；`EnvelopeAck` 只把 queued 推进到 sent，只有收件人的应用层 ClipAck 才置终态。`EnqueueOutboxWithDeliveries` 在同一事务里写 outbox 与 deliveries。迁移 v0009 给 `transfers` 增加 `accepted_at_ms`（收到 accept 的持久时间，lazy 重试/恢复的依据）与 `upload_policy`（`eager`/`lazy`，旧行默认 `eager`）；`bytes_done` 记录发送端已上传的 manifest 前缀（也是接收端已校验字节数）。
> 迁移 v0004 会把旧的本机 `SHA-256(kind‖0‖inline)` 地址重写为 necto/1 的 BLAKE3 `ContentId`（Go 迁移钩子在同一事务内执行）；`InsertRemoteText` 写入远端事件但不改本地 `seq.next`，重复 `event_id` 或 `(origin,seq)` 返回 `ErrDuplicateEvent`。迁移 v0005 新增 `outbox` 及待发/退避/ack/fail 接口，供同步引擎在收到 NAS 的 EnvelopeAck 前保留完整信封。

### 3.2 索引与查询

FTS5（design §7.6）：**内容寻址表不直接做 FTS**，单独建影子表：

```sql
CREATE VIRTUAL TABLE clip_fts USING fts5(
  body, content='clip_fts_content', tokenize='unicode61 remove_diacritics 2'
);
CREATE TABLE clip_fts_content (
  content_id BLOB PRIMARY KEY,
  body TEXT NOT NULL          -- 只对文本类内容建
);
```

- 写入：内容入库时（仅 `kind` ∈ {text, html}，且**非 sensitive**）`INSERT INTO clip_fts_content` + 触发器同步。
- 查询：`SELECT content_id FROM clip_fts WHERE clip_fts MATCH ? ORDER BY rank LIMIT 50`，再 join `clip_contents`。
- **中文分词**：`unicode61` 不切中文词。v1 的临时方案：`body` 里插入字符间空格（bigram 生成列）或 `trigram` 分词器。**决定：用 `trigram` 分词器**（SQLite ≥3.34 自带，`tokenize='trigram'`），代价是查询串至少 3 字符。这比自造 bigram 简单，且对中英文都工作。

### 3.3 排序语义

- "最近" = `ORDER BY received_at_ms DESC, event_id DESC`。**不要**用 `created_at_ms`（时钟不可靠，design §8.3）。
- 同一 origin 的 `seq` 单调；用 `(origin, seq)` 做唯一键防重复插入。
- 归档/清理：`expires_at_ms < now` → 删 `clip_events` 行 → 若无其他 event 引用该 content 且 content 已超 `last_used_ms + retention` → 删 `clip_contents`（先删 FTS 行）。

### 3.4 设备密钥库 `keys.db`（v1）

`keys.db` 与 `necto.db` 分开（[security.md](./security.md) §5.4）：只有密文，不存 KEK。表：

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE device_identity (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  device_id     BLOB NOT NULL,              -- 16 B；明文派生值，用来核对
  nonce         BLOB NOT NULL,              -- 24 B 随机
  ciphertext    BLOB NOT NULL,              -- XChaCha20-Poly1305(KEK, ...)
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE knot_keys (
  knot_id      BLOB NOT NULL,               -- 16 B
  epoch        INTEGER NOT NULL,
  nonce        BLOB NOT NULL,               -- 24 B 随机
  ciphertext   BLOB NOT NULL,
  stored_at_ms INTEGER NOT NULL,
  PRIMARY KEY (knot_id, epoch)
);
```

- `device_identity` 明文是规范 CBOR `{1: version=1, 2: ed25519_seed(32), 3: x25519_private(32), 4: device_id(16)}`；
  AAD = `"necto/1/keys/identity" ‖ device_id`。`knot_keys` 明文是 32 字节 epoch key；AAD = `"necto/1/keys/knot" ‖ knot_id ‖ epoch(u32 BE)`。
  每个记录独立随机 nonce，KEK 直接作 XChaCha20-Poly1305 密钥（KEK 由 OS keystore / 显式 keyfile 提供，长度 32 B）。
- 同一 `(knot_id, epoch)` 只能对应一个 key：重复写入相同 key 幂等；不同 key 必须报错（不得静默替换）。删除旧 epoch 由调用方按 30 天保留策略显式执行。
- `keys.db` 文件模式 0600（目录 0700）；`user_version = 1`。KEK 无法取到时必须失败，不能生成明文替代。`core/keystore` 的
  `LoadIdentity`/`LoadKnotKeys` 在 KEK 不对或密文/AAD 被改时返回错误；`LoadOrCreateIdentity` 绝不在已有（哪怕已损坏的）身份上覆盖。

---

## 4. NAS 库 `hub.db`

### 4.1 表

```sql
-- 成员（信任来源）
CREATE TABLE members (
  device_id     BLOB PRIMARY KEY,
  knot_id       BLOB NOT NULL,
  name          TEXT NOT NULL,
  platform      INTEGER NOT NULL,
  id_pub        BLOB NOT NULL,
  x_pub         BLOB NOT NULL,
  capabilities  INTEGER NOT NULL DEFAULT 0,
  joined_at_ms  INTEGER NOT NULL,
  last_seen_ms  INTEGER,
  state         INTEGER NOT NULL DEFAULT 0,  -- 0=active 1=revoked
  revoked_at_ms INTEGER,
  revoked_by    BLOB
);

-- 信封（内容层密文，NAS 不能解密）
CREATE TABLE envelopes (
  envelope_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_id         BLOB NOT NULL,              -- (sender,msg_id) 幂等键
  sender         BLOB NOT NULL,
  knot_id        BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  thread_id      BLOB,                       -- 可选逻辑分组提示（文件传输=transfer_id）；NULL/空按 msg_id 归组
  body_type      INTEGER NOT NULL,
  sent_at_ms     INTEGER NOT NULL,
  ttl_ms         INTEGER NOT NULL,
  expires_at_ms  INTEGER,                    -- NULL = 不过期（文件类）
  received_at_ms INTEGER NOT NULL,
  body           BLOB NOT NULL,              -- 完整 Envelope 的规范 CBOR
  body_len       INTEGER NOT NULL,           -- 密文 body 长度（用于配额/指标）
  state          INTEGER NOT NULL DEFAULT 0, -- 0=active 1=expired 2=all_acked
  UNIQUE(sender, msg_id)
);
CREATE INDEX idx_envelopes_expiry ON envelopes(state, expires_at_ms);
CREATE INDEX idx_envelopes_thread ON envelopes(thread_id, envelope_id);

CREATE TABLE envelope_recipients (
  envelope_id    INTEGER NOT NULL REFERENCES envelopes(envelope_id) ON DELETE CASCADE,
  device_id      BLOB NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=queued 1=delivered 2=acked 3=rejected 4=expired
  delivered_at_ms INTEGER,
  acked_at_ms    INTEGER,
  PRIMARY KEY (envelope_id, device_id)
);
CREATE INDEX idx_recipients_device ON envelope_recipients(device_id, state);

-- 块（CAS，密文）与引用
CREATE TABLE chunks (
  chunk_id       BLOB PRIMARY KEY,           -- BLAKE3(ciphertext)
  epoch          INTEGER NOT NULL,
  cipher_len     INTEGER NOT NULL,
  plain_len      INTEGER NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  last_used_ms   INTEGER NOT NULL,
  gc_after_ms    INTEGER                      -- NULL = 不可回收（有引用或 pin）
);
CREATE INDEX idx_chunks_gc ON chunks(gc_after_ms);

CREATE TABLE chunk_refs (
  chunk_id       BLOB NOT NULL,
  ref_kind       INTEGER NOT NULL,           -- 0=manifest 1=drop(文件投递) 2=pin
  ref_id         BLOB NOT NULL,              -- manifest_digest / transfer_id / pin id
  PRIMARY KEY (chunk_id, ref_kind, ref_id)
);
CREATE INDEX idx_chunk_refs_ref ON chunk_refs(ref_kind, ref_id);

-- 文件清单（密文，内容层）
CREATE TABLE manifests (
  manifest_id    BLOB PRIMARY KEY,           -- BLAKE3(canonical manifest CBOR) 或 digest
  knot_id        BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  body           BLOB NOT NULL,              -- XChaCha20 密文
  name           TEXT,                       -- 密文（k_meta[epoch]）；见 §4.3
  created_at_ms  INTEGER NOT NULL
);

-- 投递条目（drop）：能被取走的文件实体
CREATE TABLE drops (
  drop_id        BLOB PRIMARY KEY,           -- transfer_id
  manifest_digest BLOB NOT NULL,
  submitter      BLOB NOT NULL,
  name           BLOB NOT NULL,              -- 密文名字（只有成员可解）
  size           INTEGER NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=available 1=claimed 2=deleted
  created_at_ms  INTEGER NOT NULL,
  expires_at_ms  INTEGER,
  keep_seed      INTEGER NOT NULL DEFAULT 1
);

-- 已应用 ack（按设备）
CREATE TABLE acks (
  msg_id         BLOB NOT NULL,
  device_id      BLOB NOT NULL,
  result         INTEGER NOT NULL,
  acked_at_ms    INTEGER NOT NULL,
  PRIMARY KEY (msg_id, device_id)
);

-- 审计（只追加）
CREATE TABLE audit_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms          INTEGER NOT NULL,
  actor          BLOB,
  action         TEXT NOT NULL,
  target         TEXT,
  result         TEXT,
  detail         TEXT                         -- 不含正文/密钥
);
CREATE INDEX idx_audit_ts ON audit_log(ts_ms DESC);

-- 运行时/配额
CREATE TABLE kv (
  key            TEXT PRIMARY KEY,
  value          TEXT NOT NULL
);
-- ('quota.bytes','...'), ('epoch.current','3'), ('epoch.min_accepted','1')

-- 管理台账号（ADR-0023）：用户名 + Argon2id 口令哈希；没有默认账号
CREATE TABLE admins (
  username       TEXT PRIMARY KEY,
  password_hash  TEXT NOT NULL,             -- Argon2id PHC 串（含参数 / salt）
  created_at_ms  INTEGER NOT NULL,
  last_login_ms  INTEGER,
  disabled       INTEGER NOT NULL DEFAULT 0
);

-- 管理台会话（ADR-0023）：只存 token 的 SHA-256，不存明文 token
CREATE TABLE admin_sessions (
  token_hash     BLOB PRIMARY KEY,          -- SHA-256(token)
  username       TEXT NOT NULL REFERENCES admins(username) ON DELETE CASCADE,
  created_at_ms  INTEGER NOT NULL,
  last_seen_ms   INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  revoked_at_ms  INTEGER
);
CREATE INDEX idx_admin_sessions_user ON admin_sessions(username);
```

> `admins` / `admin_sessions` 只服务 admin web 登录（ADR-0023）：**与 knot 成员、`knot_key` 无关**。旧的 admin token 机制不再使用。过期会话的清理：`nectod` 启动时 + 每小时扫一次（`expires_at_ms < now` 或 `revoked_at_ms` 非空）。

> **实现现状（KeyGrant 队列）**：hub.db v0002 新增 `key_grants(grant_id, knot_id, epoch, grant_to, actor, body, created_at_ms, expires_at_ms, state, acked_at_ms)`；
> `body` 是完整的 KeyGrant CBOR，NAS 不解封。`EnqueueKeyGrant` 按 `grant_id = Grant.ID()` 幂等，默认
> TTL 30 天；`ListPendingKeyGrants` 按 `grant_to` 取未 ack 未过期的队列；`AckKeyGrant` 将对应
> recipient 的行置 `state=2`；`ExpireKeyGrants` 删除过期 queued 行。在线收件人由 WSS 连接即时推送，
> 离线成员在下次握手时先收到未 ack 的 KeyGrant，再收到信封。手动 `Service.Rotate`/Revoke 与成员表/队列清理已接线；旧 epoch key 的 30 天自动清理也已接线（`keystore.DeleteKnotKeysExpired` 按 `stored_at_ms`，`Service.pruneExpiredEpochKeys` 在连接/KeyGrant/Rotate 后调用，并保留 `current-1`）。自动轮换已接线（`security.rotate_interval_days`，Go 桌面/CLI 成员按最小 device_id 选主）。
> hub.db v0004 新增 `key_ack_receipts(grant_id PK→key_grants ON DELETE CASCADE, actor, recipient, epoch, created_at_ms, delivered_at_ms)`：`AckKeyGrantWithReceipt` 在标记收件人 acked 的同一事务里为原发起方 `actor` 写/重置回执；连接建立和收到 KeyAck 时 `pushKeyAckReceipts` 把 `KeyAck` Control 发给 actor，写成功后才置 `delivered_at_ms`。离线 actor 下次连接补发；发起方重试同一已 ack 的 KeyGrant 时 hub 重新武装该回执。

### 4.2 队列查询（最主要的一条 SQL）

```sql
SELECT e.envelope_id, e.body
FROM envelopes e
JOIN envelope_recipients r ON r.envelope_id = e.envelope_id
WHERE r.device_id = ?1
  AND r.state = 0
  AND e.state = 0
  AND (e.expires_at_ms IS NULL OR e.expires_at_ms > ?2)
ORDER BY e.sent_at_ms, e.envelope_id
LIMIT ?3;
```

- `LIMIT`（默认 64）：一次不要吐完整个队列；设备每收到 64 条回一个 `DeliveredAck` 批次。
- 这条 SQL 要建联合索引；如果 `EXPLAIN QUERY PLAN` 不是 `SEARCH` 就加索引，别靠"数据小"。
- **一个设备首次连接的顺序**：先推 `DevList` + 未 ack 的 `KeyGrant`，再推 `queued` 信封；这样它能先拿到密钥再解内容。

> **实现现状（2026-12-18）**：`core/store` 已提供上述队列语义的事务化 Go API：`EnqueueEnvelope` 解析空
> `recipients` 为同 knot 的全部活跃成员（排除 sender），校验显式收件人（未知/已撤销/跨 knot/重复/自己均拒），按
> `(sender,msg_id)` 幂等；`ttl_ms=0` 时使用调用方默认 TTL，永久项才使用 `NULL` expiry。`ListQueuedEnvelopes`
> 只返回 `r.state=0 AND e.state=0` 且未过期的行，按 `(sent_at_ms, envelope_id)` 排序并限制批量；
> `AckDelivered` 把对应 recipient 行置为 `state=1`（已有 `delivered_at_ms` 保留），每批最多 64 个 msg_id；
> `ExpireEnvelopes` 标记过期信封，并把仍未送达的 recipient 行置为 `state=4`（已送达/已确认的历史保留，供管理台查看）。
> NAS 不验签/不解内容，因此它不知道应用层 `ClipAck` 对应哪个原事件：应用层 ack 的关联由发送设备的 `deliveries` 账本完成（收端新建一封仅发给 origin 的 ClipAck 信封，发送端验签后更新对应 `(event_id, peer_id)`），NAS 的 `envelope_recipients` 仍只到 delivered。发送方重试同一 `(sender,msg_id)` 时，hub 用 `PushableEnvelopeRecipients` 把未过期且 state 0/1 的收件人再推送一遍（不重置其状态），用于恢复丢失的 ClipAck。全 acked 后的 body 回收和配额/GC 仍待上层传输/同步逻辑接线。因此管理台队列页的“收件进度”按
> `delivered + acked`（设备已通过 `DeliveredAck` 确认收到并持久化）展示，全部收件人送达后显示
> “全部送达”；信封行 `envelopes.state` 仍只在过期或全部 acked 时变化，不能单独作为页面状态。
> 管理台 `GET /api/queue` 的每条信封还带 `sender_name`（按 `members.device_id = envelopes.sender` 左连接取成员名），
> 页面发件人列同时展示该名称与短设备 ID；成员行不存在时名称为空串，页面回退显示“未命名设备”。
> 管理台队列按 `COALESCE(envelopes.thread_id, envelopes.msg_id)` 合并为一“逻辑行”：文件传输的
> FileOffer / FileAccept / FileDone / FileCancel 共用 `transfer_id` 作为 thread_id，其他消息一条一行。
> 列表行取组内最早信封（root）的摘要，并附 `thread_id` 与 `envelope_count`；`GET /api/queue/{envelope_id}`
> 会按该信封所在 thread 返回全部信封聚合出的逐设备 `steps`（协议层仍是 FileOffer / FileAccept / FileDone / FileCancel；管理台把整个 thread 统一显示为一条“文件投递”，详情内将每台设备的步骤呈现为“受理 / 完成 / 取消”操作）
> 以及带 `message_type` 的时间线 `events`。文件 thread 的 `events` 合并为逻辑时间线：只保留一次入队，受理/完成/取消回执归属实际操作的收件设备，不再把 FileAccept/FileDone 的发送方（原发件设备）记成收件送达；新增事件 kind 为 `accepted` / `completed` / `cancelled`。
> 注意：v0003 迁移只能把旧行回填为 `thread_id=msg_id`；升级前已经入队的旧文件消息没有可回溯的 transfer_id，
> 仍各自一行。升级后新发的文件传输才会按 thread_id 合并。

### 4.3 关于"文件名明文"的口径修正

design §8.4 说 NAS 存内容地址 + 引用计数；本文明确：**文件名不是明文存 NAS**。`drops.name` 是密文（用 `k_meta[epoch]` 加密）。
**P0 简化**：Web 管理页只显示 `drop_id / size / 时间 / 提交者`，**不显示文件名**；`necto ls` 在本地解锁后显示。ADR-0021 之后浏览器可经配对解锁成 web 成员（因此手上有 `knot_key`），但 P0 的页面 UI **仍不展示历史内容 / 文件名**——在页面里解文件名还是后续功能。**不要**为了 Web 页好看把文件名改成明文存。

---

## 5. 块的生命周期与 GC

### 5.1 引用规则

- 每个块有一个 `chunk_refs` 行集合。`refs = 0` 的块不是马上删：置 `gc_after_ms = now + gc_grace`（默认 24 h），由 GC 扫。
- `gc_grace` 的意义：正在进行的传输可能已经上传了块但清单还没写；宽限期避免"刚传的块被删"。

### 5.2 GC 步骤（NAS 后台，每 10 min 一次）

```
1. 过期信封：envelopes.expires_at_ms < now → state=1；未送达的 envelope_recipients 置 state=4（保留逐端历史）；
   其 body 引用的内容（如果信封带 inline 内容）无额外块，直接删 body。
2. acked 全齐：envelope_recipients 全部 state=2 → envelopes.state=2 → 删 body（保留 msg_id 行到 24h 供去重）。
3. 过期 drops：drops.expires_at_ms < now 且 state=0 → state=2，删其 chunk_refs；
4. chunk_refs：把 ref_kind=0 的、对应 manifests 已删的引用清掉；
5. chunks：refs=0 且 gc_after_ms < now → 删行 → 删文件（先删 db 行再删文件；
   文件删失败在下轮重试，文件存在但无行 = 孤儿，每天扫一次文件系统对照 chunks 表）。
6. manifests：没有任何 drops/manifest_refs 引用且创建 > 30 天 → 删。
```

**order 很重要**：先删引用再删块；**不要**先删块（否则正在读的传输会 500）。

### 5.3 空间回收与配额

- 配额：`quota.bytes`（默认 20 GiB 或磁盘的 20%，取小）。`quota.used = sum(chunks.cipher_len) + sum(envelopes.body_len)`（主查 `kv` 维护的计数器，定期对账）。
- 收到 `FileOffer` / `FileChunk` 前检查 `used + delta > quota` → 回 `EnvelopeReject(quota_exceeded)` / `FileCancel(storage_full)`。
- 回收站（design §8.4 的 7 天）：删除 = `drops.state=2` + `recycle_after_ms = now + 7d`，真正清 `chunk_refs` 在 7 天后。UI 可"恢复"（`state=0`）。
- 磁盘可用空间 < 10% → 告警（日志 + Web 页面 banner），**不自动删用户数据**。

### 5.4 备份建议（文档给用户）

- 停 `nectod` → 拷 `/var/lib/necto`（`hub.db` + `chunks/` + `keys.db`）→ 启。`WAL` 里可能有未 checkpoint 的数据，用 `sqlite3 hub.db ".backup ..."` 更稳。
- **不要只备份 `hub.db` 不备份 `chunks/`**：引用在 db，内容在目录，缺一个就是一地 404。

---

## 6. 事务与耐久

| 操作 | 事务边界 | fsync |
|---|---|---|
| 收 `Envelope` | insert envelopes + recipients + 去重，**同一事务** | `synchronous=FULL` 后回 `EnvelopeAck` |
| 收块完成 | 写 chunk 文件 (tmp→rename) → insert chunks + refs（事务） | 文件 rename 先，再 db commit |
| 收 `FileDone` | 校验 `blob_id` → 写 manifest → update transfer=done | 一个事务 |
| `ClipPut` 入本地 | upsert contents + insert event + seen；**在同一事务** | commit 后才写剪贴板 |
| 出 outbox | insert outbox → send → 收到 `EnvelopeAck` → state=acked | — |

- `WAL` 模式下 `synchronous=NORMAL` 可能丢最后几条事务（崩溃时）——对剪贴板不可接受。**决定：`FULL`**——剪贴板小包不频繁，别为这点性能省掉耐久。
- WAL 文件超过 100 MiB → `PRAGMA wal_checkpoint(TRUNCATE)`（后台）。
- 独立连接池：读连接若干（`busy_timeout`），写连接一个（串行，`Mutex<Connection>`）。

---

## 7. 迁移与版本

```
migrations/
  v0001_init.sql
  v0002_add_pinned.sql
```

- 启动：`SELECT user_version` → 依次跑 `version+1..=TARGET`，每个在事务里；失败回滚并拒绝启动。
- **不**自动 downgrade；`user_version > TARGET` → 报错让用户升级程序。
- 迁移文件只加不改（已发布的迁移文件视为不可变）。
- 测试：每个迁移都有一条 golden schema 快照（`sqlite3 .schema` 存进 `tests/schema/<v>.sql`），迁移后逐字对比。

---

## 8. 大小预算（给实现者的数字）

| 数据 | P0 预估 | 说明 |
|---|---|---|
| 1 条 ClipPut（文本 1 KiB）信封 | ~1.3 KiB | 含双份 AEAD 开销与 CBOR 键 |
| 1 条 ClipPut（256 KiB inline） | ~262 KiB + 开销 | 达到 inline 阈值就换 blob |
| 队列 7 天、每天 200 条 clip、每条 1 KiB | ~1.8 MiB | NAS 空间可忽略 |
| 块文件系统开销 | 每块 ~4 KiB（NTFS/ext4 块粒度） | 小块（<4 KiB）不值得入 CAS，直接 inline |
| `chunks` 表 1 万块 | ~1.5 MiB | 索引另算 |

**派生规则**：文件 < **64 KiB** 时不做 CDC，整文件当一块（1 个 chunk）。避免"1 KiB 文件拆成 1 块还要走 CAS"的 overhead。

---

## 9. DDL 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0001 | 2026-12-18 | 初版：peers / clip_events / clip_contents / applied_fingerprints / seen_messages / outbox / deliveries / transfers / audit_ring / FTS5；hub 侧 members / envelopes / envelope_recipients / chunks / chunk_refs / manifests / drops / acks / audit_log / kv |
| v0002 | 2026-12-18 | hub 新增 `key_grants` 队列 |
| v0003 | 2026-12-19 | hub `envelopes.thread_id` + 索引，旧行回填 `msg_id`；管理台按 thread 合并文件队列行 |
| v0004 | 2026-12-19 | hub 新增 `key_ack_receipts`（给 KeyGrant 发起方的持久回执，随 `key_grants` 级联删除） |
| local v0007 | 2026-12-19 | 设备新增 `key_grants_out`（发送方 KeyGrant/KeyAck 跟踪与重试账本） |
| local v0008 | 2026-12-19 | 设备新增 `deliveries`（每事件/收件人的 queued/sent/acked/skipped/failed 投递账本、重试与手工重发） |
| local v0009 | 2026-12-19 | `transfers` 增加 `accepted_at_ms` 与 `upload_policy`，支撑 lazy 接受状态、逐块上传进度与重启续传 |
