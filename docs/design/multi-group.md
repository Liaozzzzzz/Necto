# Necto 多组同步方案

> 状态：设计定稿（2026-12-24）；附录 A 规格补遗与决策 7–10 已合入（Phase 0 完成）；2026-12-25 复核追加 A.11–A.14 与决策 #11；主要实现已落地，验收进行中
> 范围：设备与组模型、密钥、协议、收发流程、去重、状态同步、存储、迁移、测试
> 说明：本文只描述方案，不涉及代码改动。

## 0. 结论速览

- 一台设备最多属于 **1 个共享组**（服务器管理）和 **0..N 个本地组**（每个恰好两台设备，局域网，无服务器）。没有共享组、只有本地组、只有共享组都合法。
- **组是加密、授权、投递的作用域**。内容不会从一个组自动转送到另一个组。
- 用户只看到“设备”，看不到“组”。复制/发送时不需要选组；向本机所属的每个组各发一份。
- 一条逻辑内容是一个 **item**，每个组里有一份 **copy**。同一个 item 可能在多个组里各有 copy，但接收端只保留一条 item，并记录这些 copy 来自哪些组。
- 接收端按 item 幂等：第一条 copy 创建 item 并应用（写剪贴板、进历史），后续 copy 只补 `group_id`，不重复应用。
- 置顶、删除、已读是 **item 级状态**，在这个 item 出现过的所有组里同步：发起设备向 `item.groups` 每个组各发一条状态事件。**收到后不转发**到别的组。
- 本地组没有服务器：发送端本地队列重试到 TTL，过期即弃。只有共享组走服务器存储转发。
- 组的移除/撤销只影响那个组。服务器移除设备**不会**解除它已有的本地组。
- 加入一个组不回填旧内容，只同步加入之后新产生的内容。

## 1. 目标与非目标

### 目标是

1. 一台设备同时加入一个共享组和多个本地组，剪贴板与文件在所有这些组里同步。
2. 组之间内容隔离（“组之间传递的消息不共享”）。
3. 用户界面没有“组”这个概念：只呈现设备与连接方式。
4. 同一 item 经多个组到达时不重复、不丢失信息——保留每一条到达路径的 `group_id`，让后续状态能同步到多个组。
5. 没有服务器也能用（仅本地组）；只有共享组也照常工作。
6. 断网、对端离线、跨组重复到达、乱序、迟到、重试都有一致的结果。

### 非目标（本期不做）

- 一台设备加入两个共享组；一个服务器托管多个共享组。仍然 **0..1 个共享组**。
- 成员数大于 2 的本地组。本地组固定为两台：本机 + 一台对端；多台设备就是多个本地组。
- 服务器为本地组存储转发、中继、保管成员表或密钥。本地组流量永远不经服务器。
- 跨组自动转发内容、跨组共享成员表、跨组可见 `item.groups`。
- 组管理界面、组选择器、组名。
- 加入组时回填历史内容。
- 文件夹同步、通知同步、管理台的多组扩展。它们沿用共享组；是否扩展到本地组另行设计。

## 2. 术语

| 词 | 含义 |
|---|---|
| 设备（Device） | 一个长期 Ed25519 身份，有 `device_id`，可以同时是多个组的成员 |
| 组（Group） | 一组身份 + 密钥 epoch + 成员表的集合；是一个加密和投递作用域 |
| 共享组（SharedGroup） | 由服务器管理成员关系、配发密钥、提供存储转发的组；每设备最多 1 个 |
| 本地组（LocalPair） | 恰好两台设备的组；只经局域网直连，没有任何服务器参与；每设备 0..N 个 |
| 条目 / item | 一次本地用户动作产生的一条逻辑内容（复制一次文本、发送一个文件……），内容不可变，有唯一 `origin_id` |
| copy | 某个 item 在某个组里的那一份加密消息（信封）；有自己的 `msg_id` |
| `item.groups` | 本机记录的、这个 item 出现过的 `group_id` 集合（投递来源并集） |
| 状态事件（ItemState） | 针对 item 的置顶/取消置顶/已读/删除；组内消息，但语义是 item 级的 |
| `message non-sharing` | 一条消息的加密/授权/收件范围只属于它所在的那个组，载荷不跨组转发 |

**关于 `origin_id`**：发起端为一次本地用户动作生成的 16 字节随机值。同一个 item 在所有组里的 copy 共用同一个 `origin_id`。它放在签名并加密的消息体里，服务器看不到。不要用本地 `event_id`（各设备不同）或组内的 `msg_id`（每组、每份 copy 不同）做跨设备标识。现有剪贴板的 `(origin, seq)` 是单组时代的去重键，本方案不把它当跨组 item 身份；统一新增 `origin_id` 字段。

## 3. 不变量

实现与评审时每条都能单独作为测试：

1. **组边界**：信封的 `group_id`、`epoch` 是 AEAD AAD 与签名的一部分；只有该组在当前 epoch 的成员能收发。把一个组的信封或块重放到另一个组必须失败。
2. **内容不转发**：从一个组收到的内容不会再自动发到任何其他组（包括本机的其他本地组）。用户显式“再发送”算一次新的产生动作，生成新的 `origin_id`。
3. **新内容全组 fan-out**：本机新产生的内容，分别向本机所属的每个活跃组各生成一条 copy——各自加密、各自序号、各自 `msg_id`，共用 `origin_id`。不提供目标设备选择；收件人始终是该组中除自己外、通过现有权限过滤的成员。
4. **去重单位是 item，不是内容哈希**：`(origin_device, origin_id)` 决定唯一性；用户故意复制同样的文本两次是两个不同的 item。后续 copy 只补组 id。
5. **组集合只增（在组仍是成员时）**：接收端只会因为 **content copy** 接受而把一个组加进 `item.groups`（发起端则因为入队 fan-out 加入）。状态事件不会扩大组集合。
6. **状态按 item 广播**：本机对 item 的置顶/删除/已读变化，向 `item.groups` 里每个当前有效组各发一条状态事件；收到状态事件只应用到 item，不再向其他组转发。
7. **密钥与成员表不跨组**：组的密钥、成员表、epoch 不进别的组；本地组的信息不上服务器。
8. **每组独立撤销**：共享组移除成员、轮换密钥只影响共享组；本地组只能由本机解除（或收到对端的解除）。
9. **不回填**：加入组后不会发送加入前的 item。组退出后该组从 `item.groups` 中剔除，重新加入也当作新组。
10. **TTL 从创建时算**：本地组离线重试到过期为止；过期后不再发，接收端收到过期消息也不接受。删除墓碑保留到超过最大消息 TTL。

## 4. 数据模型

### 4.1 组

```
Group {
    group_id       16 B  随机，全局唯一
    kind           shared | local_pair
    members        [device_id ...]
    key_epochs     {epoch -> group_key}
    active         bool
}
```

- **共享组**：`group_id` 就是服务器当前 device group 的 KnotID；成员表权威在服务器；设备本地保存一份镜像。epoch/密钥只来自服务器的 KeyGrant / 轮换。
- **本地组**：`group_id` 由配对双方在局域网配对时随机生成（发起方生成、接受方确认后双方持久化）。成员表永远只有这两个 `device_id`，双方对称；没有服务器。`epoch` 固定为 1（或沿用现有初始 epoch 语义），不要求轮换——解除即整组作废，重建用新 `group_id` 和新密钥。
- 一台设备的“已加入组”= 一个 0..1 的 shared 记录 + 0..N 的 local_pair 记录。没有任何组也合法。
- 同一对设备可以既在共享组又在本地组里；它们是**两个组**，各自有密钥和副本。这被允许，靠第 5 节的去重解决重复。

### 4.2 item 与 copy

```
Item {
    origin_id        16 B，发起端生成，一次动作一个
    origin_device    device_id
    content_id       内容在本地内容库中的 id（同内容可共享存储，但网络上去重限组）
    groups           set<group_id>      -- 本机记录的投递来源
    state            {pinned, read, deleted}
    created_at_ms    发起端创建时间
}

Copy {               -- 按组隔离的传输记录，不是用户可见的来源
    origin_id
    group_id
    msg_id           UUID / 16 B，组内唯一
    dir              outbound | inbound
    state            pending | sent | acked | expired | failed
    expires_at_ms
}
```

- `item.groups` 在**发起端**：fan-out 入队的那一刻加入对应组（不要求已经收到确认）。
- 在**接收端**：第一条 copy 被接受时创建 item 并加入该组；后续同 `origin_id` 的 copy 只把新 `group_id` 加进去。
- 同一个 `origin_id` 的 copy 必须 `content_id` 一致；不一致的记录、告警、拒绝，不能覆盖已存在的 item。
- item 的唯一键是 `(origin_device, origin_id)`；`msg_id` 只用于组内确认/重放窗口，不用于跨组去重。
- `origin_device` 也是这条内容的发起者。内容 copy 的信封 sender 永远是发起设备（不转发）。
- `item.groups` 只保存在本机，不是消息字段，不整体发给任何人。控制事件逐个组发送，收件人只能看到自己所在组的那些。

### 4.3 item 状态

- `pinned`：可增可减，LWW——最后写入的 `pin/unpin` 生效。
- `read`：已读为单调 OR（一旦为真不再变回未读）。当前版本没有“已读”同步，本期只预留该状态类型；实现时与 pin/delete 走同一个状态事件。
- `deleted`：墓碑，一旦为真永久；删除后到达的任何 pin/read 不再让它复活；迟到的 content copy 也只补组 id 并把删除状态补发到新组，不重建条目。
- 冲突由 `(lamport, actor_device_id, action_id)` 决胜，见第 9 节。

### 4.4 典型例子

```
A 与 B 有本地组 L；A、B、C 在共享组 S。
A 复制 X：
    item(origin_id=o, X)
    ├─ copy(L, msg=l1, recipients=B)   → 本机 outbox（只经 LAN）
    └─ copy(S, msg=s1, recipients=B,C) → 服务器队列 / 也可经 LAN 直连
B 先收到 l1：创建 item，groups={L}，应用剪贴板
B 后收到 s1：同 origin_id → 不重复应用，groups={L,S}
B 置顶：向 L 和 S 各发一条 ItemState(action_id=a)
A 经 L、S 各收到一次 → 按 action_id 只应用一次
C 从 S 收到 → 应用置顶
```

若 B 在收到 s1 之前就置顶：只发 L；等 s1 到达把 S 加进 `item.groups` 后，B 把当前状态（pin + version）补发给 S，C 最终也能看到。

## 5. 去重与幂等

### 5.1 接收判定

对每个通过校验的 content copy：

1. 按 `(origin_device, origin_id)` 查 item。
2. **不存在**（且不在墓碑）：创建 item，`groups={group_id}`，按现有剪贴板“最大自动应用时间”等策略应用；入历史。
3. **已存在**：校验 `content_id` 相同；不重写剪贴板、不新增历史条目、不再通知一次“收到”；把 `group_id` 并进 `item.groups`。如果这是这个 item 新出现的组，进入第 9.3 节的状态补发。
4. **墓碑存在**：只补 group id / ack；若这是新组，把删除状态补发到新组；不创建条目。
5. 无论如何都给这个组回一条投递确认（否则对端会一直重试）。

去重键不含 `group_id`、不含 `msg_id`；同一 copy 在组内重试/重放由 `(group_id,msg_id)` 的 seen 集合处理。两层是独立的。

### 5.2 为什么不用内容哈希

内容哈希去重会把“用户又复制了一次同样文本”合并掉。我们必须保留这种普通的重复复制。只有同一 `origin_id` 的 copy 才合并；`content_id` 与去重无关（只做内容一致性校验与本地存储复用）。

### 5.3 幂等与 ack

- ack 是**组级**的：收到 copy 就 ack 那个组的 `msg_id`，包括“重复 item”与“墓碑”的情况，这样发送端能清空投递记录。
- 幂等必须跨重启保留：`item.groups`、`seen (group_id,msg_id)`、墓碑都持久化。
- 同一个 item 来自两个组的 copy 都保留 copy 行（或至少保留两组的组关联），后续状态需要知道要向哪些组广播。

## 6. 密钥、身份与传输

### 6.1 密钥

- 设备身份不变：仍是一对 Ed25519 长期密钥，`device_id` 由公钥派生；本地组的对端也靠它认证。
- 每组的 `group_key[epoch]` 独立。共享组由服务器在配对/轮换时经 KeyGrant 分发；本地组由局域网配对的两端协商（沿用现有 Pair 流程的 wrap/transcript）。
- 本地组密钥永不进 KeyGrant，永不上服务器，绝不复用共享组密钥。
- 当前实现已经用 `knotID` 索引 keystore 里的组密钥，改成按 `group_id` 的 keyring 即可支持多个组。组退出时删除该组密钥、清空该组的 pending outbox；已交付的历史密文保留与否由历史策略决定。
- 文件块密钥继续按 `group_id + epoch` 派生；**不同组不复用密文块地址**，去重只在同组同 epoch 内做。否则“同一内容在两组”会通过等值哈希泄露。

### 6.2 信封与校验

- 信封头现有的 `KnotID` 字段就是组 id；**wire 字段号不变，语义从“唯一设备组”变成 `group_id`**，代码中改名。`epoch` 是该组内的 epoch。
- AEAD 的 AAD 与签名输入已包含 `KnotID`/`group_id`；必须保证：打开信封前先检查该组存在、发送者是该组成员、epoch 是当前/允许的 epoch、收件人包含自己。
- `seen` 重放表按 `(group_id, msg_id)` 建键；不能只按 `msg_id`。
- 组密钥/成员表校验失败的消息对其丢弃并计入安全日志，不要回执给其他组。
- 控制事件里携带的 `origin_id` 是某个组的成员才能读到的密文体内容；服务器看不到，也不参与去重。

### 6.3 传输会话

- 到服务器的会话仍绑定设备的唯一共享组（一个设备最多一个共享组，服务器也只有一个组）。
- 设备间的 QUIC 直连会话是**设备级**的：握手认证双方设备身份，会话可以用夹带任何双方共同所在组的 envelope；每个 envelope 的组授权在内容层按组成员检查。不需要为每个本地组各开一条连接，也不需要把组 id 放进 mDNS。mDNS 只广播设备身份/地址提示。
- 本地组 copy 的传输路径只允许局域网直连（mDNS 发现 → QUIC）；共享组 copy 可以走服务器（WSS/QUIC relay）或直连。二者不能混用：本地组 copy 即使在发送端同时看得见共享组，也**不**经服务器转发；共享组的 copy 仍可以走局域网（现有行为）。
- 群组 id 不作为 mDNS/发现元数据广播，避免把成员关系暴露给局域网旁观者。

### 6.4 威胁模型要点

- 组成员能看到该组的其他成员及其设备信息（既有行为）。组 id、成员关系、密钥不跨组；`item.groups` 不发送。
- 同一设备同时加入两个组时，两个组的成员都能看到同一个 `origin_id`（通过各自组的 copy），因此可能被关联为同一内容；这是多组同步的代价，明确接受。
- 本地组没有服务器，无法被服务器撤销；服务器移除设备后本地组照常工作。解除本地组只能由一端本机执行并尽可能通知对端；没有第三方仲裁。
- 一对设备同时在共享组与本地组时，成员可对比内容是否同源（因为共享 `origin_id`）。不是新的内容泄露——内容本来就在两个组里。

## 7. 协议改动

### 7.1 Envelope

- 字段 2 `knot_id` 的语义泛化为 `group_id`；字段号/类型不变，本地组也使用同一个字段。
- 其余头字段不变：`epoch`、`sender`、`msg_id`、`sent_at_ms`、`ttl_ms`、`recipients`、`body_type` 等。
- 新增一个**签名的 body 字段** `origin_id`（16 B），出现在所有内容消息体（ClipPut、FileOffer / 文件投递相关、以及其他会产生 item 的类型）以及状态消息里。
  - 不复用现有剪贴板的 `(origin, seq)` 作为跨组身份：那是单组时代的去重键，且 `seq` 属于每个发送端的组内序号。新增的 `origin_id` 由发起端在 fan-out 之前生成一次，各 copy 原样共享；状态事件也不引用本地 `event_id`。
- 新增一个通用的状态消息类型（例如 `MsgItemState`）：
  ```
  ItemState {
      origin_id     16 B
      origin_device 16 B       （CBOR 字段 6；补发其他设备的动作时必须携带原件）
      op            pin | unpin | read | delete
      lamport       u64
      actor         device_id   （CBOR 字段 4；空值取信封 sender；补发时保留原 actor）
      action_id     16 B        （本次用户动作唯一；同一动作发多组的各信封共用）
  }
  ```
  - 取代现有 `MsgClipPin` / `MsgClipDelete`；它们现在引用本地 `event_id` 且广播给所有在线设备，不适合多组。已读（`read`）预留同一类型。
  - 状态补发/重放由当前设备发信封时，信封 `sender` 是补发者，`actor` 仍是原始动作的执行者；接收端不能要求 `actor == sender`。
  - `origin_device` 省略时仅能回退为信封 `sender`（兼容发起者自己操作的情况）；跨设备补发必须保留原 `origin_device`，否则会寻址到错误的 item。
  - 同一个 `action_id` 经多组到达同一设备时只应用一次。
- ack / delivery ack / key grant / revoke 等原有消息语义不变，但都按 `group_id` 作用域处理：ack 只确认该组的 `msg_id`。

### 7.2 版本兼容

- 现状是 `0.1.0-dev`，建议本次直接做协议版本/能力升级，不做“新旧混用”的向下兼容；旧格式的 `ClipPin/ClipDelete` 在新协议下废弃。
- 若必须兼容旧设备：用握手能力位标记 `multi-group` / `origin-dedupe`；不支持时共享组退化为旧的单组行为，且不能与该设备建立多组本地组。旧协议消息不得与新状态消息混用。

## 8. 发送流程

**本机产生一条内容**（剪贴板捕获、用户主动发送文件……）：

1. 生成 `origin_id`，落本地 item（内容、时间、来源）。这一步只有一次，与组数无关。
2. 取本机所有 `active` 的组。对每个组 `G`：
   - 收件人 = `G.members - self`，再按现有逐设备策略/权限过滤。
   - 若收件人非空：用 `G` 当前 epoch 的密钥加密，生成 `group_id=G`、独立 `msg_id`、`origin_id` 的 copy；按当前 TTL 设过期时间；入组的 outbox。
   - 若没有收件人、组已退出/被移除：跳过。
3. 共享组 copy 走服务器队列（WSS/QUIC 现有路径）；本地组 copy 只进本地持久 outbox，进入局域网重试循环。
4. `item.groups` 加入所有已 fan-out 的组（即使还未收到 ack）。
5. 收到内容不会触发第 1 步。只有本机用户新动作才产生新的 `origin_id`。

- 本机在多个组里不会让同一条 copy 发多次到同一组；每个组只有一条 copy 消息（接收者可有多个）。
- 不提供按目标设备裁剪收件人；若同一设备同时在共享组和本地组，会收到两个组的 copy，由接收端按 `origin_id` 幂等。
- **LAN 优先不再通过抑制 copy 实现**。每个组都必须有 copy 才能得到该组的 group id。局域网路径先到就先应用，另一条到时只补组 id；两条内容相同，谁先到不影响结果。发送端不做“服务端拒绝”的判断（服务器也不知道本地组存在）。

## 9. 接收流程与状态同步

### 9.1 接收一个内容 copy

```
verify group exists + sender is member + epoch allowed + recipient includes self
decrypt / verify signature / TTL / (group_id,msg_id) replay check
if item absent and no tombstone:
    create item, groups={G}, apply if allowed by auto-apply age, insert history
else if item exists:
    content_id must match
    groups = groups ∪ {G}
    no clipboard write, no new history row
else if tombstone:
    groups = groups ∪ {G}
ack delivered to group G for msg_id
if G 是本次调用新增的组 and item 有状态:
    send current status record(s) to G
```

- 第一条 copy 的“应用”走现有的剪贴板/历史/文件下载路径。后续 copy 连“收到通知”都不应再触发一次。
- 从组 G 收到、但 item 未知、且这是状态事件：先放进 pending（带上 G、事件、TTL），等对应内容的 copy 到达并建立 `G ∈ item.groups` 后再应用；TTL 后丢弃。**状态事件不会把 G 加进 item.groups**。
- 同一 `origin_id` 但 `content_id` 不同：拒绝、记录，不覆盖。
- 这个 item 的 `groups` 增加是幂等的；若同一组已有记录，不重复触发状态补发。

### 9.2 本机操作状态

- 置顶/取消置顶/已读/删除先在本地改 item 状态并立即反映到界面；然后生成 `ItemState`，`action_id` 唯一，`lamport = 本机该 item 已见最大值 + 1`。
- 对 `item.groups` 中每个仍然活跃的组各发一条（同一 `action_id`，各自 `msg_id`、各自信封）。没有活跃组就只本地生效。
- 对已经退出/被移除的组不发。退出时该组已从 `item.groups` 中剔除。

### 9.3 状态事件接收

- 校验组、发送者、信封签名、TTL、重放与 `action_id` 去重；`action_id` 相同只应用一次。
- 只应用在 item 上，**不转发**到本机其他组。收到状态事件不会让本机再发一条控制事件。
- 按字段合并：
  - `pin` / `unpin`：按 `(lamport, actor, action_id)` 取大者（LWW）。
  - `read`：单调；一旦为真保持为真。
  - `delete`：墓碑；一旦为真永久，之后的 pin/unpin/read 不再改状态。
  - 收状态事件时更新本机该 item 的 lamport 最大值（以便下次本地动作递增）。
- 迟到/乱序：旧 lamport 的 pin/unpin 不生效；同一动作重复应用无副作用；delete 永远压过同期的 pin。
- 收到待定状态事件（9.1 的 pending）后按同样规则合并。

### 9.4 新组出现的状态补发

- 如果 item 已经有本地状态（例如已置顶/已读/已删），之后新收到某个组的 copy 并首次把该组加入 `item.groups`：向这个组补发**当前生效状态记录**（pin/unpin 的获胜记录、read、delete；复用原来的 `action_id` 与 lamport，不是造一个新版本）。
- 接收端按 9.3 的规则合并，可能因为自己已有更新状态而不采纳；这没问题。
- 不发送任何内容 copy 到新组——只同步状态，内容已经由那条 copy 带来了。

### 9.5 为什么状态不转发

用户看到的“置顶”属于一个合并后的 item，但组间只共享 item 的**内容**，不自动共享**控制流**。设备 B 经本地组 L 置顶，只会发送到 B 的 `item.groups`；如果 B 只有 L，A 能看到而 C 看不到。C 是否收到取决于 B 自己的 item 是否也有 S 的 copy。这样“组之间消息不共享”不被破坏，也不需要服务器做仲裁。

## 10. 离线、队列、过期

| | 共享组 | 本地组 |
|---|---|---|
| 投递 | 服务器队列存储转发（离线不丢，现有） | 发送端本地持久 outbox；对端在线/同局域网时发 |
| 失败重试 | 服务器/客户端现有重试 | 有退避，由 mDNS 发现/重连触发；不发服务器 |
| 过期 | TTL 到即服务器队列过期 | TTL 到即本地标记 expired 并删除待发 copy |

- 所有 copy 的 TTL 都从 `sent_at_ms`（创建时间）算，不是从最后一次重试算。发送前检查；过期就不再发。接收端拒绝过期消息（允许时钟偏差的余量）。
- 本地组 outbox 持久化：设备重启后继续；发现对端、对端上线、局域网重连时触发重试。对端永远不在就重试到过期。过期后 UI 可显示“已过期”，不重发。
- 状态事件与内容 copy 走相同的队列/TTL/重试机制。多个状态事件按 lamport 合并，即使乱序也不会回退。
- ack 要清的是对应组对应 `msg_id` 的投递记录。由于幂等，重复 ack/重复 copy 都无害。
- **墓碑保留（边界由 A.13 定稿）**：墓碑行保留 30 天，已覆盖 `最大消息 TTL + 时钟偏差余量`；**与剪贴板保留期解耦**（该配置可无界，不应把墓碑寿命做成配置的函数）。防"复活"的第一道保障是 `items`/`item_state` 行永久保留（`deleted` 位单调）与接收端 TTL 拒收，墓碑只是"无 items 行"场景的快速通道。已删除条目收到 content copy 只补组 id 与补发删除状态。
- 本地组离线重试不占用服务器队列；服务器不可达不影响已经加入的本地组。

## 11. 组的创建、加入、移除

### 11.1 共享组（服务器有权）

- 加入/退出/移除沿用服务器现有成员管理与密钥轮换；本机保存共享组绑定（URL、QUIC 地址、服务器身份、group_id）。
- 一台设备最多一个共享组：已有一个时不能再加入另一个。换组需先退出旧组；旧组从 `item.groups` 去除，之后只同步新组的新内容。客户端提供显式的「退出服务器设备网络」操作：退出时轮换共享组密钥并撤销本机成员身份，删除本机共享组、密钥与待发队列，局域网直连不受影响；退出完成后才允许加入另一个服务器设备网络。已有共享组时，服务器配对码入口直接说明需要先退出，不会静默替换。
- 服务器 `Revoke` 后：`group_key` 轮换，被移除设备无法解开新消息；本机删除该共享组记录与它的待发队列。**本地组完全不受影响**，它仍然可以把内容发到本地组。
- 管理台只能看到共享组成员与队列；管理台的“移除设备”文案必须说明不会解除局域网直连。
- 移除设备只是该组内的撤销：被移除设备已有的历史内容仍留在它本地，这不属于本方案改动。

### 11.2 本地组（没有服务器）

- 创建：未配对时的配对页把「局域网直连」与「配对码」作为两个独立入口分开呈现，不能上下混在同一个卡片里。局域网直连入口直接展示当前局域网内发现的 Necto 设备，选择设备并发起配对即可，不需要先单独“创建局域网设备网络”；配对码入口仍用于粘贴已配对设备生成的配对码。已配对设备也可以从设备页扫描附近的设备发起本地组配对；扫描入口只建立本地组，不会加入共享组。需要时由收到配对请求并接受的一方在本机生成新 `group_id` 和新组密钥（epoch 1）。配对走现有 LAN 发现 + 6 位 SAS；配对成功后，双方各自持久化 group 记录、成员（仅 A、B 两个 `device_id`）与密钥。配对前邀请方的组只是携带这枚一次性邀请的 **pending** 状态：不算 active，不参与 fan-out，不进入设备列表；邀请过期、被拒或取消时连同组密钥删除，配对成功后（第二个成员落库）才转 active。
- 接受方必须与邀请方在同一局域网；控制流不经服务器。配对邀请一次有效，成功后**该组永久关闭加入**——本地组成员数恰好 2。第三个设备不能加入，只能与其中一台另建一个新本地组（新的 `group_id`/新密钥）。
- 同一对设备已有本地组时，不再为同一对创建第二个本地组（避免无意义的重复）；若它们已有共享组，允许另外建立本地组。
- 解除：任一端本机可以解除。发起端立即删除该组及该组的待发队列，并向对端发一条 best-effort 的解除通知（仍用旧组密钥封；wire 规格见附录 A.11）。对端收到后删除相同 group。对端不可达时，对端会在下次本机操作或收到拒绝 ack 时发现，最终仍需本机解除；没有服务器能替它完成。解除后的组不重建同 `group_id`；重新配对用全新的组。
- 解除本地组不影响共享组成员关系；共享组移除也不影响本地组。
- 创建本地组不再重置共享组的数据，也不再要求“本机没有任何绑定”。当前实现里 `CreateLocalGroup` 会清理旧组数据的行为必须删除。

### 11.3 加入组不回填

- 新共享组/新本地组加入后，之前已经产生的 item 不会自动向新组发送。`item.groups` 里不会有新组，只有加入之后新产生的内容才会 fan-out 到它。
- 之后用户对旧 item 置顶/删除时也只发到旧 item 现有的 active 组，不会发到新组（除非某个旧 item 通过新组收到了一条 copy；正常不回填就不会）。
- 这样保证本地组/旧共享组的内容不会因为“加入”而流入新组。

### 11.4 没有共享组 / 只有共享组

- 没有任何共享组：只靠本地组同步，完全不需要服务器；应用/启动不再要求 hub binding 存在。
- 只有共享组、没有本地组：现有行为等价。
- 三组同时存在（1 共享 + 多本地）是正常情况。本方案不限制本地组数量，但 UI 仍只按设备展示。

## 12. 本地存储改动（示意）

新增或改造（名字可调整，遵循现有迁移风格）：

```sql
CREATE TABLE groups (
  group_id       BLOB PRIMARY KEY,
  kind           INTEGER NOT NULL,       -- 0 shared, 1 local_pair
  state          INTEGER NOT NULL,       -- 0 active, 1 left, 2 revoked
  created_at_ms  INTEGER NOT NULL,
  hub_url        TEXT, hub_quic_url TEXT,
  hub_device_id  BLOB, hub_id_pub BLOB
);

CREATE TABLE group_members (
  group_id       BLOB NOT NULL,
  device_id      BLOB NOT NULL,
  id_pub         BLOB NOT NULL,
  x_pub          BLOB NOT NULL,
  name           TEXT, platform INTEGER, capabilities INTEGER,
  state          INTEGER NOT NULL,       -- active / removed
  joined_at_ms   INTEGER NOT NULL,
  last_seen_ms   INTEGER,
  PRIMARY KEY (group_id, device_id)
);

CREATE TABLE item_groups (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  group_id       BLOB NOT NULL,
  first_seen_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id, group_id)
);

CREATE TABLE item_state (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  pinned         INTEGER NOT NULL,
  read           INTEGER NOT NULL,
  deleted        INTEGER NOT NULL,
  pin_lamport    INTEGER, pin_actor BLOB, pin_action BLOB,
  updated_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id)
);

CREATE TABLE tombstones (
  origin_device BLOB, origin_id BLOB, expires_at_ms INTEGER,
  PRIMARY KEY (origin_device, origin_id)
);
```

- 设备成员关系必须按 `(group_id, device_id)` 作用域存储、设备显示信息抽到独立 `devices` 表，否则同一台设备无法同时在多个组里。实现定稿为 `group_members` + `devices` **平行表替代**旧 `peers`（peers 退役为不再读写的死表，择机 DROP），与"peers 改主键"语义等价；`knot_id` 列改名为 `group_id`。
- 现有 `seen_messages` 需要 group 维度；`outbox` 每条 copy 需要 `group_id`、过期时间、每组重试状态；`deliveries` 需要按 `(group_id, msg_id, recipient)`（或等价键）记录；置顶/删除状态字段迁到 item 维度（`item_state`），`deliveries.event_id` 降级为本地 join 列（附录 A.12），不再是跨设备标识。
- `clip_events` 现在是一设备一条事件；多组后它是 item 的本地视图，复制到不同组的 copy 不再各自建行（不再以 `event_id` 作为跨设备标识）。`event_id` 可用于本地展示/索引，但状态事件用 `origin_id`。
- 新增 `item_copy_seen (group_id,msg_id)`（或扩展现有 seen 表）。`item_groups`、`item_state`、墓碑必须持久化且跨重启生效。
- 密钥放在 keystore，键为 `group_id`（现有 `StoreKnotKeys(knotID, ...)` 的索引换成语义上的 group）。不要放入 meta 明文。
- 服务器数据库不需要多组改造：它仍然只有一个组。服务器上队列/成员表/密钥轮换的现有单组模型保留。

### 12.1 升级策略（决策 #10：不做历史数据迁移）

- 0.1.0-dev 未发布，**不考虑历史数据迁移**：所有 schema 变更用破坏性迁移直接重建为目标结构（`PRAGMA user_version` 顺序机制保留，迁移内容不写回填/备份/冻结/检测逻辑）。
- 升级后设备处于未配对状态，重新配对即可：旧 `hub.binding`、>2 人的旧本地组记录、旧剪贴板历史、keystore 旧组密钥一律不保留。开发期如需保留配对状态，可用一次性 `INSERT..SELECT`（`group_id = 原 knot_id`）搬 peers/outbox，属开发便利而非承诺功能，验收不覆盖。
- 服务器 hub.db 同理：破坏性重建或全新安装，成员/队列/密钥全部重新建立。
- 旧协议消息（`MsgClipPin/MsgClipDelete`、没有 `origin_id` 的 copy）在新协议下不再接受；已入队的旧消息标记过期，不重发。（这是协议行为，与数据迁移无关，保留。）

## 13. 界面：区分服务器配对与局域网配对

- 设备页只显示**设备**和所属设备网络：
  - 设备合并：同一 `device_id` 无论通过几个组认识，都只出现一行。
  - 卡片顺序：从上到下依次为「当前设备」→「设备列表」（服务器配对 + 局域网配对设备合并展示）→「附近设备」（局域网扫描到的设备）。服务器连接入口放在「当前设备」卡片内；服务器设备管理（邀请配对码/二维码）放在「设备列表」卡片内。
  - 徽标/文案：设备徽标标记配对方式“服务器配对” / “局域网配对”，两者都有则两个徽标都显示，并显示当前连接是服务器还是局域网；不显示“组 id”。用户界面不出现“共享组/本地组”术语。
  - 附近设备卡片只显示已配对/未配对，不展示组类型。
  - 服务器连接：当前设备没有服务器组时才展示「连接服务器」入口（粘贴/扫描服务器配对码加入）；已有服务器组时不再展示。
  - 服务器设备管理：只有当前设备已加入服务器时才展示邀请入口；并且当前设备在线（已连接服务器）时才允许生成配对码/二维码，离线时按钮禁用并说明原因。
  - 添加设备：加入方式按组分开，不能混用。**局域网配对只能通过扫描局域网设备建立**（未配对页的局域网配对入口、已配对设备页的“附近设备”入口）；**服务器配对只能通过已连接服务器的设备生成配对码邀请加入**（设备页的“服务器设备管理”，新设备在“连接服务器”入口粘贴或扫码）。不再提供“创建仅局域网设备网络”或把发现到的局域网设备直接加入服务器的入口；服务器设备不能通过扫描自动入组，局域网配对没有对外可粘贴的配对码入口。
  - 移除设备：按设备操作，但必须能分别表达“移除服务器访问”和“解除局域网配对”；若设备同时通过两种方式配对，不能默认把两者一起删掉。服务器管理台里的移除只表示服务器配对。
- 复制/发送不提供组选择，也不提供目标设备选择：新内容进所有相关组，收件人为各组全部允许的成员。
- 组相关的重试/过期状态若展示，也按设备（如“等待设备 B 上线”），不按组展示。
- 管理员界面只能看到共享组；本地组对服务器不可见。

## 14. 实现顺序

1. **组注册表 + keyring + 组作用域落库**（保留现行为）
   - `groups` / `group_members`、`group_id` 进入 outbox/deliveries/seen/peers；单 binding 变 0..1 shared + 0..N local 的接口。
   - 所有“当前唯一组”的假设删掉：`GetHubBinding` 单条、`localOnlyGroup` 特例、`KnotID == current` 的断言。
   - 这一步只覆盖一个组，先保证旧功能回归。
2. **item 模型与多组 fan-out**
   - `origin_id`、`item_groups`、copy 记录、接收端幂等、墓碑、每组队列、TTL。
   - 去掉 `ResetGroupData` 式的“创建组清空一切”。
3. **状态同步迁移**
   - 新 `MsgItemState`（pin/delete；read 预留）；用 `origin_id` 指代；`item.groups` 广播；lamport LWW、action_id 去重、新组状态补发、pending。
   - 下线 `MsgClipPin/MsgClipDelete` 与按 `event_id` 的广播。
4. **本地组**
   - 本地组固定两人、多本地组、与共享组共存；LAN 配对建立新组/密钥；本地 outbox 重试；本地组解除。
   - 替换现有互斥的本地组实现与本地组 roster 的多成员假设。
5. **UI / 迁移 / 压测与验收**
   - 设备页按设备合并；添加/移除流程；删除组词汇；迁移与回滚。

## 15. 测试与验收清单

必须覆盖：

1. 1 共享组 + 2 本地组：复制 → 每个组各一条 copy，各组的对端只能解密本组的 copy。
2. 同一 A-B 既在共享组又在本地组：同一 `origin_id` 两条都到；只创建一条 item/写一次剪贴板；`groups={L,S}`。
3. 先收到 L 的 copy 并置顶，再收到 S 的 copy：S 组得到状态补发；C 看到置顶。
4. 同一动作经 L、S 到达 A：按 action_id 只应用一次；重复应用无副作用。
5. 并发 pin/unpin 收敛到同一结果；delete 压过并发 pin；迟到 copy 不复活。
6. 本地组对端离线：outbox 跨重启保留；上线后补发；过期后不重发；之后收到过期消息被拒。
7. 服务器不可达时本地组照常同步；本地组流量永不出现在服务器队列。
8. 服务器移除设备：共享组停用/密钥轮换后无法读新消息；本地组继续可用。
9. 本地组第三台设备无法加入；解除后旧 key 不再被接受；重新配对产生新 group_id/key。
10. 无共享组设备可正常使用本地组；后来加入共享组不回填旧内容。
11. 同一文本复制两次是两个 item；同一 item 两个组 copy 只一条。
12. 跨组重放信封、跨组 chunk 地址均失败；`(group_id,msg_id)` 去重与 `(origin_id)` 去重互不代替。
13. 新组加入后旧 item 不会自动发送；退出组后不再发该组。
14. item.groups 不进入任何 wire 字段；控制消息只含 origin_id/状态/版本。
15. 现有共享组单组回归：配对、KeyGrant、撤销、剪贴板、文件、文件夹同步不回归（文件夹同步保持只在共享组）。

## 16. 风险与边界备注

- **当前本地组功能的冲突**：工作区已经有一版无服务器、支持 3+ 成员的本地组。本方案要求替换它，不能两套共存；这是最大的迁移风险。
- **置顶/删除现在是按 `event_id` 广播、目标是全部活跃 peer**。改成 item 级状态后，需要核对 UI 与历史记录里“event id”与“item”的区别，避免继续用本地 event id 跨设备引用。
- **重复流量**：同一内容可能被发两次（共享组 + 本地组）。这是让 `item.groups` 得到并集的代价；不通过发送端排路来省。接收端幂等必须可靠。
- **权限**：现有逐设备内容权限按 device 维度保留；发送每个组时都要在该组基础上应用同一套权限；某个组的副本被拒不能影响另一个组。内容权限只约束内容 copy（文本、文件等内容类别），不约束 ItemState 等控制元数据：状态事件照常发给 `item.groups` 里的组成员。
- **成员显示**：小组组成员信息只在设备页合并；组内成员表不跨组，且服务器看不到本地组。
- **时钟**：TTL 与墓碑留够时钟偏差余量；Lamport 是逻辑时钟，不用墙钟决定状态胜负。
- **本地组无权威**：一端解除而另一端不可达时，对端可能继续保留旧组；它发到已解除端会被拒绝。没有服务器能强制两端同时删除——这是本地组的设计边界，必须让 UI 和文档说明。
- **文件夹同步/通知同步**仍用共享组语义；不要把本方案的 item 逻辑套到 folder tombstones 上而不另行设计。

## 17. 决策记录（与讨论一一对应）

| # | 决定 |
|---|---|
| 1 | 置顶/删除/已读保留按组同步；已读目前没有实现，按同一 ItemState 机制预留 |
| 2 | 服务器移除设备不影响它的本地组（预期行为） |
| 3 | 界面按设备呈现，不显示组；至少能看懂连接方式与断开操作 |
| 4 | 本地组离线只保留待发并重试，TTL 过期即弃；没有服务器存储转发 |
| 5 | 接收端幂等；不做服务器拒绝/发送端抑制；后到 copy 保留组 id；状态向 `item.groups` 多组广播 |
| 6 | 当前版本每设备 0..1 个共享组；只本地组、只共享组都合法；最多 2 人的本地组可多个 |
| 7 | 移动端本期全量跟进：core-ts 与 mobile runtime 随各阶段同步实现，server/desktop/mobile 三端同批次硬切发布 |
| 8 | `read` 已读状态本期只在 ItemState 协议预留 op 枚举，不做 UI 与同步实现 |
| 9 | 标识符命名 knot→group 一次性全量改名（Go/TS/JSON API/表列名），wire 字段号与类型不变（附录 A.9） |
| 10 | 不做历史数据迁移：schema 升级一律破坏性重建，设备升级后重新配对（§12.1） |
| 11 | 2026-12-25 复核补遗：解除通知 wire 规格（A.11）、`deliveries.event_id` 降级为本地 join 列（A.12）、墓碑保留 30 天与保留期解耦（A.13）、knot 改名 wire 豁免清单（A.14） |

## 18. 附录 A：规格补遗（Phase 0 定稿 2026-12-24；A.11–A.14 为 2026-12-25 复核补遗）

审查发现设计正文遗留的未定义细节，在此定稿；与正文冲突时以本附录为准。

### A.1 设备级会话的握手语义

- 设备间直连会话（QUIC）是设备级的：`Hello/HelloAck` 的 `knot_id`（字段 7，本就 nullable）在直连会话中**置空**；组信息不进握手、不进 mDNS。
- 组授权全部在 envelope 层：收包先按 `group_id` 查组注册表 → 组存在且 active → sender 是该组成员 → epoch 允许 → recipients 含本机，然后才解密验签（正文 §6.2 的顺序不变）。
- 到服务器的会话仍绑定唯一共享组，握手 `knot_id` 照旧携带。

### A.2 会话控制消息归类

| 归类 | 消息 | 说明 |
|---|---|---|
| 组级（envelope 内，`group_id` 作用域） | KeyGrant / KeyRotate / Revoke / KeyAck / MemberAdmit / MemberProfile / PeerPolicy / DevList（仅共享组）/ ItemState / 本地组解除通知（A.11：envelope body 复用 Revoke 类型）/ 全部内容消息 | 本地组不发 DevList：成员恒为 2，来自 `group_members`；`localOnlyGroup` 的 roster union 机制删除；**裸控制帧 Revoke 一律不得删数据**，解除只认加密 envelope（A.11） |
| 设备级（会话控制帧，与组无关） | Hello / HelloAck / Ping / Pong / Presence / Bye / DeliveredAck / EnvelopeAck / EnvelopeReject / Error / Pair 系列 / 文件 chunk 帧 | DeliveredAck 继续按 `msg_id` 携带：`msg_id` 为 16B 全局唯一随机值，接收端按 `(group_id, msg_id)` 落 seen，发送端按 `msg_id` 索引自己的 outbox/deliveries，无歧义 |

### A.3 MsgClipAck 与投递状态归并

- ClipAck 仍**按 copy** 回：信封 `group_id` + body `(origin, seq)` 定位发送端该组的 copy 行；body 新增 `origin_id` 字段，便于直接关联 item。
- 发送端“按设备”的投递状态 = 该 item 发往该设备所在各组的所有 copy 的 delivery 行**全部终态**才终态；任一组 copy 过期时显示“部分过期”。

### A.4 loop guard 与序号

- `(origin, seq)` 防回环窗口收窄为**组内**语义：`seq` 是每设备每组的独立发送计数器。
- item 身份一律 `(origin_device, origin_id)`；跨组去重与组内重放窗口（seen `(group_id, msg_id)`）互不代替（正文 §5.1 不变）。

### A.5 存储补充

- 新表 `pending_item_states(group_id, origin_device, origin_id, action_id, body, expires_at_ms)`，主键 `(group_id, origin_device, origin_id, action_id)`：状态事件先到、内容后到时的持久 pending（正文 §9.1），TTL 到期清理。
- `item_state` 增加 `max_lamport` 列：该 item 已见的最大 lamport（区别于获胜记录的 `pin_lamport`）。
- 新表 `item_state_actions(origin_device, origin_id, action_id, applied_at_ms)`：`action_id` 去重的持久化，随 item 生命周期清理。
- `outbox` 保留 `msg_id` 主键，新增 `group_id NOT NULL`、`expires_at_ms`；`deliveries` 主键改 `(msg_id, peer_id)`（每 copy 每收件人一行）；`event_id` 列保留为本地 join 列，语义与限制见 A.12（原"退役"表述废止）。
- `seen_messages` 主键改 `(group_id, msg_id)`（正文 §6.2）。

### A.6 懒加载 / chunk fetch 的组路由

- item 存在于多组时，`MsgClipFetch`/`MsgChunkFetch` 优先走 LAN 直连（任一双方共同的活跃组），无 LAN 路径时走共享组；请求信封的 `group_id` 即所选组，对端用该组密钥服务 chunk。

### A.7 本地组 epoch、撤销与配对

- 本地组 `epoch` 恒为 1；按 epoch 递增的本地撤销路径（`local_rotate.go` 等）删除，撤销语义并入“解除”（正文 §11.2）。
- 本地组配对复用现有 LAN 发现 + SAS 流程与 wrap/transcript：发起方生成新 `group_id` 与新组密钥，`TranscriptInput`/wrap AAD 中原 knot_id 位置携带该 `group_id`；接受方确认后双方持久化。

### A.8 协议常量与字段号

- 新增 `MsgItemState = 0x0062`，加入 Go/TS 两端 `Known()` 白名单；`0x0060/0x0061`（ClipPin/ClipDelete）硬切后拒收。
- `ClipPut` 新增 `origin_id`（16B，必填）= **字段 17**（现字段 1..16 已占用）；`FileOffer` 等其余产生 item 的内容消息取各自字段表下一空位，以黄金向量定稿（Go/TS 互解测试）。
- 服务器改动面仅两处：`Known()` 白名单加 `MsgItemState`；admin 队列页 body_type 展示文案。队列/成员/轮换的单组模型不动。

### A.9 命名与 wire 兼容（决策 #9）

- 一次性改名提交：Go/TS 标识符与注释中的 knot 术语全量改为 group（`KnotID→GroupID`、`KnotKey→GroupKey`、`StoreKnotKeys→StoreGroupKeys`、`ids.KnotIDSize→ids.GroupIDSize`、JSON API `knot_id→group_id`、本地表列名、keystore `knot_keys→group_keys`、服务器侧标识符与 hub.db 列名同理）。
- **wire 不变**：envelope 字段 2 的字段号/类型/位置不动，`ThreadID`/`Backlog` 等明文字段照旧；改名只发生在代码与 schema 层（schema 按决策 #10 破坏性重建）。

### A.10 发布顺序（决策 #7）

- 三端同批次硬切：server → desktop → mobile；旧版本设备在新协议下无法同步，握手/入队被拒时给出"请升级"的明确提示。
- "请升级"提示已由实现覆盖：Go 端 `withProtocolUpgradeHint`（拒收退役/不兼容错误码时改写 reason）、core-ts 端 EnvelopeReject/Error 帧映射同款文案；本条无需专项开发（2026-12-25 复核注记）。

### A.11 本地组解除通知（wire 规格，2026-12-25 补遗）

- 发送方为执行解除的一端。完成本地删除后，向**已连接**的直连会话直接发送一条 best-effort 通知：普通组 envelope，`body_type = MsgRevoke (0x0052)`，`group_id = 被解除的组`，`epoch = 1`，`sender = 发起设备`，`recipients = [目标设备]`，TTL 5 分钟。不入 outbox、不重试。body（签名覆盖）字段：`1: group_id (16 B)`、`2: target_device (16 B)`。
- 接收校验（缺一不可）：`env.group_id` 对应组存在且 `kind = local_pair` 且 active；`body.group_id == env.group_id`；`body.target_device == 本机`；信封验签/重放/TTL 按 §6.2。通过后执行与本机解除相同的删除（组行、成员、该组 outbox/deliveries/seen、`item_groups`、`pending_item_states`、keystore 组密钥）；**不转发、不回发通知、不重发任何内容**。target 不是本机时静默丢弃。
- 共享组内收到 envelope-body Revoke：一律按不可用消息丢弃。共享组的成员撤销由服务器握手拒绝（`ErrRevoked`）与控制帧路径表达，与本节无关。
- 安全边界：解除通知**只承认加密 envelope 形式**；裸控制帧 Revoke 不得删数据（防止任意已认证会话对端伪造清库）。对端不可达时通知丢失，残留场景按 §11.2/§16 的既定边界处理（本机解除永远有效）。

### A.12 `deliveries.event_id` 语义（修正 A.5 的"退役"表述）

- 台账主键、状态机与跨设备对账以 `(msg_id, peer_id)` 为权威（A.5 不变）；设备级投递状态 = 同一 item 发往该设备各组 copy 的 delivery 行按 A.3 归并。
- `event_id` 保留为**本地 join 列**：item 的本地历史视图行 id 仍是 `event_id`（§12 clip_events 条、计划 2.2"UI 读路径零改动"决策），发送端历史/投递 UI 以它为 item→delivery 行的查询键；设计不提供其它替代路径，故撤回"退役"表述。
- 为保持现有剪贴板线格式，`ClipPut`/`ClipAck` 的字段 1 仍携带 `event_id`，用于把同一发送端事件的 ACK 和本地历史行关联起来；它不得用于跨设备 item 身份、去重或状态判定。item 的跨设备身份永远只有 `(origin_device, origin_id)`。

### A.13 墓碑保留边界（定稿 §10 公式）

- 墓碑行保留时长取固定 30 天，覆盖最大消息 TTL（7 天）+ 时钟偏差余量，满足 §10 原句"保留到超过最大消息 TTL"。
- 与剪贴板保留期解耦：`clip_max_age_days` 用户可配且无上界校验，"不小于保留期"会使墓碑寿命无终止语义，故删去该半句。
- 防复活不依赖墓碑行：(1) `items`/`item_state` 行永不被任何清理删除、`deleted` 单调；(2) 超 TTL 的迟到 copy 在信封层直接拒收（§5.1/§10）；(3) TTL 内到达的命中 `item_state.deleted`，只补组 id 并补发删除。墓碑只是"无 items 行"（开发库重置等）场景的辅助快速通道。

### A.14 knot 改名的 wire 豁免清单（细化决策 #9）

- A.9 定稿"wire 不变"，以下两处属 wire/兼容面，**豁免**不改名：
  1. 配对 QR / `necto://pair` URI 的参数名 `knot=`（Go/TS 解析对称、由黄金向量冻结；代码内字段与变量一律 `GroupID`）。
  2. 已执行过的历史迁移文件就地改名（v0003、keystore v0001）不回改：旧库差异由后续破坏性迁移兜底，不承诺残留列名对齐。
- 阶段验收相应放宽为：`grep -rni knot` 仅剩 A.14 豁免项与产品文案（"结绳"品牌词）、历史注释。
