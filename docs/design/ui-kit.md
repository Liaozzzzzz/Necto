# 桌面端基础组件（Ant Design 对齐）

> 代码位于 `apps/desktop/frontend/src/components/<component>/`（页面局部组件在 `pages/<page>/components/`），交互对齐 Ant Design 的
> [Button](https://ant.design/components/button-cn)、[Input](https://ant.design/components/input-cn)、
> [Checkbox](https://ant.design/components/checkbox-cn)、[Switch](https://ant.design/components/switch-cn)、
> [Tooltip](https://ant.design/components/tooltip-cn) 的状态模型，视觉使用 Necto Design Tokens。

## 通用规则

1. 只用 token：颜色 `--n-color-*`、字号 `text-caption/body/…`、间距 `--n-space-*`、圆角 `--n-radius-*`、动效 `--n-motion-*`。
2. 每个交互控件都要覆盖 **default / hover / focus-visible / active / disabled / loading** 六种状态。
3. 动画时长 100–300ms；缓动使用 `--n-motion-ease-out` 或 `ease-out`；全局
   `prefers-reduced-motion` 规则会把 duration 压到 0.01ms。
4. 所有交互元素保留原生语义（`button` / `input` / `role="switch"`），
   `aria-*`、键盘操作、焦点环不能用手写 `onClick` 抹掉。
5. 不用 emoji 当图标；统一用 `<Icon name="…" size={…} />`（24 viewBox，1.8 描边，currentColor）。
6. 动画不驱动 layout（只动 `transform`、`opacity`、颜色、阴影），不做宽度/高度过渡。

## Button

`components/button/index.tsx`

| 属性       | 取值                                    | 说明                                                |
| ---------- | --------------------------------------- | --------------------------------------------------- |
| `variant`  | `primary` / `default` / `text` / `link` | 对应 Ant `type`                                     |
| `size`     | `sm` (32) / `md` (36) / `lg` (44)       | 高度与 padding 走统一刻度                           |
| `danger`   | boolean                                 | 危险操作（实心红 / 红字 / 红边）                    |
| `loading`  | boolean                                 | 显示旋转 spinner、设置 `aria-busy`、禁用点击        |
| `icon`     | `IconName`                              | 前置图标；`loading` 时自动换成 spinner              |
| `iconOnly` | boolean                                 | 方形纯图标按钮；用 `aria-label` 或 `title` 提供名称 |
| `align`    | `center` / `start`                      | 菜单项等满宽按钮使用 `align="start"`                |
| `block`    | boolean                                 | 满宽按钮（`w-full`）                                |

状态与动画：150ms 颜色过渡；`active` 时 `scale(0.97)`；hover 提升背景/边框；
`focus-visible` 2px `--n-color-border-focus` ring；disabled 统一 40% 透明度；
loading 保留按钮宽度并阻止重复提交。旧代码的 `buttonPrimary/Secondary/Ghost`
也改为由同一 `buttonClassName()` 产生，避免两套样式。

## Card / Divider / Tag

- `Card` 统一卡片边框、圆角、阴影与 header/body/footer 内边距。`title`、`description`、`eyebrow`、`extra` 组成头部，`footer`、`actions` 位于正文下方；页面不再重复拼 `section + panel`，也不自己给头部加下边框。
- `Divider` 统一分隔线及其留白；水平默认 `my-6`，列表行之间使用 `spacing="small"`，垂直分隔使用 `type="vertical"`。
- `Tag` 统一状态、分类和数量徽标；通过 `tone`、`size`、`variant`、`dot`、`shape` 选择语义，不在页面里重复拼 `rounded-full` 颜色和字号。纯数字计数使用 `shape="circle"` 保持圆形尺寸。

```tsx
import { Button, Card, Divider, Tag } from '@/components';

<Card
  eyebrow="THIS DEVICE"
  title="MacBookPro"
  extra={<Button variant="text" icon="info" iconOnly aria-label="更多信息" />}
>
  <Tag tone="success" dot>
    运行中
  </Tag>
  <Divider spacing="small" />
</Card>;
```

## Empty

`components/empty/index.tsx` 参照 Ant Design `Empty` 的属性模型：

| 属性           | 说明                                                                     |
| -------------- | ------------------------------------------------------------------------ |
| `illustration` | 内置插画：`inbox` / `content` / `devices` / `search` / `folder` / `link` |
| `image`        | 自定义插画，优先于 `illustration`；传 `false` 可隐藏                     |
| `imageStyle`   | 插画容器样式                                                             |
| `description`  | Ant 的说明区；这里也提供可选的 `title` 用于需要独立标题的页面空态        |
| `children`     | 主操作区，通常是 `Button`                                                |
| 其余           | 透传原生 `div` 属性，可用 `className` 调整容器宽度                       |

空态使用紧凑的插画和文案间距；页面级空态必须使用 `Empty`，不要再自行拼图标底板、居中文字或重置操作。

## Input

`components/input/index.tsx`

| 属性                     | 说明                                                   |
| ------------------------ | ------------------------------------------------------ |
| `size`                   | `sm` 32 / `md` 36 / `lg` 44                            |
| `status`                 | `error` / `warning` → 边框与聚焦环变色，`aria-invalid` |
| `prefix` / `suffix`      | 左右插槽（图标、单位、快捷键提示）                     |
| `allowClear` + `onClear` | 有值时显示清除按钮；清除后焦点回到输入框               |
| 其余                     | 透传全部原生 `input` 属性                              |

焦点时整个 wrapper 出现 2px ring + 边框变色并有 150ms 过渡；点击清除按钮不会
抢走 input 的焦点（`onMouseDown` preventDefault）；disabled 由 wrapper 统一管理。

## Checkbox

`components/checkbox/index.tsx`

- 16px 方形图标、4px 圆角，对齐 Ant Design Checkbox；
- 真实 `<input type="checkbox">`（sr-only）保留表单语义、键盘与读屏；
- `indeterminate` 支持（DOM `indeterminate` 属性）；
- 150ms：勾选时 check 图标从 50% 缩放到 100%，背景/边框过渡；
- `peer-focus-visible` 焦点环、disabled 无 pointer events、支持 `aria-label`。

## Switch（升级）

`components/switch/index.tsx`

- 原生 `button role="switch" aria-checked`；支持 `size`（sm/md）与 `loading`；
- 200ms 轨道颜色过渡 + 200ms knob 位移，缓动 `cubic-bezier(0.22,0.61,0.36,1)`；
- 按下 `active:scale-[0.97]`，focus-visible ring，loading 时禁用并显示 spinner。

## Select

`components/select/index.tsx` 基于 Headless UI Listbox：

- 键盘导航（↑↓ / Home / End / Enter / Esc / typeahead）与 ARIA 由 Listbox 提供；
- 打开时 chevron 200ms 旋转；选项面板 150ms scale+fade，从 top 原点展开；
- 选中项带圆形 check；点击外部关闭由 Headless UI 处理；
- 外观全部走 token（48px 弹层圆角为 `rounded-[12px]`、`shadow-float`）。

## Modal / Dialog / Drawer

`components/modal/index.tsx`

- 居中对话框：遮罩 `fade-in` 160ms，面板 `dialog-in` 200ms
  （`translateY(8px) → 0`, `scale(0.97 → 1)`，同一 ease-out）；
- 右侧抽屉：`drawer-in` 220ms（`translateX(24px) → 0` + opacity）；
- 打开时焦点移入并循环 Tab、Esc 关闭、滚动锁定、关闭后焦点归还原触发元素；
- 嵌套对话框使用 modal stack，只有最顶层响应 Esc；`aria-modal` / aria-labelledby 齐全；
- reduced motion 下所有动画时长自动压到 0.01ms。

`ConfirmModal` / `AlertModal` 的操作按钮已经改用 `<Button>`（loading 时禁用），
危险态由 `danger` 属性负责，不再手拼 class。

## Tooltip

`components/tooltip/index.tsx`

- hover 100ms 后显示、离开 100ms 后隐藏（Ant 默认延迟）；
- 键盘 focus 立即显示；Esc 立即关闭；滚动/缩放自动关闭；
- 通过 `createPortal` 渲染到 body，`position: fixed` + 四向定位；`role="tooltip"`；
- 把 `aria-describedby` 挂回触发元素，打开/关闭时自动添加/移除；
- 160ms fade-in，`pointer-events: none` 不影响 hover 离开；
- 详情头部工具栏的置顶/删除按钮不挂 Tooltip，只保留 `aria-label`（hover 不再出现顶部深色浮层）。

## 使用约定

```tsx
import { Button, Card, Checkbox, Divider, Empty, Input, Switch, Tag, Tooltip } from "@/components";

<Button variant="primary" loading={saving} icon="check" onClick={save}>保存</Button>
<Input aria-label="设备名称" value={name} onChange={(e) => set(name)} allowClear onClear={() => set("")} />
<Checkbox checked={onlyPinned} onChange={(e) => setOnlyPinned(e.target.checked)}>仅看置顶</Checkbox>
<Switch checked={on} onChange={setOn} label="自动同步" loading={saving} />
<Tooltip title="帮助说明"><Button variant="text">?</Button></Tooltip>
```

已有页面里遗留的 `buttonPrimary` 等 class 字符串继续可用（同一 token 与状态样式），
新代码一律使用组件。需要新的状态/尺寸时改组件 props，不在页面重新拼 class。
