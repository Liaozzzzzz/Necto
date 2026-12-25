# Necto 多组方案：实现 vs 设计 vs 计划 差异总账

> 复核日期：2026-12-25
> 依据文档：[multi-group.md](./multi-group.md)（设计定稿 + 附录 A.1–A.14 + 决策 #1–11）、[multi-group-impl-plan.md](./multi-group-impl-plan.md)（v4）
> 代码基线：`d1af2a0`（feat(files): add item-level pin and delete to file history）
> 方法：按 Phase 1→5 逐层只读静态核查 + 定向测试实跑；全部"高/中"结论经二次复核。未跑真机双端互操作。
> 复核修订（2026-12-25）：按二次复核修正了计数、测试覆盖判定与若干引用表述；结论不变。
> 修复记录：[multi-group-impl-fix-2026-12-25.md](./multi-group-impl-fix-2026-12-25.md)（本文保留为基线 `d1af2a0` 的审查快照）

## 0. 结论速览

| 阶段 | 计划声称 | 实测结论 |
|---|---|---|
| Phase 1 改名 + 注册表 + keyring + 去单组化 | 主体完成 | **基本达成**，欠 3 项收口（兼容壳、唯一工厂、零组判定） |
| Phase 2 item 模型 + 多组 fan-out | 主体完成 | **剪贴板路径达成；文件路径未达成**（P0-1） |
| Phase 3 ItemState | 主体完成 | **达成**（不变量 5/6 双端守住），2 个中危细节 |
| Phase 4 二人本地组 + 移动端 | 主体完成 | **Go 侧达成，跨端互操作有 P0**（P0-2） |
| Phase 5 UI / 验收 / 发布 | 进行中 | **文案违规、验收未跑、CI 桌面项空转、移动版本未 bump** |

不变量层面质量很高：1/2/4/5/6/7/8 均有结构性保证与注释锁死。失守集中在 **不变量 3（新内容全组 fan-out）** 与 **§13（用户感知不到组）**。

## 1. P0：与设计的硬冲突

### 1.1 桌面发文件绕过按组 fan-out —— 同一动作产生 N 个 item、缺组 copy

违反 §4.2「一次动作一个 `origin_id`」、§8 末段「每个组都必须有 copy」、不变量 3、§15-1/2。

证据链：

- `core/service/file_lan.go:129-135`：`sendFileToPeer` 在 `Offer.OriginID` 为空时**现场新生成** origin_id；`:155` `recordFileItem(ctx, gc.ID, …)` 只登记**一个组**的 copy。
- `core/service/file_lan.go:77 / :94`：`SendFileToLAN` 用 `groupForPeer(peerID, preferLocal=true, false)`、`SendFileToRelay` 用 `sharedOnly=true` —— 每次只落到一个组。
- `apps/desktop/lan.go:1236 / :1336 / :1338`：桌面按**逐 peer** 调用上述函数；`apps/desktop/hub.go:576-583` 显示这是主发送路径（`sendFilesLANFirst` / `sendFilesViaLAN`），仅 LAN 失败子集才回落到 fan-out 的 `SendFileTo`。

后果：

1. A→{B,C} 发同一文件得到 2 个不同 item（接收端之间不幂等，各见一条历史）；
2. LAN-first 的 copy 只进本地组（或只进共享组）→ `item.groups` 不完整 → 后续置顶/删除广播不到另一组（§9.2/§9.4）；
3. 发送端投递台账只记一组，历史详情的"待发送/部分过期"失真（A.3）。

注：**移动端文件 fan-out 是正确的**（`apps/mobile/src/services/runtime.ts:4290-4334`，全组共享 origin_id/content_id），缺陷仅在 Go 桌面侧。

### 1.2 手机端发起的"本地组"邀请被桌面登记为共享组

违反 §0 条 1、§4.1、§11.2、§6.3、A.11、§13。

- 移动侧本地邀请 URI 携带哨兵 hub 字段：`apps/mobile/src/services/runtime.ts:1744-1748`（`hubUrl: LOCAL_GROUP_URL`、`hubDeviceId`、`hubEd25519Public` = 手机自身身份）。
- 哨兵串 `ws://local-group.invalid:9/ws/v1` 全仓**只出现在 TS**（`packages/core-ts/src/pairing_session.ts:304`、`apps/mobile/src/services/serialization.ts:320`、mobile runtime 与测试），Go 侧零识别；Go 判定本地邀请的唯一依据是 hub 字段全空：`core/service/lan_pair.go:75`、`apps/desktop/hub.go:103-106`。
- 于是桌面走共享分支 `core/service/lan_pair.go:185-198` → `core/localstore/hubbinding.go:66-77` 以 `Kind=GroupShared` 落库，**并顺带 `DeleteGroup` 掉桌面原有的真共享组**（占死 0..1 名额）。
- 连带失效：`core/service/localgroup.go:209-212` 要求 `kind=local_pair`，否则 `settleUnusable` → 手机发出的解除通知被桌面丢弃；`LeaveLocalGroup`（:153-155）同样拒绝 → 桌面无法按 A.11 解除该组；设备页给它挂"通过服务器"徽标（违反 §13）；桌面日后加入真服务器组被阻塞（§11.1）。
- 反向（桌面邀请 → 手机）正常：`apps/mobile/src/services/runtime.ts:1366-1367 / :1403` 兼容无 hub 字段的 URI。
- **该缺陷已被测试固化为预期**：`apps/mobile/__tests__/runtime_local_group.test.ts:4` 名为 "without any hub identity"，却在 :38-40 断言 `hubUrl` 为哨兵、`hubDeviceId`/`hubEd25519Public` 存在。

### 1.3 §13「用户感知不到组」在移动端系统性失守

可直接上屏的违规文案：

| 位置 | 文案 |
|---|---|
| `apps/mobile/src/pages/onboarding/index.tsx:241` | `LOCAL GROUP · 仅局域网` |
| `apps/mobile/src/pages/onboarding/index.tsx:245` | 「这个**组**的密钥、设备和内容都留在本机」 |
| `apps/mobile/src/pages/history/components/clipboard-detail/index.tsx:108` | 「部分**组**副本已过期。」 |
| `apps/mobile/src/services/runtime.ts:5692` | 「部分本地**组**的文件副本暂未送达…」 |
| `apps/mobile/src/services/runtime.ts:5727 / :5753` | 「稍后会自动重试其余**组**」（:5753 直接进 pairing toast，必然上屏） |
| `apps/desktop/unpaired_pair.go:253` | 「对方已经是同**组**成员，无需重新配对。」 |
| `apps/desktop/server_bind.go:166` | 「…加入**共享组**」（唯一入口 `bridge.ts:252 connectLocalGroupToServer` 前端零调用，低） |

管理台用户可见文案零"组"（`apps/admin/src` grep 无命中）；`README.md:278` 的界面文案规范反而**要求使用「设备组」**，与 §13 规范级对立（见 §5.3）。

注：§13 自身的示例文案 :415 也写了「服务器设备**组**」，与 :414 的字面禁令冲突（见 §5.1-2）。本节的判定依据是 §13 的「用户感知不到组」意图与 :418「状态按设备展示、不按组展示」，不是字面引用冲突。

## 2. P1：语义与健壮性偏差

| # | 设计条款 | 代码现状 | 位置 |
|---|---|---|---|
| 1 | §10「TTL 到即本地标记 expired **并删除待发 copy**」 | 只标 `state=4`，清理 SQL 为 `state IN (2,3)` → 过期密文永久驻留 | `core/localstore/prune.go:26`、`core/localstore/outbox.go:169-179` |
| 2 | §10「过期后…不重发」 | `retryableOnly` 排除集 `(2,3,5,6)` 不含 4，且重写 `expires_at_ms` → 手动重试复活过期副本并重开 7d 窗口；§4.2 的 `expired` 无独立枚举，靠 `last_error` 字符串嗅探 | `core/localstore/deliveries.go:657-665`、`apps/desktop/deliveries.go:107-113` |
| 3 | §5.3「幂等必须跨重启保留」的收敛含义 | `RecordItemAction` 与 `PutItemState` 是两次独立提交：崩溃落在两者之间时，重投副本命中 dedupe 直接 ack（`if !recorded { return false, nil }`），该状态动作在本机**永久丢失** | `core/service/itemstate.go:214-231`、`core/localstore/items.go:343-350` |
| 4 | §16 逐设备内容权限（**已确认不约束 ItemState**） | 状态 fan-out 收件人 = 组内 active 成员 − self，**未过** `contentSendAllowed`（内容路径有）——2026-12-25 决策：内容权限只控制内容同步，不约束 ItemState 控制元数据，保持现状 | `core/service/itemstate.go:75-84` |
| 5 | §5.1/A.4 两层去重互不代替 | `clip_events` 上另有**不带组维度**的 `(origin, seq, content_id)` 持久去重：某组被跳过导致计数器漂移时，同内容不同 item 的两条 copy 可能被误判 duplicate | `core/localstore/remote.go:179-191` |
| 6 | §10 状态事件与内容 copy 走同一队列/TTL | 移动端无 `item_state` outbox：直发 + 重连时重放，无"过期即弃" | `apps/mobile/src/services/runtime.ts:5196-5218, 5248-5261` |
| 7 | A.11「向**已连接的直连会话**发送」+ §6.3 本地流量不经服务器 | 移动端向 target 的全部 directSessions 发解除通知，含 relay 源（`directSessionOrigins` 已有记录却未用于过滤） | `apps/mobile/src/services/runtime.ts:3227-3231` |
| 8 | §11.2「同一对已有本地组则不再建」 | 检查发生在 PairConfirm，而 `CreateLocalGroup`/`CreateLocalInvitation` 在配对前已落组 → 被拒后本机留下**只有自己的空活跃 local 组** | `core/service/pair.go:438-442`、`core/service/lan_pair.go:137-150`、`apps/desktop/hub.go:400-424` |
| 9 | §11.1「换组需先退出旧组」 | 桌面 `SaveHubBinding` 直接 `DeleteGroup` 旧共享组；移动端 `pair()` 静默 filter 掉旧 shared；两端均无"将退出当前设备网络"的确认文案 | `core/localstore/hubbinding.go:73-77`、`apps/mobile/src/services/runtime.ts:1420-1425` |
| 10 | A.6 fetch 组路由 | `MsgClipFetch (0x0012)` 两端**仅有编解码、无任何调用方**；chunk 供块端未排除 relay-origin 会话为 local 组 transfer 供块 | `core/protocol/constants.go:36-37`、`core/service/files.go:747-758`、`core/service/direct_chunk_fetch.go:27-44` |
| 11 | §16「v1 本地组必须替换，不能两套共存」 | 服务器侧仍保留"导入本地组"面：`AdoptLocalGroup` + bind-token API + CLI 文案（桌面入口已死） | `core/hub/bind.go:30-104`、`core/httpapi/routes.go:69`、`core/httpapi/group_bind.go:41-78`、`cmd/necto/pair.go:639-692` |
| 12 | §4.1 组 `kind` 为注册表真值 | 移动端 kind 由哨兵 URL 推导，**持久化的 `record.kind` 不作数**；binding.url 一旦漂移即把 local 组重解读为 shared（连带 hub 冲刷、解除路径失效） | `apps/mobile/src/services/serialization.ts:320`、`apps/mobile/src/services/runtime.ts:88, 272-274, 658` |
| 13 | Q5 自认欠账（仍在） | `isSharedGroupID` 把空/全零 group_id 判为 shared；schema 三表 `group_id DEFAULT X'00…'` 可被裸 SQL 绕过（应用层 `validStoredGroupID` 已拦） | `core/service/groups.go:153-163`、`core/localstore/migrations/v0014_groups.sql:47,66,85` |
| 14 | 计划 1.4 要求删除兼容壳 | `SaveHubBinding/GetHubBinding` 仍在且被 desktop 多处调用（底层已改为只读 groups） | `core/localstore/hubbinding.go:61-94`；调用点 `apps/desktop/sync.go:133`、`server_bind.go:180-195`、`hub.go:69`、`unpaired_pair.go:59-231` |
| 15 | 计划 1.3「信封构造收敛唯一工厂 `sealForGroup`」（R1 缓解） | 无该工厂；`envelope.Header{}` 字面量构造点 9 处生产代码（`files.go` 两处；逐点核查 groupID 来源均正确，但缓解措施未落地） | `files.go:395/435`、`itemstate.go:99`、`localgroup.go:170`、`file_lan.go:315`、`policies.go:273`、`notify.go:114`、`service.go:1021`、`deliveries.go:57` |
| 16 | 计划 5.3 混沌项「时钟偏移 ±10min」 | 实现拒过期余量为 **5 分钟**，且无任何时钟偏移测试 | `core/service/service.go:2043-2048` |

## 3. §15 验收清单覆盖矩阵

| # | 条目 | 覆盖 | 判定 |
|---|---|---|---|
| 1 | 1 共享 + 2 本地各一条 copy、各组只解本组 | `core/service/multigroup_test.go:172-268`、`:103-108` | 部分（无"C 解不出 A-B copy"定向用例） |
| 2 | 同 origin_id 双组 → 单 item、groups={L,S} | `multigroup_test.go:41-170`、`apps/mobile/__tests__/runtime_incoming_clip.test.ts:135` | 已覆盖 |
| 3 | 先 L 置顶、后到 S copy → S 状态补发 | Go 零覆盖（`resendItemStateOnGroupJoin` 无断言）；移动 `runtime_incoming_clip.test.ts:208` | 部分（Go 缺） |
| 4 | 同 action_id 多组只应用一次 | `multigroup_test.go:148-169`、`device_session.test.ts:140-152` | 部分（未断言 action_id 相同/仅应用一次） |
| 5 | 并发 pin/unpin 收敛、delete 压 pin、迟到不复活 | 仅迟到不复活（`multigroup_test.go:289-301`）；**无 property/乱序测试** | 部分 |
| 6 | 本地 outbox 跨重启、上线补发、过期不重发、拒过期 | 移动 `runtime_local_outbox.test.ts`（注入内存数组，未测 AsyncStorage 重读）；Go 无跨重启用例 | 部分 |
| 7 | 服务器不可达本地照常、流量永不上服务器 | `lan_peer_test.go:19/123`、`localtransport_test.go:13-22` | 部分（无 hub 队列无 local 行的正向断言） |
| 8 | 服务器移除设备后本地组继续可用 | 移动 `runtime_local_remove.test.ts:288` 只断言本地组记录保留、连接标记仍在（**未验收发**）；Go/桌面**无** | 部分（仅留存，未验可用；Go 未覆盖） |
| 9 | 三台拒入、解除后旧钥拒收、重配对新组 | `TestLocalPairCreateFanOutAndLeave` 覆盖 `LeaveLocalGroup` 的组行/outbox 清理（`multigroup_test.go:362-376`）；旧钥拒收/重配对新组/三台拒入无测试 | 部分 |
| 10 | 无共享组可用；后入共享组不回填 | `apps/desktop/local_group_test.go:19-61`；回填无测 | 部分 |
| 11 | 同文本两次=两 item | `apps/desktop/service_test.go:195-210` | 已覆盖（直接反证 README:51） |
| 12 | 跨组重放信封/chunk 失败；双层去重互不代替 | 钥/AAD 层 + `TestLargeClipboardBlobUsesGroupSpecificManifests` | 部分（无原样重放攻击正用例） |
| 13 | 新组不回填；退组后不再发该组 | `multigroup_test.go:362-376` | 部分 |
| 14 | `item.groups` 不进任何 wire 字段 | 仅由消息结构与黄金向量隐式冻结 | 部分（无专项断言） |
| 15 | 共享组单组回归（含文件夹仅共享组） | `core/service` 全量单组测试绿；`folders.go:256-262` | 已覆盖 |
| +1 | 设备级会话多组夹带（L+S 同会话） | **无** | 未覆盖 |
| +2 | 桌面↔移动互操作回归 | 协议面靠共用 vectors + `relay_go_interop.test.ts`；行为端到端**无** | 部分 |
| 混沌 | 断网重连 / 时钟偏移 / 乱序注入 | 仅部分重连用例；时钟偏移与乱序注入**无** | 未覆盖 |
| 压力 | outbox 万行级重试性能 | 全仓无 `func Benchmark*` | 未覆盖 |

**名不副实的测试**（优先修，它们会掩盖回归）：`TestContentMismatchRejectedAndTombstoneNoResurrect` 从未构造不一致 content_id 副本（`multigroup_test.go:302-310` 为占位）；`runtime_local_group.test.ts:4` 把 P0-2 缺陷固化为断言；`runtime_local_outbox.test.ts` 的 "durable" 未测真实持久层重读。

## 4. CI 与发布纪律

- **桌面 Go 测试在 CI 实际全部跳过**：`apps/desktop` 40 个 .go 文件中 39 个带 `//go:build windows || darwin`，仅 `desktop_unsupported.go` 是 `!windows && !darwin` 的 stub；而 `.github/workflows/test.yml:18/28` 只在 `ubuntu-latest` 执行 `go test ./apps/desktop/...` → `no test files` 静默通过。计划 Q7 的"执行桌面测试"表述不成立。
- 其余 CI 门禁与 Q7 描述一致（core-ts typecheck+test、desktop frontend、admin、mobile typecheck+jest）；未门禁：`go build ./...`、`tests/e2e`（Playwright，无任何 workflow/脚本引用）、`-race`、Android gradle / iOS 构建、lint/vet。
- 版本硬切（A.10/5.4）不彻底：`core/version/version.go:6` = `0.1.0-dev.1`，desktop frontend / admin / core-ts / web-shared 同值；**移动端三处未 bump**（`apps/mobile/package.json:3` = `0.0.1`、`android/app/build.gradle:85-86` = `1.0`、iOS `MARKETING_VERSION=1.0`），`apps/mobile/package-lock.json:51` 仍锁 `0.1.0-dev`，`deploy/ugreen/compose.yaml:2-7` 仍指 `0.1.0-dev` 镜像。
- 无 CHANGELOG；`.github/RELEASE_NOTES.md` 为自动生成模板，不含 §5.4 要求必写的三条（旧版本无法同步 / 升级需重新配对 / 旧本地组两两重建）。注：计划"复核欠账"前言已把版本 bump 与发布说明列为"本期明确排除"，与 5.4 自相矛盾（见 §5.1）。
- 协议硬切本身到位：`Known()` 含 `0x0062` 且排除 `0x0060/0x0061`；`ClipPut` 字段 17 `origin_id` 必填、无 origin_id 的旧 copy 拒收；裸 Revoke 控制帧不删数据；退役消息 `settleUnusable`；`withProtocolUpgradeHint`（Go）与 core-ts 错误映射齐备；无 §7.2 被否的能力协商残留。

## 5. 文档三方矛盾

### 5.1 计划 vs 设计

1. **墓碑保留**：`multi-group-impl-plan.md:158` 写 `max(14d, 剪贴板保留期)+余量`，设计 §10/:311 与 A.13/:559-563 定稿**固定 30 天且与保留期解耦**。代码按 A.13（`core/service/itemstate.go:21-23`）。计划正文未回改。
2. **§13 文案自斥**：设计 :414 禁"共享组/本地组/组 id"，:415 的入口文案示例却写"加入服务器设备**组**"，计划 :253 也写成"加入服务器组"。实现统一改用"设备网络"——代码服从意图、偏离两文档字面，需回写定稿。
3. **计划 5.1 数据源**表述为"devices 表 + 各组 membership"，实际 `devices` 表**只写不读**（写：`core/localstore/peers.go:147`；读路径全部走 `group_members`）。语义等价，文档失实。
4. **5.4 vs 前言**：5.4 要求版本 bump + 发布说明三条，前言 :274 又列为本期排除项；现实是 Go/前端已 bump、移动未 bump、模板无三条——"发布完成"无定义。
5. **Q6 措辞**：把"已配对设备通过配对码加入另一个设备网络"记为已完成，与 §11.1「换组需先退出旧组」立场冲突（实现是静默顶替）。
6. **A.14 豁免边界**：`cmd/quicbridge/jni_android.c:25-275`、`apps/mobile/android/.../NectoModule.kt:284-287`、`QuicBridgeNative.kt:22` 的 `knotKey*` 属代码标识符，不在 A.14 三类豁免内 → Phase 1 验收第 4 条（grep 仅剩豁免项）按字面**不成立**。

### 5.2 两份文档均无记载的已知缺陷

§1–§3 的 P0-1（文件 per-peer origin_id）、P0-2（移动本地邀请误分类）、过期 copy 不清删/可复活，**均未出现在设计 §16 风险清单、计划风险登记册 R1–R6 或"复核欠账"Q1–Q7 中**。计划头部"Phase 1–5 代码实现已大部分落地"的总口径掩盖了 Phase 2 与 Phase 4 各一处 HIGH 正确性缺陷。

### 5.3 README vs 设计

| README | 现状表述 | 设计口径 |
|---|---|---|
| :17 / :60 / :135 | 单一"设备组"模型、"设备组共享一把密钥" | 0..1 共享 + 0..N 本地组并存，每组独立密钥，本地组 epoch 恒 1 |
| :51 | "来源设备 + 序号 + **内容哈希** + 已应用指纹防回环、去重" | §5.2 明令禁止内容哈希去重；不变量 4（同文本两次=两 item） |
| :53 | 置顶/删除"跨设备同步"（无 ItemState/origin_id/lamport） | §7.1/§9 ItemState(0x0062)、action_id、LWW |
| :60 | "管理台可按设备选择收件人" | §8/§13 无目标设备选择（fc96c04 已删该能力） |
| :62 / :22 | 离线只讲服务器队列存储转发 | §10 本地组持久 outbox + 退避 + TTL 过期即弃 |
| :96 | "这两台设备就是一个可直连的两设备小组" | 可多对本地组并存（§11.4） |
| :139 | "一次复制是带 origin 与 seq 的事件" | 跨设备身份是 `origin_id`；`(origin,seq)` 仅组内语义（A.4） |
| :278 | 文案规范要求使用「设备组」 | §13 界面不出现"组" |
| 全篇 | 未描述多组共存、per-group copy 幂等、解除流程、升级需重配对 | — |

## 6. 建议收口顺序

1. **P0-1 / P0-2 修复 + 定向回归**：文件发送收敛到 `fanOutItem` 语义（入口生成一次 origin_id、遍历 active 组）；Go 侧显式识别本地邀请（或让移动不发 hub 字段，或新增 URI 标记并同步 `pairing-uri-01.json` 向量）。同时改掉把缺陷固化的那条 mobile 测试。
2. **P1 批量收口**：过期副本独立枚举 + 清理 + 重试不复活；`RecordItemAction`/`PutItemState` 同事务；换组加显式确认；去掉无组维度的 `(origin,seq,content_id)` 持久去重或补 group 列；移动端 item_state 入 outbox（或按 A.11/§10 明确豁免并回写文档）。
3. **§13 文案清理**：移除 6 处可上屏"组"词汇，改 README:278 文案规范；补移动端"已配对后仍可新建本地组"的入口。
4. **补测与门禁**：§15-3/5/6/8/9/12/13/14 + 设备级会话多组夹带 + 时钟偏移；CI 增加 windows/macos runner（否则删掉 Q7 的桌面测试声明）或把桌面逻辑下沉到可跨平台构建的包。
5. **文档回写**：修计划 §2.5 墓碑公式、§13/5.1 文案与数据源表述、A.14 豁免清单补 Kotlin/JNI 或改名；把本文 §1–§2 追加为 Q8–Q10；README 全面改写为多组口径；发布前统一版本号（含移动端）并补三条发布说明。

## 7. 已确认达成（免复查）

1. **改名与 wire 不变**：`envelope.Header.GroupID` 仍占字段 2、`HelloAck` 字段 7 nullable，黄金向量字节级不变；`core/` 内 knot 仅剩 A.14 豁免（配对 URI、历史迁移注释）。
2. **存储层对齐 §12/A.5**：v0014/v0015/v0016/v0017 建齐 `groups`/`group_members`/`devices`/`item_groups`/`item_state(max_lamport)`/`tombstones`/`pending_item_states`/`item_state_actions`；deliveries PK `(msg_id,peer_id)`、seen PK `(group_id,msg_id)`、hub.binding meta 删除；纯破坏性、无回填（决策 #10）；v13 旧库升级未配对启动与 keystore 丢钥均有实测测试。
3. **keyring 全链路按组**：`GroupKey(groupID, epoch)` 无绕过路径；chunk 密钥天然组隔离，含跨组解密失败测试。
4. **GroupContext 注册表 + 设备级会话**：`handleEnvelope` 授权顺序与 A.1 一致（组存在→active→成员→epoch→收件人→才解密验签），未知/停用组统一 `settleUnusable`；直连握手不带组 id；mDNS 不含组信息。
5. **item 语义主链路（剪贴板）**：`(origin_device, origin_id)` 唯一；三分支幂等（新建/已存在/墓碑）先于策略与 backlog 检查，并由 `clipIngestMu` 串行化；`seq` 每组独立（meta `seq.group.<hex>`）；loop guard 与 seen 两层互不代替。
6. **ItemState 八条合并规则齐备且 Go↔TS 对称**：LWW 三元组全序、action_id 一次性、pending 不扩组（不变量 5 全仓 grep 证明）、delete 压后、max_lamport 单调、零转发（不变量 6）、actor 可≠sender、新组补发复用原 action_id/lamport。
7. **A.11 解除线格式双端逐字段对齐**（body_type 0x0052、epoch 1、TTL 5min、body 字段 1/2、不入 outbox）；裸控制帧 Revoke 两端显式 no-op。
8. **本地组数据面与服务器物理隔离**：入站拒 hub/relay 带来的 local 信封；出站冲刷/重试/中继三处按 kind 过滤；MemberAdmit/KeyGrant/Rotate 仅共享组分支。
9. **§11.4 零共享组可用**（桌面与移动启动、收发、本地文件全直连）。
10. **A.3 设备级投递聚合双端成立**（含 `partial_expired`）；手动重试保留 acked/stored/skipped/rejected 有 Go 测试。

## 8. 未能确认

- 真机/跨进程验收（设计 §15"十五条全跑"、计划 5.3 手工清单）无任何仓库内工件；GitHub Actions 历史状态无法离线判定。
- 桌面「移除服务器访问 / 解除局域网直连」拆分行为无测试（仅移动有）。
- 移动端 jest 全量与 desktop frontend 全量未跑；Go 全量 `core/service` 全包在 Windows 上存在 TempDir 清理竞态导致的 flaky（单跑通过）。
- `directClientsForLAN` 之外 A.11"已连接的直连会话"的边界语义（文档措辞两可）。
- 接收端跨组 item 已存在时第二条文件 copy 的 chunk 复用是否严格同组（§6.1）未逐行验证。
