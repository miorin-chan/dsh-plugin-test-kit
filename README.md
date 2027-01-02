# @miorin/dsh-plugin-test-kit

Zero-runtime-dependency unit-test fixtures, `client.js` module-loader harness,
and Cordis/slot/locale/form stand-ins for DeepSeek Harness plugins.

Read [DESIGN.md](DESIGN.md) for boundaries, runtime/type isolation invariants, and success criteria.
For Chinese documentation, see [README.zh.md](README.zh.md).

## Install

Add as a development dependency (never bundle it into plugin artifacts):

```sh
pnpm add -D @miorin/dsh-plugin-test-kit
```

`react`, `react-dom`, and `jsdom` are optional peer dependencies.
Host-only plugin tests can import `createTestContext`, `createObservableSource`, `createMemoryStorage`,
and `assertEightLocaleParity` without installing DOM or React packages.
The `@miorin/dsh-plugin-test-kit/command-test` subpath loads the consumer project's installed
`@deepseek-ai/dsh-client-commands`, `@deepseek-ai/dsh-client-ui-commands`, `@deepseek-ai/dsh-client-input-trigger`,
and React packages on demand.

## Quick Start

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

test('settings toggle updates configForm and cleans up on dispose', async t => {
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

## API Overview

| Helper | Purpose |
| --- | --- |
| `loadClientBundle(urlOrPath, options?)` | Evaluates `client.js` via `vm.Script`, captures/restores `window.__ModuleLoader__`, resolves React lazily so non-React bundles need no `react` dependency, supports package-local `require.async` chunks (`chunks`, `requiredAsyncModules`, `loadedChunks`), blocks leaked `@miorin/*` and unlisted externals, and binds React helpers to the consumer's React instance. |
| `installDomEnvironment(options?)` | Installs an isolated `JSDOM` environment on `globalThis` via property descriptors (safe for Node 22+ `navigator`), adds `localStorage` and `ResizeObserver`/`matchMedia`/`CSS` shims, and returns `restore()`. |
| `createTestContext(options?)` | Creates a structural Cordis `Context` with pre-wired `locale`, `slots`, and `configForms`, LIFO disposal (`disposeSync` / `dispose`), async `effect` settlement, guarded `provide()` disposers, reactive `inject()` returning a callable `{ dispose() }` handle, and `assertClean()`. |
| `createTestSlotRegistry(options?)` | Structural `SlotRegistry` with `priority`/`order` sorting, separate `registerFactory(options, component)` definitions (`factory()`, `factorySize`), deferred `declareSlot`/`undeclareSlot`, stable `entries()`, and versioned `subscribe()`. |
| `createTestLocaleRuntime(options?)` | Structural `LocaleRuntime` with stable `bind(ns)` functions, revision tracking, `en` fallback, and idempotent registration cleanup. |
| `assertEightLocaleParity(dicts, options?)` | Validates that all eight DSH locales (`en zh ja de es fr pt ru`) share identical keys, non-blank strings, and matching `{placeholder}` tokens. |
| `createTestConfigForm(initial?, options?)` | Structural `ConfigForm<T>` with `set`/`unset`/`mutate`, write recording, read-only/rejection toggles, and snapshot publishing. |
| `createTestConfigForms(initial?, options?)` | Registry stand-in for `ctx.configForms`. |
| `createTestPrimitives(react, overrides?)` | Lightweight stand-ins for `@deepseek-ai/dsh-client-ui-primitives` with cached `Proxy` fallbacks for `Icon*`, `use*`, and PascalCase exports. |
| `createSlotElement(entry, options?)` | Renders a slot entry in real React, binding `options.inject().hooks` to `use<Name>` hooks and refreshing `t` on locale revision changes. |
| `createDomRootManager(options?)` | Manages `react-dom/client` roots inside JSDOM with sync/async `mount`, `mountSlot`, and `unmountAll`. |
| `createObservableSource(initial)` | Minimal `useSyncExternalStore`-compatible mutable source with `Object.is` deduping. |
| `createMemoryStorage(initial?, options?)` | In-memory `Storage` with read/write fault injection and mutation callbacks. |
| `createCommandTest(options?)` (`@miorin/dsh-plugin-test-kit/command-test`) | Headless slash-command harness resolving matching DSH client command packages from `options.resolveFrom`, `DSH_COMMAND_TEST_ROOT`, or `process.cwd()` without a DSH process, DOM, or global `window`; checks `errors` on `dispose()`. |

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm pack --dry-run
```
