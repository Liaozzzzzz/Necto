# Necto 文档

本目录是 Necto 的设计与运维文档。当前实现以代码、测试和本目录的正式文档为准；未实现设计单独放在 `proposals/`。产品入口与快速开始见根目录 [README.md](../README.md)。

> 适用版本：`0.1.0-dev.1`。本文描述代码和测试实际支持的行为。

## 文档索引

| 文档                                                         | 回答什么问题                                                                     |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| [architecture.md](./architecture.md)                         | 系统由什么组成，本机/共享组/本地组如何关联，item/copy/路线与主要数据流           |
| [protocol.md](./protocol.md)                                 | `necto/1` 的帧、握手、信封、消息类型、配对、KeyGrant、兼容与保留协议面           |
| [security.md](./security.md)                                 | 威胁模型、密钥管理、服务器/成员/浏览器权限边界、敏感内容与已知限制               |
| [storage.md](./storage.md)                                   | `necto.db` / `hub.db` / `keys.db`、schema 迁移、item 模型、CAS、保留与清理       |
| [clipboard.md](./clipboard.md)                               | 剪贴板内容模型、捕获/应用、富格式与大小边界、ItemState、搜索                     |
| [transfer.md](./transfer.md)                                 | 文件投递、分块/清单、eager/lazy、收件人状态、续传/取消与平台差异                 |
| [folders.md](./folders.md)                                   | 文件夹同步/备份、向量与冲突、版本/回收站、路径安全与参与端                       |
| [runtime.md](./runtime.md)                                   | `nectod` 启动、`necto.toml` 全键表、CLI、HTTP API 与运行边界                     |
| [platform.md](./platform.md)                                 | 桌面、Android、管理台的进程/桥接/导航/主题/i18n 与平台能力                       |
| [engineering/code-quality.md](./engineering/code-quality.md) | Prettier / ESLint / commitlint / husky / lint-staged 与三端目录结构、AI 写码约束 |
| [testing.md](./testing.md)                                   | 测试分层、Go/TS vectors、CI 实际命令、E2E 与人工验证缺口                         |
| [deployment.md](./deployment.md)                             | 构建/发布、dev-prod 安装身份、Docker/systemd/UGOS、升级备份                      |
| [信息架构](./design/information-architecture.md)             | 桌面/移动/管理台的界面入口、导航、共享内容语义与主题/i18n 规则                   |
| [内容详情](./design/content-detail.md)                       | 内容列表进入详情后的信息层级、状态/操作矩阵与实现映射                            |
| [移动端 UI 组件库](./design/mobile-ui-kit.md)                | 移动端 token、Button/Dialog/组件的使用约定                                       |

`proposals/` 存放**待实现设计**。目前包含 [敏感信息检测设置设计](./proposals/sensitive-detection-settings.md)：该文档用于后续实现，不代表当前已经具备可配置规则、自定义规则、原生 RE2 检测或接收端策略复检；当前敏感行为见 [security.md](./security.md) 与 [clipboard.md](./clipboard.md)。

## 建议阅读路径

- **先理解产品**：根目录 README → [architecture.md](./architecture.md)。
- **排查同步/投递/密钥问题**：[architecture.md](./architecture.md) → [protocol.md](./protocol.md) → [storage.md](./storage.md) → 对应 [clipboard.md](./clipboard.md) / [transfer.md](./transfer.md) / [folders.md](./folders.md)。
- **做安全相关检查**：[security.md](./security.md) → [protocol.md](./protocol.md) → [storage.md](./storage.md) 的“保留与清理”与“当前缺口”。
- **运行/部署服务器**：[runtime.md](./runtime.md) → [deployment.md](./deployment.md) → [testing.md](./testing.md)。
- **改客户端界面**：[platform.md](./platform.md) → [信息架构](./design/information-architecture.md) → [内容详情](./design/content-detail.md) / [移动端 UI 组件库](./design/mobile-ui-kit.md)。
- **改协议或加密**：先看 [protocol.md](./protocol.md) 与 [security.md](./security.md) 的兼容/检查单，再改 Go、`core-ts` 与 `tests/vectors`，最后同步文档。

## 领域术语

| 术语              | 当前含义                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| 服务器            | `nectod`；对应用户界面中的“服务器”，不是只做 LAN 设备的 NAS 概念                                 |
| 共享组            | 由服务器管理成员的设备网络；每设备至多一个、每服务器一个                                         |
| 本地组            | 恰好两台设备的局域网组；每设备可多个、不经过服务器                                               |
| item              | 用户一次复制/发送的逻辑内容，主键 `(origin_device, origin_id)`                                   |
| copy              | 某个 item 在一个组里的加密信封或文件传输，有独立的组内消息/序列/传输标识                         |
| epoch             | 组密钥版本；共享组可轮换，本地组恒为 1                                                           |
| ItemState         | item 级 pin/unpin/delete（read 预留），不是单 copy 状态                                          |
| delivery          | 收件人级应用结果；区别于队列接收（EnvelopeAck）与取件（DeliveredAck）                            |
| 文件目标          | `file_targets` 中一个收件人的文件传输状态（pending/sending/delivered/rejected/failed/cancelled） |
| CAS               | 按密文哈希寻址的块存储；普通文件投递与文件夹同步的去重/加密 AAD 不同                             |
| store-and-forward | 服务器先保存加密信封/块，再等设备上线补送；不是端到端实时通道                                    |

`acked`、`stored`、`sent`、`delivered` 在不同层有不同含义：文档会明确写出层，不要只按中文“已送达”推断底层状态。

## 文档维护规则

1. **以实现为准**：先核对 Go/TS 代码、测试与向量，再写文档。配置字段存在不等于已经生效；界面文案存在不等于平台已实现。
2. **只写当前实现**：当前实现文档只描述已经落地的行为；待实现设计放在 `proposals/`，路线图放在 README 的待办，不得混入当前设计。
3. **改协议要三处同步**：字段/派生/顺序变动同时改 Go、`core-ts` 与 `tests/vectors`，再更新 [protocol.md](./protocol.md) 与相关专题文档。
4. **平台差异显式化**：桌面 Go、Android、管理台、服务器不是同一运行时；涉及文件、剪贴板富格式、文件夹同步、通知时写清平台边界。
5. **文档不替代测试**：安全/存储/状态机的不变量应同时有回归测试；新增持久字段要更新 [storage.md](./storage.md) 的迁移/清理说明。
6. **界面事实以设计文档为准**：`design/` 只保留当前 UI 规范；实施过程记录不进入当前文档。
