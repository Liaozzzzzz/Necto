# 架构与核心模型

> 适用版本：`0.1.0-dev.1`。本文给出 Necto 的系统边界、领域模型和主要数据流；协议细节见 [protocol.md](./protocol.md)，存储细节见 [storage.md](./storage.md)，各功能及客户端见对应专题文档。

## 1. 系统定位

Necto 是本地优先的跨设备剪贴板与文件总线：

- 每台设备启动后首先是一个**本机应用**：身份、本地历史、设置、监听、暂停、内容权限与文件记录先在本机生效，不要求先配对或连接服务器。
- 跨设备接入有两种关系：
  - **本地组配对**：两台设备在局域网内配对，不经过服务器。
  - **共享组（服务器设备网络）**：通过服务器配对码加入，由服务器提供会合、中继、离线队列与 CAS。
- 同一设备可同时有 **0..1 个共享组**与 **0..N 个本地组**。组是加密、授权和投递作用域，但普通 UI 呈现的是“设备与连接方式”，不要求用户选择组。
- 服务器是可选的远程节点；服务器离线不影响本机应用和本地组。服务器只处理它负责的共享组，不持有组密钥。

这决定了代码的基本形态：本机核心始终运行，服务器连接和局域网同步是可选层；不能把“未连接到服务器”当作“应用不可用”。

## 2. 系统组成

```text
Windows/macOS 桌面端                         Android
┌──────────────────────────┐               ┌──────────────────────────┐
│ React UI (WebView)       │               │ React Native UI          │
│  ↕ Wails bindings/events │               │  ↕ native modules        │
│ Go core/service          │               │ core-ts + quicbridge     │
│  ├ localstore (necto.db) │               │  ├ AsyncStorage/native DB│
│  ├ keystore (keys.db)    │               │  ├ Keystore (identity)   │
│  └ CAS (chunks/)         │               │  └ native file staging   │
└───────────┬──────────────┘               └───────────┬──────────────┘
            │ QUIC / WSS / mDNS                       │ QUIC / mDNS / WSS
            ▼                                          ▼
                       LAN peer  ◀── authenticated direct QUIC ──▶  LAN peer
                             │
                             │（共享组可选远程路径）
                             ▼
                    nectod (server, optional)
            ┌────────────────────────────────────┐
            │ hub.db / keys.db / CAS             │
            │ WSS /ws/v1 + QUIC + relay          │
            │ queue, members, KeyGrant receipts   │
            │ admin HTTP + embedded SPA           │
            └────────────────────────────────────┘
                             ▲
                             │ browser /ws/v1 (browser member)
                       管理台 SPA
```

客户端实现是两套独立的协议栈：

- Go 核心（桌面/CLI/服务器）负责 Go 侧的协议、加密、存储、同步和文件/节流处理。
- TypeScript `core-ts` 负责移动端与管理台浏览器发送的协议、握手、组、状态机；移动端再用 Go `quicbridge` 提供 QUIC/文件流原语。
- 两者通过 `tests/vectors` 保持字节级一致。桌面端不依赖 `core-ts`，移动端不复用 Go `core/service`。

## 3. 领域模型

| 概念      | 含义                                                                         |
| --------- | ---------------------------------------------------------------------------- |
| Device    | 长期 Ed25519 身份 + 独立 X25519 密钥；`device_id` 从 Ed25519 公钥派生        |
| Group     | 共享组或本地组；有 group_id、成员、epoch 密钥与传输策略                      |
| Content   | 按 `content_id` 寻址的内容（文本/HTML/RTF/PNG/文件等）                       |
| Item      | 用户的一次复制/发送。主键 `(origin_device, origin_id)`，内容不可变           |
| Copy      | 某个 item 在一个组中的加密信封/传输；每组有独立 msg_id/seq（或 transfer_id） |
| ItemState | 置顶、删除、预留已读等 item 级状态，按组出现集合广播                         |
| Delivery  | 发送端逐收件人的应用级结果；文件另有逐目标 file_targets                      |
| GroupKey  | 组密钥的 epoch 版本；共享组可轮换，本地组固定 epoch 1                        |

### 3.1 Item / copy / group 不变量

1. 一次用户动作只生成一个 item 与一个 `origin_id`；相同文本复制两次是两个 item。
2. 每个 active 组为 item 生成独立 copy；`item_groups` 记录它出现过的组，但不是独立的 copy 表。
3. 同一个 item 经多组到达时只保留一条历史、只应用一次；后续 copy 只补充组来源。
4. 置顶/删除等状态只发给 item 出现过的组；状态不跨组转发，由发起设备在各组分别发送。
5. 删除墓碑在 30 天内阻止迟到的 copy 复活历史；删除压过 pin/read。
6. 历史清理、置顶过滤、删除只是本机/本 item 语义，不代表远端副本被物理删除。

这些不变量同时体现在 Go 的 `core/service`/`core/localstore` 与 `core-ts` 的 runtime 中；具体事务边界和字段见 [storage.md](./storage.md)。

## 4. 接入与路线

### 4.1 本地组（LAN pair）

- 局域网发现通过 `_necto._udp`（dev 为 `_necto-dev._udp`）mDNS；地址只是提示，必须经过 pin 公钥的四消息握手。
- 本地组恰好两台设备、epoch 固定为 1，不经过服务器；内容/状态/文件只在局域网直连上传输。
- 一个设备可有多个本地组；解除一个本地组不影响其他组或共享组。
- 点击附近设备发起的 `PairRequest` 只创建本地组，不会自动加入共享组。

### 4.2 共享组（服务器）

- 服务器保存成员表、信封队列、KeyGrant 密文与回执；不持有共享组密钥。
- 客户端对共享组优先尝试 `hub.quic_url`，失败回退 WSS `/ws/v1`；还可通过服务器 relay 建立设备到设备的加密电路。
- 服务器在线列表是队列投递/成员管理的提示；持久账本在本机，服务器离线时本地仍可记录并排队。
- 共享组仅支持一个（每个服务器一个组、每设备至多一个共享组）。服务器对撤销/成员准入只验证 active 成员与请求合法性，不要求管理员角色。

### 4.3 路线不是接入方式

- 两台设备既有共享组关系、又在同一局域网时，剪贴板消息优先使用已验证的直连（桌面/移动的 LAN worker），服务器仍是持久 fallback。
- 文件的路由更受实现约束：桌面共享组文件依赖 hub 队列/CAS，桌面 LAN fallback worker 不自动兜底共享组文件；本地组文件走 LAN；移动端优先尝试已配对 peer 直连，再回退 hub。不要在所有场景假设“有局域网就一定直连”。
- 文件夹同步只使用共享组，不在本地组上进行；需要服务器在线扫描/传输。
- 服务器不可用、地址错误或撤销只影响对应的共享组；本机监听、本地历史与其他本地组继续工作。

## 5. 关键数据流

### 5.1 剪贴板

1. 桌面 watcher / Android 手动或前台检查捕获内容，先测系统敏感标记/屏蔽应用（平台能力）。
2. 本机先写入内容、事件、item 与本地 seq；敏感内容默认仅本机。
3. 遍历 active 组，按内容权限和收件人筛选；每组生成独立组内 seq/msg_id/outbox，写入 deliveries 并发送。
4. 共享组经服务器队列；本地组/已认证 LAN 直连可直接发送。服务器只存/转密文并回 EnvelopeAck。
5. 接收端校验组/epoch/签名/解密/权限/年龄/item 幂等；应用或仅入库，返回 ClipAck；发送端账本更新终态并按需重试。
6. 多次 copy 合并到同一 item；pin/delete 以 ItemState 在各组同步；删除保留墓碑。

### 5.2 文件

1. 文件经 FastCDC 分块、加密、清单和 CAS 准备；列出 offer。
2. 共享组走 FileOffer → FileAccept/NeedManifest → ChunkFrame/ChunkFetch → FileDone/FileCancel；服务器 relay 只搬密文，不解析内容。
3. 发送端维护 transfer 与逐收件人 target；接收端校验块和整文件，写临时文件后再按不覆盖规则发布。
4. 本地组/直连在确认后流块；移动端可使用原生 QUIC 文件流和原生解密暂存。文件删除/置顶是 item 状态，不取消传输或删磁盘文件。

### 5.3 文件夹与通知

- 文件夹同步在共享组上运行 Go 侧扫描器，使用向量时钟、版本库/回收站和位置无关块加密；服务器本身不运行该扫描器。
- 通知是单独的 `NotifyPut/NotifyReply` 加密信封：Android 作为来源，桌面接收/回复；发送依赖共享组在线路径，Android 有持久待发队列，桌面待处理通知只在内存。详见 [folders.md](./folders.md) 与 [platform.md](./platform.md)。

### 5.4 配对与密钥

1. 已信任成员生成一次性 invite（token 哈希保存、TTL 最长 5 分钟）；QR 可携带共享组/服务器身份或本地组信息。
2. 候选与邀请方通过 PairHello/Accept/Confirm 完成 SAS 确认与 PairWrap 密钥包装；共享组新成员由邀请方发 MemberAdmit，可离线排队。
3. 共享组轮换生成新 epoch 密钥、逐成员 KeyGrant、发布 KeyRotate；撤销再发 Revoke，服务器推进 epoch 并清理被撤销者队列。
4. 任意 active 成员都可发起成员管理；服务器只做请求合法性校验。旧密钥/已交付密文不会被追溯收回。

## 6. 安全与信任

- 内容层：组密钥派生信封/块密钥；服务器不能解密 Envelope body、文件块、KeyGrant key_material。服务器能解密传输层 SEALED/Control（包括配对过程）与信封明文头。
- 身份层：设备公钥固定、握手签名、QUIC TLS exporter/WSS 临时 X25519 绑定；SAS 由调用方执行校验。
- 私钥/组密钥：桌面与服务器由 `keys.db` + KEK 文件保护；Android 身份由 Keystore 保护但组状态在 AsyncStorage；浏览器成员身份/wrap 在 IndexedDB。本地 SQLite 历史正文不加密。
- 权限：内容类别掩码与每设备方向开关在客户端实施；服务器不执行细粒度内容授权。任意主动成员可以撤销/准入/轮换，没有管理员专属角色。
- 已知限制：无前向保密/message ratchet、PairWrap 静态-静态、接收端无独立敏感复检、未认证提示字段等。详见 [security.md](./security.md)。

## 7. 可靠性与失败模型

- **本地优先**：本机写入先成功；fan-out 是后续步骤，失败可重试但捕获/fan-out 不共享事务。崩溃可能留下没有 outbox 的 item 或 orphan CAS 块，当前无自动补账。
- **幂等**：服务器以 `(sender,msg_id)` 去重；接收端以组 `msg_id`、item `(origin_device,origin_id)` 与 ItemState `action_id` 去重。不同层语义不同。
- **确认**：EnvelopeAck 只代表队列接收；DeliveredAck 只代表取件；ClipAck 才是接收端应用结果；KeyAck 代表密钥安装。
- **离线**：共享组服务器队列默认 7 天（信封自身 TTL 可能覆盖配置）；本地 outbox 默认 7 天；媒体文件块由 TTL 清扫；具体清理边界见 [storage.md](./storage.md)。
- **多端路由差异**：不要把桌面共享组文件、移动文件回退、文件夹同步和剪贴板 LAN 直连视为同一条路由；实现文档对每个场景分别约束。
- **数据库 schema**：`necto.db`、`hub.db`、`keys.db` 都使用版本化 SQL 迁移，当前均为 `v1` 初始 schema；打开时按 `user_version` 依次应用尚未执行的迁移，高于支持版本的数据库会被拒绝。

## 8. 兼容与演进约束

- 协议 major=1，不做多版本协商；未知 CBOR 键、未知帧类型/SEALED kind 可忽略，但未知业务消息类型会被拒绝。
- 能力位目前主要是广告，不做交集协商；`CompressZstd` 等已定义但未实现的能力不能当作可用功能。
- Go 与 TS 的协议集合并不完全对称，TS 只支持当前移动/浏览器所需子集；新增消息需同时评估两端与向量。
- UI/客户端配置的 `inline_threshold`、`notify_on_apply`、`file.max_file_bytes`、`queue.retry_backoff` 等并非都生效；文档和配置不能把“字段存在”当作“行为已实现”。
- 文档应优先描述当前实现的不变量与边界；未实现能力不得混入当前能力说明。

## 9. 设计取舍与当前边界

- **服务器简单可替换**：服务器不持有组密钥，只做成员/队列/密文存储，因此失去内容可见性和部分服务端策略能力；细粒度权限和敏感判断在客户端。
- **多组但不暴露组选择**：一个 item 可能由多个组承载；用户看到设备与内容，编排在后台完成。代价是文件/文件夹/状态的路由需要按组区分，某些组合（共享组 + 桌面文件 LAN 兜底）尚未自动完成。
- **本地历史存活优先于全局一致**：本机历史/设置/暂停不依赖服务器；跨设备一致性依赖异步队列、幂等与重试，而不是强事务。
- **安全边界是诚实可审计的**：不宣称有前向保密或可远程擦除；撤销只阻止新内容，旧密文/旧设备数据需要额外手段处理。
- **平台能力不对称**：移动端不支持文件夹同步，不支持 blob/FileList 剪贴板接收；Windows 文件列表不是惰性粘贴；iOS 为空壳；Linux 桌面不是发行目标。界面和文档必须按平台限定。

## 10. 实现索引

- Go 核心：`core/`（协议/加密/握手/服务/存储/传输/文件夹）
- 桌面：`apps/desktop/` 与 `apps/desktop/frontend/`
- 移动：`apps/mobile/`、`cmd/quicbridge/`、`packages/core-ts/`
- 服务器：`cmd/nectod/`、`core/httpapi/`、`core/hub/`、`core/wss/`、`core/quic/`、`core/store/`
- 管理台：`apps/admin/`、`apps/admin/embed.go`
- 协议与安全契约：`tests/vectors/`
