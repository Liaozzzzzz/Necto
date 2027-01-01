<div align="center">

<img src="assets/app-icon.png" width="88" alt="Necto 图标">

# Necto · 结绳

**把设备系成一个结。**

自托管、端到端加密的跨设备剪贴板与文件总线

`Windows` · `macOS` · `Android` · `Linux / Docker 服务器`

</div>

---

Necto 是一款本地优先的跨设备剪贴板与文件总线：每台设备打开就是一个可用的本机应用，剪贴板历史、设置和监听不依赖服务器。需要跨设备时，可以通过局域网与附近设备配对，或把服务器作为一种远程接入方式；同一台设备也可以同时拥有这两种连接：

- 不需要先配对或连接服务器：本机剪贴板、历史、设置和暂停直接可用；首次接入设备也不会清空已有本机历史；
- 在一台设备上复制，另一台就能直接粘贴——文本、HTML、RTF、图片都支持；
- 文件拖进来就发送，支持分块、断点续传、进度、取消与重试；
- 文件夹可以多端双向同步或单向备份，覆盖或删除前会留下版本和回收站；
- 共享设备网络里设备离线也不丢：服务器先收下密文，等设备上线再补送。离线队列默认保留 7 天、每台设备最多 2000 条未投递消息，可在管理台「队列设置」或 `necto.toml` 中调整；局域网直连没有服务器，由发送端的持久队列重试到 TTL 过期。
- 一台设备可以同时加入一个共享设备网络并建立多个局域网配对；复制或发送时自动发给每个可用的网络，不需要选择目标设备。

不同于「两端必须同时在线」的即时传输，Necto 先把内容保存在本机，再按可用路线送到其他设备。服务器是一种可选的远程接入节点：它只为服务器设备网络负责会合、中继、存储转发和内容寻址存储，看不到内容明文。

> 当前版本 `0.1.0-dev.1`。主线功能已经可用，项目仍在活跃开发；尚未完成的内容见[待办事项](#待办事项)。

按当前代码整理的架构、协议、安全、存储、运行时与平台文档见 [docs/README.md](docs/README.md)。

## 界面预览

客户端按「任务闭环」划分模块；桌面端有五个侧栏入口，移动端有四个底部 tab，两端都把剪贴板与文件合并为「内容」（详见[信息架构规范](docs/design/information-architecture.md)）：

| 模块                                                                                                                                                                                                                                           | 桌面端侧栏 | 移动端 tab | 内容                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------: | :--------: | --------------------------------------------------------------------------------------------------------------------------- |
| 总览                                                                                                                                                                                                                                           |     ✓      |     ✓      | 监听状态、今日与近 7 日统计、最近记录                                                                                       |
| 内容                                                                                                                                                                                                                                           |     ✓      |     ✓      | 剪贴板内容与文件记录的统一列表；桌面提供发送区、右侧详情栏与任务弹窗，移动经分享/标题区发送、左滑操作并进入整页详情与任务页 |
| 文件夹同步                                                                                                                                                                                                                                     |     ✓      |     —      | 增量同步、版本历史与回收站                                                                                                  |
| 设备与连接                                                                                                                                                                                                                                     |     ✓      |     ✓      | 本机、局域网配对与服务器远程接入                                                                                            |
| 设置                                                                                                                                                                                                                                           |     ✓      |     ✓      | 监听、保留、启动、保存位置、连接偏好等纯偏好                                                                                |
| 桌面端采用 **First Light（晨光）** 改版：晨光奶白纸面、白色轻盈侧栏、彩色柔和 bento 卡片与陶土橙主色，内置晨光 / 晴空 / 薄荷 / 紫藤 / 可可 / 柚子六套浅色主题；按 `⌘K` / `Ctrl+K` 可随时打开命令面板，搜索页面、执行发送、暂停同步或切换主题。 |

| **桌面端 · 总览**                                                                                       | **桌面端 · 内容**                                                                                   |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [![桌面端总览](assets/screenshots/desktop/overview.webp)](assets/screenshots/desktop/overview.webp)     | [![桌面端内容](assets/screenshots/desktop/content.webp)](assets/screenshots/desktop/content.webp)   |
| **桌面端 · 设备与连接**                                                                                 | **桌面端 · 设置**                                                                                   |
| [![桌面端设备与连接](assets/screenshots/desktop/devices.webp)](assets/screenshots/desktop/devices.webp) | [![桌面端设置](assets/screenshots/desktop/settings.webp)](assets/screenshots/desktop/settings.webp) |

移动端同步采用 First Light：奶白纸面、白色 24px 圆角卡片、柔和彩底 tile、胶囊按钮与陶土橙主色；总览重排为「白色状态卡 + 奶油黄今日 tile + 三张彩色统计卡 + 图表」。

| **移动端 · 总览**                                                                               | **移动端 · 内容**                                                                                         |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [![移动端总览](assets/screenshots/mobile/overview.png)](assets/screenshots/mobile/overview.png) | [![移动端内容](assets/screenshots/mobile/content.png)](assets/screenshots/mobile/content.png)             |
| **移动端 · 设备**                                                                               | **移动端 · 外观与语言**                                                                                   |
| [![移动端设备](assets/screenshots/mobile/devices.png)](assets/screenshots/mobile/devices.png)   | [![移动端外观与语言](assets/screenshots/mobile/appearance.png)](assets/screenshots/mobile/appearance.png) |

| **管理台 · 总览** | **管理台 · 队列** |
| [![管理台总览](assets/screenshots/admin-overview.png)](assets/screenshots/admin-overview.png) | [![管理台队列](assets/screenshots/admin-queue.png)](assets/screenshots/admin-queue.png) |

> 截图均使用演示数据，点击图片可以查看原尺寸。桌面端截图在 2x（当前 2713×1545，1512×861 的 Wails 窗口）内抓取，位于 `assets/screenshots/desktop/`；移动端截图在 1440×3120 的 Android 模拟器中抓取，位于 `assets/screenshots/mobile/`。`assets/screenshots/` 根目录下的客户端旧截图仅为重构前存档。

## 功能

### 本地优先与设备接入

- 应用启动后直接进入本机壳层，没有“本地模式”开关或启动时的模式选择。还没有其他设备只是设备页的空状态；本机历史、设置、监听、暂停和内容同意都先在本机生效。
- 接入其他设备有两种关系：**局域网配对**（在设备页扫描附近设备，或扫描另一台设备生成的“本机二维码”，核对 6 位验证码，不需要服务器）和**服务器远程接入**（在桌面端「设备与连接 → 服务器接入」、移动端「设备 → 服务器连接」用配对码加入服务器设备网络，获得远程可达、中继和离线队列）。
- 同一台设备可以同时有局域网配对和服务器接入，设备列表按设备合并成一行。**接入方式不等于当前路线**：服务器接入中的同一局域网设备仍优先走已验证的直连；局域网配对永远不经过服务器。
- 移动端设备 tab 负责本机、局域网与服务器连接：“当前设备”紧凑展示本机身份、状态、设备 ID 和纯图标的本机二维码入口；“附近设备”负责局域网配对；“服务器连接”分区负责服务器加入、服务器邀请、自动重连和退出。设备页标题右侧的“扫码”只接受局域网二维码；服务器配对码在服务器连接模块里扫描或粘贴。移动端不再使用跨 tab / 详情共用的顶部栏，每个页面使用自己的标题区，正文与标题共用 ScrollView，标题作为 sticky header 保持在顶部；标题区随滚动距离由原生驱动连续收起，逐渐收起 eyebrow 和说明，只保留紧凑标题与操作（紧凑标题沿用原标题的字号与行高），回到顶部再逐渐展开。
- 服务器不可用、地址填错或没有配置时，本机页面和局域网配对照常工作。服务器邀请、移除服务器成员和密钥轮换仍需要连接服务器；服务器撤销本机只移除服务器接入及该组密钥，不停止本机监听，也不移除局域网配对。
- 设备页会分别显示“局域网直连可用 / 经服务器可达 / 已发现，尚未连接 / 离线”，不再把所有来源合成一个没有出处的“在线”布尔值。

### 剪贴板同步

- 文本、HTML、RTF、PNG 图片的采集与应用；接收端不支持 HTML 时会降级为文本，并在历史中显示「已降级」；PNG / RTF 等不支持时明确标为「已跳过」。
- Windows 与 macOS 自动监听剪贴板变化并写回；Android 受系统限制采用手动触发（分享菜单、快捷设置磁贴、内容页的发送入口），回到 App 前台时检查当前剪贴板。没有其他设备时，新的剪贴板内容直接进入本机历史；配对或接入设备后，同一份前台检查会弹窗提供一键同步，选择「暂不同步」后会记住内容指纹。
- 桌面 Go 端会把超过 256 KiB 的 Text/HTML/RTF/PNG 转成单文件传输，再发带 blob 引用的剪贴板消息；Android 只接收内联文本/HTML/RTF/PNG，较大文本可转 `.txt`，较大富文本/图片没有文件通道兜底。复制文件列表时只先发送描述符：macOS 接收端在粘贴时按需拉取，Windows 自动下载后写回，Android 不支持文件列表剪贴板。
- 一次复制产生一个带 `origin_id` 的 item；跨设备按 `(origin_device, origin_id)` 幂等合并，多个网络的副本只补组来源、不重复应用。来源设备 + 序号只做组内回环窗口；同一文本复制两次是两个 item。
- 桌面端剪贴板历史与检索：FTS5 全文搜索（≥3 个字符走 trigram，1–2 个字符退化为子串），按类型、来源设备、时间筛选，排除敏感内容，仅看置顶；Android 在本地历史中做字段过滤，没有 FTS5。
- 置顶与删除按 item 级状态同步：同一 `action_id` 只应用一次，`lamport` 决定先后、删除压过迟到的置顶；发往该 item 出现过的每个网络。桌面快捷键 `Ctrl/⌘ + 1…9` 把置顶条目放回系统剪贴板。清空未置顶和自动清理只作用于本机。
- 敏感内容：尊重 macOS / Windows / Android 的系统敏感标记（不读取、不入库、不发送）；另外对密码字段、私钥块、token 前缀、Bearer Token、高熵字符串做启发式识别（仅文本/HTML/RTF），命中后只存入本机历史，默认不发送，可在历史详情中「确认发送」一次。对端收到的内联敏感内容只入库、不自动写入剪贴板；发送端应用级确认显示为已送达。敏感的大内容或文件列表在接收端不会入库；接收端目前不会按本机规则复检未标记内容。前台应用命中 `clipboard.blocked_apps` 时跳过收录（仅桌面 watcher）。
- 历史保留默认 30 天或 5000 条；手机端可在设置中调整，桌面端设置页只读、需修改 `necto.toml`。置顶条目不参与剪贴板清理，桌面端文件传输记录另有独立的终态清理（约 30 天）。
- 暂停会停止剪贴板采集与全部网络同步（服务器、局域网、发现），桌面端与手机端一致；可定时暂停并自动恢复，也可手动恢复。
- 内容权限分为设备级默认掩码（桌面与手机一致）与每台设备的发送/接收总开关、按内容类别的覆盖；关闭总开关会停用整个方向，重新开启会恢复原来的类别选择。
- 重连补同步时，超过 `clipboard.auto_apply_max_age_minutes`（默认 10 分钟）的远端剪贴板只进入历史、不自动覆盖当前剪贴板；可在桌面/手机设置中调整，0 表示不限制。

### 文件投递

- 任意文件投递到本机所属设备网络里允许接收的成员；分块传输带进度、取消、断点续传和失败重试。
- 使用 FastCDC 分块 + 内容寻址存储；普通文件投递的块加密绑定传输与位置，只有同一传输的重试/续传能复用，不做跨文件去重；文件夹同步才在同一组、同一密钥版本内跨文件去重。
- 投递先落本地账本；共享设备网络的离线成员由服务器队列存储转发，本地组由局域网直连重试。文件目标按收件人显示待发送 / 发送中 / 已送达 / 已拒收 / 失败 / 已取消；桌面端失败目标可单独重试，移动端显示重试次数与自动重试。底层账本区分已确认和仅存历史，界面将两者都显示为已送达；文件目标没有独立的已过期状态。正在进行的目标可按收件人取消，文件发送失败后的自动重试次数可在设置中调整（默认 5，0 表示不重试）。
- 接收端可设置同时接收的文件数量（`file.max_concurrent_incoming`，桌面/手机设置页可调，0 表示不限）；超出的文件会排队，等空闲后再下载。
- 支持 `eager`（先上传块）和 `lazy`（接收方接受后再上传）两种上传策略。

### 文件夹同步与备份

在 `necto.toml` 中给同一目录域起相同的名字，成员之间即可同步：

```toml
[[folders]]
name = "Notes"            # 同一同步域使用相同 name
path = "/Users/me/Notes"
mode = "sync"             # 双向同步

[[folders]]
name = "Server-Backup"
path = "/Users/me/Backup"
mode = "backup"
role = "source"           # 备份源；目标端用 role = "target"
```

- `sync`：多端双向同步；用向量时钟判断因果，双方同时修改同一路径时保留两份：`name (conflicted copy from <device> <YYYY-MM-DD>).ext`。
- `backup`：单向、版本化复制；`role = "source"` 只发，`role = "target"` 只收。目标和目录会被保护，不会反向传播。
- 覆盖或远端删除前先归档旧版本；本地删除进入回收站。默认回收站保留 7 天、版本保留 30 天，可用 `retention.trash_days` / `retention.version_days` 调整。
- 桌面端「文件夹同步」页可查看状态、触发扫描、浏览版本 / 回收站并恢复；无界面场景可用 `necto folder [--once]`。
- 边界：仅 Go 桌面端 / CLI 成员参与文件夹同步，Android 和管理台暂不支持；`nectod` 本身不运行文件夹同步接收器——需要无头备份目标时，在目标机器运行 `necto folder` 或桌面端。版本库保存在目标端本地。

### 外观与多语言

- 桌面端与手机端都在「设置 → 外观与语言」提供主题与语言选项：主题预置 **晨光**（默认，First Light：奶白纸面 + 白色卡片 + 陶土橙主色）、**晴空**（雾蓝）、**薄荷**、**紫藤**、**可可** 和 **柚子** 六套浅色主题，界面语言支持 **简体中文** 与 **English**。
- 主题由共享设计令牌驱动：桌面端通过 `data-theme` 切换 `packages/web-shared/src/tokens.css` 中的整套语义色（纸面、文字、主色、强调色、状态色、阴影与焦点环），手机端通过 `PALETTES` 与懒加载的主题样式表切换同一套色板；页面、卡片、按钮、状态徽标、图表和系统栏会一起变化。
- 外观与语言是设备本地偏好（桌面端 `localStorage`、手机端 `AsyncStorage`），切换立即生效，不进入加密同步数据，也不会修改设备名称与已有内容。
- 国际化运行时采用 **i18next** 与 **react-i18next**。资源按 i18next namespace 拆分（`common`、`components`、`services` 以及 `pages-settings`、`pages-devices` 等），key 使用 `namespace:key` 语义形式，例如 `common:cancel`、`pages-settings:appearance-section.theme`。每个语言一个资源文件（`i18n/messages.zh.ts`、`messages.en.ts`），内部按 namespace 分组；未命中的 key 先回退到另一语言目录，最后回退为 key 本身。带变量的文案使用 `t("… {0} …", {0: value})` 或命名参数；计数文案传入 `count`，并使用 i18next 的 `_one` / `_other` 复数 key。i18next 负责插值、复数规则、语言回退与语言切换事件；桌面端与手机端的页面、组件都通过 `useTranslation()` 取 `t()`，非组件模块（runtime、utils、状态模块）使用同一 i18n 实例导出的 `t()` 封装。两种语言的界面文案、提示与时间格式会一起切换。

### 局域网直连与离线继续

- 已配对的桌面端和手机在同一局域网时，通过 `_necto._udp` mDNS 发现，再以 QUIC 直连完成四消息握手（校验设备 ID 与公钥，并绑定该连接的 TLS exporter）。mDNS 只提供地址提示，不包含内容或密钥。
- 服务器暂时不可达时，剪贴板仍可经已验证的局域网直连补发，发送端队列会保留并在服务器恢复后重试；本地组的文件只走局域网。桌面端共享组文件仍依赖服务器队列/CAS，移动端文件会先尝试已配对设备的直连，再回退服务器。
- 服务器仍在线但目标手机离线时（例如手机暂停了自动重连），桌面端也会在短暂等待后把尚未确认的剪贴板消息直接补发到局域网。
- 共享设备网络的新成员只能通过已加入该网络的设备生成的 5 分钟一次性配对码加入；新设备核对 6 位验证码后入网，新成员的登记会进入持久队列，服务器恢复后由邀请方补发。
- 局域网配对有两种入口：双方在同一局域网内点击附近设备，或一台设备点击“当前设备”里的本机二维码图标、在弹窗中显示二维码，另一台设备点击设备页右上角的“扫码”图标扫描该二维码。两种路径都要核对 6 位验证码，二维码 5 分钟内有效且只能使用一次。服务器配对码改为在手机端“设备 → 服务器连接”中扫描或粘贴；设备页的“扫码”只处理局域网二维码。
- 新设备暂时连不上服务器时，仍可在局域网扫描服务器成员并发起局域网配对；配对后先走局域网直连同步，服务器恢复后自动补同步，无需重新配对。服务器配对码仍可在同一局域网内用于验证邀请方，但不会因此自动建立局域网配对。
- 没有服务器时也没有 DevList 在线列表：桌面端与移动端都为本地组对端保留可复用的已认证局域网直连会话，同一连接承担在线状态、控制消息与文件交互，由 QUIC/传输层 keepalive 保活，不再为每次心跳重新握手。没有会话时才拨号，失败按指数退避重试；网络切换、发现新 mDNS 地址、回到前台和配对完成会立即重试。桌面端 mDNS 接收端常驻，后台每分钟做一次短刷新查询；移动端在需要时扫描，不常驻轮询。对端离线可能要等传输层 keepalive/空闲超时才发现，不承诺约 10 秒内变为离线。
- 解除局域网配对时，操作方会通过已认证的直连会话向对端发送加密的解除通知，对端收到后立即从设备列表移除操作方。若通知未能送达（例如对端当时离线），还有自愈兜底：重新拨号的握手会携带身份公钥，对端如果已删除本机，会以“待配对”模式应答；拨号方拿到这个明确证据后会自动删除本地残留的配对，双方设备列表在下一次重连时收敛。
- 服务器仍然负责的范围只属于服务器远程接入：服务器设备网络的成员管理、移除服务器成员与密钥轮换、跨网络中继、服务器队列与在线列表，以及服务器侧管理台。没有服务器时，本机应用和局域网配对照常工作；一台设备也可以同时建立多个局域网配对。

### 通知同步与 Android 集成

- Android `NotificationListenerService` 把通知经加密信封发到桌面；桌面显示系统通知与应用内卡片，并可直接回复，回复会通过原通知的 RemoteInput 发回手机。
- Android 分享菜单可发送文本 / 图片 / 任意文件；快捷设置磁贴一键「把剪贴板发到其他设备」；内容页的「发送内容」可手动发送文字，剪贴板内容会自动同步；进入已配对 App 时若发现未同步的新剪贴板内容，也会弹窗提示同步。
- 大文件由原生 Go 核心在后台完成 FastCDC 分块、加密与 QUIC 流式上传，App 顶部显示进度并可取消；失败时放回待发送队列。
- 通知内容不落服务器日志；桌面端只在内存里暂存待处理的镜像通知；Android 的待发通知队列在本机持久化，但发送依赖服务器连接。

### 管理台

- `nectod` 内嵌 Vite + React 管理台，也可单独做静态部署：设备、队列、存储、审计与发送页面。
- 管理账号使用用户名 + 密码（Argon2id 哈希，无默认账号）登录，Bearer token 存于 `sessionStorage`；只登录未解锁时可以查看数据、调整队列设置，但不能发送。
- 浏览器可通过已信任设备的 6 位验证码配对解锁为一个「浏览器成员」，然后用同一套端到端加密发送文字与文件。
- 使用 `necto admin add|passwd|disable|enable|list` 管理账号。

### 支持的平台

| 能力         | Windows    | macOS      | Android                                      | 服务器（Linux / Docker） |
| ------------ | ---------- | ---------- | -------------------------------------------- | ------------------------ |
| 桌面应用     | ✅ 托盘    | ✅ 菜单栏  | —                                            | —                        |
| 剪贴板同步   | ✅ 自动    | ✅ 自动    | 手动触发 + 进入 App 时弹窗提示；接收自动写回 | —                        |
| 文件投递     | ✅         | ✅         | ✅                                           | 中继 / CAS               |
| 文件夹同步   | ✅         | ✅         | —                                            | 需运行 `necto folder`    |
| 通知同步     | 接收并回复 | 接收并回复 | 来源（需通知使用权）                         | —                        |
| 发送内容入口 | ✅         | ✅         | ✅                                           | —                        |
| 管理台       | —          | —          | —                                            | ✅                       |

iOS 目前只保留可编译的 React Native 壳，不提供业务功能。

## 架构

![Necto 架构图](assets/architecture.svg)

服务器是可选的远程接入节点：它只为服务器设备网络做会合、中继和存储转发，保存加密信封与加密文件块，并内嵌管理台 / `/ws/v1` WSS 端点。每台客户端始终先运行本机核心（本地身份、历史、设置和剪贴板监听）；接入组、局域网配对和服务器会话是可选层。桌面端在自己的进程里直接使用 Go 核心；Android 用 React Native 和独立的 TypeScript 核心 `core-ts`，两者靠同一份 `necto/1` 协议与 golden vectors 保持一致。

### 协议与加密

- 每台设备拥有 Ed25519 身份密钥与 X25519 密钥；设备 ID 取 Ed25519 公钥的 BLAKE3 摘要前 16 字节。
- 每个设备网络各自一把带版本的组密钥（本地局域网直连的 epoch 恒为 1）。共享设备网络的密钥更新通过 KeyGrant 分发给各成员；移除设备时会轮换该网络密钥，被移除设备无法获取新内容。旧密钥下已经送达或留在服务器上的密文不会被追溯收回（没有前向保密 ratchet）。
- 内容用 XChaCha20-Poly1305 密封在信封里；服务器在内容层只能看到路由所需的明文头与控制消息，看不到内容正文，中继无法解密。文件块用派生密钥逐块加密，并以密文哈希作为 CAS 地址；普通文件投递的密文绑定传输与位置，只有同一传输的重试/续传能复用，跨文件去重只用于文件夹同步（受同组、同 epoch 约束）。
- 传输首选 QUIC + TLS 1.3，握手绑定该连接的 TLS exporter；UDP 不通时回退到 WSS `/ws/v1`。
- 配对使用一次性配对码（默认 5 分钟有效）与 6 位验证码；`necto pair bootstrap` 用于空设备网络的首台设备，之后在已配对设备的「设备」页生成配对码 / 二维码。
- 局域网配对和服务器远程接入都只是接入；设备行另列当前路线。服务器在线不是绕开局域网直连的理由，局域网配对也永不把信封交给服务器。
- 一次复制是一个 item：发起设备只生成一次 `origin_id`（跨设备身份），每个网络各发一份 copy（独立 `msg_id`、组内独立 `seq`）；内容以 `content_id` 寻址。设备先落库再发送，收件人持久化后回确认。发送方按设备保留投递账本并退避重试。文件用 FastCDC 分块（约 64 / 256 / 512 KiB 最小 / 平均 / 最大），清单随信封加密。

## 快速开始

### 1. 直接打开客户端

打开桌面端或手机端即可使用本机剪贴板历史、设置和监听，不需要先启动服务器或接入其他设备。没有接入设备时，设备页（手机端为“设备”tab）提供局域网配对与服务器接入；它们是后续接入设备的两种方式，不是应用模式。

需要和同一局域网内的另一台设备同步时，可以在「设备」页的「附近设备」里点击配对，也可以由一台设备点击「当前设备」里的本机二维码图标来显示二维码、另一台设备点击设备页右上角的“扫码”图标来扫描；核对 6 位验证码后完成配对，这个过程不需要服务器。

### 2. 可选：启动服务器，用于远程接入

Docker Compose：

```sh
docker compose -f deploy/docker/compose.yaml up -d --build
docker compose -f deploy/docker/compose.yaml exec nectod \
  necto --config /etc/necto/necto.toml admin add admin
curl http://127.0.0.1:8080/healthz
```

默认只把管理台映射到主机 `127.0.0.1:8080`。要让其他机器访问管理台或 WSS 回退，请改成可被访问的地址，或前置一个 TLS 反向代理。完整配置见 [`deploy/necto.example.toml`](deploy/necto.example.toml)；`deploy/necto.service` 是 systemd 单元示例，`deploy/ugreen/compose.yaml` 是绿联 UGOS Pro 的 Compose 示例。

裸机运行：

```sh
# 将 deploy/necto.example.toml 复制为 /etc/necto/necto.toml，并按需修改 storage.root 等
sudo install -d -m 700 -o necto -g necto /var/lib/necto
sudo -u necto necto --config /etc/necto/necto.toml admin add admin
sudo -u necto nectod --config /etc/necto/necto.toml
```

### 3. 通过服务器远程接入

在服务器上（空设备网络）：

```sh
necto --config /etc/necto/necto.toml pair bootstrap \
  --hub ws://<服务器地址>:8080/ws/v1 --sas
```

终端会输出一次性 `necto://pair?...` 配对码。桌面端在「设备与连接」页的「服务器接入」粘贴配对码并确认，手机端在「设备 → 服务器连接」粘贴；`--sas` 会要求核对 6 位验证码。

之后向服务器设备网络添加更多设备：在已连接服务器的桌面设备「设备与连接 → 服务器接入」、或手机「设备 → 服务器连接」中生成服务器配对码 / 二维码；新设备在桌面端同一服务器接入区粘贴配对码，或在手机端服务器连接子页扫码/粘贴。配对码 5 分钟内有效且只能使用一次。想让两台附近设备直接同步，请使用「局域网配对」，它不需要服务器。

### 4. 使用

- 桌面端：打开即可本机监听剪贴板；「内容」页可发送文字、当前剪贴板和文件，并查看剪贴板与文件收发记录；「文件夹同步」页管理版本与回收站；「设备与连接」页管理配对与服务器接入；「设置」页调整设备名、连接偏好等。
- 手机端：不接入设备也能打开总览、内容和设置；接入后可使用分享菜单和快捷磁贴。底部有总览、内容、设备、设置四个 tab。“内容”页统一查看剪贴板记录与文件记录；图片和颜色直接以对应内容作为视觉，每项包含两排信息与详情箭头，收到条目显示来源设备，左滑露出复制或分享、置顶、删除操作（文件用系统分享界面），点击任意记录进入详情页。发送与「同步当前剪贴板」入口在标题区，文件经系统分享菜单发送；「任务管理」入口按状态筛选同步任务，默认展示进行中和待重试的任务。服务器接入、设备邀请和自动重连统一在“设备 → 服务器连接”。
- 浏览器：打开管理台，用账号密码登录；仅登录未解锁时可以查看数据、调整队列设置，发送需先用已信任设备完成 6 位验证码配对。管理台「队列设置」页可修改离线队列保留时间、每设备条数上限和单次投递窗口，保存即写入 `necto.toml` 并生效。

## 配置

完整键表与注释见 [`deploy/necto.example.toml`](deploy/necto.example.toml)。主要分组：

| 分组          | 用途                                                                |
| ------------- | ------------------------------------------------------------------- |
| `[storage]`   | 数据目录、配额、GC 宽限                                             |
| `[network]`   | QUIC 监听端口、mDNS 开关                                            |
| `[web]`       | 管理台与 `/ws/v1` 的监听地址、内嵌或外部 SPA、跨源白名单            |
| `[clipboard]` | 监听开关、检查间隔、采集上限、被屏蔽应用、重连补同步自动应用时长    |
| `[retention]` | 历史、文件与密钥版本的保留时间                                      |
| `[queue]`     | 离线队列保留时间/每设备条数上限、投递窗口                           |
| `[file]`      | `upload_policy`（eager / lazy）、自动接收、下载目录、同时接收文件数 |
| `[security]`  | 是否要求配对、自动轮换间隔                                          |
| `[[folders]]` | 文件夹同步 / 备份目录                                               |

部分配置键当前仅保留、展示或只在单一链路生效：例如剪贴板内联阈值运行时固定为 256 KiB，`storage.quota_bytes` 未强制限制写入，`storage.gc_grace_hours` 未使用，队列重试退避也尚未统一接管所有重试路径。实际生效范围与清理边界见 [docs/runtime.md](docs/runtime.md) 与 [docs/storage.md](docs/storage.md)。

## 命令行

| 命令                                                      | 作用                                                      |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `necto admin add\|passwd\|disable\|enable\|list`          | 管理服务器管理台账号                                      |
| `necto pair bootstrap [--sas]`                            | 在空设备网络中生成首台设备的配对码                        |
| `necto pair invite [--sas]`                               | 在已配对设备上生成配对码                                  |
| `necto pair join <necto://pair?...>`                      | 用配对码加入设备网络                                      |
| `necto send <file> [--timeout] [--wait] [--wait-timeout]` | 向设备网络投递文件；`--wait` 等待并打印最终状态和字节进度 |
| `necto folder [--once]`                                   | 运行配置中的文件夹同步 / 备份                             |
| `necto key rotate`                                        | 轮换设备网络密钥                                          |
| `necto revoke <device_id> [--yes]`                        | 移除设备并轮换密钥                                        |

尚未实现的设备命令见[待办事项](#待办事项)。

## 开发

### 项目结构

| 路径                   | 内容                                                                            |
| ---------------------- | ------------------------------------------------------------------------------- |
| `core/`                | Go 共享核心：协议、加密、握手、分块、存储、同步、服务                           |
| `cmd/nectod/`          | 服务器守护进程：SQLite 服务器库、队列、CAS、QUIC/WSS、内嵌管理台                |
| `cmd/necto/`           | 运维 CLI：账号、配对、投递、文件夹同步、密钥管理                                |
| `cmd/quicbridge/`      | Android 的 QUIC 原生桥（Go `c-shared` + JNI/C ABI）：连接与文件分块加密上传原语 |
| `apps/desktop/`        | Windows / macOS 桌面端（Go + Wails 2）及 `frontend/` React + TS + Vite 界面     |
| `apps/mobile/`         | Android 应用（React Native + Kotlin 原生模块，iOS 空壳）                        |
| `apps/admin/`          | 管理台 SPA（Vite + React，构建产物嵌入 `nectod`）                               |
| `packages/core-ts/`    | TypeScript 实现的 `necto/1` 协议核心，供移动端与管理台发送使用                  |
| `packages/web-shared/` | 管理台与桌面端共享的 TS 类型和设计 token                                        |
| `tests/`               | 端到端测试与 Go / TypeScript 共用的 golden vectors                              |
| `deploy/`              | 配置样例、systemd 单元、Dockerfile、Compose 与 UGOS 示例                        |
| `scripts/`             | 多端发行构建脚本                                                                |

### 开发调试

以下命令都在仓库根目录执行，各端独立启动（Windows / macOS / Linux 通用）：

```sh
pnpm dev:admin         # 管理台前端：Vite 监听 127.0.0.1:5173，/api 与 /ws/v1 代理到本地后端
pnpm dev:admin:server  # 管理台后端：本地 nectod（默认 127.0.0.1:8080），与 dev:admin 配对使用
pnpm dev:desktop       # 桌面端：dev 安装身份 wails dev 热调试（自动按需安装匹配的 Wails CLI）
pnpm dev:mobile        # Android：Metro 监听 0.0.0.0:8081，供无线调试 APK 连接
```

`nectod` 代码默认 `web.enabled=false`；运行 `pnpm dev:admin:server` 时需要一份打开 Web 的 `necto.toml`（可用 `NECTO_CONFIG` 指向），否则管理台 Vite 代理的 `/api`、`/ws/v1` 没有后端监听。

桌面端和 Android 按 dev / prod 构建成两套安装身份，默认数据目录也相互独立；服务器端是环境无关的单一程序。桌面端的数据目录、端口和 mDNS 服务名仍然可以被启动时读到的 `necto.toml` 覆盖（`NECTO_CONFIG=...` 可指定其他配置）。

### 构建

需要 Go 1.23.5+、Node.js 22+、pnpm 11.10、zip；桌面端构建会按需安装匹配的 Wails CLI，Android 还需要 JDK 17 与 Android SDK/NDK。

```sh
make               # windows、macos、android、nas、docker 全部构建到 dist/necto-<version>/
make windows       # 只构建对应平台
make macos
make android
make nas
make docker
make ENV=dev       # 构建 dev 的桌面端与 Android 包；服务器仍是同一份产物

# 或
scripts/build-release.sh --targets windows,macos,android,nas,docker --out dist/necto-0.1.0-dev.1
```

也可以用跨平台的 npm 脚本产出与 make 一致的单端包（同样写入 `dist/necto-<version>/` 并生成清单）：

```sh
pnpm build:desktop   # = make windows / make macos（按当前宿主平台）
pnpm build:desktop:dev
pnpm build:mobile    # = make android（universal release APK，prod）
pnpm build:mobile:dev
pnpm build:admin     # 管理台 SPA 静态产物（nas 包内嵌的那份）
```

`make` 与 `scripts/build-release.sh` 的发行构建需要在 macOS、Linux 或 WSL 中运行；原生 Windows 可使用对应宿主的 npm 单端脚本，或改用 WSL。`make nas` 同时构建 NAS 裸包与 Docker 镜像，`make docker` 只构建镜像。

### 客户端环境隔离（dev / prod）

Android 和桌面端都按 dev / prod 构建成两套安装身份，系统层面可以同时安装。服务器端不区分环境，由部署时的配置决定端口和数据目录。

| 项目                         | prod                          | dev                                   |
| ---------------------------- | ----------------------------- | ------------------------------------- |
| Android applicationId / 名称 | `com.necto.mobile` / `Necto`  | `com.necto.mobile.dev` / `Necto Dev`  |
| Android 构建任务             | `prodDebug` / `prodRelease`   | `devDebug` / `devRelease`             |
| 桌面端 macOS bundle id       | `com.necto.app`               | `com.necto.app.dev`                   |
| 桌面端 Windows 程序          | `necto-desktop.exe` / `Necto` | `necto-desktop-dev.exe` / `Necto Dev` |
| 桌面端默认配置 / 数据目录    | `necto`                       | `necto-dev`                           |
| 默认 mDNS 服务               | `_necto._udp`                 | `_necto-dev._udp`                     |

- **Android**：`dev` 与 `prod` 是 Gradle product flavor，包名不同，因此可以同时安装；AsyncStorage、SQLite、Keystore 和通知等系统状态都随 applicationId 隔离。debug 与 release 在同一环境内共用包名；是否共用数据取决于签名——release 配置了独立 keystore 时签名的包与 debug 包不能互相覆盖安装，数据也不会被对方读取。
- **桌面端**：`--env dev` 生成 `Necto Dev` 安装身份（macOS 为 `Necto Dev.app` + `com.necto.app.dev`，Windows 为 `necto-desktop-dev.exe`），默认配置与数据目录为 `necto-dev`；prod 对应 `Necto` / `necto`。两个安装可以同时存在，单实例锁按 `storage.root` 区分，因此可以同时运行；开机自启项也按安装身份分开。默认配置在 Windows 为 `%LOCALAPPDATA%\necto[-dev]\necto.toml`，macOS 为 `~/Library/Application Support/necto[-dev]/necto.toml`，Linux 为 `$XDG_DATA_HOME/necto[-dev]/necto.toml`。`storage.root` 仍可在 `necto.toml` 中覆盖，`--config` / `NECTO_CONFIG` 可指定另一份配置，不同数据目录之间不会读写彼此的数据。
- **服务端**：`nectod` / `necto` / `necto-health` 是环境无关的单一二进制。部署时在 `necto.toml` 里配置 `storage.root`、`network.listen_port`、`web.bind` 等；需要同时运行 dev 和 prod 时，用不同的配置文件和目录分别启动即可。服务器默认值仍是 `/etc/necto/necto.toml`、`/var/lib/necto`、`4433/udp`、`127.0.0.1:8080`。如果改了管理台端口，记得把健康检查指向新地址（`NECTO_HEALTH_URL` 或 compose 里的 `healthcheck`）。
- **发现**：Android flavor 和桌面端安装身份默认使用同一套服务名（dev 为 `_necto-dev._udp`，prod 为 `_necto._udp`），因此同环境客户端可以互相发现；服务器端默认广播 `_necto._udp`，部署 dev 时在 `necto.toml` 里设置 `[network] mdns_service = "_necto-dev._udp"` 即可被 dev 客户端发现。配对协议本身不感知环境。
- **Android release 签名**：默认仍回退到 debug keystore；将 `apps/mobile/android/keystore.properties.example` 复制为 `keystore.properties`（已被 git 忽略）并填入独立 keystore 后，`devRelease` / `prodRelease` 会使用该 key 签名。dev 与 prod 的 debug/release 包都可以同时存在，但不同签名之间不能覆盖安装。

macOS 桌面只能在 macOS 上构建；Linux 桌面不是当前目标。Android 的 QUIC 原生库由 `apps/mobile/scripts/build-quicbridge.sh` 构建到 `jniLibs`（产物不入库）。

Android 无线调试包使用独立入口，默认构建 **dev** 环境（`com.necto.mobile.dev`），产物位于 `dist/necto-wireless-debug/`：

```sh
make android-debug
# 或
pnpm build:mobile:debug
pnpm build:mobile:debug:prod   # 构建 prod 环境的 wireless debug APK
```

脚本会重建 QUIC 原生库，并把本机默认路由对应的局域网 IPv4 加上 `:8081` 写入 debug APK；可以用 `--env prod` 切换环境，用 `NECTO_METRO_HOST=192.168.1.20:8081` 覆盖默认 Metro 地址，用 `DEBUG_OUT=目录` 修改产物目录。调试包不内置 JS bundle，使用前在仓库根目录执行 `pnpm dev:mobile` 启动监听 `0.0.0.0:8081` 的 Metro，并让手机和电脑连接到同一个 Wi-Fi。完整选项见 `node scripts/build-android-debug.mjs --help`。

### 测试

```sh
go test ./... -count=1
pnpm install
pnpm test:core-ts
pnpm test:desktop
pnpm test:admin
(cd apps/mobile && npm install && npm test && npm run typecheck)
```

`tests/vectors/` 中的 golden vectors 是 Go 核心与 `core-ts` 共用的字节级契约：两边都必须能解码并逐字节重编码（规范 CBOR、握手、信封、ClipPut、ClipAck、KeyGrant、配对、通知等）。改动协议或编码时，请同步更新向量与两边实现。

### 代码质量

仓库已接入 Prettier、ESLint（web 与 React Native 使用各自生态的推荐规则）、TypeScript 严格检查、commitlint、husky 与 lint-staged。`pnpm install` 会自动安装 Git hooks；提交前由 lint-staged 修复暂存文件，提交信息由 commitlint 按 Conventional Commits 校验。

```sh
pnpm lint                 # web（admin + 桌面前端）与移动端 ESLint，0 warning
pnpm lint:web             # 只检查 web
pnpm lint:mobile          # 只检查 React Native
pnpm format               # Prettier 写入
pnpm format:check         # Prettier 校验
pnpm typecheck            # core-ts + admin + desktop + mobile
```

工具配置：`.prettierrc.cjs`、`configs/eslint.web.mjs`、`apps/mobile/.eslintrc.js`、`.commitlintrc.cjs`、`.husky/`、`lint-staged.config.mjs`。目录结构（组件、页面、页面私有组件、hooks、tests）与 AI 写码硬约束见 [docs/engineering/code-quality.md](docs/engineering/code-quality.md) 与根目录 [AGENTS.md](AGENTS.md)；admin 的页面入口已统一为 `pages/<page>/index.tsx`。

### 发布

版本号在 `core/version/version.go` 中维护，发布 tag 必须为 `v<version>`（例如当前版本对应 `v0.1.0-dev.1`）。推送 tag 会触发 GitHub Actions 的 Release 工作流：

```sh
git tag v0.1.0-dev.1
git push origin v0.1.0-dev.1
```

工作流会分别在 macOS / Ubuntu 上构建桌面端、Android、Linux 服务器与 Docker 镜像，合并产物并生成 `manifest.json`、`SHA256SUMS` 和 `README.md`，然后在 GitHub Releases 发布。带 `-` 的版本号会自动作为预发布；重复运行会用新附件更新已有 release。发布说明的模板在 [`.github/RELEASE_NOTES.md`](.github/RELEASE_NOTES.md)，自动生成的分组规则在 [`.github/release.yml`](.github/release.yml)。

### 界面文案

界面提供简体中文与 English（运行时为 i18next + react-i18next，文案使用命名空间化的语义 key；中英文目录在 `apps/desktop/frontend/src/i18n/messages.zh.ts`、`messages.en.ts` 与 `apps/mobile/src/i18n/messages.zh.ts`、`messages.en.ts`）：面向用户统一称「服务器」（不写 NAS / hub），用「设备网络」「服务器」「局域网配对」「服务器配对」「6 位验证码」「密钥版本」「配对码」「剪贴板历史」「通知同步」等词，不把协议字段、库名或原始英文错误暴露给普通用户。错误文案优先写「无法……。请……。」；按钮用具体动词，危险操作写清后果与「此操作无法撤销」。无障碍名称要包含操作对象。

## 待办事项

- [ ] **T1 功能**：短信验证码自动上桌面、截图即同步、Drop Zone 悬浮窗、手机当副屏输入、相机胶卷自动回传、「继续阅读」。已经具备：通知同步、剪贴板历史 / 搜索 / 置顶、Android 分享与快捷磁贴。
- [ ] **T2 想法**：跨设备 KVM-lite、AI 处理层、服务器遥控器、自托管 Send、设备总览面板（电量、磁盘余量、正在播放）。「剪贴板时间机器」目前由历史与「放回剪贴板」部分覆盖，还没有按时间点回滚的独立功能。
- [ ] **大文件惰性粘贴补全**：目前只有 macOS 接收端支持粘贴时按需拉取；Windows 的 `CFSTR_FILECONTENTS` 惰性支持、Android 接收文件列表剪贴板/惰性粘贴尚未实现；Android `FileProvider` 已用于系统分享，Windows 目前是自动下载后写回剪贴板。
- [ ] **CLI 设备命令**：`necto clip`、`necto pull`、`necto ls`、`necto pin`、`necto status`、`necto paused on|off` 尚未实现。
- [ ] **WebDAV / SMB 出口**尚未实现。
- [ ] **direct（用户 overlay）直连入口**：移动端有 `directEndpoint` 参数但没有界面入口；桌面端目前走 mDNS 局域网直连 + 服务器中继。
- [ ] 让服务器本身直接承担文件夹同步 / 备份接收端（目前需要在目标机器运行桌面端或 `necto folder`）。
