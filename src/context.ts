import { AssertionError } from 'node:assert'
import { createTestConfigForms, type TestConfigForms } from './config-form.js'
import { createTestLocaleRuntime, type TestLocaleRuntime } from './locale.js'
import { createTestSlotRegistry, type TestSlotRegistry } from './slots.js'

/** Dependency list shape accepted by Cordis `ctx.inject`. */
export type InjectDepsInput =
  | readonly string[]
  | {
    readonly required?: readonly string[]
    readonly optional?: readonly string[]
  }

/** Disposer returned by `ctx.effect(...)`. */
export type EffectDisposer = void | (() => void | Promise<void>)

/** Options for {@link createTestContext}. */
export interface TestContextOptions<TServices extends Record<string, unknown> = Record<string, unknown>> {
  readonly fiberId?: string
  readonly activeLocale?: string
  readonly declaredSlots?: 'all' | Iterable<string>
  readonly strictConfigForms?: boolean
  readonly includeClientServices?: boolean
  readonly services?: TServices
}

/** Minimal listener-count contract accepted by {@link TestContext.assertClean}. */
export interface CountedSource {
  readonly listenerCount: number
}

/** Structural Cordis `Context` test double with LIFO disposal and reactive `inject`. */
export interface TestContext {
  readonly fiber: { readonly id: string }
  readonly locale: TestLocaleRuntime
  readonly slots: TestSlotRegistry
  readonly configForms: TestConfigForms
  effect(install: () => EffectDisposer, label?: string): () => void | Promise<void>
  on(event: string, listener: (...args: any[]) => void): () => void
  emit(event: string, ...args: any[]): void
  provide(name: string, value?: unknown): void
  setService(name: string, value: unknown): void
  removeService(name: string): void
  get(name: string): unknown
  inject(deps: InjectDepsInput, callback: (scope: any) => EffectDisposer): () => void
  disposeSync(): void
  dispose(): Promise<void>
  assertClean(extraSources?: readonly CountedSource[]): void
  readonly activeEffectCount: number
  readonly eventListenerCount: number
  readonly childScopeCount: number
  [service: string]: any
}

interface EffectRecord {
  readonly label?: string
  readonly dispose: () => void | Promise<void>
}

interface ScopeState {
  readonly effects: EffectRecord[]
  readonly eventCleanups: Array<() => void>
  readonly watchers: Set<InjectWatcher>
  disposeSync(): void
  dispose(): Promise<void>
}

interface InjectWatcher {
  readonly required: readonly string[]
  readonly callback: (scope: any) => EffectDisposer
  readonly owner: ScopeState
  active: boolean
  lastRefs: readonly unknown[] | undefined
  mountedScope: ScopeState | undefined
}

const RESERVED_KEYS = new Set([
  'fiber',
  'slots',
  'effect',
  'on',
  'emit',
  'provide',
  'setService',
  'removeService',
  'get',
  'inject',
  'disposeSync',
  'dispose',
  'assertClean',
  'activeEffectCount',
  'eventListenerCount',
  'childScopeCount',
])

function normalizeRequiredDeps(deps: InjectDepsInput): readonly string[] {
  if (Array.isArray(deps)) return [...deps]
  return [...((deps as { readonly required?: readonly string[] }).required ?? [])]
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'
}

/**
 * Create a structural Cordis `Context` stand-in with pre-wired `locale`, `slots`, and `configForms`,
 * strict LIFO effect teardown, dynamic `ctx.inject` service mounting/unmounting, and leak assertions.
 */
export function createTestContext<TServices extends Record<string, unknown> = Record<string, unknown>>(
  options?: TestContextOptions<TServices>,
): TestContext & TServices {
  const services = new Map<string, unknown>()
  const eventListeners = new Map<string, Set<(...args: any[]) => void>>()
  const allWatchers = new Set<InjectWatcher>()
  const pendingAsyncCleanups: Array<Promise<unknown>> = []

  const emit = (event: string, ...args: any[]): void => {
    const set = eventListeners.get(event)
    if (set === undefined) return
    for (const listener of [...set]) {
      if (set.has(listener)) listener(...args)
    }
  }

  const locale = createTestLocaleRuntime({
    active: options?.activeLocale,
    onActiveChange: snapshot => emit('locale/change', snapshot),
  })
  const slots = createTestSlotRegistry({
    declaredSlots: options?.declaredSlots,
    onChanged: slotName => emit('slots/changed', slotName),
  })
  const configForms = createTestConfigForms(undefined, { strict: options?.strictConfigForms })

  let root: TestContext

  const createScope = (target: Record<string, any>): { state: ScopeState } => {
    const effects: EffectRecord[] = []
    const eventCleanups: Array<() => void> = []
    const watchers = new Set<InjectWatcher>()

    const registerEffect = (install: () => EffectDisposer, label?: string): (() => void | Promise<void>) => {
      const cleanup = install()
      const record: EffectRecord = {
        label,
        dispose: typeof cleanup === 'function' ? cleanup : () => {},
      }
      effects.push(record)
      let active = true
      return () => {
        if (!active) return
        active = false
        const index = effects.indexOf(record)
        if (index >= 0) effects.splice(index, 1)
        return record.dispose()
      }
    }

    const registerOn = (event: string, listener: (...args: any[]) => void): (() => void) => {
      let set = eventListeners.get(event)
      if (set === undefined) {
        set = new Set<(...args: any[]) => void>()
        eventListeners.set(event, set)
      }
      set.add(listener)
      let active = true
      const cleanup = () => {
        if (!active) return
        active = false
        const current = eventListeners.get(event)
        if (current !== undefined) {
          current.delete(listener)
          if (current.size === 0) eventListeners.delete(event)
        }
        const index = eventCleanups.indexOf(cleanup)
        if (index >= 0) eventCleanups.splice(index, 1)
      }
      eventCleanups.push(cleanup)
      return cleanup
    }

    const scopedSlots = Object.create(slots) as TestSlotRegistry
    scopedSlots.register = (entryOptions, component) => (
      registerEffect(() => slots.register(entryOptions, component)) as () => void
    )
    scopedSlots.inject = (slotName, callback) => (
      registerEffect(() => slots.inject(slotName, callback)) as () => void
    )
    Object.defineProperty(target, 'slots', {
      get: () => (services.get('slots') === slots ? scopedSlots : services.get('slots')),
      enumerable: true,
      configurable: true,
    })
    target.get = (name: string) => (
      name === 'slots' && services.get('slots') === slots ? scopedSlots : services.get(name)
    )

    const state: ScopeState = {
      effects,
      eventCleanups,
      watchers,
      disposeSync() {
        for (const watcher of [...watchers].reverse()) unmountWatcher(watcher, false)
        watchers.clear()
        for (const cleanup of [...eventCleanups].reverse()) cleanup()
        eventCleanups.length = 0
        for (const record of [...effects].reverse()) {
          const index = effects.indexOf(record)
          if (index < 0) continue
          effects.splice(index, 1)
          const result = record.dispose()
          if (isPromiseLike(result)) {
            pendingAsyncCleanups.push(result)
            throw new Error(
              `Effect${record.label ? ` "${record.label}"` : ''} returned an async disposer; use "await ctx.dispose()" instead.`,
            )
          }
        }
      },
      async dispose() {
        for (const watcher of [...watchers].reverse()) await unmountWatcherAsync(watcher)
        watchers.clear()
        for (const cleanup of [...eventCleanups].reverse()) cleanup()
        eventCleanups.length = 0
        for (const record of [...effects].reverse()) {
          const index = effects.indexOf(record)
          if (index < 0) continue
          effects.splice(index, 1)
          await record.dispose()
        }
      },
    }

    target.effect = registerEffect
    target.on = registerOn
    target.inject = (deps: InjectDepsInput, callback: (scope: any) => EffectDisposer): (() => void) => {
      const watcher: InjectWatcher = {
        required: normalizeRequiredDeps(deps),
        callback,
        owner: state,
        active: true,
        lastRefs: undefined,
        mountedScope: undefined,
      }
      watchers.add(watcher)
      allWatchers.add(watcher)
      reconcileWatcher(watcher)
      return () => {
        if (!watcher.active) return
        watcher.active = false
        watchers.delete(watcher)
        allWatchers.delete(watcher)
        unmountWatcher(watcher, true)
      }
    }

    return { state }
  }

  const unmountWatcher = (watcher: InjectWatcher, trackAsync: boolean): void => {
    const scope = watcher.mountedScope
    if (scope === undefined) return
    watcher.mountedScope = undefined
    watcher.lastRefs = undefined
    if (trackAsync) {
      for (const inner of [...scope.watchers].reverse()) unmountWatcher(inner, true)
      scope.watchers.clear()
      for (const cleanup of [...scope.eventCleanups].reverse()) cleanup()
      scope.eventCleanups.length = 0
      for (const record of [...scope.effects].reverse()) {
        const index = scope.effects.indexOf(record)
        if (index < 0) continue
        scope.effects.splice(index, 1)
        const result = record.dispose()
        if (isPromiseLike(result)) pendingAsyncCleanups.push(result)
      }
    } else {
      scope.disposeSync()
    }
  }

  const unmountWatcherAsync = async (watcher: InjectWatcher): Promise<void> => {
    watcher.active = false
    allWatchers.delete(watcher)
    const scope = watcher.mountedScope
    if (scope === undefined) return
    watcher.mountedScope = undefined
    watcher.lastRefs = undefined
    await scope.dispose()
  }

  const mountWatcher = (watcher: InjectWatcher): void => {
    if (!watcher.active) return
    const refs = watcher.required.map(name => services.get(name))
    const child = Object.create(root) as Record<string, any>
    const { state } = createScope(child)
    watcher.mountedScope = state
    watcher.lastRefs = refs
    const cleanup = watcher.callback(child)
    if (typeof cleanup === 'function') {
      state.effects.push({ dispose: cleanup })
    }
  }

  const reconcileWatcher = (watcher: InjectWatcher): void => {
    if (!watcher.active) return
    const satisfied = watcher.required.every(name => services.has(name) && services.get(name) !== undefined)
    if (!satisfied) {
      unmountWatcher(watcher, true)
      return
    }
    const nextRefs = watcher.required.map(name => services.get(name))
    if (
      watcher.mountedScope !== undefined
      && watcher.lastRefs !== undefined
      && nextRefs.length === watcher.lastRefs.length
      && nextRefs.every((ref, index) => Object.is(ref, watcher.lastRefs![index]))
    ) {
      return
    }
    unmountWatcher(watcher, true)
    mountWatcher(watcher)
  }

  const reconcileAll = (): void => {
    for (const watcher of [...allWatchers]) {
      reconcileWatcher(watcher)
    }
  }

  const assignService = (name: string, value: unknown): void => {
    if (value === undefined) {
      services.delete(name)
      if (!RESERVED_KEYS.has(name)) Reflect.deleteProperty(root, name)
    } else {
      services.set(name, value)
      if (!RESERVED_KEYS.has(name)) root[name] = value
    }
    reconcileAll()
  }

  const countScopeEffects = (state: ScopeState): number => {
    let count = state.effects.length
    for (const watcher of state.watchers) {
      if (watcher.mountedScope !== undefined) count += countScopeEffects(watcher.mountedScope)
    }
    return count
  }

  const countMountedScopes = (state: ScopeState): number => {
    let count = 0
    for (const watcher of state.watchers) {
      if (watcher.mountedScope !== undefined) {
        count += 1 + countMountedScopes(watcher.mountedScope)
      }
    }
    return count
  }

  const countEventListeners = (): number => {
    let count = 0
    for (const set of eventListeners.values()) count += set.size
    return count
  }

  const rootTarget: Record<string, any> = {
    fiber: { id: options?.fiberId ?? 'test-plugin' },
    emit,
    provide: (name: string, value?: unknown) => {
      assignService(name, value)
    },
    setService: (name: string, value: unknown) => {
      assignService(name, value)
    },
    removeService: (name: string) => {
      assignService(name, undefined)
    },
    get: (name: string) => services.get(name),
  }

  const { state: rootScope } = createScope(rootTarget)
  root = rootTarget as TestContext

  root.disposeSync = () => rootScope.disposeSync()
  root.dispose = async () => {
    await rootScope.dispose()
    if (pendingAsyncCleanups.length > 0) {
      const pending = pendingAsyncCleanups.splice(0)
      await Promise.all(pending)
    }
  }
  root.assertClean = (extraSources?: readonly CountedSource[]) => {
    const problems: string[] = []
    const effectCount = countScopeEffects(rootScope)
    if (effectCount > 0) problems.push(`${effectCount} active effect(s)`)
    const eventCount = countEventListeners()
    if (eventCount > 0) problems.push(`${eventCount} event listener(s)`)
    if (slots.size > 0) problems.push(`${slots.size} registered slot entr(y/ies)`)
    if (slots.listenerCount > 0) problems.push(`${slots.listenerCount} slot listener(s)`)
    if (locale.namespaceCount > 0) problems.push(`${locale.namespaceCount} locale namespace(s)`)
    if (locale.listenerCount > 0) problems.push(`${locale.listenerCount} locale listener(s)`)
    if (configForms.listenerCount > 0) problems.push(`${configForms.listenerCount} configForm listener(s)`)
    if (extraSources !== undefined) {
      extraSources.forEach((source, index) => {
        if (source.listenerCount > 0) problems.push(`extraSources[${index}] has ${source.listenerCount} listener(s)`)
      })
    }
    if (problems.length > 0) {
      throw new AssertionError({
        message: `Test context is not clean after dispose: ${problems.join(', ')}`,
        actual: problems,
        expected: [],
        operator: 'assertClean',
      })
    }
  }

  Object.defineProperties(root, {
    activeEffectCount: { get: () => countScopeEffects(rootScope), enumerable: true },
    eventListenerCount: { get: countEventListeners, enumerable: true },
    childScopeCount: { get: () => countMountedScopes(rootScope), enumerable: true },
  })

  if (options?.includeClientServices !== false) {
    assignService('locale', locale)
    assignService('slots', slots)
    assignService('configForms', configForms)
  }

  if (options?.services !== undefined) {
    for (const [name, value] of Object.entries(options.services)) {
      assignService(name, value)
    }
  }

  return root as TestContext & TServices
}
