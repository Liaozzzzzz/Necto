# 测试与验证

> 适用版本：`0.1.0-dev.1`。本文说明当前自动化测试层级、共享向量、CI 实际执行的命令，以及仍需要真机/人工验证的边界。测试不是设计目标的替代品；新增行为应优先用测试固定实际语义。

## 1. 测试分层

| 层              | 位置                                      | 说明                                                                      |
| --------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| Go 核心/单元    | `core/*/*_test.go`                        | CBOR、ID、密码学、帧、握手、配对、存储、服务、传输、文件夹同步等          |
| Go 桌面         | `apps/desktop/*_test.go`                  | Wails 绑定、clipboard watcher、敏感、文件历史、LAN、密钥轮换等            |
| 共享字节向量    | `tests/vectors/`                          | Go 与 `core-ts` 共同读取的 golden vectors；另有 Go 向量测试与 TS 对应回放 |
| Go 浏览器 E2E   | `tests/e2e/admin_web_test.go`             | Playwright Chromium；真实构建/启动 `nectod`、`necto`；默认跳过            |
| TypeScript 核心 | `packages/core-ts/test/`                  | 协议/加密/配对/DeviceSession 等，含向量回放与 WebSocket 测试              |
| 桌面前端        | `apps/desktop/frontend/src/**/*.test.tsx` | React/Vitest；页面、组件、桥接模型、i18n 等                               |
| 管理台前端      | `apps/admin/src/**/*.test.tsx`            | React/Vitest；登录、发送解锁、队列/设置等                                 |
| Android         | `apps/mobile/__tests__/`                  | React Native Jest；协议 runtime、页面、平台桥接的 mock 测试               |
| 互操作辅助      | `tests/interop/relaybridge/`              | Go relay/bridge 的辅助程序，不是独立验收套件                              |

`tests/tmp/` 为临时目录，不属于测试源。

## 2. 本地命令

在仓库根目录：

```sh
go build ./...
go test ./... -count=1

pnpm install
pnpm test:core-ts
pnpm test:desktop
pnpm test:admin
pnpm typecheck:core-ts

(cd apps/mobile && npm ci && npm test -- --runInBand && npm run typecheck)
```

也可以运行 `pnpm test:mobile`（它会调用 `apps/mobile` 的 Jest），但移动端依赖以 `apps/mobile/package-lock.json` 为准；首次安装建议使用 `npm ci`。`apps/mobile` 通过 npm 的 `file:` 链接引用 `@necto/core-ts`，npm 不会自动安装该本地包的依赖，因此运行移动端 typecheck/test 前需要先在根目录完成 `pnpm install`。Go 桌面平台标签测试在 macOS 上才完整覆盖，Linux CI 只跑通用部分。

首次安装/依赖变化后，运行桌面/管理台前需要：

```sh
pnpm build:admin
pnpm build:desktop   # 非发布验证时可按当前宿主使用
```

`go test ./...` 会覆盖 `cmd/necto`、`cmd/quicbridge`、`cmd/necto-health` 等包的测试；CI 的 Go job 只显式跑 `./core/... ./apps/desktop/... ./tests/vectors/...`，所以“CI 绿”不等同于所有 Go 包都被执行。`cmd` 测试必须在本地 `go test ./...` 或单独包命令中运行。

## 3. Go / TypeScript 共享 golden vectors

`tests/vectors/` 是 Go 与 `core-ts` 的字节级契约，当前包含：

- 规范 CBOR、SAS、ContentID；
- 帧/SEALED、握手（含首次接入）、信封；
- ClipPut/HTML/PNG/RTF/ClipAck、敏感规则；
- ItemState、FileOffer；
- KeyGrant、PairWrap、配对消息/URI、Rotation、Relay Open/Opened、通知等。

约束：

- 任何协议字段、KDF/签名输入、编码顺序变动，必须同时更新 Go 实现、TS 实现与向量，并跑两端回放。
- 向量不是只验证“能解码”：通常要求解码后逐字节重编码一致；修改时应保持“字节级契约”而不是只测语义。
- Go 侧入口：`tests/vectors/vectors_test.go`、`notify_vector_test.go`；TS 侧在 `packages/core-ts/test/` 直接读取同一批 JSON/hex/bin。
- `tests/vectors` 不能替代存储/丢弃/重试等行为测试；它们只保证跨实现的协议互操作。

## 4. 重点行为测试

- **协议/安全**：非规范 CBOR 拒绝、握手绑定/签名、信封 AAD/签名输入、配对 token 一次性、KeyGrant/KeyAck、帧长度/方向绑定、敏感规则向量。
- **本地存储**：版本化 schema 迁移（空库初始化与待执行版本应用）、高版本拒绝、item 幂等、组作用域、outbox/deliveries 终态/清理、CAS mtime Sweep、FTS。
- **服务与多组**：多组 fan-out、仅补组不重复应用、ItemState 同步与墓碑、服务器队列幂等、KeyGrant 回执、轮换/离开、文件分块/续传/取消。
- **敏感**：Go/TS 规则一致；桌面/移动默认仅本机，确认发送路径；接收端 stored/skipped。
- **桌面 UI**：内容列表/详情/任务、设置、设备配对、敏感状态、主题/i18n。
- **管理台**：管理员登录/权限边界、发送解锁、文件发送、队列设置。
- **Android**：runtime 多组/离线/直连、剪贴板确认、敏感、任务状态、页面渲染、通知/分享桥接 mock。

## 5. 浏览器 E2E

唯一真实浏览器 E2E 位于 `tests/e2e/admin_web_test.go`，构建真实二进制并启动隔离的 `nectod`，用 Playwright Chromium 验证：

- 管理员登录；
- 仅管理员登录时发送输入区保持锁定；
- 空 hub bootstrap + SAS 解锁成为浏览器成员；
- 浏览器发送文本/文件；
- 浏览器成员撤销后的重连拒绝。

它默认跳过。运行前必须：

1. 构建管理台：`pnpm build:admin`；
2. 安装 playwright-go 所需 Chromium（按 playwright-go 版本安装）；
3. 设置 `NECTO_E2E=1` 后运行，例如：

```sh
NECTO_E2E=1 go test ./tests/e2e -run TestAdminWebSasUnlockAndSend -v
```

E2E 需要真实的 `apps/admin/dist/index.html`、Go 工具链、可用端口与 Chromium；它不会把管理台产物自动补进仓库。CI 当前不运行该 E2E；发版前应单独运行或在发布环境补齐。

## 6. CI 实际执行

`.github/workflows/test.yml` 当前包含：

- Ubuntu Go：`go build ./...`、`go test ./core/... ./apps/desktop/... ./tests/vectors/... -count=1`；
- macOS Go：`go test ./apps/desktop/... -count=1`，覆盖平台标签；
- Web：`pnpm typecheck:core-ts`、`pnpm test:core-ts`、`pnpm test:desktop`、`pnpm test:admin`、`pnpm build:desktop`、`pnpm build:admin`；
- Android JS：先 `pnpm --dir ../.. install --frozen-lockfile --filter @necto/core-ts` 安装本地 core-ts 的依赖，再 `npm ci`、typecheck、`npm test -- --runInBand`。

CI 不运行：浏览器 E2E、`cmd/*` 包的独立测试（除非 `go test ./...` 本地执行）、Android 原生构建产物/真机互操作、四 ABI 原生库设备测试、Windows/macOS 真机双端验收。不要把 CI 通过当作这些验证已经完成。

## 7. 必须人工/真机验证的部分

- 两台真实设备（Windows ↔ macOS、桌面 ↔ Android）通过局域网 mDNS/QUIC 配对、文本/富内容同步、文件断点续传与取消。
- 服务器在线/离线/恢复时的共享组队列、KeyGrant 轮换/撤销、浏览器成员撤回。
- Android 系统剪贴板（手动触发/回前台弹窗）、分享菜单、快捷磁贴、通知监听与 RemoteInput 回复、开机/Headless/前台服务生命周期。
- macOS 文件列表惰性粘贴（Windows 无等价实现；Android 不支持文件列表）。
- 文件夹同步的双向冲突、删除/版本/回收站、Windows/macOS 文件系统差异；`necto folder` 无头接收。
- 真实网络下的 QUIC/UDP 被阻断时回退 WSS、NAT/中继、服务器恢复补发。
- 系统敏感标记、被屏蔽应用、移动确认发送与桌面确认发送的规则差异。

这些项目当前依赖手工验收/设备测试，不应在文档或 README 中写成“自动化已覆盖”。

## 8. 新增测试的建议

- 协议/密钥改动：先补向量，再补 Go/TS 回放与失败路径测试。
- schema 迁移：测试空库初始化、从上一版本应用新迁移、重复打开幂等、高版本数据库被拒绝；当前三库均从 `v1` 开始。
- 多组/状态：至少覆盖“第二组只合并来源”“删除压过迟到置顶”“未知 item 状态挂起/补齐”三条不变量。
- 敏感/权限：同时断言发送端不自动发布、接收端不自动应用，以及协议不泄露规则名/策略细节。
- 文件/文件夹：把普通文件不做跨文件去重、文件夹内容寻址去重、重名不覆盖、缺块不 finalize 写成回归测试。
- UI：页面在两种语言/主题下都渲染，`PageKey`/tab/内容类别/任务桶变动时同步更新测试与规范。

## 9. 实现索引

- Go 测试：`core/*/*_test.go`、`apps/desktop/*_test.go`、`cmd/*/*_test.go`
- 向量：`tests/vectors/`
- E2E：`tests/e2e/`
- TS 测试：`packages/core-ts/test/`、`apps/desktop/frontend/src/**/*.test.*`、`apps/admin/src/**/*.test.*`
- Android 测试：`apps/mobile/__tests__/`
- CI：`.github/workflows/test.yml`
