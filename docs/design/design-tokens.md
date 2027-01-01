# Necto Design Tokens 规范（CSS Variables）

> 适用：桌面端 `apps/desktop/frontend`、管理端 `apps/admin`、移动端 `apps/mobile`（TS 镜像）。
> 唯一数据源：`packages/web-shared/src/tokens.css`。
> 参考 Ant Design 的 Seed → Map → Alias token 分层与字号/间距/圆角/动效刻度
> （[Ant Design 主题 token](https://ant.design/docs/react/customize-theme-cn)）；
> Necto 保留自己的 6 套暖色主题与 display 字体。

## 1. 命名与分层

所有变量使用统一前缀 `--n-`，形式：

```
--n-<category>-<role>[-<state>]
--n-color-text-secondary     颜色 / 文本 / 二级
--n-font-size-caption        字体 / 字号 / caption
--n-space-4                  间距 / 第 4 档
--n-shadow-md                 阴影 / 中
--n-motion-duration-slow      动效 / 时长 / 慢
```

三层结构（与 Ant 的 Seed → Map → Alias 对应）：

| 层                                  | 位置                                                | 作用                                                                          |
| ----------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------- |
| **1. Theme seed（主题种子）**       | `:root` + `:root[data-theme="…"]`                   | 每套主题的原始色板：`--n-paper`、`--n-ink`、`--n-vermilion` …                 |
| **2. Semantic alias（语义别名）**   | `:root { --n-color-…: var(--n-…); }`                | 所有组件消费的稳定名称。引用种子，因此 **一个 `data-theme` 即可切换所有表面** |
| **3. Foundation scale（基础刻度）** | `:root` 的 font / space / radius / shadow / motion… | 主题无关，跨端数值一致                                                        |

### 硬性规则

1. **组件只使用语义 token**：`--n-color-text`、`--n-color-bg-container`… 不再在组件里写 hex / rgb；不再直接使用 `--n-paper`、`--n-ink`、`--n-vermilion` 这类种子名（保留兼容）。
2. **组件不得在本地重新定义 `--n-*`**。新主题只在 `tokens.css` 增加一个 seed 块；语义别名自动生效。
3. **不要用 opacity 造浅色**；使用 `--n-color-text-*` 四级或 `--n-color-fill-*`。
4. **CSS 变量不能用于媒体查询**；`--n-breakpoint-*` 仅用于 JS/文档（Ant 的 screenXS…XXL）。
5. **字体最小 12px**（`--n-font-size-caption`），见 [typography.md](typography.md)。
6. 文案/状态色用语义色；彩色仅表达状态或主操作，正文保持中性 ink 刻度。

## 2. 主题（Theme）

6 套主题，与移动端 `ThemeName` 完全同名：`pine`（默认，晨光）、`blue`（晴空）、`teal`（薄荷）、`violet`（紫藤）、`cocoa`（可可）、`yuzu`（柚子）。

```html
<html data-theme="teal">
  <!-- 缺省即 pine -->
</html>
```

- 主题只改 seed。语义别名（`--n-color-primary` 等）全部通过 `var(--n-vermilion)` 自动跟随。
- 阴影/发光用 `color-mix(in srgb, var(--n-ink) …)` 由当前主题的 ink 推导，不是固定黑色。
- 对比度底线：每套主题 `--n-color-text` ≥ 13.96:1、`--n-color-text-secondary` ≥ 7.76:1、
  `--n-color-text-tertiary` ≥ 5.06:1、`--n-color-text-quaternary` ≥ 4.52:1（在 `--n-color-bg-page` 上）。
- 新增主题的验收：6 个 seed 色组 + 对比度测试；不得写组件级覆盖。

## 3. 色彩（Color）

### 语义色

| Necto CSS var                         | Ant 对应                          | 说明                                |
| ------------------------------------- | --------------------------------- | ----------------------------------- |
| `--n-color-primary`                   | `colorPrimary`                    | 品牌主色（默认主题=赤陶 vermilion） |
| `--n-color-primary-hover` / `-active` | `colorPrimaryHover/Active`        | 悬停 / 按下                         |
| `--n-color-primary-soft`              | `colorPrimaryBg`                  | 浅色底（tag、selected、提示块）     |
| `--n-color-primary-text`              | `colorPrimaryText`                | 主色文字（比主色更深，便于小字）    |
| `--n-color-success` / `-soft`         | `colorSuccess` / `colorSuccessBg` | 成功、已送达、已接收（moss）        |
| `--n-color-warning` / `-soft`         | `colorWarning` / `colorWarningBg` | 等待、进行中、警告（gold）          |
| `--n-color-error` / `-soft`           | `colorError` / `colorErrorBg`     | 失败、拒绝、删除、敏感（danger）    |
| `--n-color-info` / `-soft`            | `colorInfo` / `colorInfoBg`       | 信息、接收方向（info）              |
| `--n-color-link` / `-hover`           | `colorLink` / `colorLinkHover`    | 链接文字                            |
| `--n-color-*-border`                  | `colorPrimaryBorder` etc.         | 语义浅边框 / 分隔                   |

### 文本四级（AA 以上）

| Necto CSS var                               | Ant 对应                         | 用途                                   |
| ------------------------------------------- | -------------------------------- | -------------------------------------- |
| `--n-color-text` / `--n-color-text-heading` | `colorText` / `colorTextHeading` | 标题、**字段 value**、关键名称         |
| `--n-color-text-secondary`                  | `colorTextSecondary`             | 正文、列表标题、描述                   |
| `--n-color-text-tertiary`                   | `colorTextTertiary`              | 说明、次要标签                         |
| `--n-color-text-quaternary`                 | `colorTextQuaternary`            | **字段 label**、时间、占位、最弱的说明 |
| `--n-color-text-description`                | `colorTextDescription`           | 描述文字（= tertiary）                 |
| `--n-color-text-placeholder`                | `colorTextPlaceholder`           | 输入占位                               |
| `--n-color-text-disabled`                   | `colorTextDisabled`              | 禁用                                   |
| `--n-color-text-inverse`                    | `colorTextLightSolid`            | 深底上的反白文字                       |

### 背景 / 边框 / 填充

| Necto CSS var                                      | Ant 对应                                | 用途                                    |
| -------------------------------------------------- | --------------------------------------- | --------------------------------------- |
| `--n-color-bg-page`                                | `colorBgLayout`                         | 页面底（`bg-paper`）                    |
| `--n-color-bg-container` / `--n-color-bg-elevated` | `colorBgContainer` / `colorBgElevated`  | 卡片、弹层                              |
| `--n-color-bg-sunken`                              | `colorFillAlter`                        | 表头、轨道、 hover 底                   |
| `--n-color-bg-hover` / `--n-color-bg-spotlight`    | `colorBgTextHover` / `colorBgSpotlight` | hover / spotlight                       |
| `--n-color-bg-mask`                                | `colorBgMask`                           | 遮罩（主题 ink、35%）                   |
| `--n-color-border`                                 | `colorBorder`                           | 默认边框                                |
| `--n-color-border-secondary`                       | `colorBorderSecondary`                  | 次级分隔                                |
| `--n-color-border-strong`                          | `colorBorder`（强）                     | hover / 强调边框                        |
| `--n-color-border-focus`                           | `colorPrimaryBorder`                    | focus 外圈                              |
| `--n-color-fill` … `-quaternary`                   | `colorFill` … `colorFillQuaternary`     | 中性填充（轨道、hover、斑马纹、极弱底） |

### 已弃用的低层名字

`--n-paper`、`--n-paper-raised`、`--n-paper-deep`、`--n-ink`、`--n-ink-soft`、`--n-muted`、`--n-faint`、`--n-line`、`--n-line-strong`、`--n-vermilion*`、`--n-gold*`、`--n-moss*`、`--n-danger*`、`--n-info*` 仍存在于 seed 层以兼容 Tailwind bridge；**新代码不要直接使用**。

## 4. 字体（Typography）

完整规则见 [typography.md](typography.md)。

| CSS var                    | 值               | 行高 var                          | 用途                             |
| -------------------------- | ---------------- | --------------------------------- | -------------------------------- |
| `--n-font-size-caption`    | **12px**（底线） | `--n-line-height-caption` 18px    | 表头、徽标、时间、label、eyebrow |
| `--n-font-size-body`       | 14px             | `--n-line-height-body` 22px       | 正文、列表标题、输入、按钮       |
| `--n-font-size-subheading` | 16px             | `--n-line-height-subheading` 24px | 小节标题                         |
| `--n-font-size-title`      | 20px             | `--n-line-height-title` 28px      | 卡片 / 空状态标题                |
| `--n-font-size-heading`    | 24px             | `--n-line-height-heading` 32px    | 面板 / 详情主标题                |
| `--n-font-size-display`    | 30px             | `--n-line-height-display` 38px    | 页面主标题                       |
| `--n-font-size-hero`       | 38px             | `--n-line-height-hero` 46px       | 首屏大标题、SAS 码               |
| `--n-font-size-metric`     | 48px             | `--n-line-height-metric` 56px     | 总览大数字                       |

对应 Ant：`fontSizeSM 12` → caption、`fontSize 14` → body、`fontSizeLG 16` → subheading、`fontSizeXL 20` → title、`fontSizeHeading3/2/1 24/30/38` → heading/display/hero。

- 字重：`--n-font-weight-regular` 400 / `-medium` 500 / `-semibold` 600 / `-bold` 700
- 字距：`--n-letter-spacing-tight` -0.02em / `-tightest` -0.035em / `-normal` 0 / `-caps` 0.16em
- 字族：`--n-font-sans`、`--n-font-display`、`--n-font-mono`（由主题 seed 提供）
- 桌面端 `@theme` 的 `text-caption` … `text-metric` 全部 `var()` 到这些 token；消费侧不写真值。

## 5. 间距（Spacing）

4px 基准，Ant 的 `sizeUnit=4 / sizeStep=4`：

| Token         | px  | Token           | px  |
| ------------- | --- | --------------- | --- |
| `--n-space-0` | 0   | `--n-space-6`   | 24  |
| `--n-space-1` | 4   | `--n-space-8`   | 32  |
| `--n-space-2` | 8   | `--n-space-10`  | 40  |
| `--n-space-3` | 12  | `--n-space-12`  | 48  |
| `--n-space-4` | 16  | `--n-space-16`  | 64  |
| `--n-space-5` | 20  | `--n-size-unit` | 4   |

## 6. 布局（Layout）

| Token                                       | 值                                    | 说明                                          |
| ------------------------------------------- | ------------------------------------- | --------------------------------------------- |
| `--n-layout-sidebar-width`                  | 236px                                 | 侧栏（= `--n-sidebar-width`）                 |
| `--n-layout-sidebar-collapsed-width`        | 72px                                  | 收起侧栏                                      |
| `--n-layout-header-height`                  | 56px                                  | 顶栏                                          |
| `--n-layout-page-gutter`                    | 40px                                  | 页面左右留白                                  |
| `--n-layout-content-max`                    | 1180px                                | 默认内容宽                                    |
| `--n-layout-content-readable`               | 1120px                                | 阅读宽度                                      |
| `--n-layout-content-wide`                   | 1600px                                | 内容页（列表 + 详情）                         |
| `--n-layout-detail-width`                   | 640px                                 | 内联详情列                                    |
| `--n-layout-list-min`                       | 520px                                 | 列表最小宽度                                  |
| `--n-layout-drawer-width`                   | 680px                                 | 窄屏侧抽屉                                    |
| `--n-layout-gap` / `--n-layout-section-gap` | 16 / 24px                             | 栅格 / 分区间距                               |
| `--n-control-height-xs` … `-xl`             | 24 / 32 / 36 / 44 / 48px              | 控件高度（Ant `controlHeight` 家族）          |
| `--n-breakpoint-xs` … `-xxl`                | 480 / 576 / 768 / 992 / 1200 / 1600px | 与 Ant 的 `screenXS…XXL` 一致（仅 JS / 文档） |

## 7. 圆角 / 边框 / 阴影

| Token                                | 值                                      |
| ------------------------------------ | --------------------------------------- |
| `--n-radius-xs` / `-sm` / `-md`      | 4 / 8 / 12px                            |
| `--n-radius-lg` / `-xl` / `-2xl`     | 16 / 20 / 24px                          |
| `--n-radius-pill`                    | 999px                                   |
| `--n-line-width` / `-bold`           | 1 / 2px                                 |
| `--n-shadow-xs`                      | 0 1px 2px（ink 4%）                     |
| `--n-shadow-sm`                      | 0 2px 8px（ink 7%）                     |
| `--n-shadow-md` / `--n-shadow-card`  | 0 1px 2px + 0 12px 32px（ink 4%/5%）    |
| `--n-shadow-lg` / `--n-shadow-float` | 0 24px 60px（ink 22%）                  |
| `--n-shadow-focus`                   | `0 0 0 2px var(--n-color-border-focus)` |
| `--n-blur-sm` / `-md` / `-lg`        | 2 / 8 / 24px                            |

阴影色值全部用 `color-mix(in srgb, var(--n-ink) X%, transparent)`，会随主题 ink 变色，不写死黑色。

## 8. 动效（Motion）

| Token                                         | 值                                                               |
| --------------------------------------------- | ---------------------------------------------------------------- |
| `--n-motion-duration-fast` / `-mid` / `-slow` | 100 / 200 / 300ms                                                |
| `--n-motion-ease-in-out`                      | cubic-bezier(0.645, 0.045, 0.355, 1)（Ant 同款）                 |
| `--n-motion-ease-out` / `-in`                 | cubic-bezier(0.215, 0.61, 0.355, 1) / (0.55, 0.055, 0.675, 0.19) |
| `--n-motion-ease-sharp`                       | cubic-bezier(0.4, 0, 0.2, 1)                                     |

`prefers-reduced-motion: reduce` 时三个 duration 被压到 `0.01ms`。

## 9. 图标（Icon）

| Token                              | 值                            |
| ---------------------------------- | ----------------------------- |
| `--n-icon-size-xs/sm/md/lg/xl/xxl` | 12 / 14 / 16 / 20 / 24 / 32px |
| `--n-icon-stroke-width`            | 1.8                           |

几何规范：24×24 viewBox、圆头圆角连接、`stroke="currentColor"`、`fill="none"`、`aria-hidden`；
颜色继承文字颜色（`--n-color-text-*` / 语义色），尺寸从上面六档选，不再散写 `size={13}`。

## 10. 层级 / 透明度

| Token                  | 值   | 对应           |
| ---------------------- | ---- | -------------- |
| `--n-z-index-base`     | 0    | 基础内容       |
| `--n-z-index-raised`   | 10   | 行内操作       |
| `--n-z-index-sticky`   | 40   | sticky header  |
| `--n-z-index-header`   | 50   | 固定顶栏       |
| `--n-z-index-modal`    | 60   | 抽屉 / 模态    |
| `--n-z-index-popover`  | 120  | 下拉 / popover |
| `--n-z-index-toast`    | 220  | Toast          |
| `--n-opacity-disabled` | 0.4  | disabled       |
| `--n-opacity-muted`    | 0.65 | 弱化           |
| `--n-opacity-loading`  | 0.65 | loading 占位   |

## 11. 多端接入

| 端                                | 接入方式                                                                                                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 桌面端                            | `styles.css` 导入 `@necto/web-shared/tokens.css`，Tailwind `@theme` 只做 `var(--n-…)` 桥接                                                                                                         |
| 管理端                            | 同上，直接消费相同的语义色、字号 token、阴影（默认 pine，可加 `data-theme` 切其他主题）                                                                                                            |
| 移动端（React Native 无 CSS var） | `apps/mobile/src/constants/design.ts` 的 `typeScale` 数值与 `--n-font-size-*` 对齐；`constants/theme.ts` 的 `ThemeName` 与 6 套种子同名。RN 使用 TS 对象做“可执行版的 token”；数值改动用同一份规范 |

---

**验收清单**

- [ ] 组件中无 hex/rgb 字面色、无本地 `--n-*` 定义
- [ ] 用 `data-theme` 切换 6 套主题时，所有表面/文字/阴影自动变化
- [ ] 字号 ≥ 12px、不使用 `text-[Npx]`
- [ ] 间距是 4 的倍数（`--n-space-*`），圆角取 `--n-radius-*`
- [ ] 有交互/状态的元素使用语义色，而不是自造颜色
- [ ] 图标 24×24 / stroke 1.8 / currentColor
- [ ] 所有文本 token 在每套主题的页面底上 ≥ 4.5:1
