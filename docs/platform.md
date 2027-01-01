# 客户端与平台集成

> 适用版本：`0.1.0-dev.1`。本文说明桌面端、Android、管理台的代码边界、生命周期、平台能力和界面结构。界面细节规范见 [信息架构](./design/information-architecture.md)、[内容详情](./design/content-detail.md)、[移动端 UI 组件库](./design/mobile-ui-kit.md)；构建与安装见 [deployment.md](./deployment.md)。

## 1. 四个实现边界

| 端                        | 运行时                                                  | 协议与状态所在位置                                                                      | 界面                                         |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| 桌面端（Windows / macOS） | Wails 2，Go 与 WebView 同进程                           | Go `core/service` 与 `core/localstore`；HTTP 不参与本地通信                             | React + TypeScript + Vite，嵌入 Wails 二进制 |
| Android                   | React Native + Kotlin 原生模块 + Go `quicbridge` 共享库 | TypeScript `core-ts` 负责协议、加密、握手、组和状态；`quicbridge` 提供 QUIC/文件/帧原语 | React Native；iOS 当前只有可编译壳           |
| 管理台                    | 浏览器 SPA，静态资源嵌入 `nectod`                       | 浏览器内 `core-ts`；管理员账号走 HTTP，发送走 `/ws/v1` 的浏览器成员                     | Vite + React，当前中文界面                   |
| 服务器                    | Go `nectod`                                             | `core/store`、`core/hub`、`core/wss`、`core/quic`、`core/cas`                           | 内嵌管理台；无桌面 GUI                       |

桌面端不依赖 `core-ts`；移动端不复用 Go `core/service`。Go 核心与 `core-ts` 通过 `necto/1` 和 `tests/vectors` 保持字节级一致。`core/ipc` 当前没有生产实现；桌面不启动本地 HTTP/IPC 服务，WebView 通过 Wails 绑定调用 Go 方法，并通过 Wails 事件接收状态。

## 2. 桌面端

### 2.1 启动与本地优先

1. 解析 `--config`/`NECTO_CONFIG`，获取 `storage.root/desktop.lock` 单实例锁；锁不足时由 Wails `SingleInstanceLock` 兜底。
2. 打开本地 `necto.db`，创建或加载 Ed25519 身份并绑定 `device_id`，恢复暂停、撤销、自动重连状态。
3. 即使没有组、没有服务器，也启动本机壳层与剪贴板 watcher；本机历史/设置可用。
4. 只有在存在可用的共享组或本地组时，才创建同步运行时（服务、传输、LAN 等）；同步初始化失败不应阻止本机功能。
5. Wails 注册托盘、启动 LAN 监听与可选同步。关闭窗口在有托盘时只隐藏，托盘“退出”才退出；`--autostart` 以隐藏窗口启动，`--no-tray` 禁用托盘。Windows/macOS/Linux 的自启动分别写 HKCU Run、LaunchAgent、XDG autostart。

桌面端数据目录默认由安装身份决定（`necto` / `necto-dev`）；`necto.toml` 的 `storage.root` 可覆盖。配置/数据目录与 dev 身份的细节见 [deployment.md](./deployment.md) §4。

### 2.2 当前界面结构

`PageKey` 只有五个值：`overview | content | folders | devices | settings`。侧栏工作区是总览、内容、文件夹同步、设备与连接，设置固定在底部。

- **内容**：合并剪贴板与文件记录；顶部提供文字、当前剪贴板、文件发送和任务管理入口；带搜索、7 类内容筛选、时间/来源、排除敏感、仅置顶；行操作在悬停时显示；详情为右侧内联检查栏，不是滑出动效。
- **文件夹同步**：状态、版本历史、回收站。
- **设备与连接**：两个 tab——设备列表、服务器接入；负责本机、局域网配对、服务器配对/邀请/移除。连接偏好（局域网直连开关、离线重连）在**设置**页，不在设备页。
- **设置**：六个页签——通用、外观与语言、剪贴板、文件与数据、同步与权限、网络与重连。
- 全局层还有命令面板（`⌘K`/`Ctrl+K`）、应用内通知卡、右下角传输进度浮层、任务管理弹窗。

更多布局和操作矩阵见 [信息架构](./design/information-architecture.md) 与 [内容详情](./design/content-detail.md)。

### 2.3 桌面能力

- **剪贴板**：Windows/macOS 自动监听（轮询）与写回；支持文本、HTML、RTF、PNG 及文件列表；Windows 与 macOS 有原生剪贴板后端。Linux 桌面端不是当前发行目标，Linux 目标只发布服务器与 CLI（不提供桌面剪贴板 UI）。
- **文件**：拖放/选择文件，FastCDC 分块、进度、取消、断点续传、eager/lazy、逐收件人状态。
- **通知**：接收 Android 的通知镜像，在应用内卡片和系统通知中显示并回复；通知不进入服务器日志。
- **文件夹同步**：桌面端提供扫描/状态/版本/回收站 UI；与 `necto folder` 共用 Go 服务逻辑。
- **密钥存储**：桌面沿用 `KeyfileProvider` + `master.key` 打开 `keys.db`，尚未切换到 OS keystore；`master.key` 与 `keys.db` 需要一起备份并限制文件权限。

## 3. Android 移动端

### 3.1 启动与运行边界

- `MobileRuntime` 启动后**不因未配对而停在 Onboarding**；本机身份、历史、设置和监听先加载，再启动前台 `NectoService`。`onboarding/` 源码仍在，但当前入口不引用。
- 身份 JSON 用 Android Keystore 中的 AES-GCM 密钥封装（`SecureStore`）后写入 `AsyncStorage`；Keystore 密钥不离开系统。
- 组状态（含组密钥）由 `serializeStoredGroups/serializeSyncState` 写入 `AsyncStorage`，没有像身份一样的 Keystore 封装；历史/设置/待发状态也在 `AsyncStorage`/原生历史库中。不要把“身份已由 Keystore 保护”理解为全部本地数据已加密。
- 启动前台服务；`BOOT_COMPLETED` 时由 `BootReceiver` 尝试拉起服务，原生服务启动 `NectoHeadless` Headless JS 任务；无界面时仍轮询分享、通知与重连。
- Android 的协议核心在 JS/Hermes 中运行；原生 `quicbridge` 只负责 QUIC 连接/流、TLS exporter、外层帧/块解密和文件分块上传等底层原语。原生优化不改变 `necto/1` 语义。

### 3.2 当前界面结构

底部 4 个 tab：总览、内容、设备、设置。根栈另有 `Composer`、`ContentDetail`、`SyncTasks`、`DeviceDetail`、`SettingsSection`。

- **内容**：统一剪贴板与文件历史；支持搜索、7 类筛选、仅置顶，列表每行两排信息（方向+标题+pin；时间+来源+敏感），左滑显示操作，点击进入整页详情。**置顶只影响标记与筛选，不改变列表排序**。
- **设备**：本机身份/二维码、附近局域网配对、服务器连接；服务器连接子页从设备进入。设置菜单不再有服务器入口。
- **设置**：菜单有 8 项——本机、同步与局域网、后台运行（电池）、文件与剪贴板（限制）、同步权限、通知同步、外观与语言、关于。`SettingsSection` 路由仍支持服务器子页，但它只从设备页进入，不出现在设置菜单。
- **任务管理**：独立页 `SyncTasks`，按 5 个状态桶筛选，默认“进行中 + 待重试”；当前只读，没有重试/取消按钮（具体操作在详情/传输横幅中）。
- 剪贴板采集受 Android 限制：分享菜单、快捷设置磁贴、内容页发送入口、回到前台时检查当前剪贴板；接收端可自动写回系统剪贴板（敏感项除外）。

### 3.3 Android 平台能力

- 通知监听服务把通知经加密信封发到桌面；桌面可回复，回复经原通知的 RemoteInput 回到手机。
- 分享菜单发送文本/图片/任意文件；快捷设置磁贴发送剪贴板；前台服务和开机接收。
- 接收文件写入本机，支持进度、逐设备取消/重试预算、系统分享。
- 仅 Android 实现；iOS 保留可编译壳，不提供业务功能。`directEndpoint` 等 direct/overlay 入口没有界面。

## 4. 管理台

- 管理员未登录时显示登录页；登录后路径：`/` 总览、`/devices` 设备、`/queue` 队列、`/storage` 存储、`/audit` 审计、`/send` 发送、`/settings` 队列设置（侧栏称为“队列设置”，路由为 `/settings`）；未知路径 404。
- 侧栏主组是总览、设备、队列、存储、审计、队列设置；“发送”单独列为一组并带锁提示。SPA 使用 History API + popstate，不依赖 React Router。
- 管理员登录可以查看数据、修改三个队列设置；**发送**必须在“发送”页通过可信设备完成 SAS，成为浏览器成员；管理员账号不等于浏览器成员。浏览器身份/包装材料存 IndexedDB，组密钥只在内存中；`core-ts` 负责浏览器端加密与发送。
- 管理台界面当前只有中文，没有主题切换或 i18n；与桌面/移动端的主题/语言体系不同。
- `/api/group/info` 是公开的组信息端点；管理 API 使用 Bearer token，`/ws/v1` 用协议握手，二者鉴权互不替代。

## 5. 共享内容模型与操作差异

桌面端和移动端统一使用 7 个面向用户的内容类别：文本、链接、HTML、富文本、图片、文件、颜色；标签 key 使用 `common:*`，但两端各自维护语言资源。

| 能力              | 桌面端                                             | Android                                                      |
| ----------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| 列表操作          | 悬停按钮                                           | 左滑托盘（一次一行）                                         |
| 置顶排序          | 由数据层/查询决定                                  | 只标记与筛选，不重排                                         |
| 重试              | 文件失败目标可重试；剪贴板部分非终态可重试         | 无手动重试按钮，显示重试次数                                 |
| 取消              | 文件目标 pending/sending 可取消；剪贴板不提供      | 分享目标 pending/sending 可取消，或取消整次分享              |
| 接收拒收          | 文件详情/列表中可取消/拒收                         | 接收中详情可拒收                                             |
| 敏感确认发送      | 仅本地来源且未自动应用时可确认；接收端只能手动放回 | 仅非接收方向可确认；接收端只能手动放回；一键确认，无二次弹窗 |
| HTML/RTF 预览     | HTML 有沙箱 iframe + 源码；RTF 以解码后文本显示    | HTML/RTF 均按文本显示                                        |
| 文件保存位置/分享 | 打开、显示在文件夹、复制路径                       | 系统分享面板，不解析任意打开方式                             |
| 设备名缺失        | 剪贴板来源显示名称/短 ID                           | 显示“未知设备”                                               |

“已送达”“已确认”“待重试”等状态的权威定义在 [transfer.md](./transfer.md) 和 [clipboard.md](./clipboard.md)；界面应使用同一套状态语义，不要从 UI 反推投递结果。

## 6. 主题、语言与共享包

- **主题**：桌面端与 Android 各有 6 套主题，ID 为 `pine`（晨光，默认）、`blue`（晴空）、`teal`（薄荷）、`violet`（紫藤）、`cocoa`（可可）、`yuzu`（柚子）。桌面通过 `data-theme` 切换 `packages/web-shared/src/tokens.css` 中的语义变量；移动端在 `constants/theme.ts` 维护 6 套 `PALETTES`，由 `C` Proxy 与 `createThemedStyleSheet` 切换。两端视觉 token 不是同一份运行时来源，新增/改名主题需要同时改两端。
- **偏好存储**：桌面 `localStorage`（`necto.appearance`）保存主题/语言；移动 `AsyncStorage`（`necto.appearance.mobile`）；不进入同步数据。
- **i18n**：桌面与移动各自使用 `i18next` + `react-i18next`，简体中文与 English 两份资源；语言代码 `zh-CN`/`en-US`，`nsSeparator: ":"`、`keySeparator: false`。两端 namespace 不强制同名（桌面 18 个、移动 13 个），桌面仍保留当前无页面的 `pages-clipboard-page`/`pages-files-page`；管理台没有 i18n。
- **共享包**：`packages/web-shared` 提供管理台与桌面端共享的 TS 类型和桌面 token；`packages/core-ts` 为移动端与管理台发送提供协议核心。不要假设 `web-shared` 的主题被移动端直接消费。

## 7. 平台能力矩阵

| 能力           | Windows        | macOS          | Android               | 服务器（Linux / Docker）    |
| -------------- | -------------- | -------------- | --------------------- | --------------------------- |
| 桌面应用       | 支持           | 支持           | —                     | —                           |
| 本机剪贴板历史 | 支持，自动监听 | 支持，自动监听 | 支持，手动/回前台检查 | —                           |
| 剪贴板同步     | 支持           | 支持           | 支持（受系统限制）    | 仅路由/存储转发，不解密     |
| 文件投递       | 支持           | 支持           | 支持                  | 中继 / CAS                  |
| 文件夹同步     | 支持           | 支持           | —                     | 需另跑 `necto folder`       |
| 通知镜像       | 接收/回复      | 接收/回复      | 来源（需通知使用权）  | —                           |
| 管理台         | 浏览器访问     | 浏览器访问     | 浏览器访问            | 内嵌或静态部署              |
| 浏览器成员发送 | —              | —              | —                     | 管理台 `/send`，需 SAS 解锁 |

Linux **桌面应用**不是当前发行目标；服务器侧 Linux 支持 `nectod`/`necto`/`necto-health` 与文件夹同步 CLI。`quicbridge` 不是用户可执行程序。

## 8. 实现索引

- 桌面：`apps/desktop/`、`apps/desktop/frontend/src/`、`core/platform/`、`core/service/`
- 移动：`apps/mobile/src/`、`apps/mobile/android/`、`cmd/quicbridge/`、`packages/core-ts/`
- 管理台：`apps/admin/src/`、`apps/admin/embed.go`
- 界面规范：[information-architecture.md](./design/information-architecture.md)、[content-detail.md](./design/content-detail.md)、[mobile-ui-kit.md](./design/mobile-ui-kit.md)
- 协议/加密：[protocol.md](./protocol.md)、[security.md](./security.md)
