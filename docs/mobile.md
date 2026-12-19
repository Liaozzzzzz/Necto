# 移动端（Android）· 当前实现

> 状态：2026-12-19，设计 §12 的 P1 功能范围已实现：Android 已有可构建的 React Native 0.77
> 应用与原生集成（分享/磁贴/通知镜像/文件收发/Headless JS）。2026-12-19 在 vivo V2509A
>（Android 16）上以 release APK 跑通安装、Wails 二维码配对（SAS 一致）、QUIC 在线、收到文本和强停后重开；
> 分享/磁贴/通知镜像/文件/断网补收/息屏 30 分钟的真机验收尚未记录；其余见 §3。iOS 只有可编译空壳，没有业务。

## 1. 已实现

- **React Native 0.77 工程（Old Architecture）**：`apps/mobile`，Android + iOS 空壳；
  Android Kotlin 代码在 `android/app/src/main/java/com/necto/mobile/`。
  依赖用 `apps/mobile/package-lock.json`（npm）固定；根工作区不包含移动端。
- **身份与持久化**：`NectoModule.sealSecret/unsealSecret` 使用 AndroidKeyStore 的
  AES-256-GCM 密钥密封身份 JSON；AsyncStorage 保存身份密文、Hub binding、
  `DeviceSessionState`（nextSeq / epoch keys / seen ids / peers）和本机历史。
- **配对**：扫描桌面端二维码（`NectoModule.scanQrCode` → `zxing-android-embedded` 的
  `CaptureActivity`），或粘贴/从剪贴板读入 `necto://pair?...` 文本 → `joinPairingViaWss` →
  弹出 6 位 SAS，用户确认后才发送 `confirm_C`。`q=` QUIC 端口会被解析并保存为 `quicUrl`。
- **同步**：`core-ts` 的 `DeviceSession` 负责接收泵、ClipPut 验签/去重/
  DeliveredAck、DevList 成员表、KeyGrant 安装与 `sendText`/`sendFile`。
  `MobileRuntime` 优先 QUIC（3.5 s 超时），失败回退 WSS；断线后 2 s 起退避重连到 30 s；
  应用回到前台立即刷新电池设置、补发待分享内容并尝试重连。
- **Android 集成**：
  - `ShareActivity`：`ACTION_SEND` / `ACTION_SEND_MULTIPLE` 的文本、图片、任意文件入口；
    文件复制到应用私有目录，交给 JS 走加密文件投递。
  - `ClipTileService` → 透明 `ClipActivity`：在 Activity 前台读剪贴板（遵守 Android 10+
    后台读剪贴板限制），跳过 `IS_SENSITIVE`；成功后启动主界面。
  - `NectoService`：`dataSync` 前台服务（常驻通知），`BootReceiver` 在开机时尝试启动；
    `NectoStatus` 把已连接 / 离线 / 暂停同步到常驻通知和磁贴状态。
  - `NectoModule` 还用 `NectoStatus.update` / `TileService.requestListeningState` 刷新磁贴。
- **界面**：未配对时保留原来的单屏配对页（二维码/粘贴配对码、SAS 确认）。配对后把 Wails
  侧栏的五个区域适配成底部标签：**总览**（连接状态、统计、发送文字/读剪贴板、最近往来）、
  **历史**（搜索、复制回剪贴板、删除、清空文字记录）、**文件**（收发筛选、文件保存路径）、
  **设备**（本机身份、已配对设备在线状态、立即重连）和 **设置**（同步暂停/恢复、通知镜像、
  电池优化、关于）。配对卡本身不出现标签栏；`MobileRuntime.copyToClipboard` /
  `removeHistoryEntry` / `clearTextHistory` 为标签页的历史操作提供本地能力。收到文本仍会
  写入系统剪贴板并记入历史。
- **通知镜像（P1 端到端）**：`NectoNotificationListener` 过滤自身/常驻/group summary 通知，
  以 `sbn.key` 的 SHA-256 前 16 字节作为通知 ID；`NotificationInbox` 排队交给 JS。
  `DeviceSession.sendNotification` 发送 `NotifyPut`，`DeviceSession.sendNotificationReply` 只向来源设备发 `NotifyReply`。
  桌面 Go `service` 的 `OnNotification` / `SendNotificationReply` 经 Wails 应用内卡片展示并回复；
  手机收到回复后 `NectoNotificationListener.reply` 通过 `RemoteInput.addResultsToIntent` 注入原通知 action。
  通知正文不写 NAS 日志；桌面只在内存中暂存。桌面同时用 `beeep` 发 OS 通知中心通知（best-effort），
  应用内卡片负责展示详情与回复。
- **mDNS 地址发现**：`NectoModule.discoverHubQuic` 通过 Android `NsdManager` 浏览
  `_necto._udp`，用 TXT `id` 匹配已绑定的 NAS device_id 并解析 host:port（MulticastLock 仅在
  发现期间持有，2 秒超时）。`MobileRuntime` 在已存 `quicUrl` 缺失或连接失败时用发现结果重试
  QUIC；成功握手（仍 pin 期望的 server device_id）后保存地址，失败再回退 WSS。
- **手机接收文件**：`DeviceSession` 接受 `FileOffer`（缺清单时回 `FileAccept.needManifest`），按清单
  用 `ChunkFetch` 拉 `BLOB_CHUNK`，逐块校验 `ChunkID`/`cid`/AEAD，完成后再校验总大小与 `blob_id`，
  回 `FileDone`；`onFileReceived` 交给 `MobileRuntime`，由 `NectoModule.saveReceivedFile` 写入
  系统 `Downloads/Necto`（Android 10+ MediaStore）或应用下载目录，并记入本机文件历史。
  上限默认 128 MiB，超过则拒绝；接收状态在内存中，进程重启后需要发送方重新 offer。
- **QUIC 桥**：见 `cmd/quicbridge/README.md`。Android `QuicBridgeModule` 把
  `read/write/exportKeyingMaterial` 以 base64 跨 RN bridge；`scripts/build-quicbridge.sh`
  构建四个 ABI 的 `.so`（16 KB 页对齐）；`QuicClient` 用 0x01 绑定四消息握手。

## 2. 验证

```sh
cd apps/mobile
npm install
sh scripts/build-quicbridge.sh          # 需要 Android NDK；.so 不入库
npx tsc --noEmit
npm test -- --runInBand
cd android && ./gradlew assembleDebug
# 已验证 release 打包（Hermes bundle + 四 ABI .so）：
./gradlew assembleRelease
```

本次已执行：`go test ./...`、`pnpm test:core-ts`（65 个测试）、`pnpm test:desktop`（28 个测试）、
移动端 `tsc`、Jest（7 个测试，含未配对不显示标签栏和配对后五标签切换）、
Metro 生产 bundle、`assembleDebug` 与 `assembleRelease`
（release APK 含 Hermes bundle 和四个 ABI 的 `libquicbridge.so`）。
通知镜像新增了 Go `core/notify` codec + `notify-01.json` golden vector、
`core/service` 真实 hub 往返测试与桌面 App 通知卡片测试。

2026-12-19 真机（vivo V2509A / Android 16，release APK）：经临时 `nectod` 用 `necto://pair`
文本 + SAS 一致完成首次配对，界面显示“在线 · WSS”；强停后重新打开仍在线，`NectoService`
与 `NectoHeadlessTaskService` 均存活。随后用 Wails 客户端生成的真实二维码完成扫码回填 → SAS
一致 → 配对，界面显示“在线 · QUIC”，并收到来自 MacBookPro 的文本。扫码成功回填、入站文本
已跑通；文件、分享、磁贴、通知镜像、断网补收与息屏保活仍未做真机验收。
真机也验证了 `WAKE_LOCK` 权限、release 的 LAN `ws://` 明文策略以及 Hermes 所需的
`getRandomValues`、`TextDecoder`（含 fatal 模式）补全。仪器化测试尚未执行。

2026-12-19 覆盖安装含底部标签栏的 release APK（保留已配对数据）：强停重开后仍连接真实
Wails hub，显示“在线 · QUIC”；总览 / 历史 / 文件 / 设备 / 设置五个标签逐一切换正常，
原有收到文本和 MacBookPro / DESKTOP-77955RB 设备列表仍在。未清空数据复测首次配对；
未配对时只显示配对卡、不出现标签栏由 Jest 的 `App.test.tsx` 覆盖。

## 3. 未完成 / 未验证的缺口

> 2026-12-19 M5：手机 QUIC server、LAN 直连、NAS relay 路由（`RELAY_OPEN/OPENED/DATA` + 端到端 X25519 内层握手）、双向 listener、直连文件 `FileAccept.have` 续传/取消、三态寻址 helper 与 `NectoService` 生命周期事件均已接入。尚未执行的是真机/模拟器验收。

- **手机作 QUIC server、桌面 LAN 直连与 relay 路由**已接入（2026-12-19）：`core-ts` 已新增 `HandshakeServer` / `QuicServer`（基于原生 bridge 的 listen/accept/acceptStream 和 TLS exporter，已完成双向握手与 Ping/Pong 测试），`DeviceSession` 的 `directPeer` 模式也已支持直接文本/文件收发并回 `EnvelopeAck`（直连文件为 offer→accept 后再流块；已支持 FileAccept.have 续传、FileResumeStore 跨连接恢复与 abort/FileCancel）。Android `MobileRuntime` 已在配对后启动 `QuicServer` 监听（`0.0.0.0:0`），用 `NsdLanAdvertiser` 通过 `NsdManager.registerService` 广播 `_necto._udp` 的 `id/v/fp` TXT；accept 的桌面连接会建立 `DeviceSession directPeer` 会话（直接文本/文件；直连文件支持续传与取消），暂停/重新配对时注销并关闭。桌面端已能 mDNS 浏览、在设备行显示手机 LAN 候选（`lan_address`）并点击做固定手机身份公钥的 QUIC 握手 + Ping/Pong 探测（`ProbeLanPeer`）；hub 离线时新捕获的剪贴板文本/富内容会经同一封 outbox 信封一次性 LAN 直投手机。`DeviceSession.mergeSeenIds` 把其它会话的 Seen 集合并入 hub 会话，runtime 广播给全部 LAN 会话，避免 hub 恢复后重复应用。桌面 hub 离线时拖放/选择文件可经 `service.SendFileToLAN` 对 mDNS 候选直连推 FileOffer→FileAccept→chunk→FileDone，写入桌面 `transfers` 历史并更新进度。已补双向/常驻 direct 路由：`MobileRuntime` 同时常驻 LAN listener 与 NAS relay listener，`sendTextToPeer` 按 `lan→direct→relay`（2 s/候选、上次成功 origin 优先）并最终回退 hub。以下仅为真机验收。NsdManager 已能发现 NAS 的
  `_necto._udp` 地址并用它重试 QUIC。
- **富格式剪贴板**：`DeviceSession` 新增 `acceptedClipKinds`（默认仅文本）；`MobileRuntime` 声明 Text+HTML+RTF+PNG。收到内联 HTML 时通过 `writeClipboardRich('html', ...)` 用 `ClipData.newHtmlText` 写入；收到内联 PNG 时写缓存 `necto-clipboard/*.png` 并经 `FileProvider` content URI 用 `ClipData.newUri` 写入系统剪贴板（新增 manifest provider 与 `necto_clip_paths.xml`）；收到 RTF 时用 `ClipDescription("text/rtf")` + `ClipData` 写入。总览的“发送剪贴板原文”调用 `MobileRuntime.sendClipboardRich`：从 `ClipboardRead.html` / `rtf` / `pngBase64`（PNG content URI 读 PNG 签名，均限 256 KiB）按 HTML→RTF→PNG→text 用 `chooseClipboardContent` 选择并通过 `DeviceSession.sendClip` 发送，超限/无效逐级回退；敏感标记仍优先跳过。新增 Jest 覆盖选择/回退逻辑。
- **后台 JS 生命周期**：`NectoService` 在 `onCreate`/`onDestroy` 发 `NectoServiceState`，`MobileRuntime` 据此启动/停止 QUIC listener、mDNS 广播与 relay listener；`NectoService` 前台服务启动 `NectoHeadlessTaskService`（React Native
  `HeadlessJsTaskService`，task `NectoHeadless`，timeout=0、allowedInForeground=true）；
  `index.js` 注册该 task，headless 与 UI 共用 `src/appRuntime.ts` 的同一个 `MobileRuntime`，
  每 2 秒 drain 分享/通知队列并保持同步连接。`BootReceiver` → `NectoService` → headless JS。
  真机“息屏 30 分钟 / 断网 1 小时后上线补收 / 系统杀进程后恢复”仍需实测。
- **分享大文件**：`readSharedFile` 以 base64 整块跨 bridge 读入 JS 内存；未做边读边分块。
- **通知镜像真机验证与增强**：OS 通知已接入（best-effort）；通知撤回、点击跳转、
  多个 action 的选择与通知权限引导仍可补强。
- **后台与加密的边界**：Headless JS 仅在进程尚未被厂商 ROM 完全杀死时有效；前台服务通知、
  电池优化白名单与厂商自启动设置仍需真机验证。
- **Android Keystore 解锁策略、二维码过期/本地存储清理、测试仪器化**仍是后续项。
