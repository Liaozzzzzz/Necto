# Necto 多组同步实施计划

> 状态：v4（2026-12-25）——Phase 0 已完成；Phase 1–5 代码实现已大部分落地；设计侧复核补遗 A.11–A.14 已合入（决策 #11），执行欠账收敛为文末"复核欠账"清单；仍需补真实双端/多组验收
> 配套设计：[multi-group.md](./multi-group.md)（设计定稿 + 附录 A 规格补遗 A.1–A.14 + 决策记录 #1–11）
> 基线提交：`b791157`（本地组 v1、逐设备权限、LAN 配对、保留清理）
> 说明：本文把设计方案落成可执行的阶段计划：每阶段的任务、涉及文件、验收标准与风险。设计语义以 multi-group.md（含附录 A）为准，本文只补充"怎么做、按什么顺序做"。

## 0. 总纲

### 0.1 架构决策（本文档补充设计文档未定的一点）

**运行时采用"单 Service + 组上下文注册表"**：一个设备一个 `Service` 实例，内部维护 `GroupContext` 注册表（每组：`group_id`、kind、epoch 状态、成员、传输路由）。不采用"每组一个 Service 实例"。

理由：
- 设计 §6.3 / 附录 A.1 要求设备级直连会话可夹带任何共同组的 envelope——多个 Service 实例会各自抢建到同一 peer 的 LAN 会话，违背该条；
- item 层（去重、状态、墓碑）天然是设备级单例，多 Service 需要在它们之上再加协调层，等于重构两次；
- 现有 `Service` 已同时支持 hub 会话与 direct 会话（`directClients` 是 per-device map），扩展为"1 个 hub 会话（共享组）+ N 个设备级 LAN 会话（本地组）"改动面最小。

### 0.2 阶段划分与规模

| 阶段 | 内容 | 相对规模 | 状态 | 结束时仓库状态 |
|---|---|---|---|---|
| Phase 0 | 协议规格补遗（写回设计文档） | S | ✅ 完成 | 规格冻结（multi-group.md 附录 A） |
| Phase 1 | 全量改名 + 组注册表 + keyring + 运行时去单组化 | XL | 主体完成 | 行为不变，单组回归全绿 |
| Phase 2 | item 模型与多组 fan-out | L | 主体完成 | 单组下 item 语义生效 |
| Phase 3 | 状态同步迁移（ItemState） | M | 主体完成 | pin/delete 按 item 广播 |
| Phase 4 | 本地组（2 人）+ 移动端全量 | XL | 主体完成 | 多组全功能可用 |
| Phase 5 | UI / 验收发布 | M | 进行中 | 0.1.0-dev.1 硬切发布 |

纪律：
- 每阶段结束必须 `go build ./... && go test ./...`、core-ts `pnpm test`、桌面/移动 build 全绿，单独提交；
- 每阶段仓库都处于可发布（dev 通道）状态，不留半截协议；
- Phase 1–3 期间设备上**始终只有 0..1 个组**，多组能力用测试内注册的假组验证（见 2.6），Phase 4 才放开真实多组；
- 决策 #10：全程**不写任何历史数据迁移/回填/备份/冻结逻辑**，schema 变更一律破坏性重建。

### 0.3 硬切发布顺序（决策 #7 / 附录 A.10）

`server → desktop → mobile` 同批次发布，移动端本期全量跟进。新协议拒绝旧 `MsgClipPin/MsgClipDelete` 与无 `origin_id` 的内容 copy；服务器需先带上新 `Known()` 白名单，否则新客户端的 ItemState 会被帧校验拒收。升级后所有设备回到未配对状态、重新配对（决策 #10），发布说明必须写明。

---

## Phase 0 — 协议规格补遗（✅ 已完成，2026-12-24）

产出已合入 [multi-group.md](./multi-group.md)：

- **附录 A（§18）**：A.1 设备级会话握手（`knot_id` 置空、组授权下沉 envelope 层）；A.2 控制消息组级/设备级归类表（本地组不发 DevList，DeliveredAck 按全局唯一 `msg_id`）；A.3 ClipAck 按 copy 回 + 发送端设备级归并规则；A.4 loop guard 收窄为组内、`seq` 每组独立；A.5 存储补充（`pending_item_states`、`item_state.max_lamport`、`item_state_actions`、outbox/deliveries/seen 键设计）；A.6 chunk/懒加载 fetch 组路由（LAN 优先）；A.7 本地组 epoch 恒 1、删 epoch 撤销路径、SAS 配对携新 `group_id`；A.8 `MsgItemState=0x0062`、`ClipPut.origin_id=字段 17`、服务器仅两处改动；A.9 knot→group 全量改名（wire 不变）；A.10 三端同批次发布。
- **§12.1 重写**为"升级策略（不做历史数据迁移）"。
- **§17 决策记录**新增 #7（移动端全量跟进）、#8（read 仅协议预留）、#9（一并改名）、#10（不做数据迁移）。

---

## Phase 1 — 全量改名 + 组注册表 + 运行时去单组化（XL）

> 目标：把"当前唯一组"假设从命名、存储、密钥、运行时四层全部拆除，但**行为保持不变**（注册表里永远只有一个组）。这是全计划工作量最大、回归风险最高的一步，拆成 6 个子步骤，每步独立提交、独立回归。

### 1.0 全量改名提交（附录 A.9 / 决策 #9）

- 纯机械改名，一个提交完成，**wire 字段号/类型零变化**：
  - Go：`envelope.Header.KnotID→GroupID`、`ids.KnotIDSize→GroupIDSize`、`ids.NewKnotID→NewGroupID`、`KeyRing.KnotKey→GroupKey`、keystore `StoreKnotKeys/LoadKnotKeys/DeleteKnotKeys*→Store/Load/DeleteGroupKeys*`、rotation/keygrant/pairing/quic/handshake/hub 各结构体字段与变量；
  - schema：localstore `peers.knot_id→group_id`、keystore `knot_keys→group_keys`、hub.db `members.knot_id→group_id`、`kvKnotID("knot.id")→kvGroupID("group.id")`——全部按决策 #10 破坏性重建（migration 直接改目标 schema，旧库升级即清空重配对）；
  - JSON API：`httpapi` 的 `knot_id→group_id`（admin/desktop 前端消费端同步改）；
  - TS：core-ts 镜像改名（envelope.ts、ids.ts、keygrant.ts、pairing*.ts、session.ts 等）。
- 验收：全测试绿；黄金向量（tests/vectors）字节级不变——这是"wire 不变"的硬证据。

### 1.1 存储层：v0014 破坏性迁移 + 组注册表 API

- 新迁移 `core/localstore/migrations/v0014_groups.sql`（**drop/rebuild，无回填**）：
  - 建 `groups`、`group_members`（设计 §12 schema）；
  - 成员关系由新 `group_members` 表承载，设备显示列（name/platform/capabilities/last_seen）抽到新 `devices` 表（`device_id` 主键）；旧 `peers` 表退役为平行替代后的死表（禁止读写，择机从建表迁移中移除——设计 §12 已按"平行表替代"定稿）；
  - `outbox` 重建：保留 `msg_id` 主键 + 新增 `group_id NOT NULL`、`expires_at_ms`（附录 A.5）；
  - `deliveries` 重建：主键 `(msg_id, peer_id)`；`event_id` 保留为本地 join 列（设计 A.12，原"退役"表述废止）；
  - `seen_messages` 重建：主键 `(group_id, msg_id)`；
  - `hub.binding` meta 删除，不映射（升级 = 未配对，重新配对写入 groups 表）。
- 新文件 `core/localstore/groups.go`：`ListGroups / GetGroup / UpsertGroup / SetGroupState / ListGroupMembers / UpsertMember / SetMemberState`；`SaveHubBinding/GetHubBinding` 改为 groups 表之上的兼容壳（桌面接线在 1.4 切换后删除）。
- keystore：`group_keys` 表破坏性重建（1.0 已改名），旧密钥丢弃。
- 测试：旧 DB（`b791157` 状态）升级 → schema 正确、应用以未配对状态正常启动；全新安装路径。

### 1.2 keyring 按组取钥

- `KeyRing` 接口：`GroupKey(groupID, epoch)`（1.0 已改名，本步加 group 参数）；`MapKeyRing` 与桌面 keystore 适配器同步；
- 调用点：`rotate.go`、`local_rotate.go`、`pair.go`、`files.go`（`keyForSend`、chunk 封解）、`service.go`（KeyGrant 处理、`handleEnvelope`）。

### 1.3 Service 运行时：GroupContext 注册表

- `Service` 新增 `groups map[string]*GroupContext`（键 = hex(group_id)）：
  ```
  GroupContext {
      id []byte; kind shared|localPair
      members 从 group_members 加载
      epoch/minAcceptedEpoch 状态（shared：现有 hubEpoch 机制收进来；local：恒 1）
      transport 路由句柄（shared → s.client；local → LAN 会话池，Phase 4 实装，本阶段 local 分支不存在）
  }
  ```
- `HubConfig.GroupID` 从构造参数改为共享组 GroupContext 的属性；`s.hub.KnotID`（改名后 `s.hub.GroupID`）的 ~30 处引用逐点改为 `groupCtxOf(...)` 或构造信封时显式传组（清单见 1.3 附录）；
- 收包路径 `handleEnvelope`：`env.GroupID == s.hub.GroupID` 断言 → 按 `env.GroupID` 查注册表；组不存在/非活跃 → `settleUnusable`；密钥取 `GroupKey(env.GroupID, env.Epoch)`；成员校验查 `group_members`（附录 A.1 顺序）；
- 控制帧组校验（service.go:1696）与 `localRosterControl` 的组过滤（local_roster.go:35）改为组作用域查询（roster 机制本身 Phase 4 删除，本阶段只改查询方式）；
- `flushOutbox`：按 outbox 行的 `group_id` 路由——shared → `s.client`（现有窗口/租约逻辑不变）；local → 跳过（Phase 4 由 LAN worker 消费）。发送窗口按组独立计数；
- 信封构造收敛到唯一工厂函数 `sealForGroup(groupCtx, ...)`，禁止散点构造（风险 R1 缓解）；
- `keyForSend()` → `keyForSend(groupID)`。

**1.3 附录：单组假设改造点清单**（31 处，按文件，以改名前坐标记录）：`deliveries.go:57`、`files.go:224,251`、`file_lan.go:303`、`pair.go:116,374`、`local_rotate.go:71,80`、`relay_peer.go:35`、`rotate.go:85,95,368`、`service.go:878,909,1549,1604,1613,1696,1823,1924`、`notify.go:115`、`local_roster.go:35`、`policies.go:254` 及测试。

### 1.4 桌面接线

- `apps/desktop/sync.go`：`desktopSync` 持有组注册表视图而非单 `binding`；`isLocalGroupBinding` → `registry.HasOnlyLocalPair()` 等价查询；`LocalOnlyGroup` 选项从注册表推导；
- `apps/desktop/hub.go`/`server_bind.go`：JoinHub/CreateLocalGroup 写 groups 表（本阶段仍互斥——Phase 4 解除）；删除 `SaveHubBinding/GetHubBinding` 兼容壳；
- `handleRevokedSync`：`ResetGroupData` + `DeleteHubBinding` → 按组清理（只清共享组的行与密钥；本阶段行为等价，代码按组作用域写）。

### 1.5 core-ts / 移动端等价改造（行为不变）

- `packages/core-ts`：KeyRing 等价接口、组注册表类型；
- `apps/mobile/src/services/runtime.ts`：绑定存储直接换新键 `necto.groups.v1`（旧 `necto.binding.v1` 读取后删除，**不做数据迁移**——决策 #10，升级即重新配对）；`isLocalOnlyBinding` → 注册表查询。

### Phase 1 验收

1. 全部现有测试绿（Go、core-ts、desktop frontend、mobile jest）；
2. 破坏性升级测试：`b791157` 状态的 necto.db/keys.db 升级后应用以未配对状态正常启动；全新安装路径正常；
3. 黄金向量字节级不变（wire 兼容证据）；
4. 代码中 `grep -rni "knot" core/ apps/ packages/` 只剩设计 A.14 豁免清单（配对 URI 参数名 `knot=` 及其测试夹具）与产品文案（"结绳"品牌词）、历史注释说明；`GroupKey(groupID, epoch)` 之外无组密钥访问路径；
5. 手工回归（重新配对后）：共享组配对/剪贴板/文件/文件夹/权限/撤销，本地组（3+ 旧模型代码路径）新建与同步——行为与基线一致。

**风险**：改造面广（service 层 2100+ 行文件为主战场），单点漏改会以编译错误暴露（好）或以"拿错组密钥"沉默失败（坏）。缓解：1.0 改名先行让后续 diff 只剩结构变化；信封构造收敛唯一工厂；跨组重放测试（§15-12 雏形）提前到本阶段末。

---

## Phase 2 — item 模型与多组 fan-out（L）

### 2.1 协议：`origin_id` 字段（附录 A.8）

- `core/clipboard/message.go`：`ClipPut` 加 `OriginID []byte`（**字段 17**，16B 必填）；`ClipAck` body 加 `origin_id`（附录 A.3，`(origin, seq)` 引用保留为组内语义）；
- `core/protocol/content.go` / 文件消息：`FileOffer` 等产生 item 的类型追加 `origin_id`（各自字段表下一空位）；
- core-ts `clipboard.ts` 等镜像 + `tests/vectors` 增加带 origin_id 的黄金向量（Go/TS 双向互解）。

### 2.2 存储 v0015：item 层表（破坏性）

- `clip_events` 重建为 item 本地视图：加 `origin_device BLOB`、`origin_id BLOB` 列，历史行不回填（决策 #10，升级即清空剪贴板历史）；`event_id` 保留为本地行 id，UI 读路径零改动；
- 新表五张（附录 A.5）：`item_groups`、`item_state`（含 `max_lamport`）、`tombstones`、`pending_item_states`、`item_state_actions`；
- `InsertRemoteContent`（core/localstore/sync.go）：去重判定改为 `(origin_device, origin_id)`；`content_id` 不一致 → 拒绝并告警（设计 §4.2）；
- 新文件 `core/localstore/items.go`：`CreateItem / GetItem / AddItemGroup / ItemGroups / PutItemState / GetItemState / Tombstone* / Pending* / ActionSeen*`。

### 2.3 发送端 fan-out（代码多组化，运行时仍单组）

- 产生动作入口（剪贴板捕获、主动发送、文件发送）统一走新函数 `fanOutItem(item) → []copy`：
  1. 生成 `origin_id`（`ids.RandomID(16)`），落 item 行；
  2. 遍历注册表 active 组：收件人 = `成员 - self` 后按 `peerpolicy` 过滤；非空则 `sealForGroup` 生成 copy（独立 `msg_id`、**组内独立 `seq`**（附录 A.4）、`expires_at = now + TTL`）入 outbox + deliveries；
  3. `item_groups` 写入全部 fan-out 组（设计 §8.4，不等 ack）；
- `seq` 计数器改为 per-group（`meta` 键加组维度）。

### 2.4 接收端幂等（设计 §5.1/§9.1）

- `handleEnvelope` 内容分支：解出 `origin_id` 后走 item 判定——新建（应用剪贴板/入历史/通知）/ 已存在（只并 `item_groups`，不应用不通知）/ 墓碑（只并组）；三分支都回组级 delivered ack；
- 新组并入时触发状态补发钩子（Phase 3 实装，本阶段留空接口）；
- loop guard：`MarkSeen` 语义按附录 A.4 收窄为组内重放窗（键 `(group_id, msg_id)` 由 seen_messages 承担，origin/seq 窗保留为组内纵深防御）。

### 2.5 TTL 与墓碑

- copy `expires_at_ms` 一律从创建时间算；发送前校验，过期标记 `expired` 不再发；接收端拒收过期（时钟偏差余量 5 分钟）；
- 墓碑保留固定 30 天（A.13 定稿，与剪贴板保留期解耦）；`prune.go`/`ledger_prune.go` 增加墓碑、`pending_item_states`、`item_state_actions` 的到期清理。

### 2.6 双组行为测试（不依赖 Phase 4）

测试内注册两个假组（密钥各自随机），同一 item 双组 fan-out → 验证：§15-11（同文本两次复制是两个 item）、双 copy 只应用一次、`item_groups` 并集、content_id 不一致拒绝、墓碑不复活、过期拒收、`(group_id,msg_id)` 与 item 去重互不代替（§15-12 雏形）。

### Phase 2 验收

§15 条目 11、12（部分）+ 2.6 全部；现有单组回归绿；Go/TS 黄金向量互操作通过。

**风险**：`clip_events`→item 视图触碰历史/FTS/置顶多个读路径（`fts.go`、history UI）。缓解：`event_id` 保持本地行 id，UI 读路径 Phase 2 零改动，只加 `origin_*` 列。

---

## Phase 3 — 状态同步迁移（M）

### 3.1 `MsgItemState` 编解码（附录 A.8）

- 新 `core/itemstate`（或并入 `core/clipboard`）：设计 §7.1 body（`origin_id/op/lamport/actor/action_id`），签名走现有 BodyWrapper；`op` 枚举含 `read` 但本期不实现其行为（决策 #8）；Go+TS + 黄金向量；
- `protocol.Known()` 两端加 `0x0062`；服务器同批次部署（附录 A.8 第三点）。

### 3.2 发送路径

- `SetPinned/DeleteClipboardEvent`（clipcontrol.go）改为：本地 item 状态先行 → 构造 ItemState（`action_id` 随机 16B，`lamport = item_state.max_lamport + 1`，写回 max）→ 向 `item_groups` 中每个 active 组各发一条（同 `action_id`，独立 msg_id）；
- `action_id` 应用记录写 `item_state_actions`（附录 A.5），随 item 生命周期清理。

### 3.3 接收合并（设计 §9.3）

- 校验（组/成员/签名/TTL/重放）→ `item_state_actions` 已有该 `action_id` 则直接 ack；
- item 不存在：入 `pending_item_states`（带组、TTL），**不**把组加进 item_groups（不变量 5）；
- 合并规则：pin/unpin 按 `(lamport, actor, action_id)` LWW；read 单调 OR（仅存储，不同步展示）；delete 永久墓碑、压过一切后续 pin/read；更新 `max_lamport`；
- 绝不因收到状态事件而向其他组转发（不变量 6，状态处理函数内无 fan-out 调用，加注释锁死）。

### 3.4 新组状态补发（设计 §9.4）

- Phase 2 预留钩子实装：content copy 首次并入新组时，把当前获胜状态记录（复用原 `action_id`/lamport）发往该组；delete 状态同样补发（§5.1-4）。

### 3.5 下线旧控制消息

- 删除 `MsgClipPin/MsgClipDelete` 处理与构造（clipcontrol.go 重写为 itemstate 路径）；收到旧类型 → `settleUnusable`；
- UI（desktop frontend / mobile）pin/delete 调用改传 item 维度标识；历史页数据源改 item 视图。

### Phase 3 验收

§15 条目 3（补发链路，用假组测）、4、5、14；并发 pin/unpin/delete 收敛的 property 测试（随机顺序重放同一动作集，终态一致）。

---

## Phase 4 — 本地组（2 人）+ 移动端全量（XL）

### 4.1 LAN 配对 v2：建 2 人组（附录 A.7）

- 复用现有 SAS 配对栈（`core/crypto/sas.go`、`core/service/lan_pair*.go`、pairwrap transcript）：发起方生成新 `group_id` + 新组密钥（epoch 1），配对成功双方写 `groups(kind=local_pair)` + `group_members`（恒 2 行）；
- 约束：同一对设备已有活跃本地组 → 拒绝重复创建（设计 §11.2）；与共享组共存 → **删除互斥**：`CreateLocalGroup` 不再调 `ResetGroupData`（hub.go），不再要求"无任何绑定"；
- `localOnlyGroup` 标志删除；`local_roster.go`（3+ roster union）删除——本地组成员恒为 2，无需 DevList（附录 A.2）；`local_rotate.go` epoch 撤销路径删除（附录 A.7）。

### 4.2 运行时并存：hub 会话 + 设备级 LAN 会话

- 直连会话握手 `group_id` 置空（附录 A.1）；会话承载**所有共同组**的 envelope，逐 envelope 组授权（Phase 1 的 `handleEnvelope` 已就位）；
- LAN worker（apps/desktop/lan.go `runLanFallback`）升级为一等传输：消费 outbox 中 `kind=local_pair` 组的行（按 group_id 路由，不再依赖 hub 连接状态判断）；共享组 copy 保留现有"LAN 优先、服务器兜底"路径；
- 懒加载/chunk fetch 按附录 A.6 路由（LAN 优先，任一共同活跃组）；
- mDNS 不变（已不含组 id）。

### 4.3 解除流程（设计 §11.2）

- 本机解除：删组行、组成员、该组 outbox/deliveries、keystore 组密钥；`item_groups` 剔除该组；best-effort 通知（旧组密钥封装，对端收到即同样清理）；
- 解除通知的 wire 规格见设计 A.11（envelope-body Revoke，target 校验，裸控制帧不得删数据）。Go 与 core-ts 均已按此收发并校验；裸控制帧 Revoke 不再触发删除，本地组成员固定为配对时持久化的两人；
- 对端残留时：其后续消息在本机因"组不存在"被拒（`settleUnusable`），对端 UI 提示需本机解除（§16 边界，文案见 Phase 5）。

### 4.4 旧本地组处置（决策 #10，无迁移代码）

- >2 人旧本地组的数据已随 Phase 1 v0014 破坏性升级清除，**不写冻结/检测/拆分逻辑**；
- 发布说明告知：升级后所有设备需重新配对；本地组按新模型两两重建。

### 4.5 移动端子阶段（决策 #7：本期全量，与 4.1–4.4 并行）

- `runtime.ts`：多组注册表落地（`necto.groups.v1`）、本地组 LAN 会话与重试循环、解除流程、设备级会话握手（group_id 置空）；
- core-ts：本地组配对（SAS 客户端侧已存在，补 `group_id` 生成/存储）、组路由 outbox、ItemState 全链路（与 Phase 3 的 TS 侧合并推进）；
- 移动端 UI：设备页合并显示、添加设备双入口（与 Phase 5 联动）。

### Phase 4 验收

§15 条目 1、2、6、7、8、9、10、12、13；桌面↔移动互操作（共享组 + 本地组混合）；服务器不可达时本地组全功能。

**风险**：本阶段横跨 Go/桌面/TS/移动四端，是排期最不确定的一步。缓解：4.5 独立并行；4.1–4.4 每步都有假组测试兜底（Phase 2 建的双组测试基建直接复用）。

---

## Phase 5 — UI / 验收发布（M）

### 5.1 设备页（设计 §13）

- 同 `device_id` 跨组合并为一行（数据源 = `group_members`；`devices` 仅作显示缓存，读路径不使用）；
- 徽标："通过服务器" / "局域网直连"（可并存）；全文案禁用"组"词汇；
- 移除设备拆两个动作："移除服务器访问"（共享组 revoke 请求）与"解除局域网直连"（本地组解除）；两者都在时分别列出；
- 添加设备双入口：配对码加入服务器组 / 查找附近设备（无服务器）；
- 投递状态按设备聚合（附录 A.3 归并规则）。

### 5.2 管理台

- 队列/成员页不变（单共享组）；"移除设备"处加说明文案：不影响局域网直连（设计 §11.1）。

### 5.3 全量验收

- 设计 §15 十五条全跑 + 新增两条：**设备级会话多组夹带**（一条 LAN 会话承载 L、S 两组 envelope，各自授权独立生效）、**移动端互操作回归**；
- 混沌/压力：断网重连、时钟偏移 ±10min、乱序注入、跨组重放攻击面（§15-12 全量）、outbox 万行级重试性能。

### 5.4 发布

- 版本 bump（硬切，附录 A.10）；发布顺序 server → desktop → mobile 同批次；
- 发布说明三条必写：旧版本设备无法同步、需全端升级；升级后需重新配对（决策 #10）；旧本地组需两两重建。

---

## 2026-12-25 复核欠账（对照设计 A.11–A.14 与 §15 全量清单）

本期明确排除项（已决策，不再追踪）：独立开发"请升级"提示（Go `withProtocolUpgradeHint` 与 core-ts 已覆盖主路径，见 A.10 注记）。版本 bump 与发布说明仍按 5.4 在发布时执行，不作为开发期验收项（发布时强制全端重发重配）。

| # | 欠账 | 依据 | 优先级 |
|---|---|---|---|
| Q1 | **已完成**：A.11 envelope 解除通知与裸 Revoke 不删数据；移除 `localOnlyGroup` roster 与旧 ClipPin/Delete 构造/回调，退役消息明确拒收；移动端只认配对时持久化的本地组成员 | 设计 A.2/A.11、计划 3.5/4.3 | **已完成（2026-12-25）** |
| Q2 | **已完成**：`itemstate-01.json`、`fileoffer-01.json` 黄金向量与 Go/TS 双向 round-trip 测试；`core/itemstate` 单测 | 设计 A.8"以黄金向量定稿"、计划 2.1/3.1 | **已完成（2026-12-25）** |
| Q3 | **已完成**：v13 旧库经 v14–v17 破坏性重建后未配对启动、旧历史与旧 hub binding 不保留；旧 keystore v1 升级丢弃旧组密钥且不保留配对身份；`SharedGroup` 以 groups 为主源且忽略损坏 legacy meta | 计划 1.1 测试项、1.4 | **已完成（2026-12-25）** |
| Q4 | **部分完成**：已补 1 共享组 + 2 本地组、3 设备的 fan-out/去重/组并集测试；仍缺 15-5 并发收敛 property 测试、15-3 Go 端补发时序、15-6 Go 端跨重启、15-8 撤销后本地组继续、15-9 三台拒入/重配对新组、15-10/13 不回填 | 设计 §15、计划 Phase 3/4 验收、2.6/5.3 | P2 |
| Q5 | **已完成**：`SaveSharedGroup`/`SharedGroup` 取代 `SaveHubBinding`/`GetHubBinding` 兼容壳，只读写 groups 表；v0017 删除死 `peers` 表；`InsertRemoteContent` 不再用 `event_id` 冒充 `origin_id`，去掉不带组维度的 `(origin, seq, content_id)` 持久去重；outbox/交付/拒绝交付/seen 均拒绝缺失或全零 group_id（v0018 去掉三表的全零 DEFAULT）；`isSharedGroupID` 只认真实注册的 shared 组，零组不再混合 | 计划 1.4、设计不变量 1/7、§12.1 | **已完成（2026-12-25）** |
| Q6 | **已完成**：移动端旧服务器绑定入口、互斥文案与死代码已移除；已配对设备可另建局域网设备网络（共享组换组仍须先退出旧组）；`applyItemState` 去除未用参数，v0014 补历史迁移改名边界说明 | 设计 §13、工程卫生 | **已完成（2026-12-25）** |
| Q7 | **已完成**：`.github/workflows/test.yml` 在 Linux 执行 `go build ./...`、Go core/vector 测试、core-ts 与桌面/管理台测试和构建、移动端 typecheck 与 Jest；新增 macOS runner 执行 `go test ./apps/desktop/...`（Linux 上 desktop 包 build-tag 空转已消除） | 计划纪律 0.2 | **已完成（2026-12-25）** |

> **A.3 收尾（2026-12-25）**：PC 手动重试只重置 queued/sent/failed 组副本，保留 acked/stored/skipped/rejected 副本；ClipAck 优先按 `origin_id` 定位 item。移动端在 `deliveryPeers[peer].copies[group]` 持久化每组状态，设备状态等待所有组副本终态后再聚合，ClipAck 回调携带信封 `group_id`。

> **功能缺口收尾（2026-12-25）**：移动端本地 outbox TTL 到期会标记对应组副本 `expired`，并按 A.3 归并为 `partial_expired`/`expired`；桌面端共享组文件在 hub 在线时恢复 LAN-first；文件 item 的置顶/删除接入 ItemState，桌面端与移动端文件历史均提供操作，桌面端删除后按 item 状态从历史视图隐藏（磁盘文件与 wire transfer 保留）。

---

## 风险登记册

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | Phase 1 漏改单组假设，拿错组密钥/发错组 | 高 | 1.0 改名先行收敛 diff；信封构造唯一工厂；跨组重放测试提前到 Phase 1 末 |
| R2 | 移动端工作量（core-ts 全量镜像，决策 #7 已确认在本期） | 高 | Phase 4.5 独立并行子阶段；Phase 0 已冻结协议避免 TS 侧返工；Phase 1–3 的 TS 任务随各阶段验收强制完成，不留尾巴 |
| R3 | `clip_events`→item 视图破坏历史/FTS/置顶读路径 | 中 | `event_id` 保持本地行 id；UI 读路径 Phase 2 零改动 |
| R4 | 破坏性升级导致开发期反复重配对（工作流摩擦） | 低 | 可选的一次性 `INSERT..SELECT` 开发便利（§12.1，不作为承诺功能、验收不覆盖） |
| R5 | LAN worker 与 hub 会话并存后的重试风暴/竞态 | 中 | outbox 按组路由后两者消费集不相交；租约机制沿用 |
| R6 | 硬切发布时三端版本不齐导致断联 | 中 | 同批次发布 + 被拒时给出明确"请升级"提示（附录 A.10） |

## 已决策记录（2026-12-24，对应设计文档 §17 #7–10）

| # | 问题 | 决定 |
|---|---|---|
| 1 | 移动端是否本期跟进 | **全量跟进**：core-ts + mobile runtime 随各阶段实现，三端同批次硬切 |
| 2 | `read` 已读状态 | **仅协议预留**（ItemState op 枚举含 read），不做 UI 与同步实现 |
| 3 | `ThreadID`/`Backlog` 等随 knot→group 改名 | **一并改名**：一个提交完成全量 knot→group（Go/TS/JSON/schema），wire 字段号与类型不变 |
| 4 | 历史数据迁移 | **不考虑**：schema 升级一律破坏性重建，升级后重新配对；不写备份/回填/冻结逻辑 |
| 5 | "请升级"提示专项与发布动作（版本 bump/发布说明） | **本期不做**：不存在旧版本，发布时强制全端重发重配；不兼容拒绝的升级文案已由 `withProtocolUpgradeHint`（Go）与 core-ts 错误映射覆盖（设计 A.10 注记） |

## 与设计文档的映射

| 设计章节 | 实施阶段 |
|---|---|
| 附录 A（规格补遗） | Phase 0（已完成），各阶段按 A.x 执行 |
| A.11–A.14（2026-12-25 复核补遗，决策 #11） | Phase 4.3（解除通知）、"复核欠账"Q1/Q2/Q5 |
| §4 数据模型 / §12 存储 | Phase 1（1.1）、Phase 2（2.2） |
| §6 密钥/传输 | Phase 1（1.2/1.3）、Phase 4（4.2） |
| §7 协议 | Phase 2（2.1）、Phase 3（3.1） |
| §5 去重 / §8 发送 / §9 接收与状态 | Phase 2、Phase 3 |
| §10 离线/TTL | Phase 2（2.5）、Phase 4（4.2） |
| §11 组生命周期 | Phase 4（4.1/4.3/4.4） |
| §12.1 升级策略 | Phase 1（1.1）、Phase 2（2.2）破坏性迁移 |
| §13 UI | Phase 5 |
| §15 测试 | 各阶段验收 + Phase 5（5.3） |
| §16 风险 | 本文风险登记册 R1–R6 |
