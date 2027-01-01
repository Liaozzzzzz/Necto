# 桌面端项目结构规范

> 参照移动端 `apps/mobile/src` 的组织方式：**全局组件**放 `src/components/<component>/`，
> **页面私有组件**放 `src/pages/<page>/components/<component>/`，页面入口统一为 `index.tsx`。

## 目录形状

```text
apps/desktop/frontend/src/
├── components/                    # 全局组件（跨页面复用）
│   ├── index.ts                   # 唯一公开出口（barrel）
│   ├── button/
│   │   ├── index.tsx              # Button（命名导出）
│   │   ├── styles.ts              # class recipe / variants
│   │   └── index.test.tsx
│   ├── input/  checkbox/  tooltip/ …
│   ├── select/  switch/           # 基础控件
│   ├── modal/ confirm-modal/ alert-modal/ join-sas-modal/
│   ├── page-header/ sidebar/ app-header/ …
│   └── icon/ …
├── pages/
│   ├── content/
│   │   ├── index.tsx              # ContentPage 入口
│   │   ├── index.test.tsx
│   │   └── components/            # 仅本页面使用的局部组件
│   │       ├── detail-panel/
│   │       │   ├── index.tsx
│   │       │   ├── clipboard.test.tsx
│   │       │   └── file.test.tsx
│   │       ├── content-detail/index.tsx
│   │       ├── clip-preview/index.tsx
│   │       └── task-manager-modal/index.tsx
│   ├── devices/
│   │   ├── index.tsx
│   │   ├── utils/deviceMeta.ts
│   │   └── components/{local-device-card,pair-dialogs,peer-list,server-panel,lan-candidates-notice}/index.tsx
│   ├── settings/
│   │   ├── index.tsx
│   │   ├── draft.ts
│   │   └── components/{appearance-section,clipboard-section,connection-prefs,form-row,…}/index.tsx
│   ├── folders/index.tsx
│   └── overview/index.tsx
├── hooks/                         # 跨页面 hooks
├── i18n/
├── lib/                           # 纯函数 / bridge / format / tasks
└── test/                          # 测试夹具
```

## 全局配对提示

配对请求、双方 SAS 核对（邀请方与加入方）由 `src/pairing-context.tsx` 的
`PairingPromptsProvider` 在 App 顶层统一监听并渲染，页面通过
`usePairingPrompts()` 读取待核对列表和确认状态；不要再把提示状态或
`desktop.pendingPairings()` / `desktop.onPairingJoinSas` 监听放回设备页。

## 放置规则

1. **先看作用域，再看类型**
   - 被 2 个及以上页面使用，或与页面无关（button、dialog、icon…）→ `src/components/<component>/`。
   - 只在一个页面使用 → `src/pages/<page>/components/<component>/`，不允许被其它页面直接 import。
   - 页面自己的纯函数 / 数据映射 → `pages/<page>/utils/`（如 `devices/utils/deviceMeta.ts`）。
   - 页面表单草稿类型（`settings/draft.ts`）留在页面根，不放进 components。
2. **文件夹 kebab-case；组件命名 PascalCase**
   - `ConfirmModal` → `components/confirm-modal/index.tsx`
   - `DetailPanel` → `pages/content/components/detail-panel/index.tsx`
3. **每个组件文件夹**
   - `index.tsx`：组件实现（命名导出，与文件名一致）
   - `styles.ts`：仅当有 class recipe / variant 映射时（如 `button/styles.ts`）
   - `*.test.tsx`：与组件同目录；页面测试放在页面根目录
4. **全局组件出口**
   - 统一用 `@/components` 导入：`import { Button, Tooltip, Icon } from "@/components";`
   - barrel 只做 re-export，不放运行逻辑；组件内部用相对路径互相引用，避免依赖 barrel 造成循环。
5. **依赖方向**
   - `pages → components → hooks/lib/i18n`，不能反向 import。
   - 页面私有组件只依赖全局 `components`、`hooks`、`lib`，不跨页面引用。
   - 数据/类型从 `lib/types.ts` 取；不把 bridge 调用写进全局基础组件。

## 命名映射（参考 Ant Design / 移动端）

组件按“它是什么 UI 原语”命名，不用实现细节或临时称呼：

| 旧名                 | 新名                 | 对齐参考                           |
| -------------------- | -------------------- | ---------------------------------- |
| ModalShell           | **Modal**            | Ant `Modal`                        |
| ConfirmDialog        | **ConfirmModal**     | Ant `Modal.confirm`                |
| MessageDialog        | **AlertModal**       | Ant `Alert` / `Modal`              |
| Toast                | **Message**          | Ant `message`                      |
| NotificationCard     | **Notification**     | Ant `notification`                 |
| NumberInput          | **InputNumber**      | Ant `InputNumber`                  |
| SettingRow           | **FormRow**          | 表单行（对应 `Form.Item` 语义）    |
| DirectionChip        | **DirectionTag**     | Ant `Tag` / 移动端 `direction-tag` |
| ClampedTitle         | **EllipsisText**     | Ant `Typography.Text ellipsis`     |
| TransferProgressDock | **ProgressDock**     | 通用进度浮层                       |
| TopBar               | **AppHeader**        | Ant `Layout.Header` 的应用级命名   |
| Brand                | **Logo**             | 通用 Logo 名称                     |
| ContentDetailPanel   | **DetailPanel**      | 去掉页面上下文里重复的 Content     |
| ClipContentPreview   | **ClipPreview**      | 同上                               |
| TaskManagerDialog    | **TaskManagerModal** | 弹窗统一叫 Modal                   |

`ToastTone`、`ContentDirection` 等领域类型仍保留；“外壳/实现词”（Shell、Chip、Clamped）不出现在组件名里。

## 本次整理结果

- 25 个全局组件全部改为 `<component>/index.tsx` 文件夹结构，新增统一出口
  `src/components/index.ts`；原 `components/ui/{Button,Input,Checkbox,Tooltip}`
  并入 `components/{button,input,checkbox,tooltip}`。
- 页面私有组件迁移到 `pages/<page>/components/`：
  content 4 个、devices 6 个、settings 10 个；`deviceMeta.ts` 收拢到 `devices/utils/`。
- 只被单页使用的 `FormRow`（settings）、`LanCandidatesNotice`（devices）从全局 components 移入对应页面；`JoinSasModal` 因配对提示全局化保留在全局 components。
- 5 个页面入口由 `XxxPage.tsx` 改为 `pages/<page>/index.tsx`（与移动端一致）。
- 相对 import 全部重新计算，`tsc --noEmit` 与桌面端测试保持通过。

## 路径别名

桌面端配置了与移动端一致的 `@` 别名，指向 `src`：

- TypeScript：`baseUrl: "."` + `paths: { "@/*": ["src/*"] }`
- Vite / Vitest：`resolve.alias: { "@": <abs>/src }`
- 所有 `src` 内的相对 import（共 395 处）已改为 `@/…`，如
  `import { Button } from "@/components"`、`import { formatBytes } from "@/lib/format"`。
- 别名只用于 `src` 内部；`vite.config.ts` 等配置文件仍使用相对/裸模块引用。
