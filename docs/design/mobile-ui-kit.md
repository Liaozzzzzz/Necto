# 移动端 UI 组件库规范

> 适用版本：`0.1.0-dev.1`。本文描述当前组件的公共约定。

移动端组件按 [Ant Design Mobile](https://mobile.ant.design/components) 的粒度组织：
页面只负责组合业务内容，按钮、表单状态、列表行、开关、对话框等基础状态
由 `apps/mobile/src/components` 统一拥有。Necto 保留自己的暖色主题和紧凑字号，
不照搬 Ant 的默认色值与圆角。

## 基础 token

`apps/mobile/src/constants/design.ts` 统一暴露：

- `radius`：控件、卡片和弹窗的圆角。
- `controlHeight`：mini / small / medium / large 四档控件高度。
- `layout`：页面边距、卡片内边距与分区间距。
- `typeScale`：从 10px caption 到 30px page title 的固定文字层级。

输入框、选择器和数字输入的焦点样式统一来自
`apps/mobile/src/styles/effects.ts`。同一类控件不再各自复制一套焦点阴影。

## Button

`Button` 对齐 Ant Design Mobile 的属性模型，同时保留本项目需要的异步按压保护。

| 属性                    | 取值                                                     | 默认值     | 说明                                                          |
| ----------------------- | -------------------------------------------------------- | ---------- | ------------------------------------------------------------- |
| `color`                 | `default` / `primary` / `success` / `warning` / `danger` | `default`  | 语义色                                                        |
| `fill`                  | `solid` / `outline` / `none`                             | `solid`    | 实心、描边、无底色                                            |
| `size`                  | `mini` / `small` / `middle` / `large`                    | `middle`   | 四档尺寸                                                      |
| `shape`                 | `default` / `rounded` / `rectangular`                    | `default`  | 常规圆角、胶囊和直角                                          |
| `block`                 | `boolean`                                                | `false`    | 占满一行                                                      |
| `loading`               | `boolean` / `'auto'`                                     | `false`    | 显示加载态；Promise 按压期间自动等待                          |
| `loadingText`           | `string`                                                 | -          | 加载时替换按钮文字                                            |
| `loadingIcon`           | `ReactNode`                                              | 内置转圈   | 自定义加载图标                                                |
| `icon` / `iconPosition` | `ReactNode` / `left` / `right`                           | - / `left` | 图标位置                                                      |
| `iconOnly`              | `boolean`                                                | `false`    | 只显示图标，用 `label` 或 `accessibilityLabel` 提供可访问名称 |
| `debounceMs`            | `number`                                                 | `0`        | 同一次操作的重复点击保护                                      |

```tsx
<Button label="发送" color="primary" block loadingText="正在发送…" />
<Button
  iconOnly
  color="primary"
  fill="outline"
  shape="rounded"
  label="扫码"
  icon={<Icon name="scan" size={18} />}
/>
```

`variant`、`compact` 和 `loadingLabel` 已移除；分别由 `color/fill`、`size` 和
`loadingText` 取代。

页头返回按钮由 `PageHeader` 内置，页面只控制是否展示并传入返回动作和可访问名，
不再自行拼装 `Button` 或使用 `leading` 插槽：

```tsx
<PageHeader eyebrow="CONTENT · 内容详情" title="内容详情" showBack onBack={goBack} backLabel="返回内容" />
```

内置按钮使用 `size="mini"`（28px）的圆形描边按钮、15px `chevron-left` 和
`strokeWidth={2.2}`，保持与 eyebrow / 紧凑标题同行的紧凑视觉，不随正文操作图标一起放大。

### 按钮层级

1. 同一个操作组只使用一种 `fill`。常规操作组统一用 `solid`，不要再把实心、描边和纯文本按钮放进同一组。
2. 层级通过 `color` 表示：同级的主操作使用 `primary`，破坏性主操作使用 `danger`，其余次操作使用默认的 `default`。
3. `fill="outline"` 只用于图标导航按钮（例如返回、扫码）；`fill="none"` 只用于卡片标题处独立存在的跳转文字链接，不放入常规操作组。
4. 同一组按钮使用相同 `size` 和 `shape`；需要整行主操作时使用 `block`，不要靠局部宽度样式伪装。

## Dialog

`Dialog` 统一遮罩、卡片和操作区。常用骨架通过 `eyebrow`、`title`、`description`
和 `actions` 属性提供；额外内容作为 `children` 放在说明和操作区之间。

```tsx
<Dialog
  visible={visible}
  onRequestClose={close}
  eyebrow="安全验证"
  title="确认操作"
  description="此操作会更新当前设备。"
  actions={
    <>
      <Button label="取消" onPress={close} />
      <Button label="确认" color="primary" onPress={confirm} />
    </>
  }
/>
```

确认、SAS、配对请求、剪贴板同步和二维码弹窗都使用这一入口。

## 其余通用组件

| 场景                     | 复用组件                                                                       | 说明                                                                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 分组卡片                 | `Card`                                                                         | 已有圆角、边框、内边距和卡片间距；`eyebrow` / `title` / `description` / `extra` 对应 Ant Design Card 头部，`footer` / `actions` 位于正文下方。头部下边框由 Card 自己负责并铺满卡片，正文里的列表行分隔使用 `Divider`（列表用 `spacing="small"`）；标题和正文分别保留内边距。 |
| 设置项、状态项、最近记录 | `List` / `ListItem`                                                            | 统一行高、说明文字、分隔线、按压反馈和可访问角色                                                                                                                                                                                                                             |
| 开关                     | `Switch`                                                                       | 统一为带状态轨道和可访问 `switch` 角色                                                                                                                                                                                                                                       |
| 勾选行                   | `Checkbox`                                                                     | 16px 方形图标、4px 圆角；支持半选态、整行可点击、自定义内容与禁用态                                                                                                                                                                                                          |
| 状态或分类标记           | `Tag`                                                                          | 使用 `tone` / `size` / `variant` / `dot` / `shape`，纯数字计数用 `shape="circle"`；不新建局部徽章样式                                                                                                                                                                        |
| 方向 / 状态              | `DirectionTag` / `StatusBadge`                                                 | 内容列表把方向放进第二行元信息，不再使用方向胶囊；详情和任务行仍共用 `DirectionTag` 与状态词汇，不直接拼标签样式                                                                                                                                                             |
| 图标                     | `Icon`                                                                         | 所有图标由 [icons](../../apps/mobile/src/components/icons/index.tsx) 统一定义，使用 `name` / `size` / `color` / `active`                                                                                                                                                     |
| 页头与滚动容器           | `PageHeader` / `PageScroll`                                                    | 统一标题层级、吸顶折叠和底部固定操作区                                                                                                                                                                                                                                       |
| 侧滑操作                 | `SwipeAction`                                                                  | 原生左滑、上图标下文字；操作区随行位移跟手露出，一次只展开一行，控制操作区宽度                                                                                                                                                                                               |
| 空态 / 错误 / Toast      | `Empty` / `Alert` / `ToastProvider`                                            | `Empty` 使用 `illustration` 内置插画；不自行复制空态、错误条和 Toast 样式                                                                                                                                                                                                    |
| 专用弹窗                 | `ClipboardSyncDialog` / `SasDialog` / `PairRequestDialog` / `ConfirmDialog`    | 基于 `Dialog` 封装业务内容与操作按钮，不重复遮罩逻辑                                                                                                                                                                                                                         |
| 传输进度                 | `TransferProgressStrip` / `ShareProgressBanner` / `IncomingFileProgressBanner` | 发送/接收进度与取消；操作按目标状态裁剪                                                                                                                                                                                                                                      |
| 输入控件                 | `Input` / `InputNumber` / `Picker` / `Checkbox` / `Switch`                     | 统一焦点样式、可访问角色与控件高度；多选项使用底部弹出的 Picker（取消 / 确定），Picker 的触发区只承接调用方文本和箭头，不画输入框样式；开关使用 Switch                                                                                                                       |

## 全局配对提示

配对请求、邀请方 SAS、加入方 SAS（含页面发起配对时的确认）统一由
`PairingPromptsProvider` 在 `Layout` 顶层渲染，页面通过 `usePairingPrompts()`
发起加入方提示并读取邀请方 SAS 的确认状态。弹窗不随页面切换或卸载消失，不要在
页面内再挂一份 `SasDialog` / `PairRequestDialog`。

## 使用约定

1. 交互控件先查 `@/components`，不要为同一种状态再写一套 `Pressable` 样式。
2. 文字优先使用 `ui.body`、`ui.footnote`、`ui.sectionTitle` 或 `typeScale` 中已有的层级。
3. 一段连续的可点击项放在 `List` 中；独立卡片使用 `Card`，不要自己拼圆角、边框、阴影或内边距。
4. 弹窗必须复用 `Dialog`，操作按钮使用 `Button`，不要复制遮罩和底部按钮样式。
5. 设置页的编辑弹窗统一走 `pages/settings/components/setting-edit-dialog`；数量字段由 `QuantityEditDialog` 复用该壳，设备名称等单项编辑也直接复用它。
6. 样式只写业务特有布局；颜色继续从 `C` 读取，保证六套主题可切换（`PALETTES` / `THEME_OPTIONS`）。
7. 图标统一写成 `<Icon name="…" />`；不要在页面里内联 `<Svg>`，也不要用字符或 emoji 占位。设备平台图标通过 `deviceIconName(platform)` 映射。

## 维护约定

- 新增通用状态先查 `@/components`；若只是单页业务布局，不要为了“统一”抽象成全局组件。
- 组件 API 变动时同步页面、测试与本文的属性表；不要把改名/删除过程写回规范。
- 主题切换必须通过 `C` 与 `createThemedStyleSheet`；硬编码颜色会破坏六套主题。

## 组件命名映射（与桌面端/ Ant 对齐）

组件名描述 UI 原语，不用 App 前缀或实现词汇：

| 旧名                               | 新名                             | 参考                      |
| ---------------------------------- | -------------------------------- | ------------------------- |
| `Panel`                            | **`Card`**                       | Ant `Card`                |
| `TextField`                        | **`Input`**                      | Ant `Input`               |
| `NumberInput`                      | **`InputNumber`**                | Ant `InputNumber`         |
| `ErrorBanner`                      | **`Alert`**                      | Ant `Alert`               |
| `EmptyState`                       | **`Empty`**                      | Ant `Empty`               |
| `PageHeading`                      | **`PageHeader`**                 | Ant `PageHeader`          |
| `AppToastProvider` / `useAppToast` | **`ToastProvider` / `useToast`** | Ant Design Mobile `Toast` |

导入仍然统一走 `@/components`（例如 `import { Card, Input, Empty, Alert } from '@/components'`）。
组件 folder 同步为 `components/{card,input,input-number,picker,switch,list,alert,empty,page-header,toast}/`。
