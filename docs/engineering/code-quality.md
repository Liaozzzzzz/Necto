# 代码质量规范

> 适用于 PC 桌面前端（`apps/desktop/frontend`）、管理台（`apps/admin`）、React Native app（`apps/mobile`）以及共享 TS 包。后文说的“必须”是对人和 AI 的共同硬约束。

## 工具链

| 工具        | 作用                             | 配置                                                                    |
| ----------- | -------------------------------- | ----------------------------------------------------------------------- |
| Prettier    | 全仓统一格式                     | 根目录 `.prettierrc.cjs`、`.prettierignore`                             |
| ESLint      | Web 与 RN 分别使用对应生态的规则 | `configs/eslint.web.mjs`（admin + desktop）；`apps/mobile/.eslintrc.js` |
| TypeScript  | 严格类型检查                     | 各包 `tsconfig.json`，根脚本 `pnpm typecheck`                           |
| commitlint  | Conventional Commits 校验        | `.commitlintrc.cjs`                                                     |
| husky       | Git hooks                        | `.husky/pre-commit`、`.husky/commit-msg`                                |
| lint-staged | 只校验/修复暂存文件              | `lint-staged.config.mjs`                                                |

### 命令

在仓库根目录：

```sh
pnpm lint                  # web：admin + 桌面前端；mobile：RN
pnpm lint:web              # 管理台 + 桌面前端
pnpm lint:mobile           # 移动端（ESLint 8 + @react-native/eslint-config）
pnpm lint:web:fix          # 自动修复 web 端可修复问题
pnpm lint:mobile:fix       # 自动修复移动端可修复问题
pnpm format                # Prettier 写入
pnpm format:check          # CI 校验
pnpm typecheck             # core-ts + admin + desktop + mobile
```

各端单独执行：

```sh
pnpm --filter @necto/admin run lint
pnpm --filter @necto/desktop-frontend run lint
cd apps/mobile && npm run lint
```

`lint` 脚本带 `--max-warnings=0`：**warning 和 error 都不允许新增**。不要用 `--no-verify` 绕过 husky；也不要为了让检查通过而随意关闭规则。

## ESLint 约定

### Web（admin / desktop）

`configs/eslint.web.mjs` 是唯一共享配置，两个 app 的 `eslint.config.mjs` 只做 re-export：

- `@eslint/js` + `typescript-eslint` 的 recommended 规则
- `eslint-plugin-react`（新 JSX transform 下关闭 `react/react-in-jsx-scope`、关闭 `prop-types`）
- `eslint-plugin-react-hooks` 的经典 Rules of Hooks
- `eslint-plugin-jsx-a11y`（现存可访问性问题按 warning 记录，已全部清零）
- `eslint-plugin-react-refresh`（Vite 的 `only-export-components` 因现有文件同时导出小工具/类型，关闭）
- `eslint-config-prettier` 放最后，格式化交给 Prettier，ESLint 不重复管格式

React Compiler 的实验规则（`react-hooks/set-state-in-effect` 等）暂未启用；启用前需要单独做迁移并评估行为，不要直接开启。

### React Native（mobile）

`apps/mobile/.eslintrc.js` 继承 **`@react-native`**（RN 官方社区配置）与 `prettier`：

- `react/no-unstable-nested-components` 关闭（参考项目同样关闭，页面内联渲染函数是既有写法）
- `no-void` 关闭：`void promise` 是本项目明确的 fire-and-forget 标记
- `no-bitwise` 关闭：协议 / 加密运行时会直接使用位掩码与移位
- `@typescript-eslint/no-shadow` 允许内层使用 `t` 作为翻译函数别名
- `react-native/no-inline-styles` 关闭：少量动态样式（`flex: 1`、`transparent`）保持内联更清楚

新代码不要用 `eslint-disable` 逃规则；确属框架限制时必须写明原因，并使用最小范围的 `eslint-disable-next-line`。

## 目录结构

与参考项目 `app-lot-rn` 对齐：**按角色分目录，按作用域决定位置**；组件目录 kebab-case、组件名 PascalCase。

```text
apps/admin/src/
├── components/
│   ├── index.ts                 # 唯一公共出口
│   ├── app-shell/index.tsx
│   ├── status-badge/  page-header/  empty-state/  inline-error/
│   ├── panel-heading/  audit-table/  page-skeleton/
│   ├── icon/  select/  brand/  confirm-sas-dialog/
├── pages/
│   ├── audit/index.tsx
│   ├── queue/
│   │   ├── index.tsx
│   │   └── components/queue-progress-dialog/index.tsx
│   ├── settings/index.tsx
│   └── login/ index/ overview/ send/ devices/ storage/
├── styles/ui.ts                 # class recipes
├── lib/                         # 纯函数 / api / session / types
└── test/setup.ts

apps/desktop/frontend/src/
├── components/<component>/index.tsx
├── pages/<page>/
│   ├── index.tsx
│   ├── index.test.tsx
│   ├── hooks/                   # 页面私有 hooks
│   ├── components/<component>/index.tsx
│   └── utils/
├── hooks/  i18n/  lib/  test/

apps/mobile/src/
├── components/<component>/index.tsx + styles.ts
├── pages/<page>/index.tsx + styles.ts
│   └── components/<component>/index.tsx
├── hooks/  services/  utils/  styles/  constants/  i18n/
├── types/index.ts
└── App.tsx  Layout.tsx  preferences.tsx
```

规则：

1. 被两个及以上页面复用或与页面无关的组件 -> `src/components/<component>/index.tsx`；只被一个页面使用 -> `pages/<page>/components/<component>/index.tsx`。
2. 页面入口统一是 `pages/<page>/index.tsx`（admin 已从 `AuditPage.tsx` 等迁入文件夹）；测试同目录 `index.test.tsx`。
3. 有 class recipe / 样式映射时放同目录 `styles.ts`；跨页面工具放 `src/utils` 或 `src/lib`，hooks 放 `src/hooks`。
4. admin、desktop 跨目录统一使用 `@/` 路径别名（tsconfig `paths` + Vite `resolve.alias`），同目录可用相对引用；mobile 沿用参考项目习惯，同一模块内部可用 `./` / `../` 引用，跨模块用 `@/`（该模块已有别名）。
5. admin 的公共组件通过 `@/components` 出口导入；组件内部互相引用不要走 barrel，避免循环依赖。
6. 只迁结构不改行为；移动文件后必须跑对应端 `typecheck` + `lint` + 测试。

## 长列表性能

- 桌面端内容列表使用 `@tanstack/react-virtual`，在 `<main data-scroll-root>` 这个页面滚动容器内只挂载视口附近的记录；不要把它改成每页内部独立滚动。
- 移动端内容列表使用 `components/page-list/index.tsx` 的 `PageList`（基于 RN 内置 `FlatList`）；它通过 `usePageHeaderChrome` 复用 `PageScroll` 的吸顶收起头部，把页面顶部/底部静态区块作为 `beforeList` / `afterList` 放进列表 data cells。不要再在 `ScrollView` 里手动 `map` 长列表，也不要同方向嵌套 `ScrollView` / `FlatList`（会让虚拟化失效）。页面头部用绝对定位 overlay 而不是 `stickyHeaderIndices`：后者会让 Android `ScrollView` 关闭 `removeClippedSubviews`，47 条内容就会明显卡顿。行使用固定高度（`PageList` 的 `itemHeight`），`PageList` 据此提供 `getItemLayout`，否则小窗口的 fling 只会滚动到已测量的尾部 spacer，并出现长时间白屏；`windowSize=7` / `maxToRenderPerBatch=20` / `updateCellsBatchingPeriod=0` 为 OnePlus GM1910 实测值。
- 列表行（包括移动端的滑动操作、缩略图）数量大时，新增内容列表／记录列表应优先复用上述虚拟化能力，避免在页面里直接 `map` 全部记录。

## 提交规范

采用 Conventional Commits，类型仅允许：

`feat` `fix` `docs` `style` `refactor` `perf` `test` `chore` `revert` `build`

示例：

```text
feat(desktop): add color swatch preview
fix(admin): keep session after refresh
refactor(mobile): extract history hooks
```

- `.husky/pre-commit` 执行 `pnpm lint-staged`：暂存区的 TS/TSX 自动 ESLint fix，所有文本文件 Prettier。
- `.husky/commit-msg` 执行 commitlint；提交信息必须符合上面的格式。
- 只有用户明确要求时才提交；提交前保证对应端 lint / format:check / typecheck / test 通过。

## Prettier

根 `.prettierrc.cjs`：2 空格、单引号、120 列、分号、trailingComma all、arrowParens always、LF。
格式化用 `pnpm format` / `pnpm format:check`，不要手动对抗 Prettier。`.prettierignore` 已排除 node_modules、dist、build、移动端原生工程、wails 生成文件、锁文件与字节级测试向量。

## AI 执行清单（必须）

1. **先读约束**：`AGENTS.md`、本文件、相关 `docs/design/*`（桌面结构、移动端 UI、内容详情等）。
2. **按结构放文件**：遵守上面的目录形状；不要继续在页面里堆通用的 `Ui.tsx` 或页面私有组件。
3. **禁止新增 `any`**（确有需要先说明理由）；类型导入用 `import type`；不新增未使用变量。
4. **不绕过检查**：不关闭规则、不删除测试、不 `--no-verify`。确需 suppress 时只允许下一行、带原因。
5. **验证后再交付**：
   - 改 web/admin：`pnpm lint:web`、`pnpm format:check`、`pnpm typecheck:admin` / `pnpm typecheck:desktop`、`pnpm test:admin` / `pnpm test:desktop`，按需 `pnpm build:admin` / `pnpm build:desktop`。
   - 改 mobile：`cd apps/mobile && npm run lint && npm run typecheck && npm test -- --runInBand`。
   - 改共享行为：相关端全部检查；跨端语义同步。
6. **提交前**：`git diff --check`；仅在用户要求时 commit，提交信息用 Conventional Commits。
7. **不确定时**：以 `package.json` 的脚本和本文件为准；新增工具/规则要同时更新本文件。
