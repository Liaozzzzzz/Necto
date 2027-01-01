# 桌面端字体规范（Typography）

> 完整 CSS 变量清单与跨端规范见 [design-tokens.md](design-tokens.md)。

> 适用 `apps/desktop/frontend`。参考 [Ant Design 主题字号 token](https://ant.design/docs/react/customize-theme-cn)：
> `fontSize` 14、`fontSizeSM` 12、`fontSizeLG` 16、`fontSizeXL` 20，
> `fontSizeHeading1–5` 38 / 30 / 24 / 20 / 16，正文行高 1.5714。
> Necto 保留自己的暖色主题与 display 字体，**字号梯级与语义层级对齐 Ant Design**。

## 核心约定

- **最小字号 12px（硬底线）**：任何文字都不小于 `text-caption`；不要再使用 `text-[10px]` 之类的任意值。
- **只用 token，不写像素**：新增或修改 UI 用 `text-caption` / `text-body` / …，不再直接写 `text-[Npx]`。
- **正文基准 14px**：正文、列表标题、输入与按钮默认都是 `text-body`（行高 22px）。
- **层级靠字号 + 字重 + 颜色共同表达**：同一层级的模块必须使用同一个 token，禁止出现 12.5 / 13 / 13.5 这种相邻微差。
- **字号不够时不要缩到 12 以下**：改为缩短文案、允许换行，或调整布局。

## Token 表

在 `apps/desktop/frontend/src/styles.css` 的 `@theme` 中定义，类名即 `text-<token>`：

| Token             | 字号             | 行高 | 推荐字重        | 使用场景                                                |
| ----------------- | ---------------- | ---- | --------------- | ------------------------------------------------------- |
| `text-caption`    | **12px**（最小） | 18px | 400 / 500 / 600 | 表头、徽标、时间戳、字段标签、辅助说明、eyebrow、元信息 |
| `text-body`       | **14px**（基准） | 22px | 400 / 500 / 600 | 正文、列表标题、输入内容、按钮、菜单项、表单标签        |
| `text-subheading` | 16px             | 24px | 600             | 小节标题、紧凑卡片标题、分组标题                        |
| `text-title`      | 20px             | 28px | 600             | 卡片 / 空状态标题、次级面板标题                         |
| `text-heading`    | 24px             | 32px | 600             | 面板 / 详情主标题、对话框标题、大区块标题               |
| `text-display`    | 30px             | 38px | 600 / 700       | 页面主标题（`PageHeader`）、路由级空状态                |
| `text-hero`       | 38px             | 46px | 600 / 700       | 首屏大标题、SAS 配对码等展示性文字                      |
| `text-metric`     | 48px             | 56px | 700             | 仅总览页的大数字指标                                    |

### 字重

- `400` 正文；`500` 紧凑控件、标签、可点击的小操作；`600` 绝大多数标题与按钮；`700` 页面主标题 / 指标数字。
- 一个视图里的字重不要超过 2–3 档；不要用超细/超粗字重表达层级。

### 字族与数字

- 标题与指标使用 `font-display`；正文使用 `font-sans`；代码、路径、ID 使用 `font-mono`。
- 数据、计数、时间戳统一加 `tabular-nums`。
- `code` 的相对字号使用 `max(12px, 0.92em)` 兜底，避免嵌在小字里跌破 12px。

## 场景速查

| 场景                                                 | 使用                                               |
| ---------------------------------------------------- | -------------------------------------------------- |
| 页面主标题（PageHeader）                             | `text-display` 30 / semibold 700                   |
| 详情面板大标题、列表大标题（最近内容）               | `text-heading` 24 / semibold                       |
| 详情内部分组 eyebrow（基础信息、内容预览、投递状态） | `text-caption` 12 / semibold + 字距                |
| 对话框标题 / 空状态标题                              | `text-title` 20（大标题场景可回退 `text-heading`） |
| 小节标题                                             | `text-subheading` 16                               |
| 正文、列表标题、输入、按钮                           | `text-body` 14                                     |
| 表头、徽标、时间、来源、字段标签、hint               | `text-caption` 12                                  |

## 实现方式

`src/styles.css` 的 Tailwind v4 `@theme` 定义：

```css
--text-caption: 12px;
--text-caption--line-height: 18px;
--text-body: 14px;
--text-body--line-height: 22px;
--text-subheading: 16px;
--text-subheading--line-height: 24px;
--text-title: 20px;
--text-title--line-height: 28px;
--text-heading: 24px;
--text-heading--line-height: 32px;
--text-display: 30px;
--text-display--line-height: 38px;
--text-hero: 38px;
--text-hero--line-height: 46px;
--text-metric: 48px;
--text-metric--line-height: 56px;
```

同时 `body` 的基准从 13.5px 改为 `text-body`（14px）。带 `leading-*` 的组件仍然可以覆盖该 token 的默认行高。

### 本次迁移映射

| 原字号                         | 新 token              |
| ------------------------------ | --------------------- |
| 10 / 10.5 / 11 / 11.5 / 12px   | `text-caption` (12px) |
| 12.5 / 13 / 13.5 / 14 / 14.5px | `text-body` (14px)    |
| 18 / 19 / 20px                 | `text-title` (20px)   |
| 21 / 22 / 24px                 | `text-heading` (24px) |
| 26 / 28 / 30px                 | `text-display` (30px) |
| 36px                           | `text-hero` (38px)    |
| 56px                           | `text-metric` (48px)  |

桌面端 `src` 内共替换 331 处字号；目前没有 `text-[Npx]` 形式的字号写法残留，最小字号为 12px。
共享控件（主/次按钮、ghost 按钮、输入框）统一使用 `text-body` 14px。

## 验收清单

- 任意页面搜索 `text-[` 不应再出现字号写法；不得出现 12px 以下字号。
- 新增 UI 使用 token 类名，不新增任意像素字号。
- 同一层级（如所有区块标题、所有表头）使用同一 token。
- 按钮、输入等可交互控件文字不低于 `text-body`。
- `tsc --noEmit`、桌面端测试通过，`vite build` 能正确产出 `text-*` 工具类。
