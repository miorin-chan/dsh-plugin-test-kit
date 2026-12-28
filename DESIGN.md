# dsh-plugin-test-kit 设计

本文记录 `@miorin/dsh-plugin-test-kit` 的定位、边界、关键不变量与可观察的成功标准。

## 动机

DeepSeek Harness 插件的客户端构建产物 `client.js` 是浏览器 classic script，
通过 `window.__ModuleLoader__.load({ id, factory })` 注册并从宿主模块表按名取用依赖。
在独立插件仓库中，单元测试此前普遍重复编写同一套夹具：手动拦截 `__ModuleLoader__`、维护假 Cordis `Context`、
`SlotRegistry`、`LocaleRuntime`、`ConfigForm`、`MemoryStorage` 与 `JSDOM` 全局安装/恢复逻辑；
部分测试甚至手写假 React hooks 替身，削弱了对副作用、订阅与真实渲染行为的覆盖。

`@miorin/dsh-plugin-test-kit` 将这些通用测试夹具收束为独立零运行时依赖的开发测试包，
供各独立插件仓库在 `devDependencies` 中使用，同时守住构建产物隔离与单一 React 实例边界。

## 定位与边界

| 提供 | 不提供 |
| --- | --- |
| `loadClientBundle` 同域 `vm.Script` 加载、`__ModuleLoader__` 捕获恢复与运行时 `require` 隔离门禁 | 真实浏览器、CDP 驱动或截图采集（由 `@miorin/dsh-plugin-shots` 负责） |
| `createTestContext`、`createTestSlotRegistry`、`createTestLocaleRuntime`、`createTestConfigForm(s)`、`createObservableSource` | 生产运行代码或宿主补丁；本包不进入插件 `index.js` 或 `client.js` |
| `installDomEnvironment`、`createMemoryStorage`、`createTestPrimitives`、`createSlotElement`、`createDomRootManager` | 手写假 React hooks runner；副作用与订阅始终跑在真实 React 中 |
| `assertEightLocaleParity`、`validateEightLocaleParity` 与 `extractPlaceholders` | 自动翻译、文案生成或 AST 静态扫描 |
| `@miorin/dsh-plugin-test-kit/command-test` 的 `createCommandTest` 无头斜杠命令管线夹具 | 捆绑或声明 `@deepseek-ai/*` 依赖，或回退到测试包自身目录解析宿主模块 |

## 关键不变量

1. **零运行时依赖与类型隔离**：`package.json` 不声明 `dependencies`。
   `react`、`react-dom` 与 `jsdom` 均为可选 `peerDependencies`，
   以便纯宿主插件在不安装 React/JSDOM 的前提下使用 `createTestContext`、
   `createObservableSource` 与 `assertEightLocaleParity`。
   发布类型 `dist/*.d.ts` 不导入也不泄漏 `@deepseek-ai/*`、`react`、`react-dom` 或 `jsdom` 声明。
2. **单一 React 实例与惰性解析**：`loadClientBundle`、
   `createSlotElement` 与 `createDomRootManager` 均通过以消费插件产物路径为锚点的 `createRequire` 解析 `react`、
   `react/jsx-runtime` 与 `react-dom/client`，避免多份 React 实例导致的 `Invalid hook call`。
   `loadClientBundle` 仅在束代码实际 `require` React/JSX/UI 原语或调用方访问 React 辅助方法时才解析它们，
   使无 React 依赖的纯 DOM/CSS 客户端插件也能直接运行。
3. **严格的 `client.js` 模块表门禁与包内懒分块**：`factory(require)` 默认只放行 `react`、
   `react/jsx-runtime`、`react-dom`、`react-dom/client`、
   `@deepseek-ai/dsh-client-ui-primitives`（含 `/client`）以及调用方显式传入的 `modules` / `allowExternal`。
   任何 `@miorin/*` 开发库泄漏（除非显式加入 `allowExternal`）或未列出的外部 `require` 均立即抛错；
   `require.async` 仅加载同目录或 `options.chunks` 显式映射的包内分块，拦截路径越界与分块 `id` 不匹配，
   并缓存分块导出以防重复求值。
4. **同域 `vm.Script` 执行**：使用 `new vm.Script(code, { filename }).runInThisContext()`，
   确保同一份 `client.js` 可在多个用例间反复干净加载，并实时感知 `globalThis` 上的 `fetch` 替身、
   `document` 与 `node:test` 假定时器；执行结束无论成败均恢复先前的 `window` 与 `__ModuleLoader__`。
5. **对称生命周期与安全全局恢复**：`createTestContext` 按 LIFO 顺序释放子作用域、
   事件监听与 `effect`（支持返回 `Promise<EffectDisposer>`，
   早于安装完成释放时立即执行解析出的清理函数并在 `await ctx.dispose()` 中等待收尾），
   `ctx.provide` 返回仅在当前槽位仍指向同一服务值（`Object.is`）时才移除的幂等清理函数，
   `ctx.inject` 在依赖出现与撤回时动态挂卸内层作用域并返回可调用且带 `.dispose()` 自引用的清理函数；
   `ctx.slots.register`、`ctx.slots.registerFactory` 与 `ctx.slots.inject`（含子作用域的 `scope.slots`）
   自动绑定到调用作用域的 `effect` 生命周期，工厂定义与普通插槽条目分开存放（与 DSH `SlotRegistry` 一致，
   `registerFactory` 接收 `(options, component)` 并在重复定义时抛错），
   `locale.register` 仍需显式通过 `ctx.effect` 释放。
   `installDomEnvironment` 通过属性描述符读写替换并恢复 `globalThis`（兼容 Node 22+ 只读 getter `navigator`）。
6. **子路径命令夹具锚定消费项目**：`@miorin/dsh-plugin-test-kit/command-test` 仅从
   `options.resolveFrom ?? process.env.DSH_COMMAND_TEST_ROOT ?? process.cwd()` 解析 `@deepseek-ai/dsh-client-commands`、
   `@deepseek-ai/dsh-client-ui-commands`、
   `@deepseek-ai/dsh-client-input-trigger` 及 React（不回退到 `import.meta.url`），
   校验三者版本一致并通过各包 `window.__ModuleLoader__.load` 工厂加载，
   捕获 `console.error` 诊断并在 `dispose()` 时断言队列已清空；其导出仅使用结构类型，不泄漏宿主或 React 类型声明。

## 成功标准

| 场景 | 可观察结果 |
| --- | --- |
| 模块表泄漏拦截 | `client.js` 运行时请求未内联的 `@miorin/*` 或未白名单的 `@deepseek-ai/*` 模块时，`loadClientBundle` 抛错并指明具体模块名。 |
| 多用例重复加载与环境隔离 | 同一 `client.js` 可多次加载，`globalThis.window` 与 `__ModuleLoader__` 在加载结束后保持原状，且不触发 ESM 缓存复用。 |
| 真实 React 与语言刷新 | `createSlotElement` 绑定 `options.inject().hooks` 为 `use<Name>` 选择器 hook，并在 `locale.setLocale` 切换语言时生成新 `t` 引用使 `React.memo` 组件更新。 |
| 动态注入与泄漏检查 | `createTestContext` 仅在必需服务就绪后执行 `ctx.inject` 回调，服务撤回时逆序清理内层副作用；`assertClean` 在仍有监听、插槽、文案或副作用残留时抛错。 |
| 八语文案一致性 | `assertEightLocaleParity` 放行完整的八语对象，并针对缺语种、多语种、键集偏差、空串与 `{placeholder}` 不匹配分别给出诊断。 |
| 类型声明独立可用 | `dist/*.d.ts` 中不包含 `@deepseek-ai/`、`from 'react'`、`from 'react-dom'` 或 `from 'jsdom'`。 |
| 命令夹具锚定与诊断门禁 | `createCommandTest` 在无 DSH 客户端包目录报出清晰的 `Cannot load @deepseek-ai/dsh-client-commands` 错误，在匹配版本的客户端包下驱动 `edit`、`locale`/`setLocale`、`rows` 与 `execute`，并在存在未清理的 `errors` 诊断时于 `dispose()` 抛错。 |
