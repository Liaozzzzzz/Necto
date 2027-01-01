# Necto — AI 编码约束

本仓库的 AI 代理与自动生成代码**必须**遵守以下硬约束。详细说明见
[docs/engineering/code-quality.md](docs/engineering/code-quality.md)；不要只凭记忆写代码。

## 必读

- [代码质量规范](docs/engineering/code-quality.md) — Prettier / ESLint / commitlint / husky / 目录 / 验证命令
- [桌面端项目结构](docs/design/desktop-structure.md)
- [移动端 UI 组件库](docs/design/mobile-ui-kit.md)
- [内容详情](docs/design/content-detail.md)
- [信息架构](docs/design/information-architecture.md)

## 硬性规则

1. **工具链**：根目录已接入 Prettier、ESLint（web 用 `configs/eslint.web.mjs`，RN 用 `apps/mobile/.eslintrc.js`）、commitlint、husky、lint-staged。不要删除、绕过或用 `--no-verify`。
2. **格式**：只通过 `pnpm format` / `pnpm format:check` 处理格式；Prettier 配置在根 `.prettierrc.cjs`。不要手写与 Prettier 冲突的格式，也不要新增未用的 ignore。
3. **lint 必须 0 error / 0 warning**：`pnpm lint`。需要 suppress 时仅用最小范围（`eslint-disable-next-line`）并写明原因。
4. **目录结构**：
   - 公共组件 `src/components/<kebab-case>/index.tsx`；页面私有组件 `src/pages/<page>/components/<component>/index.tsx`；页面入口 `src/pages/<page>/index.tsx`（含 test）。
   - admin 公共组件从 `@/components` 导入，`src/styles/ui.ts` 放 class recipe，`src/lib/` 放纯函数/API。
   - desktop / admin 跨目录统一用 `@/` 别名（同目录相对引用可用）；mobile 沿用参考项目习惯：同一模块内部可用 `./` / `../` 引用，跨模块用 `@/`。
   - 严禁新代码继续往页面文件里堆通用组件或把页面私有组件放全局。
5. **类型**：TypeScript strict；禁止新增 `any`，优先 `unknown` / 泛型；类型导入用 `import type`；不留未使用变量/导入。
6. **React**：遵守 Rules of Hooks（`react-hooks/rules-of-hooks` warnings/errors 必须清零）；不要依赖未声明的变量，副作用依赖必须完整或说明 `eslint-disable-next-line` 的原因。
7. **提交**：Conventional Commits，只允许 `feat|fix|docs|style|refactor|perf|test|chore|revert|build`；husky 会跑 lint-staged 和 commitlint。仅在用户明确要求时 commit。
8. **验证**（交付前必须跑，不要把警告留给用户）：
   - 改 admin / desktop：`pnpm lint:web && pnpm format:check && pnpm typecheck:admin && pnpm typecheck:desktop`，并跑对应 `pnpm test:admin` / `pnpm test:desktop`；必要时 `pnpm build:admin` / `pnpm build:desktop`。
   - 改 mobile：`cd apps/mobile && npm run lint && npm run typecheck && npm test -- --runInBand`。
   - 改共享/core：`pnpm typecheck:core-ts && pnpm test:core-ts` 及相关端全部验证。
9. **不破坏既有约定**：不删除测试、不跳过 UI/协议/安全文档中已有的设计约束；新增依赖/规则要同时更新 `docs/engineering/code-quality.md`。
10. **阅读相关设计文档后再改**：桌面见 `docs/design/desktop-structure.md`，移动端见 `docs/design/mobile-ui-kit.md`，内容详情见 `docs/design/content-detail.md`。

更完整的要求和示例见 [docs/engineering/code-quality.md](docs/engineering/code-quality.md)。
