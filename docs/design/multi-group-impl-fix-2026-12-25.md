# Necto 多组方案：审查报告问题修复记录

> 日期：2026-12-25
> 对应审查：[multi-group-impl-review-2026-12-25.md](./multi-group-impl-review-2026-12-25.md)
> 代码基线：`d1af2a0`

本记录对应审查报告的 P0/P1 与 CI 条目。P0 全部修复；P1 中可明确落地的 12 项修复、1 项部分修复，其余 4 项依赖产品/设计决策，列在文末。

## P0

| # | 修复 |
|---|---|
| P0-1 桌面文件绕过按组 fan-out | `DesktopApp.SendFiles` 不再按 peer 调 `SendFileToLAN`/`SendFileToRelay`：入口统一调用 `SendFileTo`，由服务按 active 组生成共享 `origin_id` 的 copy 并写 outbox；LAN worker 仍会在可用时经直连投递。旧的 `sendFilesLANFirst`/`sendFilesViaLAN` 删除。 |
| P0-2 手机本地邀请被桌面登记为共享组 | 手机本地邀请不再携带哨兵 hub 字段（`hub/hd/hp`），Go 判定“无 hub 身份 = 本地邀请”直接生效；Go 同时保留对旧二维码哨兵 `ws://local-group.invalid:9/ws/v1` 的识别（`pairing.URI.IsLocalGroupInvite`）。移动端测试改为断言无 hub 字段。 |
| P0-3 用户可见“组”文案 | 移除移动端 onboarding/历史/文件发送提示与桌面 `unpaired_pair.go`/`server_bind.go` 的违规文案；README 文案规范改为「设备网络」。 |

## P1

| # | 状态 | 修复 |
|---|---|---|
| 1 过期 outbox 密文驻留 | 已修 | `PruneSettledLedgers` 删除 `outbox.state=4` 的旧行；加回归测试。 |
| 2 手动重试复活过期副本 | 已修 | 新增 `DeliveryExpired=7` 独立状态；`ExpireDeliveries` 写 7，`RetryRetryableDelivery` 排除 7，桌面聚合按新状态显示 expired；加回归测试。 |
| 3 action 与 state 非原子 | 已修 | 新增 localstore `ApplyItemStateAction`：`item_state_actions` 插入与合并后的 `item_state` 写入同一事务；服务 `applyItemState` 改用它；加幂等测试。 |
| 4 ItemState 逐设备权限 | 已决策：不约束 | 2026-12-25 确认：内容权限只控制内容同步（内容 copy），不约束 ItemState 控制元数据；实现保持原状，`sendItemStateToGroup` 注释已写明该边界。 |
| 5 不带组维度的持久去重 | 已修 | 去掉 `clip_events` 的 `(origin, seq, content_id)` 全局 `OR` 去重，只保留 event_id；组内 `(origin,seq)` 窗由 durable guard 负责；加跨组同 seq/content 不同 item 的接收测试。 |
| 6 移动端 item_state outbox | 已修 | 移动端按设计补上 per-copy ItemState outbox（持久化在 `itemStates[*].outbox`）：每组一份待发 copy，7 天 TTL、重连/失败后重试、ack 后移除、过期不发送；旧的“每次重连全量重放当前获胜状态”改为只发送 outbox 中未结算的 copy；新组状态补发也入同一个 outbox。 |
| 7 解除通知走 relay 会话 | 已修 | 移动端 `unpairLocalDevice` 过滤 `directSessionOrigins === 'relay'` 的会话；加测试。 |
| 8 本地组重复检查留下空组 | 已修（方案 A） | 本地组创建改为 pending 两阶段：`CreateLocalGroup` 写入 `GroupPending` 并带 `pending_expires_at_ms`（v0019），不进入 active GroupContext/不参与 fan-out；`persistLocalPairPeer` 成功加入第二台设备时才转 active；`CreateLocalInvitation` 把期限延长到邀请 TTL+1min；`refreshGroups` 清理过期 pending 组及密钥。本地组邀请只能由局域网扫描配对流程内部创建；桌面/移动的 `CreatePairingInvitation` 只生成共享组配对码。移动端 pending 组不落盘、取消邀请或过期时删除、`handleLanPaired` 成功后才持久化。 后续补充：pending 本地组不再让设备显示为已配对（桌面 `Paired`/剩余同步状态、移动端 `snapshot.paired` 都只认生效组），桌面在转 active 前不启动剪贴板监听/同步/文件兜底，移动端发送、设备列表、组密钥分发与广播只使用生效组；`PairConfirm` 将组转 active 后才进入首页并恢复这些流程。 |
| 9 换共享组无退出确认 | 已修 | 已加入共享组时不再允许换组：桌面 `JoinHub` 与移动 `pair()` 对新的服务器组邀请都直接拒绝，移动端原来的静默替换已移除。两端增加「退出服务器设备网络」操作（带确认）：`Service.LeaveSharedGroup` 以自己为 Revoke 目标轮换密钥并退出，随后删除本机 shared 组、密钥、outbox 和 item_groups 引用；本地组不受影响。`DeviceSession.leaveSharedGroup` 实现同一协议（Hub 会在 Revoke 后断开连接，因此不再等待 post-revoke DevList）。退出完成后才可以重新用配对码加入另一个服务器设备网络。 |
| 10 ClipFetch 无调用方 / chunk relay 过滤 | 部分 | `serveDirectChunkFetch` 对 local_pair 的 relay/hub 会话拒绝供块；`MsgClipFetch/Result` 仍只有编解码无调用方（遗留协议面）。 |
| 11 服务器遗留“导入本地组”面 | 已修 | 删除 `hub.AdoptLocalGroup`/`LocalGroupMember`、httpapi `/api/group/bind` 与 bind-token、store token API、`necto pair bind-token` CLI 与相关测试。 |
| 12 移动端 kind 由哨兵 URL 推导 | 已修 | `parseStoredGroups` 以持久化 `record.kind` 为准，缺省才回退 URL；runtime 更新已有组时不再按 URL 重算 kind；加测试。 |
| 13 零组被当作 shared | 已修 | `isSharedGroupID` 只认注册表中真实 shared 组；新增 v0018 去掉 outbox/deliveries/seen_messages 三表 `group_id` 的全零 DEFAULT；补 schema 测试；沿途修了文件夹同步 transfer 记录缺 GroupID 的依赖。 |
| 14 绑定兼容壳 | 已修 | 删除 `SaveHubBinding/GetHubBinding/DeleteHubBinding`；改用 `SaveSharedGroup`/`SharedGroup`/`DeleteSharedGroups`，调用方与测试迁移。 |
| 15 无 sealForGroup 工厂 | 已修 | 新增 `core/service/seal.go` 的 `Service.sealForGroup`，替换全部 9 处 `envelope.Header{}` 构造。 |
| 16 时钟偏移 | 已修 | 接收过期余量改为 10 分钟并抽出 `envelopeExpired`，加边界测试（plan 5.3 的 ±10min）。 |

## CI / 文档

- `.github/workflows/test.yml` 增加 `go build ./...` 与 macOS runner 的 `go test ./apps/desktop/...`，消除 Linux 上 desktop 包 `no test files` 的空转；Linux Go job 仍跑 core/vector。
- README 的“设备组 / 内容哈希去重 / 共享一把组密钥 / 管理台选收件人”等旧单组描述按多组语义更新；设计 §13 的示例文案、计划 2.5 墓碑公式、5.1 数据源、5.4 与前言矛盾、Q3/Q5/Q6/Q7 状态回写。
- 将 JNI/Kotlin 桥接的参数名 `knotKey*` 改为 `groupKey*`，清理 A.14 无法覆盖的代码标识符残留。
- 修正审查报告本身的 6 处表述（见该文件的“复核修订”行）。

## 验证

- `go test ./core/... -count=1` 通过。
- `go test ./apps/desktop/... -count=1` 通过（原基线 test fixture 未带 group_id 导致的失败一并修好）。
- `apps/mobile` 全量 Jest（41 suites / 158 tests）与 `tsc --noEmit` 通过；其中新增 `runtime_itemstate_outbox.test.ts` 覆盖持久 outbox、TTL 过期丢弃与 ack 后清空，`runtime_local_pending.test.ts` 覆盖 pending local 组不落盘、取消即删与配对成功后才持久化，`runtime_leave_shared.test.ts` 覆盖退出共享组保留本地组与已加入时拒绝换组。
- 新增/强化测试：`TestApplyItemStateActionCommitsActionAndStateTogether`、`TestRetryRetryableDeliveryDoesNotReviveAnExpiredCopy`、`TestPruneSettledLedgersDropsExpiredOutboxPayloads`、`TestInsertRemoteTextAllowsSameSeqContentForAnotherItem`、`TestLocalGroupInviteClassification`、`TestIsSharedGroupIDRequiresARegisteredSharedGroup`、`TestEnvelopeExpiryHonoursTenMinuteClockSkew`、`TestGroupScopedLedgersRequireAnExplicitGroupID`、`TestContentMismatchRejectedAndTombstoneNoResurrect`（改成真正构造不一致 content_id）、移动端 relay 解除通知测试、`TestPendingLocalGroupIsInactiveUntilPairingAndExpires`（pending 不进入 active、配对后转 active、到期删除组与密钥）、`TestLeaveSharedGroupRevokesSelfAndClearsSharedState`（自己为 Revoke 目标、退出共享组后状态清空）、`TestLeaveSharedGroupReturnsDesktopToUnpaired`（桌面退出后回到未配对）等。桌面前端 `tsc --noEmit` 与 vitest（16 files / 84 tests）通过，core-ts `tsc --noEmit` 与 vitest（36 files / 146 tests）通过。
