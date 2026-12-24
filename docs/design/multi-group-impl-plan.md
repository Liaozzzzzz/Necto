# Necto 多组同步实施计划

> 状态：草案 v1（2026-12-24），待评审
> 配套设计：[multi-group.md](./multi-group.md)（设计定稿）
> 基线提交：`b791157`（本地组 v1、逐设备权限、LAN 配对、保留清理）
> 说明：本文把设计方案落成可执行的阶段计划：每阶段的任务、涉及文件、验收标准与风险。设计语义以 multi-group.md 为准，本文只补充"怎么做、按什么顺序做"。

## 0. 总纲

### 0.1 架构决策（本文档补充设计文档未定的一点）

**运行时采用"单 Service + 组上下文注册表"**：一个设备一个 `Service` 实例，内部维护 `GroupContext` 注册表（每组：`group_id`、kind、epoch 状态、成员、传输路由）。不采用"每组一个 Service 实例"。

理由：
- 设计 §6.3 要求设备级直连会话可夹带任何共同组的 envelope——多个 Service 实例会各自抢建到同一 peer 的 LAN 会话，违背该条；
- item 层（去重、状态、墓碑）天然是设备级单例，多 Service 需要在它们之上再加协调层，等于重构两次；
- 现有 `Service` 已同时支持 hub 会话与 direct 会话（`directClients` 是 per-device map），扩展为"1 个 hub 会话（共享组）+ N 个设备级 LAN 会话（本地组）"改动面最小。

### 0.2 阶段划分与规模

| 阶段 | 内容 | 相对规模 | 结束时仓库状态 |
|---|---|---|---|
| Phase 0 | 协议规格补遗（写回设计文档） | S | 规格冻结，可开工 |
| Phase 1 | 组注册表 + keyring + 运行时去单组化 | XL | 行为不变，单组回归全绿 |
| Phase 2 | item 模型与多组 fan-out | L | 单组下 item 语义生效 |
| Phase 3 | 状态同步迁移（ItemState） | M | pin/delete 按 item 广播 |
| Phase 4 | 本地组（2 人）+ 移动端 | XL | 多组全功能可用 |
| Phase 5 | UI / 迁移 / 验收发布 | M | 0.1.0-dev 硬切发布 |

纪律：
- 每阶段结束必须 `go build ./... && go test ./...`、core-ts `pnpm test`、桌面/移动 build 全绿，单独提交；
- 每阶段仓库都处于可发布（dev 通道）状态，不留半截协议；
- Phase 1–3 期间设备上**始终只有 0..1 个组**，多组能力用测试内注册的假组验证（见 2.6），Phase 4 才放开真实多组。

### 0.3 硬切发布顺序（设计 §7.2）

`server → desktop → mobile` 同批次发布。新协议拒绝旧 `MsgClipPin/MsgClipDelete` 与无 `origin_id` 的内容 copy；服务器需先带上新 `Known()` 白名单（见 0.8/Phase 0），否则新客户端的 ItemState 会被帧校验拒收。

---

## Phase 0 — 协议规格补遗（S）

把可行性审查发现的未定义细节写回设计文档（附录 A"规格补遗"），逐项如下：

| # | 补遗项 | 决定（建议） |
|---|---|---|
| 0.1 | 设备级会话的握手语义 | `Hello/HelloAck` 的 `knot_id`（字段 7，现已 nullable）在设备级直连会话中**置空**；组授权全部下沉到 envelope 层（按 `group_id` 查注册表）。hub 会话仍带共享组 id |
| 0.2 | 控制消息归类 | `MsgDevList`/`MsgPresence`：仅共享组会话使用（服务器权威）；本地组不发 DevList（成员恒为 2，来自 `group_members`）。`MsgPing/Pong`、chunk 帧：设备级。`MsgRevoke`/`MsgKeyRotate`/`MsgKeyGrant`：组级（字段 1 已是 knot_id→group_id） |
| 0.3 | `MsgClipAck` 归并 | ack 仍按 copy（组内 msg_id）回；发送端"按设备"的投递状态 = 该设备所在各组 copy 的 delivery 行**全部终态**才终态；任一组 expired 显示"部分过期" |
| 0.4 | loop guard 迁移 | `(origin, seq)` 防回环仅保留为**组内**重放窗口的补充；item 身份一律 `(origin_device, origin_id)`。`seq` 变为每组独立的发送序号 |
| 0.5 | 新表与列 | `pending_item_states(group_id, origin_device, origin_id, body, expires_at_ms)`；`item_state` 增加 `max_lamport` 列（区别于获胜记录的 `pin_lamport`） |
| 0.6 | 懒加载/chunk fetch 路由 | item 有多组时，`MsgChunkFetch`/`MsgClipFetch` 优先走 LAN 直连（任一双方共同活跃组），无 LAN 时走共享组 |
| 0.7 | 本地组 epoch | 恒为 1；删除按 epoch 递增的本地撤销路径（`core/service/local_rotate.go`、`local_revoke_notice_test.go` 相应语义并入"解除"） |
| 0.8 | 协议常量 | 新增 `MsgItemState = 0x0062`，加入 `protocol.Known()`（Go+TS）；`ClipPut` 新增 `origin_id` = **字段 17**（1..16 已占用）；`FileOffer` 等内容消息取各自字段表的下一空位；`0x0060/0x0061`（ClipPin/ClipDelete）硬切后拒收 |
| 0.9 | 服务器改动面 | 仅两处：`Known()` 白名单加 `MsgItemState`；admin 队列页 body_type 文案。队列/成员/轮换的单组模型不动（已核实入队不按 body_type 拦截，`core/store/queue.go`） |

**交付物**：multi-group.md 附录 A；本文档 0.3 发布顺序确认。
**验收**：评审通过，无未定义行为遗留。

---

## Phase 1 — 组注册表 + keyring + 运行时去单组化（XL）

> 目标：把"当前唯一组"假设从存储、密钥、运行时三层全部拆除，但**行为保持不变**（注册表里永远只有一个组）。这是全计划工作量最大、回归风险最高的一步，拆成 5 个子步骤，每步独立提交、独立回归。

### 1.1 存储层：v0014 迁移 + 组注册表 API

- 新迁移 `core/localstore/migrations/v0014_groups.sql`：
  - 建 `groups`、`group_members`（设计 §12 schema，`groups` 增 `state` 语义按 §12）；
  - `peers` 主键改 `(group_id, device_id)`：新表回填 `group_id = 现 knot_id`，设备显示列（name/platform/capabilities/last_seen）抽到 `devices` 表（`device_id` 主键）；
  - `outbox` 加 `group_id BLOB NOT NULL`、`expires_at_ms INTEGER`；`deliveries` 加 `group_id`（PK 改 `(group_id, event_id, peer_id)` 或等价）；`seen_messages` 主键改 `(group_id, msg_id)`；
  - `hub.binding` meta → 一行 `groups`：有服务器 URL 则 `kind=shared`，`LOCAL_GROUP_URL` 则 `kind=local_pair`；`group_members` 从 peers 回填；
  - 单事务；迁移前自动备份 `necto.db`/`keys.db`（设计 §12.1）。
- 新文件 `core/localstore/groups.go`：`ListGroups / GetGroup / UpsertGroup / SetGroupState / ListGroupMembers / UpsertMember / SetMemberState`；旧 API（`SaveHubBinding/GetHubBinding`）保留为兼容壳，内部读写 groups 表。
- 迁移测试：从 `b791157` 状态的真实 DB 升级（两种 binding 各一）+ 全新安装。

### 1.2 keyring 按组取钥

- `core/service/service.go` 的 `KeyRing` 接口：`KnotKey(epoch)` → `GroupKey(groupID, epoch)`；`MapKeyRing` 与桌面 keystore 适配器同步改；
- `core/keystore`：`knot_keys` 表与 `StoreKnotKeys/LoadKnotKeys/DeleteKnotKeys*` 已按 `(knot_id, epoch)` 索引——**只改 Go 命名与注释为 group 语义，不动表结构**（keys.db 免迁移）；
- 调用点改造：`rotate.go`、`local_rotate.go`、`pair.go`、`files.go`（`keyForSend`、chunk 封解）、`service.go`（KeyGrant 处理、`handleEnvelope`）。

### 1.3 Service 运行时：GroupContext 注册表

- `Service` 新增 `groups map[string]*GroupContext`（键 = hex(group_id)）：
  ```
  GroupContext {
      id []byte; kind shared|localPair
      members 从 group_members 加载
      epoch/minAcceptedEpoch 状态（shared：现有 hubEpoch 机制收进来；local：恒 1）
      transport 路由句柄（shared → s.client；local → LAN 会话池，Phase 4 实装，本阶段 local 不存在）
  }
  ```
- `HubConfig.KnotID` 从构造参数改为"共享组 GroupContext 的属性"；`s.hub.KnotID` 的 ~30 处引用逐点改为 `groupCtxOf(...)` 或构造信封时显式传组（清单见 1.3 附录）；
- 收包路径 `handleEnvelope`（service.go:1919 起）：`env.KnotID == s.hub.KnotID` 断言 → 按 `env.KnotID` 查注册表；组不存在/非活跃 → `settleUnusable`；密钥取 `GroupKey(env.KnotID, env.Epoch)`；成员校验查 `group_members`（本地组时校验 sender 是组内另一成员）；
- 控制帧 knot 校验（service.go:1696）与 `localRosterControl` 的 `peer.KnotID != s.hub.KnotID` 过滤（local_roster.go:35）改为组作用域查询；
- `flushOutbox`（service.go:977）：按 outbox 行的 `group_id` 路由——shared → `s.client`（现有窗口/租约逻辑不变）；local → 跳过（Phase 4 由 LAN worker 消费）。发送窗口按组独立计数；
- `keyForSend()` → `keyForSend(groupID)`。

**1.3 附录：`s.hub.KnotID` 改造点清单**（31 处，按文件）：`deliveries.go:57`、`files.go:224,251`、`file_lan.go:303`、`pair.go:116,374`、`local_rotate.go:71,80`、`relay_peer.go:35`、`rotate.go:85,95,368`、`service.go:878,909,1549,1604,1613,1696,1823,1924`、`notify.go:115`、`local_roster.go:35`、`policies.go:254` 及测试。

### 1.4 桌面接线

- `apps/desktop/sync.go`：`desktopSync` 持有组注册表视图而非单 `binding`；`isLocalGroupBinding` → `registry.HasOnlyLocalPair()` 等价查询；`LocalOnlyGroup` 选项改为从注册表推导；
- `apps/desktop/hub.go`/`server_bind.go`：JoinHub/CreateLocalGroup 写 groups 表（本阶段仍互斥——Phase 4 解除）；
- `handleRevokedSync`：`ResetGroupData` + `DeleteHubBinding` → 按组清理（只清共享组的行与密钥；本阶段行为等价，代码按组作用域写）。

### 1.5 core-ts / 移动端等价改造（行为不变）

- `packages/core-ts`：envelope 字段改名（wire 不变）、KeyRing 等价接口、binding 存储结构从单条改为 `groups[]`（AsyncStorage 键升版 + 一次性迁移）；
- `apps/mobile/src/services/runtime.ts`：`isLocalOnlyBinding` → 注册表查询；本阶段移动端仍单组。

### Phase 1 验收

1. 全部现有测试绿（Go、core-ts、desktop frontend、mobile jest）；
2. 新迁移测试：旧 DB（两种 binding）升级后数据完整、`PRAGMA user_version` 正确、备份文件存在；
3. 代码中 `grep -rn "s.hub.KnotID\|KnotKey(" core/ apps/` 只剩 GroupContext 内部与 keystore 适配层；
4. 手工回归：共享组配对/剪贴板/文件/文件夹/权限/撤销，本地组（3+ 旧模型）配对与同步——行为与 `b791157` 完全一致。

**风险**：改造面广（service 层 2100+ 行文件为主战场），单点漏改会以编译错误暴露（好）或以"拿错组密钥"沉默失败（坏）。缓解：1.2/1.3 完成后跑一遍 §15-12（跨组重放）雏形测试；所有信封构造收敛到唯一工厂函数 `sealForGroup(groupCtx, ...)`，禁止散点构造。

---

## Phase 2 — item 模型与多组 fan-out（L）

### 2.1 协议：`origin_id` 字段

- `core/clipboard/message.go`：`ClipPut` 加 `OriginID []byte`（字段 17，16B 必填）；`ClipAck` 保留 `(origin, seq)` 引用不变（组内语义）；
- `core/protocol/content.go` / 文件消息：`FileOffer` 等产生 item 的类型追加 `origin_id`（字段号按各自下一空位，Phase 0 定稿）;
- core-ts `clipboard.ts`/`content` 镜像 + `tests/vectors` 增加带 origin_id 的黄金向量（Go/TS 双向互解）。

### 2.2 存储 v0015：item 层表

- 新表（设计 §12 + 补遗 0.5）：`item_groups`、`item_state`（含 `max_lamport`）、`tombstones`、`pending_item_states`；
- `clip_events` 定位改为 **item 的本地视图**：加列 `origin_device BLOB`、`origin_id BLOB`（迁移时已存在的行：`origin_device=origin`，`origin_id` 置随机新值并回填 `item_groups` 到当前组——旧行不参与跨组去重，只保证本地不崩）；`event_id` 保留为本地行 id；
- `InsertRemoteContent`（core/localstore/sync.go）：去重判定改为 `(origin_device, origin_id)`；`content_id` 不一致 → 拒绝并告警（设计 §4.2）；
- 新文件 `core/localstore/items.go`：`CreateItem / GetItem / AddItemGroup / ItemGroups / PutItemState / GetItemState / Tombstone* / Pending*`。

### 2.3 发送端 fan-out（代码多组化，运行时仍单组）

- 产生动作入口（剪贴板捕获、主动发送、文件发送）统一走新函数 `fanOutItem(item) → []copy`：
  1. 生成 `origin_id`（`ids.RandomID(16)`），落 item 行；
  2. 遍历注册表 active 组：收件人 = `成员 - self ∩ 目标设备 ∩ peerpolicy 过滤`；非空则 `sealForGroup` 生成 copy（独立 `msg_id`、组内 `seq`、`expires_at = now + TTL`）入 outbox + deliveries；
  3. `item_groups` 写入全部 fan-out 组（设计 §8.4，不等 ack）；
- 现有单组发送路径全部改调 `fanOutItem`；`seq` 计数器改为 per-group（`meta` 键加组维度）。

### 2.4 接收端幂等（设计 §5.1/§9.1）

- `handleEnvelope` 内容分支：解出 `origin_id` 后走 item 判定——新建（应用剪贴板/入历史/通知）/ 已存在（只并 `item_groups`，不应用不通知）/ 墓碑（只并组）；三分支都回组级 delivered ack；
- 新组并入时触发状态补发钩子（Phase 3 实装，本阶段留空接口）；
- loop guard：`MarkSeen(msgID, origin, seq)` 语义收窄为组内重放窗（键改 `(group_id, msg_id)` 由 seen_messages 承担，LoopGuard 的 origin/seq 窗保留为纵深防御，按 0.4 补遗执行）。

### 2.5 TTL 与墓碑

- copy `expires_at_ms` 一律从创建时间算；发送前校验，过期标记 `expired` 不再发；接收端拒收过期（留时钟偏差余量，建议 5 分钟）；
- 墓碑保留 `max(14d, 剪贴板保留期) + 余量`；`prune.go`/`ledger_prune.go` 增加墓碑与 `pending_item_states` 的到期清理。

### 2.6 双组行为测试（不依赖 Phase 4）

测试内注册两个假组（共享 kind，密钥各自随机），同一 item 双组 fan-out → 验证：§15-11（同文本两次复制是两个 item）、双 copy 只应用一次、`item_groups` 并集、content_id 不一致拒绝、墓碑不复活、过期拒收、`(group_id,msg_id)` 与 item 去重互不代替（§15-12 雏形）。

### Phase 2 验收

§15 条目 11、12（部分）+ 2.6 全部；现有单组回归绿；Go/TS 黄金向量互操作通过。

**风险**：`clip_events`→item 视图的迁移触碰历史/FTS/置顶多个读路径（`fts.go`、`history` UI）。缓解：`event_id` 保持本地行 id 不变，UI 读路径零改动，只加 `origin_*` 列。

---

## Phase 3 — 状态同步迁移（M）

### 3.1 `MsgItemState` 编解码

- `core/clipboard`（或新 `core/itemstate`）：设计 §7.1 的 body（`origin_id/op/lamport/actor/action_id`），签名走现有 BodyWrapper；Go+TS + 向量；
- `protocol.Known()` 两端加 `0x0062`；服务器同批次部署（0.9）。

### 3.2 发送路径

- `SetPinned/DeleteClipboardEvent`（clipcontrol.go）改为：本地 item 状态先行 → 构造 ItemState（`action_id` 随机 16B，`lamport = item_state.max_lamport + 1`，写回 max）→ 向 `item_groups` 中每个 active 组各发一条（同 `action_id`，独立 msg_id）；
- `action_id` 去重表：`item_state_actions(origin_device, origin_id, action_id, applied_at_ms)`（或 pending 表复用），随 item 生命周期清理。

### 3.3 接收合并（设计 §9.3）

- 校验（组/成员/签名/TTL/重放）→ `action_id` 已应用则直接 ack；
- item 不存在：入 `pending_item_states`（带组、TTL），**不**把组加进 item_groups（不变量 5）；
- 合并规则：pin/unpin 按 `(lamport, actor, action_id)` LWW；read 单调 OR；delete 永久墓碑、压过一切后续 pin/read；更新 `max_lamport`；
- 绝不因收到状态事件而向其他组转发（不变量 6，代码层面：状态处理函数无 fan-out 调用，加注释锁死）。

### 3.4 新组状态补发（设计 §9.4）

- Phase 2 预留的钩子实装：content copy 首次并入新组时，把当前获胜状态记录（复用原 `action_id`/lamport）发往该组；delete 状态同样补发（§5.1-4）。

### 3.5 下线旧控制消息

- 删除 `MsgClipPin/MsgClipDelete` 处理与构造（clipcontrol.go 重写为 itemstate.go）；收到旧类型 → `settleUnusable`；
- UI（desktop frontend / mobile）pin/delete 调用改传 `origin_id` 维度标识；历史页数据源改 item 视图。

### Phase 3 验收

§15 条目 3（补发链路，用假组测）、4、5、14；并发 pin/unpin/delete 收敛的 property 测试（随机顺序重放同一动作集，终态一致）。

---

## Phase 4 — 本地组（2 人）+ 移动端（XL）

### 4.1 LAN 配对 v2：建 2 人组

- 复用现有 SAS 配对栈（`core/crypto/sas.go`、`core/service/lan_pair*.go`、pairwrap transcript）：发起方生成新 `group_id` + 新组密钥（epoch 1），配对成功双方写 `groups(kind=local_pair)` + `group_members`（恒 2 行）；
- 约束：同一对设备已有活跃本地组 → 拒绝重复创建（设计 §11.2）；与共享组共存 → **删除互斥**：`CreateLocalGroup` 不再调 `ResetGroupData`（hub.go:231），不再要求"无任何绑定"；
- `localOnlyGroup` 标志删除；`local_roster.go`（3+ roster union）删除——本地组成员恒为 2，无需 DevList；`local_rotate.go` epoch 撤销路径删除（补遗 0.7）。

### 4.2 运行时并存：hub 会话 + 设备级 LAN 会话

- 直连会话握手 `knot_id` 置空（补遗 0.1）；会话可承载**所有共同组**的 envelope，逐 envelope 组授权（Phase 1 的 `handleEnvelope` 已就位）；
- LAN worker（apps/desktop/lan.go `runLanFallback`）升级为一等传输：消费 outbox 中 `kind=local_pair` 组的行（按 group_id 路由，不再依赖 hub 连接状态判断）；共享组 copy 保留现有"LAN 优先、服务器兜底"路径；
- mDNS 不变（已不含组 id）。

### 4.3 解除流程（设计 §11.2）

- 本机解除：删组行、组成员、该组 outbox/deliveries、keystore 组密钥；`item_groups` 剔除该组；best-effort 通知（旧组密钥封装，对端收到即同样清理）；
- 对端残留时：其后续消息在本机因"组不存在"被拒（`settleUnusable`），对端 UI 提示需本机解除（§16 边界，文案见 Phase 5）。

### 4.4 旧本地组数据迁移（设计 §12.1）

- 升级时检测 `kind=local_pair` 且成员 >2：`groups.state` 置冻结，同步停摆，UI 提示"两两重新配对"；不自动拆分；历史内容保留。

### 4.5 移动端子阶段（可与 4.1–4.4 并行）

- `runtime.ts`：多绑定存储（groups[]）、本地组 LAN 会话与重试循环、解除流程；
- core-ts：本地组配对（SAS 客户端侧已存在，补 group_id 生成/存储）、组路由 outbox；
- 移动端 UI：设备页合并显示、添加设备双入口（Phase 5 联动）。

### Phase 4 验收

§15 条目 1、2、6、7、8、9、10、12、13；桌面↔移动互操作（共享组 + 本地组混合）；服务器不可达时本地组全功能。

**风险**：本阶段改动面横跨 Go/桌面/TS/移动四端，是排期最不确定的一步。缓解：4.5 独立并行；4.1–4.4 每步都有假组测试兜底（Phase 2 建的双组测试基建直接复用）。

---

## Phase 5 — UI / 迁移 / 验收发布（M）

### 5.1 设备页（设计 §13）

- 同 `device_id` 跨组合并为一行（数据源 = `devices` 表 + 各组 membership）；
- 徽标："通过服务器" / "局域网直连"（可并存）；全文案禁用"组"词汇；
- 移除设备拆两个动作："移除服务器访问"（共享组 revoke 请求）与"解除局域网直连"（本地组解除）；两者都在时分别列出；
- 添加设备双入口：配对码加入服务器组 / 查找附近设备（无服务器）；
- 投递状态按设备聚合（补遗 0.3 的归并规则）。

### 5.2 管理台

- 队列/成员页不变（单共享组）；"移除设备"处加说明文案：不影响局域网直连（设计 §11.1）。

### 5.3 全量验收

- 设计 §15 十五条全跑 + 新增两条：**设备级会话多组夹带**（一条 LAN 会话承载 L、S 两组 envelope，各自授权独立生效）、**移动端互操作回归**；
- 混沌/压力：断网重连、时钟偏移 ±10min、乱序注入、跨组重放攻击面（§15-12 全量）、outbox 万行级重试性能。

### 5.4 发布

- 版本 bump（协议能力位或版本号硬切，Phase 0 定稿口径）；
- 发布顺序 server → desktop → mobile 同批次；发布说明写明：旧版本设备将无法同步，需全端升级；>2 人本地组用户需重新配对。

---

## 风险登记册

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | Phase 1 漏改单组假设，拿错组密钥/发错组 | 高 | 信封构造收敛唯一工厂；跨组重放测试提前到 Phase 1 末 |
| R2 | 移动端工作量失控（core-ts 全量镜像） | 高 | Phase 4.5 独立并行子阶段；Phase 0 先冻结协议避免 TS 侧返工 |
| R3 | `clip_events`→item 迁移破坏历史/FTS/置顶读路径 | 中 | `event_id` 保持本地行 id；UI 读路径 Phase 2 零改动 |
| R4 | 旧本地组（3+ 成员）用户数据处置引发困惑 | 中 | 冻结 + 明确提示重新配对；发布说明覆盖 |
| R5 | LAN worker 与 hub 会话并存后的重试风暴/竞态 | 中 | outbox 按组路由后两者消费集不相交；租约机制沿用 |
| R6 | 硬切发布时三端版本不齐导致断联 | 中 | 同批次发布 + 握手能力位拒绝时给出明确升级提示文案 |

## 待确认决策（开工前需要拍板）

1. **移动端是否本期全量跟进**（影响 Phase 4/5 排期约一倍）；若延后，desktop+server 先硬切会把现网移动端全部打断——不建议；
2. `read` op 本期只在协议预留还是 UI 一并做（设计 §4.3 说预留，建议维持）；
3. `ThreadID`/`Backlog` 等明文提示字段是否随 `KnotID→GroupID` 一并改名（建议：wire 不动，Go/TS 类型改名，一个提交内完成）；
4. 迁移备份策略：自动备份保留几份、放哪（建议 `necto.db.bak-<version>`，保留 1 份）。

## 与设计文档的映射

| 设计章节 | 实施阶段 |
|---|---|
| §4 数据模型 / §12 存储 | Phase 1（1.1）、Phase 2（2.2） |
| §6 密钥/传输 | Phase 1（1.2/1.3）、Phase 4（4.2） |
| §7 协议 | Phase 0（定稿）、Phase 2（2.1）、Phase 3（3.1） |
| §5 去重 / §8 发送 / §9 接收与状态 | Phase 2、Phase 3 |
| §10 离线/TTL | Phase 2（2.5）、Phase 4（4.2） |
| §11 组生命周期 | Phase 4（4.1/4.3/4.4） |
| §13 UI | Phase 5 |
| §15 测试 | 各阶段验收 + Phase 5（5.3） |
| §16 风险 | 本文风险登记册 R1–R6 |
