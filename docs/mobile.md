# 移动端（Android）· 当前实现

> 状态：2026-12-19，P1 进行中。Android 已有可构建的 React Native 0.77 应用与原生集成；
> 真机手工验收（分享/磁贴/断网补收/息屏 30 分钟）尚未记录。iOS 只有可编译空壳，没有业务。

## 1. 已实现

- **React Native 0.77 工程（Old Architecture）**：`apps/mobile`，Android + iOS 空壳；
  Android Kotlin 代码在 `android/app/src/main/java/com/necto/mobile/`。
  依赖用 `apps/mobile/package-lock.json`（npm）固定；根工作区不包含移动端。
- **身份与持久化**：`NectoModule.sealSecret/unsealSecret` 使用 AndroidKeyStore 的
  AES-256-GCM 密钥密封身份 JSON；AsyncStorage 保存身份密文、Hub binding、
  `DeviceSessionState`（nextSeq / epoch keys / seen ids / peers）和本机历史。
- **配对**：粘贴桌面端 QR 里的 `necto://pair?...` 文本（或从剪贴板读入）→
  `joinPairingViaWss` → 弹出 6 位 SAS，用户确认后才发送 `confirm_C`。
  `q=` QUIC 端口会被解析并保存为 `quicUrl`。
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
- **界面**：状态/传输、配对（含 SAS 确认）、设备列表、发送文字、本机收发历史、
  暂停/恢复、立即重连、电池优化设置入口。收到文本会写入系统剪贴板并记入历史。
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

本次已执行：`go test ./...`、`pnpm test:core-ts`（53 个测试）、移动端 `tsc`、Jest（5 个测试）、
Metro 生产 bundle、`assembleDebug` 与 `assembleRelease`（release APK 含 Hermes bundle 和
四个 ABI 的 `libquicbridge.so`）。真机/模拟器运行与仪器测试尚未执行。

## 3. 仍缺的 P1 项

- **通知镜像**：Android `NotificationListenerService` 尚未实现，协议里也只有 `NOTIFY`
  能力位；还需要通知消息类型、桌面 toast 与回复链路。
- **相机扫码**：当前靠粘贴 `necto://pair` 文本；未接相机扫码库（二维码内容仍是同一 URI）。
- **mDNS / NsdManager / 手机作 QUIC server 的 LAN 直连 / relay 路由**尚未接入；
  目前只做“手机作为 QUIC 客户端直连 NAS 的 `quicUrl`，失败回退 WSS”。
- **后台 JS 生命周期**：`NectoService` 保前台进程，但没有 Headless JS task；进程被系统
  杀掉后，`BootReceiver` 只启动原生 Service，不会拉起 RN JS 运行时。真机“息屏 30 分钟”
  与“断网 1 小时后上线补收”还需要验证并补 Headless/重连策略。
- **手机接收文件**：`DeviceSession` 目前只把 ClipPut 文本写入剪贴板并 ack；收到
  FileOffer 没有接受/保存/ChunkFetch 流程（P1 验收只要求手机→PC 文件，PC→手机文件仍缺）。
- **分享大文件**：`readSharedFile` 以 base64 整块跨 bridge 读入 JS 内存；未做边读边分块。
- **Android Keystore 解锁策略、二维码过期/本地存储清理、测试仪器化**仍是后续项。
