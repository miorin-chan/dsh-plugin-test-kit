import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DSH_LOCALES,
  assertEightLocaleParity,
  createMemoryStorage,
  createObservableSource,
  createTestConfigForm,
  createTestContext,
  createTestSlotRegistry,
  extractPlaceholders,
  installDomEnvironment,
  loadClientBundle,
  validateEightLocaleParity,
} from '../dist/index.js'

import { createCommandTest } from '../dist/command-test.js'

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))

async function withTempBundle<T>(code: string, fn: (bundlePath: string) => T | Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-test-kit-bundle-'))
  const bundlePath = join(dir, 'client.js')
  try {
    await writeFile(bundlePath, code, 'utf8')
    return await fn(bundlePath)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function makeEightLocaleTable(value: string | ((locale: string) => string)): Record<string, Record<string, string>> {
  return Object.fromEntries(DSH_LOCALES.map(locale => [
    locale,
    { greeting: typeof value === 'function' ? value(locale) : value },
  ]))
}

test('loadClientBundle loads classic scripts repeatedly without leaving window globals behind', async () => {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/example-plugin',
      factory(require) {
        const react = require('react');
        const runtime = require('react/jsx-runtime');
        const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
        let loads = (globalThis.__testKitLoadCount || 0) + 1;
        globalThis.__testKitLoadCount = loads;
        return {
          inject: ['locale', 'slots'],
          loads,
          hasReact: typeof react.createElement === 'function',
          hasJsx: typeof runtime.jsx === 'function',
          hasSwitch: typeof primitives.Switch === 'function',
          apply() {},
        };
      },
    });
  `, bundlePath => {
    delete (globalThis as { __testKitLoadCount?: number }).__testKitLoadCount
    const first = loadClientBundle<{ loads: number; hasReact: boolean; hasJsx: boolean; hasSwitch: boolean }>(
      bundlePath,
      { expectedId: '@miorin/example-plugin' },
    )
    const second = loadClientBundle<{ loads: number }>(bundlePath, { expectedId: '@miorin/example-plugin' })
    assert.equal(first.id, '@miorin/example-plugin')
    assert.equal(first.plugin.hasReact, true)
    assert.equal(first.plugin.hasJsx, true)
    assert.equal(first.plugin.hasSwitch, true)
    assert.equal(first.plugin.loads, 1)
    assert.equal(second.plugin.loads, 2)
    assert.deepEqual(first.requiredModules, [
      'react',
      'react/jsx-runtime',
      '@deepseek-ai/dsh-client-ui-primitives',
    ])
    assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'window'), prevDescriptor)
    delete (globalThis as { __testKitLoadCount?: number }).__testKitLoadCount
  })
})

test('loadClientBundle rejects missing loader calls, id mismatches, leaked @miorin/*, and unlisted externals', async () => {
  await withTempBundle('const noop = 1;', bundlePath => {
    assert.throws(() => loadClientBundle(bundlePath), /did not call window\.__ModuleLoader__\.load/)
  })

  await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/actual-id',
      factory() { return { apply() {} }; },
    });
  `, bundlePath => {
    assert.throws(
      () => loadClientBundle(bundlePath, { expectedId: '@miorin/other-id' }),
      /Expected client bundle id "@miorin\/other-id", got "@miorin\/actual-id"/,
    )
  })

  await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/leaked',
      factory(require) {
        require('@miorin/dsh-plugin-knobs-ui');
        return { apply() {} };
      },
    });
  `, bundlePath => {
    assert.throws(
      () => loadClientBundle(bundlePath),
      /Development library "@miorin\/dsh-plugin-knobs-ui" leaked unbundled into client\.js/,
    )
    assert.throws(
      () => loadClientBundle(bundlePath, { modules: { '@miorin/dsh-plugin-knobs-ui': {} } }),
      /Development library "@miorin\/dsh-plugin-knobs-ui" leaked unbundled into client\.js/,
    )
    const allowed = loadClientBundle<{ value: string }>(bundlePath, {
      allowExternal: ['@miorin/dsh-plugin-knobs-ui'],
      modules: { '@miorin/dsh-plugin-knobs-ui': { ok: true } },
    })
    assert.equal(allowed.id, '@miorin/leaked')
  })

  await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/unlisted',
      factory(require) {
        require('@deepseek-ai/dsh-client-store');
        return { apply() {} };
      },
    });
  `, bundlePath => {
    assert.throws(
      () => loadClientBundle(bundlePath),
      /Unexpected runtime require in client\.js: "@deepseek-ai\/dsh-client-store"/,
    )
  })
})

test('loadClientBundle resolves React lazily so non-React bundles work without react installed', async () => {
  await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/non-react',
      factory() {
        return {
          inject: ['locale'],
          apply(ctx) {
            ctx.effect(() => ctx.locale.register('non-react', {
              en: { title: 'Plain' }, zh: { title: '纯' }, ja: { title: '素' }, de: { title: 'Pur' },
              es: { title: 'Puro' }, fr: { title: 'Pur' }, pt: { title: 'Puro' }, ru: { title: 'Чисто' },
            }));
          },
        };
      },
    });
  `, bundlePath => {
    const distUrl = pathToFileURL(join(PKG_ROOT, 'dist', 'index.js')).href
    // Run in a fresh Node process so prior tests have not warmed Module's resolve cache for react.
    const script = `
      import assert from 'node:assert/strict'
      import Module from 'node:module'
      const orig = Module._resolveFilename
      Module._resolveFilename = function (request, parent, isMain, options) {
        if (request === 'react' || request === 'react/jsx-runtime') {
          const error = new Error("Cannot find module '" + request + "'")
          error.code = 'MODULE_NOT_FOUND'
          throw error
        }
        return orig.call(Module, request, parent, isMain, options)
      }
      const { assertEightLocaleParity, createTestContext, loadClientBundle } = await import(${JSON.stringify(distUrl)})
      const loaded = loadClientBundle(${JSON.stringify(bundlePath)}, { expectedId: '@miorin/non-react' })
      const ctx = createTestContext()
      loaded.plugin.apply(ctx)
      assert.deepEqual(loaded.requiredModules, [])
      assertEightLocaleParity(ctx.locale.getNamespace('non-react'))
      ctx.disposeSync()
      ctx.assertClean()
      assert.throws(() => loaded.react, /Cannot find module 'react'/)
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  })
})

test('loadClientBundle loads package-local lazy chunks via require.async and rejects traversal or id mismatch', async () => {
  await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/chunked',
      factory(require) {
        return {
          loadExtra: () => require.async('./client.extra.js'),
          loadBadId: () => require.async('./client.bad.js'),
          loadEscape: () => require.async('../escape.js'),
        };
      },
    });
  `, async bundlePath => {
    const dir = dirname(bundlePath)
    await writeFile(join(dir, 'client.extra.js'), `
      window.__ModuleLoader__.load({
        id: '@miorin/chunked',
        chunk: 'client.extra.js',
        factory() {
          globalThis.__testKitChunkLoads = (globalThis.__testKitChunkLoads || 0) + 1;
          return { count: globalThis.__testKitChunkLoads };
        },
      });
    `, 'utf8')
    await writeFile(join(dir, 'client.bad.js'), `
      window.__ModuleLoader__.load({
        id: '@miorin/other',
        chunk: 'client.bad.js',
        factory() { return {}; },
      });
    `, 'utf8')

    delete (globalThis as { __testKitChunkLoads?: number }).__testKitChunkLoads
    const loaded = loadClientBundle<{
      loadExtra(): Promise<{ count: number }>
      loadBadId(): Promise<unknown>
      loadEscape(): Promise<unknown>
    }>(bundlePath, { expectedId: '@miorin/chunked' })
    assert.deepEqual(loaded.loadedChunks, [])
    assert.deepEqual(loaded.requiredAsyncModules, [])

    const first = await loaded.plugin.loadExtra()
    const second = await loaded.plugin.loadExtra()
    assert.deepEqual(first, { count: 1 })
    assert.deepEqual(second, { count: 1 })
    assert.deepEqual(loaded.loadedChunks, ['client.extra.js'])
    assert.deepEqual(loaded.requiredAsyncModules, ['./client.extra.js', './client.extra.js'])

    await assert.rejects(() => loaded.plugin.loadBadId(), /id "@miorin\/other" does not match bundle id "@miorin\/chunked"/)
    await assert.rejects(() => loaded.plugin.loadEscape(), /Invalid lazy client chunk specifier "\.\.\/escape\.js"/)
    delete (globalThis as { __testKitChunkLoads?: number }).__testKitChunkLoads
  })
})

test('createTestContext disposes LIFO, rejects async disposers in disposeSync, and handles dynamic inject', async () => {
  const order: string[] = []
  const ctx = createTestContext()
  ctx.effect(() => () => { order.push('outer-1') }, 'outer-1')
  ctx.effect(() => () => { order.push('outer-2') }, 'outer-2')

  let mounts = 0
  let unmounts = 0
  ctx.inject(['optionalSvc'], scope => {
    mounts += 1
    scope.effect(() => () => {
      unmounts += 1
      order.push(`inner-${mounts}`)
    })
  })
  assert.equal(mounts, 0)
  assert.equal(ctx.childScopeCount, 0)

  ctx.setService('optionalSvc', { version: 1 })
  assert.equal(mounts, 1)
  assert.equal(ctx.childScopeCount, 1)

  ctx.removeService('optionalSvc')
  assert.equal(unmounts, 1)
  assert.equal(ctx.childScopeCount, 0)
  assert.equal(ctx.activeEffectCount, 2)

  ctx.provide('optionalSvc', { version: 2 })
  assert.equal(mounts, 2)

  await ctx.dispose()
  assert.deepEqual(order, ['inner-1', 'inner-2', 'outer-2', 'outer-1'])
  ctx.assertClean()

  const asyncCtx = createTestContext()
  asyncCtx.effect(() => async () => {}, 'async-effect')
  assert.throws(() => asyncCtx.disposeSync(), /async disposer.*await ctx\.dispose\(\)/)
  await asyncCtx.dispose()
  asyncCtx.assertClean()

  const dirtyCtx = createTestContext()
  dirtyCtx.locale.register('ns', makeEightLocaleTable('Hi'))
  dirtyCtx.slots.register({ name: 'panel' }, () => null)
  const extra = createObservableSource(0)
  const unsubExtra = extra.subscribe(() => {})
  assert.throws(() => dirtyCtx.assertClean([extra]), /registered slot.*locale namespace.*extraSources\[0\]/)
  unsubExtra()
  await dirtyCtx.dispose()
})

test('createTestContext provides guarded disposers, inject().dispose(), and async effect settlement', async () => {
  const ctx = createTestContext()
  const v1 = { version: 1 }
  const v2 = { version: 2 }

  // provide() returns an idempotent disposer that only removes the service it installed.
  const removeV1 = ctx.provide('shared', v1)
  assert.ok(ctx.get('shared') === v1)
  const removeV2 = ctx.provide('shared', v2)
  assert.ok(ctx.get('shared') === v2)
  removeV1()
  assert.ok(ctx.get('shared') === v2)
  removeV2()
  assert.equal(ctx.get('shared'), undefined)
  // Calling an already-used disposer after a re-registration is a no-op.
  ctx.provide('shared', v1)
  removeV1()
  assert.ok(ctx.get('shared') === v1)

  // inject() returns a callable function whose .dispose property points to itself.
  let unmounted = 0
  const stopInject = ctx.inject(['shared'], scope => {
    scope.effect(() => () => { unmounted += 1 })
  })
  assert.ok(stopInject.dispose === stopInject)
  assert.equal(ctx.childScopeCount, 1)
  stopInject.dispose()
  assert.equal(unmounted, 1)
  assert.equal(ctx.childScopeCount, 0)
  stopInject()
  assert.equal(unmounted, 1)

  // Async effect disposed before install resolves invokes its resolved cleanup exactly once.
  let resolveInstall!: (cleanup: () => Promise<void>) => void
  let resolveCleanup!: () => void
  let cleanupCalls = 0
  let cleanupDone = false
  const stopAsync = ctx.effect(() => new Promise(resolve => {
    resolveInstall = resolve
  }), 'early-async-effect')
  assert.equal(ctx.activeEffectCount, 1)
  const stopPromise = stopAsync()
  assert.equal(ctx.activeEffectCount, 0)

  resolveInstall(() => new Promise<void>(resolve => {
    cleanupCalls += 1
    resolveCleanup = () => {
      cleanupDone = true
      resolve()
    }
  }))
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(cleanupCalls, 1)
  assert.equal(cleanupDone, false)

  let disposeSettled = false
  const disposePromise = ctx.dispose().then(() => { disposeSettled = true })
  await Promise.resolve()
  assert.equal(disposeSettled, false)
  resolveCleanup()
  await Promise.all([stopPromise, disposePromise])
  assert.equal(cleanupCalls, 1)
  assert.equal(cleanupDone, true)
  ctx.assertClean()

  // Async effect resolved before disposal runs its cleanup during await ctx.dispose().
  const order: string[] = []
  const normalAsync = createTestContext()
  normalAsync.effect(async () => {
    await Promise.resolve()
    order.push('installed')
    return async () => {
      await Promise.resolve()
      order.push('cleaned')
    }
  }, 'normal-async')
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(order, ['installed'])
  await normalAsync.dispose()
  assert.deepEqual(order, ['installed', 'cleaned'])
  normalAsync.assertClean()
})

test('createTestSlotRegistry and createTestContext support registerFactory with scoped teardown', () => {
  const ctx = createTestContext()
  const render = (props: { readonly label: string }) => props.label
  ctx.slots.register({ name: 'panel' }, () => null)

  // Factories live separately from regular slot entries and match DSH's (options, component) signature.
  const stopRootFactory = ctx.slots.registerFactory({ name: 'pkg.root-factory', scope: 'root', inline: true }, render)
  assert.equal(ctx.slots.size, 1)
  assert.equal(ctx.slots.factorySize, 1)
  assert.ok(ctx.slots.factory('pkg.root-factory')?.component === render)
  assert.throws(
    () => ctx.slots.registerFactory({ name: 'pkg.root-factory', scope: 'root' }, render),
    /already has a definition/,
  )

  ctx.inject(['optionalSvc'], scope => {
    scope.slots.registerFactory({ name: 'pkg.scoped-factory', scope: 'root' }, render)
  })
  assert.equal(ctx.slots.factorySize, 1)
  const removeSvc = ctx.provide('optionalSvc', { ok: true })
  assert.equal(ctx.slots.factorySize, 2)
  assert.ok(ctx.slots.factory('pkg.scoped-factory')?.component === render)
  removeSvc()
  assert.equal(ctx.slots.factorySize, 1)
  assert.equal(ctx.slots.factory('pkg.scoped-factory'), undefined)

  stopRootFactory()
  assert.equal(ctx.slots.factorySize, 0)
  assert.equal(ctx.slots.factory('pkg.root-factory'), undefined)

  // Unreleased factory fails assertClean.
  ctx.slots.registerFactory({ name: 'pkg.leak-factory', scope: 'root' }, render)
  assert.throws(() => ctx.assertClean(), /registered slot factor/)

  ctx.disposeSync()
  assert.equal(ctx.slots.size, 0)
  assert.equal(ctx.slots.factorySize, 0)
  ctx.assertClean()
})

test('createTestContext binds slots.register and slots.inject to the calling scope effects', () => {
  const ctx = createTestContext()
  ctx.slots.inject('root.slot', () => ctx.slots.register({ name: 'root.slot', id: 'root' }, () => 'root'))
  assert.equal(ctx.slots.has('root.slot'), true)

  ctx.inject(['optionalSvc'], scope => {
    scope.slots.register({ name: 'inner.slot', id: 'inner' }, () => 'inner')
  })
  assert.equal(ctx.slots.has('inner.slot'), false)

  ctx.setService('optionalSvc', { ready: true })
  assert.equal(ctx.slots.has('inner.slot'), true)
  ctx.removeService('optionalSvc')
  assert.equal(ctx.slots.has('inner.slot'), false)
  assert.equal(ctx.slots.has('root.slot'), true)

  const manualCtx = createTestContext()
  const off = manualCtx.slots.register({ name: 'manual.slot', id: 'm' }, () => null)
  assert.equal(manualCtx.activeEffectCount, 1)
  off()
  assert.equal(manualCtx.activeEffectCount, 0)
  manualCtx.assertClean()

  ctx.disposeSync()
  assert.equal(ctx.slots.size, 0)
  ctx.assertClean()
})

test('createTestSlotRegistry sorts by priority/order, keeps entries() stable, and defers undeclared slots', () => {
  const slots = createTestSlotRegistry({ declaredSlots: [] })
  const events: string[] = []
  const disposeWait = slots.inject('late.slot', () => {
    events.push('mount')
    const unregLow = slots.register({ name: 'late.slot', id: 'low', priority: 10 }, () => 'low')
    const unregHigh = slots.register({ name: 'late.slot', id: 'high', priority: -5 }, () => 'high')
    const unregOrder = slots.register({ name: 'late.slot', id: 'order-1', priority: -5, order: -1 }, () => 'order-1')
    return [() => { events.push('u1'); unregLow() }, () => { events.push('u2'); unregHigh() }, () => { events.push('u3'); unregOrder() }]
  })

  assert.equal(slots.pendingInjectCount, 1)
  assert.equal(slots.has('late.slot'), false)

  slots.declareSlot('late.slot')
  assert.equal(slots.pendingInjectCount, 0)
  assert.deepEqual(slots.entriesOfSlot('late.slot').map(entry => entry.options.id), ['order-1', 'high', 'low'])
  assert.equal(slots.require('late.slot').options.id, 'order-1')
  assert.equal(slots.entries('late.slot'), slots.entries('late.slot'))
  assert.throws(() => slots.require('missing.slot'), /Expected slot "missing\.slot"/)

  slots.undeclareSlot('late.slot')
  assert.equal(slots.size, 0)
  assert.deepEqual(events, ['mount', 'u3', 'u2', 'u1'])
  disposeWait()
})

test('real React slot host binds hooks, Tooltip preserves anchor, controls fire, and locale switch updates Memo', async t => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const ctx = createTestContext({ activeLocale: 'zh' })
  const form = createTestConfigForm({ enabled: false })
  ctx.configForms.register('sample', form)
  ctx.effect(() => ctx.locale.register('sample', makeEightLocaleTable(locale => (
    locale === 'zh' ? '启用 ({count})' : `Enable-${locale} ({count})`
  ))))

  const bundle = await withTempBundle(`
    window.__ModuleLoader__.load({
      id: '@miorin/react-harness-sample',
      factory(require) {
        const React = require('react');
        const { Switch, Button, Input, ShortcutKeys, Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives');
        const Label = React.memo(function Label({ t }) {
          return React.createElement('span', { className: 'label' }, t('greeting', { count: 2 }));
        });
        return {
          apply(ctx) {
            ctx.effect(() => ctx.slots.register({
              name: 'settings.panel',
              locale: 'sample',
              inject: () => ({ hooks: { prefs: ctx.configForms.get('sample') } }),
            }, function Panel({ t, usePrefs }) {
              const enabled = usePrefs(snap => snap.value.enabled);
              const writable = usePrefs(snap => snap.writable);
              return React.createElement(
                'div',
                null,
                React.createElement(Label, { t }),
                React.createElement(Tooltip, { label: 'tip' },
                  React.createElement(Switch, {
                    label: t('greeting', { count: 2 }),
                    checked: enabled,
                    disabled: !writable,
                    onChange: next => { void ctx.configForms.get('sample').set('enabled', next); },
                  }),
                ),
                React.createElement(Button, { variant: 'outline' }, 'Save'),
                React.createElement(Input, { value: 'abc', onChange: () => {} }),
                React.createElement(ShortcutKeys, { keys: ['Cmd', 'K'] }),
              );
            }));
          },
        };
      },
    });
  `, async bundlePath => {
    const loaded = loadClientBundle(bundlePath, { expectedId: '@miorin/react-harness-sample' })
    loaded.plugin.apply(ctx)
    const roots = loaded.createRootManager()
    t.after(async () => {
      await roots.unmountAllAsync()
      await ctx.dispose()
      dom.restore()
      ctx.assertClean([form])
    })

    const mounted = await roots.mountSlotAsync(ctx.slots.require('settings.panel'), { locale: ctx.locale })
    const switchEl = mounted.container.querySelector<HTMLButtonElement>('[role="switch"]')
    assert.ok(switchEl)
    assert.ok(switchEl.parentElement === mounted.container.firstElementChild, 'Tooltip must not wrap its anchor')
    assert.equal(switchEl.getAttribute('aria-checked'), 'false')
    assert.equal(mounted.container.querySelector('.label')?.textContent, '启用 (2)')
    assert.deepEqual([...mounted.container.querySelectorAll('kbd')].map(el => el.textContent), ['Cmd', 'K'])

    await roots.act(async () => { switchEl.click() })
    assert.deepEqual(form.setCalls, [['enabled', true]])
    assert.equal(switchEl.getAttribute('aria-checked'), 'true')

    await roots.act(async () => { ctx.locale.setLocale('en') })
    assert.equal(mounted.container.querySelector('.label')?.textContent, 'Enable-en (2)')

    await roots.act(async () => { form.setWritable(false) })
    assert.equal(switchEl.disabled, true)
    return loaded
  })
  assert.ok(bundle)
})

test('assertEightLocaleParity and extractPlaceholders accept valid tables and diagnose every mismatch', () => {
  assert.deepEqual(extractPlaceholders('Value {b} then {a} and {b}'), ['a', 'b'])
  assertEightLocaleParity(makeEightLocaleTable('Count: {n}'))

  const missingLocale = makeEightLocaleTable('ok')
  delete missingLocale.ru
  assert.throws(() => assertEightLocaleParity(missingLocale), /missing locale "ru"/)

  const extraLocale = { ...makeEightLocaleTable('ok'), tlh: { greeting: 'nuqneH' } }
  assert.ok(validateEightLocaleParity(extraLocale).some(msg => msg.includes('unexpected locale "tlh"')))

  const extraKey = makeEightLocaleTable('ok')
  extraKey.fr.extra = 'bonjour'
  assert.throws(() => assertEightLocaleParity(extraKey), /locale "fr" has extra key "extra"/)

  const blank = makeEightLocaleTable(locale => (locale === 'de' ? '   ' : 'ok'))
  assert.throws(() => assertEightLocaleParity(blank), /locale "de" key "greeting" must not be blank/)
  assertEightLocaleParity(blank, { allowEmpty: true })

  const badPlaceholder = makeEightLocaleTable(locale => (locale === 'ja' ? '数量 {count}' : 'Count {n}'))
  assert.throws(() => assertEightLocaleParity(badPlaceholder), /placeholders \[count\] do not match "en" \[n\]/)
})

test('createMemoryStorage injects read/write faults without corrupting state and dispatches storage events', () => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url, initialStorage: { a: '1' } })
  try {
    const received: Array<{ key: string | null; oldValue: string | null; newValue: string | null }> = []
    dom.window.addEventListener('storage', event => {
      const storageEvent = event as StorageEvent
      received.push({ key: storageEvent.key, oldValue: storageEvent.oldValue, newValue: storageEvent.newValue })
    })
    dom.dispatchStorageEvent({ key: 'a', oldValue: '1', newValue: '2' })
    assert.deepEqual(received, [{ key: 'a', oldValue: '1', newValue: '2' }])

    const storage = createMemoryStorage({ k: 'v' })
    storage.setBlocked({ write: true })
    assert.throws(() => storage.setItem('k', 'changed'), /QuotaExceededError/)
    assert.throws(() => storage.removeItem('k'), /QuotaExceededError/)
    assert.throws(() => storage.clear(), /QuotaExceededError/)
    assert.equal(storage.getItem('k'), 'v')
    assert.equal(storage.writes, 0)

    storage.setBlocked({ read: true })
    assert.throws(() => storage.getItem('k'), /Storage read blocked/)
    assert.throws(() => storage.length, /Storage read blocked/)
    assert.throws(() => storage.key(0), /Storage read blocked/)
    storage.setBlocked(false)
    assert.deepEqual(storage.snapshot(), { k: 'v' })
  } finally {
    dom.restore()
  }
})

test('published declarations in dist/ do not leak react, react-dom, jsdom, or @deepseek-ai/*', async () => {
  const distDir = join(PKG_ROOT, 'dist')
  const entries = (await readdir(distDir)).filter(name => name.endsWith('.d.ts')).sort()
  assert.ok(entries.length > 0, 'expected emitted declaration files in dist/')
  for (const name of entries) {
    const raw = await readFile(join(distDir, name), 'utf8')
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.ok(!code.includes('@deepseek-ai/'), `dist/${name} leaked @deepseek-ai/`)
    assert.ok(!/(?:from|import\s*\()\s*['"]react(?:\/|['"])/.test(code), `dist/${name} leaked react`)
    assert.ok(!/(?:from|import\s*\()\s*['"]react-dom(?:\/|['"])/.test(code), `dist/${name} leaked react-dom`)
    assert.ok(!/(?:from|import\s*\()\s*['"]jsdom['"]/.test(code), `dist/${name} leaked jsdom`)
    assert.ok(!/\/\/\/\s*<reference\b/.test(raw), `dist/${name} leaked triple-slash reference directive`)
  }
})

async function writeSyntheticPackage(
  root: string,
  name: string,
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  const dir = join(root, 'node_modules', ...name.split('/'))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest), 'utf8')
  for (const [relPath, content] of Object.entries(files)) {
    const filePath = join(dir, relPath)
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(filePath, content, 'utf8')
  }
}

async function createSyntheticCommandRoot(version = '1.2.3'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-test-kit-cmd-'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'synthetic-host', private: true }), 'utf8')
  await writeSyntheticPackage(root, 'react', {
    name: 'react',
    version: '19.0.0',
    exports: { '.': './index.cjs', './jsx-runtime': './jsx-runtime.cjs' },
  }, {
    'index.cjs': 'module.exports = {};\n',
    'jsx-runtime.cjs': 'module.exports = {};\n',
  })
  await writeSyntheticPackage(root, '@deepseek-ai/dsh-client-commands', {
    name: '@deepseek-ai/dsh-client-commands',
    version,
    exports: { './package.json': './package.json', './client': './client.cjs' },
  }, {
    'client.cjs': `
      window.__ModuleLoader__.load({
        factory(require) {
          const { Service } = require('@deepseek-ai/cordis');
          class CommandUi extends Service {
            constructor(ctx) {
              super(ctx, 'commandUi');
              this.contributions = new Map();
              this.decorations = new Map();
            }
            register(entry) {
              this.contributions.set(entry.name, entry);
              return () => { this.contributions.delete(entry.name); };
            }
            decorate(entry) {
              this.decorations.set(entry.name, entry);
              return () => { this.decorations.delete(entry.name); };
            }
          }
          return { CommandUi, apply() {} };
        },
      });
    `,
  })
  await writeSyntheticPackage(root, '@deepseek-ai/dsh-client-input-trigger', {
    name: '@deepseek-ai/dsh-client-input-trigger',
    version,
    exports: { './package.json': './package.json', './client': './client.cjs' },
  }, {
    'client.cjs': `
      window.__ModuleLoader__.load({
        factory(require) {
          const { createSnapshotStore } = require('@deepseek-ai/dsh-client-store');
          const emptyMenu = () => ({ open: false, hit: null, generation: 0, groups: [], highlight: null });
          class InputTriggerController {
            constructor(deps) {
              this.deps = deps;
              this.menu = createSnapshotStore(emptyMenu());
              this.generation = 0;
            }
            track(draft, caret, _guard, draftRev) {
              if (!draft.startsWith('/')) {
                this.menu.set(emptyMenu());
                return;
              }
              const query = draft.slice(1, caret).trim();
              const generation = ++this.generation;
              const hit = { trigger: '/', query, quoted: false, position: 'leading', span: { start: 0, end: caret, draftRev } };
              const sources = this.deps.roster.sources('/');
              void Promise.all(sources.map(async src => {
                const items = await src.candidates({ sessionId: this.deps.sessionId }, { query, position: 'leading', drilled: false, signal: new AbortController().signal });
                return { source: src.name, showGroupTitle: src.showGroupTitle, status: 'ready', items };
              })).then(groups => {
                if (generation !== this.generation) return;
                const first = groups.find(g => g.items.length > 0);
                this.menu.set({
                  open: Boolean(first),
                  hit,
                  generation,
                  groups,
                  highlight: first ? { source: first.source, index: 0 } : null,
                });
              });
            }
            toggleSource() {}
            pick(source, index) {
              const group = this.menu.getSnapshot().groups.find(g => g.source === source);
              const item = group?.items[index];
              const hit = this.menu.getSnapshot().hit;
              const src = this.deps.roster.sources('/').find(s => s.name === source);
              if (!item || !hit || !src) return;
              const outcome = src.onPick({ candidate: item, session: { sessionId: this.deps.sessionId }, position: hit.position, via: 'menu', action: 'pick', span: hit.span });
              if (outcome && outcome.claim) {
                this.deps.actx.bail(this.deps.actx, 'slash/input-begin-command', { claim: outcome.claim, span: hit.span });
              }
            }
            pickCrumb() {}
            hover() {}
            arbitrate() { return 'pass'; }
            onSpace() { return false; }
            async adjudicate(line, signal, envelope) {
              for (const src of this.deps.roster.sources('/')) {
                if (!src.matchEnter) continue;
                const out = await src.matchEnter({ sessionId: this.deps.sessionId }, line, signal, envelope);
                if (out !== undefined) return out;
              }
              return undefined;
            }
            async resolveClaim() { return undefined; }
            dismiss() { this.menu.set(emptyMenu()); }
            refreshOpenMenu() {}
            dispose() { this.menu.set(emptyMenu()); }
          }
          class InputTriggerService {
            constructor(ctx) {
              this.ctx = ctx;
              this.list = [];
              this.controllers = new WeakMap();
            }
            registerSource(src) {
              this.list.push(src);
              return () => {
                const idx = this.list.indexOf(src);
                if (idx >= 0) this.list.splice(idx, 1);
              };
            }
            sessionOf(actx) {
              let ctrl = this.controllers.get(actx);
              if (!ctrl) {
                const binding = this.ctx.get('sessions').binding();
                ctrl = new InputTriggerController({
                  actx,
                  sessionId: binding.sessionId,
                  roster: {
                    sources: trigger => this.list.filter(s => s.trigger === trigger),
                    all: () => this.list,
                  },
                });
                this.controllers.set(actx, ctrl);
              }
              return ctrl;
            }
          }
          return { InputTriggerService, InputTriggerController };
        },
      });
    `,
  })
  await writeSyntheticPackage(root, '@deepseek-ai/dsh-client-ui-commands', {
    name: '@deepseek-ai/dsh-client-ui-commands',
    version,
    exports: { './package.json': './package.json', './client': './client.cjs' },
  }, {
    'client.cjs': `
      window.__ModuleLoader__.load({
        factory(require) {
          require('react');
          require('react/jsx-runtime');
          require('@deepseek-ai/dsh-client-ui-primitives/client');
          const { createSnapshotStore } = require('@deepseek-ai/dsh-client-store');
          const { CommandUi } = require('@deepseek-ai/dsh-client-commands/client');
          const closedPopup = () => ({
            open: false, command: null, status: 'ready', options: [], search: '',
            searchLabels: null, active: 0, submitting: false, confirming: null, acknowledged: false, error: null,
          });
          class CommandUiRuntime extends CommandUi {
            constructor(ctx) {
              super(ctx);
              this.popups = new WeakMap();
              ctx.effect(() => ctx.locale.register('synthetic-cmd', {
                zh: { pingLabel: '探测', diagError: '诊断日志' },
                en: { pingLabel: 'Ping', diagError: 'diagnostic log' },
              }));
              this.t = ctx.locale.bind('synthetic-cmd');
              ctx.remote.$on('locale/change', () => {});
              ctx.get('inputTriggers').registerSource({
                trigger: '/',
                name: 'commands',
                candidates: async (_session, req) => {
                  if (req.query === 'diag') console.error(this.t('diagError'));
                  const listed = await ctx.remote.commands.list();
                  return listed.value
                    .filter(item => item.name.includes(req.query))
                    .map(item => ({
                      name: item.name,
                      label: item.name === 'ping' ? this.t('pingLabel') : item.name,
                      description: item.description,
                      hint: item.input?.hint,
                    }));
                },
                onPick: () => undefined,
                matchEnter: async (session, line) => {
                  const name = line.slice(1).split(/\\s+/)[0];
                  const listed = await ctx.remote.commands.list();
                  const hit = listed.value.find(item => item.name === name);
                  if (!hit) return undefined;
                  return {
                    claim: {
                      name: hit.name,
                      token: '/' + hit.name + ' ',
                      hint: hit.input?.hint,
                      submit: async (args, _actx, attachments) => {
                        const res = await ctx.remote.commands.execute(session.sessionId, '/' + hit.name + ' ' + args, attachments);
                        return res.value?.result ?? { kind: 'error', text: 'unmatched' };
                      },
                    },
                  };
                },
              });
            }
            dismiss() {}
            popupFor(actx) {
              let popup = this.popups.get(actx);
              if (!popup) {
                popup = {
                  state: createSnapshotStore(closedPopup()),
                  setSearch() {}, move() {}, highlight() {},
                  async select() {}, acknowledge() {}, cancelConfirmation() {},
                  async confirm() {}, dismiss() {}, retry() {}, dispose() {},
                };
                this.popups.set(actx, popup);
              }
              return popup;
            }
          }
          return {
            CommandUiRuntime,
            apply(ctx) { new CommandUiRuntime(ctx); },
          };
        },
      });
    `,
  })
  return root
}

test('createCommandTest reports missing DSH client packages relative to resolveFrom', async () => {
  const emptyDir = await mkdtemp(join(tmpdir(), 'dsh-test-kit-no-dsh-'))
  try {
    assert.throws(
      () => createCommandTest({ resolveFrom: emptyDir }),
      /Cannot load @deepseek-ai\/dsh-client-commands/,
    )
  } finally {
    await rm(emptyDir, { recursive: true, force: true })
  }
})

test('createCommandTest loads synthetic DSH client packages and enforces diagnostic checks on dispose', async () => {
  const root = await createSyntheticCommandRoot('1.2.3')
  try {
    const app = createCommandTest({
      resolveFrom: root,
      locale: 'zh',
      catalog: [
        { name: 'ping', description: 'Check health', input: { hint: '<msg>' } },
        { name: 'status', description: 'Show status' },
      ],
      execute: request => ({ kind: 'success', text: `ran:${request.line}` }),
    })

    assert.equal(app.version, '1.2.3')
    assert.equal(app.locale.getLocale().active, 'zh')

    await app.edit('/ping')
    assert.deepEqual(app.rows(), [
      {
        name: 'ping',
        label: '探测',
        description: 'Check health',
        hint: '<msg>',
        source: 'commands',
        index: 0,
        highlighted: true,
      },
    ])

    await app.setLocale('en')
    assert.equal(app.locale.getLocale().active, 'en')
    await app.edit('/ping')
    assert.equal(app.rows()[0]?.label, 'Ping')

    await app.edit('/ping hello')
    const outcome = await app.adjudicate()
    assert.ok(outcome && outcome !== 'handled' && 'claim' in outcome)
    const execution = await outcome.claim.submit('hello', app.actx, [])
    assert.deepEqual(execution, { kind: 'success', text: 'ran:/ping hello' })
    assert.deepEqual(app.requests, [{ sessionId: 'session-1', line: '/ping hello', attachments: [] }])
    assert.deepEqual(app.results, [{ kind: 'success', text: 'ran:/ping hello' }])

    await app.edit('/diag')
    assert.deepEqual(app.errors, [['diagnostic log']])
    assert.throws(() => app.dispose(), /Unhandled DSH diagnostic/)
    app.errors.splice(0)
    app.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
