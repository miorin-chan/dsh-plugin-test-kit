# @miorin/dsh-plugin-test-kit

面向 DeepSeek Harness 插件的零运行时依赖单元测试夹具、`client.js` 模块加载器与 Cordis/插槽/本地化/配置表单替身库。

边界、运行时与类型隔离不变量以及成功标准见 [DESIGN.md](DESIGN.md)；英文版说明见 [README.md](README.md)。

## 安装

作为开发依赖安装（不要打包进插件运行产物）：

```sh
pnpm add -D @miorin/dsh-plugin-test-kit
```

`react`、`react-dom` 与 `jsdom` 均为可选 `peerDependencies`。
纯宿主插件单测可直接导入 `createTestContext`、`createObservableSource`、
`createMemoryStorage` 与 `assertEightLocaleParity`，无需安装 React 或 JSDOM。
`@miorin/dsh-plugin-test-kit/command-test` 子路径按需从消费项目解析 `@deepseek-ai/dsh-client-commands`、
`@deepseek-ai/dsh-client-ui-commands`、`@deepseek-ai/dsh-client-input-trigger` 与 React。

## 快速上手

```ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertEightLocaleParity,
  createTestConfigForm,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'

const dom = installDomEnvironment({ fromUrl: import.meta.url })
const bundle = loadClientBundle(new URL('../client.js', import.meta.url), {
  expectedId: '@example/my-dsh-plugin',
})

test('设置开关更新 configForm 并在卸载时清理干净', async t => {
  const form = createTestConfigForm({ enabled: false })
  const ctx = createTestContext()
  ctx.configForms.register('my-dsh-plugin', form)
  bundle.plugin.apply(ctx)

  assertEightLocaleParity(ctx.locale.getNamespace('my-dsh-plugin'))

  const roots = bundle.createRootManager()
  t.after(async () => {
    await roots.unmountAllAsync()
    await ctx.dispose()
    ctx.assertClean([form])
  })

  const view = await roots.mountSlotAsync(ctx.slots.require('plugins.bundle.config'), {
    locale: ctx.locale,
    ownerProps: { view: 'page' },
  })
  await roots.act(async () => {
    view.container.querySelector<HTMLButtonElement>('[role="switch"]')?.click()
  })
  assert.deepEqual(form.setCalls, [['enabled', true]])
})
```

## API 概览

| 辅助函数 | 用途 |
| --- | --- |
| `loadClientBundle(urlOrPath, options?)` | 通过 `vm.Script` 加载 `client.js`，捕获并恢复 `window.__ModuleLoader__`，按需惰性解析 React 以免除纯 DOM 插件的 `react` 依赖，支持包内 `require.async` 懒加载分块（`chunks`、`requiredAsyncModules`、`loadedChunks`），拦截泄漏的 `@miorin/*` 与未授权外部依赖，并绑定消费插件的 React 实例。 |
| `installDomEnvironment(options?)` | 用属性描述符在 `globalThis` 安装隔离 `JSDOM` 环境（兼容 Node 22+ `navigator`），补齐内存 `localStorage` 与 `ResizeObserver`/`matchMedia`/`CSS` 垫片，并返回 `restore()`。 |
| `createTestContext(options?)` | 创建结构化 Cordis `Context`，预置 `locale`、`slots`、`configForms`，支持 LIFO 清理（`disposeSync`/`dispose`）、异步 `effect` 安装与竞态收尾、受 `Object.is` 保护的 `provide()` 清理函数、返回可调用 `.dispose()` 句柄的动态 `inject` 与 `assertClean()`。 |
| `createTestSlotRegistry(options?)` | 结构化 `SlotRegistry`，支持 `priority`/`order` 排序、独立存放的 `registerFactory(options, component)`（含 `factory()` 与 `factorySize`）、延迟 `declareSlot`/`undeclareSlot`、稳定 `entries()` 引用与 `subscribe()`。 |
| `createTestLocaleRuntime(options?)` | 结构化 `LocaleRuntime`，保持 `bind(ns)` 引用稳定，追踪 `revision`、`en` 回退与幂等清理。 |
| `assertEightLocaleParity(dicts, options?)` | 校验 DSH 八语（`en zh ja de es fr pt ru`）键集合一致、非空字符串与 `{placeholder}` 占位符集合一致。 |
| `createTestConfigForm(initial?, options?)` | 结构化 `ConfigForm<T>`，支持 `set`/`unset`/`mutate`、写入记录、只读/拒写切换与快照广播。 |
| `createTestConfigForms(initial?, options?)` | `ctx.configForms` 服务替身。 |
| `createTestPrimitives(react, overrides?)` | `@deepseek-ai/dsh-client-ui-primitives` 轻量替身，并通过缓存 `Proxy` 自动生成 `Icon*`、`use*` 与 PascalCase 导出。 |
| `createSlotElement(entry, options?)` | 在真实 React 中渲染插槽条目，将 `options.inject().hooks` 绑定为 `use<Name>` hook 并在语言切换时刷新 `t`。 |
| `createDomRootManager(options?)` | 在 JSDOM 中管理 `react-dom/client` 根节点，提供同步/异步 `mount`、`mountSlot` 与 `unmountAll`。 |
| `createObservableSource(initial)` | 兼容 `useSyncExternalStore` 的可变快照源，使用 `Object.is` 去重。 |
| `createMemoryStorage(initial?, options?)` | 内存版 `Storage`，支持读写故障注入与变更回调。 |
| `createCommandTest(options?)`（`@miorin/dsh-plugin-test-kit/command-test`） | 无头斜杠命令测试夹具，按 `options.resolveFrom`、`DSH_COMMAND_TEST_ROOT` 或 `process.cwd()` 解析消费项目安装的 DSH 客户端命令包，无需 DSH 进程、DOM 或全局 `window`，并在 `dispose()` 时校验未处理诊断。 |

## 开发检查

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm pack --dry-run
```
