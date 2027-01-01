# Necto UI Redesign — Review 01

静态视觉提案，仅用于审核；尚未应用到应用代码。

## 文件

- `review-board.png` — 四屏合集 + 设计方向
- `desktop-devices.png` — 桌面端「设备与连接」
- `desktop-settings-files.png` — 桌面端「设置 / 文件与数据」
- `mobile-devices.png` — 移动端「设备」
- `mobile-settings.png` — 移动端「设置」

## 方向

- 大框架不变：左侧导航、顶部栏、设备页签、移动端底部四栏都保留。
- 说明不常驻：页面标题下不再放解释性段落，用状态、计数、徽标、开关表达。
- 信息用布局支撑：设备卡 + 双列列表；设置页左栏导航 + 右侧内容卡。
- 次要操作收进「…」，主操作留在行尾。
- 统一表面：22px 卡片、细边框、低对比阴影、12 / 14 / 20 / 30 字阶。

## 复现图片

```bash
node build.mjs
```

`review-board.html` 单独用 Chrome headless 在 1920×1740 视口下截图。
