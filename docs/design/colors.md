# 桌面端色彩规范（Color）

> 完整 CSS 变量清单与跨端规范见 [design-tokens.md](design-tokens.md)。

> 适用 `apps/desktop/frontend`。参考 [Ant Design 色彩 token](https://ant.design/docs/react/customize-theme-cn)
> 的语义层级：`colorText` / `colorTextSecondary` / `colorTextTertiary` / `colorTextQuaternary`
> （默认 light 为 88% / 65% / 45% / 25% 黑）。
> Necto 有 6 套暖色主题，**不照搬 Ant 的黑色透明度**，而是为每套主题提供实色 token；
> 所有正文级文本在 `--n-paper` 上对比度 ≥ 4.5:1。

## 文本色彩分层（四级）

| 层级          | Tailwind        | 变量           | 用途                                                                    |
| ------------- | --------------- | -------------- | ----------------------------------------------------------------------- |
| 一级 / 主文本 | `text-ink`      | `--n-ink`      | 页面与区块标题、**基础信息等字段的值**、关键名称、需要最先读到的文字    |
| 二级 / 正文   | `text-ink-soft` | `--n-ink-soft` | 段落、列表标题、描述性正文、菜单位文本                                  |
| 三级 / 辅助   | `text-muted`    | `--n-muted`    | 说明文字、次要标签、导航辅助、脚注                                      |
| 四级 / 最弱   | `text-faint`    | `--n-faint`    | **字段 label**、时间、元信息、占位提示、弱化说明（仍有 ≥ 4.5:1 对比度） |

对比度（针对 `--n-paper`，6 套主题的最小值）：

| Token           | 最小对比度 | 结论                     |
| --------------- | ---------- | ------------------------ |
| `text-ink`      | 13.96:1    | AAA                      |
| `text-ink-soft` | 7.76:1     | AAA                      |
| `text-muted`    | 5.06:1     | AA                       |
| `text-faint`    | 4.52:1     | AA（可安全用作最小正文） |

规则：

- **不要用 `opacity` 制造更浅的文字**：会直接拉低对比度；始终使用对应层的实色 token。
- 层级靠 **颜色 + 字号 + 字重** 共同区分，不靠「再多一个灰色」。
- 标题和重点值用 `text-ink`，正文默认 `text-ink-soft`；**不要把一个字段的值也写成 `text-ink-soft`**，否则会和 label 难区分。
- 只允许把语义色（moss / gold / danger / info / vermilion）用于状态、强调和可点击主文字，不用作普通文字色。

## 上下结构（label / value）的写法

基础信息、只读数据位置等 `dt + dd` 纵向字段，按 Ant Descriptions 的层级关系处理：

```tsx
<dt className="text-caption font-medium text-faint">{label}</dt>
<dd className="mt-0.5 text-body text-ink">{value}</dd>
```

- **label**：`text-caption` 12px + `text-faint` + 可选 `font-medium`（弱）
- **value**：`text-body` 14px + `text-ink`（强）
- 两级至少在 **字号（12 vs 14）和颜色（faint vs ink）** 上都有差异，不能只靠颜色轻度区分；不得出现「label 和 value 都是 gray」。
- `label` 不需要额外大写变换；中文保持原样；英文 label 可使用 `tracking-[0.16em] uppercase` 仅用于分区标题，不用于字段 label。
- 行内横向的 label / value 同样保持 `text-muted` + `text-ink` 的强弱关系，如保留策略设置里的两列。

## 语义色

| 语义          | 前景                                   | 浅底                | 用途                         |
| ------------- | -------------------------------------- | ------------------- | ---------------------------- |
| 主强调        | `text-vermilion-dark` / `bg-vermilion` | `bg-vermilion-soft` | 可点击操作、当前选中、accent |
| 成功 / 送达   | `text-moss`                            | `bg-moss-soft`      | 已送达 / 已接收              |
| 进行中 / 等待 | `text-gold`                            | `bg-gold-soft`      | 发送中 / 待发送 / 警告       |
| 危险 / 失败   | `text-danger`                          | `bg-danger-soft`    | 失败、拒绝、删除、敏感       |
| 信息          | `text-info`                            | `bg-info-soft`      | 接收、信息提示               |

- 状态一律使用「`xxx-soft` 背景 + 同色系 `text-xxx`」的成对组合；不要让状态只靠颜色，仍要搭配文字标签。
- 页面表面：`bg-paper`（页面底）/ `bg-paper-raised`（卡片）/ `bg-paper-deep`（表头、轨道、hover）。
- 边框：`border-line`（默认）/ `border-line-strong`（悬停/强调）；不要新造边框灰色。
- 不允许使用任意 hex 或 `text-[#...]` 内联颜色。

## 已应用的修正

- `ContentDetailMeta`（内容详情的「基础信息」）：label 使用 `text-caption font-medium text-faint`，value 使用 `text-body text-ink`。
- 其余纵向/横向字段同理：`DataLocationSection`、`OverviewPage` 统计字段、`ServerPanel` 只读字段的 value 统一使用 `text-ink`。

## 验收清单

- 基础信息这类上下字段：label 弱一档、value 用 `text-ink`，肉眼可区分且对比度 ≥ 4.5:1。
- 所有文本对比度达到 WCAG AA；不使用 opacity 淡化文本。
- 语义色只表达状态/强调，正文保持中性 ink 色阶。
- 新增颜色从主题 token 取，不写任意 hex。
